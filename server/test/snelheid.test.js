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

// ---------------------------------------------------------------------------
// Films and series against the old implementation (reference.js)
// ---------------------------------------------------------------------------
const { default: catalogRoutes, home, browse, titleDetail, watchNight } = await import('../src/catalog.js');
const { visibleTitles } = await import('../src/access.js');
const reference = await import('./reference.js');
const { typos } = await import('../src/search.js');
const web = await makeApp(catalogRoutes);
test.after(() => web.close());

const GENRES = ['Action', 'Comedy', 'Drama', 'Family', 'Horror', 'Science Fiction'], PEOPLE = Array.from({ length: 40 }, (_, i) => `${pick(['Noor', 'Bram', 'Zoë', 'Daan'])} ${pick(['Visser', 'Müller', 'Smit'])}-${i}`);
const peer = Number(db.prepare("INSERT INTO peers (name, url, created_at) VALUES ('Buren', 'http://peer.invalid', 1)").run().lastInsertRowid);
const mkTitle = (kind, title, o = {}) => Number(db.prepare(`INSERT INTO titles (kind, title, year, norm_key, overview, genres, cast_json, directors, rating, poster, backdrop, age, added_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1)`)
  .run(kind, title, o.year ?? 1980 + int(40), title.toLowerCase(), 'overview' in o ? o.overview : 'Er was eens een winter', JSON.stringify(o.genres || [pick(GENRES), pick(GENRES)]), JSON.stringify(o.cast || Array.from({ length: 5 }, () => ({ name: pick(PEOPLE) }))),
    JSON.stringify(o.directors || [pick(PEOPLE)]), 'rating' in o ? o.rating : 4 + int(55) / 10, 'http://img.invalid/p.jpg', int(4) ? 'http://img.invalid/b.jpg' : null, 'age' in o ? o.age : pick([0, 6, 9, 12, 16, null])).lastInsertRowid);
let fileNo = 0;
const mkVersion = (titleId, o = {}) => Number(db.prepare('INSERT INTO files (library_id, peer_id, remote_id, title_id, episode_id, path, duration, bitrate, width, height, added_at) VALUES (?,?,?,?,?,?,6000,?,?,?,?)')
  .run(o.peer ? null : o.lib, o.peer || null, o.peer ? ++fileNo : null, titleId, o.episode || null, `/v/${++fileNo}.mkv`, 1e6 * (1 + int(9)), Math.round((o.height || 1080) * 16 / 9), o.height || 1080, o.added ?? 1000 + int(5000)).lastInsertRowid);
const mkEpisode = (t, s, e) => Number(db.prepare('INSERT INTO episodes (title_id, season, episode, name) VALUES (?,?,?,?)').run(t, s, e, `Deel ${e}`).lastInsertRowid);
const films = [], shows = [];
db.transaction(() => {
  for (let i = 0; i < 120; i++) {
    const t = mkTitle('movie', `${pick(['Stille', 'Rode', 'Élan', 'Oude'])} ${pick(['Zee', 'Berg', 'Nacht'])} ${i}`); films.push(t);
    const where = int(10);
    if (where < 5) mkVersion(t, { lib: L.films, height: pick([480, 720, 1080, 2160]) });
    if (where > 3 && where < 8) mkVersion(t, { lib: L.films2, height: pick([720, 1080]) });
    if (where > 6) mkVersion(t, { peer });
  }
  for (let i = 0; i < 20; i++) {
    const t = mkTitle('show', `Reeks ${pick(['Zee', 'Berg'])} ${i}`); shows.push(t);
    for (let s = 1; s <= 3; s++) for (let e = 1; e <= 4; e++) { const id = mkEpisode(t, s, e); if (int(8)) mkVersion(t, { lib: L.series, episode: id }); if (!int(4)) mkVersion(t, { peer, episode: id }); }
  }
  for (let c = 0; c < 6; c++) { const id = db.prepare('INSERT INTO collections (name, source_key) VALUES (?,?)').run(`Reeks ${c}`, `k${c}`).lastInsertRowid; for (let i = 0; i < 4; i++) db.prepare('INSERT OR IGNORE INTO collection_items (collection_id, title_id, ord) VALUES (?,?,?)').run(id, pick(films), i); }
  let at = 1000;
  for (const u of everyone) {
    for (let i = 0; i < 12; i++) db.prepare('INSERT OR IGNORE INTO progress (user_id, title_id, position, duration, watched, updated_at) VALUES (?,?,?,6000,?,?)').run(u.id, pick(films), 100 + int(900), int(2), ++at);
    for (let i = 0; i < 6; i++) { const t = pick(shows); for (const e of db.prepare('SELECT id FROM episodes WHERE title_id = ? ORDER BY season, episode LIMIT ?').all(t, 1 + int(12))) db.prepare('INSERT OR IGNORE INTO progress (user_id, title_id, episode_id, position, duration, watched, updated_at) VALUES (?,?,?,50,2000,?,?)').run(u.id, t, e.id, int(5) ? 1 : 0, ++at); }
    for (let i = 0; i < 8; i++) db.prepare('INSERT OR IGNORE INTO mylist (user_id, title_id, added_at) VALUES (?,?,?)').run(u.id, pick([...films, ...shows]), ++at);
  }
})();

test('home: the same rows, order and cards as before, for every kind of account', () => {
  for (const u of everyone) for (const kind of [null, 'movie', 'show']) {
    const was = reference.home(row(u), kind), is = home(row(u), kind);
    if (kind) was.empty = reference.home(row(u)).empty;   // the one intended difference, see the next test
    assert.deepEqual(is, was, `${u.name} ${kind}`);
  }
  assert.ok(home(row(admin)).rows.some((r) => r.id.startsWith('peer:')) && home(row(admin)).rows.some((r) => r.id === 'because'));
  assert.ok(!home(row(kid)).rows.some((r) => r.id === 'foryou'));
  // Changes show up at once.
  const t = mkTitle('movie', 'Zojuist toegevoegd', { age: 0 }), f = mkVersion(t, { lib: L.films, added: 99999 });
  assert.equal(home(row(limited)).rows.find((r) => r.id === 'recent').items[0].id, t);
  db.prepare('UPDATE titles SET title = ? WHERE id = ?').run('Andere naam', t);
  assert.equal(home(row(kid)).rows.find((r) => r.id === 'recent').items[0].title, 'Andere naam');
  db.prepare('DELETE FROM files WHERE id = ?').run(f); db.prepare('DELETE FROM titles WHERE id = ?').run(t);
  assert.ok(!home(row(admin)).rows.some((r) => r.items.some((x) => x.id === t)));
});

test('home: a filter without matches is not an empty server', () => {
  db.prepare('DELETE FROM library_access WHERE user_id = ? AND library_id = ?').run(limited.id, L.series);
  const h = home(row(limited), 'show');
  assert.equal(h.empty, false); assert.equal(h.rows.length, 0);
  assert.equal(home(row(nothing), 'show').empty, true); assert.equal(home(row(nothing)).empty, true);
  db.prepare('INSERT INTO library_access (user_id, library_id) VALUES (?,?)').run(limited.id, L.series);
});

test('browse: without the new options the answer is what it was', () => {
  const asks = [{}, { kind: 'movie' }, { kind: 'show', sort: 'recent' }, { sort: 'rating' }, { sort: 'year' }, { sort: 'onzin' }, { genre: 'Drama', sort: 'rating' }, { genre: 'Bestaat niet' }, { q: 'zee' }, { q: 'Rode Berg' }, { q: 'visser', kind: 'show' }, { q: 'drama' }, { q: 'noor smit-3' }, { q: 'ee' }, { q: 'müller' }];
  for (const u of everyone) for (const ask of asks) {
    const was = reference.browse(row(u), ask), is = browse(row(u), ask);
    if (ask.q && was.total < 5) { assert.deepEqual(is.items.slice(0, was.items.length), was.items, `${u.name} ${JSON.stringify(ask)}`); continue; }   // near misses may follow
    assert.deepEqual({ items: is.items, total: is.total }, was, `${u.name} ${JSON.stringify(ask)}`);
  }
});

test('browse: pages cover everything once, in the same order', async () => {
  for (const u of [admin, limited, kid]) for (const sort of ['title', 'recent', 'rating', 'year']) {
    const all = browse(row(u), { sort }), got = [];
    for (let offset = 0; ; offset += 7) { const d = (await call(web, u, 'GET', `/api/browse?sort=${sort}&limit=7&offset=${offset}`)).json(); assert.equal(d.total, all.total); if (!d.items.length) break; got.push(...d.items); }
    assert.deepEqual(got.map((x) => x.id), all.items.map((x) => x.id));
    assert.deepEqual(browse(row(u), { sort, reverse: '1' }).items.map((x) => x.id), all.items.map((x) => x.id).reverse());
  }
  assert.equal(browse(row(admin), { limit: 'x', offset: '-4' }).items.length, browse(row(admin)).total);
  assert.equal(browse(row(admin), { limit: '0' }).items.length, 1);
});

test('browse: filters agree with a look at every title', () => {
  const height = { '4k': [2000, 9999], '1080p': [1000, 1999], '720p': [700, 999], sd: [0, 699] };
  for (const u of everyone) {
    const scope = scopeFor(row(u)), all = browse(row(u)).items, ids = (q) => browse(row(u), q).items.map((x) => x.id).sort((a, b) => a - b);
    const should = (fn) => all.filter(fn).map((x) => x.id).sort((a, b) => a - b);
    // The files this account may play, worked out by hand.
    const files = db.prepare('SELECT * FROM files').all().filter((f) => scope.all || (f.peer_id ? scope.peers : !scope.libs || scope.libs.has(f.library_id)));
    const of = (id) => files.filter((f) => f.title_id === id);
    for (const r of Object.keys(height)) assert.deepEqual(ids({ resolution: r }), should((x) => of(x.id).some((f) => f.height >= height[r][0] && f.height <= height[r][1])), `${u.name} ${r}`);
    for (const l of [L.films, L.films2, L.series]) assert.deepEqual(ids({ library: l }), should((x) => of(x.id).some((f) => !f.peer_id && f.library_id === l)), `${u.name} bibliotheek ${l}`);
    assert.deepEqual(ids({ yearFrom: 1990, yearTo: 1999, minRating: 6 }), should((x) => x.year >= 1990 && x.year <= 1999 && x.rating >= 6));
    assert.deepEqual(ids({ year: 2001 }), should((x) => x.year === 2001));
    const watched = new Set(db.prepare('SELECT title_id || \':\' || episode_id k FROM progress WHERE user_id = ? AND watched = 1').all(u.id).map((r) => r.k));
    const left = should((x) => (x.kind === 'movie' ? !watched.has(`${x.id}:0`) : of(x.id).some((f) => !watched.has(`${x.id}:${f.episode_id}`))));
    assert.deepEqual(ids({ unwatched: '1' }), left, u.name);
  }
  assert.equal(browse(row(limited), { library: L.films2 }).total, 0, 'a library that is off limits looks empty');
});

test('browse/filters: offers only what the account can see', async () => {
  const f = (await call(web, limited, 'GET', '/api/browse/filters')).json();
  assert.deepEqual(f.libraries.map((l) => l.id), [L.films, L.series]);
  assert.equal(f.total, browse(row(limited)).total);
  assert.equal(f.genres.reduce((n, g) => n + g.count, 0) >= f.total, true);
  for (const g of f.genres) assert.equal(browse(row(limited), { genre: g.name }).total, g.count);
  assert.deepEqual((await call(web, nothing, 'GET', '/api/browse/filters')).json(), { total: 0, genres: [], years: [], resolutions: [], libraries: [], sorts: ['title', 'recent', 'rating', 'year'] });
  assert.equal((await call(web, null, 'GET', '/api/browse/filters')).statusCode, 401);
});

test('detail: similar titles as before; one season at a time on request', async () => {
  for (const u of [admin, limited, kid]) {
    const vis = visibleTitles(scopeFor(row(u)));
    for (const id of [...films.slice(0, 40), ...shows]) {
      if (vis && !vis.has(id)) { assert.throws(() => titleDetail(id, row(u)), /niet gevonden/); continue; }
      assert.deepEqual(titleDetail(id, row(u)).similar, reference.similarTo(db.prepare('SELECT * FROM titles WHERE id = ?').get(id), 12, vis));
    }
  }
  for (const id of shows) {
    const full = titleDetail(id, row(admin));
    for (const s of full.seasons) assert.equal(s.count, s.episodes.length);
    const part = (await call(web, admin, 'GET', `/api/titles/${id}?season=2`)).json();
    assert.equal(part.season, 2); assert.deepEqual(part.nextUp, full.nextUp);
    assert.deepEqual(part.seasons.map((s) => [s.season, s.count]), full.seasons.map((s) => [s.season, s.count]));
    assert.deepEqual(part.seasons.map((s) => s.episodes), full.seasons.map((s) => (s.season === 2 ? s.episodes : [])));
    const next = titleDetail(id, row(admin), { season: 'next' });
    assert.equal(next.season, full.nextUp ? full.nextUp.season : full.seasons[0].season);
  }
});

test('search: accents, typing errors and words in any order', () => {
  const u = row(kid), one = (title, o) => { const t = mkTitle('movie', title, { age: 0, genres: ['Drama'], cast: [], directors: [], ...o }); mkVersion(t, { lib: L.films }); return t; };
  const amelie = one('Amélie Poulain', { cast: [{ name: 'Audrey Tautou' }], directors: ['Jean-Pierre Jeunet'] }), spider = one('Spider-Man'), dune = one('Dune', { rating: 9 }), hidden = one('Verborgen Schatkamer', { age: 18 });
  const top = (q) => browse(u, { q }).items.map((x) => x.id);
  assert.deepEqual(top('amelie'), [amelie]); assert.deepEqual(top('AMÉLIE'), [amelie]);
  assert.equal(top('poulain amelie')[0], amelie);
  assert.equal(top('tautuo')[0], amelie, 'swapped letters in a name'); assert.equal(top('jeunet amelie')[0], amelie);
  assert.equal(top('spiderman')[0], spider); assert.equal(top('spidr man')[0], spider); assert.equal(top('dnue')[0], dune);
  assert.deepEqual(top('verborgen schatkamer'), []); assert.deepEqual(top('verborgn schatkamer'), [], 'a near miss does not reveal it either');
  for (const odd of ['"', '" OR "', "a' --", '*', 'title:dune', 'NEAR(a b)', '%', '\\', '  ', '😀😀😀', 'x'.repeat(5000)]) assert.ok(Array.isArray(browse(u, { q: odd }).items), odd);
  assert.deepEqual([typos('dnue', 'dune', 1), typos('dune', 'dune', 1), typos('dune', 'duin', 1), typos('abc', 'abcdef', 2)], [1, 0, 2, 3]);
  for (const t of [amelie, spider, dune, hidden]) db.prepare('DELETE FROM titles WHERE id = ?').run(t);
});

test('watch night: only films the account can see, seen ones a point lower', () => {
  for (const u of everyone) {
    const vis = visibleTitles(scopeFor(row(u))), n = watchNight(row(u), { themeId: 'winter' });
    assert.equal(n.picks.length, u === nothing ? 0 : 3);
    for (const p of n.picks) { assert.equal(p.kind, 'movie'); assert.ok(!vis || vis.has(p.id)); }
    assert.equal(n.reel.length, Math.min(14, n.poolSize));
  }
});
