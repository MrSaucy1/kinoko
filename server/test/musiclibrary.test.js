// Music folders that are renamed, retagged or away: likes, playlists and history stay.
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, mkUser, call, tmp } from './helpers.js';

const { db, now } = await import('../src/db.js');
const { default: libraryRoutes, scanAll, scanState } = await import('../src/library.js');
const { default: musicRoutes } = await import('../src/musicapi.js');
const { ffmpegAvailable, run } = await import('../src/ffmpeg.js');
const { config } = await import('../src/config.js');
const app = await makeApp(libraryRoutes, musicRoutes);
const ann = mkUser(), admin = mkUser('admin');
test.after(() => app.close());
const scan = async () => { for (let i = 0; i < 400 && scanState.running; i++) await new Promise((r) => setTimeout(r, 25)); await scanAll(); };
const skip = !(await ffmpegAvailable()) && 'ffmpeg is niet geïnstalleerd';

test('renaming, retagging and unmounting a music folder keeps likes, playlists and history', { skip }, async () => {
  const base = tmp('muz-'), root = path.join(base, 'muziek');
  const make = async (rel, tags, seconds) => {
    const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true });
    const r = await run(config.ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', `sine=duration=${seconds}`, ...Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]), '-c:a', 'flac', '-y', f]); assert.equal(r.code, 0, r.stderr); return f;
  };
  await make('Band/Plaat/01.flac', { title: 'Een', artist: 'Band', album: 'Plaat', track: 1 }, 5);
  await make('Band/Plaat/02.flac', { title: 'Twee', artist: 'Band', album: 'Plaat', track: 2 }, 7);
  db.prepare("INSERT INTO libraries (name, type, paths, created_at) VALUES ('M', 'music', ?, 1)").run(JSON.stringify([root])); await scan();
  const ids = db.prepare('SELECT id FROM tracks ORDER BY track_no').all().map((t) => t.id);
  const pl = (await call(app, ann, 'POST', '/api/music/playlists', { name: 'Lijst' })).json().id;
  await call(app, ann, 'POST', `/api/music/playlists/${pl}/items`, { trackIds: ids });
  for (const id of ids) { await call(app, ann, 'PUT', `/api/music/likes/${id}`); db.prepare('INSERT INTO music_plays (user_id, track_id, at, seconds) VALUES (?,?,?,60)').run(ann.id, id, now()); }
  const state = async () => [(await call(app, ann, 'GET', `/api/music/playlists/${pl}`)).json().items.map((t) => t.id), db.prepare('SELECT COUNT(*) c FROM music_likes').get().c, db.prepare('SELECT COUNT(*) c FROM music_plays').get().c, db.prepare('SELECT COUNT(*) c FROM tracks').get().c];
  const want = [ids, 2, 2, 2];
  assert.deepEqual(await state(), want);

  // A cover that arrives later is picked up without touching the music files.
  fs.writeFileSync(path.join(root, 'Band/Plaat/cover.jpg'), 'x'); await scan();
  assert.match(db.prepare("SELECT cover FROM albums WHERE title = 'Plaat'").get().cover || '', /cover\.jpg$/);

  fs.renameSync(path.join(root, 'Band'), path.join(root, 'De Band')); await scan();
  assert.deepEqual(await state(), want, 'renamed folder');
  // A tagger rewrites the file: other size, time, album and name.
  fs.rmSync(path.join(root, 'De Band/Plaat/01.flac'));
  await make('Band/Plaat (2020)/01 - Een.flac', { title: 'Een', artist: 'Band', album: 'Plaat (Deluxe)', track: 1, comment: 'x'.repeat(5000) }, 5); await scan();
  assert.deepEqual(await state(), want, 'retagged file');

  fs.renameSync(root, `${root}-weg`); fs.mkdirSync(root); await scan();
  db.prepare('UPDATE tracks SET missing_since = 1').run(); await scan();
  assert.deepEqual(await state(), [[], 2, 2, 2], 'away: hidden, not removed');
  assert.equal((await call(app, admin, 'GET', '/api/admin/library/status')).json().guards[0].type, 'music');
  fs.rmdirSync(root); fs.renameSync(`${root}-weg`, root); await scan();
  assert.deepEqual(await state(), want, 'back');
  // Really deleted, and waited long enough: what somebody liked is still not thrown away by itself.
  fs.rmSync(path.join(root, 'De Band/Plaat/02.flac')); await scan();
  db.prepare('UPDATE tracks SET missing_since = 1 WHERE missing_since IS NOT NULL').run(); await scan();
  assert.deepEqual((await state()).slice(1), [2, 2, 2]);
});
