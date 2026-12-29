// The straightforward version of home, similar titles and browse as Kinoko had it before the title
// index: every row read in full, everything worked out per request. Slow, but easy to trust, so it
// is the yardstick the fast version is held against in snelheid.test.js. (Rows come in order of id;
// before, a filtered overview left the order among equals to SQLite.)
import { db, json } from '../src/db.js';
import { card, genreName } from '../src/catalog.js';
import { imgUrl } from '../src/metadata.js';
import { scopeFor, visibleTitles, fileSql, unavailableTitles } from '../src/access.js';

const asUser = (u) => (u && typeof u === 'object' ? u : db.prepare('SELECT * FROM users WHERE id = ?').get(u) || null);
const seen = (vis, id) => !vis || vis.has(id);
const genresOf = (t) => [...new Set(json(t.genres, []).map(genreName))];
const peerNames = () => new Map(db.prepare('SELECT id, name FROM peers').all().map((p) => [p.id, p.name]));

function progressMap(userId, titleId) {
  return new Map(db.prepare('SELECT * FROM progress WHERE user_id = ? AND title_id = ?').all(userId, titleId).map((p) => [p.episode_id, p]));
}

/** For a show: the episode to resume, or the first unwatched one. */
function nextUp(episodes, prog) {
  let latest = null;
  for (const e of episodes) { const p = prog.get(e.id); if (p && (!latest || p.updated_at > latest.p.updated_at)) latest = { e, p }; }
  if (!latest) return episodes.find((e) => e.season > 0) || episodes[0] || null;
  if (!latest.p.watched) return latest.e;
  const i = episodes.indexOf(latest.e);
  return episodes[i + 1] || null;
}

export function similarTo(t, limit = 12, vis = null) {
  const g = new Set(json(t.genres, [])), c = new Set(json(t.cast_json, []).slice(0, 8).map((x) => x.name)), d = new Set(json(t.directors, []));
  const colMates = new Set(db.prepare('SELECT title_id FROM collection_items WHERE collection_id IN (SELECT collection_id FROM collection_items WHERE title_id = ?)').all(t.id).map((r) => r.title_id));
  const scored = [], away = unavailableTitles();
  for (const o of db.prepare('SELECT * FROM titles WHERE id != ?').all(t.id)) {
    if (!seen(vis, o.id) || away.has(o.id)) continue;
    let s = 0;
    for (const x of json(o.genres, [])) if (g.has(x)) s += 2;
    for (const x of json(o.cast_json, []).slice(0, 8)) if (c.has(x.name)) s += 3;
    for (const x of json(o.directors, [])) if (d.has(x)) s += 2;
    if (colMates.has(o.id)) s += 5;
    if (o.kind === t.kind) s += 1;
    if (s >= 3) scored.push({ o, s: s + (o.rating || 0) / 10 });
  }
  return scored.sort((a, b) => b.s - a.s).slice(0, limit).map((x) => card(x.o));
}

function seeded(seed) { let x = seed | 0 || 1; return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return ((x >>> 0) % 100000) / 100000; }; }
function shuffle(list, rnd = Math.random) { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

function continueWatching(userId, scope = { all: true }, vis = null) {
  const rows = db.prepare(`SELECT p.*, MAX(p.updated_at) latest FROM progress p WHERE p.user_id = ? GROUP BY p.title_id ORDER BY latest DESC LIMIT 30`).all(userId);
  const out = [];
  for (const p of rows) {
    const t = db.prepare('SELECT * FROM titles WHERE id = ?').get(p.title_id);
    if (!t || !seen(vis, t.id)) continue;
    if (t.kind === 'movie') {
      if (p.watched || p.position < 30) continue;
      out.push({ ...card(t), resume: { position: p.position, duration: p.duration } });
    } else {
      const eps = db.prepare(`SELECT * FROM episodes WHERE title_id = ? AND id IN (SELECT f.episode_id FROM files f WHERE ${fileSql(scope)}) ORDER BY season, episode`).all(t.id);
      const nu = nextUp(eps, progressMap(userId, t.id));
      if (!nu) continue;
      const ep = db.prepare('SELECT * FROM progress WHERE user_id = ? AND title_id = ? AND episode_id = ?').get(userId, t.id, nu.id);
      out.push({ ...card(t), resume: { episodeId: nu.id, season: nu.season, episode: nu.episode, name: nu.name, position: ep && !ep.watched ? ep.position : 0, duration: ep ? ep.duration : 0 } });
    }
  }
  return out.slice(0, 20);
}

function tasteProfile(userId) {
  const genres = new Map(), seen = new Set();
  for (const p of db.prepare('SELECT DISTINCT title_id FROM progress WHERE user_id = ? UNION SELECT title_id FROM mylist WHERE user_id = ?').all(userId, userId)) {
    const t = db.prepare('SELECT genres FROM titles WHERE id = ?').get(p.title_id);
    if (!t) continue;
    seen.add(p.title_id);
    for (const g of json(t.genres, [])) genres.set(g, (genres.get(g) || 0) + 1);
  }
  return { genres, seen };
}

export function home(who, kind = null) {
  const user = asUser(who), userId = user.id;
  const scope = scopeFor(user), vis = visibleTitles(scope);
  const where = kind ? 'WHERE kind = ?' : '';
  const args = kind ? [kind] : [];
  const every = db.prepare(`SELECT t.*, (SELECT MAX(added_at) FROM files WHERE title_id = t.id) file_added,
    (SELECT COUNT(*) FROM files WHERE title_id = t.id AND peer_id IS NULL) local_files FROM titles t ${where} ORDER BY t.id`).all(...args).filter((t) => seen(vis, t.id));
  const away = unavailableTitles(), all = every.filter((t) => !away.has(t.id));
  const day = Math.floor(Date.now() / 86400000);
  const rnd = seeded(day * 31 + userId);
  const rows = [];
  const kids = !!(scope.kids && user.kids_home);
  const push = (id, title, items, extra = {}) => { if (items.length) rows.push({ id, title, items, ...extra }); };

  const cont = continueWatching(userId, scope, vis).filter((c) => !kind || c.kind === kind);
  push('continue', 'Verder kijken', cont, { style: 'wide' });

  const recent = all.slice().sort((a, b) => (b.file_added || 0) - (a.file_added || 0)).slice(0, 20);
  push('recent', 'Nieuw toegevoegd', recent.map(card));

  const list = db.prepare(`SELECT t.* FROM mylist m JOIN titles t ON t.id = m.title_id WHERE m.user_id = ? ${kind ? 'AND t.kind = ?' : ''} ORDER BY m.added_at DESC`).all(userId, ...args).filter((t) => seen(vis, t.id));
  push('mylist', 'Mijn lijst', list.map(card));

  const taste = tasteProfile(userId);
  // The children's home stays simple: continue, new, own list and a few genres.
  if (taste.genres.size && !kids) {
    const rec = all.filter((t) => !taste.seen.has(t.id))
      .map((t) => ({ t, s: json(t.genres, []).reduce((n, g) => n + (taste.genres.get(g) || 0), 0) + (t.rating || 5) / 5 + rnd() }))
      .filter((x) => x.s > 2).sort((a, b) => b.s - a.s).slice(0, 20);
    push('foryou', 'Aanbevolen voor jou', rec.map((x) => card(x.t)));
    const last = db.prepare('SELECT title_id FROM progress WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1').get(userId);
    const lastT = last && db.prepare('SELECT * FROM titles WHERE id = ?').get(last.title_id);
    if (lastT && seen(vis, lastT.id)) push('because', `Omdat je ${lastT.title} keek`, similarTo(lastT, 16, vis).filter((c) => !kind || c.kind === kind));
  }

  if (kind !== 'show' && !kids) {
    const cols = db.prepare('SELECT c.*, (SELECT COUNT(*) FROM collection_items WHERE collection_id = c.id) n FROM collections c ORDER BY n DESC, name LIMIT 30').all();
    push('collections', 'Collecties', cols.map((c) => collectionCard(c, vis)).filter((c) => c.count >= 2), { style: 'collection' });
  }

  if (!kids) push('top', 'Hoog gewaardeerd', all.filter((t) => t.rating >= 7.5).sort((a, b) => b.rating - a.rating).slice(0, 20).map(card));

  // One row per genre that has enough in it; order rotates per day so home feels fresh.
  const byGenre = new Map();
  for (const t of all) for (const g of genresOf(t)) { if (!byGenre.has(g)) byGenre.set(g, []); byGenre.get(g).push(t); }
  const genreRows = [...byGenre.entries()].filter(([, l]) => l.length >= 3);
  for (const [g, l] of shuffle(genreRows, rnd).slice(0, kids ? 4 : 10)) push(`genre:${g}`, g, shuffle(l, rnd).slice(0, 20).map(card), { genre: g });

  const peers = peerNames();
  for (const [pid, name] of scope.peers && !kids ? peers : []) {
    const theirs = all.filter((t) => !t.local_files && db.prepare('SELECT 1 FROM files WHERE title_id = ? AND peer_id = ?').get(t.id, pid));
    push(`peer:${pid}`, `Gedeeld door ${name}`, shuffle(theirs, rnd).slice(0, 20).map(card));
  }

  const heroPool = all.filter((t) => t.backdrop && t.overview);
  const hero = shuffle(heroPool.sort((a, b) => (b.file_added || 0) - (a.file_added || 0)).slice(0, 30), rnd).slice(0, 6).map((t) => ({ ...card(t), trailer: t.trailer || null }));
  return { hero: kids ? hero.map((x) => ({ ...x, trailer: null })) : hero, rows, genres: [...byGenre.keys()].sort((a, b) => a.localeCompare(b)), empty: every.length === 0, unavailable: every.length - all.length, kids };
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

export function browse(user, query = {}) {
  const { kind, genre, q, sort = 'title' } = query;
  let rows = db.prepare(`SELECT t.*, (SELECT MAX(added_at) FROM files WHERE title_id = t.id) file_added FROM titles t ${['movie', 'show'].includes(kind) ? 'WHERE kind = ?' : ''} ORDER BY t.id`)
    .all(...(['movie', 'show'].includes(kind) ? [kind] : []));
  const vis = visibleTitles(scopeFor(user));
  rows = rows.filter((t) => seen(vis, t.id));
  if (genre) rows = rows.filter((t) => genresOf(t).includes(genre));
  if (q) {
    const needle = String(q).toLowerCase().trim();
    rows = rows.map((t) => {
      const title = t.title.toLowerCase();
      let s = title === needle ? 100 : title.startsWith(needle) ? 60 : title.includes(needle) ? 40 : 0;
      if (!s && json(t.cast_json, []).some((c) => c.name.toLowerCase().includes(needle))) s = 20;
      if (!s && json(t.directors, []).some((c) => c.toLowerCase().includes(needle))) s = 15;
      if (!s && genresOf(t).some((g) => g.toLowerCase() === needle)) s = 10;
      return { t, s };
    }).filter((x) => x.s).sort((a, b) => b.s - a.s || (b.t.rating || 0) - (a.t.rating || 0)).map((x) => x.t);
  } else if (sort === 'recent') rows.sort((a, b) => (b.file_added || 0) - (a.file_added || 0));
  else if (sort === 'rating') rows.sort((a, b) => (b.rating || 0) - (a.rating || 0));
  else if (sort === 'year') rows.sort((a, b) => (b.year || 0) - (a.year || 0));
  else rows.sort((a, b) => a.title.localeCompare(b.title));
  return { items: rows.slice(0, 500).map(card), total: rows.length };
}
