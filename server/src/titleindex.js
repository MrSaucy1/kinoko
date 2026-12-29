// A small in-memory table of contents of every title: just what is needed to
// sort, filter and recommend. Reading all rows with their cast and overview
// for each request is what made the home page slow; now only the titles that
// are really shown are read in full.
import { db, json } from './db.js';

let index = null, stale = true, revision = 0;
// Triggers that only live in this connection (nothing of them is stored in the database file) and
// tell when the table of contents is out of date. Kinoko is the only one writing to its database.
db.function('kinoko_titles_changed', () => { stale = true; return 0; });
for (const [table, columns] of [['titles', 'kind, title, year, rating, genres, cast_json, directors, overview, backdrop, added_at'], ['files', 'title_id, peer_id, added_at, missing_since']]) {
  for (const event of ['INSERT', 'DELETE', `UPDATE OF ${columns}`]) {
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS kinoko_${table}_${event.slice(0, 6).toLowerCase()} AFTER ${event} ON main.${table} BEGIN SELECT kinoko_titles_changed(); END`);
  }
}

/**
 * { list, byId, revision }: one entry per title, in order of id.
 *   added       when the newest file arrived
 *   local       number of files on this server; `peers` the linked servers that have it
 *   cast        numbers standing for the first eight names, directors likewise
 *   hero        has what the big banner needs
 *   away        it has files, but none of them is on disk right now
 */
export function titleIndex() {
  if (index && !stale) return index;
  const files = new Map();
  for (const f of db.prepare('SELECT title_id, peer_id, MAX(added_at) added, COUNT(*) n, SUM(missing_since IS NULL) here FROM files GROUP BY title_id, peer_id').all()) {
    const e = files.get(f.title_id) || files.set(f.title_id, { added: 0, local: 0, peers: [], away: true }).get(f.title_id);
    e.added = Math.max(e.added, f.added);
    if (f.here) e.away = false;
    if (f.peer_id === null) e.local += f.n; else e.peers.push(f.peer_id);
  }
  const none = { added: 0, local: 0, peers: [], away: false };
  const names = new Map(), genreLists = new Map();
  const nameId = (n) => { let i = names.get(n); if (i === undefined) names.set(n, i = names.size); return i; };
  const list = [];
  for (const t of db.prepare("SELECT id, kind, title, year, rating, genres, cast_json, directors, (backdrop IS NOT NULL AND backdrop != '' AND overview != '') hero FROM titles ORDER BY id").iterate()) {
    // Thousands of titles share a few hundred genre combinations.
    let genres = genreLists.get(t.genres);
    if (!genres) genreLists.set(t.genres, genres = asList(t.genres));
    list.push({ id: t.id, kind: t.kind, title: t.title, year: t.year, rating: t.rating, genres, hero: !!t.hero,
      cast: asList(t.cast_json).slice(0, 8).map((x) => nameId(x?.name)), directors: asList(t.directors).map(nameId), ...(files.get(t.id) || none) });
  }
  stale = false;
  index = { list, byId: new Map(list.map((t) => [t.id, t])), names: [...names.keys()].filter((n) => typeof n === 'string'), revision: ++revision };
  return index;
}
const asList = (s) => { const v = json(s, []); return Array.isArray(v) ? v : []; };

/** A value worked out from the index, kept until a title or file changes. */
export function derived(work) {
  const cache = new Map();
  return (key) => {
    const ix = titleIndex(), hit = cache.get(key);
    if (hit && hit.revision === ix.revision) return hit.value;
    const value = work(ix, key);
    cache.set(key, { revision: ix.revision, value });
    return value;
  };
}

/** Full rows for these ids, as a Map. */
export function titleRows(ids) {
  const out = new Map(), clean = [...new Set(ids)];
  for (let i = 0; i < clean.length; i += 500) {
    const part = clean.slice(i, i + 500);
    for (const t of db.prepare(`SELECT * FROM titles WHERE id IN (${part.map(() => '?').join(',')})`).all(...part)) out.set(t.id, t);
  }
  return out;
}
