// Speed work: the rewritten queries must answer exactly what the old ones did,
// for every kind of account, and the new indexes and search table must keep up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, mkUser, call } from './helpers.js';

const { db } = await import('../src/db.js');
const { default: musicRoutes } = await import('../src/musicapi.js');
const { scopeFor, trackSql } = await import('../src/access.js');

const app = await makeApp(musicRoutes);
test.after(() => app.close());
const admin = mkUser('admin', 'Beheer'), limited = mkUser('user', 'Beperkt'), kid = mkUser('user', 'Kind'), nothing = mkUser('user', 'Niets');
const lib = (name, type) => Number(db.prepare("INSERT INTO libraries (name, type, paths, created_at) VALUES (?,?,'[]',1)").run(name, type).lastInsertRowid);
const L = { films: lib('Films', 'movies'), films2: lib('Films 2', 'movies'), series: lib('Series', 'shows'), music: lib('Muziek', 'music'), music2: lib('Muziek 2', 'music') };
db.prepare('UPDATE users SET all_libraries = 0, allow_peers = 0 WHERE id IN (?,?)').run(limited.id, nothing.id);
for (const l of [L.films, L.series, L.music]) db.prepare('INSERT INTO library_access (user_id, library_id) VALUES (?,?)').run(limited.id, l);
db.prepare('UPDATE users SET max_age = 9, kids_home = 1 WHERE id = ?').run(kid.id);
const everyone = [admin, limited, kid, nothing];
const row = (u) => db.prepare('SELECT * FROM users WHERE id = ?').get(u.id);

let seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const int = (n) => Math.floor(rnd() * n), pick = (a) => a[int(a.length)];

test('music: artists and search answer the same as the old single query', async () => {
  db.transaction(() => {
    const ar = [], al = [];
    for (let i = 0; i < 60; i++) ar.push(db.prepare('INSERT INTO artists (name, norm) VALUES (?,?)').run(`Band ${pick(['Noor', 'Zuid', 'West'])} ${i}`, `band ${i}`).lastInsertRowid);
    // Some artists only have albums, some only appear on other people's albums, some have nothing at all.
    for (let i = 0; i < 40; i++) al.push(db.prepare('INSERT INTO albums (title, norm, artist_id, added_at) VALUES (?,?,?,1)').run(`Plaat ${i}`, `plaat ${i}`, ar[int(30)]).lastInsertRowid);
    for (let i = 0; i < 200; i++) db.prepare('INSERT INTO tracks (library_id, album_id, artist_id, title, norm, path, explicit, added_at) VALUES (?,?,?,?,?,?,?,1)').run(pick([L.music, L.music2]), pick(al), ar[int(45)], `Lied ${i}`, `lied ${i}`, `/m/${i}`, int(3) === 0 ? 1 : 0);
  })();
  for (const u of everyone) {
    const TV = trackSql(scopeFor(row(u)));
    const old = db.prepare(`SELECT a.id, a.name, (SELECT COUNT(*) FROM albums al WHERE al.artist_id = a.id AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND ${TV})) albums,
      (SELECT COUNT(*) FROM tracks t WHERE t.artist_id = a.id AND ${TV}) tracks FROM artists a
      WHERE EXISTS (SELECT 1 FROM tracks t JOIN albums al ON al.id = t.album_id WHERE (al.artist_id = a.id OR t.artist_id = a.id) AND ${TV}) ORDER BY a.name COLLATE NOCASE`).all();
    const r = (await call(app, u, 'GET', '/api/music/artists?limit=200')).json();
    assert.equal(r.total, old.length);
    assert.deepEqual(r.items.map(({ id, name, albums, tracks }) => ({ id, name, albums, tracks })), old);
    if (u === nothing) assert.equal(r.total, 0); else assert.ok(r.total > 10 && r.total < 60);
    const found = (await call(app, u, 'GET', '/api/music/search?q=band')).json().artists;
    assert.ok(found.every((a) => old.some((o) => o.id === a.id)));
  }
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM artists a WHERE (EXISTS (SELECT 1 FROM tracks t WHERE t.artist_id = a.id) OR EXISTS (SELECT 1 FROM albums al JOIN tracks t ON t.album_id = al.id WHERE al.artist_id = a.id))").all().map((p) => p.detail);
  assert.ok(!plan.some((p) => /^SCAN t\b/.test(p)), plan.join('; '));
});

test('indexes: removing a title, file or track never walks a whole child table', () => {
  // Every column that points at one of these tables is the first column of some index.
  const lookups = (table) => new Set(db.pragma(`index_list(${table})`).map((i) => db.pragma(`index_info(${i.name})`)[0]?.name));
  const missing = [];
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'").all()) {
    const have = lookups(name), pk = db.pragma(`table_info(${name})`).find((c) => c.pk === 1)?.name;
    for (const fk of db.pragma(`foreign_key_list(${name})`)) if (['titles', 'episodes', 'files', 'tracks', 'iptv_channels', 'libraries'].includes(fk.table) && !have.has(fk.from) && pk !== fk.from) missing.push(`${name}.${fk.from}`);
  }
  assert.deepEqual(missing.filter((m) => m !== 'library_access.library_id'), []);   // a handful of rows at most
});

test('search table: follows every change to a title, and odd metadata never stops a save', () => {
  const add = (title, cast = '[]', directors = '[]') => Number(db.prepare("INSERT INTO titles (kind, title, norm_key, cast_json, directors, added_at) VALUES ('movie', ?, ?, ?, ?, 1)").run(title, title, cast, directors).lastInsertRowid);
  const find = (q) => db.prepare('SELECT rowid FROM titles_fts WHERE titles_fts MATCH ?').all(`"${q}"`).map((r) => r.rowid);
  const id = add('Amélie', JSON.stringify([{ name: 'Audrey Tautou', role: 'zij' }, { name: 'Mathieu Kassovitz' }]), '["Jean-Pierre Jeunet"]');
  assert.deepEqual(find('amelie'), [id]); assert.deepEqual(find('tautou'), [id]); assert.deepEqual(find('jeunet'), [id]);
  assert.deepEqual(find('zij'), [], 'roles are not names');
  db.prepare('UPDATE titles SET title = ?, cast_json = ? WHERE id = ?').run('De fabuleuze wereld', '[{"name":"Rufus"}]', id);
  assert.deepEqual([find('amelie'), find('tautou'), find('fabuleuze'), find('rufus')], [[], [], [id], [id]]);
  db.prepare('UPDATE titles SET rating = 8 WHERE id = ?').run(id);
  assert.deepEqual(find('fabuleuze'), [id]);
  for (const odd of ['geen json', '{"name":"x"}', '["los", 3, null, {"rol": 1}]', 'null']) add(`Vreemd ${odd}`, odd, odd);
  assert.equal(find('vreemd').length, 4);
  db.prepare('DELETE FROM titles').run();
  assert.equal(db.prepare('SELECT COUNT(*) c FROM titles_fts').get().c, 0);
});
