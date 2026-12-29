// Stopping cleanly, and putting a backup back: with real server processes,
// because what matters is which files are on disk after one has gone.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { tmp, makeApp, mkUser, call, bearer } from './helpers.js';

const { db, MIGRATIONS, migrate, neverReuseIds } = await import('../src/db.js');
const { default: backupRoutes, createBackup, listBackups } = await import('../src/backup.js');
const { inspectBackup } = await import('../src/restore.js');
const index = fileURLToPath(new URL('../src/index.js', import.meta.url));

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
async function start(data, env = {}) {
  const port = await freePort(), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [index], { env: { PATH: process.env.PATH, HOME: data, KINOKO_DATA: data, KINOKO_PORT: String(port), KINOKO_HOST: '127.0.0.1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { log += d; });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  for (let i = 0; i < 200; i++) { try { if ((await fetch(`${base}/api/info`)).ok) break; } catch { /* not yet */ } if (child.exitCode !== null) throw new Error(log); await new Promise((r) => setTimeout(r, 50)); }
  const api = async (method, url, { token, body } = {}) => { const r = await fetch(base + url, { method, headers: { ...(token && bearer(token)), ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  return { base, child, exited, api, log: () => log };
}

test('stopping with a stream open: quick, and kinoko.db alone is a complete copy', { timeout: 40_000 }, async (t) => {
  const data = tmp('stop-'), media = tmp('media-');
  fs.mkdirSync(path.join(media, 'Groot (2001)'));
  const big = path.join(media, 'Groot (2001)', 'Groot (2001).mkv'); fs.writeFileSync(big, ''); fs.truncateSync(big, 400 * 1024 * 1024);
  const s = await start(data); t.after(() => s.child.kill('SIGKILL'));
  const { token } = (await s.api('POST', '/api/setup', { body: { name: 'Baas', password: 'geheim123' } })).body;
  assert.equal((await s.api('POST', '/api/admin/libraries', { token, body: { name: 'Films', type: 'movies', paths: [media] } })).status, 200);
  let item; for (let i = 0; i < 100 && !item; i++) { item = (await s.api('GET', '/api/browse', { token })).body.items[0]; if (!item) await new Promise((r) => setTimeout(r, 50)); }
  const detail = (await s.api('GET', `/api/titles/${item.id}`, { token })).body;
  const play = (await s.api('POST', '/api/play', { token, body: { fileId: detail.versions[0].fileId } })).body;
  // A paused player: the answer has begun, nobody reads on.
  const sock = net.connect(Number(new URL(s.base).port), '127.0.0.1'); sock.on('error', () => {}); t.after(() => sock.destroy());
  sock.write(`GET ${play.url} HTTP/1.1\r\nHost: x\r\n\r\n`);
  await new Promise((r) => sock.once('data', r)); sock.pause();

  const t0 = Date.now(); s.child.kill('SIGTERM');
  assert.equal(await s.exited, 0, s.log());
  assert.ok(Date.now() - t0 < 6500, `${Date.now() - t0} ms`);
  const wal = path.join(data, 'kinoko.db-wal');
  assert.ok(!fs.existsSync(wal) || fs.statSync(wal).size === 0);
  const copy = path.join(tmp('copy-'), 'k.db'); fs.copyFileSync(path.join(data, 'kinoko.db'), copy);
  const d = new Database(copy, { readonly: true });
  assert.equal(d.prepare('SELECT name FROM users').get().name, 'Baas');
  assert.equal(d.prepare('SELECT COUNT(*) c FROM titles').get().c, 1); d.close();
});

test('putting a backup back: safety copy, restart, old state returns, everybody signs in again', { timeout: 40_000 }, async (t) => {
  const data = tmp('restore-');
  let s = await start(data, { KINOKO_RESTART: 'auto' }); t.after(() => s.child.kill('SIGKILL'));
  const { token } = (await s.api('POST', '/api/setup', { body: { name: 'Baas', password: 'geheim123', serverName: 'Vroeger' } })).body;
  const { name } = (await s.api('POST', '/api/admin/backups', { token })).body;
  await new Promise((r) => setTimeout(r, 1100));   // backup names count in seconds
  await s.api('PUT', '/api/admin/settings', { token, body: { serverName: 'Later' } });
  const r = await s.api('POST', '/api/admin/backups/restore', { token, body: { name } });
  assert.deepEqual([r.status, r.body.restart, r.body.info.server], [200, 'automatic', 'Vroeger'], JSON.stringify(r.body));
  assert.equal(await s.exited, 75, 'an error code, so systemd starts it again');

  s = await start(data);
  assert.equal((await s.api('GET', '/api/info')).body.name, 'Vroeger');
  assert.equal((await s.api('GET', '/api/admin/backups', { token })).status, 401);
  const again = (await s.api('POST', '/api/auth/login', { body: { name: 'Baas', password: 'geheim123' } })).body.token;
  const list = (await s.api('GET', '/api/admin/backups', { token: again })).body;
  assert.equal(list.pending, null); assert.ok(list.restoredAt > 0);
  // The state from just before is still there, as a backup.
  const safety = new Database(path.join(data, 'backups', r.body.safety), { readonly: true });
  assert.equal(JSON.parse(safety.prepare("SELECT value FROM settings WHERE key = 'server_name'").get().value), 'Later'); safety.close();
  s.child.kill('SIGTERM'); await s.exited;
});

test('restore: upload, refusals, manual restart, cancel', async (t) => {
  const app = await makeApp(backupRoutes); t.after(() => app.close());
  const admin = mkUser('admin'), user = mkUser();
  process.env.KINOKO_RESTART = 'manual'; t.after(() => { delete process.env.KINOKO_RESTART; });
  const url = '/api/admin/backups/restore';
  const upload = (who, payload) => app.inject({ method: 'POST', url, headers: { ...bearer(who.token), 'content-type': 'application/octet-stream' }, payload });
  const good = fs.readFileSync(path.join(process.env.KINOKO_DATA, 'backups', createBackup()));

  assert.equal((await upload(user, good)).statusCode, 403);
  assert.equal((await call(app, admin, 'POST', url, { name: '../kinoko.db' })).statusCode, 400);
  for (const [bytes, why] of [[Buffer.from('zomaar iets'), /geen Kinoko-back-up/], [Buffer.concat([good.subarray(0, 100), Buffer.alloc(good.length - 100, 7)]), /beschadigd/]]) {
    const r = await upload(admin, bytes);
    assert.equal(r.statusCode, 400); assert.match(r.json().error, why);
  }
  const other = path.join(tmp('db-'), 'x.db');
  let d = new Database(other); d.exec('CREATE TABLE iets (id INTEGER)'); d.close();
  assert.match((await upload(admin, fs.readFileSync(other))).json().error, /niet van Kinoko/);
  fs.writeFileSync(other, good); d = new Database(other); d.pragma(`user_version = ${MIGRATIONS.length + 1}`); d.close();
  assert.match((await upload(admin, fs.readFileSync(other))).json().error, /nieuwere Kinoko/);
  assert.equal((await call(app, admin, 'GET', '/api/admin/backups')).json().pending, null, 'a refused file leaves nothing behind');

  const ok = await upload(admin, good);
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().restart, 'manual'); assert.match(ok.json().message, /Stop Kinoko/);
  assert.ok(listBackups().some((b) => b.name === ok.json().safety));
  assert.equal((await call(app, admin, 'GET', '/api/admin/backups')).json().pending.automatic, false);
  assert.equal((await call(app, admin, 'DELETE', url)).statusCode, 200);
  assert.equal((await call(app, admin, 'GET', '/api/admin/backups')).json().pending, null);
  assert.ok(db.open);
});

test('migration 11 keeps every row and reference, and ids are never handed out twice', () => {
  const d = new Database(':memory:'); d.pragma('foreign_keys = ON');
  d.exec(fs.readFileSync(new URL('../src/db.js', import.meta.url), 'utf8').match(/db\.exec\(`([\s\S]*?)`\);/)[1]);
  migrate(d, MIGRATIONS.slice(0, 9));
  d.exec(`INSERT INTO libraries (id, name, type, paths, created_at) VALUES (3, 'S', 'shows', '["/s"]', 1);
    INSERT INTO users (id, name, pass, created_at) VALUES (1, 'x', 'y', 1);
    INSERT INTO titles (id, kind, title, norm_key, added_at) VALUES (5, 'show', 'Dark', 'dark', 1);
    INSERT INTO episodes (id, title_id, season, episode) VALUES (8, 5, 1, 1);
    INSERT INTO files (id, library_id, title_id, episode_id, path, added_at) VALUES (4, 3, 5, 8, '/s/a.mkv', 1);
    INSERT INTO subtitles (file_id, lang, label, path, source) VALUES (4, 'nl', 'NL', '/s/a.srt', 'sidecar');
    INSERT INTO progress (user_id, title_id, episode_id, position, updated_at) VALUES (1, 5, 8, 100, 1), (1, 5, 40, 100, 1);`);
  assert.equal(migrate(d), MIGRATIONS.length);
  assert.equal(d.pragma('foreign_key_check').length, 0);
  assert.equal(d.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(d.prepare('SELECT f.id, f.path, e.id eid, t.title, s.label FROM files f JOIN episodes e ON e.id = f.episode_id JOIN titles t ON t.id = f.title_id JOIN subtitles s ON s.file_id = f.id').get(), { id: 4, path: '/s/a.mkv', eid: 8, title: 'Dark', label: 'NL' });
  assert.equal(d.prepare('SELECT COUNT(*) c FROM progress').get().c, 2);
  for (const i of ['files_local', 'files_remote', 'files_title', 'titles_imdb', 'tracks_local']) assert.ok(d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(i), i);
  // Episode 40 is long gone but somebody's progress still points at it; deleting 8 must not free that number either.
  d.prepare('DELETE FROM episodes WHERE id = 8').run();
  assert.equal(Number(d.prepare('INSERT INTO episodes (title_id, season, episode) VALUES (5, 1, 9)').run().lastInsertRowid), 41);
  neverReuseIds(d, 'episodes');   // a second time changes nothing
});
