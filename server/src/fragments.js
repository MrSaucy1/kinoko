// Cuts the output of a stream copy into HLS pieces. ffmpeg writes one long fragmented MP4 to its standard
// output, a fragment per keyframe; this reads it as it comes and puts every fragment in the piece it belongs
// to. Doing it here, and not with ffmpeg's own segmenters, means a piece begins at exactly the time the
// playlist promises wherever ffmpeg was started, and a file exists only once it is complete. Not reading on
// makes ffmpeg wait, which is how it is kept from running far ahead of the viewer.
import fs from 'node:fs';

/** Seconds added to all times in the pieces, so that nothing before the first picture ever becomes negative. */
export const TIME_OFFSET = 10;
const MAX_HEAD = 32 * 1024 * 1024;

function* boxes(b, from = 0, to = b.length) {
  for (let o = from; o + 8 <= to;) {
    const n = b.readUInt32BE(o); if (n < 8 || o + n > to) return;
    yield { type: b.toString('latin1', o + 4, o + 8), start: o + 8, end: o + n }; o += n;
  }
}
const find = (b, box, ...path) => { for (const type of path) { let hit = null; for (const x of boxes(b, box.start, box.end)) if (x.type === type) { hit = x; break; } if (!hit) return null; box = hit; } return box; };

/** From the moov box: the number and clock rate of the picture track. */
export function videoTrack(moov) {
  for (const t of boxes(moov, 8)) {
    if (t.type !== 'trak') continue;
    const hdlr = find(moov, t, 'mdia', 'hdlr'), tkhd = find(moov, t, 'tkhd'), mdhd = find(moov, t, 'mdia', 'mdhd');
    if (!hdlr || !tkhd || !mdhd || moov.toString('latin1', hdlr.start + 8, hdlr.start + 12) !== 'vide') continue;
    return { id: moov.readUInt32BE(tkhd.start + (moov[tkhd.start] ? 20 : 12)), scale: moov.readUInt32BE(mdhd.start + (moov[mdhd.start] ? 20 : 12)) || 1 };
  }
  return null;
}
/** When the first picture in a moof box is shown, in seconds; null when it holds no picture. */
export function fragmentTime(moof, track) {
  for (const t of boxes(moof, 8)) {
    if (t.type !== 'traf') continue;
    const tfhd = find(moof, t, 'tfhd'), tfdt = find(moof, t, 'tfdt'), trun = find(moof, t, 'trun');
    if (!tfhd || !tfdt || !trun || moof.readUInt32BE(tfhd.start + 4) !== track.id || !moof.readUInt32BE(trun.start + 4)) continue;
    const base = moof[tfdt.start] ? Number(moof.readBigUInt64BE(tfdt.start + 4)) : moof.readUInt32BE(tfdt.start + 4);
    const flags = moof.readUIntBE(trun.start + 1, 3);
    let o = trun.start + 8 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0), late = 0;
    if (flags & 0x800) { for (const f of [0x100, 0x200, 0x400]) if (flags & f) o += 4; late = moof.readInt32BE(o); }
    return (base + late) / track.scale;
  }
  return null;
}

/** Exact reads on top of a stream. */
class Source {
  constructor(stream) { this.it = stream[Symbol.asyncIterator](); this.have = Buffer.alloc(0); }
  async more() { const { value, done } = await this.it.next(); if (done) return null; return value; }
  /** Exactly n bytes, or null at the end of the stream. */
  async take(n) {
    const parts = [this.have]; let size = this.have.length;
    while (size < n) { const c = await this.more(); if (!c) return null; parts.push(c); size += c.length; }
    const all = parts.length > 1 ? Buffer.concat(parts) : this.have;
    this.have = all.subarray(n); return all.subarray(0, n);
  }
  /** Hands n bytes to `sink` as they come in; false when the stream ends too early. */
  async pass(n, sink) {
    while (n > 0) {
      let c = this.have.length ? this.have : await this.more(); if (!c) return false;
      if (c.length > n) { this.have = c.subarray(n); c = c.subarray(0, n); } else this.have = Buffer.alloc(0);
      n -= c.length; if (sink) await sink(c);
    }
    return true;
  }
}

/**
 * Reads ffmpeg's output to its end. `starts`: start time of every piece; `from`: the first piece wanted.
 * `file(n)` and `init` are where the results go, `part` a scratch name, `gate(n)` may hold things up before
 * piece n is begun. `finished()` tells whether ffmpeg ended well, so the last piece is whole.
 * Returns the number of the first piece that was written, or -1.
 */
export async function splitFragments(stream, { starts, from, file, init, part, gate, finished }) {
  const src = new Source(stream);
  let head = [], track = null, piece = -1, fh = null, first = -1;
  const close = async (ok) => {
    if (!fh) return;
    await fh.close(); fh = null;
    if (ok) await fs.promises.rename(part, file(piece)); else await fs.promises.rm(part, { force: true });
  };
  try {
    for (;;) {
      const h = await src.take(8); if (!h) break;
      let size = h.readUInt32BE(0) - 8, lead = h; const type = h.toString('latin1', 4, 8);
      if (size === -7) { const big = await src.take(8); if (!big) break; lead = Buffer.concat([h, big]); size = Number(big.readBigUInt64BE(0)) - 16; }
      if (size < 0) throw new Error('onleesbare uitvoer van ffmpeg');
      if (type === 'ftyp' || type === 'moov') {
        if (size > MAX_HEAD) throw new Error('onleesbare uitvoer van ffmpeg');
        const body = await src.take(size); if (!body) break;
        const box = Buffer.concat([lead, body]); head.push(box);
        if (type === 'moov') {
          track = videoTrack(box); if (!track) throw new Error('geen beeld in de uitvoer van ffmpeg');
          if (!fs.existsSync(init)) { await fs.promises.writeFile(part, Buffer.concat(head)); await fs.promises.rename(part, init); }
          head = [];
        }
      } else if (type === 'moof' && track) {
        if (size > MAX_HEAD) throw new Error('onleesbare uitvoer van ffmpeg');
        const body = await src.take(size); if (!body) break;
        const box = Buffer.concat([lead, body]), at = fragmentTime(box, track);
        if (at !== null) {
          let n = Math.max(0, piece); while (n + 1 < starts.length && starts[n + 1] <= at - TIME_OFFSET + 0.02) n++;
          if (n >= from && n !== piece) { await close(true); await gate(n); piece = n; if (first < 0) first = n; fh = await fs.promises.open(part, 'w'); }
        }
        if (fh) await fh.appendFile(box);
      } else if (type === 'mdat') { if (fh) await fh.appendFile(lead); if (!await src.pass(size, fh ? (c) => fh.appendFile(c) : null)) break; }
      else if (!await src.pass(size, null)) break;
    }
    await close(await finished());
  } finally { await close(false); }
  return first;
}
