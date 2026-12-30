// Places for conversions: whoever switches quality on a linked server or watches together with guests takes no
// more of them than there are films being converted, and the limits themselves stay what they were.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import tls from 'node:tls';
import { spawnSync } from 'node:child_process';
import { makeApp, mkUser, mkFile, call, tmp } from './helpers.js';
const { db, sha256 } = await import('../src/db.js');
const { run, ffmpegAvailable } = await import('../src/ffmpeg.js');
const hasFfmpeg = !!(await ffmpegAvailable());
const auth = await import('../src/auth.js'), { createSession } = auth;
const { default: streamRoutes, transcodeSessions } = await import('../src/stream.js');
const { default: activityRoutes } = await import('../src/activity.js');
const { default: watchRoutes } = await import('../src/watch.js');
const { default: federationRoutes } = await import('../src/federation.js');
const { default: castRoutes, addDevice, encodeCast, decodeCast } = await import('../src/cast.js');

const app = await makeApp(streamRoutes, activityRoutes, watchRoutes, federationRoutes, castRoutes);
const base = await app.listen({ port: 0, host: '127.0.0.1' });
after(() => app.close());
const admin = mkUser('admin', 'Baas'), ann = mkUser('user', 'Ann'), bob = mkUser('user', 'Bob'), cor = mkUser('user', 'Cor');
const stopAll = async () => { for (const t of transcodeSessions()) await call(app, admin, 'POST', `/api/admin/activity/transcodes/${t.id}/stop`, {}); assert.equal(transcodeSessions().length, 0); };
const limit = (maxTranscodes, maxPerUser) => call(app, admin, 'PUT', '/api/admin/transcoding', { maxTranscodes, maxPerUser });
const play = async (who, fileId, quality, extra = {}) => { const r = await call(app, who, 'POST', '/api/play', { fileId, quality, ...extra }); return { code: r.statusCode, ...r.json() }; };
beforeEach(stopAll);
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); return fn(); };

// This server linked to itself: once as the one that has the film, once as the one that shows it.
const lib = db.prepare("INSERT INTO libraries (name, type, paths, shared, created_at) VALUES ('Films', 'movies', '[]', 1, 1)").run().lastInsertRowid;
const key = 'k'.repeat(32), peerId = db.prepare('INSERT INTO peers (name, url, out_key, in_key_hash, created_at) VALUES (?,?,?,?,1)').run('Buur', base, key, sha256(key)).lastInsertRowid;
function linked() {
  const here = mkFile({ libraryId: lib }), there = mkFile({});
  db.prepare('UPDATE files SET peer_id = ?, remote_id = ?, library_id = NULL WHERE id = ?').run(peerId, here.fileId, there.fileId);
  return { ...there, source: here };
}

test('switching quality on a linked server frees the previous conversion there', async () => {
  await limit(2, 2);
  const f = linked();
  for (const q of ['720', '480', '360', '720', '480']) assert.equal((await play(ann, f.fileId, q)).code, 200, q);
  assert.equal(transcodeSessions().length, 1);
  assert.equal((await play(bob, mkFile({ libraryId: lib }).fileId, '360')).code, 200, 'somebody of the other server still has a place');
  await stopAll();
});

test('a linked server also hears that the film was closed, or stopped by the admin', async () => {
  await limit(2, 2);
  const f = linked(), one = await play(ann, f.fileId, '480');
  assert.equal(transcodeSessions().length, 1); assert.ok(one.sessionId);
  assert.equal((await app.inject({ url: one.url })).statusCode, 200);
  assert.equal((await call(app, ann, 'DELETE', `/api/hls/${one.sessionId}`)).statusCode, 200);
  assert.ok(await until(() => !transcodeSessions().length)); assert.equal((await app.inject({ url: one.url })).statusCode, 403);
  await play(ann, f.fileId, '480');
  const mine = (await call(app, admin, 'GET', '/api/admin/activity')).json().streams.find((s) => s.user === 'Ann');
  await call(app, admin, 'POST', `/api/admin/activity/${mine.id}/stop`, {});
  assert.ok(await until(() => !transcodeSessions().length));
  // Two viewers of the linked server keep their own film.
  await play(ann, f.fileId, '480'); await play(bob, f.fileId, '480'); assert.equal(transcodeSessions().length, 2);
  assert.equal((await play(cor, f.fileId, '480')).code, 503, 'the limit still holds');
  await stopAll();
});

test('signing out, or losing the account, frees the conversion on the linked server at once', async () => {
  await limit(4, 4);
  const f = linked(), eva = mkUser('user', 'Eva'), finn = mkUser('user', 'Finn');
  await play(eva, f.fileId, '480'); await play(finn, f.fileId, '480'); const p = await play(ann, f.fileId, '480'); assert.equal(transcodeSessions().length, 3);
  const { deleteSession, accessChanged } = auth;
  if (deleteSession) deleteSession(eva.token); else db.prepare('DELETE FROM sessions WHERE user_id = ?').run(eva.id);
  accessChanged(); assert.ok(await until(() => transcodeSessions().length === 2), 'signed out');
  db.prepare('DELETE FROM users WHERE id = ?').run(finn.id); accessChanged(); assert.ok(await until(() => transcodeSessions().length === 1), 'account gone');
  assert.equal((await app.inject({ url: p.url })).statusCode, 200, 'the others watch on');
  await stopAll();
});

async function room(fileId, guests) {
  const { code } = (await call(app, ann, 'POST', '/api/watch', { fileId, guests: true })).json();
  const names = []; for (let i = 0; i < guests; i++) names.push((await call(app, null, 'POST', `/api/watch/${code}/guest`, { name: `Gast ${i}` })).json().guest);
  const ask = async (who, quality) => { const r = await app.inject({ method: 'POST', url: `/api/watch/${code}/play`, headers: typeof who === 'string' ? { 'x-guest': who } : { authorization: `Bearer ${who.token}` }, payload: { quality } }); return { code: r.statusCode, ...r.json() }; };
  return { code, guests: names, ask };
}

for (const [where, make] of [['here', () => mkFile({ libraryId: lib })], ['on a linked server', linked]]) {
  test(`a room with guests shares one conversion (${where}), and every viewer keeps an own link`, async () => {
    await limit(2, 2);
    const f = make(), r = await room(f.fileId, 5), seen = [];
    for (const g of r.guests) seen.push(await r.ask(g, '360'));
    seen.push(await r.ask(ann, '360'), await r.ask(bob, '360'));
    assert.deepEqual(seen.map((p) => p.code), Array(7).fill(200));
    assert.equal(transcodeSessions().length, 1); assert.equal(new Set(seen.map((p) => p.url)).size, 7);
    // One guest leaves: the others go on, and that guest's address is dead.
    await app.inject({ method: 'DELETE', url: `/api/hls/${seen[0].sessionId}` });
    assert.ok([403, 404].includes((await app.inject({ url: seen[0].url })).statusCode));
    assert.equal((await app.inject({ url: seen[1].url })).statusCode, 200); assert.equal(transcodeSessions().length, 1);
    // Other qualities are other conversions, and those do count.
    assert.equal((await r.ask(r.guests[1], '480')).code, 200); assert.equal((await r.ask(r.guests[2], '720')).code, 503);
    // Guests are sent away: their addresses stop, those with an account keep watching.
    await call(app, ann, 'PUT', `/api/watch/${r.code}`, { guests: false });
    assert.ok([403, 404].includes((await app.inject({ url: seen[3].url })).statusCode)); assert.equal((await app.inject({ url: seen[6].url })).statusCode, 200);
    await stopAll();
    assert.ok([403, 404].includes((await app.inject({ url: seen[6].url })).statusCode), 'stopping the conversion stops it for all');
  });
}

test('two rooms, or two people outside a room, never share', async () => {
  await limit(2, 2);
  const f = mkFile({ libraryId: lib }), a = await room(f.fileId, 1), b = await room(f.fileId, 1);
  assert.equal((await a.ask(a.guests[0], '360')).code, 200); assert.equal((await b.ask(b.guests[0], '360')).code, 200);
  assert.equal(transcodeSessions().length, 2); assert.equal((await play(cor, f.fileId, '360')).code, 503);
  await stopAll(); await limit(0, 0);
});

test('somebody who lost access does not get in through a shared conversion', async () => {
  const f = mkFile({ libraryId: lib }), r = await room(f.fileId, 1), dan = mkUser('user', 'Dan');
  const mine = await r.ask(dan, '360'), other = await r.ask(r.guests[0], '360');
  assert.equal(transcodeSessions().length, 1); assert.equal((await app.inject({ url: mine.url })).statusCode, 200);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(dan.id);
  assert.equal((await app.inject({ url: mine.url })).statusCode, 403); assert.equal((await app.inject({ url: other.url })).statusCode, 200);
  await stopAll();
});

test('viewers of one conversion at different places in the film take turns and both get their pictures', { skip: !hasFfmpeg && 'ffmpeg is niet geïnstalleerd' }, async () => {
  const file = path.join(tmp('duo-'), 'film.mkv');
  assert.equal((await run('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=192x108:r=24:d=400', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', file], { timeout: 120_000 })).code, 0);
  const f = mkFile({ libraryId: lib, file }); db.prepare("UPDATE files SET duration = 400, height = 108, width = 192, acodec = '' WHERE id = ?").run(f.fileId);
  const r = await room(f.fileId, 2), [a, b] = [await r.ask(r.guests[0], '360'), await r.ask(r.guests[1], '360')];
  assert.equal(transcodeSessions().length, 1);
  const get = async (p, n) => { const x = await app.inject({ url: p.url.replace('index.m3u8', `${String(n).padStart(5, '0')}.ts`) }); return [x.statusCode, x.rawPayload[0]]; };
  for (let i = 0; i < 3; i++) assert.deepEqual(await Promise.all([get(a, 85 + i), get(b, i)]), [[200, 0x47], [200, 0x47]], `ronde ${i}`);
});

test('a remux passes through a linked server, and an older server on the other side is not given one', { skip: !hasFfmpeg && 'ffmpeg is niet geïnstalleerd' }, async () => {
  const file = path.join(tmp('door-'), 'film.mkv');
  assert.equal((await run('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=192x108:r=24:d=20', '-f', 'lavfi', '-i', 'sine=d=20', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-c:a', 'ac3', file])).code, 0);
  const f = linked(); db.prepare("UPDATE files SET path = ?, duration = 20, height = 108, width = 192, acodec = 'ac3' WHERE id = ?").run(file, f.source.fileId);
  const caps = { v: 2, containers: ['mp4'], vcodecs: ['h264'], acodecs: ['aac'], remux: { vcodecs: ['h264'], acodecs: ['aac'] } };
  const p = await play(ann, f.fileId, 'original', { caps }); assert.equal(p.method, 'remux'); assert.match(p.reason, /Dolby Digital/);
  const get = (n) => app.inject({ url: p.url.replace('index.m3u8', n) }), list = (await get('index.m3u8')).body; assert.match(list, /EXT-X-MAP:URI="init\.mp4"/);
  const init = await get('init.mp4'), piece = await get('00002.m4s');
  assert.deepEqual([init.statusCode, init.headers['content-type'], init.rawPayload.toString('latin1', 4, 8)], [200, 'video/mp4', 'ftyp']); assert.deepEqual([piece.statusCode, piece.rawPayload.toString('latin1', 4, 8)], [200, 'moof']);
  const old = (await app.inject({ method: 'POST', url: '/api/federation/play', headers: { authorization: `Peer ${key}` }, payload: { fileId: f.source.fileId, quality: 'original', caps } })).json();
  assert.equal(old.method, 'transcode');
});

test('casting: the next film on a device, and stopping, free the previous conversion; other viewers keep theirs', async () => {
  const sockets = new Set(); let refuse = false;
  const tv = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.statusCode = refuse ? 500 : 200; res.end(); }); }); tv.on('connection', (s) => sockets.add(s));
  await new Promise((r) => tv.listen(0, '127.0.0.1', r));
  for (const id of ['tv1', 'tv2']) addDevice({ id, kind: 'dlna', name: id, host: '127.0.0.1', control: `http://127.0.0.1:${tv.address().port}/avt` });
  try {
    await limit(2, 2);
    const films = Array.from({ length: 4 }, () => mkFile({ libraryId: lib }).fileId), cast = async (who, dev, fileId) => (await call(app, who, 'POST', `/api/cast/${dev}/play`, { fileId, quality: '360' })).statusCode;
    const mine = await play(bob, films[0], '480');
    for (const f of films) assert.equal(await cast(ann, 'tv1', f), 200);
    assert.equal(transcodeSessions().length, 2);
    // Full, and the device is Ann's: Cor does not get in, and that costs Ann nothing.
    assert.equal(await cast(cor, 'tv1', films[1]), 503); assert.equal(transcodeSessions().length, 2); assert.equal((await call(app, ann, 'POST', '/api/cast/tv1/control', { cmd: 'pause' })).statusCode, 200);
    assert.equal((await call(app, cor, 'POST', '/api/cast/tv1/control', { cmd: 'stop' })).statusCode, 404);
    assert.equal(await cast(ann, 'tv2', films[1]), 503, 'another device is another film');
    // Stopping frees the place, also when the device no longer answers.
    refuse = true; assert.equal((await call(app, ann, 'POST', '/api/cast/tv1/control', { cmd: 'stop' })).statusCode, 502);
    assert.equal(transcodeSessions().length, 1); assert.equal((await app.inject({ url: mine.url })).statusCode, 200, 'Bob watches on');
    // A device that refuses the film leaves no conversion behind.
    assert.equal(await cast(ann, 'tv1', films[2]), 502); assert.equal(transcodeSessions().length, 1); refuse = false;
    // Taking over somebody's device ends what played there.
    await limit(4, 2); assert.equal(await cast(ann, 'tv1', films[1]), 200); assert.equal(await cast(cor, 'tv1', films[2]), 200); assert.equal(transcodeSessions().length, 2);
    assert.equal((await call(app, cor, 'POST', '/api/cast/tv1/control', { cmd: 'stop' })).statusCode, 200); assert.equal(transcodeSessions().length, 1);
    assert.equal((await app.inject({ url: mine.url })).statusCode, 200);
  } finally { for (const s of sockets) s.destroy(); tv.close(); }
});

test('one account cannot take every place with remuxes: somebody else can still remux and convert', async () => {
  const caps = { v: 2, containers: ['mp4'], remux: { vcodecs: ['h264'], acodecs: ['aac'] } };
  const { keyframes } = await import('../src/keyframes.js');
  const films = Array.from({ length: 20 }, () => { const f = mkFile({ libraryId: lib, height: 480, bitrate: 1e6 }); db.prepare("UPDATE files SET duration = 60, size = 1, mtime = 1, streams = '{\"audio\":[],\"subs\":[],\"video\":{}}' WHERE id = ?").run(f.fileId); const d = path.join(process.env.KINOKO_DATA, 'keyframes'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${f.fileId}.json`), JSON.stringify({ v: 1, size: 1, mtime: 1, times: [0, 5, 10, 15, 20, 30, 40, 50] })); return f.fileId; });
  assert.ok(await keyframes(String(films[0]), '/x', { size: 1, mtime: 1, duration: 60 }));
  for (const [total, own, most] of [[4, 3, 12], [2, 2, 8], [1, 1, 4]]) {
    await stopAll(); await limit(total, own);
    const { id } = mkUser('user', `Gulzig${total}`), codes = [];
    for (const f of films) codes.push((await play({ token: createSession(id, 'x') }, f, 'original', { caps })).code);
    assert.equal(codes.filter((c) => c === 200).length, most, `${total}/${own}`); assert.ok(codes.slice(most).every((c) => c === 503));
    assert.equal((await play(bob, films[0], 'original', { caps })).code, 200, 'a remux for somebody else');
    await call(app, bob, 'POST', '/api/play', { fileId: films[0] });   // the original again: that place is free
    assert.equal((await play(cor, films[1], '360')).code, 200, `a conversion for somebody else at ${total}/${own}`);
  }
  // The ordinary limits are what they were.
  await stopAll(); await limit(2, 1); assert.equal((await play(ann, films[0], '360')).code, 200); assert.equal((await play({ token: createSession(ann.id, 'x') }, films[1], '360')).code, 503);
  assert.equal((await play(bob, films[0], '360')).code, 200); assert.equal((await play(cor, films[0], '360')).code, 503);
  await stopAll(); await limit(0, 0);
});

test('a Chromecast that refuses somebody else\'s film still listens to whoever was watching', { skip: spawnSync('openssl', ['version']).status !== 0 && 'openssl is niet geïnstalleerd' }, async () => {
  const d = tmp('tls-'), kf = path.join(d, 'k.pem'), cf = path.join(d, 'c.pem');
  assert.equal(spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', kf, '-out', cf, '-days', '2', '-subj', '/CN=proef']).status, 0);
  const heard = []; let refuse = false; const sockets = new Set();
  const tv = tls.createServer({ key: fs.readFileSync(kf), cert: fs.readFileSync(cf) }, (sock) => {
    sockets.add(sock); sock.on('error', () => {}); let buf = Buffer.alloc(0);
    const say = (namespace, payload) => sock.write(encodeCast({ source: 'receiver-0', destination: 'sender-0', namespace, payload }));
    sock.on('data', (x) => { buf = Buffer.concat([buf, x]); while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
      const n = buf.readUInt32BE(0), m = decodeCast(buf.subarray(4, 4 + n)), p = m.payload || {}; buf = buf.subarray(4 + n);
      if (p.type === 'LAUNCH') say(m.namespace, { type: 'RECEIVER_STATUS', requestId: p.requestId, status: { applications: [{ appId: p.appId, transportId: 't1' }] } });
      else if (p.type === 'LOAD') say(m.namespace, refuse ? { type: 'LOAD_FAILED', requestId: p.requestId } : { type: 'MEDIA_STATUS', requestId: p.requestId, status: [{ mediaSessionId: 7 }] });
      else if (!['CONNECT', 'PING'].includes(p.type)) heard.push(p.type);
    } });
  });
  await new Promise((r) => tv.listen(0, '127.0.0.1', r)); addDevice({ id: 'cc', kind: 'chromecast', name: 'Woonkamer', host: '127.0.0.1', port: tv.address().port });
  const cast = async (who) => (await call(app, who, 'POST', '/api/cast/cc/play', { fileId: mkFile({ libraryId: lib }).fileId, quality: '360' })).statusCode, control = (who, cmd) => call(app, who, 'POST', '/api/cast/cc/control', { cmd });
  try {
    assert.equal(await cast(ann), 200); refuse = true; assert.equal(await cast(bob), 502); refuse = false;
    assert.equal((await control(ann, 'pause')).statusCode, 200); assert.ok(await until(() => heard.includes('PAUSE')), 'the pause arrives');
    assert.equal(transcodeSessions().length, 1);
    // Once it is really taken over, the first link closes.
    assert.equal(await cast(bob), 200); assert.equal((await control(ann, 'pause')).statusCode, 404); assert.ok(await until(() => [...sockets].filter((s) => !s.destroyed).length === 1));
    await control(bob, 'stop');
  } finally { for (const s of sockets) s.destroy(); tv.close(); }
});

test('an object where a number or a name belongs is a 400, not a fault of the server', async () => {
  const bad = { toString: 1, valueOf: 1 }, f = mkFile({ libraryId: lib }), { code } = (await call(app, ann, 'POST', '/api/watch', { fileId: f.fileId })).json();
  addDevice({ id: 'tv9', kind: 'dlna', name: 'x', host: '127.0.0.1', control: 'http://127.0.0.1:1/' });
  const v2 = { v: 2, containers: ['mp4'] };
  const odd = [{ quality: bad }, { audio: bad }, { position: bad }, { fileId: bad }, { quality: '360', caps: { ...v2, audioChannels: bad } }, { caps: { ...v2, vcodecs: ['h264'], video: { h264: { bits: bad } } } }];
  for (const url of ['/api/play', `/api/watch/${code}/play`, '/api/cast/tv9/play']) for (const x of odd) {
    if ((/watch/.test(url) && x.fileId) || (/cast/.test(url) && (x.caps || x.audio))) continue;
    assert.equal((await call(app, ann, 'POST', url, { fileId: f.fileId, ...x })).statusCode, 400, `${url} ${Object.keys(x)}`);
  }
  assert.equal((await app.inject({ method: 'POST', url: '/api/federation/play', headers: { authorization: `Peer ${key}` }, payload: { fileId: f.fileId, audio: bad, quality: '360' } })).statusCode, 400);
  for (const x of [{ titleId: bad }, { position: bad }, { duration: bad }, { episodeId: bad }]) assert.equal((await call(app, ann, 'POST', '/api/progress', { titleId: f.titleId, position: 1, duration: 2, ...x })).statusCode, 400);
  assert.equal((await call(app, ann, 'POST', '/api/watch', { fileId: f.fileId, position: bad })).statusCode, 400);
  assert.equal((await call(app, ann, 'POST', '/api/play', { fileId: f.fileId, quality: 'original', audio: null, position: null, caps: null })).statusCode, 200, 'empty is not wrong');
});
