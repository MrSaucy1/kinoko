// Damaged and hostile video files: whatever their tables claim, reading them stays small and never takes the server down.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { tmp, makeApp, mkUser, mkFile, call } from './helpers.js';
const { db } = await import('../src/db.js');
const { default: streamRoutes } = await import('../src/stream.js');
const { readKeyframes, pieces } = await import('../src/keyframes.js');

const dir = tmp('stuk-');
const u32 = (...n) => { const b = Buffer.alloc(n.length * 4); n.forEach((x, i) => b.writeUInt32BE(x >>> 0, i * 4)); return b; };
const box = (type, ...parts) => { const d = Buffer.concat(parts); return Buffer.concat([u32(d.length + 8), Buffer.from(type), d]); };
const table = (type, count, ...n) => box(type, u32(0, count), u32(...n));
const film = (name, tables, { scale = 24, moov = null } = {}) => {
  const trak = box('trak', box('mdia', box('mdhd', u32(0, 0, 0, scale, 0)), box('hdlr', u32(0, 0), Buffer.from('vide'), u32(0, 0, 0)), box('minf', box('stbl', ...tables))));
  const f = path.join(dir, name), m = box('moov', box('mvhd', u32(0, 0, 0, 1000, 0)), trak); if (moov) m.writeUInt32BE(moov, 0);
  fs.writeFileSync(f, Buffer.concat([box('ftyp', Buffer.from('isom')), m])); return f;
};
/** Reads in a process of its own with little memory, so that a crash is a failed test and not the end of all tests. */
const readApart = (file, more = '') => new Promise((resolve) => {
  const code = `const { readKeyframes } = await import(${JSON.stringify(new URL('../src/keyframes.js', import.meta.url).href)}); const t = Date.now(); const r = await readKeyframes(${JSON.stringify(file)}, { duration: 60, quick: true }); console.log(JSON.stringify({ n: r && r.length, ms: Date.now() - t })); process.exit(0);`;
  const p = spawn(process.execPath, ['--max-old-space-size=160', '--input-type=module', '-e', code], { env: { ...process.env, KINOKO_DATA: tmp('d-') } });
  let out = '', err = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { if (err.length < 500) err += d; });
  const timer = setTimeout(() => p.kill('SIGKILL'), 20_000);
  p.on('close', (c, signal) => { clearTimeout(timer); let r = null; try { r = JSON.parse(out.trim().split('\n').pop()); } catch { /* crashed */ } resolve({ ok: c === 0, signal, err, ...r }); });
});

test('an mp4 whose tables claim billions of pictures is not followed', async () => {
  const many = Array.from({ length: 3000 }, () => [0xffffffff, 1]).flat();
  for (const [name, file] of [
    ['no key table, one endless run', film('a.mp4', [table('stts', 1, 0xffffffff, 1)])],
    ['a key that is never reached', film('b.mp4', [table('stts', 1, 0xffffffff, 1), table('stss', 1, 0xfffffff0)])],
    ['thousands of endless runs', film('c.mp4', [table('stts', 3000, ...many), table('stss', 2, 1, 0xfffffff0)])],
    ['more rows claimed than there are', film('d.mp4', [table('stts', 0xffffffff, 10, 1), table('ctts', 0xffffffff, 10, 1), table('stss', 0xffffffff, 1)])],
    ['a header larger than the file', film('e.mp4', [table('stts', 1, 10, 1)], { moov: 60_000_000 })],
  ]) { const r = await readApart(file); assert.ok(r.ok, `${name}: ${r.signal} ${r.err}`); assert.ok(r.ms < 1500, `${name}: ${r.ms} ms`); }
});

test('a large but honest table stays within memory, and a film of only key pictures is thinned out', async () => {
  // Half a million rows, one per picture, as a camera with a varying rate writes them.
  const rows = Buffer.alloc(500_000 * 8); for (let i = 0; i < 500_000; i++) { rows.writeUInt32BE(1, i * 8); rows.writeUInt32BE(1, i * 8 + 4); }
  const f = film('groot.mp4', [box('stts', u32(0, 500_000), rows), box('ctts', u32(0, 500_000), rows)], { scale: 8000 });
  const r = await readApart(f); assert.ok(r.ok, `${r.signal} ${r.err}`); assert.ok(r.n > 50 && r.n < 1000, `${r.n}`);
  const all = await readKeyframes(film('sleutel.mp4', [table('stts', 1, 1440, 1)]), { duration: 60, quick: true }); assert.deepEqual(pieces(all, 60).slice(0, 3), [0, 4, 8]);
});

test('an mkv with absurd sizes is not followed either', async () => {
  const el = (id, body, size = body.length) => Buffer.concat([Buffer.from(id, 'hex'), Buffer.from([0x08]), Buffer.from(size.toString(16).padStart(8, '0'), 'hex'), body]);
  const head = Buffer.concat([el('1a45dfa3', Buffer.alloc(4)), Buffer.from('1853806701ffffffffffffff', 'hex')]);
  const seek = Buffer.concat([Buffer.from('4dbb', 'hex'), Buffer.from([0x8b]), Buffer.from('53ab841c53bb6b53ac8101', 'hex')]);
  const write = (name, ...parts) => { const f = path.join(dir, name); fs.writeFileSync(f, Buffer.concat([head, ...parts])); return f; };
  for (const [name, f] of [
    ['an index larger than the file', write('a.mkv', el('1c53bb6b', Buffer.alloc(20), 60_000_000))],
    ['a hundred thousand references', write('b.mkv', el('114d9b74', Buffer.concat(Array(100_000).fill(seek))))],
    ['millions of tiny parts', write('c.mkv', el('1654ae6b', Buffer.from('aea6d70101830101' + '', 'hex')), el('1c53bb6b', Buffer.concat(Array(6_000_000).fill(Buffer.from('bb80', 'hex')))))],
  ]) { const r = await readApart(f); assert.ok(r.ok, `${name}: ${r.signal} ${r.err}`); assert.ok(r.ms < 1500, `${name}: ${r.ms} ms`); }
});

test('a film that says it lasts for centuries gets a playlist of a sane length', async () => {
  const app = await makeApp(streamRoutes), ann = mkUser('user', 'Ann'), f = mkFile({ title: 'Eeuwig' });
  db.prepare('UPDATE files SET duration = 4e9 WHERE id = ?').run(f.fileId);
  const p = (await call(app, ann, 'POST', '/api/play', { fileId: f.fileId, quality: '480' })).json(), t = Date.now(), list = await app.inject({ url: p.url });
  assert.equal(list.statusCode, 200); assert.ok(list.body.length < 6_000_000); assert.ok(Date.now() - t < 2000);
  await call(app, ann, 'DELETE', `/api/hls/${p.sessionId}`); await app.close();
});
