// Playing: the choice between direct, remux and conversion, real remuxes made with ffmpeg, sessions that
// survive a long pause, and requests for a part of a file.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeApp, mkUser, mkFile, call, tmp } from './helpers.js';
const { db } = await import('../src/db.js');
const { run, probe, pixelFormat, ffmpegAvailable } = await import('../src/ffmpeg.js');
const { decide, rangeOf } = await import('../src/decide.js');
const { readKeyframes, pieces } = await import('../src/keyframes.js');
const { default: streamRoutes, tidySessions, transcodeSessions, IDLE, SPACE, pipelines, videoFilter } = await import('../src/stream.js');
const { default: activityRoutes } = await import('../src/activity.js');
const { cleanPlay, cleanPlaylist, mediaKind } = await import('../src/peerdata.js');

const hasFfmpeg = !!(await ffmpegAvailable()), skip = !hasFfmpeg && 'ffmpeg is niet geïnstalleerd';
const app = await makeApp(streamRoutes, activityRoutes);
const admin = mkUser('admin', 'Baas'), ann = mkUser('user', 'Ann');
after(() => app.close());

// What a browser reports: no MKV, 8-bit H.264, HEVC in HLS, stereo sound.
const web = { v: 2, containers: ['mp4', 'webm'], vcodecs: ['h264', 'vp9', 'av1'], acodecs: ['aac', 'mp3', 'opus', 'flac'], video: { h264: { bits: 8, level: 52 }, av1: { bits: 10 }, hevc: { bits: 10 } }, hdr: [], remux: { vcodecs: ['h264', 'hevc', 'av1'], acodecs: ['aac', 'opus', 'flac'] }, audioChannels: 2 };
const of = (o = {}, v = {}, audio = ['aac']) => [{ container: 'mkv', vcodec: 'h264', acodec: audio[0], height: 1080, hdr: 0, ...o }, { audio: audio.map((codec, index) => ({ index, codec, channels: 2, lang: 'en' })), subs: [], video: { bits: 8, chroma: '420', level: 41, transfer: '', ...v } }];
const pick = (f, caps = web, want = {}) => { const d = decide(...f, caps, want); return [d.method, d.copyAudio, ...d.codes]; };

test('the choice: direct, only another wrapping, or converting — each with its reason', () => {
  assert.deepEqual(pick(of({ container: 'mp4' })), ['direct', false]);
  assert.deepEqual(pick(of()), ['remux', true, 'container']);
  for (const codec of ['ac3', 'eac3', 'dts', 'truehd']) {
    assert.deepEqual(pick(of({}, {}, [codec])), ['remux', false, 'container', 'audiocodec'], codec);
    assert.deepEqual(pick(of({ container: 'mp4' }, {}, [codec])), ['remux', false, 'audiocodec'], codec);
  }
  assert.deepEqual(pick(of({}, {}, ['eac3']), { ...web, remux: { ...web.remux, acodecs: ['eac3'] } }), ['remux', true, 'container']);
  assert.deepEqual(pick(of({ container: 'mp4' }, { bits: 10 })), ['transcode', false, 'bitdepth'], '10-bit H.264');
  assert.deepEqual(pick(of({ container: 'mp4' }, { chroma: '444' })), ['transcode', false, 'chroma']);
  assert.deepEqual(pick(of({ container: 'mp4' }, { level: 62 })), ['transcode', false, 'level']);
  assert.deepEqual(pick(of({ vcodec: 'mpeg2video', container: 'ts' })), ['transcode', false, 'videocodec']);
  assert.deepEqual(pick(of({ container: 'avi' })), ['transcode', false, 'container'], 'AVI has no timestamps to copy');
  // HEVC that plays from HLS but not as a file goes by remux.
  assert.deepEqual(pick(of({ vcodec: 'hevc' }, { bits: 10 })), ['remux', true, 'container']);
  // HDR and Dolby Vision.
  assert.deepEqual(pick(of({ vcodec: 'hevc', hdr: 1 }, { bits: 10, transfer: 'smpte2084' })), ['transcode', false, 'hdr']);
  assert.deepEqual(pick(of({ vcodec: 'hevc', hdr: 1 }, { bits: 10, transfer: 'smpte2084' }), { ...web, hdr: ['hdr10'] }), ['remux', true, 'container']);
  const dv = (profile, compat, hdr) => pick(of({ vcodec: 'hevc' }, { bits: 10, dv: { profile, compat } }), { ...web, hdr })[0];
  assert.equal(dv(5, 0, ['hdr10', 'hlg']), 'transcode'); assert.equal(dv(5, 0, ['dv']), 'remux'); assert.equal(dv(8, 1, ['hdr10']), 'remux'); assert.equal(dv(8, 1, []), 'transcode'); assert.equal(dv(8, 2, []), 'remux'); assert.equal(dv(7, 6, ['hdr10']), 'remux');
  assert.equal(rangeOf({ hdr: 0 }, { dv: { profile: 8, compat: 4 } }), 'hlg');
  // Another sound track, picture subtitles, a chosen quality, the account's limit.
  assert.deepEqual(pick(of({ container: 'mp4' }, {}, ['aac', 'dts']), web, { audio: 1 }), ['remux', false, 'audiotrack', 'audiocodec']);
  assert.deepEqual(pick(of({ container: 'mp4' }, {}, ['aac', 'aac']), { ...web, audioTracks: true }, { audio: 1 }), ['direct', false]);
  assert.deepEqual(pick(of({ container: 'mp4' }, {}, ['aac', 'aac']), web, { audio: 9 }), ['direct', false], 'a track that does not exist');
  assert.deepEqual(pick(of(), web, { burnSub: 0 }), ['transcode', false, 'burn']);
  assert.deepEqual(pick(of(), web, { quality: '720' }), ['transcode', false, 'quality']);
  assert.deepEqual(pick(of(), web, { quality: '720', limited: true }), ['transcode', false, 'limit']);
  // The next step when one failed.
  assert.deepEqual(pick(of({ container: 'mp4' }), web, { avoid: ['direct'] }), ['remux', true, 'fallback']);
  assert.deepEqual(pick(of({ container: 'mp4' }), web, { avoid: ['direct', 'remux'] }), ['transcode', false, 'fallback']);
  assert.deepEqual(pick(of(), { v: 2 }), ['direct', false], 'a player that names no limits plays everything');
});

test('apps without a profile keep what they had', () => {
  const old = { containers: ['mp4', 'webm', 'mov'], vcodecs: ['h264'], acodecs: ['aac'] };
  assert.equal(pick(of(), 'any')[0], 'direct'); assert.equal(pick(of({ hdr: 1 }, { bits: 10 }, ['truehd']), 'any')[0], 'direct'); assert.equal(pick(of(), null)[0], 'direct');
  assert.equal(pick(of(), old)[0], 'transcode'); assert.equal(pick(of({ container: 'mp4' }, { bits: 10 }), old)[0], 'direct'); assert.equal(pick(of({ container: 'mp4' }), old, { audio: 1 })[0], 'direct');
});

test('pixel formats', () => {
  assert.deepEqual(['yuv420p', 'yuvj420p', 'yuv420p10le', 'yuv422p10le', 'nv12', 'p010le', 'gbrp', ''].map((n) => Object.values(pixelFormat(n)).join('/')), ['8/420', '8/420', '10/420', '10/422', '8/420', '10/420', '8/444', '0/']);
});

test('filters for old television pictures and picture subtitles', () => {
  const s = { height: 480, width: 854, hdr: false };
  assert.deepEqual(pipelines({ id: 'vaapi' }, { ...s, interlaced: true }, {}).map((p) => [p.name, p.vf.startsWith('yadif=')]), [['vaapi-encode', true], ['software', true]]);
  const burn = { ...s, burn: 2 }, [va, sw] = pipelines({ id: 'vaapi' }, burn, {});
  assert.match(videoFilter(burn, sw)[1], /^\[0:V:0\]scale=-2:480,format=yuv420p\[v\];\[0:s:2\]scale=854:-2\[t\];.*format=yuv420p\[out\]$/);
  assert.match(videoFilter(burn, va)[1], /format=nv12\[v\];.*,format=nv12,hwupload\[out\]$/);
});

// ---- real files ----------------------------------------------------------------------------------------
const dir = tmp('film-'), at = (n) => path.join(dir, n);
const ff = async (...args) => { const r = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], { timeout: 120_000 }); assert.equal(r.code, 0, r.stderr); };
const KEYS = '0,1.3,5.1,6,6.4,13.7,17,17.5,18,18.5,22';
before(async () => {
  if (!hasFfmpeg) return;
  // A white flash and a beep at every whole second pair, keyframes at odd moments, B-frames.
  await ff('-f', 'lavfi', '-i', "testsrc2=s=320x180:r=24000/1001:d=30,drawbox=c=white:t=fill:enable='lt(mod(t,2),0.1)'", '-f', 'lavfi', '-i', "aevalsrc='0.5*sin(880*2*PI*t)*lt(mod(t,2),0.1)':s=48000:d=30", '-f', 'lavfi', '-i', 'sine=f=300:d=30',
    '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libx264', '-preset', 'veryfast', '-bf', '3', '-g', '9999', '-sc_threshold', '0', '-force_key_frames', KEYS, '-c:a:0', 'ac3', '-c:a:1', 'aac', '-ac', '2', '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn', at('a.mkv'));
  await ff('-i', at('a.mkv'), '-map', '0', '-c', 'copy', at('a.mp4'));
  await ff('-i', at('a.mkv'), '-map', '0', '-c', 'copy', at('a.ts'));
});
async function add(name, title = name) {
  const own = path.join(tmp('f-'), name); fs.linkSync(at(name), own);
  const p = await probe(own), f = mkFile({ title, file: own }), st = fs.statSync(own);
  db.prepare('UPDATE files SET duration=?, bitrate=?, width=?, height=?, vcodec=?, acodec=?, container=?, size=?, mtime=?, streams=? WHERE id=?').run(p.duration, p.bitrate, p.width, p.height, p.vcodec, p.acodec, p.container, st.size, Math.floor(st.mtimeMs / 1000), JSON.stringify({ audio: p.streams.audio, subs: p.streams.subs, chapters: [], fps: p.fps }), f.fileId);
  return { ...f, probe: p };
}
const get = (url, headers = {}, method = 'GET') => app.inject({ url, headers, method });
const reference = async (name, start) => (await run('ffprobe', ['-v', 'error', '-select_streams', 'V:0', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', at(name)])).stdout.split('\n').filter((l) => /,K/.test(l)).map((l) => parseFloat(l) - start).sort((a, b) => a - b);

test('keyframes come from the index of MKV and MP4, and from the pictures themselves otherwise', { skip }, async () => {
  for (const name of ['a.mkv', 'a.mp4', 'a.ts']) {
    const p = await probe(at(name)), start = p.streams.video.start, quick = await readKeyframes(at(name), { start, duration: p.duration, quick: true });
    if (name === 'a.ts') assert.equal(quick, null); else assert.ok(quick, name);
    const all = await readKeyframes(at(name), { start, duration: p.duration }), ref = await reference(name, start);
    assert.equal(all.length, ref.length, name); all.forEach((t, i) => assert.ok(Math.abs(t - ref[i]) < 0.002, `${name} ${t} ${ref[i]}`));
  }
  assert.deepEqual(pieces([0, 1.3, 5.1, 6, 6.4, 13.7, 17, 17.9, 29.5], 30), [0, 5.1, 13.7, 17.9]);
  fs.writeFileSync(at('kapot.mkv'), Buffer.concat([fs.readFileSync(at('a.mkv')).subarray(0, 3000), Buffer.alloc(4000, 7)]));
  assert.deepEqual(await readKeyframes(at('kapot.mkv'), { duration: 90 }), []);
});

/** Times of flashes and beeps in a piece of film (made of an init and media pieces), in film time. */
async function beats(buf) {
  const f = at(`beat-${Math.random().toString(36).slice(2)}.mp4`); fs.writeFileSync(f, buf);
  const v = await run('ffmpeg', ['-hide_banner', '-nostdin', '-copyts', '-i', f, '-map', '0:v', '-vf', 'scale=32:18,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-']);
  const a = await run('ffmpeg', ['-hide_banner', '-nostdin', '-copyts', '-i', f, '-map', '0:a', '-af', 'silencedetect=noise=-30dB:d=0.5', '-f', 'null', '-']);
  let t = 0, was = 0; const flashes = [];
  for (const l of v.stdout.split('\n')) { const p = /pts_time:([-\d.]+)/.exec(l), y = /YAVG=([\d.]+)/.exec(l); if (p) t = Number(p[1]); if (y) { if (Number(y[1]) > 200 && was <= 200) flashes.push(t - 10); was = Number(y[1]); } }
  fs.unlinkSync(f);
  return { flashes, beeps: [...a.stderr.matchAll(/silence_end: ([-\d.]+)/g)].map((m) => Number(m[1]) - 10) };
}

for (const [name, body, copied] of [['a.mkv', {}, false], ['a.mkv', { audio: 1 }, true], ['a.mp4', {}, false], ['a.ts', { audio: 1 }, true]]) {
  test(`remux of ${name}${copied ? ' with its own sound' : ', sound converted'}: every piece starts where the playlist says, also after a jump`, { skip }, async () => {
    const f = await add(name, `${name} ${copied}`);
    const p = (await call(app, ann, 'POST', '/api/play', { fileId: f.fileId, caps: web, ...body })).json();
    assert.equal(p.method, 'remux', JSON.stringify(p)); assert.equal(p.mode, 'hls'); assert.equal(p.quality, 'original'); assert.equal(p.audioOut, 'aac'); assert.ok(p.reason);
    const list = (await get(p.url)).body, base = p.url.replace('index.m3u8', '');
    assert.equal(cleanPlaylist(list), list, 'a linked server may pass it on');
    const lens = [...list.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1])), total = lens.reduce((x, y) => x + y, 0);
    assert.ok(Math.abs(total - f.probe.duration) < 0.05, `${total}`); assert.ok(lens.length >= 4); assert.ok(Number(/TARGETDURATION:(\d+)/.exec(list)[1]) >= Math.max(...lens));
    const init = await get(`${base}init.mp4`); assert.equal(init.statusCode, 200); assert.equal(init.headers['content-type'], 'video/mp4');
    const piece = async (n) => { const r = await get(`${base}${String(n).padStart(5, '0')}.m4s`); assert.equal(r.statusCode, 200, r.body.slice(0, 200)); return r.rawPayload; };
    const starts = lens.map((_, i) => lens.slice(0, i).reduce((x, y) => x + y, 0));
    const firstShown = async (n) => { const q = at('stuk.mp4'); fs.writeFileSync(q, Buffer.concat([init.rawPayload, await piece(n)])); const r = await run('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', q]); return Math.min(...r.stdout.split('\n').map(parseFloat).filter(Number.isFinite)) - 10; };
    // From a cold start straight to the third piece, then back, then the end.
    for (const n of [2, 0, 3, lens.length - 1]) { const t = await firstShown(n); assert.ok(Math.abs(t - starts[n]) < (n ? 0.03 : 0.12), `stuk ${n}: ${t} in plaats van ${starts[n]}`); }
    const whole = []; for (let n = 0; n < lens.length; n++) whole.push(await piece(n));
    const { flashes, beeps } = await beats(Buffer.concat([init.rawPayload, ...whole]));
    assert.equal(flashes.length, 15);
    if (!copied) for (const x of flashes.slice(1)) assert.ok(beeps.some((b) => b - x > -0.06 && b - x < 0.03), `flits ${x}, piepjes ${beeps}`);
    assert.equal((await get(`${base}00002.ts`)).statusCode, 404); assert.equal((await get(`${base}00099.m4s`)).statusCode, 404);
    const seen = (await call(app, admin, 'GET', '/api/admin/activity')).json();
    const mine = seen.streams.find((s) => s.user === 'Ann'); assert.equal(mine.method, 'remux'); assert.equal(mine.reason, p.reason);
    assert.equal((await call(app, ann, 'DELETE', `/api/hls/${p.sessionId}`)).statusCode, 200);
  });
}

/** The folder the last session writes in. */
const newest = () => { const dir = path.join(process.env.KINOKO_DATA, 'transcode'); return fs.readdirSync(dir).map((n) => path.join(dir, n)).sort((a, b) => fs.statSync(b).birthtimeMs - fs.statSync(a).birthtimeMs)[0]; };

test('a viewer who begins halfway gets the first run there, also when the header is asked for first', { skip }, async () => {
  const f = await add('a.mkv', 'Halverwege'), p = (await call(app, ann, 'POST', '/api/play', { fileId: f.fileId, caps: web, position: 19 })).json(), box = newest();
  assert.equal((await get(p.url.replace('index.m3u8', 'init.mp4'))).statusCode, 200);
  assert.equal((await get(p.url.replace('index.m3u8', '00003.m4s'))).statusCode, 200);
  assert.ok(!fs.existsSync(path.join(box, '00000.m4s'))); await call(app, ann, 'DELETE', `/api/hls/${p.sessionId}`);
});

test('the header is there for a viewer who asks for it and jumps at the same moment', { skip }, async () => {
  const f = await add('a.mkv', 'Tegelijk');
  for (const n of [3, 0]) {
    const p = (await call(app, ann, 'POST', '/api/play', { fileId: f.fileId, caps: web, position: n ? 0 : 19 })).json(), at = (x) => p.url.replace('index.m3u8', x);
    assert.deepEqual((await Promise.all([get(at('init.mp4')), get(at(`0000${n}.m4s`))])).map((r) => r.statusCode), [200, 200]);
  }
});

test('a long pause: pieces are cleared, and the same address goes on where it was', { skip }, async () => {
  const f = await add('a.mkv', 'Pauze');
  for (const quality of ['original', '360']) {
    const p = (await call(app, ann, 'POST', '/api/play', { fileId: f.fileId, caps: web, quality })).json(), base = p.url.replace('index.m3u8', ''), ext = quality === '360' ? 'ts' : 'm4s';
    assert.equal(p.method, quality === '360' ? 'transcode' : 'remux');
    assert.equal((await get(`${base}00002.${ext}`)).statusCode, 200);
    const box = newest(), made = () => fs.readdirSync(box).filter((n) => /^\d+\.(ts|m4s)$/.test(n));
    assert.ok(made().length);
    tidySessions(Date.now() + IDLE.clear + 60_000);
    for (let i = 0; i < 50 && made().length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(made(), []);
    assert.equal((await get(p.url)).statusCode, 200);
    for (const n of ['00002', '00003']) assert.equal((await get(`${base}${n}.${ext}`)).statusCode, 200);
    if (ext === 'm4s') assert.equal((await get(`${base}init.mp4`)).statusCode, 200);
    // It still belongs to whoever may watch, and does not live for ever.
    tidySessions(Date.now() + IDLE.forget + 60_000);
    assert.equal((await get(p.url)).statusCode, 404);
  }
});

/** A PGS stream (the picture subtitles of Blu-rays): a red bar from 2 to 6 seconds on a canvas of 320x180. */
function pgs(w = 320, h = 180, bw = 200, bh = 24) {
  const u16 = (n) => [n >> 8, n & 255], x = (w - bw) / 2, y = h - 40, line = [0, 0xc0 | bw >> 8, bw & 255, 1, 0, 0], rle = Array.from({ length: bh }, () => line).flat(), len = rle.length + 4;
  const seg = (t, type, data) => { const b = Buffer.alloc(13); b.write('PG'); b.writeUInt32BE(t * 90000, 2); b[10] = type; b.writeUInt16BE(data.length, 11); return Buffer.concat([b, Buffer.from(data)]); };
  const win = [1, 0, ...u16(x), ...u16(y), ...u16(bw), ...u16(bh)];
  return Buffer.concat([seg(2, 0x16, [...u16(w), ...u16(h), 0x10, 0, 1, 0x80, 0, 0, 1, 0, 0, 0, 0, ...u16(x), ...u16(y)]), seg(2, 0x17, win), seg(2, 0x14, [0, 0, 1, 81, 240, 90, 255]), seg(2, 0x15, [0, 0, 0, 0xc0, 0, ...u16(len), ...u16(bw), ...u16(bh), ...rle]), seg(2, 0x80, []),
    seg(6, 0x16, [...u16(w), ...u16(h), 0x10, 0, 2, 0, 0, 0, 0]), seg(6, 0x17, win), seg(6, 0x80, [])]);
}
test('pieces made ahead and kept behind are bounded in bytes and by the room on the disk, and going back still works', { skip }, async () => {
  await ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=160,noise=alls=40:allf=t', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '1500k', '-maxrate', '1500k', '-bufsize', '1500k', '-g', '96', at('groot.mkv'));
  const f = await add('groot.mkv', 'Groot'), was = { ...SPACE }, made = (box) => fs.readdirSync(box).filter((n) => /m4s$/.test(n)).sort(), wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const bytes = (box, test = () => true) => made(box).filter((n) => test(parseInt(n))).reduce((x, n) => x + fs.statSync(path.join(box, n)).size, 0);
  try {
    for (const [ahead, behind, low, room] of [[3e6, 2e6, false, 3e6 + 2.5e6], [1e9, 1e9, true, 2.5e6]]) {
      Object.assign(SPACE, { ahead, behind, low: () => low });
      const p = (await call(app, ann, 'POST', '/api/play', { fileId: f.fileId, caps: web })).json(), box = newest(), piece = (n) => get(p.url.replace('index.m3u8', `${String(n).padStart(5, '0')}.m4s`)); assert.equal(p.method, 'remux');
      assert.equal((await piece(0)).statusCode, 200); await wait(1500);
      assert.ok(bytes(box) < room, `ahead ${bytes(box)}`); assert.ok(made(box).length >= 2);
      for (let n = 1; n < 30; n++) { const r = await piece(n); assert.equal(r.statusCode, 200, `${n}`); }
      tidySessions(); await wait(300);
      assert.ok(bytes(box, (n) => n < 27) < (low ? 1 : behind + 1e6), 'behind'); assert.ok(made(box).includes('00028.m4s'), 'the last seconds stay');
      for (const n of [28, 3, 4, 30]) { const r = await piece(n); assert.equal(r.statusCode, 200, `back to ${n}`); assert.equal(r.rawPayload.toString('latin1', 4, 8), 'moof'); }
      await call(app, ann, 'DELETE', `/api/hls/${p.sessionId}`);
    }
  } finally { Object.assign(SPACE, was); }
});

test('picture subtitles are drawn into the picture when asked for, and by themselves for foreign parts', { skip }, async () => {
  fs.writeFileSync(at('p.sup'), pgs());
  await ff('-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24:d=12', '-f', 'lavfi', '-i', 'sine=d=12', '-copyts', '-i', at('p.sup'), '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-c:s', 'copy', '-metadata:s:a:0', 'language=eng', '-metadata:s:s:0', 'language=eng', '-disposition:s:0', 'forced', at('p.mkv'));
  const f = await add('p.mkv', 'Plaatjes');
  const colour = async (p, t) => { const r = await get(p.url.replace('index.m3u8', `${String(Math.floor(t / 4)).padStart(5, '0')}.ts`)); fs.writeFileSync(at('stuk.ts'), r.rawPayload); return [...(await run('ffmpeg', ['-v', 'error', '-nostdin', '-i', at('stuk.ts'), '-ss', String(t % 4), '-frames:v', '1', '-vf', 'crop=2:2:160:150,format=rgb24', '-f', 'rawvideo', '-'], { binary: true })).stdout].slice(0, 3); };
  const p = (await call(app, ann, 'POST', '/api/play', { fileId: f.fileId, caps: web, burnSub: 0 })).json();
  assert.deepEqual([p.method, p.reasons, p.burnSub, p.burnSubs.length], ['transcode', ['burn'], 0, 1]);
  const [r, , b] = await colour(p, 3); assert.ok(r > 200 && b < 60, `rood: ${r} ${b}`); const later = await colour(p, 7); assert.ok(later[2] > 200 && later[0] < 60, `${later}`);
  const plain = (await call(app, ann, 'POST', '/api/play', { fileId: f.fileId, caps: web })).json(); assert.equal(plain.method, 'remux', 'not a reason to convert by itself');
  const low = (await call(app, ann, 'POST', '/api/play', { fileId: f.fileId, caps: web, quality: '360' })).json(); assert.equal(low.burnSub, 0, 'forced lines come along when it is converted anyway');
  assert.equal((await call(app, ann, 'POST', '/api/play', { fileId: f.fileId, caps: web, quality: '360', burnSub: null })).json().burnSub, null);
});

test('a remux obeys the quality limit, the account and the linked-server version', { skip }, async () => {
  const f = await add('a.mkv', 'Grens'), kid = mkUser('user', 'Grensgeval');
  const p = (await call(app, kid, 'POST', '/api/play', { fileId: f.fileId, caps: web })).json();
  assert.equal(p.method, 'remux'); assert.equal((await get(p.url)).statusCode, 200);
  db.prepare('UPDATE files SET height = 1080, bitrate = 9000000 WHERE id = ?').run(f.fileId);
  const big = (await call(app, kid, 'POST', '/api/play', { fileId: f.fileId, caps: web })).json(); assert.equal(big.method, 'remux');
  db.prepare("UPDATE users SET max_quality = '480' WHERE id = ?").run(kid.id);
  assert.equal((await get(big.url)).statusCode, 403, 'the running session ends with the new limit');
  const low = (await call(app, kid, 'POST', '/api/play', { fileId: f.fileId, caps: web, limit: 0, limited: false })).json();
  assert.deepEqual([low.method, low.quality, low.reasons, low.limited, low.download], ['transcode', '480', ['limit'], true, undefined]);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(kid.id);
  assert.equal((await get(low.url)).statusCode, 403);
});

test('remuxes are light: four next to a full house, and they show what they are', { skip }, async () => {
  const f = await add('a.mkv', 'Druk'), us = Array.from({ length: 7 }, (_, i) => mkUser('user', `Druk${i}`));
  await call(app, admin, 'PUT', '/api/admin/transcoding', { maxTranscodes: 1, maxPerUser: 1 });
  for (const t of transcodeSessions()) await call(app, admin, 'POST', `/api/admin/activity/transcodes/${t.id}/stop`, {});
  const ask = async (u, body = {}) => (await call(app, u, 'POST', '/api/play', { fileId: f.fileId, caps: web, ...body })).statusCode;
  assert.equal(await ask(us[0], { quality: '360' }), 200);
  assert.equal(await ask(us[1], { quality: '360' }), 503);
  const codes = []; for (const u of us.slice(1)) codes.push(await ask(u));
  assert.deepEqual(codes, [200, 200, 200, 200, 503, 503]);
  assert.deepEqual(transcodeSessions().map((s) => s.method).sort(), ['remux', 'remux', 'remux', 'remux', 'transcode']);
  await call(app, admin, 'PUT', '/api/admin/transcoding', { maxTranscodes: 0, maxPerUser: 0 });
  for (const t of transcodeSessions()) await call(app, admin, 'POST', `/api/admin/activity/transcodes/${t.id}/stop`, {});
});

test('a part of a file: headers alone, odd ranges, and a file that was replaced', async () => {
  const p = path.join(tmp('deel-'), 'film.mp4'); fs.writeFileSync(p, '0123456789');
  const f = mkFile({ title: 'Deel', file: p }), url = (await call(app, ann, 'POST', '/api/play', { fileId: f.fileId })).json().url;
  const part = async (range, more = {}) => { const r = await get(url, { ...(range && { range }), ...more }); return [r.statusCode, r.body, r.headers['content-range']]; };
  assert.deepEqual(await part('bytes=2-4'), [206, '234', 'bytes 2-4/10']); assert.deepEqual(await part('bytes=0-0'), [206, '0', 'bytes 0-0/10']);
  assert.deepEqual(await part('bytes=7-'), [206, '789', 'bytes 7-9/10']); assert.deepEqual(await part('bytes=-3'), [206, '789', 'bytes 7-9/10']); assert.deepEqual(await part('bytes=-99'), [206, '0123456789', 'bytes 0-9/10']);
  assert.deepEqual(await part('bytes=8-99'), [206, '89', 'bytes 8-9/10']); assert.deepEqual(await part('bytes=10-'), [416, '', 'bytes */10']); assert.deepEqual(await part('bytes=-0'), [416, '', 'bytes */10']);
  for (const odd of ['bytes=5-2', 'bytes=0-1,4-5', 'bytes=-', 'bytes=a-b', 'regels=1-2', '']) assert.deepEqual(await part(odd), [200, '0123456789', undefined], odd);
  const head = await get(url, {}, 'HEAD'); assert.deepEqual([head.statusCode, head.headers['content-length'], head.body], [200, '10', '']);
  const hr = await get(url, { range: 'bytes=2-4' }, 'HEAD'); assert.deepEqual([hr.statusCode, hr.headers['content-length']], [206, '3']);
  assert.deepEqual(await part('bytes=2-4', { 'if-range': head.headers.etag }), [206, '234', 'bytes 2-4/10']);
  fs.writeFileSync(p, 'abcdefghijkl'); assert.deepEqual(await part('bytes=2-4', { 'if-range': head.headers.etag }), [200, 'abcdefghijkl', undefined]);
  // The headers do not cost a read: the file may even be unreadable.
  const real = fs.createReadStream; let reads = 0; fs.createReadStream = (...a) => { reads++; return real(...a); };
  try { await get(url, {}, 'HEAD'); } finally { fs.createReadStream = real; }
  assert.equal(reads, 0);
});

test('the lines for foreign parts are named apart, in the language of the sound', async () => {
  const f = mkFile({ title: 'Vreemd' }), sub = (lang, forced) => Number(db.prepare("INSERT INTO subtitles (file_id, lang, label, path, source, forced) VALUES (?,?,'x','/nergens.vtt','sidecar',?)").run(f.fileId, lang, forced).lastInsertRowid);
  db.prepare('UPDATE files SET streams = ? WHERE id = ?').run(JSON.stringify({ audio: [{ index: 0, codec: 'aac', lang: 'en' }], subs: [], video: {} }), f.fileId);
  sub('en', 0); sub('nl', 1); const want = sub('en', 1);
  const p = (await call(app, ann, 'POST', '/api/play', { fileId: f.fileId })).json(); assert.equal(p.forcedSub, want); assert.deepEqual(p.subtitles.map((s) => s.forced).sort(), [false, true, true]);
});

test('what a linked server says about the way it plays is checked field by field', () => {
  const t = 'a'.repeat(24), play = { mode: 'hls', url: `/api/hls/${t}/index.m3u8`, method: 'remux', reason: 'x\u0000y'.repeat(400), reasons: ['container', { a: 1 }], audioIndex: 1, chapters: [{ start: 0, end: 5, title: 'Een' }, { start: 9, end: 2 }], burnSubs: [{ index: 3, lang: 'nl', title: { html: 1 } }, { index: -1 }], video: { codec: 'hevc', bits: 10, range: 'hdr10' }, extra: 1 };
  const c = cleanPlay(play); assert.equal(c.method, 'remux'); assert.ok(c.reason.length <= 400); assert.deepEqual(c.reasons, ['container']); assert.equal(c.chapters.length, 1); assert.deepEqual(c.burnSubs, [{ index: 3, lang: 'nl', title: '', forced: false }]); assert.equal(c.extra, undefined);
  assert.equal(cleanPlay({ ...play, method: undefined }).method, undefined, 'an older server');
  for (const [p, k] of [[`hls/${t}/00001.m4s`, 'segment'], [`hls/${t}/init.mp4`, 'segment'], [`hls/${t}/00001.ts`, 'segment'], [`hls/${t}/x.mp4`, null], [`hls/${t}/../init.mp4`, null]]) assert.equal(mediaKind(p), k, p);
  assert.equal(cleanPlaylist('#EXTM3U\n#EXT-X-MAP:URI="https://elders.invalid/init.mp4"\n00000.m4s\n'), null);
});

test('subtitle looks are remembered per account', async () => {
  const eva = mkUser('user', 'Eva');
  assert.equal((await call(app, eva, 'GET', '/api/player/prefs')).json().subSize, 'normal');
  assert.equal((await call(app, eva, 'PUT', '/api/player/prefs', { subSize: 'large', subBackground: 'none', stats: true, onbekend: 'x' })).statusCode, 200);
  const mine = (await call(app, eva, 'GET', '/api/player/prefs')).json(); assert.deepEqual([mine.subSize, mine.subBackground, mine.stats, mine.onbekend], ['large', 'none', true, undefined]);
  assert.equal((await call(app, ann, 'GET', '/api/player/prefs')).json().subSize, 'normal');
  assert.equal((await call(app, eva, 'PUT', '/api/player/prefs', { subSize: '<b>' })).statusCode, 400);
  assert.equal((await app.inject({ url: '/api/player/prefs' })).statusCode, 401);
});

test('a file ffprobe finds nothing in: said at once, instead of a conversion that keeps failing', async () => {
  const at = path.join(tmp('stuk-'), 'Stuk (2010).mkv'); fs.writeFileSync(at, Buffer.alloc(4096, 7));
  const f = mkFile({ title: 'Stuk', file: at }).fid ?? db.prepare('SELECT id FROM files WHERE path = ?').get(at).id;
  db.prepare("UPDATE files SET vcodec = '', acodec = '', duration = 0, probe_tries = 1 WHERE id = ?").run(f);
  const r = await call(app, ann, 'POST', '/api/play', { fileId: f, caps: web });
  assert.equal(r.statusCode, 422); assert.match(r.json().error, /niet te lezen/);
  // Not looked at yet (no ffprobe on this server): then it is worth a try.
  db.prepare('UPDATE files SET probe_tries = 0 WHERE id = ?').run(f);
  assert.notEqual((await call(app, ann, 'POST', '/api/play', { fileId: f, caps: 'any' })).statusCode, 422);
});
