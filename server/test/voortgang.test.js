// What an account watched and saved: reports that arrive late, several episodes in one file, the own list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, mkUser, mkFile, call } from './helpers.js';

const { db, now } = await import('../src/db.js');
const { default: authRoutes } = await import('../src/auth.js');
const { default: streamRoutes } = await import('../src/stream.js');
const { default: catalogRoutes } = await import('../src/catalog.js');

const app = await makeApp(authRoutes, streamRoutes, catalogRoutes);
test.after(() => app.close());
const admin = mkUser('admin'), ann = mkUser();
const report = (body, who = ann) => call(app, who, 'POST', '/api/progress', body);
const detail = async (id, who = ann) => (await call(app, who, 'GET', `/api/titles/${id}`)).json();

test('progress: a report about an earlier moment does not overwrite a later one', async () => {
  const f = mkFile(), t = now(), one = { titleId: f.titleId, duration: 6000 }, there = async () => { const p = (await detail(f.titleId)).progress; return [p.position, p.watched, p.updatedAt]; };
  assert.equal((await detail(f.titleId)).progress, null);
  assert.deepEqual((await report({ ...one, position: 900, at: t - 3000 })).json(), { ok: true, watched: false });
  assert.deepEqual(await there(), [900, false, t - 3000], 'kept with the moment it was so');
  assert.equal((await report({ ...one, position: 5990, at: t - 4000 })).json().ignored, true);
  assert.equal((await report({ ...one, position: 0, watched: true, at: t - 3001 })).json().ignored, true); assert.deepEqual(await there(), [900, false, t - 3000]);
  assert.equal((await report({ ...one, position: 300, at: t - 2000.5 })).json().ignored, undefined); assert.deepEqual(await there(), [300, false, t - 2001], 'further back in the film, but later');
  // Without `at` it is now, whatever was there; a clock that runs ahead does not win for ever.
  await report({ ...one, position: 400, at: t + 90000 }); let [pos, , at] = await there(); assert.equal(pos, 400); assert.ok(at >= t && at <= now());
  await report({ ...one, position: 100 }); [pos, , at] = await there(); assert.equal(pos, 100); assert.ok(at >= t);
  for (const bad of [Date.now(), 'gisteren', 0, -5, null]) assert.equal((await report({ ...one, position: 5, at: bad })).statusCode, 400, String(bad));
  assert.equal((await there())[0], 100);
});

test('progress: viewing time of a late report belongs to the day it was watched, and episodes have a time too', async () => {
  const f = mkFile({ kind: 'show', episode: [1, 1] }), t = Math.floor(new Date().setHours(12, 0, 0, 0) / 1000) - 3 * 86400, one = { titleId: f.titleId, episodeId: f.episodeId, duration: 6000 };
  await report({ ...one, position: 100, at: t }); await report({ ...one, position: 110, at: t + 10 });
  const d = new Date(t * 1000), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  assert.deepEqual(db.prepare('SELECT day, seconds FROM watch_log WHERE title_id = ?').all(f.titleId), [{ day, seconds: 10 }]);
  assert.equal((await detail(f.titleId)).seasons[0].episodes[0].progress.updatedAt, t + 10);
});

test('two episodes in one file: both are seen when the file was, and only then', async () => {
  // A series with "E01-E02" in one file of 6000 s, E02 also on its own (3000 s), E03 and E04 apart.
  const f = mkFile({ kind: 'show', episode: [1, 1] }), T = f.titleId, eps = [f.episodeId];
  const add = (n, duration) => { const e = Number(db.prepare('INSERT INTO episodes (title_id, season, episode) VALUES (?,1,?)').run(T, n).lastInsertRowid); eps.push(e); return duration ? Number(db.prepare("INSERT INTO files (title_id, episode_id, path, duration, bitrate, added_at) VALUES (?,?,?,?,1000,1)").run(T, e, `/x/${T}-${n}.mkv`, duration).lastInsertRowid) : 0; };
  const alone = add(2, 3000); add(3, 3000); add(4, 3000);
  db.prepare('INSERT INTO file_episodes (file_id, episode_id, ord) VALUES (?,?,1)').run(f.fileId, eps[1]);
  const at = async (who) => { const d = await detail(T, who); return [d.seasons[0].episodes.filter((e) => e.progress?.watched).map((e) => e.episode).join(), d.nextUp?.episode]; };
  const see = async (body) => { const who = mkUser(); assert.equal((await report({ titleId: T, ...body }, who)).statusCode, 200); return at(who); };
  assert.deepEqual(await see({ episodeId: eps[0], position: 5900, duration: 6000 }), ['1,2', 3], 'by position');
  assert.deepEqual(await see({ episodeId: eps[0], position: 5400, duration: 6000, watched: true }), ['1,2', 3], 'said by the player');
  assert.deepEqual(await see({ episodeId: eps[1], position: 5900, duration: 6000 }), ['1,2', 3], 'also when it was started as the second one');
  assert.deepEqual(await see({ episodeId: eps[1], fileId: f.fileId, position: 2990, duration: 3000 }), ['1,2', 3], 'the player knows which file');
  assert.deepEqual(await see({ episodeId: eps[1], position: 2990, duration: 3000 }), ['2', 3], 'its own file says nothing about the first');
  assert.deepEqual(await see({ episodeId: eps[1], fileId: alone, position: 2990, duration: 3000 }), ['2', 3]);
  assert.deepEqual(await see({ episodeId: eps[0], position: 3000, duration: 6000 }), ['', 1], 'halfway');
  assert.deepEqual(await see({ episodeId: eps[0], position: 2000, duration: 6000, watched: true }), ['1', 2], 'on to the next one before the second began');
  assert.deepEqual(await see({ episodeId: eps[0], watched: true }), ['1', 2], 'marked by hand');
  assert.deepEqual(await see({ episodeId: eps[2], position: 2990, duration: 3000 }), ['3', 4]);
  // A late report leaves what was seen of the other one since then alone.
  const who = mkUser(), t = now(); await report({ titleId: T, episodeId: eps[1], position: 700, duration: 3000 }, who);
  await report({ titleId: T, episodeId: eps[0], position: 5900, duration: 6000, at: t - 5000 }, who); assert.deepEqual(await at(who), ['1', 2]);
});

test('own list: the same titles as on the home page, for everybody what they may see', async () => {
  const lib = (n) => Number(db.prepare("INSERT INTO libraries (name, type, paths, created_at) VALUES (?, 'movies', '[]', 1)").run(n).lastInsertRowid), open = lib('Open'), shut = lib('Dicht');
  const eve = mkUser(), a = mkFile({ libraryId: open }), b = mkFile({ libraryId: shut }), c = mkFile({ libraryId: open }), s = mkFile({ libraryId: open, kind: 'show', episode: [1, 1] });
  db.prepare('UPDATE titles SET age = 18 WHERE id = ?').run(c.titleId); db.prepare('UPDATE titles SET age = 6 WHERE id IN (?,?,?)').run(a.titleId, b.titleId, s.titleId);
  [a, b, c, s].forEach((f, i) => db.prepare('INSERT INTO mylist (user_id, title_id, added_at) VALUES (?,?,?)').run(eve.id, f.titleId, 100 + i));
  const list = async (q = '') => (await call(app, eve, 'GET', `/api/mylist${q}`)).json(), ids = async (q) => (await list(q)).items.map((t) => t.id);
  const same = async () => { const row = (await call(app, eve, 'GET', '/api/home')).json().rows.find((r) => r.id === 'mylist'); assert.deepEqual((await list()).items, row.items); };
  assert.deepEqual(await ids(), [s, c, b, a].map((f) => f.titleId)); await same();
  assert.deepEqual(await ids('?kind=show'), [s.titleId]); assert.equal((await list()).total, 4);
  db.prepare('UPDATE users SET all_libraries = 0 WHERE id = ?').run(eve.id); db.prepare('INSERT INTO library_access (user_id, library_id) VALUES (?,?)').run(eve.id, open);
  assert.deepEqual(await ids(), [s, c, a].map((f) => f.titleId)); await same();
  db.prepare('UPDATE users SET max_age = 12 WHERE id = ?').run(eve.id);
  assert.deepEqual(await ids(), [s, a].map((f) => f.titleId)); await same();
  assert.deepEqual((await call(app, ann, 'GET', '/api/mylist')).json(), { items: [], total: 0 });
  assert.equal((await call(app, null, 'GET', '/api/mylist')).statusCode, 401);
});
