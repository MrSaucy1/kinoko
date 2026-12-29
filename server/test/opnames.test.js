// Recordings under bad circumstances: a folder that cannot be written, a channel that drops out,
// a restart halfway, and broadcasts that look alike.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { makeApp, mkUser, call, tmp } from './helpers.js';

// The clock can be moved ahead, so waiting for the next try takes no time.
let ahead = 0; const realNow = Date.now.bind(Date); Date.now = () => realNow() + ahead * 1000;

const { db, settings, now } = await import('../src/db.js');
const { default: libraryRoutes, scanState } = await import('../src/library.js');
await import('../src/metadata.js');
const { default: dvrRoutes, schedule, tick, resume, stopAll, stopRecording, applyRules, dvrDir } = await import('../src/dvr.js');
const { run, probe, ffmpegAvailable } = await import('../src/ffmpeg.js');
const { config } = await import('../src/config.js');

const app = await makeApp(libraryRoutes, dvrRoutes), admin = mkUser('admin');
const skip = !(await ffmpegAvailable()) && 'ffmpeg is niet geïnstalleerd';
const good = tmp('opn-'), file = path.join(tmp('blok-'), 'geen-map'); fs.writeFileSync(file, 'x');
settings.set('dvr_dir', good);
const src = Number(db.prepare("INSERT INTO iptv_sources (name, kind, url) VALUES ('P', 'm3u', 'http://p.invalid/x')").run().lastInsertRowid);
const channel = (name, url) => Number(db.prepare('INSERT INTO iptv_channels (source_id, ext_id, name, url) VALUES (?,?,?,?)').run(src, name, name, url).lastInsertRowid);
const rec = (id) => db.prepare('SELECT * FROM recordings WHERE id = ?').get(id);
const until = async (fn, what) => { for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`duurde te lang: ${what}`); };
const idle = async () => { await new Promise((r) => setTimeout(r, 100)); await until(() => !scanState.running, 'scan'); };

let clip, long, mode = 'einde';
const tv = http.createServer((req, res) => { if (mode === 'dood') { res.statusCode = 403; return res.end(); } res.setHeader('content-type', 'video/mp2t'); return fs.createReadStream(mode === 'open' ? long : clip).pipe(res, { end: mode === 'einde' }); });
await new Promise((r) => tv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${tv.address().port}/live.ts`;
test.after(() => { stopAll(); tv.closeAllConnections(); tv.close(); return app.close(); });
if (!skip) for (const [name, sec] of [['kort', 3], ['lang', 12]]) {
  const f = path.join(tmp('tv-'), `${name}.ts`); if (sec === 3) clip = f; else long = f;   // ffmpeg looks at five seconds before it writes anything
  assert.equal((await run(config.ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=10', '-f', 'lavfi', '-i', 'sine', '-t', String(sec), '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-c:a', 'aac', '-f', 'mpegts', f])).code, 0);
}

test('a folder that cannot be written never stops the server; recording starts once it is back', { skip }, async () => {
  mode = 'open'; settings.set('dvr_dir', path.join(file, 'opnames'));
  const ch = channel('Een', url), t = now(), a = schedule({ channelId: ch, title: 'Journaal', start: t - 10, end: t + 3600 }), b = schedule({ channelId: ch, title: 'Kort', start: t - 20, end: t + 60 });
  tick(); tick();
  for (const id of [a, b]) { assert.equal(rec(id).status, 'scheduled'); assert.match(rec(id).error, /opnamemap.*ENOTDIR/); }
  ahead += 120; tick();
  assert.equal(rec(b).status, 'failed'); assert.match(rec(b).error, /opnamemap/, 'the reason is kept');
  settings.set('dvr_dir', good); ahead += 600; tick();
  assert.equal(rec(a).status, 'recording'); assert.equal(rec(a).error, '');
  await until(() => fs.existsSync(rec(a).path) && fs.statSync(rec(a).path).size > 1000, 'eerste deel');
  assert.equal((await call(app, admin, 'DELETE', `/api/admin/dvr/${a}`)).json().stopped, true);
  await until(() => rec(a).status === 'done', 'afronden'); await idle();
});

test('the real server survives it too', async () => {
  const data = tmp('srv-'), port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const env = { ...process.env, KINOKO_DATA: data, KINOKO_PORT: String(port), KINOKO_HOST: '127.0.0.1' }, cwd = path.resolve(import.meta.dirname, '..');
  const prep = `const { db, settings } = await import('./src/db.js'); settings.set('dvr_dir', ${JSON.stringify(path.join(file, 'x'))});
    db.exec("INSERT INTO iptv_sources (id, name, kind, url) VALUES (1,'P','m3u','http://127.0.0.1:1/x'); INSERT INTO iptv_channels (id, source_id, ext_id, name, url) VALUES (1,1,'a','A','http://127.0.0.1:1/a')");
    const t = Math.floor(Date.now() / 1000); for (const s of ['scheduled', 'recording']) db.prepare("INSERT INTO recordings (channel_id, title, start_at, end_at, status, path, created_at) VALUES (1, 'X', ?, ?, ?, ?, 1)").run(t - 5, t + 900, s, ${JSON.stringify(path.join(file, 'x', '.opname', '2-1.mkv'))});`;
  await new Promise((r) => spawn('node', ['--input-type=module', '-e', prep], { env, cwd, stdio: 'inherit' }).on('close', r));
  const p = spawn('node', ['src/index.js'], { env, cwd, stdio: 'ignore' }); let gone = false; p.on('exit', () => { gone = true; });
  try {
    let ok = false;
    for (let i = 0; i < 100 && !gone && !ok; i++) { try { ok = (await fetch(`http://127.0.0.1:${port}/api/info`)).ok; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    assert.ok(ok, 'started'); await new Promise((r) => setTimeout(r, 1500)); assert.equal(gone, false, 'still running');
  } finally { p.kill('SIGKILL'); }
});

test('a channel that drops out is picked up again, and the pieces become one file', { skip }, async () => {
  mode = 'einde';
  const id = schedule({ channelId: channel('Hapert', url), title: "Film met 'aanhaling'", start: now() - 5, end: now() + 400 });
  tick(); await until(() => /viel weg/.test(rec(id).error), 'eerste onderbreking');
  assert.equal(rec(id).status, 'recording');
  mode = 'dood'; ahead += 15; tick(); await until(() => /geen beeld/.test(rec(id).error), 'geen beeld'); assert.equal(rec(id).status, 'recording');
  mode = 'einde'; ahead += 60; tick(); await until(() => /viel weg/.test(rec(id).error), 'tweede deel');
  ahead += 400; tick(); await until(() => rec(id).status !== 'recording', 'samenvoegen');
  const r = rec(id); assert.equal(r.status, 'done'); assert.match(r.error, /onderbroken/);
  const seconds = (await probe(r.path)).duration; assert.ok(seconds > 5 && seconds < 7.5, `twee keer drie seconden, niet ${seconds}`);
  assert.deepEqual(fs.readdirSync(path.join(good, '.opname')).filter((n) => n.startsWith(`${id}-`)), []);
  await idle();
});

test('a restart halfway: the recording goes on instead of being called finished', { skip }, async () => {
  mode = 'open';
  const id = schedule({ channelId: channel('Herstart', url), title: 'Avondfilm', start: now() - 5, end: now() + 3600 }), first = () => path.join(good, '.opname', `${id}-1.mkv`);
  tick(); await until(() => fs.existsSync(first()) && fs.statSync(first()).size > 1000, 'eerste deel');
  stopAll(); await new Promise((r) => setTimeout(r, 1000));
  assert.equal(rec(id).status, 'recording', 'not "done" because the server stopped');
  resume();
  assert.match(rec(id).path, /-2\.mkv$/); await until(() => fs.existsSync(rec(id).path) && fs.statSync(rec(id).path).size > 1000, 'tweede deel');
  stopRecording(id); await until(() => rec(id).status === 'done', 'afronden');
  assert.ok((await probe(rec(id).path)).duration > 18); await idle();
  // Over by the time the server is back: what there is, is saved.
  const late = schedule({ channelId: channel('Laat', url), title: 'Laat', start: now() - 5, end: now() + 100 });
  tick(); await until(() => rec(late).path && fs.existsSync(rec(late).path) && fs.statSync(rec(late).path).size > 1000, 'deel');
  stopAll(); await new Promise((r) => setTimeout(r, 800)); ahead += 200; resume();
  await until(() => rec(late).status === 'done', 'redden'); await idle();
});

test('a channel that falls silent without hanging up: the recording ends when the programme does', { skip }, async () => {
  mode = 'open';
  const id = schedule({ channelId: channel('Stil', url), title: 'Stilgevallen', start: now() - 5, end: now() + 600 });
  tick(); await until(() => rec(id).path && fs.existsSync(rec(id).path) && fs.statSync(rec(id).path).size > 1000, 'deel');
  ahead += 700; tick(); assert.equal(rec(id).status, 'recording', 'the extra minutes at the end still count');
  ahead += 200; tick(); tick(); await until(() => rec(id).status === 'done', 'afronden');
  assert.ok((await probe(rec(id).path)).duration > 8, 'what did arrive is kept'); await idle();
});

test('every broadcast is a title of its own, also with the same name and time', { skip }, async () => {
  mode = 'einde';
  const t = now(), ids = ['X1', 'X2'].map((n) => schedule({ channelId: channel(n, url), title: 'Dutch Nieuws 2024', start: t - 10, end: t + 2 }));
  ids.push(schedule({ channelId: channel('X3', url), title: 'Dutch Nieuws 2024', start: t - 8, end: t + 2 }));
  tick(); for (const id of ids) await until(() => rec(id).status === 'done', 'opname');
  assert.equal(new Set(ids.map((id) => rec(id).path)).size, 3);
  await idle(); db.prepare('UPDATE titles SET meta_at = NULL').run(); await call(app, admin, 'POST', '/api/admin/scan'); await idle();
  const titles = ids.map((id) => db.prepare('SELECT t.id, t.title, t.overview, t.meta_source FROM files f JOIN titles t ON t.id = f.title_id WHERE f.path = ?').get(rec(id).path));
  assert.equal(new Set(titles.map((x) => x.id)).size, 3);
  for (const x of titles) { assert.match(x.title, /^Dutch Nieuws 2024 · \d+ \S+ \d\d:\d\d$/); assert.match(x.overview, /Opgenomen van X\d/); }
  // Removing one takes its folder along and nothing else.
  const gone = rec(ids[0]).path; await call(app, admin, 'DELETE', `/api/admin/dvr/${ids[0]}`); await idle();
  assert.equal(fs.existsSync(path.dirname(gone)), false); assert.ok(fs.existsSync(rec(ids[1]).path)); assert.equal(dvrDir(), good);
});

test('series rule: called off stays off, and a programme that moves is not recorded twice', async () => {
  const ch = channel('Serie', 'http://p.invalid/s'), t = now(), rule = db.prepare("INSERT INTO record_rules (channel_id, match, created_at) VALUES (?, 'soap', 1)").run(ch).lastInsertRowid;
  const at = (d) => async (id) => (id === ch ? [{ title: 'Soap', start: t + 5000 + d, end: t + 6800 + d }, { title: 'Soap', start: t + 90000, end: t + 91800 }] : []);
  assert.equal(await applyRules(at(0)), 2);
  assert.equal(await applyRules(at(300)), 0);
  const [first] = db.prepare('SELECT * FROM recordings WHERE rule_id = ? ORDER BY start_at').all(rule);
  assert.deepEqual([first.start_at, first.end_at], [t + 5300, t + 7100]);
  await call(app, admin, 'DELETE', `/api/admin/dvr/${first.id}`);
  assert.equal(await applyRules(at(300)), 0); assert.equal(await applyRules(at(600)), 0);
  assert.equal(rec(first.id).status, 'cancelled');
  assert.equal(await applyRules(async () => { throw new Error('gids weg'); }), 0);
});

test('what is being recorded counts for the limit: older recordings make way, then the recording itself waits', { skip }, async () => {
  mode = 'open';
  const before = db.prepare("SELECT id FROM recordings WHERE status = 'done'").all().map((r) => r.id); for (const id of before) await call(app, admin, 'DELETE', `/api/admin/dvr/${id}`); await idle();
  const old = path.join(good, 'oud.mkv'); fs.writeFileSync(old, 'x');
  const kept = Number(db.prepare("INSERT INTO recordings (channel_name, title, start_at, end_at, status, path, size, created_at) VALUES ('x', 'Oud', 1, 2, 'done', ?, 500, 1)").run(old).lastInsertRowid);
  const id = schedule({ channelId: channel('Vol', url), title: 'Lang', start: now() - 5, end: now() + 3600 }), used = async () => (await call(app, admin, 'GET', '/api/admin/dvr')).json().used;
  tick(); await until(() => rec(id).path && fs.existsSync(rec(id).path) && fs.statSync(rec(id).path).size > 1000, 'deel');
  assert.ok(await used() > 1500, 'the running one is counted'); tick(); assert.ok(rec(kept));
  // Two gigabytes that take up no room on the disk, as if it had been going for hours.
  settings.set('dvr_limit_gb', 1); const big = (n) => { const f = path.join(good, '.opname', `${n}-0.mkv`); fs.writeFileSync(f, ''); fs.truncateSync(f, 2 * 1024 ** 3); return f; };
  const hours = big(id); tick();
  assert.equal(rec(kept), undefined, 'the oldest goes first'); assert.equal(fs.existsSync(old), false);
  await until(() => /opslaglimiet/.test(rec(id).error), 'wachten'); assert.equal(rec(id).status, 'recording');
  ahead += 30; tick(); assert.match(rec(id).error, /opslaglimiet van 1,0 GB/); assert.match(rec(id).path, /-1\.mkv$/, 'no new part while there is no room');
  fs.unlinkSync(hours); ahead += 600; tick(); assert.match(rec(id).path, /-2\.mkv$/, 'goes on when there is room'); assert.equal(rec(id).error, '');
  await until(() => fs.existsSync(rec(id).path) && fs.statSync(rec(id).path).size > 1000, 'tweede deel');
  // Another one that fills everything does not cost the one that was just finished.
  const other = Number(db.prepare("INSERT INTO recordings (title, start_at, end_at, status, path, created_at) VALUES ('Ander', 1, ?, 'recording', ?, 1)").run(now() + 999, path.join(good, '.opname', '0-1.mkv')).lastInsertRowid), more = big(other);
  stopRecording(id); await until(() => rec(id)?.status !== 'recording', 'afronden'); assert.equal(rec(id)?.status, 'done'); assert.ok(fs.existsSync(rec(id).path), 'what was just recorded is not removed at once');
  db.prepare('DELETE FROM recordings WHERE id = ?').run(other); fs.unlinkSync(more); settings.set('dvr_limit_gb', 50);
  await idle();
});

test('a disk that is nearly full: nothing starts, what runs stops in time and is kept', { skip }, async () => {
  mode = 'open'; const real = fs.statfsSync; let free = 700 * 1024 ** 2; fs.statfsSync = () => ({ blocks: 1e9, bsize: 1, bavail: free });
  try {
    const id = schedule({ channelId: channel('Schijf', url), title: 'Schijf vol', start: now() - 5, end: now() + 3600 });
    tick(); assert.equal(rec(id).status, 'scheduled'); assert.match(rec(id).error, /schijfruimte.*700 MB/);
    free = 5 * 1024 ** 3; ahead += 60; tick(); assert.equal(rec(id).status, 'recording');
    await until(() => fs.existsSync(rec(id).path) && fs.statSync(rec(id).path).size > 1000, 'deel');
    free = 700 * 1024 ** 2; tick(); await new Promise((r) => setTimeout(r, 300)); assert.equal(rec(id).error, '', 'less than it takes to begin is still enough to go on');
    free = 300 * 1024 ** 2; tick(); await until(() => /schijfruimte.*300 MB/.test(rec(id).error), 'gestopt'); assert.equal(rec(id).status, 'recording');
    // Told to stop while it was already stopping for lack of room: then it is over, and does not begin again later.
    const two = schedule({ channelId: channel('Schijf 2', url), title: 'Toch niet', start: now() - 5, end: now() + 3600 }); free = 5 * 1024 ** 3; tick();
    await until(() => rec(two).path && fs.existsSync(rec(two).path) && fs.statSync(rec(two).path).size > 1000, 'deel');
    stopRecording(id); await until(() => rec(id).status === 'done', 'eerste af'); free = 300 * 1024 ** 2; tick(); stopRecording(two); await until(() => rec(two).status === 'done', 'gestopt door de beheerder');
    const three = schedule({ channelId: channel('Schijf 3', url), title: 'Schijf vol', start: now() - 5, end: now() + 3600 }); free = 5 * 1024 ** 3; tick();
    await until(() => rec(three).path && fs.existsSync(rec(three).path) && fs.statSync(rec(three).path).size > 1000, 'deel'); free = 300 * 1024 ** 2; tick(); await until(() => /schijfruimte/.test(rec(three).error), 'gestopt');
    // No room until the programme is over: the part that is there is kept, without writing a second copy of it.
    ahead += 3700; tick(); await until(() => rec(three).status === 'done', 'afronden');
    assert.match(rec(three).error, /^Te weinig schijfruimte.*ontbreekt/); assert.ok(!/gaat verder/.test(rec(three).error)); assert.ok(fs.statSync(rec(three).path).size > 1000);
    assert.deepEqual(fs.readdirSync(path.join(good, '.opname')).filter((n) => n.startsWith(`${three}-`)), []);
    assert.equal((await call(app, admin, 'GET', '/api/admin/dvr')).json().free, free); await idle();
  } finally { fs.statfsSync = real; }
});
