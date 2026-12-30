// Who may reach what, for how long, and what is accepted from elsewhere:
// linked servers, playback links, watch rooms, sign-in and conversions.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { makeApp, mkUser, mkFile, call, tmp, bearer } from './helpers.js';

const { db, settings, now, sha256, MIGRATIONS, migrate } = await import('../src/db.js');
const { default: authRoutes, login, createUser } = await import('../src/auth.js');
const { default: streamRoutes, transcodeSessions } = await import('../src/stream.js');
const { default: subtitleRoutes } = await import('../src/subtitles.js');
const { default: catalogRoutes } = await import('../src/catalog.js');
const { default: watchRoutes } = await import('../src/watch.js');
const { default: metadataRoutes } = await import('../src/metadata.js');
const { default: federationRoutes, syncPeer } = await import('../src/federation.js');
const { default: activityRoutes } = await import('../src/activity.js');
const { default: requestRoutes } = await import('../src/requests.js');
const { default: musicRoutes } = await import('../src/musicapi.js');
const { default: iptvRoutes } = await import('../src/iptv.js');
const { default: remoteRoutes } = await import('../src/remote.js');
const { ffmpegAvailable, run } = await import('../src/ffmpeg.js');
const hasFfmpeg = !!(await ffmpegAvailable());

const app = await makeApp(authRoutes, streamRoutes, subtitleRoutes, catalogRoutes, watchRoutes, metadataRoutes, federationRoutes, activityRoutes, requestRoutes, musicRoutes, iptvRoutes, remoteRoutes);
await app.listen({ port: 0, host: '127.0.0.1' });
const port = app.server.address().port;
test.after(() => app.close());
const admin = mkUser('admin'), ann = mkUser('user', 'Ann'), bob = mkUser('user', 'Bob');
const get = (url, headers = {}) => app.inject({ url, headers });
const lib = (name, type = 'movies', dir = '/nergens') => Number(db.prepare('INSERT INTO libraries (name, type, paths, created_at) VALUES (?,?,?,1)').run(name, type, JSON.stringify([dir])).lastInsertRowid);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0]);

// ---- a linked server that does not play by the rules ---------------------------
const peerSays = { name: 'Vriend', titles: [], play: null, tracks: [], hits: [], media: {} };
const other = http.createServer((req, res) => {
  peerSays.hits.push(req.url);
  const json = (d) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(d)); };
  if (req.url === '/api/federation/catalog') return json({ name: peerSays.name, titles: peerSays.titles });
  if (req.url === '/api/federation/music/catalog') return json({ tracks: peerSays.tracks });
  if (req.url === '/api/federation/play') return json(peerSays.play);
  const m = peerSays.media[req.url.split('?')[0]];
  if (!m) { res.statusCode = 404; return res.end('<script>1</script>'); }
  if (m.to) { res.statusCode = 302; res.setHeader('location', m.to); return res.end(); }
  res.setHeader('content-type', m.type); return res.end(m.body);
});
await new Promise((r) => other.listen(0, '127.0.0.1', r));
const inside = http.createServer((req, res) => { inside.hits++; res.setHeader('content-type', 'image/jpeg'); res.end(JPEG); }); inside.hits = 0;
await new Promise((r) => inside.listen(0, '127.0.0.1', r));
test.after(() => { other.close(); inside.close(); });
const base = `http://127.0.0.1:${other.address().port}`, insideUrl = `http://127.0.0.1:${inside.address().port}`;
const peer = db.prepare('SELECT * FROM peers WHERE id = ?').get(db.prepare("INSERT INTO peers (name, url, out_key, created_at) VALUES ('Vriend', ?, 'sleutel-sleutel-sleutel-1', 1)").run(base).lastInsertRowid);
const theirs = (title, extra = {}, file = {}) => ({ kind: 'movie', title, year: 2001, imdb_id: null, tmdb_id: null, rating: null, runtime: null, poster: null, backdrop: null, trailer: null, files: [{ id: 1, duration: 100, bitrate: 1000, height: 480, width: 640, container: 'mp4', vcodec: 'h264', acodec: 'aac', ...file }], ...extra });
const titleOf = (name) => db.prepare('SELECT * FROM titles WHERE title = ?').get(name);

test('a linked server cannot name a file on this disk, or an address inside the network, as a picture', async () => {
  const secret = path.join(tmp('geheim-'), 'geheim.txt'); fs.writeFileSync(secret, 'root:x:0:0 geheim');
  peerSays.titles = [theirs('Bestand', { poster: `file:${secret}`, backdrop: `${insideUrl}/x.jpg` }), theirs('Binnen', { poster: `${insideUrl}/api/img/t/1/poster`, backdrop: `${base}/api/img/t/7/backdrop?v=0a1b2c3d` }, { id: 2 }),
    theirs('Omleiding', { poster: `${base}/api/img/t/8/poster` }, { id: 3 }), theirs('Pagina', { poster: `${base}/api/img/t/9/poster` }, { id: 4 })];
  peerSays.media = { '/api/img/t/7/backdrop': { type: 'image/jpeg', body: JPEG }, '/api/img/t/8/poster': { to: `${insideUrl.replace('127.0.0.1', 'localhost')}/y.jpg` }, '/api/img/t/9/poster': { type: 'image/jpeg', body: '<html><script>1</script>' } };
  await syncPeer(peer);
  for (const [name, which, want] of [['Bestand', 'poster', 404], ['Bestand', 'backdrop', 404], ['Binnen', 'poster', 404], ['Binnen', 'backdrop', 200], ['Omleiding', 'poster', 404], ['Pagina', 'poster', 404]]) {
    const r = await get(`/api/img/t/${titleOf(name).id}/${which}`);
    assert.equal(r.statusCode, want, `${name} ${which}`); assert.ok(!r.body.includes('geheim') && !r.body.includes('<script'));
  }
  assert.equal(inside.hits, 0, 'nothing inside the network was contacted');
  assert.ok(peerSays.hits.includes('/api/img/t/7/backdrop?v=0a1b2c3d'), 'its real pictures come from that server itself');
});

test('a linked server cannot send this one on to another port of its machine', async () => {
  const from = inside.hits;
  Object.assign(peerSays.media, { '/api/img/t/71/poster': { to: `${insideUrl}/geheim` }, '/api/img/t/72/poster': { to: '/api/img/t/73/poster' }, '/api/img/t/73/poster': { type: 'image/jpeg', body: JPEG } });
  peerSays.titles = [theirs('Andere Poort', { poster: `${base}/api/img/t/71/poster` }), theirs('Zelfde Poort', { poster: `${base}/api/img/t/72/poster` }, { id: 2 })]; await syncPeer(peer);
  const shown = async (name) => (await get(`/api/img/t/${titleOf(name).id}/poster`)).statusCode;
  assert.equal(await shown('Zelfde Poort'), 200); assert.equal(await shown('Andere Poort'), 404); assert.equal(inside.hits, from, 'the other service heard nothing');
});

test('an IPv6 address that wraps a home address counts as that home address', async () => {
  const { isPrivateIp, isLoopbackUrl } = await import('../src/outbound.js');
  for (const ip of ['64:ff9b::7f00:1', '64:ff9b::192.168.1.10', '64:ff9b:0:0:0:0:a00:1', '2002:c0a8:10a::1', '2002:7f00:1::', '::ffff:10.0.0.1', '::1', 'fe80::1%eth0']) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['64:ff9b::808:808', '2002:808:808::1', '2606:4700::1111', '8.8.8.8']) assert.equal(isPrivateIp(ip), false, ip);
  assert.equal(await isLoopbackUrl('http://[64:ff9b::7f00:1]:8096'), true); assert.equal(await isLoopbackUrl('http://[2002:c0a8:10a::1]:8096'), false, 'a home network may be linked');
});

test('a file next to the media is served, any other file is not, even when the database says so', async () => {
  const dir = tmp('films-'); lib('Met posters', 'movies', dir);
  fs.writeFileSync(path.join(dir, 'poster.jpg'), JPEG); fs.writeFileSync(path.join(dir, 'tekst.jpg'), 'gewoon tekst');
  const outside = path.join(tmp('elders-'), 'poster.jpg'); fs.writeFileSync(outside, JPEG);
  const f = mkFile({ title: 'Poster' }), set = (v) => db.prepare('UPDATE titles SET poster = ? WHERE id = ?').run(v, f.titleId);
  const status = async (v) => { set(v); return (await get(`/api/img/t/${f.titleId}/poster`)).statusCode; };
  assert.equal(await status(`file:${dir}/poster.jpg`), 200);
  assert.equal(await status(`file:${dir}/tekst.jpg`), 404);
  assert.equal(await status(`file:${outside}`), 404);
  assert.equal(await status(`file:${dir}/../${path.basename(path.dirname(outside))}/poster.jpg`), 404);
  assert.equal(await status(`${insideUrl}/z.jpg`), 404); assert.equal(inside.hits, 0);
});

test('metadata from a linked server is typed and limited before it is stored', async () => {
  const box = { html: '<img src=x onerror=1>' };
  peerSays.name = box;
  peerSays.titles = [null, 'x', { kind: 'movie' }, { kind: 'raar', title: 'Raar', files: [{ id: 9 }] }, theirs('Zonder geldig bestand', {}, { id: '1; DROP' }),
    theirs('Vreemd', { overview: box, tagline: 'a'.repeat(9000), genres: [box, 'Drama', 5], directors: box, rating: 'hoog', runtime: -4, trailer: '"><script>', imdb_id: "tt1' OR 1",
      cast: [{ name: 'Jan', role: box, photo: 'https://meekijker.invalid/p.jpg' }, { name: box }, { name: 'Piet', role: 'Held', photo: 'https://image.tmdb.org/t/p/w185/a.jpg' }], series: [{ id: 'Q1', name: box }], tmdb_collection: { id: 'x', name: 'y' } },
    { streams: { audio: [{ index: 0, lang: box, title: box, codec: 'aac' }], subs: 'x' } })];
  await syncPeer(peer); peerSays.name = 'Vriend';
  assert.equal(db.prepare('SELECT COUNT(*) c FROM files WHERE peer_id = ?').get(peer.id).c, 1);
  const d = (await call(app, ann, 'GET', `/api/titles/${titleOf('Vreemd').id}`)).json();
  assert.deepEqual(d.cast, [{ name: 'Jan', role: '', photo: null }, { name: 'Piet', role: 'Held', photo: 'https://image.tmdb.org/t/p/w185/a.jpg' }]);
  assert.deepEqual([d.overview, d.genres, d.directors, d.rating, d.runtime, d.trailer, d.imdbId, d.tagline.length], ['', ['Drama'], [], null, null, null, null, 500]);
  assert.deepEqual(d.versions[0].audio, [{ index: 0, codec: 'aac', channels: 2, lang: 'und', title: '', default: false }]);
  assert.equal(d.versions[0].server.name, 'Vriend');
});

test('streams of a linked server: only for the viewer they were made for, and never as a web page', async () => {
  peerSays.titles = [theirs('Via Vriend')]; await syncPeer(peer);
  const file = db.prepare('SELECT id FROM files WHERE peer_id = ?').get(peer.id), T = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  const page = { type: 'text/html', body: '<script>1</script>' };
  peerSays.media = { [`/api/stream/${T}`]: page, [`/api/subs/3/${T}.vtt`]: { type: 'text/html', body: '1\n00:00:01,000 --> 00:00:02,000\nhoi' } };
  peerSays.play = { mode: 'direct', url: `/api/stream/${T}`, download: `/api/stream/${T}?download=1&x=1`, sessionId: 'q', evil: page, duration: 100, audio: [], markers: {}, subtitles: [{ id: 3, lang: 'nl', label: 'NL', url: `/api/subs/3/${T}.vtt` }, { id: 4, url: 'https://elders.invalid/x.vtt' }] };
  const p = (await call(app, ann, 'POST', '/api/play', { fileId: file.id })).json();
  assert.equal(p.evil, undefined); assert.equal(p.subtitles.length, 1); assert.ok(p.url.startsWith('/api/peer/'));
  assert.equal((await get(`/api/peer/${peer.id}/stream/${T}`)).statusCode === 200, false, 'no way in without a link of our own');
  const r = await get(p.url);
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['content-type'], 'application/octet-stream'); assert.equal(r.headers['x-content-type-options'], 'nosniff'); assert.match(r.headers['content-security-policy'], /sandbox/);
  assert.match((await get(p.download)).headers['content-disposition'], /^attachment/);
  const sub = await get(p.subtitles[0].url);
  assert.match(sub.headers['content-type'], /^text\/vtt/); assert.match(sub.body, /^WEBVTT/);
  assert.notEqual((await get(p.url.replace(`stream/${T}`, 'admin/users'))).statusCode, 200);
  // Media types it is allowed to name pass, so playing keeps working.
  peerSays.media[`/api/stream/${T}`] = { type: 'video/mp4', body: 'film' };
  assert.equal((await get(p.url)).headers['content-type'], 'video/mp4');
  // Taking the right to linked servers away ends the link.
  await call(app, admin, 'PUT', `/api/admin/users/${ann.id}`, { allLibraries: false, allowPeers: false, libraries: [] });
  assert.equal((await get(p.url)).statusCode, 403);
  await call(app, admin, 'PUT', `/api/admin/users/${ann.id}`, { allLibraries: true, allowPeers: true });
  for (const url of ['https://elders.invalid/a', '/api/admin/users', '/api/stream/../admin', { html: 'x' }]) {
    peerSays.play = { mode: 'direct', url }; assert.equal((await call(app, ann, 'POST', '/api/play', { fileId: file.id })).statusCode, 502);
  }
});

test('linking: an address that leads back to this machine or carries a login is refused, a home network is fine', async () => {
  const key = 'k'.repeat(40), invite = () => { const t = `uitnodiging-${Math.random().toString(36).slice(2)}-lang-genoeg`; db.prepare('INSERT INTO peer_invites (token, mutual, created_at, expires_at) VALUES (?,1,1,?)').run(t, now() + 900); return t; };
  const accept = async (url) => (await app.inject({ method: 'POST', url: '/api/federation/accept', payload: { token: invite(), name: 'Huis', url, key } })).statusCode;
  for (const url of ['http://127.0.0.1:9', 'http://localhost:9', 'http://[::1]:9', 'http://[::ffff:127.0.0.1]:9', 'http://169.254.169.254', 'http://a:b@192.168.1.4', 'file:///etc', 'ftp://x']) assert.equal(await accept(url), 400, url);
  assert.equal(await accept('http://192.168.99.4:8096/'), 200);
  assert.equal(db.prepare("SELECT name FROM peers WHERE url = 'http://192.168.99.4:8096'").get().name, 'Huis');
  db.prepare("DELETE FROM peers WHERE name = 'Huis'").run();
});

test('a subtitle needs a link that was made for its own film', async () => {
  const a = mkFile({ title: 'Ondertiteld' }), b = mkFile({ title: 'Andere film' });
  const vtt = path.join(tmp('s-'), 'a.srt'); fs.writeFileSync(vtt, '1\n00:00:01,000 --> 00:00:02,000\ngeheime zin\n');
  const id = db.prepare("INSERT INTO subtitles (file_id, lang, label, path, source) VALUES (?, 'nl', 'NL', ?, 'sidecar')").run(a.fileId, vtt).lastInsertRowid;
  const own = (await call(app, ann, 'POST', '/api/play', { fileId: a.fileId, track: false })).json().subtitles[0].url;
  assert.match((await get(own)).body, /geheime zin/);
  const wrong = (await call(app, bob, 'POST', '/api/play', { fileId: b.fileId })).json().url.split('/').pop();
  for (const t of ['willekeurig', wrong]) { const r = await get(`/api/subs/${id}/${t}.vtt`); assert.equal(r.statusCode, 404); assert.ok(!r.body.includes('geheime')); }
});

test('playback links end with the session, the account and the right to see the film', async () => {
  const shut = lib('Afgeschermd'), f = mkFile({ title: 'Kluisfilm', libraryId: shut });
  const links = async (u) => { const p = (await call(app, u, 'POST', '/api/play', { fileId: f.fileId, track: false })).json(); return [p.url, p.download]; };
  const codes = async (list) => Promise.all(list.map(async (u) => (await get(u)).statusCode));
  const carl = mkUser('user', 'Carl');
  let l = await links(carl);
  assert.deepEqual(await codes(l), [200, 200]);
  await call(app, admin, 'PUT', `/api/admin/users/${carl.id}`, { allLibraries: false, libraries: [] });
  assert.deepEqual(await codes(l), [403, 403]);
  await call(app, admin, 'PUT', `/api/admin/users/${carl.id}`, { allLibraries: true });
  l = await links(carl);
  await call(app, admin, 'PUT', `/api/admin/users/${carl.id}`, { maxQuality: '480' });
  assert.deepEqual(await codes(l), [403, 403], 'a lower quality limit counts for links that are already out');
  await call(app, admin, 'PUT', `/api/admin/users/${carl.id}`, { maxQuality: '' });
  l = await links(carl);
  await call(app, carl, 'POST', '/api/auth/logout');
  assert.deepEqual(await codes(l), [403, 403]);
  const dora = mkUser('user', 'Dora'); l = await links(dora);
  await call(app, admin, 'DELETE', `/api/admin/users/${dora.id}`);
  assert.deepEqual(await codes(l), [403, 403]);
});

test('a transfer that is already running is cut when its owner signs out', async () => {
  const big = path.join(tmp('groot-'), 'film.mkv'); fs.writeFileSync(big, Buffer.alloc(24 * 1024 * 1024));
  const f = mkFile({ title: 'Lange download', file: big }), eva = mkUser('user', 'Eva');
  const url = (await call(app, eva, 'POST', '/api/play', { fileId: f.fileId, track: false })).json().download;
  const res = await new Promise((resolve, reject) => http.get({ port, path: url }, resolve).on('error', reject));
  let size = 0; const ended = new Promise((r) => { res.on('error', () => {}); res.on('close', r); });
  await new Promise((r) => res.once('data', (d) => { size += d.length; res.pause(); r(); })); res.on('data', (d) => { size += d.length; });
  const seen = (await call(app, admin, 'GET', '/api/admin/activity')).json().streams.find((s) => s.user === 'Eva');
  assert.equal(seen?.mode, 'download', 'a download shows up once it is used');
  await call(app, eva, 'POST', '/api/auth/logout');
  res.resume(); await ended;
  assert.ok(size < 24 * 1024 * 1024, 'the rest never arrived');
});

const join = (code, q, origin) => new Promise((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/watch/${code}/ws?${q}`, origin ? { origin } : {}), got = [];
  const c = { ws, got, closed: null, send: (m) => ws.send(JSON.stringify(m)), wait: async (fn, ms = 1500) => { for (const t = Date.now() + ms; Date.now() < t;) { const m = got.find(fn); if (m) return m; await new Promise((r) => setTimeout(r, 15)); } return null; } };
  ws.on('message', (d) => { got.push(JSON.parse(d)); resolve(c); }); ws.on('close', (n) => { c.closed = n; resolve(c); }); ws.on('error', () => resolve(c));
});
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); return fn(); };

test('a guest gets no more than the host, takes nothing home, and comes in only when the host allows it', async () => {
  const f = mkFile({ title: 'Alle Leeftijden' }), g = mkFile({ title: 'Volwassen' });
  db.prepare('UPDATE titles SET age = 0 WHERE id = ?').run(f.titleId); db.prepare('UPDATE titles SET age = 18 WHERE id = ?').run(g.titleId);
  const guest = async (code) => app.inject({ method: 'POST', url: `/api/watch/${code}/guest`, payload: { name: 'Gast' } });
  const play = (code, token, body = {}) => app.inject({ method: 'POST', url: `/api/watch/${code}/play`, headers: { 'x-guest': token }, payload: body });
  const code = (await call(app, ann, 'POST', '/api/watch', { fileId: f.fileId })).json().code;
  const token = (await guest(code)).json().guest, p = (await play(code, token)).json();
  assert.equal(p.download, undefined); assert.equal((await get(p.url)).statusCode, 200); assert.notEqual((await get(`${p.url}?download=1`)).statusCode, 200);
  assert.ok((await call(app, admin, 'GET', '/api/admin/activity')).json().streams.some((s) => s.user === 'Gast (gast van Ann)'));

  // A child on this server may not see the second film: guests stay out until the host says otherwise.
  const kid = mkUser('user', 'Kind'); await call(app, admin, 'PUT', `/api/admin/users/${kid.id}`, { maxAge: 9 });
  const shut = (await call(app, ann, 'POST', '/api/watch', { fileId: g.fileId })).json().code;
  assert.equal((await call(app, kid, 'GET', `/api/watch/${shut}`)).statusCode, 403);
  assert.equal((await guest(shut)).statusCode, 403);
  const peek = await get(`/api/watch/${shut}`); assert.equal(peek.json().guests, false); assert.ok(!peek.body.includes('Volwassen'));
  assert.equal((await call(app, bob, 'PUT', `/api/watch/${shut}`, { guests: true })).statusCode, 403);
  assert.equal((await call(app, ann, 'PUT', `/api/watch/${shut}`, { guests: true })).statusCode, 200);
  const t2 = (await guest(shut)).json().guest, p2 = (await play(shut, t2)).json();
  assert.equal((await get(p2.url)).statusCode, 200);
  const sock = await join(shut, `guest=${t2}`);
  await call(app, ann, 'PUT', `/api/watch/${shut}`, { guests: false });
  assert.equal(await until(() => sock.closed), 4003); assert.equal((await get(p2.url)).statusCode, 403); assert.equal((await play(shut, t2)).statusCode, 403);

  // The guest of a child sees what the child may see, also when somebody else picks the next film.
  const small = (await call(app, kid, 'POST', '/api/watch', { fileId: f.fileId, guests: true })).json().code, t3 = (await guest(small)).json().guest;
  const gs = await join(small, `guest=${t3}`), as = await join(small, `token=${ann.token}`);
  as.send({ t: 'load', fileId: g.fileId });
  assert.equal(await until(() => gs.closed), 4003); assert.equal((await play(small, t3)).statusCode, 403);
  as.ws.close();
  settings.set('watch_guests', false); assert.equal((await guest(code)).statusCode, 403); settings.set('watch_guests', true);
  await call(app, admin, 'DELETE', `/api/admin/users/${kid.id}`);
});

test('guests who never show up make room after a few minutes; who is watching stays, and who dropped out may return', async () => {
  const f = mkFile({ title: 'Volle Kamer' }), code = (await call(app, ann, 'POST', '/api/watch', { fileId: f.fileId, guests: true })).json().code, real = Date.now;
  const guest = () => app.inject({ method: 'POST', url: `/api/watch/${code}/guest`, payload: { name: 'Gast' } });
  const play = async (token) => (await app.inject({ method: 'POST', url: `/api/watch/${code}/play`, headers: { 'x-guest': token }, payload: {} })).statusCode;
  const tokens = []; for (let i = 0; i < 20; i++) tokens.push((await guest()).json().guest);
  const here = await join(code, `guest=${tokens[0]}`), left = await join(code, `guest=${tokens[1]}`); left.ws.close(); await until(() => left.closed);
  assert.equal((await guest()).statusCode, 429, 'full');
  try {
    Date.now = () => real() + 4 * 60_000; assert.equal((await guest()).statusCode, 429, 'too soon');
    assert.equal(await play(tokens[2]), 200);   // no connection yet, but a sign of life
    Date.now = () => real() + 6 * 60_000;
    const again = []; for (let i = 0; i < 25; i++) again.push((await guest()).statusCode);
    assert.equal(again.filter((c) => c === 200).length, 18, 'all places but those of the two who are there');
    assert.equal(await play(tokens[0]), 200); assert.equal(await play(tokens[1]), 200, 'back after a dropped connection'); assert.equal(await play(tokens[3]), 401);
    assert.equal(here.closed, null);
  } finally { Date.now = real; here.ws.close(); }
});

test('watching together: a late request for what is already playing does not stop it for the others', async (t) => {
  const one = mkFile({ title: 'Deel Een' }), two = mkFile({ title: 'Deel Twee' }), code = (await call(app, ann, 'POST', '/api/watch', { fileId: one.fileId })).json().code;
  const a = await join(code, `token=${ann.token}`), b = await join(code, `token=${bob.token}`); t.after(() => { a.ws.terminate(); b.ws.terminate(); });
  const state = async () => { const c = await join(code, `token=${ann.token}`); c.ws.close(); return c.got[0].state; };
  const loads = (c) => c.got.filter((m) => m.t === 'load').length, real = Date.now;
  a.send({ t: 'load', fileId: two.fileId }); assert.ok(await b.wait((m) => m.t === 'load'));
  a.send({ t: 'play', position: 40 }); assert.ok(await b.wait((m) => m.t === 'state'));
  b.send({ t: 'load', fileId: two.fileId }); assert.ok(await until(() => loads(b) === 2));
  const mine = b.got.filter((m) => m.t === 'load')[1]; assert.equal(mine.state.playing, true); assert.ok(mine.state.position >= 40); assert.equal(mine.byId, ''); assert.equal(mine.room.fileId, two.fileId);
  let s = await state(); assert.equal(s.playing, true); assert.ok(s.position >= 40); assert.equal(loads(a), 1, 'the others hear nothing');
  // Another film, one that stands still, or one that is over, does start from the beginning.
  try { Date.now = () => real() + 7000_000; b.send({ t: 'load', fileId: two.fileId }); assert.ok(await until(() => loads(a) === 2), 'over'); } finally { Date.now = real; }
  a.send({ t: 'pause', position: 500 }); a.send({ t: 'load', fileId: two.fileId }); assert.ok(await until(() => loads(b) === 4));
  a.send({ t: 'play', position: 9 }); a.send({ t: 'load', fileId: one.fileId }); assert.ok(await until(() => loads(b) === 5));
  s = await state(); assert.deepEqual([s.playing, s.position, s.fileId], [false, 0, one.fileId]);
});

test('a removed account loses its place in a room, and a room goes with its host', async () => {
  const f = mkFile({ title: 'Kamerfilm' }), h = mkFile({ title: 'Volgende' }), gone = mkUser('user', 'Vertrokken'), host = mkUser('user', 'Gastheer');
  const code = (await call(app, ann, 'POST', '/api/watch', { fileId: f.fileId })).json().code;
  const a = await join(code, `token=${ann.token}`), x = await join(code, `token=${gone.token}`);
  db.prepare('DELETE FROM users WHERE id = ?').run(gone.id);   // behind the server's back, so only the check on the message itself can stop it
  x.send({ t: 'load', fileId: h.fileId });
  assert.equal(await a.wait((m) => m.t === 'load', 400), null); assert.ok(await until(() => x.closed));
  a.ws.close();
  const c2 = (await call(app, host, 'POST', '/api/watch', { fileId: f.fileId })).json().code;
  await call(app, admin, 'DELETE', `/api/admin/users/${host.id}`);
  assert.equal((await call(app, ann, 'GET', `/api/watch/${c2}`)).statusCode, 404);
});

test('WebSockets: only pages of this server, and codes cannot be tried without end', async () => {
  const f = mkFile({ title: 'Oorsprong' }), code = (await call(app, ann, 'POST', '/api/watch', { fileId: f.fileId })).json().code;
  assert.ok((await join(code, `token=${ann.token}`, 'https://elders.invalid')).closed);
  settings.set('public_url', 'https://kinoko.voorbeeld.invalid');
  for (const o of [undefined, `http://127.0.0.1:${port}`, 'https://kinoko.voorbeeld.invalid']) { const c = await join(code, `token=${ann.token}`, o); assert.equal(c.got[0]?.t, 'hello', String(o)); c.ws.close(); }
  settings.set('public_url', '');
  let last; for (let i = 0; i < 25; i++) last = await app.inject({ url: `/api/watch/ZZZZ${i}`, remoteAddress: '203.0.113.9' });
  assert.equal(last.statusCode, 429);
  assert.equal((await app.inject({ url: `/api/watch/${code}`, remoteAddress: '203.0.113.10' })).statusCode, 200);
});

test('WebSockets behind a proxy on another port: open when it names the port, otherwise shut and told to the admin', async () => {
  const f = mkFile({ title: 'Poort' }), code = (await call(app, ann, 'POST', '/api/watch', { fileId: f.fileId })).json().code;
  const knock = (headers, q = `token=${ann.token}`) => new Promise((resolve) => { const ws = new WebSocket(`ws://127.0.0.1:${port}/api/watch/${code}/ws?${q}`, { headers }); ws.on('message', () => { ws.close(); resolve('open'); }); ws.on('close', () => resolve('dicht')); });
  const told = async () => (await call(app, admin, 'GET', '/api/admin/remote')).json().refusedPort, page = 'https://k.voorbeeld.invalid:8443', Host = 'k.voorbeeld.invalid';
  assert.equal(await knock({ Origin: page, Host }, 'token=onzin'), 'dicht'); assert.equal(await told(), null, 'a stranger puts nothing in the admin pages');
  for (const Origin of ['https://elders.invalid:8443', 'https://elders.invalid', 'null', `https://x.${Host}`]) { assert.equal(await knock({ Origin, Host, 'X-Forwarded-Port': '8443' }), 'dicht', Origin); assert.equal(await told(), null, Origin); }
  assert.equal(await knock({ Origin: page, Host }), 'dicht');
  const t = await told(); assert.deepEqual([t.origin, t.host], [page, Host]);
  assert.equal(await knock({ Origin: page, Host, 'X-Forwarded-Port': '9000' }), 'dicht', 'another service on the same machine');
  assert.equal(await knock({ Origin: page, Host, 'X-Forwarded-Port': '8443' }), 'open'); assert.equal(await told(), null, 'solved, so the message is gone');
  assert.equal(await knock({ Origin: page, Host: `${Host}:8443` }), 'open');
});

test('sign-in: another account does not reset the counter, and an unknown name takes as long as a known one', async () => {
  createUser({ name: 'Doelwit', password: 'geheim123' }); createUser({ name: 'Eigen', password: 'geheim123' });
  const attempt = (name, pass, ip) => { try { return login(name, pass, 'x', ip).token ? 200 : 0; } catch (e) { return e.status; } };
  const seen = []; for (let i = 0; i < 24; i++) { seen.push(attempt('Doelwit', 'fout', '198.51.100.1')); if (i % 5 === 4) attempt('Eigen', 'geheim123', '198.51.100.1'); }
  assert.ok(seen.includes(429), 'guessing stops even with good sign-ins in between');
  // Spread over many addresses the name itself is what counts; its owner still gets in from a known place.
  assert.equal(attempt('Eigen', 'geheim123', '198.51.100.2'), 200);
  let r; for (let i = 0; i < 40; i++) r = attempt('Eigen', 'fout', `203.0.113.${i}`);
  assert.equal(r, 429); assert.equal(attempt('Eigen', 'geheim123', '198.51.100.2'), 200);
  // A typo of your own is forgiven once you are in.
  for (let round = 0; round < 3; round++) { for (let i = 0; i < 5; i++) attempt('Eigen', 'fout', '198.51.100.7'); assert.equal(attempt('Eigen', 'geheim123', '198.51.100.7'), 200); }
  const time = (name, n) => { const all = []; for (let i = 0; i < 7; i++) { const t = process.hrtime.bigint(); attempt(name, 'fout', `192.0.2.${n + i}`); all.push(Number(process.hrtime.bigint() - t) / 1e6); } return all.sort((a, b) => a - b)[3]; };
  const known = time('Doelwit', 1), unknown = time('Bestaatniet', 50);
  assert.ok(unknown > known / 3, `known ${known.toFixed(1)} ms, unknown ${unknown.toFixed(1)} ms`);
});

test('a place somebody signed in from is remembered over a restart, without its address, and not for ever', async () => {
  const id = createUser({ name: 'Vaste Gast', password: 'geheim123' }), home = '198.51.100.77'; login('Vaste Gast', 'geheim123', 'x', home);
  // A new process on the same data: strangers have used up the tries for this name.
  const restart = (ip, dataDir = process.env.KINOKO_DATA) => new Promise((resolve) => {
    const code = `const { login } = await import('./src/auth.js'); console.warn = () => {};
      for (let i = 0; i < 30; i++) { try { login('Vaste Gast', 'fout', 'x', '203.0.113.' + i); } catch {} }
      try { console.log('uitslag', login('Vaste Gast', 'geheim123', 'x', '${ip}').token ? 200 : 0); } catch (e) { console.log('uitslag', e.status); }`;
    const p = spawn('node', ['--input-type=module', '-e', code], { cwd: path.resolve(import.meta.dirname, '..'), env: { ...process.env, KINOKO_DATA: dataDir }, stdio: ['ignore', 'pipe', 'inherit'] }); let out = '';
    p.stdout.on('data', (d) => { out += d; }); p.on('close', () => resolve(Number(/uitslag (\d+)/.exec(out)?.[1])));
  });
  assert.equal(await restart('198.51.100.78'), 429); assert.equal(await restart(home), 200);
  const rows = db.prepare('SELECT * FROM login_places WHERE user_id = ?').all(id); assert.equal(rows.length, 1); assert.ok(!JSON.stringify(rows).includes(home));
  // The key is not in the database, so a copy of that alone does not give the addresses away.
  const key = path.join(process.env.KINOKO_DATA, 'login-places.key'); assert.equal(fs.statSync(key).mode & 0o777, 0o600);
  assert.ok(![...db.prepare('SELECT value FROM settings').all()].some((r) => r.value.includes(fs.readFileSync(key).toString('base64url'))));
  db.prepare('UPDATE login_places SET seen_at = ? WHERE user_id = ?').run(now() - 91 * 86400, id);
  assert.equal(await restart(home), 429, 'too long ago');
  const { purgePlaces } = await import('../src/auth.js'); assert.equal(purgePlaces(), 1);
  for (let i = 0; i < 60; i++) login('Vaste Gast', 'geheim123', 'x', `198.18.0.${i}`);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM login_places WHERE user_id = ?').get(id).n, 50);
  db.prepare('DELETE FROM users WHERE id = ?').run(id); assert.equal(db.prepare('SELECT COUNT(*) n FROM login_places WHERE user_id = ?').get(id).n, 0);
});

test('the database holds no usable session, and sessions from before the change keep working', async () => {
  const dump = JSON.stringify(db.prepare('SELECT * FROM sessions').all());
  assert.ok(!dump.includes(ann.token));
  const { default: Database } = await import('better-sqlite3');
  const old = new Database(':memory:'); old.pragma('foreign_keys = ON');
  old.exec(fs.readFileSync(new URL('../src/db.js', import.meta.url), 'utf8').match(/db\.exec\(`([\s\S]*?)`\);/)[1]);
  migrate(old, MIGRATIONS.slice(0, 9));
  old.exec(`INSERT INTO users (id, name, pass, created_at) VALUES (1, 'x', 'y', 1); INSERT INTO sessions VALUES ('oud-token', 1, 'Tv', 5, 6);
    INSERT INTO peers (id, name, url, created_at) VALUES (4, 'V', 'https://vriend.invalid', 1);
    INSERT INTO titles (id, kind, title, norm_key, added_at, meta_source, meta_at, poster, backdrop, cast_json, genres, trailer) VALUES
      (1, 'movie', 'A', 'a', 1, 'peer', 1, 'file:/etc/passwd', 'https://vriend.invalid/api/img/t/5/backdrop?v=ab', '[{"name":"J","role":{"html":"<b>"}}]', '[{"html":"x"},"Drama"]', '"><i'),
      (2, 'movie', 'B', 'b', 1, 'tmdb', 1, 'https://image.tmdb.org/t/p/w500/x.jpg', 'file:/m/fanart.jpg', '[]', '[]', 'abcdefghijk');
    INSERT INTO files (id, peer_id, remote_id, title_id, path, added_at, streams) VALUES (1, 4, 1, 1, 'peer:4:1', 1, '{"audio":[{"lang":{"html":"x"}}]}')`);
  assert.ok(migrate(old) >= 10);
  assert.deepEqual(old.prepare('SELECT token, user_id, device, created_at, last_seen FROM sessions').get(), { token: sha256('oud-token'), user_id: 1, device: 'Tv', created_at: 5, last_seen: 6 });
  const [a, b] = old.prepare('SELECT * FROM titles ORDER BY id').all();
  assert.deepEqual([a.poster, a.backdrop, JSON.parse(a.cast_json), a.genres, a.trailer, a.meta_at], [null, 'peer:4:/api/img/t/5/backdrop?v=ab', [{ name: 'J', role: '', photo: null }], '["Drama"]', null, null]);
  assert.deepEqual([b.poster, b.backdrop, b.trailer, b.meta_at], ['https://image.tmdb.org/t/p/w500/x.jpg', 'file:/m/fanart.jpg', 'abcdefghijk', 1], 'what this server found itself is left alone');
  assert.equal(JSON.parse(old.prepare('SELECT streams FROM files').get().streams).audio[0].lang, 'und');
});

test('conversions: a limit per user and in total, visible and stoppable one by one', async () => {
  const f = mkFile({ title: 'Omzetten' }), us = ['Een', 'Twee', 'Drie'].map((n) => mkUser('user', n));
  assert.equal((await call(app, admin, 'PUT', '/api/admin/transcoding', { maxTranscodes: 2, maxPerUser: 1, maxMusic: 99 })).statusCode, 400);
  assert.equal((await call(app, admin, 'PUT', '/api/admin/transcoding', { maxTranscodes: 2, maxPerUser: 1 })).statusCode, 200);
  for (const t of transcodeSessions()) await call(app, admin, 'POST', `/api/admin/activity/transcodes/${t.id}/stop`, {});
  const ask = (u, body = {}) => call(app, u, 'POST', '/api/play', { fileId: f.fileId, quality: '360', ...body });
  const first = await ask(us[0]); assert.equal(first.statusCode, 200);
  assert.equal((await ask(us[0], { quality: '480' })).statusCode, 200, 'another quality on the same device replaces the first');
  const tablet = { token: (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { name: 'Een', password: 'geheim123' }, remoteAddress: '192.0.2.200' })).json().token };
  assert.equal((await ask(tablet)).statusCode, 503, 'one per user');
  assert.equal((await ask(us[1], { track: false })).statusCode, 200);
  const full = await ask(us[2]); assert.equal(full.statusCode, 503); assert.match(full.json().error, /maximale aantal omzettingen \(2\)/);
  assert.equal((await call(app, us[2], 'POST', '/api/play', { fileId: f.fileId, quality: 'original' })).statusCode, 200, 'the original always plays');
  const act = (await call(app, admin, 'GET', '/api/admin/activity')).json();
  assert.deepEqual(act.transcodes.map((t) => t.user).sort(), ['Een', 'Twee']); assert.ok(act.streams.some((s) => s.user === 'Twee' && s.transcoding), 'also when the client asked not to be tracked');
  assert.equal((await call(app, ann, 'POST', `/api/admin/activity/transcodes/${act.transcodes[0].id}/stop`, {})).statusCode, 403);
  assert.equal((await call(app, admin, 'POST', `/api/admin/activity/transcodes/${act.transcodes[0].id}/stop`, {})).statusCode, 200);
  assert.equal((await ask(us[2])).statusCode, 200, 'the place is free again');
  await call(app, admin, 'PUT', '/api/admin/transcoding', { maxTranscodes: 0, maxPerUser: 0 });
  for (const t of transcodeSessions()) await call(app, admin, 'POST', `/api/admin/activity/transcodes/${t.id}/stop`, {});
});

test('songs wait in line to be converted', { skip: !hasFfmpeg && 'ffmpeg is niet geïnstalleerd' }, async () => {
  await call(app, admin, 'PUT', '/api/admin/transcoding', { maxMusic: 1 });
  const dir = tmp('muziek-'), l = lib('Liedjes', 'music', dir), ids = [];
  await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=d=90', '-y', path.join(dir, '0.flac')]);
  const artist = db.prepare("INSERT INTO artists (name, norm) VALUES ('Rij', 'rij')").run().lastInsertRowid, album = db.prepare("INSERT INTO albums (title, norm, artist_id, added_at) VALUES ('Rij', 'rij', ?, 1)").run(artist).lastInsertRowid;
  for (let i = 0; i < 6; i++) { const p = path.join(dir, `${i}.flac`); if (i) fs.copyFileSync(path.join(dir, '0.flac'), p); ids.push(Number(db.prepare("INSERT INTO tracks (library_id, album_id, artist_id, title, norm, path, codec, bitrate, added_at, mtime) VALUES (?,?,?,?,?,?,'flac',900000,1,1)").run(l, album, artist, `L${i}`, `l${i}`, p).lastInsertRowid)); }
  const { items } = (await call(app, ann, 'POST', '/api/music/play', { trackIds: ids, quality: '160' })).json();
  let most = 0; const jobs = items.map((i) => get(i.url));
  await new Promise((r) => setImmediate(r));
  const seen = (await call(app, admin, 'GET', '/api/admin/activity')).json().transcodes.filter((t) => t.kind === 'music');
  assert.ok(seen.some((t) => t.queued && t.user === 'Ann'));
  const last = seen.at(-1); assert.equal((await call(app, admin, 'POST', `/api/admin/activity/transcodes/${last.id}/stop`, {})).statusCode, 200);
  const timer = setInterval(() => { most = Math.max(most, fs.readdirSync(path.join(process.env.KINOKO_DATA, 'music')).filter((n) => n.endsWith('.part')).length); }, 5);
  const codes = (await Promise.all(jobs)).map((r) => r.statusCode); clearInterval(timer);
  assert.deepEqual(codes.sort(), [200, 200, 200, 200, 200, 503]); assert.ok(most <= 1, `${most} at once`);
  await call(app, admin, 'PUT', '/api/admin/transcoding', { maxMusic: 0 });
});

test('live tv addresses belong to a session', async () => {
  const provider = http.createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end('ts'); }); await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  const src = db.prepare("INSERT INTO iptv_sources (name, kind, url, proxy) VALUES ('P', 'm3u', 'x', 1)").run().lastInsertRowid;
  db.prepare("INSERT INTO iptv_channels (source_id, ext_id, name, category, url) VALUES (?, 'a', 'Eén', 'Alg', ?)").run(src, `http://127.0.0.1:${provider.address().port}/`);
  const u = mkUser('user', 'Zapper'), url = (await call(app, u, 'GET', '/api/iptv?category=Alg')).json().channels[0].url;
  const r = await get(url); assert.equal(r.statusCode, 200); assert.equal(r.headers['content-type'], 'video/mp2t');
  await call(app, u, 'POST', '/api/auth/logout');
  assert.equal((await get(url)).statusCode, 403); provider.close();
});

test('live tv addresses stop when the account gets an age limit, also what is already running', async () => {
  const provider = http.createServer((q, s) => { s.setHeader('content-type', 'video/mp2t'); s.write('beeld'); }); await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  const src = db.prepare("INSERT INTO iptv_sources (name, kind, url, proxy) VALUES ('L', 'm3u', 'x', 1)").run().lastInsertRowid;
  db.prepare("INSERT INTO iptv_channels (source_id, ext_id, name, category, url) VALUES (?, 'l', 'Laat', 'Leeftijd', ?)").run(src, `http://127.0.0.1:${provider.address().port}/`);
  const u = mkUser('user', 'Puber'), url = (await call(app, u, 'GET', '/api/iptv?category=Leeftijd')).json().channels[0].url, hls = `${url.replace('/stream/', '/live/')}/index.m3u8`;
  const open = async (at) => { const r = await fetch(`http://127.0.0.1:${port}${at}`); return { status: r.status, reader: r.body.getReader() }; };
  try {
    const running = await open(url); assert.equal(running.status, 200); await running.reader.read();
    const early = await open(hls); assert.equal(early.status, 404, 'a good address of a channel that is not running'); await early.reader.cancel();
    assert.equal((await call(app, admin, 'PUT', `/api/admin/users/${u.id}`, { maxAge: 12 })).statusCode, 200);
    assert.equal(await Promise.race([running.reader.read().then((r) => (r.done ? 'dicht' : 'data'), () => 'dicht'), new Promise((r) => setTimeout(r, 2000, 'loopt'))]), 'dicht');
    for (const at of [url, hls]) { const r = await open(at); assert.equal(r.status, 403, at); await r.reader.cancel(); }
    await call(app, admin, 'PUT', `/api/admin/users/${u.id}`, { maxAge: null });
    const back = await open(url); assert.equal(back.status, 200, 'and it works again without the limit'); await back.reader.cancel();
  } finally { provider.closeAllConnections(); provider.close(); }
});

test('only the real domains count as subtitle and poster source', async () => {
  const f = mkFile({ title: 'Bron' });
  const dl = async (url) => (await call(app, ann, 'POST', `/api/files/${f.fileId}/subtitles/download`, { url, lang: 'nl' })).statusCode;
  assert.equal(await dl('https://kwaadstrem.io/x'), 400); assert.equal(await dl('https://a.strem.io.elders.invalid/x'), 400);
  assert.equal(await dl('https://subs5.strem.io/x'), 502, 'the real one is tried (there is no network in tests)');
  const poster = async (title, p) => { const { id } = (await call(app, ann, 'POST', '/api/requests', { kind: 'movie', title, poster: p })).json(); return db.prepare('SELECT poster FROM requests WHERE id = ?').get(id).poster; };
  assert.equal(await poster('Nep', 'https://kwaadstrem.io/p.jpg'), null); assert.equal(await poster('Echt', 'https://images.strem.io/p.jpg'), 'https://images.strem.io/p.jpg');
});

test('asking for a film in a closed library does not reveal that it is there', async () => {
  const shut = lib('Dicht'); mkFile({ title: 'verborgen schat', libraryId: shut });
  db.prepare("UPDATE titles SET norm_key = 'verborgen schat|2001', year = 2001 WHERE title = 'verborgen schat'").run();
  const lim = mkUser('user', 'Beperkt'); await call(app, admin, 'PUT', `/api/admin/users/${lim.id}`, { allLibraries: false, libraries: [] });
  const ask = (u) => call(app, u, 'POST', '/api/requests', { kind: 'movie', title: 'Verborgen Schat', year: 2001 });
  assert.equal((await ask(bob)).statusCode, 409); assert.equal((await ask(lim)).statusCode, 200);
  assert.equal((await call(app, admin, 'GET', '/api/admin/requests')).json().requests.find((r) => r.title === 'Verborgen Schat').onServer, true, 'the admin does see it');
});

// ---- the web GUI ------------------------------------------------------------------
test('h(): what comes from the server is text, never attributes or markup', async () => {
  class Node {} class Element extends Node {
    constructor(tag) { super(); this.tag = tag; this.kids = []; this.attrs = {}; this.on = {}; this.style = {}; this.innerHTML = ''; this.href = ''; this.title = ''; }
    append(...k) { this.kids.push(...k); } replaceChildren() {} setAttribute(k, v) { this.attrs[k] = v; } addEventListener(k, f) { this.on[k] = f; }
  }
  const el = (t) => new Element(t), before = { ...globalThis };
  Object.assign(globalThis, { Node, Element, localStorage: { getItem: () => '' }, document: { createElement: el, createElementNS: (_, t) => el(t), addEventListener() {}, getElementById: () => null }, window: { addEventListener() {} } });
  try {
    const { h, api, parseData } = await import('../../web/js/core.js');
    const real = globalThis.fetch;
    globalThis.fetch = async () => new Response('{"html":"<img>","innerHTML":"<img>","onclick":"x","__proto__":{"title":"x"},"list":[{"innerHTML":"<img>","title":"t"}],"naam":"Jan"}');
    const d = await api('/x'); globalThis.fetch = real;
    for (const bad of [d.list[0], d.list, d, parseData ? parseData('{"title":"x"}') : d]) { const x = h('b', bad); assert.deepEqual([x.innerHTML, x.title, x.kids.length, Object.keys(x.on).length], ['', '', 0, 0]); }
    assert.deepEqual(h('b', d.naam, 5).kids, ['Jan', '5']);
    const literal = h('a', { innerHTML: '<img>', html: '<img>', href: 'java\nscript:alert(1)', title: 'ok', onclick: 'x' });
    assert.deepEqual([literal.innerHTML, literal.href, literal.title, Object.keys(literal.on).length], ['', '', 'ok', 0]);
    assert.equal(h('a', { href: '/films' }).href, '/films');
  } finally { for (const k of ['Node', 'Element', 'localStorage', 'document', 'window']) if (k in before) globalThis[k] = before[k]; else delete globalThis[k]; }
});

test('the running server: strict headers, nothing inline, and the trailer page may be framed by us only', async () => {
  const p = 20000 + Math.floor(Math.random() * 20000), data = fs.mkdtempSync(path.join(os.tmpdir(), 'kinoko-kop-'));
  const child = spawn(process.execPath, [new URL('../src/index.js', import.meta.url).pathname], { env: { ...process.env, KINOKO_PORT: String(p), KINOKO_HOST: '127.0.0.1', KINOKO_DATA: data, KINOKO_FFMPEG: '/bin/false' }, stdio: 'ignore' });
  try {
    const at = `http://127.0.0.1:${p}`; let ok = false;
    for (let i = 0; i < 100 && !ok; i++) { ok = await fetch(`${at}/api/info`).then((r) => r.ok, () => false); if (!ok) await new Promise((r) => setTimeout(r, 100)); }
    for (const url of ['/', '/w/ABCDEF', '/js/main.js', '/trailer.html?v=abcdefghijk', '/api/info', '/api/niets']) {
      const r = await fetch(at + url), csp = r.headers.get('content-security-policy') || '';
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff', url); assert.ok(r.headers.get('referrer-policy') && r.headers.get('x-frame-options'), url);
      assert.match(csp, url.startsWith('/trailer') ? /frame-ancestors 'self'/ : /frame-ancestors 'none'/, url);
      const code = /script-src ([^;]*)/.exec(csp)?.[1] || /default-src ([^;]*)/.exec(csp)[1]; assert.ok(!/unsafe|\*|https?:/.test(code), `${url}: ${code}`);
      if ((r.headers.get('content-type') || '').includes('html')) assert.doesNotMatch(await r.text(), /<script(?![^>]*\bsrc=)|\son\w+=/i, url);
    }
  } finally { child.kill('SIGKILL'); fs.rmSync(data, { recursive: true, force: true }); }
});

test('a relayed link opens the one thing it was made for, and the original stays within the limit of the account', async () => {
  const T = 'oorspronkelijk-kaartje', S = 'ondertitel-kaartje-1', H = 'omzetting-nummer-een', P = 'plaatjes-kaartje-1';
  peerSays.titles = [theirs('Doorgegeven', {}, { id: 71, height: 1080, width: 1920, bitrate: 9e6 })]; await syncPeer(peer);
  const file = db.prepare('SELECT id FROM files WHERE title_id = ?').get(titleOf('Doorgegeven').id).id, max = mkUser('user', 'Max');
  peerSays.media = { [`/api/stream/${T}`]: { type: 'video/mp4', body: 'film' }, [`/api/subs/5/${S}.vtt`]: { type: 'text/vtt', body: 'WEBVTT\n' }, [`/api/hls/${H}/index.m3u8`]: { type: 'application/vnd.apple.mpegurl', body: '#EXTM3U\n#EXTINF:4.0,\n00000.ts\n' }, [`/api/hls/${H}/00000.ts`]: { type: 'video/mp2t', body: 'stuk' }, [`/api/trickplay/${P}/1.jpg`]: { type: 'image/jpeg', body: JPEG } };
  const direct = { mode: 'direct', url: `/api/stream/${T}`, download: `/api/stream/${T}?download=1`, subtitles: [{ id: 5, lang: 'nl', label: 'NL', url: `/api/subs/5/${S}.vtt` }], trickplay: { base: `/api/trickplay/${P}/`, interval: 10, width: 240, height: 135, cols: 10, rows: 10, count: 5, sheets: 1 } };
  peerSays.play = direct;
  const p = (await call(app, max, 'POST', '/api/play', { fileId: file })).json(), code = async (u) => (await get(u)).statusCode;
  assert.deepEqual([await code(p.url), await code(p.download), await code(p.subtitles[0].url), await code(`${p.trickplay.base}1.jpg`)], [200, 200, 200, 200]);
  const swap = (u, path) => u.replace(/^(\/api\/peer\/\d+\/[^/]+\/).*/, `$1${path}`), sub = p.subtitles[0].url;
  // The key of a subtitle opens that subtitle, not the film next to it.
  assert.equal(await code(swap(sub, `stream/${T}`)), 403); assert.equal(await code(swap(sub, `hls/${H}/index.m3u8`)), 403); assert.equal(await code(swap(p.trickplay.base, `stream/${T}`)), 403); assert.equal(await code(swap(p.url, `subs/5/${S}.vtt`)), 403);
  peerSays.play = { mode: 'hls', quality: '480', url: `/api/hls/${H}/index.m3u8`, subtitles: [] };
  const h = (await call(app, bob, 'POST', '/api/play', { fileId: file, quality: '480' })).json();
  assert.equal(await code(h.url), 200); assert.equal(await code(h.url.replace('index.m3u8', '00000.ts')), 200); assert.equal(await code(swap(h.url, `stream/${T}`)), 403);
  // A limit set later closes the links that were already given out; the subtitles stay.
  db.prepare("UPDATE users SET max_quality = '480' WHERE id = ?").run(max.id);
  assert.deepEqual([await code(p.url), await code(p.download), await code(sub)], [403, 403, 200]);
  // A guest watches, and takes nothing home.
  peerSays.play = direct;
  const room = (await call(app, admin, 'POST', '/api/watch', { fileId: file, guests: true })).json().code, guest = (await call(app, null, 'POST', `/api/watch/${room}/guest`, { name: 'Gast' })).json().guest;
  const g = (await app.inject({ method: 'POST', url: `/api/watch/${room}/play`, headers: { 'x-guest': guest }, payload: {} })).json();
  assert.equal(g.download, undefined); assert.equal(await code(g.url), 200); assert.equal(await code(`${g.url}?download=1`), 403); for (const q of ['download=1&download=0', 'download=0&download=1', 'q=1&download=1&download=1']) assert.equal(await code(`${g.url}?${q}`), 403, q); assert.equal(await code(swap(g.subtitles[0].url, `stream/${T}?download=1`)), 403);
});

test('links for others carry the public address, unless this server is only used at home', async () => {
  const boss = mkUser('admin'), me = async () => (await call(app, boss, 'GET', '/api/auth/me')).json().user.shareUrl, was = [settings.get('remote_mode', 'lan'), settings.get('public_url', '')];
  assert.equal((await call(app, boss, 'PUT', '/api/admin/remote', { mode: 'custom', publicUrl: 'https://kinoko.voorbeeld.nl/' })).statusCode, 200); assert.equal(await me(), 'https://kinoko.voorbeeld.nl');
  await call(app, boss, 'PUT', '/api/admin/remote', { mode: 'lan' }); assert.equal(await me(), '');
  settings.set('remote_mode', was[0]); settings.set('public_url', was[1]);
});
