// What goes over the line: compression, "not changed" answers, and which
// addresses another site (a Chromecast) may read.
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { tmp, mkUser, mkFile, bearer } from './helpers.js';

const { default: Fastify } = await import('fastify');
const { default: fastifyStatic } = await import('@fastify/static');
const { default: websocket } = await import('@fastify/websocket');
const { db, HttpError } = await import('../src/db.js');
const { default: catalogRoutes } = await import('../src/catalog.js');
const { default: streamRoutes, createHlsSession } = await import('../src/stream.js');
const { issueTicket, sessionOwner } = await import('../src/tickets.js');
const { userFromToken } = await import('../src/auth.js');
const { compressReply, pickEncoding } = await import('../src/compress.js');
const { mediaCors, isMediaUrl } = await import('../src/cors.js');
const { guarded } = await import('../src/guard.js');

const dir = tmp('web-'), big = 'body { color: red }\n'.repeat(500);
fs.writeFileSync(path.join(dir, 'app.css'), big); fs.writeFileSync(path.join(dir, 'foto.jpg'), Buffer.alloc(5000, 1));
const app = Fastify();
app.setErrorHandler((err, req, reply) => reply.code(err instanceof HttpError ? err.status : 500).send({ error: err.message }));
app.addHook('onRequest', mediaCors); app.addHook('onSend', compressReply);
await app.register(websocket); await app.register(catalogRoutes); await app.register(streamRoutes);
app.get('/api/geheim', (req, reply) => reply.header('Cache-Control', 'no-store').send({ sleutel: 'x'.repeat(5000) }));
app.get('/api/klein', async () => ({ ok: true }));
await app.register(fastifyStatic, { root: dir, index: false, cacheControl: false, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') });
test.after(() => app.close());
const ann = mkUser(), get = (url, headers = {}, method = 'GET') => app.inject({ method, url, headers: { ...bearer(ann.token), ...headers } });
const owner = sessionOwner(userFromToken(ann.token)), filmTicket = () => issueTicket(owner, { kind: 'file', id: files[0].fileId });
const files = Array.from({ length: 30 }, () => mkFile());
fs.writeFileSync(files[0].path, Buffer.alloc(20_000, 65));

test('compression: smaller, but the same answer', async () => {
  assert.deepEqual([pickEncoding('gzip, deflate, br'), pickEncoding('gzip'), pickEncoding('br;q=0, gzip;q=0.5'), pickEncoding(''), pickEncoding(undefined), pickEncoding('identity'), pickEncoding('*')], ['br', 'gzip', 'gzip', null, null, null, 'br']);
  const plain = await get('/api/browse'), br = await get('/api/browse', { 'accept-encoding': 'gzip, br' }), gz = await get('/api/browse', { 'accept-encoding': 'gzip' });
  assert.equal(plain.headers['content-encoding'], undefined); assert.equal(br.headers['content-encoding'], 'br'); assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.equal(zlib.brotliDecompressSync(br.rawPayload).toString(), plain.payload); assert.equal(zlib.gunzipSync(gz.rawPayload).toString(), plain.payload);
  assert.ok(br.rawPayload.length < plain.rawPayload.length / 3); assert.equal(Number(br.headers['content-length']), br.rawPayload.length);
  assert.match(plain.headers.vary, /accept-encoding/i);
  for (let i = 0; i < 2; i++) { const css = await get('/app.css', { 'accept-encoding': 'br' }); assert.equal(css.headers['content-encoding'], 'br'); assert.equal(zlib.brotliDecompressSync(css.rawPayload).toString(), big); }
  // A changed file is not served from the remembered version.
  fs.writeFileSync(path.join(dir, 'app.css'), `${big}/* nieuw */`); fs.utimesSync(path.join(dir, 'app.css'), 5, 5);
  assert.match(zlib.brotliDecompressSync((await get('/app.css', { 'accept-encoding': 'br' })).rawPayload).toString(), /nieuw/);
});

test('compression: leaves media, small answers, HEAD and secrets alone', async () => {
  const all = { 'accept-encoding': 'gzip, br' };
  assert.equal((await get('/foto.jpg', all)).headers['content-encoding'], undefined);
  assert.equal((await get('/api/klein', all)).headers['content-encoding'], undefined);
  const s = await get('/api/geheim', all); assert.equal(s.headers['content-encoding'], undefined); assert.equal(s.headers.etag, undefined); assert.equal(s.headers['cache-control'], 'no-store');
  const film = await get(`/api/stream/${filmTicket()}`, { ...all, range: 'bytes=10-19' });
  assert.equal(film.statusCode, 206); assert.equal(film.headers['content-encoding'], undefined); assert.equal(film.payload, 'A'.repeat(10));
  // The tag on a film is the one of the file itself, for going on with a download (If-Range); not one made from the answer.
  assert.match(film.headers.etag, /^"[a-z0-9]+-[a-z0-9]+"$/);
  const head = await get('/api/browse', all, 'HEAD'); assert.equal(head.payload, ''); assert.equal(head.headers['content-encoding'], undefined);
});

test('ETag: an unchanged answer is a 304, a change or another account is not', async () => {
  const a = await get('/api/browse'), tag = a.headers.etag;
  assert.ok(tag); assert.equal(a.headers['cache-control'], 'private, no-cache');
  const again = await get('/api/browse', { 'if-none-match': tag, 'accept-encoding': 'br' });
  assert.equal(again.statusCode, 304); assert.equal(again.payload, '');
  const kid = mkUser(); db.prepare('UPDATE users SET max_age = 6 WHERE id = ?').run(kid.id);
  assert.equal((await app.inject({ url: '/api/browse', headers: { ...bearer(kid.token), 'if-none-match': tag } })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/browse', headers: { 'if-none-match': tag } })).statusCode, 401);
  mkFile();
  assert.equal((await get('/api/browse', { 'if-none-match': tag })).statusCode, 200);
  const css = await get('/app.css'); assert.equal((await get('/app.css', { 'if-none-match': css.headers.etag, 'accept-encoding': 'br' })).statusCode, 304);
});

test('Chromecast: other sites may read the ticketed media routes and nothing else', async () => {
  for (const u of ['/api/hls/abc/index.m3u8', '/api/hls/abc/00001.ts', '/api/stream/abc', '/api/stream/abc?download=1', '/api/subs/3/abc.vtt', '/api/peer/2/ticket_-1/hls/abc/index.m3u8', '/api/peer/2/ticket/music/stream/abc', '/api/music/stream/abc?q=320']) assert.ok(isMediaUrl(u), u);
  for (const u of ['/api/home', '/api/play', '/api/music/home', '/api/peer/2/play', '/api/peer/2/hls/abc', '/api/peer/2/ticket/play/abc', '/api/auth/login', '/api/streams', '/api/hls/', '/x?u=/api/hls/abc', '/api/peer/x/hls/a']) assert.ok(!isMediaUrl(u), u);
  const s = createHlsSession({ path: files[0].path, height: 480, duration: 10 }, {}, { owner, ref: { kind: 'file', id: files[0].fileId } });
  const list = await app.inject({ url: `/api/hls/${s.id}/index.m3u8`, headers: { origin: 'https://www.gstatic.com' } });
  assert.equal(list.statusCode, 200); assert.equal(list.headers['access-control-allow-origin'], '*'); assert.equal(list.headers['access-control-allow-credentials'], undefined);
  assert.match(list.headers['content-type'], /mpegurl/); assert.equal(list.headers['content-encoding'], undefined);
  const film = await app.inject({ url: `/api/stream/${filmTicket()}`, headers: { range: 'bytes=0-1' } });
  assert.equal(film.headers['access-control-allow-origin'], '*'); assert.match(film.headers['access-control-expose-headers'], /Content-Range/);
  const ask = await app.inject({ method: 'OPTIONS', url: `/api/hls/${s.id}/00000.ts`, headers: { origin: 'https://x.example', 'access-control-request-method': 'GET', 'access-control-request-headers': 'range' } });
  assert.equal(ask.statusCode, 204); assert.match(ask.headers['access-control-allow-headers'], /Range/); assert.ok(!/DELETE|POST/.test(ask.headers['access-control-allow-methods']));
  for (const u of ['/api/browse', '/api/klein', '/app.css']) assert.equal((await get(u, { origin: 'https://x.example' })).headers['access-control-allow-origin'], undefined, u);
  assert.equal((await app.inject({ method: 'OPTIONS', url: '/api/browse', headers: { origin: 'https://x.example', 'access-control-request-method': 'GET' } })).headers['access-control-allow-origin'], undefined);
  await app.inject({ method: 'DELETE', url: `/api/hls/${s.id}` });
});

test('guarded: an error in background work is logged, never thrown on', async () => {
  const log = console.error, lines = []; console.error = (...a) => lines.push(a.join(' '));
  try {
    assert.equal(guarded('proef', () => { throw new Error('mis'); })(), undefined);
    await guarded('proef', async () => { throw new Error('ook mis'); })();
    assert.equal(guarded('proef', (a, b) => a + b)(1, 2), 3);
  } finally { console.error = log; }
  assert.deepEqual(lines, ['[proef] mis', '[proef] ook mis']);
});
