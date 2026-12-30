// The title model: finding or creating the title and episode a file belongs
// to, putting files in their place, and keeping what people watched attached
// to it. Nothing in here ever throws viewing data away by itself: a title
// without files stays (hidden) as long as somebody's progress or list points
// at it, and takes everything up again when the file returns.
import { db, now, settings } from './db.js';
import { normKey, legacyKey, PARSE_VERSION } from './parse.js';

const q = (sql) => db.prepare(sql);
const likeKey = (k) => `${k.replace(/[\\%_]/g, '\\$&')}|%`;

// Keys made before non-Latin letters counted ("|2001" for every Japanese film of that year).
if (Number(settings.get('norm_v', 1)) < PARSE_VERSION) {
  db.transaction(() => {
    const upd = q('UPDATE titles SET norm_key = ? WHERE id = ?');
    for (const t of q('SELECT id, kind, title, year, norm_key FROM titles').all()) {
      for (const y of t.kind === 'show' ? [null] : [t.year, null]) {
        if (legacyKey(t.title, y) !== t.norm_key) continue;
        const key = normKey(t.title, y); if (key !== t.norm_key) upd.run(key, t.id);
        break;
      }
    }
    settings.set('norm_v', PARSE_VERSION);
  })();
}

/** The title these names and ids lead to, or null. */
function findTitle({ kind, title, year = null, imdb_id = null, tmdb_id = null, yearSure = false }) {
  if (imdb_id) { const r = q('SELECT * FROM titles WHERE kind = ? AND imdb_id = ?').get(kind, imdb_id); if (r) return r; }
  if (tmdb_id) { const r = q('SELECT * FROM titles WHERE kind = ? AND tmdb_id = ? ORDER BY id').get(kind, tmdb_id); if (r) return r; }
  // Never join two titles that are known to be different.
  const fits = (r) => r && (!imdb_id || !r.imdb_id || r.imdb_id === imdb_id) && (!tmdb_id || !r.tmdb_id || r.tmdb_id === tmdb_id);
  const byKey = (k) => q('SELECT * FROM titles WHERE kind = ? AND norm_key = ? ORDER BY id').all(kind, k).find(fits)
    || [q('SELECT t.* FROM title_keys k JOIN titles t ON t.id = k.title_id WHERE k.kind = ? AND k.norm_key = ?').get(kind, k)].find(fits) || null;
  const plain = normKey(title);
  const withYear = () => { const l = q("SELECT * FROM titles WHERE kind = ? AND norm_key LIKE ? ESCAPE '\\'").all(kind, likeKey(plain)).filter(fits); return l.length === 1 ? l[0] : null; };
  if (kind === 'movie') return byKey(normKey(title, year)) || (year ? null : withYear());
  // Shows are keyed without a year, since folder names rarely carry one consistently. Only a year in
  // brackets that clearly differs ("Ghosts (2019)" and "Ghosts (2021)") makes it another show.
  if (year && yearSure) {
    const own = byKey(normKey(title, year)); if (own) return own;
    const r = byKey(plain); return r && (!r.year || Math.abs(r.year - year) <= 1) ? r : null;
  }
  return byKey(plain) || withYear();
}
/** The key a new title gets. */
function newKey({ kind, title, year = null, yearSure = false }) {
  if (kind === 'movie') return normKey(title, year);
  const plain = normKey(title);
  return year && yearSure && q("SELECT 1 FROM titles WHERE kind = 'show' AND norm_key = ?").get(plain) ? normKey(title, year) : plain;
}

/**
 * Finds the title a file belongs to, or creates it. Matching goes by id first
 * and falls back to the normalised name, so the same film arriving from the
 * local disk and from a linked server ends up as one title.
 */
export function findOrCreateTitle(want) {
  const { kind, title, year = null, imdb_id = null, tmdb_id = null } = want;
  const row = findTitle(want);
  if (row) return row;
  const id = q('INSERT INTO titles (kind, title, year, norm_key, imdb_id, tmdb_id, added_at) VALUES (?,?,?,?,?,?,?)').run(kind, title, year, newKey(want), imdb_id, tmdb_id, now()).lastInsertRowid;
  return q('SELECT * FROM titles WHERE id = ?').get(id);
}

export function findOrCreateEpisode(titleId, season, episode, name = '', airDate = null) {
  q('INSERT INTO episodes (title_id, season, episode, name, air_date, added_at) VALUES (?,?,?,?,?,?) ON CONFLICT(title_id, season, episode) DO NOTHING').run(titleId, season, episode, name, airDate, now());
  return q('SELECT * FROM episodes WHERE title_id = ? AND season = ? AND episode = ?').get(titleId, season, episode);
}

// ---------------------------------------------------------------------------
// Viewing data
// ---------------------------------------------------------------------------
/** Moves progress and viewing time from one title/episode to another. Where both exist, the latest position and "watched" win. */
function moveProgress(fromTitle, fromEp, toTitle, toEp) {
  if (fromTitle === toTitle && fromEp === toEp) return;
  for (const p of q('SELECT * FROM progress WHERE title_id = ? AND episode_id = ?').all(fromTitle, fromEp)) {
    q(`INSERT INTO progress (user_id, title_id, episode_id, position, duration, watched, updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(user_id, title_id, episode_id) DO UPDATE SET
        position = CASE WHEN excluded.updated_at > updated_at THEN excluded.position ELSE position END,
        duration = CASE WHEN excluded.updated_at > updated_at THEN excluded.duration ELSE duration END,
        watched = MAX(watched, excluded.watched), updated_at = MAX(updated_at, excluded.updated_at)`)
      .run(p.user_id, toTitle, toEp, p.position, p.duration, p.watched, p.updated_at);
  }
  q('DELETE FROM progress WHERE title_id = ? AND episode_id = ?').run(fromTitle, fromEp);
  q(`INSERT INTO watch_log (user_id, title_id, episode_id, day, seconds) SELECT user_id, ?, ?, day, seconds FROM watch_log WHERE title_id = ? AND episode_id = ?
    ON CONFLICT(user_id, title_id, episode_id, day) DO UPDATE SET seconds = seconds + excluded.seconds`).run(toTitle, toEp, fromTitle, fromEp);
  q('DELETE FROM watch_log WHERE title_id = ? AND episode_id = ?').run(fromTitle, fromEp);
}

/**
 * Folds title `fromId` into `intoId`, with everything people attached to it.
 * `remember`: files with the old name lead to `intoId` from now on.
 */
export const mergeTitles = db.transaction((fromId, intoId, { remember = true } = {}) => {
  if (fromId === intoId) return;
  const from = q('SELECT * FROM titles WHERE id = ?').get(fromId);
  if (!from) return;
  for (const ep of q('SELECT * FROM episodes WHERE title_id = ?').all(fromId)) {
    const target = findOrCreateEpisode(intoId, ep.season, ep.episode, ep.name, ep.air_date);
    q('UPDATE files SET episode_id = ?, title_id = ? WHERE episode_id = ?').run(target.id, intoId, ep.id);
    q('UPDATE OR IGNORE file_episodes SET episode_id = ? WHERE episode_id = ?').run(target.id, ep.id);
    moveProgress(fromId, ep.id, intoId, target.id);
  }
  q('UPDATE files SET title_id = ? WHERE title_id = ?').run(intoId, fromId);
  q('UPDATE extras SET title_id = ? WHERE title_id = ?').run(intoId, fromId);
  // The film itself (episode 0), and progress of episodes that no longer exist.
  for (const { episode_id: e } of q('SELECT episode_id FROM progress WHERE title_id = ? UNION SELECT episode_id FROM watch_log WHERE title_id = ?').all(fromId, fromId)) moveProgress(fromId, e, intoId, e);
  for (const t of ['mylist', 'list_items', 'series_prefs', 'collection_items']) q(`UPDATE OR IGNORE ${t} SET title_id = ? WHERE title_id = ?`).run(intoId, fromId);
  q('UPDATE title_keys SET title_id = ? WHERE title_id = ?').run(intoId, fromId);
  if (remember) rememberName(from.kind, from.norm_key, intoId);
  q('DELETE FROM titles WHERE id = ?').run(fromId);
});

/** From now on this name leads to this title. */
export function rememberName(kind, key, titleId) {
  if (q('SELECT 1 FROM titles WHERE id = ? AND norm_key = ?').get(titleId, key)) return;
  q('INSERT INTO title_keys (kind, norm_key, title_id) VALUES (?,?,?) ON CONFLICT(kind, norm_key) DO UPDATE SET title_id = excluded.title_id').run(kind, key, titleId);
}

// ---------------------------------------------------------------------------
// Files in their place
// ---------------------------------------------------------------------------
export const episodesOf = (file) => (file.episode_id ? [file.episode_id, ...q('SELECT episode_id FROM file_episodes WHERE file_id = ? ORDER BY ord').all(file.id).map((r) => r.episode_id)] : []);
/**
 * The other episodes of the file in which `episodeId` was just played. An episode can also be there on its own; the
 * player says which file it was, or else the length tells. `ok(file)`: may this viewer have played it?
 */
export function alsoInFile(episodeId, { fileId = 0, duration = 0, ok = () => true } = {}) {
  const files = q('SELECT * FROM files WHERE episode_id = ? OR id IN (SELECT file_id FROM file_episodes WHERE episode_id = ?) ORDER BY id').all(episodeId, episodeId).filter(ok);
  const off = (f) => Math.abs((f.duration || 0) - duration);
  const file = files.find((f) => f.id === Number(fileId)) || files.sort((a, b) => off(a) - off(b))[0];
  return file ? episodesOf(file).filter((e) => e !== episodeId) : [];
}
const carried = (epId) => !!q('SELECT 1 FROM files WHERE episode_id = ? UNION ALL SELECT 1 FROM file_episodes WHERE episode_id = ? LIMIT 1').get(epId, epId);

function setEpisodes(fileId, eps) {
  q('DELETE FROM file_episodes WHERE file_id = ?').run(fileId);
  eps.slice(1).forEach((e, i) => q('INSERT OR IGNORE INTO file_episodes (file_id, episode_id, ord) VALUES (?,?,?)').run(fileId, e, i + 1));
}
/** Records the episodes of a file that was just inserted (its first one is files.episode_id). */
export const initEpisodes = setEpisodes;

/**
 * Moves an existing file to a title and episodes (ids). When that leaves the
 * old episode or title without any file, viewing data moves along.
 */
export const placeFile = db.transaction((file, titleId, eps) => {
  const old = episodesOf(file);
  if (file.title_id === titleId && old.join() === eps.join()) return false;
  q('UPDATE files SET title_id = ?, episode_id = ? WHERE id = ?').run(titleId, eps[0] ?? null, file.id);
  setEpisodes(file.id, eps);
  old.forEach((e, i) => { if (!eps.includes(e) && !carried(e)) moveProgress(file.title_id, e, titleId, eps[Math.min(i, eps.length - 1)] ?? 0); });
  if (file.title_id !== titleId && !q('SELECT 1 FROM files WHERE title_id = ?').get(file.title_id)) mergeTitles(file.title_id, titleId, { remember: false });
  return true;
});

/**
 * The title for a parsed name. `file` is the row when the file is already
 * known: if all files of its title now carry the new name, the title is renamed
 * in place, so its id (and with it every link in an app) stays the same.
 */
export function titleFor(want, file, parse) {
  const found = findTitle(want);
  if (found) {
    // An id in the folder name that we did not have yet: look the title up again with it.
    if ((want.imdb_id && !found.imdb_id) || (want.tmdb_id && !found.tmdb_id)) {
      q('UPDATE titles SET imdb_id = COALESCE(imdb_id, ?), tmdb_id = COALESCE(tmdb_id, ?), meta_at = NULL, meta_try_at = NULL WHERE id = ?').run(want.imdb_id ?? null, want.tmdb_id ?? null, found.id);
    }
    return found;
  }
  if (file) {
    const t = q('SELECT * FROM titles WHERE id = ?').get(file.title_id);
    const key = normKey(want.title, want.year ?? null);
    const others = q('SELECT id, path, peer_id FROM files WHERE title_id = ? AND id != ?').all(t.id, file.id);
    if (t.kind === want.kind && others.every((o) => { if (o.peer_id) return false; const p = parse(o.path); return p && normKey(p.title, p.year ?? null) === key; })) {
      if (t.match_pinned) rememberName(t.kind, newKey(want), t.id);
      else {
        q('UPDATE titles SET title = ?, year = ?, norm_key = ?, imdb_id = ?, tmdb_id = ?, meta_at = NULL, meta_try_at = NULL WHERE id = ?').run(want.title, want.year ?? null, newKey(want), want.imdb_id ?? null, want.tmdb_id ?? null, t.id);
      }
      return q('SELECT * FROM titles WHERE id = ?').get(t.id);
    }
  }
  return findOrCreateTitle(want);
}

// ---------------------------------------------------------------------------
// Tidying
// ---------------------------------------------------------------------------
const STATE = ['progress', 'mylist', 'list_items', 'watch_log', 'series_prefs'];
const NO_FILES = 'NOT EXISTS (SELECT 1 FROM files WHERE title_id = titles.id)';
const IN_USE = `(${STATE.map((t) => `id IN (SELECT title_id FROM ${t})`).join(' OR ')})`;

/** Removes episodes and titles without a file that nobody has watched or listed. The rest stays, hidden, for when the file returns. */
export function pruneOrphans() {
  q(`DELETE FROM episodes WHERE id NOT IN (SELECT episode_id FROM files WHERE episode_id IS NOT NULL) AND id NOT IN (SELECT episode_id FROM file_episodes)
    AND id NOT IN (SELECT episode_id FROM progress) AND id NOT IN (SELECT episode_id FROM watch_log)`).run();
  q(`DELETE FROM titles WHERE ${NO_FILES} AND NOT ${IN_USE}`).run();
}
/** Titles that only exist because somebody's viewing data points at them. */
export const keptTitles = (limit = 500) => q(`SELECT id, kind, title, year FROM titles WHERE ${NO_FILES} ORDER BY title LIMIT ?`).all(limit);
/** The admin's deliberate choice: forget them, viewing data included. */
export const forgetKept = () => q(`DELETE FROM titles WHERE ${NO_FILES}`).run().changes;
