// Where a film can be cut without touching the picture: the times of its keyframes. MKV/WebM and MP4 keep an
// index of them, which is read directly (a few small reads, also on a slow share). Anything else is walked
// through once with ffprobe. The answer is remembered per file, until the file changes.
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.js';
import { config, dataPath } from './config.js';
import { run } from './ffmpeg.js';
import { onScanFinished } from './library.js';

const VERSION = 1, MAX_INDEX = 64 * 1024 * 1024;
// A file says itself how large its tables are, and a damaged or hostile one may say anything. Everything below is
// held against the real size and these limits, which are well above what a film of a whole day needs. Past them the
// index counts as unreadable.
const MAX_PARTS = 1_000_000, MAX_PICTURES = 6_000_000, MAX_KEYS = 200_000, MAX_SEEKS = 32;
/** Counts work done on one file; past the limit reading stops. */
const budget = (left) => (n = 1) => { left -= n; if (left < 0) throw new Error('index onredelijk groot'); };

const reader = (fh, size) => async (pos, len) => {
  len = Math.max(0, Math.min(len, size - pos, MAX_INDEX));
  const b = Buffer.alloc(len); let got = 0;
  while (got < len) { const { bytesRead } = await fh.read(b, got, len - got, pos + got); if (!bytesRead) break; got += bytesRead; }
  return b.subarray(0, got);
};

// ---- Matroska / WebM -------------------------------------------------------------
/** One EBML element at `o`: { id, start, end } of its contents; end is null for "unknown size". */
function element(b, o) {
  if (o >= b.length || !b[o]) return null;
  const il = Math.clz32(b[o]) - 23; if (il > 4 || o + il >= b.length) return null;
  const id = b.readUIntBE(o, il); o += il;
  const sl = Math.clz32(b[o]) - 23; if (!b[o] || sl > 8 || o + sl > b.length) return null;
  let size = b[o] & (0xff >> sl), unknown = size === (0xff >> sl);
  for (let i = 1; i < sl; i++) { size = size * 256 + b[o + i]; if (b[o + i] !== 0xff) unknown = false; }
  return { id, start: o + sl, end: unknown ? null : o + sl + size };
}
function* walk(b, step, from = 0, to = b.length) { for (let o = from; o < to;) { const e = element(b, o); if (!e || e.end === null || e.end > to) return; step(); yield e; o = e.end; } }
const uint = (b, e) => { let n = 0; for (let i = e.start; i < e.end && i < e.start + 8; i++) n = n * 256 + b[i]; return n; };

async function matroska(fh, size) {
  const step = budget(MAX_PARTS), children = (b, from, to) => walk(b, step, from, to);
  const read = reader(fh, size), head = await read(0, 64), ebml = element(head, 0);
  if (!ebml || ebml.id !== 0x1a45dfa3 || !ebml.end) return null;
  const seg = element(await read(ebml.end, 16), 0);
  if (!seg || seg.id !== 0x18538067) return null;
  const base = ebml.end + seg.start;
  let scale = 1_000_000, track = null, cues = null, seekHead = false;
  const seeks = [];
  const load = async (pos) => {
    const e = element(await read(pos, 16), 0);
    if (!e || e.end === null || e.end - e.start > MAX_INDEX || pos + e.end > size) return null;
    return { ...e, body: async () => read(pos + e.start, e.end - e.start), next: pos + e.end };
  };
  const handle = async (e) => {
    if (e.id === 0x1549a966) { const b = await e.body(); for (const c of children(b)) if (c.id === 0x2ad7b1) scale = uint(b, c) || scale; }
    else if (e.id === 0x1654ae6b) {
      const b = await e.body();
      for (const t of children(b)) {
        let no = 0, type = 0;
        for (const c of children(b, t.start, t.end)) { if (c.id === 0xd7) no = uint(b, c); else if (c.id === 0x83) type = uint(b, c); }
        if (type === 1 && track === null) track = no;
      }
    } else if (e.id === 0x114d9b74) {
      seekHead = true;
      const b = await e.body();
      for (const s of children(b)) {
        let id = 0, pos = -1;
        for (const c of children(b, s.start, s.end)) { if (c.id === 0x53ab) id = uint(b, c); else if (c.id === 0x53ac) pos = uint(b, c); }
        if (pos >= 0 && seeks.length < MAX_SEEKS) seeks.push({ id, pos: base + pos });
      }
    } else if (e.id === 0x1c53bb6b) cues = await e.body();
  };
  // The description is at the front; the index usually sits at the end and is found through the SeekHead.
  for (let pos = base, i = 0; pos < size && i < 60; i++) {
    const e = await load(pos);
    if (!e || e.id === 0x1f43b675) break;
    await handle(e); pos = e.next;
  }
  for (const s of seeks) if ((s.id === 0x1c53bb6b && !cues) || (s.id === 0x1654ae6b && track === null)) { const e = await load(s.pos); if (e && e.id === s.id) await handle(e); }
  if (!cues || track === null) return null;
  const out = [];
  for (const p of children(cues)) {
    if (p.id !== 0xbb) continue;
    let t = null, mine = false;
    for (const c of children(cues, p.start, p.end)) {
      if (c.id === 0xb3) t = uint(cues, c);
      else if (c.id === 0xb7) for (const x of children(cues, c.start, c.end)) if (x.id === 0xf7 && uint(cues, x) === track) mine = true;
    }
    if (mine && t !== null) out.push(t * scale / 1e9);
    if (out.length > MAX_KEYS) return null;
  }
  return out;
}

// ---- MP4 / MOV ---------------------------------------------------------------------
function* parts(b, step, from = 0, to = b.length) {
  for (let o = from; o + 8 <= to;) {
    let n = b.readUInt32BE(o), h = 8; const type = b.toString('latin1', o + 4, o + 8);
    if (n === 1) { n = Number(b.readBigUInt64BE(o + 8)); h = 16; } else if (n === 0) n = to - o;
    if (n < h || o + n > to) return;
    step(); yield { type, start: o + h, end: o + n }; o += n;
  }
}

async function mp4(fh, size) {
  const read = reader(fh, size), step = budget(MAX_PARTS), boxes = (b, from, to) => parts(b, step, from, to);
  const inside = (b, box, type) => { for (const x of boxes(b, box.start, box.end)) if (x.type === type) return x; return null; };
  let moov = null;
  for (let pos = 0, i = 0; pos + 8 <= size && i < 5000; i++) {
    const b = await read(pos, 16); if (b.length < 8) break;
    let n = b.readUInt32BE(0); const type = b.toString('latin1', 4, 8);
    if (n === 1) { if (b.length < 16) break; n = Number(b.readBigUInt64BE(8)); } else if (n === 0) n = size - pos;
    if (n < 8) return null;
    if (type === 'moof') return null;                       // fragmented: the index is spread over the file
    if (type === 'moov') { if (n > MAX_INDEX || n > size - pos) return null; moov = await read(pos, n); break; }
    pos += n;
  }
  if (!moov) return null;
  const root = { start: 8, end: moov.length }, movie = inside(moov, root, 'mvhd');
  const time = (box) => moov.readUInt32BE(box.start + (moov[box.start] ? 20 : 12));
  for (const trak of boxes(moov, root.start, root.end)) {
    if (trak.type !== 'trak') continue;
    const mdia = inside(moov, trak, 'mdia'), hdlr = mdia && inside(moov, mdia, 'hdlr');
    if (!hdlr || moov.toString('latin1', hdlr.start + 8, hdlr.start + 12) !== 'vide') continue;
    const minf = inside(moov, mdia, 'minf'), stbl = minf && inside(moov, minf, 'stbl'), stts = stbl && inside(moov, stbl, 'stts'), scale = time(inside(moov, mdia, 'mdhd'));
    if (!stts || !scale) return null;
    // Edit list: a leading gap, and the point in the track that counts as its beginning.
    let shift = 0; const edts = inside(moov, trak, 'edts'), elst = edts && inside(moov, edts, 'elst');
    if (elst) {
      const long = moov[elst.start] === 1, n = moov.readUInt32BE(elst.start + 4), step = long ? 20 : 12;
      for (let i = 0, o = elst.start + 8; i < n && o + step <= elst.end; i++, o += step) {
        const len = long ? Number(moov.readBigUInt64BE(o)) : moov.readUInt32BE(o), at = long ? Number(moov.readBigInt64BE(o + 8)) : moov.readInt32BE(o + 4);
        if (at < 0) { shift += len / (time(movie) || 1) * scale; continue; }
        shift -= at; if (n - i > 1) return null;            // a real edit (parts left out): leave it to ffprobe
      }
    }
    // The rows stay where they are, in the header: [how many, value]. `rows` is what really fits in the box.
    const table = (box, width) => (box ? { at: box.start + 8, rows: Math.min(moov.readUInt32BE(box.start + 4), Math.floor((box.end - box.start - 8) / width)) } : null);
    const times = table(stts, 8), late = table(inside(moov, stbl, 'ctts'), 8), keys = table(inside(moov, stbl, 'stss'), 4);
    const first = (t, i) => moov.readUInt32BE(t.at + i * 8), second = (t, i) => moov.readInt32BE(t.at + i * 8 + 4), keyAt = (i) => (i < keys.rows ? moov.readUInt32BE(keys.at + i * 4) : 0);
    step(times.rows);
    let pictures = 0; for (let i = 0; i < times.rows; i++) if ((pictures += first(times, i)) > MAX_PICTURES) return null;
    if (keys && (keys.rows > MAX_KEYS || keyAt(keys.rows - 1) > pictures)) return null;
    const out = [], hasLate = late?.rows > 0;
    let sample = 1, dts = 0, k = 0, li = 0, lLeft = hasLate ? first(late, 0) : Infinity, last = -Infinity;
    for (let row = 0; row < times.rows; row++) {
      const delta = moov.readUInt32BE(times.at + row * 8 + 4);
      for (let i = first(times, row); i > 0; i--, sample++, dts += delta) {
        while (hasLate && lLeft === 0 && li < late.rows - 1) { li++; lLeft = first(late, li); }
        lLeft--;
        // Without a key table every picture is one (cameras, editors); one a second is plenty to cut at.
        if (keys ? keyAt(k) !== sample : dts - last < scale) continue;
        k++; last = dts;
        if (out.push((dts + (hasLate ? second(late, li) : 0) + shift) / scale) > MAX_KEYS) return null;
      }
      if (keys && k >= keys.rows) break;
    }
    return out;
  }
  return null;
}

// ---- anything else -----------------------------------------------------------------
async function scan(file) {
  const r = await run(config.ffprobe, ['-v', 'error', '-select_streams', 'V:0', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', file], { timeout: 15 * 60_000, maxBuffer: 32 * 1024 * 1024 });
  if (r.code !== 0) return null;
  const out = [];
  for (const m of r.stdout.matchAll(/^(-?[\d.]+),K/gm)) if (out.push(Number(m[1])) > MAX_KEYS) return null;
  return out;
}

/** Longest stretch without a keyframe that is still pleasant to seek in; longer means converting instead. */
const MAX_GAP = 30;
const usable = (times, duration) => { if (!times?.length || times[0] > MAX_GAP) return false; let last = 0; for (const t of [...times, duration || 0]) { if (t - last > MAX_GAP) return false; last = Math.max(last, t); } return true; };

/** Reads the keyframe times (seconds from the start of the film) out of a file. `quick`: only the file's own index. */
export async function readKeyframes(file, { start = 0, duration = 0, quick = false } = {}) {
  const tidy = (list) => [...new Set((list || []).filter(Number.isFinite).map((t) => Math.round((t - start) * 1000) / 1000))].sort((a, b) => a - b);
  let list = null;
  try {
    const fh = await fs.promises.open(file);
    try { const { size } = await fh.stat(), ext = path.extname(file).toLowerCase(); list = tidy(/^\.(mkv|webm)$/.test(ext) ? await matroska(fh, size) : /^\.(mp4|m4v|mov)$/.test(ext) ? await mp4(fh, size) : null); }
    finally { await fh.close(); }
  } catch { /* damaged index: walk through the file */ }
  if (usable(list, duration)) return list;
  if (quick) return null;
  list = tidy(await scan(file));
  return usable(list, duration) ? list : [];
}

// ---- remembered per file --------------------------------------------------------------
const dir = () => dataPath('keyframes');
const busy = new Map();   // key -> promise
let line = Promise.resolve(), quickLine = Promise.resolve();   // long scans go one at a time, and so do reads of an index

/**
 * Keyframe times for a film, or null when there are none to be had within `wait` ms. A scan that takes longer
 * goes on by itself, so the next time the answer is there. An empty list (nowhere to cut) also gives null.
 */
export async function keyframes(key, file, { size = 0, mtime = 0, start = 0, duration = 0, wait = 6000 } = {}) {
  const at = path.join(dir(), `${key}.json`);
  try { const c = JSON.parse(await fs.promises.readFile(at, 'utf8')); if (c.v === VERSION && c.size === size && c.mtime === mtime) return c.times.length ? c.times : null; } catch { /* not known yet */ }
  if (!busy.has(key)) {
    const job = (async () => {
      const soon = quickLine.then(() => readKeyframes(file, { start, duration, quick: true })); quickLine = soon.catch(() => {});
      let times = await soon;
      if (!times) { const mine = line.then(() => readKeyframes(file, { start, duration })); line = mine.catch(() => {}); times = await mine; }
      await fs.promises.mkdir(dir(), { recursive: true });
      await fs.promises.writeFile(`${at}.tmp`, JSON.stringify({ v: VERSION, size, mtime, times })); await fs.promises.rename(`${at}.tmp`, at);
      return times;
    })().catch((e) => { console.error('[keyframes]', path.basename(file), e.message); return []; }).finally(() => busy.delete(key));
    busy.set(key, job);
  }
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r(null), wait); });
  const times = await Promise.race([busy.get(key), late]); clearTimeout(timer);
  return times?.length ? times : null;
}

/** Groups keyframes into pieces of at least `min` seconds: the start time of every piece, beginning at 0. */
export function pieces(times, duration, min = 4) {
  const out = [0];
  for (const t of times) if (t - out[out.length - 1] >= min && duration - t >= 1) out.push(t);
  return out;
}

onScanFinished(async () => {
  let names = []; try { names = await fs.promises.readdir(dir()); } catch { return; }
  const alive = new Set([...db.prepare('SELECT id FROM files').all().map((r) => `${r.id}.json`), ...db.prepare('SELECT id FROM extras').all().map((r) => `x${r.id}.json`)]);
  for (const n of names) if (!alive.has(n)) await fs.promises.rm(path.join(dir(), n), { force: true });
});
