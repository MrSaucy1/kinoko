// The library over time: shares that vanish and return, files that are moved
// or replaced, overlapping folders, and names that used to be read wrongly.
// The rule behind all of it: nobody loses what they watched.
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, mkUser, call, tmp } from './helpers.js';

const { db, settings, now, sha256 } = await import('../src/db.js');
const { default: libraryRoutes, scanAll, scanState, onScanFinished } = await import('../src/library.js');
const { default: catalogRoutes, titleDetail, home, watchNight } = await import('../src/catalog.js');
const { default: streamRoutes } = await import('../src/stream.js');
const { default: federationRoutes } = await import('../src/federation.js');
const { mergeTitles, findOrCreateTitle } = await import('../src/titles.js');
await import('../src/music.js');

const app = await makeApp(libraryRoutes, catalogRoutes, streamRoutes, federationRoutes);
const admin = mkUser('admin'), ann = mkUser();
test.after(() => app.close());
const idle = async () => { for (let i = 0; i < 400 && scanState.running; i++) await new Promise((r) => setTimeout(r, 25)); };
const scan = async (o) => { await idle(); await scanAll(o); await idle(); };
let n = 0;
/** Writes a file with contents of its own, so it can be recognised after a move. */
const put = (root, rel, size = 70000 + (n += 7)) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(size, 1)); return f; };
const mkLib = (type, ...roots) => Number(db.prepare('INSERT INTO libraries (name, type, paths, created_at) VALUES (?,?,?,1)').run(`Lib ${++n}`, type, JSON.stringify(roots)).lastInsertRowid);
const title = (name) => db.prepare('SELECT * FROM titles WHERE title = ?').get(name);
const ep = (t, s, e) => db.prepare('SELECT * FROM episodes WHERE title_id = ? AND season = ? AND episode = ?').get(t.id, s, e);
const watch = (t, e = 0, pos = 500) => db.prepare('INSERT OR REPLACE INTO progress (user_id, title_id, episode_id, position, duration, updated_at) VALUES (?,?,?,?,6000,?)').run(ann.id, t.id, e, pos, now());
const seenAt = (t, e = 0) => db.prepare('SELECT position FROM progress WHERE user_id = ? AND title_id = ? AND episode_id = ?').get(ann.id, t.id, e)?.position;
const like = (t) => db.prepare('INSERT INTO mylist (user_id, title_id, added_at) VALUES (?,?,1)').run(ann.id, t.id);
const get = async (user, url) => (await call(app, user, 'GET', url)).json();
const clear = () => { db.prepare('DELETE FROM libraries').run(); db.prepare('DELETE FROM titles').run(); };

test('an unmounted share: nothing is lost, titles show as unavailable, all is back when it returns', async () => {
  const base = tmp('mount-'), root = path.join(base, 'films'), away = path.join(base, 'weg');
  put(root, 'Up (2009)/Up (2009).mkv'); put(root, 'Heat (1995)/Heat (1995).mkv'); put(root, 'Alien (1979)/Alien (1979).mkv');
  const lib = mkLib('movies', root);
  await scan();
  const up = title('Up'), file = db.prepare('SELECT id FROM files WHERE title_id = ?').get(up.id).id;
  watch(up); like(up);

  // The mount point stays behind as an empty folder.
  fs.renameSync(root, away); fs.mkdirSync(root);
  for (let i = 0; i < 2; i++) await scan();
  // Long past the waiting period: still nothing is removed.
  db.prepare('UPDATE files SET missing_since = 1').run(); await scan();
  assert.equal(db.prepare('SELECT COUNT(*) c FROM files').get().c, 3);
  const st = await get(admin, '/api/admin/library/status');
  assert.deepEqual([st.guards.length, st.guards[0].reason, st.guards[0].total, st.missing.files], [1, 'empty', 3, 3]);
  assert.match(st.guards[0].message, /netwerkmap gekoppeld/);

  // For the viewer: greyed out, not gone, and not recommended.
  const list = (await get(ann, '/api/browse')).items;
  assert.deepEqual(list.map((t) => [t.title, t.available]), [['Alien', false], ['Heat', false], ['Up', false]]);
  const d = titleDetail(up.id, ann.id);
  assert.deepEqual([d.available, d.versions.length, d.progress.position], [false, 0, 500]); assert.match(d.unavailable.message, /tijdelijk/);
  const h = home(ann.id);
  assert.deepEqual([h.empty, h.unavailable, h.hero.length, h.rows.map((r) => r.id)], [false, 3, 0, ['continue', 'mylist']]);

  // The folder itself gone as well.
  fs.rmdirSync(root); await scan();
  assert.equal((await get(admin, '/api/admin/library/status')).guards[0].reason, 'unreachable');

  fs.renameSync(away, root); await scan();
  const back = await get(admin, '/api/admin/library/status');
  assert.deepEqual([back.guards.length, back.missing.files], [0, 0]);
  assert.equal(db.prepare('SELECT id FROM files WHERE title_id = ?').get(up.id).id, file, 'the same row, with its markers and previews');
  assert.deepEqual([seenAt(up), titleDetail(up.id, ann.id).inList, titleDetail(up.id, ann.id).available], [500, true, true]);
  assert.ok(lib); clear();
});

test('a few deleted files: a waiting period, then the file goes; viewing data stays until the admin decides', async () => {
  const root = tmp('weg-');
  const f = put(root, 'Up (2009).mkv'); put(root, 'Heat (1995).mkv'); const g = put(root, 'Alien (1979).mkv');
  mkLib('movies', root); await scan();
  const up = title('Up'); watch(up);
  fs.rmSync(f); fs.rmSync(g); await scan();
  assert.equal((await get(admin, '/api/admin/library/status')).guards.length, 0);
  const missing = (await get(admin, '/api/admin/library/missing')).files;
  assert.deepEqual(missing.map((m) => [m.title, m.elsewhere]), [['Alien', false], ['Up', false]]);
  db.prepare('UPDATE files SET missing_since = missing_since - 31 * 86400 WHERE missing_since IS NOT NULL').run();
  await scan();
  assert.equal(title('Alien'), undefined, 'nobody watched it');
  assert.equal(seenAt(up), 500);
  // Without files it is invisible everywhere, also for the admin's own account.
  assert.deepEqual((await get(admin, '/api/browse')).items.map((t) => t.title), ['Heat']);
  assert.equal((await call(app, admin, 'GET', `/api/titles/${up.id}`)).statusCode, 404);
  put(root, 'Up (2009)/Up.2009.1080p.mkv'); await scan();
  assert.equal(titleDetail(up.id, ann.id).progress.position, 500, 'another copy, years later: still where you were');

  // Deliberate tidying, admins only.
  fs.rmSync(path.join(root, 'Up (2009)'), { recursive: true }); await scan();
  assert.equal((await call(app, ann, 'POST', '/api/admin/library/cleanup', { what: 'missing' })).statusCode, 403);
  assert.equal((await call(app, admin, 'POST', '/api/admin/library/cleanup', {})).statusCode, 400);
  const r = (await call(app, admin, 'POST', '/api/admin/library/cleanup', { what: 'missing' })).json();
  assert.deepEqual([r.removed, r.kept], [1, 1]); assert.equal(seenAt(up), 500);
  assert.equal((await call(app, admin, 'POST', '/api/admin/library/cleanup', { what: 'kept' })).json().removed, 1);
  assert.equal(seenAt(up), undefined);
  clear();
});

test('a large part gone at once is held back; a folder that cannot be read says nothing', async (t) => {
  const root = tmp('deel-');
  for (let i = 10; i < 50; i++) put(root, `${i < 25 ? 'A' : 'B'}/Film ${i} (2001).mkv`);
  mkLib('movies', root); await scan();
  fs.renameSync(path.join(root, 'A'), path.join(tmp('elders-'), 'A')); await scan();
  let st = await get(admin, '/api/admin/library/status');
  assert.deepEqual([st.guards[0].reason, st.guards[0].missing, st.guards[0].total], ['many', 15, 40]);
  db.prepare('UPDATE files SET missing_since = 1 WHERE missing_since IS NOT NULL').run(); await scan();
  assert.equal(db.prepare('SELECT COUNT(*) c FROM files').get().c, 40);
  await call(app, admin, 'POST', '/api/admin/library/cleanup', { what: 'missing', root }); await scan();
  st = await get(admin, '/api/admin/library/status');
  assert.deepEqual([st.guards.length, st.missing.files, db.prepare('SELECT COUNT(*) c FROM files').get().c], [0, 0, 25]);

  // Reading B fails halfway (a stale network handle): its files are left as they are.
  const real = fs.promises.readdir; t.after(() => { fs.promises.readdir = real; });
  fs.promises.readdir = (d, o) => (String(d).endsWith('/B') ? Promise.reject(Object.assign(new Error('stale'), { code: 'ESTALE' })) : real(d, o));
  await scan(); fs.promises.readdir = real;
  assert.equal(db.prepare('SELECT COUNT(*) c FROM files WHERE missing_since IS NULL').get().c, 25);
  assert.ok((await get(admin, '/api/admin/library/unmatched')).files.some((f) => f.reason === 'unreadable-folder' && f.name === 'B'));
  clear();
});

test('renaming files and folders keeps title, episode, progress and lists', async () => {
  const root = tmp('naam-');
  put(root, 'Dark/Season 1/Dark S01E01.mkv'); put(root, 'Dark/Season 1/Dark S01E02.mkv');
  mkLib('shows', root); await scan();
  const dark = title('Dark'), e2 = ep(dark, 1, 2); watch(dark, e2.id, 321); like(dark);
  fs.renameSync(path.join(root, 'Dark'), path.join(root, 'Donker (2017)')); await scan();
  const now1 = title('Donker');
  assert.deepEqual([now1.id, now1.year, seenAt(now1, e2.id), title('Dark')], [dark.id, 2017, 321, undefined]);
  // One file gets another number: its progress goes along, the title stays.
  fs.renameSync(path.join(root, 'Donker (2017)/Season 1/Dark S01E02.mkv'), path.join(root, 'Donker (2017)/Season 1/Dark S01E07.mkv')); await scan();
  assert.deepEqual([seenAt(now1, ep(now1, 1, 7).id), ep(now1, 1, 2)], [321, undefined]);
  assert.equal(titleDetail(dark.id, ann.id).inList, true);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM files WHERE missing_since IS NOT NULL').get().c, 0);
  clear();
});

test('a new episode never inherits the progress of a deleted one', async () => {
  const root = tmp('id-');
  put(root, 'Show/S01E01.mkv'); const four = put(root, 'Show/S01E04.mkv');
  mkLib('shows', root); await scan();
  const show = title('Show'), e4 = ep(show, 1, 4); watch(show, e4.id);
  fs.rmSync(four); await scan(); await call(app, admin, 'POST', '/api/admin/library/cleanup', { what: 'missing' });
  put(root, 'Show/S01E05.mkv'); await scan();
  const five = titleDetail(show.id, ann.id).seasons[0].episodes.find((e) => e.episode === 5);
  assert.notEqual(five.id, e4.id); assert.equal(five.progress, null);
  clear();
});

test('overlapping folders: refused when new, survived when already there', async () => {
  const root = tmp('dubbel-'), sub = path.join(root, 'series');
  put(root, 'Up (2009).mkv'); put(root, 'series/Dark/S01E01.mkv');
  const films = await call(app, admin, 'POST', '/api/admin/libraries', { name: 'Films', type: 'movies', paths: [root] });
  assert.equal(films.statusCode, 200); await idle();
  for (const [paths, code] of [[[sub], 409], [[root], 409]]) assert.equal((await call(app, admin, 'POST', '/api/admin/libraries', { name: 'S', type: 'shows', paths })).statusCode, code);
  assert.equal((await call(app, admin, 'POST', '/api/admin/libraries', { name: 'S', type: 'music', paths: [root] })).statusCode, 200, 'music next to films is fine');
  assert.equal((await call(app, admin, 'PUT', `/api/admin/libraries/${films.json().id}`, { paths: [root, sub] })).statusCode, 400);
  // An older installation has them anyway: every file ends up once, in the closest folder.
  const b = mkLib('shows', sub), c = mkLib('movies', root); await scan();
  assert.equal(scanState.error, null);
  assert.deepEqual(db.prepare('SELECT library_id l, COUNT(*) n FROM files GROUP BY library_id ORDER BY library_id').all(), [{ l: films.json().id, n: 1 }, { l: b, n: 1 }]);
  assert.ok(ep(title('Dark'), 1, 1)); assert.ok(c);
  clear();
});

test('several episodes in one file, specials, series with the same name', async () => {
  const root = tmp('afl-');
  put(root, 'Show/Season 1/Show S01E01-E02.mkv'); put(root, 'Show/Season 1/Show S01E03.mkv');
  put(root, 'Show/Specials/Show S00E01 - Kerst.mkv'); put(root, 'Show/Specials/Interview met de makers.mkv');
  put(root, 'Ghosts (2019)/S01E01.mkv'); put(root, 'Ghosts (2021)/S01E01.mkv'); put(root, 'Extras/Season 1/S01E01.mkv');
  mkLib('shows', root); await scan();
  const show = title('Show'); let d = titleDetail(show.id, ann.id);
  assert.deepEqual(d.seasons.map((s) => [s.season, s.episodes.map((e) => e.episode)]), [[0, [1]], [1, [1, 2, 3]]]);
  const [e1, e2, e3] = d.seasons[1].episodes;
  assert.equal(e1.versions[0].fileId, e2.versions[0].fileId);
  assert.deepEqual(d.extras.map((x) => x.name), ['Interview met de makers']);
  assert.deepEqual(db.prepare("SELECT year FROM titles WHERE title = 'Ghosts' ORDER BY year").all().map((t) => t.year), [2019, 2021]);
  assert.ok(title('Extras'), 'a series called Extras');
  assert.equal(d.nextUp.episodeId, e1.id, 'a new viewer starts with the first episode, not with a special');
  // Having seen the double episode, the third one is next.
  db.prepare('INSERT INTO progress (user_id, title_id, episode_id, watched, updated_at) VALUES (?,?,?,1,?)').run(ann.id, show.id, e1.id, now());
  assert.equal(titleDetail(show.id, ann.id).nextUp.episodeId, e3.id);
  await scan(); d = titleDetail(show.id, ann.id);
  assert.equal(d.seasons[1].episodes.length, 3, 'a second scan changes nothing');
  clear();
});

test('an existing library is read again after the update, with progress in the right place', async () => {
  const root = tmp('oud-');
  const paths = { a: put(root, 'Serie/Temporada 1/05.mkv'), b: put(root, 'Serie/Temporada 2/05.mkv'), c: put(root, 'Cyr/Сезон 2/07.mkv') };
  const lib = mkLib('shows', root), film = tmp('oudf-'), flib = mkLib('movies', film);
  const j1 = put(film, '千と千尋の神隠し (2001).mkv'), j2 = put(film, 'メトロポリス (2001).mkv'), dual = put(film, 'Dual (2022).mkv');
  // As the previous version left it: both seasons on S1E5, both Japanese films one title, Dual skipped.
  const t = (kind, name, key, year = null) => Number(db.prepare('INSERT INTO titles (kind, title, year, norm_key, added_at) VALUES (?,?,?,?,1)').run(kind, name, year, key).lastInsertRowid);
  const e = (id, s, nr) => Number(db.prepare('INSERT INTO episodes (title_id, season, episode) VALUES (?,?,?)').run(id, s, nr).lastInsertRowid);
  const f = (l, tid, eid, p) => { const st = fs.statSync(p); db.prepare('INSERT INTO files (library_id, title_id, episode_id, path, size, mtime, duration, added_at) VALUES (?,?,?,?,?,?,100,1)').run(l, tid, eid, p, st.size, Math.floor(st.mtimeMs / 1000)); };
  const serie = t('show', 'Serie', 'serie'), s1e5 = e(serie, 1, 5); f(lib, serie, s1e5, paths.a); f(lib, serie, s1e5, paths.b);
  const cyr = t('show', 'Cyr', 'cyr'), c1e7 = e(cyr, 1, 7); f(lib, cyr, c1e7, paths.c);
  const jap = t('movie', '千と千尋の神隠し', '|2001', 2001); f(flib, jap, null, j1); f(flib, jap, null, j2);
  watch({ id: serie }, s1e5, 111); watch({ id: cyr }, c1e7, 222); watch({ id: jap }, 0, 333);
  await scan();
  assert.deepEqual(titleDetail(serie, ann.id).seasons.map((s) => [s.season, s.episodes.map((x) => [x.episode, x.versions.length])]), [[1, [[5, 1]]], [2, [[5, 1]]]]);
  assert.equal(seenAt({ id: serie }, s1e5), 111);
  assert.equal(seenAt({ id: cyr }, ep({ id: cyr }, 2, 7).id), 222, 'season 1 was wrong; what was watched moved to season 2');
  assert.deepEqual([seenAt({ id: jap }), title('メトロポリス').id !== jap, !!title('Dual')], [333, true, true]);
  assert.ok(dual); clear();
});

test('merging titles keeps lists, viewing time, preferences and extras, and remembers the name', () => {
  const a = findOrCreateTitle({ kind: 'movie', title: 'Dubbel A' }), b = findOrCreateTitle({ kind: 'movie', title: 'Dubbel B' });
  const lib = mkLib('movies', '/x'), list = db.prepare("INSERT INTO lists (owner_id, name, created_at) VALUES (?, 'L', 1)").run(ann.id).lastInsertRowid;
  db.prepare('INSERT INTO list_items (list_id, title_id, added_at) VALUES (?,?,1)').run(list, a.id); like(a); watch(a, 0, 700);
  for (const [t, s] of [[a, 60], [b, 40]]) db.prepare("INSERT INTO watch_log (user_id, title_id, day, seconds) VALUES (?,?,'2026-01-01',?)").run(ann.id, t.id, s);
  db.prepare("INSERT INTO extras (library_id, title_id, path, name, added_at) VALUES (?,?,'/x/e.mkv','E',1)").run(lib, a.id);
  mergeTitles(a.id, b.id);
  const c = (sql) => db.prepare(sql).get(b.id).c;
  assert.deepEqual([c('SELECT COUNT(*) c FROM list_items WHERE title_id = ?'), c('SELECT COUNT(*) c FROM mylist WHERE title_id = ?'), c('SELECT SUM(seconds) c FROM watch_log WHERE title_id = ?'), c('SELECT COUNT(*) c FROM extras WHERE title_id = ?'), seenAt(b)], [1, 1, 100, 1, 700]);
  assert.equal(findOrCreateTitle({ kind: 'movie', title: 'Dubbel A' }).id, b.id);
  clear();
});

test('what was not understood is listed, and the admin can place it by hand', async () => {
  const root = tmp('hand-');
  put(root, 'Show/S01E01.mkv'); const odd = put(root, 'Show/De verloren aflevering.mkv'); mkLib('shows', root); await scan();
  const un = await get(admin, '/api/admin/library/unmatched');
  const item = un.files.find((f) => f.reason === 'no-episode');
  assert.equal(item.path, odd); assert.match(item.message, /S01E02/);
  assert.equal((await call(app, ann, 'GET', '/api/admin/library/unmatched')).statusCode, 403);
  const show = title('Show'), place = (body) => call(app, admin, 'POST', '/api/admin/library/assign', body);
  assert.equal((await place({ path: '/etc/passwd', titleId: show.id, season: 1, episode: 2 })).statusCode, 404);
  assert.equal((await place({ path: odd, titleId: show.id })).statusCode, 400);
  const r = await place({ path: odd, titleId: show.id, season: 1, episode: 2 });
  assert.equal(r.statusCode, 200, r.body); await idle();
  db.prepare('UPDATE files SET parse_v = 0').run(); await scan();
  assert.deepEqual(titleDetail(show.id, ann.id).seasons[0].episodes.map((e) => e.episode), [1, 2], 'the scanner leaves it there');
  assert.ok(!(await get(admin, '/api/admin/library/unmatched')).files.some((f) => f.reason === 'no-episode'));
  // Wrongly recognised files can be moved too, and handed back.
  assert.equal((await place({ path: path.join(root, 'Show/S01E01.mkv'), title: 'Iets Anders', season: 3, episode: 4 })).statusCode, 200); await idle();
  assert.ok(ep(title('Iets Anders'), 3, 4));
  assert.equal((await place({ path: path.join(root, 'Show/S01E01.mkv'), auto: true })).statusCode, 200); await idle();
  assert.equal(title('Iets Anders'), undefined); assert.ok(ep(show, 1, 1));
  clear();
});

test('new files show up while metadata is still being fetched', async () => {
  const root = tmp('snel-'); put(root, 'Up (2009).mkv'); mkLib('movies', root);
  let release; const gate = new Promise((r) => { release = r; }); let rounds = 0;
  onScanFinished(async () => { if (++rounds === 1) await gate; });
  const first = scanAll();
  for (let i = 0; i < 1500 && !rounds; i++) await new Promise((r) => setTimeout(r, 10));
  put(root, 'Heat (1995).mkv'); scanAll();
  for (let i = 0; i < 1500 && !title('Heat'); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(title('Heat')); assert.equal(scanState.running, true);
  release(); await first;
  assert.equal(rounds, 2, 'what follows a scan ran again for the new file');
  clear();
});

test('a linked server is not offered files that are away', async () => {
  const root = tmp('deel-'); put(root, 'Aanwezig (2001).mkv'); const f = put(root, 'Verdwenen (2002).mkv'); mkLib('movies', root); await scan();
  db.prepare("INSERT INTO peers (name, url, in_key_hash, created_at) VALUES ('Vriend', 'http://192.0.2.1', ?, 1)").run(sha256('sleutel'));
  const offered = async () => (await app.inject({ url: '/api/federation/catalog', headers: { authorization: 'Peer sleutel' } })).json().titles.map((t) => t.title).sort();
  assert.deepEqual(await offered(), ['Aanwezig', 'Verdwenen']);
  fs.rmSync(f); await scan();
  assert.deepEqual(await offered(), ['Aanwezig']);
  db.prepare('DELETE FROM peers').run(); clear();
});

test('the folder picker starts somewhere that exists', async () => {
  const d = await get(admin, '/api/admin/browse');
  assert.ok(fs.existsSync(d.path)); assert.ok(Array.isArray(d.places));
  const r = await call(app, admin, 'GET', '/api/admin/browse?path=/bestaat-niet-kinoko');
  assert.equal(r.statusCode, 400); assert.match(r.json().error, /bestaat niet/);
});

test('the waiting period is a setting', async () => {
  assert.equal((await call(app, admin, 'PUT', '/api/admin/library/settings', { missingDays: 0 })).json().missingDays, 0);
  assert.equal((await call(app, admin, 'PUT', '/api/admin/library/settings', { missingDays: -1 })).statusCode, 400);
  settings.set('missing_days', 30);
});

test('the quick index knows what is away, also when a season is asked for on its own', async () => {
  const root = tmp('index-'), film = put(root, 'Alleen (2003).mkv'); put(root, 'Samen (2004).mkv'); mkLib('movies', root);
  const series = tmp('reeks-'); put(series, 'Reeks/Reeks S01E01-E02.mkv'); const second = put(series, 'Reeks/Reeks S02E01.mkv'); put(series, 'Reeks/Reeks S02E02.mkv'); mkLib('shows', series);
  await scan();
  const recent = () => home(ann.id).rows.find((r) => r.id === 'recent').items.map((t) => t.title).sort();
  const pool = () => watchNight(ann.id).picks.map((t) => t.title).sort();
  assert.deepEqual([recent(), pool()], [['Alleen', 'Reeks', 'Samen'], ['Alleen', 'Samen']]);
  // The index is already in memory here: only `missing_since` changes from now on.
  const present = fs.readFileSync(film); fs.rmSync(film); const kept = fs.readFileSync(second); fs.rmSync(second); await scan();
  assert.deepEqual([recent(), pool(), home(ann.id).unavailable, home(ann.id, 'show').unavailable], [['Reeks', 'Samen'], ['Samen'], 1, 0]);
  const id = title('Reeks').id, shape = (d) => d.seasons.map((s) => [s.season, s.count, s.episodes.map((e) => [e.episode, e.versions.length])]);
  // One file holds both episodes of season 1; S02E01 is away and is listed apart.
  assert.deepEqual(shape(titleDetail(id, ann.id)), [[1, 2, [[1, 1], [2, 1]]], [2, 1, [[2, 1]]]]);
  assert.deepEqual(shape(titleDetail(id, ann.id, { season: 1 })), [[1, 2, [[1, 1], [2, 1]]], [2, 1, []]]);
  assert.deepEqual(titleDetail(id, ann.id, { season: 1 }).unavailableEpisodes.map((e) => [e.season, e.episode]), [[2, 1]]);
  fs.writeFileSync(film, present); fs.writeFileSync(second, kept); await scan();
  assert.deepEqual([recent(), home(ann.id).unavailable, titleDetail(id, ann.id).unavailableEpisodes], [['Alleen', 'Reeks', 'Samen'], 0, undefined]);
  clear();
});
