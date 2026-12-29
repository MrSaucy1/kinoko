// Metadata: local NFO first, then TMDB (when a key is configured) or the
// keyless Cinemeta + Wikidata pair. Also serves and caches artwork.
import fs from 'node:fs';
import path from 'node:path';
import { db, now, json, settings, sha256, HttpError } from './db.js';
import { config, dataPath } from './config.js';
import { normKey } from './parse.js';
import { mergeTitles, onScanFinished, onNfoFiles } from './library.js';
import { parseNfo, parseEpisodeNfo, readNfo, pictureIn } from './nfo.js';
import { audit } from './audit.js';
import { pickAge, wikidataAges } from './ratings.js';
import { requireAdmin, requireUser } from './auth.js';
import { rebuildCollections } from './collections.js';
import { fetchPublic } from './outbound.js';
import { readBytes } from './peerdata.js';

export { parseNfo };
const UA = 'Kinoko/0.1 (self-hosted media server)';

async function getJson(url, { headers = {}, timeout = 15000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers }, signal: ctl.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; } finally { clearTimeout(timer); }
}

// ---------------------------------------------------------------------------
// NFO + local artwork (reading them: nfo.js)
// ---------------------------------------------------------------------------
const listing = async (dir) => { try { return await fs.promises.readdir(dir); } catch { return []; } };
const stemOf = (p) => path.basename(p, path.extname(p));

async function localInfo(title) {
  const files = db.prepare('SELECT path FROM files WHERE title_id = ? AND peer_id IS NULL AND missing_since IS NULL').all(title.id);
  const roots = new Set(db.prepare('SELECT paths FROM libraries').all().flatMap((l) => json(l.paths, [])));
  const out = {}, dirs = new Map();   // folder → names (without extension) of this title's own files in it
  const add = (d, stem = null) => { if (!dirs.has(d)) dirs.set(d, new Set()); if (stem) dirs.get(d).add(stem); };
  for (const f of files) {
    const d = path.dirname(f.path);
    add(d, title.kind === 'movie' ? stemOf(f.path) : null);
    // tvshow.nfo sits above the season folders, possibly two levels up (Season 1/Release/file).
    if (title.kind === 'show') for (let up = d, i = 0; i < 2 && !roots.has(up); i++) { up = path.dirname(up); if (!roots.has(up)) add(up); else break; }
  }
  for (const [d, stems] of dirs) {
    const names = await listing(d), own = [...stems];
    // In a folder shared with other films only files with the film's own name are about this film.
    const shared = title.kind === 'movie' && !!db.prepare("SELECT 1 FROM files WHERE path LIKE ? ESCAPE '\\' AND title_id != ? AND peer_id IS NULL AND missing_since IS NULL LIMIT 1").get(`${d.replace(/[\\%_]/g, '\\$&')}/%`, title.id);
    for (const n of title.kind === 'show' ? ['tvshow.nfo'] : [...own.map((x) => `${x}.nfo`), ...(shared ? [] : ['movie.nfo'])]) {
      const hit = names.find((x) => x.toLowerCase() === n.toLowerCase()); if (!hit) continue;
      const info = await readNfo(path.join(d, hit)); if (info) for (const [k, v] of Object.entries(info)) out[k] ??= v;
    }
    const pics = (kinds, plain) => [...own.flatMap((x) => kinds.map((k) => `${x}-${k}`)), ...(shared ? [] : plain)];
    out.poster ??= pictureIn(d, names, pics(['poster'], ['poster', 'folder', 'cover', 'movie', 'show'])) ?? undefined;
    out.backdrop ??= pictureIn(d, names, pics(['fanart', 'backdrop'], ['fanart', 'backdrop', 'background', 'art'])) ?? undefined;
  }
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

/** Name, text and picture of episodes from "<file>.nfo" and "<file>-thumb.jpg". Returns the ids that have an .nfo. */
async function localEpisodes(title) {
  const done = new Set(), byDir = new Map();
  for (const f of db.prepare('SELECT f.id, f.path, f.episode_id FROM files f WHERE f.title_id = ? AND f.peer_id IS NULL AND f.missing_since IS NULL AND f.episode_id IS NOT NULL').all(title.id)) { const d = path.dirname(f.path); if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(f); }
  for (const [d, list] of byDir) {
    const names = await listing(d);
    for (const f of list) {
      const stem = stemOf(f.path), ids = [f.episode_id, ...db.prepare('SELECT episode_id FROM file_episodes WHERE file_id = ? ORDER BY ord').all(f.id).map((r) => r.episode_id)];
      const still = pictureIn(d, names, [`${stem}-thumb`, stem]);
      if (still) db.prepare('UPDATE episodes SET still = ? WHERE id = ?').run(still, f.episode_id);
      const nfo = names.find((x) => x.toLowerCase() === `${stem}.nfo`.toLowerCase()); if (!nfo) continue;
      const infos = (await readNfo(path.join(d, nfo), parseEpisodeNfo)) || [];
      ids.forEach((id, i) => {
        const e = db.prepare('SELECT season, episode FROM episodes WHERE id = ?').get(id);
        const info = infos.find((x) => e && x.season === e.season && x.episode === e.episode) || infos[i]; if (!info) return;
        db.prepare("UPDATE episodes SET name = COALESCE(?, name), overview = COALESCE(?, overview), air_date = COALESCE(?, air_date) WHERE id = ?").run(info.name ?? null, info.overview ?? null, info.air_date ?? null, id);
        if (info.name) done.add(id);
      });
    }
  }
  return done;
}

// An .nfo that was added or edited since the last scan: read its title again. (The change time is used,
// because a copied file keeps its old modification time.)
onNfoFiles(async (lib, nfos) => {
  const key = `nfo_seen_${lib.id}`, last = Number(settings.get(key, 0)); let newest = last;
  const files = [];
  for (const p of nfos) { let st; try { st = await fs.promises.stat(p); } catch { continue; } const t = Math.ceil(st.ctimeMs); if (t <= last) continue; newest = Math.max(newest, t); files.push(p); }
  if (!files.length) return;
  const rows = db.prepare('SELECT path, title_id FROM files WHERE library_id = ? AND peer_id IS NULL').all(lib.id), dirs = new Map();
  for (const r of rows) for (let d = path.dirname(r.path), i = 0; i < 3; i++, d = path.dirname(d)) { if (!dirs.has(d)) dirs.set(d, new Set()); dirs.get(d).add(r.title_id); }
  // A folder full of films with one new .nfo asks only for the film with that name.
  const byStem = new Map(rows.map((r) => [path.join(path.dirname(r.path), stemOf(r.path)), r.title_id]));
  const again = db.prepare('UPDATE titles SET meta_at = NULL, meta_try_at = NULL WHERE id = ?');
  for (const p of files) { const own = byStem.get(path.join(path.dirname(p), stemOf(p))); if (own) again.run(own); else if (/^(tvshow|movie|season.*)\.nfo$/i.test(path.basename(p))) for (const id of dirs.get(path.dirname(p)) || []) again.run(id); }
  settings.set(key, newest);
});

// ---------------------------------------------------------------------------
// Matching helper
// ---------------------------------------------------------------------------
function matchScore(wantTitle, wantYear, gotTitle, gotYear) {
  const a = normKey(wantTitle, null), b = normKey(gotTitle || '', null);
  if (!a || !b) return 0;
  let s;
  if (a === b) s = 100;
  else {
    const ta = new Set(a.split(' ')), tb = new Set(b.split(' '));
    const inter = [...ta].filter((x) => tb.has(x)).length;
    s = Math.round(80 * inter / Math.max(ta.size, tb.size));
  }
  if (wantYear && gotYear) { const d = Math.abs(wantYear - gotYear); s += d === 0 ? 20 : d === 1 ? 8 : -30; }
  return s;
}

// ---------------------------------------------------------------------------
// Provider: Cinemeta (keyless)
// ---------------------------------------------------------------------------
const CINEMETA = 'https://v3-cinemeta.strem.io';

async function cinemeta(kind, title, year, imdbId) {
  const type = kind === 'show' ? 'series' : 'movie';
  let id = imdbId;
  if (!id) {
    const res = await getJson(`${CINEMETA}/catalog/${type}/top/search=${encodeURIComponent(title)}.json`);
    if (!res) return { error: true };
    let best = null, bestScore = 0;
    for (const m of res.metas || []) {
      const s = matchScore(title, year, m.name, Number(String(m.releaseInfo || '').slice(0, 4)) || null);
      if (s > bestScore) { best = m; bestScore = s; }
    }
    if (!best || bestScore < 70) return null;
    id = best.imdb_id || best.id;
  }
  const res = await getJson(`${CINEMETA}/meta/${type}/${id}.json`);
  if (!res) return { error: true };
  const m = res.meta;
  if (!m || !m.name) return null;
  const big = (u) => (u ? u.replace('/poster/small/', '/poster/medium/') : null);
  const out = {
    source: 'cinemeta', imdb_id: m.imdb_id || id, tmdb_id: m.moviedb_id || null,
    title: m.name, year: Number(String(m.year || m.releaseInfo || '').slice(0, 4)) || null,
    overview: m.description || '', genres: m.genre || m.genres || [],
    cast: (m.cast || []).map((n) => ({ name: n, role: '', photo: null })),
    directors: m.director || [], rating: Number(m.imdbRating) || null,
    runtime: parseInt(m.runtime, 10) || null,
    poster: big(m.poster), backdrop: m.background || null,
    trailer: m.trailers && m.trailers[0] ? m.trailers[0].source : null, premiered: /^\d{4}-\d{2}-\d{2}/.test(m.released || '') ? m.released.slice(0, 10) : null,
  };
  if (kind === 'show') {
    out.episodes = (m.videos || []).filter((v) => v.season >= 0).map((v) => ({
      season: v.season, episode: v.episode ?? v.number, name: v.name || v.title || '',
      overview: v.overview || v.description || '', still: v.thumbnail || null, air_date: (v.released || v.firstAired || '').slice(0, 10) || null,
    }));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Provider: TMDB (optional, needs a free key)
// ---------------------------------------------------------------------------
const TMDB = 'https://api.themoviedb.org/3';
const TMDB_IMG = 'https://image.tmdb.org/t/p';

function tmdbGet(p, params = {}) {
  const key = settings.get('tmdb_key', '');
  const lang = settings.get('meta_lang', 'nl-NL');
  const q = new URLSearchParams({ language: lang, ...params });
  const headers = {};
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`; else q.set('api_key', key);
  return getJson(`${TMDB}${p}?${q}`, { headers });
}

/** Certifications per country out of a TMDB response (films: release_dates, series: content_ratings). */
export function tmdbAge(d, kind) {
  const by = {};
  if (kind === 'show') for (const r of d.content_ratings?.results || []) (by[r.iso_3166_1] ||= []).push(r.rating);
  else for (const r of d.release_dates?.results || []) for (const x of r.release_dates || []) if (x.certification) (by[r.iso_3166_1] ||= []).push(x.certification);
  return pickAge(by);
}

async function tmdb(kind, title, year, imdbId, tmdbId, titleId) {
  const type = kind === 'show' ? 'tv' : 'movie';
  let id = tmdbId;
  if (!id && imdbId) {
    const f = await tmdbGet(`/find/${imdbId}`, { external_source: 'imdb_id' });
    if (!f) return { error: true };
    id = (f[`${type}_results`] || [])[0]?.id;
  }
  if (!id) {
    const params = { query: title };
    if (year) params[kind === 'show' ? 'first_air_date_year' : 'year'] = String(year);
    let res = await tmdbGet(`/search/${type}`, params);
    if (!res) return { error: true };
    if (!(res.results || []).length && year) res = await tmdbGet(`/search/${type}`, { query: title });
    let best = null, bestScore = 0;
    for (const m of (res?.results || []).slice(0, 8)) {
      const y = Number(String(m.release_date || m.first_air_date || '').slice(0, 4)) || null;
      const s = Math.max(matchScore(title, year, m.title || m.name, y), matchScore(title, year, m.original_title || m.original_name, y));
      if (s > bestScore) { best = m; bestScore = s; }
    }
    if (!best || bestScore < 70) return null;
    id = best.id;
  }
  const d = await tmdbGet(`/${type}/${id}`, { append_to_response: `credits,external_ids,videos,${kind === 'show' ? 'content_ratings' : 'release_dates'}`, include_video_language: 'nl,en' });
  if (!d) return { error: true };
  let overview = d.overview || '', tagline = d.tagline || '';
  if (!overview) { const en = await tmdbGet(`/${type}/${id}`, { language: 'en-US' }); if (en) { overview = en.overview || ''; tagline = tagline || en.tagline || ''; } }
  const trailer = (d.videos?.results || []).find((v) => v.site === 'YouTube' && v.type === 'Trailer');
  const out = {
    source: 'tmdb', tmdb_id: d.id, imdb_id: d.imdb_id || d.external_ids?.imdb_id || imdbId || null,
    title: d.title || d.name, year: Number(String(d.release_date || d.first_air_date || '').slice(0, 4)) || null,
    overview, tagline, genres: (d.genres || []).map((g) => g.name),
    cast: (d.credits?.cast || []).slice(0, 20).map((c) => ({ name: c.name, role: c.character || '', photo: c.profile_path ? `${TMDB_IMG}/w185${c.profile_path}` : null })),
    directors: kind === 'show' ? (d.created_by || []).map((c) => c.name) : (d.credits?.crew || []).filter((c) => c.job === 'Director').map((c) => c.name),
    rating: d.vote_average ? Math.round(d.vote_average * 10) / 10 : null,
    runtime: d.runtime || (d.episode_run_time || [])[0] || null,
    poster: d.poster_path ? `${TMDB_IMG}/w500${d.poster_path}` : null,
    backdrop: d.backdrop_path ? `${TMDB_IMG}/w1280${d.backdrop_path}` : null,
    trailer: trailer ? trailer.key : null,
    collection: d.belongs_to_collection ? { id: d.belongs_to_collection.id, name: d.belongs_to_collection.name } : null,
    age: tmdbAge(d, kind), original_title: d.original_title || d.original_name || '', premiered: d.release_date || d.first_air_date || null,
    studio: (kind === 'show' ? d.networks : d.production_companies)?.[0]?.name || '',
  };
  if (kind === 'show') {
    out.episodes = [];
    const own = db.prepare('SELECT DISTINCT season FROM episodes WHERE title_id = ?').all(titleId).map((r) => r.season), known = new Set((d.seasons || []).map((x) => x.season_number));
    // Episodes named by date have the year as season; those are found in the season that ran in that year.
    const byDate = own.filter((x) => x >= 1900 && !known.has(x));
    const have = [...new Set([...own.filter((x) => !byDate.includes(x)), ...(d.seasons || []).filter((x) => { const y = Number(String(x.air_date || '').slice(0, 4)); return byDate.some((b) => b === y || b === y + 1); }).map((x) => x.season_number)])];
    for (const sn of have) {
      const s = await tmdbGet(`/tv/${id}/season/${sn}`);
      for (const e of s?.episodes || []) {
        out.episodes.push({ season: sn, episode: e.episode_number, name: e.name || '', overview: e.overview || '', still: e.still_path ? `${TMDB_IMG}/w400${e.still_path}` : null, air_date: e.air_date || null });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Wikidata: which film series does a film belong to (keyless collections)
// ---------------------------------------------------------------------------
async function wikidataSeries(imdbIds) {
  const out = new Map();
  for (let i = 0; i < imdbIds.length; i += 80) {
    const batch = imdbIds.slice(i, i + 80);
    const query = `SELECT ?imdb ?s ?sLabel WHERE { VALUES ?imdb { ${batch.map((x) => `"${x}"`).join(' ')} } ?f wdt:P345 ?imdb; wdt:P179 ?s. SERVICE wikibase:label { bd:serviceParam wikibase:language "nl,en". } }`;
    const res = await getJson(`https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}`, { headers: { Accept: 'application/sparql-results+json' }, timeout: 30000 });
    if (!res) return null;
    for (const id of batch) out.set(id, []);
    for (const b of res.results?.bindings || []) {
      const label = b.sLabel?.value || '';
      if (!label || /^Q\d+$/.test(label)) continue;
      out.get(b.imdb.value)?.push({ id: b.s.value.split('/').pop(), name: label });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Enrichment
// ---------------------------------------------------------------------------
/** What the admin can edit and lock: field → column. Lists are stored as JSON. */
const FIELDS = { title: 'title', year: 'year', overview: 'overview', tagline: 'tagline', genres: 'genres', cast: 'cast_json', directors: 'directors', rating: 'rating', runtime: 'runtime', poster: 'poster', backdrop: 'backdrop', trailer: 'trailer',
  original_title: 'original_title', sort_title: 'sort_title', studio: 'studio', tags: 'tags', premiered: 'premiered' };
const LISTS = new Set(['genres', 'cast', 'directors', 'tags']);

/**
 * Looks one title up and stores what comes back. Returns true when done, false
 * when a source could not be reached (what is known locally is stored, and it
 * is tried again later).
 */
export async function enrichTitle(title) {
  const pinned = !!title.match_pinned;
  let local = await localInfo(title);
  // The admin said which title this is; a wrong .nfo does not get to contradict that. Its pictures still count.
  if (pinned) { const { poster, backdrop } = local; local = { ...(poster && { poster }), ...(backdrop && { backdrop }) }; }
  const wantTitle = local.title || title.title, wantYear = local.year || title.year;
  const imdbId = local.imdb_id || title.imdb_id, tmdbId = local.tmdb_id || title.tmdb_id;
  const offline = local.localOnly || local.locked;
  let remote = null;
  if (!offline && settings.get('tmdb_key', '')) remote = await tmdb(title.kind, wantTitle, wantYear, imdbId, tmdbId, title.id);
  if (!offline && (!remote || remote.error)) {
    const c = await cinemeta(title.kind, wantTitle, wantYear, imdbId);
    if (c && !c.error) remote = c; else if (!remote) remote = c;
  }
  const failed = !!(remote && remote.error);
  // The title may have been renamed, merged or locked while we were waiting for an answer.
  const cur = db.prepare('SELECT * FROM titles WHERE id = ?').get(title.id);
  if (!cur) return true;
  db.prepare('UPDATE titles SET meta_try_at = ? WHERE id = ?').run(now(), cur.id);
  // Network trouble: leave meta_at empty so it is tried again.
  if (failed && !Object.keys(local).length) return false;
  const r = remote && !failed ? remote : {};
  // On a failed lookup, what an earlier one found stays.
  const old = failed || (!remote && cur.meta_source && cur.meta_source !== 'none') ? { overview: cur.overview, tagline: cur.tagline, genres: json(cur.genres, []), cast: json(cur.cast_json, []), directors: json(cur.directors, []), rating: cur.rating, runtime: cur.runtime, poster: cur.poster, backdrop: cur.backdrop, trailer: cur.trailer } : {};
  const m = {
    title: local.title || r.title || cur.title,
    year: local.year || r.year || cur.year,
    overview: local.overview || r.overview || old.overview || '',
    tagline: local.tagline || r.tagline || old.tagline || '',
    genres: (local.genres?.length ? local.genres : r.genres) || old.genres || [],
    cast: (r.cast?.some((c) => c.photo) ? r.cast : local.cast || r.cast) || old.cast || [],
    directors: (local.directors?.length ? local.directors : r.directors) || old.directors || [],
    rating: r.rating || local.rating || old.rating || null,
    runtime: r.runtime || local.runtime || old.runtime || null,
    poster: local.poster || r.poster || old.poster || null,
    backdrop: local.backdrop || r.backdrop || old.backdrop || null,
    trailer: r.trailer || local.trailer || old.trailer || null,
    original_title: local.original_title || r.original_title || cur.original_title,
    sort_title: local.sort_title || cur.sort_title,
    studio: local.studio || r.studio || cur.studio,
    tags: local.tags || json(cur.tags, []),
    premiered: local.premiered || r.premiered || cur.premiered || null,
  };
  const locked = new Set(json(cur.locked, []));
  const imdb = local.imdb_id || r.imdb_id || cur.imdb_id || null, tmdbNew = local.tmdb_id || r.tmdb_id || cur.tmdb_id || null;
  const collection = r.collection || (local.set ? { id: `nfo:${normKey(local.set)}`, name: local.set } : null) || (failed || !remote ? json(cur.tmdb_collection, null) : null);
  const source = r.source || (failed && cur.meta_source) || (Object.keys(local).some((k) => !['poster', 'backdrop'].includes(k)) ? 'nfo' : 'none');
  let id = cur.id;
  const nfoEpisodes = cur.kind === 'show' && !pinned ? await localEpisodes(cur) : new Set();
  db.transaction(() => {
    // The same film may already exist under its IMDb id (e.g. synced from a linked server).
    const other = imdb && db.prepare('SELECT id FROM titles WHERE kind = ? AND imdb_id = ? AND id != ?').get(cur.kind, imdb, cur.id);
    if (other) { mergeTitles(cur.id, other.id); id = other.id; for (const f of json(db.prepare('SELECT locked FROM titles WHERE id = ?').get(id).locked, [])) locked.add(f); }
    const set = Object.keys(FIELDS).filter((f) => !locked.has(f));
    if (set.length) db.prepare(`UPDATE titles SET ${set.map((f) => `${FIELDS[f]} = ?`).join(', ')} WHERE id = ?`).run(...set.map((f) => (LISTS.has(f) ? JSON.stringify(m[f]) : m[f])), id);
    const age = locked.has('age') ? null : local.age ?? r.age ?? null;
    db.prepare(`UPDATE titles SET imdb_id = ?, tmdb_id = ?, tmdb_collection = ?, meta_source = ?, meta_at = ?, meta_try_at = ?, match_pinned = MAX(match_pinned, ?),
      age = CASE WHEN ? IS NULL OR age_source = 'handmatig' THEN age ELSE ? END, age_source = CASE WHEN ? IS NULL OR age_source = 'handmatig' THEN age_source ELSE ? END WHERE id = ?`)
      .run(imdb, tmdbNew, collection ? JSON.stringify(collection) : null, source, failed ? null : now(), now(), pinned ? 1 : 0, age, age, age, local.age !== undefined ? 'nfo' : 'tmdb', id);
    if (r.episodes) {
      const upd = db.prepare(`UPDATE episodes SET name = CASE WHEN @name != '' AND @keep = 0 THEN @name ELSE name END, overview = CASE WHEN @keep = 1 AND overview != '' THEN overview ELSE @overview END,
        still = CASE WHEN still LIKE 'file:%' THEN still ELSE @still END, air_date = COALESCE(@air_date, air_date) WHERE id = @id`);
      const own = db.prepare('SELECT * FROM episodes WHERE title_id = ?').all(id), byNumber = new Map(own.map((e) => [`${e.season}:${e.episode}`, e])), byDate = new Map(own.filter((e) => e.season >= 1900 && e.air_date).map((e) => [e.air_date, e]));
      for (const e of r.episodes) {
        const mine = byNumber.get(`${e.season}:${e.episode}`) || (e.air_date && byDate.get(e.air_date));
        if (mine) upd.run({ id: mine.id, name: e.name || '', overview: e.overview || '', still: e.still, air_date: e.air_date, keep: nfoEpisodes.has(mine.id) ? 1 : 0 });
      }
    }
  })();
  return !failed;
}

export const metaState = { running: false, done: 0, total: 0 };
const DAY = 86400;
let more = false;

/** Looks up what still needs it. `all`: everything again (the admin's button). */
export async function enrichPending({ all = false } = {}) {
  if (metaState.running) { more = more || !all; return; }
  const local = 'id IN (SELECT title_id FROM files WHERE peer_id IS NULL AND missing_since IS NULL)';
  // New titles; what failed or was not found before (once a day at most); series with episodes that have no
  // text yet (idem); and a small helping of old TMDB data, which its terms ask to refresh within six months.
  const rows = all ? db.prepare(`SELECT id FROM titles WHERE ${local} ORDER BY id`).all() : [
    ...db.prepare(`SELECT id FROM titles WHERE meta_at IS NULL AND (meta_try_at IS NULL OR meta_try_at < ?) AND ${local} ORDER BY id`).all(now() - DAY / 4),
    ...db.prepare(`SELECT id FROM titles WHERE kind = 'show' AND meta_at IS NOT NULL AND meta_source IN ('tmdb', 'cinemeta', 'nfo', 'peer') AND ${local} AND EXISTS (SELECT 1 FROM episodes e WHERE e.title_id = titles.id
      AND e.overview = '' AND e.still IS NULL AND e.added_at > ? AND (e.added_at > titles.meta_at OR titles.meta_at < ?) AND e.id IN (SELECT episode_id FROM files WHERE peer_id IS NULL)) ORDER BY id`).all(now() - 45 * DAY, now() - DAY),
    ...db.prepare(`SELECT id FROM titles WHERE meta_source = 'none' AND meta_at < ? AND ${local} ORDER BY meta_at LIMIT 100`).all(now() - 7 * DAY),
    ...db.prepare(`SELECT id FROM titles WHERE meta_source = 'tmdb' AND meta_at < ? AND ${local} ORDER BY meta_at LIMIT 40`).all(now() - 150 * DAY),
  ];
  Object.assign(metaState, { running: true, done: 0, total: rows.length });
  try {
    for (const t of rows) {
      const fresh = db.prepare('SELECT * FROM titles WHERE id = ?').get(t.id);
      if (fresh) { try { await enrichTitle(fresh); } catch (e) { console.error('[meta]', fresh.title, e.message); } }
      metaState.done++;
    }
    // Film series for the keyless collections. Most films are in none, so the answer is remembered for a while.
    const need = db.prepare(`SELECT id, imdb_id FROM titles WHERE kind = 'movie' AND imdb_id IS NOT NULL AND tmdb_collection IS NULL ${all ? '' : 'AND (series_at IS NULL OR series_at < @old)'}`).all(all ? {} : { old: now() - 30 * DAY });
    if (need.length) {
      const series = await wikidataSeries(need.map((t) => t.imdb_id));
      if (series) {
        const upd = db.prepare('UPDATE titles SET series_json = ?, series_at = ? WHERE id = ?');
        for (const t of need) upd.run(JSON.stringify(series.get(t.imdb_id) || []), now(), t.id);
      }
    }
    // Age ratings for whatever still has none (no TMDB key, or TMDB did not know).
    const unrated = db.prepare(`SELECT id, imdb_id FROM titles WHERE age IS NULL AND imdb_id IS NOT NULL AND ${local} ${all ? '' : 'AND (age_at IS NULL OR age_at < @old)'}`).all(all ? {} : { old: now() - 30 * DAY });
    if (unrated.length) {
      const ages = await wikidataAges(unrated.map((t) => t.imdb_id), getJson);
      if (ages) { const upd = db.prepare("UPDATE titles SET age = ?, age_source = 'wikidata' WHERE id = ? AND age IS NULL"), at = db.prepare('UPDATE titles SET age_at = ? WHERE id = ?'); for (const t of unrated) { at.run(now(), t.id); if (ages.has(t.imdb_id)) upd.run(ages.get(t.imdb_id), t.id); } }
    }
    rebuildCollections();
  } finally { metaState.running = false; }
  if (more) { more = false; await enrichPending(); }
}

onScanFinished(async (state) => { state.phase = 'metadata'; await enrichPending(); });

// ---------------------------------------------------------------------------
// Artwork: fetch once, serve from disk
// ---------------------------------------------------------------------------
const inflight = new Map();

const MAX_IMAGE = 12 * 1024 * 1024;
/** A picture on this disk may only be shown when it lies inside a library folder; anything else is refused. */
export function inLibraryFolder(file) {
  const abs = path.resolve(file);
  return db.prepare('SELECT paths FROM libraries').all().some((l) => json(l.paths, []).some((root) => abs.startsWith(path.resolve(root) + path.sep)));
}

/**
 * Where to find a stored picture. Three kinds of source exist:
 *   file:/…        artwork next to a scanned file (never something a linked server said)
 *   peer:<id>:/…   a picture of a linked server, fetched from that server and nowhere else
 *   http(s)://…    a film database on the public internet
 */
export async function cachedImage(source) {
  if (source.startsWith('file:')) return inLibraryFolder(source.slice(5)) ? { file: source.slice(5) } : null;
  if (!/^(?:https?:\/\/|peer:)/.test(source)) return null;
  const file = dataPath('images', sha256(source).slice(0, 32));
  if (fs.existsSync(file)) return { file };
  if (!inflight.has(source)) {
    inflight.set(source, (async () => {
      try {
        const opts = { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) };
        const r = source.startsWith('peer:') ? await peerPicture(source, opts) : await fetchPublic(source, opts);
        if (!r || !r.ok) return null;
        const buf = await readBytes(r, MAX_IMAGE);
        if (!buf || !sniff(buf)) return null;
        await fs.promises.writeFile(file + '.tmp', buf);
        await fs.promises.rename(file + '.tmp', file);
        return { file };
      } catch { return null; } finally { inflight.delete(source); }
    })());
  }
  return inflight.get(source);
}
let peerPicture = async () => null;
/** federation.js registers how to fetch a picture from a linked server. */
export const setPeerPicture = (fn) => { peerPicture = fn; };

/** The type of a picture by its first bytes, or null when it is not a picture we show. */
export function sniff(buf) {
  if (buf.length < 4) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.readUInt32BE(0) === 0x89504e47) return 'image/png';
  const tag = buf.toString('latin1', 0, 12);
  if (tag.startsWith('GIF8')) return 'image/gif';
  if (tag.startsWith('RIFF') && tag.endsWith('WEBP')) return 'image/webp';
  if (/^ftypavi[fs]$/.test(tag.slice(4))) return 'image/avif';
  return null;
}
/** Sends a picture file, or 404 when it is missing or turns out to be something else. */
export async function sendPicture(reply, file) {
  let buf = null;
  try { if (file && (await fs.promises.stat(file)).size <= 4 * MAX_IMAGE) buf = await fs.promises.readFile(file); } catch { /* missing */ }
  const type = buf && sniff(buf);
  if (!type) return reply.code(404).send({ error: 'Geen afbeelding.' });
  return reply.header('Content-Type', type).header('Cache-Control', 'public, max-age=604800').send(buf);
}

const sendImage = async (reply, source) => sendPicture(reply, (source ? await cachedImage(source) : null)?.file);

/** URL a client can load for a stored artwork source (versioned for caching). */
export const imgUrl = (kind, id, which, source) => (source ? `/api/img/${kind}/${id}/${which}?v=${sha256(source).slice(0, 8)}` : null);

export default async function routes(app) {
  // Artwork is public on purpose: <img> tags and TV image loaders cannot send
  // an Authorization header, and posters are not secrets.
  app.get('/api/img/t/:id/:which', async (req, reply) => {
    const t = db.prepare('SELECT poster, backdrop FROM titles WHERE id = ?').get(req.params.id);
    return sendImage(reply, t && (req.params.which === 'backdrop' ? t.backdrop : t.poster));
  });
  app.get('/api/img/e/:id/still', async (req, reply) => {
    const e = db.prepare('SELECT still FROM episodes WHERE id = ?').get(req.params.id);
    return sendImage(reply, e && e.still);
  });

  app.get('/api/admin/metadata', { preHandler: requireAdmin }, async () => ({
    tmdbKey: settings.get('tmdb_key', '') ? '••••' + settings.get('tmdb_key', '').slice(-4) : '',
    lang: settings.get('meta_lang', 'nl-NL'),
    state: metaState,
    unmatched: db.prepare("SELECT id, kind, title, year FROM titles WHERE (meta_source IS NULL OR meta_source = 'none') AND id IN (SELECT title_id FROM files WHERE peer_id IS NULL) ORDER BY title LIMIT 200").all(),
  }));
  app.put('/api/admin/metadata', { preHandler: requireAdmin }, async (req) => {
    const { tmdbKey, lang } = req.body || {};
    if (typeof tmdbKey === 'string' && !tmdbKey.startsWith('••••')) {
      const key = tmdbKey.trim();
      if (key) {
        const q = key.startsWith('eyJ') ? '' : `?api_key=${encodeURIComponent(key)}`;
        const ok = await getJson(`${TMDB}/configuration${q}`, { headers: key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {} });
        if (!ok) throw new HttpError(400, 'TMDB accepteert deze sleutel niet.');
      }
      settings.set('tmdb_key', key);
    }
    if (typeof lang === 'string' && /^[a-z]{2}-[A-Z]{2}$/.test(lang)) settings.set('meta_lang', lang);
    return { ok: true };
  });
  app.post('/api/admin/metadata/refresh', { preHandler: requireAdmin }, async (req) => {
    enrichPending({ all: !!(req.body && req.body.all) }).catch((e) => console.error('[meta]', e.message));
    return { started: true };
  });
  // The admin's own judgement beats every source; null hands it back to the sources.
  app.put('/api/admin/titles/:id/age', { preHandler: requireAdmin }, async (req) => {
    const age = req.body?.age;
    if (age !== null && ![0, 6, 9, 12, 14, 16, 18].includes(age)) throw new HttpError(400, 'Kies een leeftijd uit de lijst.');
    const r = db.prepare("UPDATE titles SET age = ?, age_source = ? WHERE id = ?").run(age, age === null ? null : 'handmatig', Number(req.params.id));
    if (!r.changes) throw new HttpError(404, 'Titel niet gevonden.');
    return { ok: true };
  });
  app.get('/api/admin/ratings', { preHandler: requireAdmin }, async () => ({
    unrated: db.prepare('SELECT id, kind, title, year FROM titles WHERE age IS NULL AND id IN (SELECT title_id FROM files) ORDER BY title LIMIT 500').all(),
    counts: db.prepare('SELECT age, COUNT(*) n FROM titles WHERE id IN (SELECT title_id FROM files) GROUP BY age ORDER BY age').all(),
  }));

  // Titles this one could be: for a person to pick from.
  app.get('/api/admin/titles/:id/candidates', { preHandler: requireAdmin }, async (req) => {
    const t = db.prepare('SELECT * FROM titles WHERE id = ?').get(Number(req.params.id));
    if (!t) throw new HttpError(404, 'Titel niet gevonden.');
    return { results: await candidates(t.kind, String(req.query.q || '').trim().slice(0, 100) || t.title, Number(req.query.year) || null) };
  });
  // The same for a file that has no title yet.
  app.get('/api/admin/library/search', { preHandler: requireAdmin }, async (req) => {
    const kind = req.query.kind === 'show' ? 'show' : 'movie', term = String(req.query.q || '').trim().slice(0, 100);
    if (term.length < 2) return { local: [], results: [] };
    const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
    return { local: db.prepare("SELECT id, title, year FROM titles WHERE kind = ? AND title LIKE ? ESCAPE '\\' AND id IN (SELECT title_id FROM files) ORDER BY title LIMIT 20").all(kind, like), results: await candidates(kind, term, Number(req.query.year) || null) };
  });

  // "This is that title": by IMDb or TMDB id, or by another title in the library. From then on neither
  // the file name nor an .nfo changes it, and new files with the same name follow.
  app.post('/api/admin/titles/:id/match', { preHandler: requireAdmin }, async (req) => {
    const t = db.prepare('SELECT * FROM titles WHERE id = ?').get(Number(req.params.id)), b = req.body || {};
    if (!t) throw new HttpError(404, 'Titel niet gevonden.');
    const log = (what) => audit('library.match', { user: req.user, ip: req.ip, detail: `${t.title} → ${what}` });
    if (b.titleId) {
      const into = db.prepare('SELECT * FROM titles WHERE id = ? AND kind = ?').get(Number(b.titleId), t.kind);
      if (!into || into.id === t.id) throw new HttpError(404, 'Kies een andere titel van dezelfde soort.');
      mergeTitles(t.id, into.id); rebuildCollections(); log(into.title);
      return { ok: true, titleId: into.id, pending: false };
    }
    const imdb = (String(b.imdb || '').match(/tt\d{6,}/) || [])[0] || null;
    const link = String(b.tmdb || b.imdb || ''), tmdbId = Number((link.match(/themoviedb\.org\/(?:movie|tv)\/(\d+)/i) || link.match(/^\s*(\d{1,9})\s*$/) || [])[1]) || null;
    if (!imdb && !tmdbId) throw new HttpError(400, 'Geef een IMDb-id (tt1234567), een TMDB-nummer of een link.');
    if (!imdb && !settings.get('tmdb_key', '')) throw new HttpError(400, 'Koppelen op TMDB-nummer werkt alleen met een TMDB-sleutel. Gebruik de IMDb-link.');
    const other = db.prepare('SELECT id FROM titles WHERE kind = ? AND id != ? AND ((? IS NOT NULL AND imdb_id = ?) OR (? IS NOT NULL AND tmdb_id = ?))').get(t.kind, t.id, imdb, imdb, tmdbId, tmdbId);
    let id = t.id;
    if (other) { mergeTitles(t.id, other.id); id = other.id; }
    // Stored first, so the choice also holds when the source does not answer right now.
    db.prepare('UPDATE titles SET imdb_id = COALESCE(?, CASE WHEN ? THEN imdb_id END), tmdb_id = COALESCE(?, CASE WHEN ? THEN tmdb_id END), match_pinned = 1, meta_at = NULL, meta_try_at = NULL WHERE id = ?').run(imdb, other ? 1 : 0, tmdbId, other ? 1 : 0, id);
    log(imdb || `tmdb ${tmdbId}`);
    const done = await enrichTitle(db.prepare('SELECT * FROM titles WHERE id = ?').get(id));
    if (!done) db.prepare('UPDATE titles SET meta_try_at = NULL WHERE id = ?').run(id);   // somebody is waiting for this one
    rebuildCollections();
    const left = db.prepare('SELECT id FROM titles WHERE id = ?').get(id) || db.prepare('SELECT id FROM titles WHERE kind = ? AND imdb_id = ?').get(t.kind, imdb);
    return { ok: true, titleId: left ? left.id : id, pending: !done, ...(!done && { message: 'De koppeling is bewaard, maar de bron is nu niet bereikbaar. De gegevens worden later opgehaald.' }) };
  });

  // Editing by hand. What is edited is locked, so the next lookup leaves it alone; `locked` sets the whole list.
  app.get('/api/admin/titles/:id/metadata', { preHandler: requireAdmin }, async (req) => {
    const t = db.prepare('SELECT * FROM titles WHERE id = ?').get(Number(req.params.id));
    if (!t) throw new HttpError(404, 'Titel niet gevonden.');
    return { id: t.id, kind: t.kind, imdbId: t.imdb_id, tmdbId: t.tmdb_id, source: t.meta_source, updatedAt: t.meta_at, pinned: !!t.match_pinned, locked: json(t.locked, []), fields: [...Object.keys(FIELDS), 'age'],
      ...Object.fromEntries(Object.entries(FIELDS).filter(([f]) => !['poster', 'backdrop'].includes(f)).map(([f, c]) => [f, LISTS.has(f) ? json(t[c], []) : t[c]])),
      files: db.prepare('SELECT id, path, pinned, missing_since FROM files WHERE title_id = ? AND peer_id IS NULL ORDER BY path LIMIT 500').all(t.id).map((f) => ({ id: f.id, path: f.path, pinned: !!f.pinned, available: !f.missing_since })) };
  });
  app.put('/api/admin/titles/:id/metadata', { preHandler: requireAdmin }, async (req) => {
    const t = db.prepare('SELECT * FROM titles WHERE id = ?').get(Number(req.params.id)), b = req.body || {};
    if (!t) throw new HttpError(404, 'Titel niet gevonden.');
    const set = {}, bad = (what) => { throw new HttpError(400, `Ongeldige waarde voor ${what}.`); };
    for (const f of ['title', 'overview', 'tagline', 'original_title', 'sort_title', 'studio']) if (b[f] !== undefined) { if (typeof b[f] !== 'string' || b[f].length > 5000) bad(f); set[f] = b[f].trim(); }
    if (set.title === '') bad('title');
    if (b.year !== undefined) { if (b.year !== null && (!Number.isInteger(b.year) || b.year < 1870 || b.year > 2200)) bad('year'); set.year = b.year; }
    if (b.rating !== undefined) { if (b.rating !== null && !(b.rating >= 0 && b.rating <= 10)) bad('rating'); set.rating = b.rating; }
    for (const f of ['genres', 'directors', 'tags']) if (b[f] !== undefined) { if (!Array.isArray(b[f]) || b[f].length > 50 || b[f].some((x) => typeof x !== 'string' || x.length > 100)) bad(f); set[f] = [...new Set(b[f].map((x) => x.trim()).filter(Boolean))]; }
    let locked = new Set(json(t.locked, []));
    if (b.locked !== undefined) { if (!Array.isArray(b.locked) || b.locked.some((f) => !(f in FIELDS) && f !== 'age')) bad('locked'); locked = new Set(b.locked); } else for (const f of Object.keys(set)) locked.add(f);
    db.transaction(() => {
      for (const [f, v] of Object.entries(set)) db.prepare(`UPDATE titles SET ${FIELDS[f]} = ? WHERE id = ?`).run(LISTS.has(f) ? JSON.stringify(v) : v, t.id);
      db.prepare('UPDATE titles SET locked = ?, match_pinned = CASE WHEN ? THEN 0 ELSE match_pinned END WHERE id = ?').run(JSON.stringify([...locked]), b.pinned === false ? 1 : 0, t.id);
    })();
    if (set.title !== undefined || set.year !== undefined) rebuildCollections();
    return { ok: true, locked: [...locked] };
  });

  // Where texts and pictures come from. TMDB's terms ask for this sentence to be shown.
  app.get('/api/about', { preHandler: requireUser }, async () => ({ version: config.version, sources: [
    { name: 'TMDB', url: 'https://www.themoviedb.org', used: !!settings.get('tmdb_key', ''), text: 'This product uses the TMDB API but is not endorsed or certified by TMDB.' },
    { name: 'Cinemeta', url: 'https://www.strem.io', used: true, text: 'Titels, beschrijvingen en posters.' },
    { name: 'Wikidata', url: 'https://www.wikidata.org', used: true, text: 'Filmreeksen en leeftijden (CC0).' },
    { name: 'OpenSubtitles', url: 'https://www.opensubtitles.org', used: true, text: 'Ondertitels zoeken.' },
  ] }));
}

/** Search results to choose from: TMDB when there is a key, otherwise Cinemeta. Throws when neither answers. */
async function candidates(kind, term, year) {
  const type = kind === 'show' ? 'tv' : 'movie';
  let list = null;
  if (settings.get('tmdb_key', '')) {
    const res = await tmdbGet(`/search/${type}`, { query: term });
    list = res && (res.results || []).map((m) => ({ tmdbId: m.id, imdbId: null, title: m.title || m.name, year: Number(String(m.release_date || m.first_air_date || '').slice(0, 4)) || null, overview: m.overview || '', poster: m.poster_path ? `${TMDB_IMG}/w185${m.poster_path}` : null }));
  }
  if (!list || !list.length) {
    const res = await getJson(`${CINEMETA}/catalog/${kind === 'show' ? 'series' : 'movie'}/top/search=${encodeURIComponent(term)}.json`);
    if (!res && !list) throw new HttpError(502, 'De filmdatabase is nu niet bereikbaar.');
    list = (res?.metas || []).filter((m) => /^tt\d+$/.test(m.imdb_id || m.id || '')).map((m) => ({ tmdbId: null, imdbId: m.imdb_id || m.id, title: m.name, year: Number(String(m.releaseInfo || m.year || '').slice(0, 4)) || null, overview: m.description || '', poster: m.poster || null }));
  }
  return list.slice(0, 20).sort((a, b) => matchScore(term, year, b.title, b.year) - matchScore(term, year, a.title, a.year));
}
