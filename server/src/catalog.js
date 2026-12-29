// Everything the clients browse: home rows, detail pages, search, My List,
// recommendations and Watch Night.
import { db, now, json, settings, HttpError } from './db.js';
import { requireUser } from './auth.js';
import { imgUrl } from './metadata.js';
import { QUALITIES } from './stream.js';
import { EXTRA_LABEL } from './library.js';
import { scopeFor, visibleTitles, canSeeExtra, fileSql, requireTitle, isUnavailable } from './access.js';
import { ageLabel } from './ratings.js';
import { titleIndex, titleRows, derived } from './titleindex.js';
import { searchTitles } from './search.js';

/** Functions here take a user row; an id is accepted too (tests, older callers). */
const asUser = (u) => (u && typeof u === 'object' ? u : db.prepare('SELECT * FROM users WHERE id = ?').get(u) || null);
/** `vis` is the set of title ids a user may see, or null for everything. */
const seen = (vis, id) => !vis || vis.has(id);

const GENRE_NL = {
  action: 'Actie', adventure: 'Avontuur', animation: 'Animatie', comedy: 'Komedie', crime: 'Misdaad', documentary: 'Documentaire',
  drama: 'Drama', family: 'Familie', fantasy: 'Fantasy', history: 'Historisch', horror: 'Horror', music: 'Muziek', musical: 'Musical',
  mystery: 'Mysterie', romance: 'Romantiek', 'sci-fi': 'Sciencefiction', 'science fiction': 'Sciencefiction', thriller: 'Thriller',
  war: 'Oorlog', western: 'Western', biography: 'Biografie', sport: 'Sport', 'tv movie': 'Tv-film', 'film-noir': 'Film noir',
  short: 'Korte film', 'reality-tv': 'Reality', 'talk-show': 'Talkshow', 'game-show': 'Spelshow', news: 'Nieuws', kids: 'Kinderen',
  'action & adventure': 'Actie & Avontuur', 'sci-fi & fantasy': 'Sci-Fi & Fantasy', 'war & politics': 'Oorlog & Politiek',
};
export const genreName = (g) => GENRE_NL[String(g).toLowerCase()] || g;
const genresOf = (t) => [...new Set(json(t.genres, []).map(genreName))];
const shownGenres = new WeakMap();
/** The same for an entry of the title index (those share their genre lists, so each is translated once). */
function indexGenres(t) {
  let g = shownGenres.get(t.genres);
  if (!g) shownGenres.set(t.genres, g = [...new Set(t.genres.map(genreName))]);
  return g;
}
/** Cards for entries of the title index, in the same order. */
function cards(entries) {
  const rows = titleRows(entries.map((t) => t.id));
  return entries.filter((t) => rows.has(t.id)).map((t) => card(rows.get(t.id)));
}

export function resolutionLabel(f) {
  if (f.height >= 2000 || f.width >= 3800) return '4K';
  if (f.height >= 1000 || f.width >= 1900) return '1080p';
  if (f.height >= 700 || f.width >= 1260) return '720p';
  return f.height ? `${f.height}p` : 'SD';
}

export function card(t) {
  return {
    id: t.id, kind: t.kind, title: t.title, available: !isUnavailable(t.id), year: t.year, rating: t.rating, runtime: t.runtime, age: ageLabel(t.age),
    genres: genresOf(t), overview: t.overview,
    poster: imgUrl('t', t.id, 'poster', t.poster), backdrop: imgUrl('t', t.id, 'backdrop', t.backdrop),
  };
}

const peerNames = () => new Map(db.prepare('SELECT id, name FROM peers').all().map((p) => [p.id, p.name]));

/** Files of a movie/episode as selectable versions; the best one (highest bitrate) first. */
export function versions(files, peers = peerNames()) {
  const own = settings.get('server_name');
  return files
    .filter((f) => !f.missing_since)
    .sort((a, b) => b.bitrate - a.bitrate || (a.peer_id ? 1 : 0) - (b.peer_id ? 1 : 0) || b.height - a.height || (a.part || 0) - (b.part || 0))
    .map((f, i) => {
      const s = json(f.streams, { audio: [], subs: [] });
      return {
        fileId: f.id, best: i === 0,
        server: { id: f.peer_id || 0, name: f.peer_id ? (peers.get(f.peer_id) || 'Gekoppelde server') : own, local: !f.peer_id },
        resolution: resolutionLabel(f), width: f.width, height: f.height, bitrate: f.bitrate, size: f.size, duration: f.duration,
        vcodec: f.vcodec, acodec: f.acodec, container: f.container, hdr: !!f.hdr, edition: f.edition || '', part: f.part || 0,
        audio: s.audio || [], subs: (s.subs || []).map((x) => ({ lang: x.lang, title: x.title })),
        // Lower qualities are transcoded on the server that holds the file.
        qualities: ['original', ...Object.keys(QUALITIES).filter((q) => QUALITIES[q].height < (f.height || 99999)).sort((a, b) => b - a)],
      };
    });
}

/** The episodes of a series this scope can see, in order; with `here` only those with a file that is on disk now. */
const episodesOf = (titleId, scope, here = false) => {
  const ok = `f.title_id = ? AND ${fileSql(scope)}${here ? ' AND f.missing_since IS NULL' : ''}`;
  return db.prepare(`SELECT * FROM episodes WHERE title_id = ? AND id IN (SELECT f.episode_id FROM files f WHERE ${ok}
    UNION SELECT x.episode_id FROM file_episodes x JOIN files f ON f.id = x.file_id WHERE ${ok}) ORDER BY season, episode`).all(titleId, titleId, titleId);
};

function progressMap(userId, titleId) {
  return new Map(db.prepare('SELECT * FROM progress WHERE user_id = ? AND title_id = ?').all(userId, titleId).map((p) => [p.episode_id, p]));
}

const progressOf = (p) => (p ? { position: p.position, duration: p.duration, watched: !!p.watched, updatedAt: p.updated_at } : null);

const sameFile = (a, b) => !db.prepare('SELECT 1 FROM files WHERE episode_id = ? LIMIT 1').get(b)
  && !!db.prepare('SELECT 1 FROM file_episodes x JOIN files f ON f.id = x.file_id WHERE x.episode_id = ? AND (f.episode_id = ? OR EXISTS (SELECT 1 FROM file_episodes y WHERE y.file_id = f.id AND y.episode_id = ?)) LIMIT 1').get(b, a, a);
/** For a show: the episode to resume, or the first unwatched one. */
function nextUp(episodes, prog) {
  let latest = null;   // of episodes seen at the same moment (one file) the last one
  for (const e of episodes) { const p = prog.get(e.id); if (p && (!latest || p.updated_at >= latest.p.updated_at)) latest = { e, p }; }
  // Nobody starts a series with its specials.
  if (!latest) return episodes.find((e) => e.season > 0) || episodes[0] || null;
  if (!latest.p.watched) return latest.e;
  let i = episodes.indexOf(latest.e);
  // "S01E01-E02" was one file: having seen it, both are done.
  while (episodes[i + 1] && sameFile(episodes[i].id, episodes[i + 1].id)) i++;
  return episodes[i + 1] || null;
}

/** Entries of the title index that resemble title `id`, best first. */
function similarTo(id, limit = 12, vis = null) {
  const ix = titleIndex(), t = ix.byId.get(id);
  if (!t) return [];
  const g = new Set(t.genres), c = new Set(t.cast), d = new Set(t.directors);
  const colMates = new Set(db.prepare('SELECT title_id FROM collection_items WHERE collection_id IN (SELECT collection_id FROM collection_items WHERE title_id = ?)').all(id).map((r) => r.title_id));
  const scored = [];
  for (const o of ix.list) {
    if (o === t || o.away || !seen(vis, o.id)) continue;
    let s = 0;
    for (const x of o.genres) if (g.has(x)) s += 2;
    for (const x of o.cast) if (c.has(x)) s += 3;
    for (const x of o.directors) if (d.has(x)) s += 2;
    if (colMates.has(o.id)) s += 5;
    if (o.kind === t.kind) s += 1;
    if (s >= 3) scored.push({ o, s: s + (o.rating || 0) / 10 });
  }
  return scored.sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.o);
}

/**
 * Everything about one title. A long-running series is large (every episode with every version), so a
 * client can ask for one season at a time: `season` is a number, or 'next' for the one to continue with.
 * All seasons are then listed with their `count`, but only that one has its episodes filled in.
 */
export function titleDetail(id, who, { season = null } = {}) {
  const user = asUser(who), userId = user ? user.id : null;
  const scope = scopeFor(user), vis = visibleTitles(scope);
  const t = db.prepare('SELECT * FROM titles WHERE id = ?').get(id);
  if (!t || !seen(vis, t.id)) throw new HttpError(404, 'Titel niet gevonden.');
  const peers = peerNames();
  const prog = userId ? progressMap(userId, t.id) : new Map();
  const out = {
    ...card(t), tagline: t.tagline, cast: json(t.cast_json, []), directors: json(t.directors, []), trailer: t.trailer, imdbId: t.imdb_id,
    inList: userId ? !!db.prepare('SELECT 1 FROM mylist WHERE user_id = ? AND title_id = ?').get(userId, t.id) : false,
    collections: db.prepare('SELECT c.id, c.name FROM collections c JOIN collection_items i ON i.collection_id = c.id WHERE i.title_id = ?').all(t.id),
    similar: cards(similarTo(t.id, 12, vis)),
    extras: db.prepare('SELECT id, name, kind, duration, library_id, title_id FROM extras WHERE title_id = ? ORDER BY kind, name').all(t.id)
      .filter((x) => canSeeExtra(scope, x)).map((x) => ({ id: x.id, name: x.name, kind: x.kind, label: EXTRA_LABEL[x.kind] || 'Extra', duration: x.duration })),
  };
  if (userId && t.kind === 'show') {
    const p = db.prepare('SELECT audio_lang, sub_lang FROM series_prefs WHERE user_id = ? AND title_id = ?').get(userId, t.id);
    out.prefs = { audioLang: p?.audio_lang || '', subLang: p?.sub_lang || '' };
  }
  const filesOf = (where, ...args) => db.prepare(`SELECT f.* FROM files f WHERE f.title_id = ? AND ${fileSql(scope)} ${where} ORDER BY f.id`).all(t.id, ...args);
  if (!out.available) {
    const since = db.prepare(`SELECT MIN(f.missing_since) s FROM files f WHERE f.title_id = ? AND ${fileSql(scope)}`).get(t.id).s;
    out.unavailable = { since, message: 'Deze titel is tijdelijk niet beschikbaar: de bestanden zijn niet gevonden op de server.' };
  }
  if (t.kind === 'movie') {
    out.versions = versions(filesOf(''), peers);
    const p = prog.get(0);
    out.progress = progressOf(p);
  } else {
    const eps = episodesOf(t.id, scope, true), nu = nextUp(eps, prog), here = new Set(eps.map((e) => e.id));
    // Apps expect every listed episode to be playable; the ones that are away get a list of their own.
    const away = episodesOf(t.id, scope).filter((e) => !here.has(e.id));
    if (away.length) out.unavailableEpisodes = away.map(({ id, season, episode, name }) => ({ id, season, episode, name }));
    out.nextUp = nu ? { episodeId: nu.id, season: nu.season, episode: nu.episode } : null;
    const counts = new Map();
    for (const e of eps) counts.set(e.season, (counts.get(e.season) || 0) + 1);
    let only = null;
    if (season !== null) only = counts.has(Number(season)) ? Number(season) : nu ? nu.season : eps[0]?.season ?? null;
    const byEp = new Map();
    const inSeason = 'SELECT id FROM episodes WHERE title_id = ? AND season = ?';
    const files = only === null ? filesOf('') : filesOf(`AND (f.episode_id IN (${inSeason}) OR f.id IN (SELECT file_id FROM file_episodes WHERE episode_id IN (${inSeason})))`, t.id, only, t.id, only);
    const add = (ep, f) => { if (!byEp.has(ep)) byEp.set(ep, []); byEp.get(ep).push(f); };
    for (const f of files) add(f.episode_id, f);
    // A file with several episodes counts for each of them.
    const byId = new Map(files.map((f) => [f.id, f]));
    for (const x of db.prepare('SELECT x.file_id, x.episode_id FROM file_episodes x JOIN files f ON f.id = x.file_id WHERE f.title_id = ?').all(t.id)) if (byId.has(x.file_id)) add(x.episode_id, byId.get(x.file_id));
    const seasons = new Map([...counts].map(([n, count]) => [n, { season: n, count, episodes: [] }]));
    for (const e of eps) {
      if (only !== null && e.season !== only) continue;
      const v = versions(byEp.get(e.id), peers);
      const p = prog.get(e.id);
      seasons.get(e.season).episodes.push({
        id: e.id, season: e.season, episode: e.episode, name: e.name || `Aflevering ${e.episode}`, overview: e.overview, airDate: e.air_date,
        still: imgUrl('e', e.id, 'still', e.still), duration: v[0]?.duration || 0, versions: v,
        progress: progressOf(p),
      });
    }
    out.seasons = [...seasons.values()];
    if (only !== null) out.season = only;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------
function seeded(seed) { let x = seed | 0 || 1; return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return ((x >>> 0) % 100000) / 100000; }; }
function shuffle(list, rnd = Math.random) { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

function continueWatching(userId, scope = { all: true }, vis = null) {
  const rows = db.prepare(`SELECT p.*, MAX(p.updated_at) latest FROM progress p WHERE p.user_id = ? GROUP BY p.title_id ORDER BY latest DESC LIMIT 30`).all(userId);
  const out = [], titles = titleRows(rows.map((p) => p.title_id));
  for (const p of rows) {
    const t = titles.get(p.title_id);
    if (!t || !seen(vis, t.id)) continue;
    if (t.kind === 'movie') {
      if (p.watched || p.position < 30) continue;
      out.push({ ...card(t), resume: { position: p.position, duration: p.duration } });
    } else {
      const prog = progressMap(userId, t.id), nu = nextUp(episodesOf(t.id, scope), prog);
      if (!nu) continue;
      const ep = prog.get(nu.id);
      out.push({ ...card(t), available: episodesOf(t.id, scope, true).some((e) => e.id === nu.id), resume: { episodeId: nu.id, season: nu.season, episode: nu.episode, name: nu.name, position: ep && !ep.watched ? ep.position : 0, duration: ep ? ep.duration : 0 } });
    }
  }
  return out.slice(0, 20);
}

function tasteProfile(userId) {
  const genres = new Map(), seen = new Set(), { byId } = titleIndex();
  for (const p of db.prepare('SELECT DISTINCT title_id FROM progress WHERE user_id = ? UNION SELECT title_id FROM mylist WHERE user_id = ?').all(userId, userId)) {
    const t = byId.get(p.title_id);
    if (!t) continue;
    seen.add(p.title_id);
    for (const g of t.genres) genres.set(g, (genres.get(g) || 0) + 1);
  }
  return { genres, seen };
}

/** Ids of what somebody saved and may (still) see, the newest first. */
const ownList = (userId, vis, kind = null) => db.prepare(`SELECT t.id FROM mylist m JOIN titles t ON t.id = m.title_id WHERE m.user_id = ? ${kind ? 'AND t.kind = ?' : ''} ORDER BY m.added_at DESC`).all(userId, ...(kind ? [kind] : [])).filter((t) => seen(vis, t.id));

export function home(who, kind = null) {
  const user = asUser(who), userId = user.id;
  const scope = scopeFor(user), vis = visibleTitles(scope), ix = titleIndex();
  const mine = ix.list.filter((t) => seen(vis, t.id)), every = kind ? mine.filter((t) => t.kind === kind) : mine;
  // What is away for now stays in "continue" and the own list, but is not recommended.
  const all = every.filter((t) => !t.away);
  const newest = (a, b) => b.added - a.added;
  const day = Math.floor(Date.now() / 86400000);
  const rnd = seeded(day * 31 + userId);
  const rows = [];
  const kids = !!(scope.kids && user.kids_home);
  // Rows are put together from the index; which titles to read in full is only known at the end.
  const push = (id, title, entries, extra = {}) => { if (entries.length) rows.push({ id, title, entries, ...extra }); };
  const pushReady = (id, title, items, extra = {}) => { if (items.length) rows.push({ id, title, items, ...extra }); };

  pushReady('continue', 'Verder kijken', continueWatching(userId, scope, vis).filter((c) => !kind || c.kind === kind), { style: 'wide' });
  push('recent', 'Nieuw toegevoegd', all.slice().sort(newest).slice(0, 20));

  push('mylist', 'Mijn lijst', ownList(userId, vis, kind));

  const taste = tasteProfile(userId);
  // The children's home stays simple: continue, new, own list and a few genres.
  if (taste.genres.size && !kids) {
    const rec = all.filter((t) => !taste.seen.has(t.id))
      .map((t) => ({ t, s: t.genres.reduce((n, g) => n + (taste.genres.get(g) || 0), 0) + (t.rating || 5) / 5 + rnd() }))
      .filter((x) => x.s > 2).sort((a, b) => b.s - a.s).slice(0, 20);
    push('foryou', 'Aanbevolen voor jou', rec.map((x) => x.t));
    const last = db.prepare('SELECT title_id FROM progress WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1').get(userId);
    const lastT = last && ix.byId.get(last.title_id);
    if (lastT && seen(vis, lastT.id)) push('because', `Omdat je ${lastT.title} keek`, similarTo(lastT.id, 16, vis).filter((t) => !kind || t.kind === kind));
  }

  if (kind !== 'show' && !kids) {
    const cols = db.prepare('SELECT c.*, (SELECT COUNT(*) FROM collection_items WHERE collection_id = c.id) n FROM collections c ORDER BY n DESC, name LIMIT 30').all();
    pushReady('collections', 'Collecties', cols.map((c) => collectionCard(c, vis)).filter((c) => c.count >= 2), { style: 'collection' });
  }

  if (!kids) push('top', 'Hoog gewaardeerd', all.filter((t) => t.rating >= 7.5).sort((a, b) => b.rating - a.rating).slice(0, 20));

  // One row per genre that has enough in it; order rotates per day so home feels fresh.
  const byGenre = new Map();
  for (const t of all) for (const g of indexGenres(t)) { if (!byGenre.has(g)) byGenre.set(g, []); byGenre.get(g).push(t); }
  const genreRows = [...byGenre.entries()].filter(([, l]) => l.length >= 3);
  for (const [g, l] of shuffle(genreRows, rnd).slice(0, kids ? 4 : 10)) push(`genre:${g}`, g, shuffle(l, rnd).slice(0, 20), { genre: g });

  const peers = peerNames();
  for (const [pid, name] of scope.peers && !kids ? peers : []) {
    push(`peer:${pid}`, `Gedeeld door ${name}`, shuffle(all.filter((t) => !t.local && t.peers.includes(pid)), rnd).slice(0, 20));
  }

  const hero = shuffle(all.filter((t) => t.hero).sort(newest).slice(0, 30), rnd).slice(0, 6);
  const full = titleRows([...rows.flatMap((r) => r.entries || []), ...hero].map((t) => t.id));
  const show = (entries) => entries.filter((t) => full.has(t.id)).map((t) => card(full.get(t.id)));
  return {
    hero: show(hero).map((c) => ({ ...c, trailer: kids ? null : full.get(c.id).trailer || null })),
    rows: rows.map(({ id, title, entries, items, ...extra }) => ({ id, title, items: items || show(entries), ...extra })),
    genres: [...byGenre.keys()].sort((a, b) => a.localeCompare(b)),
    // Nothing at all to see here, whatever filter is on; a filter that happens to match nothing is not an empty server.
    empty: mine.length === 0, unavailable: every.length - all.length, kids,
  };
}

// ---------------------------------------------------------------------------
// Browsing and searching
// ---------------------------------------------------------------------------
const byTitle = new Intl.Collator();
/** Place of every title in alphabetical order; sorting thousands of names again for each page is a waste. */
const titleOrder = derived((ix) => new Map(ix.list.slice().sort((a, b) => byTitle.compare(a.title, b.title)).map((t, i) => [t.id, i])));
const SORTS = {
  title: () => { const place = titleOrder(''); return (a, b) => place.get(a.id) - place.get(b.id); },
  recent: () => (a, b) => b.added - a.added,
  rating: () => (a, b) => (b.rating || 0) - (a.rating || 0),
  year: () => (a, b) => (b.year || 0) - (a.year || 0),
};
// The same borders as resolutionLabel().
const RESOLUTIONS = {
  '4k': '(f.height >= 2000 OR f.width >= 3800)',
  '1080p': '(f.height < 2000 AND f.width < 3800 AND (f.height >= 1000 OR f.width >= 1900))',
  '720p': '(f.height < 1000 AND f.width < 1900 AND (f.height >= 700 OR f.width >= 1260))',
  sd: '(f.height < 700 AND f.width < 1260)',
};
const KINDS = ['movie', 'show'];
const number = (v) => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** Ids of titles that still have something to watch: a film not seen, a series with an episode not seen. */
function unwatchedTitles(userId, scope, entries) {
  const done = new Set(db.prepare('SELECT title_id FROM progress WHERE user_id = ? AND episode_id = 0 AND watched = 1').all(userId).map((r) => r.title_id));
  const started = new Set(db.prepare('SELECT DISTINCT title_id FROM progress WHERE user_id = ? AND episode_id > 0 AND watched = 1').all(userId).map((r) => r.title_id));
  const left = new Set(db.prepare(`SELECT DISTINCT f.title_id id FROM files f WHERE f.title_id IN (SELECT title_id FROM progress WHERE user_id = ? AND episode_id > 0 AND watched = 1) AND f.episode_id IS NOT NULL AND ${fileSql(scope)}
    AND NOT EXISTS (SELECT 1 FROM progress p WHERE p.user_id = ? AND p.title_id = f.title_id AND p.episode_id = f.episode_id AND p.watched = 1)`).all(userId, userId).map((r) => r.id));
  return new Set(entries.filter((t) => (t.kind === 'movie' ? !done.has(t.id) : !started.has(t.id) || left.has(t.id))).map((t) => t.id));
}

/**
 * Titles for the grids. Without `limit` it answers like it always did: the first 500 and the total.
 * With `limit` (at most 500) and `offset` a client can walk through everything. Filters: kind, genre,
 * year or yearFrom/yearTo, minRating, resolution (4k, 1080p, 720p, sd), library, unwatched=1.
 * Sorting: title, recent, rating, year; reverse=1 turns it around. With `q` the best match comes first.
 */
export function browse(user, query = {}) {
  const { kind, genre, q, sort = 'title' } = query;
  const scope = scopeFor(user), vis = visibleTitles(scope), ix = titleIndex();
  const year = number(query.year), from = year ?? number(query.yearFrom), to = year ?? number(query.yearTo), min = number(query.minRating);
  let list = ix.list.filter((t) => seen(vis, t.id) && (!KINDS.includes(kind) || t.kind === kind) && (!genre || indexGenres(t).includes(genre))
    && (from === null || t.year >= from) && (to === null || (t.year && t.year <= to)) && (min === null || t.rating >= min));

  // What a file must look like. Only files this user may see count, so a filter never tells more than the overview does.
  const want = [], library = number(query.library), resolution = String(query.resolution || '').toLowerCase();
  if (library !== null) want.push(`f.peer_id IS NULL AND f.library_id = ${Math.trunc(library)}`);
  if (Object.hasOwn(RESOLUTIONS, resolution)) want.push(RESOLUTIONS[resolution]);
  if (want.length) {
    const ids = new Set(db.prepare(`SELECT DISTINCT f.title_id id FROM files f WHERE ${want.join(' AND ')} AND ${fileSql(scope)}`).all().map((r) => r.id));
    list = list.filter((t) => ids.has(t.id));
  }
  if (query.unwatched === '1' || query.unwatched === 'true') { const ids = unwatchedTitles(user.id, scope, list); list = list.filter((t) => ids.has(t.id)); }

  if (String(q || '').trim()) list = searchTitles(q, list, indexGenres);
  else {
    list.sort((Object.hasOwn(SORTS, sort) ? SORTS[sort] : SORTS.title)());
    if (query.reverse === '1' || query.reverse === 'true') list.reverse();
  }
  const limit = number(query.limit) === null ? 500 : Math.max(1, Math.min(500, Math.trunc(Number(query.limit)))), offset = Math.max(0, Math.trunc(number(query.offset) || 0));
  return { items: cards(list.slice(offset, offset + limit)), total: list.length, offset, limit };
}

/** What there is to choose from in the filters, for what this user can see. */
export function browseFilters(user, kind = null) {
  const scope = scopeFor(user), vis = visibleTitles(scope);
  const list = titleIndex().list.filter((t) => seen(vis, t.id) && (!KINDS.includes(kind) || t.kind === kind)), ids = new Set(list.map((t) => t.id));
  const genres = new Map(), years = new Set();
  for (const t of list) { if (t.year) years.add(t.year); for (const g of indexGenres(t)) genres.set(g, (genres.get(g) || 0) + 1); }
  const has = (where) => db.prepare(`SELECT DISTINCT f.title_id id FROM files f WHERE ${where} AND ${fileSql(scope)}`).all().some((r) => ids.has(r.id));
  return {
    total: list.length, genres: [...genres].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name)),
    years: [...years].sort((a, b) => b - a),
    resolutions: Object.keys(RESOLUTIONS).filter((r) => has(RESOLUTIONS[r])),
    libraries: db.prepare("SELECT id, name FROM libraries WHERE type != 'music' ORDER BY name COLLATE NOCASE").all().filter((l) => has(`f.peer_id IS NULL AND f.library_id = ${l.id}`)),
    sorts: Object.keys(SORTS),
  };
}

function collectionCard(c, vis = null) {
  const items = db.prepare('SELECT t.id, t.poster, t.backdrop FROM collection_items i JOIN titles t ON t.id = i.title_id WHERE i.collection_id = ? ORDER BY i.ord').all(c.id).filter((i) => seen(vis, i.id));
  const withPoster = items.filter((i) => i.poster), withBackdrop = items.filter((i) => i.backdrop);
  return {
    id: c.id, kind: 'collection', title: c.name, count: items.length,
    posters: withPoster.slice(0, 3).map((i) => imgUrl('t', i.id, 'poster', i.poster)),
    backdrop: withBackdrop.length ? imgUrl('t', withBackdrop[0].id, 'backdrop', withBackdrop[0].backdrop) : null,
  };
}

// ---------------------------------------------------------------------------
// Watch Night
// ---------------------------------------------------------------------------
const THEMES = {
  kerst: { name: 'Kerstavond', tagline: 'Dekentje, warme chocomel en een kerstklassieker.', particle: 'snow', colors: ['#c8a2ff', '#ff5d8f'],
    genres: ['Family', 'Comedy', 'Fantasy', 'Romance'], words: /\b(christmas|kerst|santa|kerstman|xmas|noel|grinch|elf|north pole|noordpool|holiday|snowman|sneeuwpop)\b/i,
    ids: ['tt0099785', 'tt0104431', 'tt0319343', 'tt0314331', 'tt0457939', 'tt0095016', 'tt0170016', 'tt0338348', 'tt4729430', 'tt0107688', 'tt0038650', 'tt0087363', 'tt0099487', 'tt2294629'] },
  halloween: { name: 'Griezelnacht', tagline: 'Lichten uit. Deur op slot. Succes.', particle: 'bats', colors: ['#b266ff', '#ff7a1a'],
    genres: ['Horror', 'Thriller', 'Mystery'], words: /\b(halloween|ghost|spook|haunted|witch|heks|vampire|vampier|zombie|demon|exorcis|nightmare|curse|vloek|monster|killer|moordenaar)\b/i,
    ids: ['tt0077651', 'tt0117571', 'tt0107120', 'tt1457767', 'tt1396484', 'tt5052448', 'tt6644200', 'tt0327597', 'tt0094721', 'tt0087332', 'tt0070047', 'tt7784604', 'tt0081505', 'tt0107688'] },
  valentijn: { name: 'Valentijnsavond', tagline: 'Voor twee. Of voor één, met extra popcorn.', particle: 'hearts', colors: ['#ff6fb5', '#b388ff'],
    genres: ['Romance', 'Comedy', 'Drama', 'Musical'], words: /\b(love|liefde|romance|romantic|wedding|bruiloft|heart|hart|valentine|kiss|kus|verliefd)\b/i,
    ids: ['tt0332280', 'tt0120338', 'tt3783958', 'tt0414387', 'tt0125439', 'tt1570728', 'tt0147800', 'tt2194499', 'tt0098635', 'tt0314331', 'tt0211915', 'tt5726616'] },
  winter: { name: 'Winteravond', tagline: 'Koud buiten, warm binnen. Tijd voor een winterfilm.', particle: 'snow', colors: ['#a78bfa', '#7dd3fc'],
    genres: ['Fantasy', 'Family', 'Adventure', 'Drama', 'Animation'], words: /\b(winter|snow|sneeuw|ice|ijs|frozen|arctic|blizzard|cold|mountain|berg|ski|yeti|north|noord)\b/i,
    ids: ['tt2294629', 'tt4520988', 'tt0081505', 'tt0116282', 'tt1663202', 'tt0268380', 'tt0241527', 'tt0363771', 'tt0099487', 'tt4729430', 'tt3281548', 'tt0245429', 'tt1109624', 'tt4468740'] },
  lente: { name: 'Lente-avond', tagline: 'Alles bloeit weer op — ook je watchlist.', particle: 'petals', colors: ['#d8b4fe', '#86efac'],
    genres: ['Romance', 'Comedy', 'Animation', 'Family', 'Musical'], words: /\b(spring|lente|garden|tuin|bloom|flower|bloem|paris|parijs|easter|pasen|rabbit|konijn|new beginning)\b/i,
    ids: ['tt0211915', 'tt0096283', 'tt0045152', 'tt1109624', 'tt4468740', 'tt0414387', 'tt2194499', 'tt0432283', 'tt0125439', 'tt3783958'] },
  zomer: { name: 'Zomeravond', tagline: 'Ramen open, lang licht, grote blockbusters.', particle: 'fireflies', colors: ['#c084fc', '#fbbf24'],
    genres: ['Adventure', 'Action', 'Comedy', 'Musical', 'Animation'], words: /\b(summer|zomer|beach|strand|island|eiland|ocean|oceaan|sea|zee|surf|vacation|vakantie|road trip|sun|zon|shark|haai|pirate|piraat)\b/i,
    ids: ['tt0795421', 'tt0073195', 'tt0077631', 'tt3521164', 'tt0266543', 'tt0325980', 'tt1745960', 'tt1392190', 'tt0275847', 'tt5726616'] },
  herfst: { name: 'Herfstavond', tagline: 'Regen tegen het raam, kaarsje aan, film erop.', particle: 'leaves', colors: ['#b794f6', '#f59e0b'],
    genres: ['Mystery', 'Drama', 'Crime', 'Fantasy', 'Thriller'], words: /\b(autumn|fall|herfst|school|college|detective|mystery|mysterie|murder|moord|rain|regen|forest|bos|magic|magie|wizard|tovenaar)\b/i,
    ids: ['tt0097165', 'tt8946378', 'tt0432283', 'tt0119217', 'tt0098635', 'tt0241527', 'tt0327597', 'tt3281548', 'tt0094721', 'tt0245429'] },
};

export function themeFor(date = new Date()) {
  const m = date.getMonth() + 1, d = date.getDate();
  if ((m === 12 && d >= 6 && d <= 26)) return 'kerst';
  if (m === 10 && d >= 18) return 'halloween';
  if (m === 2 && d >= 7 && d <= 14) return 'valentijn';
  if (m === 12 || m <= 2) return 'winter';
  if (m <= 5) return 'lente';
  if (m <= 8) return 'zomer';
  return 'herfst';
}

/** How well every film fits a theme, for everyone; who watched what is added per user. */
const themeScores = derived((ix, id) => {
  const theme = THEMES[id], ids = new Set(theme.ids), genres = new Set(theme.genres.map(genreName));
  return db.prepare("SELECT id, title, overview, imdb_id FROM titles WHERE kind = 'movie' ORDER BY id").all().map((t) => {
    let s = 0;
    if (t.imdb_id && ids.has(t.imdb_id)) s += 10;
    if (theme.words.test(t.title)) s += 5; else if (theme.words.test(t.overview)) s += 3;
    for (const g of indexGenres(ix.byId.get(t.id))) if (genres.has(g)) s += 1;
    return { id: t.id, s };
  });
});

export function watchNight(who, { exclude = [], themeId = null } = {}) {
  const user = asUser(who), userId = user.id, vis = visibleTitles(scopeFor(user));
  const id = THEMES[themeId] ? themeId : themeFor();
  const theme = THEMES[id];
  const watched = new Set(db.prepare('SELECT title_id FROM progress WHERE user_id = ? AND watched = 1 AND episode_id = 0').all(userId).map((r) => r.title_id));
  const ix = titleIndex();
  const scored = themeScores(id).filter((x) => seen(vis, x.id) && !ix.byId.get(x.id).away).map((x) => ({ id: x.id, s: x.s - (watched.has(x.id) ? 1 : 0) })).sort((a, b) => b.s - a.s);
  // The pool is everything that clearly fits; topped up so there is always something to roll.
  let pool = scored.filter((x) => x.s >= 3);
  if (pool.length < 9) pool = scored.slice(0, Math.max(9, pool.length));
  const skip = new Set(exclude.map(Number));
  let candidates = pool.filter((x) => !skip.has(x.id));
  if (candidates.length < 3) candidates = pool;
  // Weighted draw: better fits come up more often, but anything in the pool can.
  const picks = [];
  const bag = candidates.slice();
  while (picks.length < 3 && bag.length) {
    const total = bag.reduce((n, x) => n + x.s + 2, 0);
    let r = Math.random() * total, i = 0;
    for (; i < bag.length - 1; i++) { r -= bag[i].s + 2; if (r <= 0) break; }
    picks.push(bag.splice(i, 1)[0]);
  }
  const reel = shuffle(pool).slice(0, 14), rows = titleRows([...picks, ...reel].map((x) => x.id));
  return {
    theme: { id, name: theme.name, tagline: theme.tagline, particle: theme.particle, colors: theme.colors },
    picks: picks.map((x) => ({ ...card(rows.get(x.id)), fit: x.s >= 10 ? 'klassieker' : x.s >= 3 ? 'past bij het seizoen' : 'verrassing' })),
    // Posters the client spins through during the roll animation.
    reel: reel.map((x) => imgUrl('t', x.id, 'poster', rows.get(x.id).poster)).filter(Boolean),
    poolSize: pool.length,
  };
}

// ---------------------------------------------------------------------------
export default async function routes(app) {
  app.get('/api/home', { preHandler: requireUser }, async (req) => home(req.user, ['movie', 'show'].includes(req.query.kind) ? req.query.kind : null));

  app.get('/api/titles/:id', { preHandler: requireUser }, async (req) => titleDetail(Number(req.params.id), req.user, { season: req.query.season ?? null }));

  app.get('/api/browse', { preHandler: requireUser }, async (req) => browse(req.user, req.query));
  app.get('/api/browse/filters', { preHandler: requireUser }, async (req) => browseFilters(req.user, req.query.kind));

  app.get('/api/collections', { preHandler: requireUser }, async (req) => {
    const vis = visibleTitles(scopeFor(req.user));
    return { items: db.prepare('SELECT * FROM collections ORDER BY name').all().map((c) => collectionCard(c, vis)).filter((c) => c.count >= (vis ? 1 : 0)) };
  });
  app.get('/api/collections/:id', { preHandler: requireUser }, async (req) => {
    const c = db.prepare('SELECT * FROM collections WHERE id = ?').get(req.params.id);
    if (!c) throw new HttpError(404, 'Collectie niet gevonden.');
    const vis = visibleTitles(scopeFor(req.user));
    const items = db.prepare('SELECT t.* FROM collection_items i JOIN titles t ON t.id = i.title_id WHERE i.collection_id = ? ORDER BY i.ord').all(c.id).filter((t) => seen(vis, t.id));
    if (vis && !items.length) throw new HttpError(404, 'Collectie niet gevonden.');
    return { ...collectionCard(c, vis), items: items.map(card) };
  });

  // Audio and subtitle language the user chose for a series; applied to the next episodes.
  app.put('/api/titles/:id/prefs', { preHandler: requireUser }, async (req) => {
    const id = Number(req.params.id);
    requireTitle(req.user, id);
    const lang = (v) => (typeof v === 'string' && /^[a-z]{2,3}$|^off$|^$/.test(v) ? v : null);
    const prev = db.prepare('SELECT audio_lang, sub_lang FROM series_prefs WHERE user_id = ? AND title_id = ?').get(req.user.id, id) || { audio_lang: '', sub_lang: '' };
    const audio = req.body?.audioLang === undefined ? prev.audio_lang : lang(req.body.audioLang);
    const sub = req.body?.subLang === undefined ? prev.sub_lang : lang(req.body.subLang);
    if (audio === null || sub === null || audio === 'off') throw new HttpError(400, 'Ongeldige taal.');
    db.prepare(`INSERT INTO series_prefs (user_id, title_id, audio_lang, sub_lang, updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(user_id, title_id) DO UPDATE SET audio_lang = excluded.audio_lang, sub_lang = excluded.sub_lang, updated_at = excluded.updated_at`).run(req.user.id, id, audio, sub, now());
    return { audioLang: audio, subLang: sub };
  });

  app.get('/api/mylist', { preHandler: requireUser }, async (req) => {
    const items = cards(ownList(req.user.id, visibleTitles(scopeFor(req.user)), KINDS.includes(req.query.kind) ? req.query.kind : null));
    return { items, total: items.length };
  });
  app.put('/api/mylist/:id', { preHandler: requireUser }, async (req) => {
    requireTitle(req.user, req.params.id);
    db.prepare('INSERT OR IGNORE INTO mylist (user_id, title_id, added_at) VALUES (?,?,?)').run(req.user.id, req.params.id, now());
    return { inList: true };
  });
  app.delete('/api/mylist/:id', { preHandler: requireUser }, async (req) => {
    db.prepare('DELETE FROM mylist WHERE user_id = ? AND title_id = ?').run(req.user.id, req.params.id);
    return { inList: false };
  });

  app.get('/api/watchnight', { preHandler: requireUser }, async (req) => watchNight(req.user, {
    exclude: String(req.query.exclude || '').split(',').filter(Boolean), themeId: req.query.theme,
  }));
}
