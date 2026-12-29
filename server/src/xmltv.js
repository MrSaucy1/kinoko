// The programme guide of a playlist: an XMLTV file, often packed and easily
// a hundred megabytes. It is read as a stream and only what belongs to our
// channels and to the coming days is kept.
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { db, now } from './db.js';
import { fetchPublic } from './outbound.js';

const DAYS = 8, MAX_BYTES = 1024 ** 3, MAX_PROGRAMMES = 500_000, BATCH = 1000;
const lower = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
/** What a channel is filed under in the guide: its tvg-id, or its name when it has none. */
export const epgKey = (c) => (c.tvg_id ? lower(c.tvg_id) : `naam:${lower(c.name)}`);

const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const text = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|<[^>]*>/g, (m, c) => (c === undefined ? '' : c.replace(/&/g, '&amp;')))
  .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => { if (e[0] !== '#') return ENTITY[e.toLowerCase()] ?? m; const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; }).trim();
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)); return m ? text(m[1] ?? m[2]) : ''; };
const child = (xml, name) => { const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`)); return m ? text(m[1]) : ''; };

/** "20261229203000 +0100" → seconds since 1970; without an offset it is UTC, as the format prescribes. 0 = no valid time. */
export function xmltvTime(s) {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?\s*(?:([+-])(\d\d):?(\d\d)|Z|UTC|GMT)?$/i.exec(String(s || '').trim());
  if (!m) return 0;
  const offset = m[7] ? (m[7] === '-' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9])) : 0;
  return Math.floor(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) / 1000) - offset * 60;
}
/** "2026-12-29 20:30:00" as shown on a clock in `zone` → seconds since 1970, also around the change to summer time. */
export function zonedTime(s, zone = 'UTC') {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?/.exec(String(s || ''));
  if (!m) return 0;
  const wall = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  let fmt; try { fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); } catch { return wall / 1000; }
  const offsetAt = (t) => { const p = Object.fromEntries(fmt.formatToParts(t).map((x) => [x.type, Number(x.value)])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t; };
  let t = wall - offsetAt(wall); t = wall - offsetAt(t);
  return Math.floor(t / 1000);
}

/** Yields ['channel' | 'programme', opening tag, contents] for every element of that name in a stream of bytes. */
export async function* xmltvElements(bytes) {
  const decoder = new TextDecoder();
  let buf = '', size = 0;
  const open = /<(channel|programme)\s[^>]*>/g;
  for await (const chunk of bytes) {
    size += chunk.length; if (size > MAX_BYTES) throw new Error('het bestand is te groot');
    buf += decoder.decode(chunk, { stream: true });
    let done = 0;
    for (;;) {
      open.lastIndex = done;
      const m = open.exec(buf);
      if (!m) break;
      if (m[0].endsWith('/>')) { done = open.lastIndex; continue; }
      const end = buf.indexOf(`</${m[1]}>`, open.lastIndex);
      if (end < 0) { done = m.index; break; }
      yield [m[1], m[0], buf.slice(open.lastIndex, end)];
      done = end;
    }
    buf = buf.slice(done);
    // Not a guide at all, or one that is broken: never keep more than a piece in memory.
    if (buf.length > 2 ** 20) buf = buf.slice(-4096);
  }
}

async function download(url, trusted) {
  const opts = { headers: { 'User-Agent': 'Kinoko/0.1' }, signal: AbortSignal.timeout(10 * 60_000) }, r = trusted ? await fetch(url, opts) : await fetchPublic(url, opts);
  if (!r) throw new Error('het adres uit de zenderlijst is niet bereikbaar of ligt in een thuisnetwerk; vul het zelf in als dat klopt');
  if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
  const it = Readable.fromWeb(r.body)[Symbol.asyncIterator]();
  const first = await it.next(), head = first.done ? Buffer.alloc(0) : Buffer.from(first.value);
  const all = Readable.from((async function* () { yield head; for (let n = await it.next(); !n.done; n = await it.next()) yield n.value; })());
  // Packed files are recognised by their content; servers rarely say it.
  if (!(head[0] === 0x1f && head[1] === 0x8b)) return all;
  const unzip = zlib.createGunzip();
  all.on('error', (e) => unzip.destroy(e));
  return all.pipe(unzip);
}

/**
 * Reads the guides at `urls` for the channels of one source. What was known is only replaced when something came in.
 * An address for which `trusted` says no was named by the provider, and may only lead to the public internet.
 */
export async function fetchGuide(sourceId, urls, trusted = () => false) {
  const ids = new Set(), names = new Map(), t = now(), run = Date.now();
  for (const c of db.prepare('SELECT name, tvg_id FROM iptv_channels WHERE source_id = ?').all(sourceId)) { if (c.tvg_id) ids.add(lower(c.tvg_id)); else names.set(lower(c.name), epgKey(c)); }
  const put = db.prepare('INSERT OR REPLACE INTO epg (source_id, channel, start_at, end_at, title, description, run) VALUES (?,?,?,?,?,?,?)');
  const save = db.transaction((rows) => { if (db.prepare('SELECT 1 FROM iptv_sources WHERE id = ?').get(sourceId)) for (const r of rows) put.run(...r); });
  let n = 0, batch = [], failed = null;
  for (const url of urls) {
    const wanted = new Map();   // id in this file → what we file it under
    try {
      for await (const [kind, tag, body] of xmltvElements(await download(url, trusted(url)))) {
        if (kind === 'channel') {
          const id = lower(attr(tag, 'id')), keys = ids.has(id) ? [id] : [];
          for (const m of body.matchAll(/<display-name[^>]*>([\s\S]*?)<\/display-name>/g)) { const k = names.get(lower(text(m[1]))); if (k && !keys.includes(k)) keys.push(k); }
          if (keys.length) wanted.set(id, keys);
          continue;
        }
        const id = lower(attr(tag, 'channel')), keys = wanted.get(id) || (ids.has(id) ? [id] : null);
        if (!keys) continue;
        const start = xmltvTime(attr(tag, 'start')), end = xmltvTime(attr(tag, 'stop'));
        if (!start || start > t + DAYS * 86400 || (end ? end <= t || end <= start : start < t - 6 * 3600)) continue;
        const title = child(body, 'title').slice(0, 200);
        if (!title) continue;
        for (const k of keys) batch.push([sourceId, k, start, end, title, child(body, 'desc').slice(0, 500), run]);
        if (batch.length >= BATCH) { save(batch); n += batch.length; batch = []; if (n > MAX_PROGRAMMES) break; await new Promise((r) => setImmediate(r)); }
      }
    } catch (e) { failed = e; }
  }
  if (batch.length) { save(batch); n += batch.length; }
  if (n) {
    db.transaction(() => {
      // Half a download adds to what we had; a complete one replaces it.
      if (!failed) db.prepare('DELETE FROM epg WHERE source_id = ? AND run != ?').run(sourceId, run);
      db.prepare('DELETE FROM epg WHERE source_id = ? AND end_at > 0 AND end_at < ?').run(sourceId, t - 86400);
      // No end given: until the next programme starts.
      db.prepare('UPDATE epg SET end_at = COALESCE((SELECT MIN(e.start_at) FROM epg e WHERE e.source_id = epg.source_id AND e.channel = epg.channel AND e.start_at > epg.start_at), start_at + 3600) WHERE source_id = ? AND end_at = 0').run(sourceId);
    })();
  }
  if (failed) throw failed;
  return n;
}
