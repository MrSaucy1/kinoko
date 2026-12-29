// What happens to files that are no longer on disk. A network share that is
// not mounted looks exactly like an empty folder, so "gone" is never taken at
// face value:
//   1. a missing file is only marked (missing_since) and hidden or greyed out;
//   2. after a waiting period it is removed;
//   3. when a library folder is unreachable, empty or suddenly much smaller,
//      nothing there is removed at all until it is back or the admin confirms.
// Used for films and series (files) and music (tracks).
import path from 'node:path';
import { db, now, settings, HttpError } from './db.js';
import { emit } from './webhooks.js';

const MANY = 10, SHARE = 0.25;   // "suddenly much smaller": at least 10 files and more than a quarter at once
export const under = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

export const missingDays = () => { const n = Number(settings.get('missing_days', 30)); return Number.isInteger(n) && n >= 0 && n <= 3650 ? n : 30; };
export function setMissingDays(v) {
  const n = Number(v);
  if (v === null || v === '' || !Number.isInteger(n) || n < 0 || n > 3650) throw new HttpError(400, 'Kies een aantal dagen tussen 0 (nooit opruimen) en 3650.');
  settings.set('missing_days', n);
}

/** SQL: nobody liked, listed or played this track. */
export const NOT_LOVED = 'id NOT IN (SELECT track_id FROM music_likes) AND id NOT IN (SELECT track_id FROM playlist_items) AND id NOT IN (SELECT track_id FROM music_plays)';

const REASON = {
  unreachable: (g) => `De map ${g.root} is niet bereikbaar. Is de schijf of netwerkmap gekoppeld?`,
  empty: (g) => `De map ${g.root} is leeg, terwijl er eerst ${g.total} bestanden stonden. Is de schijf of netwerkmap gekoppeld?`,
  many: (g) => `In ${g.root} zijn ineens ${g.missing} van de ${g.total} bestanden weg.`,
};
export const guards = () => db.prepare('SELECT g.*, l.name library, l.type FROM scan_guards g JOIN libraries l ON l.id = g.library_id ORDER BY g.since').all()
  .map((g) => ({ libraryId: g.library_id, library: g.library, type: g.type, root: g.root, reason: g.reason, missing: g.missing, total: g.total, since: g.since, message: `${REASON[g.reason](g)} Er wordt niets opgeruimd; voortgang en lijsten blijven bewaard.` }));

/**
 * Settles one library folder after a scan.
 *   table    'files' | 'tracks'
 *   rows     every known row in this folder (id, path, missing_since), as it was before the scan
 *   found    Set of paths seen on disk
 *   failed   folders that could not be read: nothing is concluded about what is in them
 *   ok       the folder itself could be read
 *   partial  only part of the folder was scanned
 */
export const settleRoot = db.transaction(({ table, lib, root, rows, found, failed = [], ok = true, partial = false, total = rows.length }) => {
  const t = now();
  const mark = db.prepare(`UPDATE ${table} SET missing_since = ? WHERE id = ?`);
  const absent = rows.filter((r) => !found.has(r.path) && !failed.some((d) => under(r.path, d)));
  const fresh = absent.filter((r) => r.missing_since === null);
  for (const r of fresh) mark.run(t, r.id);
  const guard = db.prepare('SELECT * FROM scan_guards WHERE library_id = ? AND root = ?').get(lib.id, root);
  const many = (gone, all) => gone >= MANY && gone > all * SHARE;

  let reason = null, missing = absent.length;
  if (!ok) reason = rows.length ? 'unreachable' : null;
  else if (!partial && rows.length && !rows.some((r) => found.has(r.path)) && !failed.length && found.size === 0) reason = 'empty';
  else if (guard && partial) ({ reason, missing } = guard);   // a look at one folder says nothing about the whole
  else if (guard && many(absent.length, rows.length)) reason = 'many';
  else if (many(fresh.length, partial ? total : rows.filter((r) => r.missing_since === null).length)) { reason = 'many'; missing = fresh.length; }

  if (reason) {
    db.prepare(`INSERT INTO scan_guards (library_id, root, reason, missing, total, since) VALUES (?,?,?,?,?,?)
      ON CONFLICT(library_id, root) DO UPDATE SET reason = excluded.reason, missing = excluded.missing, total = excluded.total`).run(lib.id, root, reason, missing, partial && guard ? guard.total : total, t);
    if (!guard) {
      const text = REASON[reason]({ root, missing, total });
      console.warn(`[scan] ${lib.name}: ${text} Er wordt niets opgeruimd.`);
      emit('error', { text: `${lib.name}: ${text} Er wordt niets opgeruimd.` });
    }
    return { guarded: true, missing };
  }
  if (guard) {
    // Back again. What is still missing now gets the full waiting period from here.
    db.prepare('DELETE FROM scan_guards WHERE library_id = ? AND root = ?').run(lib.id, root);
    for (const r of absent) mark.run(t, r.id);
    return { guarded: false, missing };
  }
  const days = missingDays();
  // Likes, playlists and history hang on the track itself, so a track that has any is not removed by waiting alone.
  // (For films they hang on the title, which outlives its files; see titles.js.)
  const loved = table === 'tracks' ? `AND ${NOT_LOVED}` : '';
  if (!partial && days > 0) for (const r of absent) if (r.missing_since !== null && r.missing_since < t - days * 86400) db.prepare(`DELETE FROM ${table} WHERE id = ? ${loved}`).run(r.id);
  return { guarded: false, missing };
});

/** The admin confirms that missing files are really gone. Optionally only in one library or folder. */
export const cleanMissing = db.transaction(({ libraryId = null, root = null } = {}) => {
  let n = 0;
  for (const table of ['files', 'tracks']) {
    for (const r of db.prepare(`SELECT id, path, library_id FROM ${table} WHERE peer_id IS NULL AND missing_since IS NOT NULL`).all()) {
      if ((libraryId && r.library_id !== libraryId) || (root && !under(r.path, root))) continue;
      db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(r.id); n++;
    }
  }
  db.prepare(`DELETE FROM scan_guards WHERE (? IS NULL OR library_id = ?) AND (? IS NULL OR root = ?)`).run(libraryId, libraryId, root, root);
  return n;
});
