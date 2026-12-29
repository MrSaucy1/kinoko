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
