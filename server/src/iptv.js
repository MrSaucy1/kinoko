// Live TV: Xtream Codes accounts and M3U playlists, configured once by the
// admin and available on every device.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { db, now, sha256, settings, randomToken, HttpError } from './db.js';
import { requireUser, requireAdmin, sessionUser, onAccessChange } from './auth.js';
import { addConversions } from './activity.js';
import { config, dataPath } from './config.js';
import { fetchGuide, epgKey, zonedTime } from './xmltv.js';
import { guarded } from './guard.js';

if (!settings.get('iptv_secret')) settings.set('iptv_secret', randomToken(24));
// A channel address carries the session it was made for, signed. It survives a restart, and stops
// working when that session ends or the account may no longer watch live tv.
const mark = (hash, id) => crypto.createHmac('sha256', settings.get('iptv_secret')).update(`${hash}:${id}`).digest('base64url').slice(0, 32);
const sign = (user, id) => `${user.session.slice(0, 12)}${mark(user.session, id)}`;
const isKid = (u) => u.role !== 'admin' && Number.isInteger(u.max_age);
const bySession = db.prepare('SELECT token FROM sessions WHERE substr(token, 1, 12) = ?');
/** The user a channel address was made for, or null when it is not (or no longer) valid. */
function signedUser(id, sig) {
  if (!/^[0-9a-f]{12}[\w-]{32}$/.test(String(sig))) return null;
  for (const { token } of bySession.all(sig.slice(0, 12))) {
    if (!crypto.timingSafeEqual(Buffer.from(mark(token, id)), Buffer.from(sig.slice(12)))) continue;
    const u = sessionUser(token);
    return u && !isKid(u) ? u : null;
  }
  return null;
}

async function getText(url, timeout = 60000) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Kinoko/0.1' }, signal: AbortSignal.timeout(timeout) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

const shorten = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Channels of a playlist. `ext_id` is what a channel is recognised by the next time: its tvg-id, or
 * without one its address. Playlists often give HD, FHD and backup versions the same tvg-id; those
 * get their name added, so they stay separate channels.
 */
export function parseM3u(text) {
  const out = [];
  let cur = null, group = '';
  for (const raw of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (/^#EXTINF/i.test(line)) {
      const attr = (k) => { const m = line.match(new RegExp(`${k}="([^"]*)"`, 'i')); return m ? m[1].trim() : ''; };
      // The name follows the first comma outside the quoted attributes; it may hold commas itself.
      const bare = line.replace(/"[^"]*"/g, (q) => '_'.repeat(q.length)), comma = bare.indexOf(',');
      cur = { name: (comma < 0 ? '' : line.slice(comma + 1).trim()) || attr('tvg-name') || 'Zonder naam', logo: attr('tvg-logo') || null, category: attr('group-title'), tvg_id: attr('tvg-id') };
      group = '';
    } else if (/^#EXTGRP:/i.test(line)) group = line.slice(8).trim();
    else if (line && !line.startsWith('#') && cur) {
      out.push({ ...cur, category: cur.category || group || 'Overig', url: line, ext_id: cur.tvg_id || sha256(line).slice(0, 16) });
      cur = null;
    }
  }
  const uses = new Map(), taken = new Set();
  for (const c of out) uses.set(c.ext_id, (uses.get(c.ext_id) || 0) + 1);
  return out.filter((c) => {
    if (c.tvg_id && uses.get(c.tvg_id) > 1) c.ext_id = `${c.tvg_id}|${shorten(c.name)}`;
    if (taken.has(c.ext_id) && c.tvg_id) c.ext_id = `${c.ext_id}|${sha256(c.url).slice(0, 8)}`;
    if (taken.has(c.ext_id)) return false;   // the very same channel twice
    taken.add(c.ext_id); return true;
  });
}
/** The programme guide(s) a playlist names in its first line. */
export function playlistGuides(text) {
  const head = String(text).replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0], m = head.match(/(?:x-tvg-url|url-tvg)="([^"]+)"/i);
  return m && head.startsWith('#EXTM3U') ? m[1].split(',').map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u)).slice(0, 3).join(',') : '';
}

// ---------------------------------------------------------------------------
// Country grouping: providers put the country in the category name
// ("NL | SPORT", "[UK] Kids", "DE: Filme", "Nederland HD").
// ---------------------------------------------------------------------------
const COUNTRIES = {
  NL: 'Nederland', BE: 'België', DE: 'Duitsland', UK: 'Verenigd Koninkrijk', GB: 'Verenigd Koninkrijk', IE: 'Ierland', US: 'Verenigde Staten', USA: 'Verenigde Staten',
  CA: 'Canada', FR: 'Frankrijk', ES: 'Spanje', IT: 'Italië', PT: 'Portugal', TR: 'Turkije', PL: 'Polen', AT: 'Oostenrijk', CH: 'Zwitserland', LU: 'Luxemburg',
  DK: 'Denemarken', SE: 'Zweden', NO: 'Noorwegen', FI: 'Finland', IS: 'IJsland', GR: 'Griekenland', RO: 'Roemenië', BG: 'Bulgarije', HU: 'Hongarije', CZ: 'Tsjechië',
  SK: 'Slowakije', SI: 'Slovenië', HR: 'Kroatië', RS: 'Servië', BA: 'Bosnië', MK: 'Noord-Macedonië', AL: 'Albanië', XK: 'Kosovo', ME: 'Montenegro', UA: 'Oekraïne',
  RU: 'Rusland', LT: 'Litouwen', LV: 'Letland', EE: 'Estland', MA: 'Marokko', DZ: 'Algerije', TN: 'Tunesië', EG: 'Egypte', IL: 'Israël', IR: 'Iran', IQ: 'Irak',
  SA: 'Saoedi-Arabië', AE: 'Emiraten', IN: 'India', PK: 'Pakistan', AF: 'Afghanistan', CN: 'China', JP: 'Japan', KR: 'Zuid-Korea', TH: 'Thailand', VN: 'Vietnam',
  PH: 'Filipijnen', ID: 'Indonesië', AU: 'Australië', NZ: 'Nieuw-Zeeland', BR: 'Brazilië', MX: 'Mexico', CO: 'Colombia', CL: 'Chili', SR: 'Suriname', ZA: 'Zuid-Afrika',
  AR: 'Arabisch', ARA: 'Arabisch', KU: 'Koerdisch', LAT: 'Latijns-Amerika', LATAM: 'Latijns-Amerika', AFR: 'Afrika', EXYU: 'Ex-Joegoslavië', EU: 'Europa',
};
const COUNTRY_WORDS = {
  NEDERLAND: 'NL', NETHERLANDS: 'NL', HOLLAND: 'NL', DUTCH: 'NL', BELGIE: 'BE', 'BELGIË': 'BE', BELGIUM: 'BE', DEUTSCHLAND: 'DE', GERMANY: 'DE', DUITSLAND: 'DE',
  ENGLAND: 'UK', FRANCE: 'FR', FRANKRIJK: 'FR', SPAIN: 'ES', SPANJE: 'ES', 'ESPAÑA': 'ES', ITALY: 'IT', ITALIA: 'IT', 'ITALIË': 'IT', PORTUGAL: 'PT', TURKEY: 'TR',
  'TÜRKIYE': 'TR', TURKIYE: 'TR', TURKIJE: 'TR', POLAND: 'PL', POLSKA: 'PL', POLEN: 'PL', AUSTRIA: 'AT', SWITZERLAND: 'CH', DENMARK: 'DK', SWEDEN: 'SE', NORWAY: 'NO',
  FINLAND: 'FI', GREECE: 'GR', ROMANIA: 'RO', BULGARIA: 'BG', HUNGARY: 'HU', CROATIA: 'HR', SERBIA: 'RS', ALBANIA: 'AL', UKRAINE: 'UA', RUSSIA: 'RU', MOROCCO: 'MA',
  MAROC: 'MA', MAROKKO: 'MA', INDIA: 'IN', PAKISTAN: 'PK', CANADA: 'CA', BRAZIL: 'BR', BRASIL: 'BR', MEXICO: 'MX', ARABIC: 'AR', ARAB: 'AR', KURDISH: 'KU', IRAN: 'IR',
  SURINAME: 'SR', AFRICA: 'AFR', LATINO: 'LAT', IRELAND: 'IE', AUSTRALIA: 'AU',
};
const WORDY = new Set(['IN', 'NO', 'IS', 'AT', 'ME', 'ID', 'AL', 'SA', 'MA', 'EU']);
const OTHER = { code: '', name: 'Overig' };
const tidy = (s) => s.replace(/^[\s|:\-–—▎►➤✦•★*#/\]\[)(]+|[\s|:\-–—▎►➤✦•★*#/\]\[)(]+$/g, '').trim();

/** "NL | SPORT" → { code: 'NL', country: 'Nederland', label: 'SPORT' } */
export function splitCategory(raw) {
  const name = String(raw || '').trim();
  const out = (code, rest) => ({ code: code === 'GB' ? 'UK' : code === 'USA' ? 'US' : code, country: COUNTRIES[code], label: tidy(rest) || 'Algemeen' });
  // A code up front, behind any decoration: "|NL| Sport", "[UK] Kids", "DE: Filme", "NL SPORT", "EX-YU | Sport".
  const m = name.replace(/^EX[\s-]?YU/i, 'EXYU').match(/^[^\p{L}\p{N}]*([A-Z]{2,5})(?![\p{L}\p{N}])(.*)$/u);
  // Codes that are also everyday words only count with a separator behind them ("NO | Sport", not "NO SIGNAL").
  if (m && COUNTRIES[m[1]] && !(WORDY.has(m[1]) && /^\s+[\p{L}\p{N}]/u.test(m[2]))) return out(m[1], m[2]);
  // A country name up front: "Nederland HD", "Germany | Sport".
  const w = name.match(/^[^\p{L}\p{N}]*([\p{L}]{4,})(?![\p{L}\p{N}])(.*)$/u);
  if (w && COUNTRY_WORDS[w[1].toUpperCase()]) return out(COUNTRY_WORDS[w[1].toUpperCase()], w[2]);
  return { code: OTHER.code, country: OTHER.name, label: name || 'Overig' };
}

/** Categories grouped per country, in the provider's order ("Overig" last). */
export function groupCategories(cats) {
  const groups = new Map();
  for (const c of cats) {
    const s = splitCategory(c.name);
    if (!groups.has(s.code)) groups.set(s.code, { code: s.code, name: s.country, count: 0, categories: [] });
    const g = groups.get(s.code);
    g.count += c.count;
    g.categories.push({ name: c.name, label: s.label, count: c.count });
  }
  const list = [...groups.values()];
  return [...list.filter((g) => g.code), ...list.filter((g) => !g.code)];
}

const xtreamBase = (s) => s.url.replace(/\/+$/, '');
const xtreamApi = (s, params) => `${xtreamBase(s)}/player_api.php?${new URLSearchParams({ username: s.username, password: s.password, ...params })}`;

async function fetchChannels(src) {
  if (src.kind === 'm3u') { const text = await getText(src.url); return { channels: parseM3u(text), guides: playlistGuides(text) }; }
  const [cats, streams] = await Promise.all([
    getText(xtreamApi(src, { action: 'get_live_categories' })).then(JSON.parse),
    getText(xtreamApi(src, { action: 'get_live_streams' })).then(JSON.parse),
  ]);
  if (!Array.isArray(streams)) throw new Error('Provider gaf geen zenderlijst (controleer de inloggegevens).');
  const catName = new Map((Array.isArray(cats) ? cats : []).map((c) => [String(c.category_id), c.category_name]));
  const ids = new Set();
  return { guides: '', channels: streams.filter((s) => s && s.stream_id != null && !ids.has(String(s.stream_id)) && ids.add(String(s.stream_id))).map((s) => ({
    ext_id: String(s.stream_id), tvg_id: String(s.epg_channel_id || ''), name: s.name || `Zender ${s.stream_id}`, logo: s.stream_icon || null,
    category: catName.get(String(s.category_id)) || 'Overig',
    url: `${xtreamBase(src)}/live/${encodeURIComponent(src.username)}/${encodeURIComponent(src.password)}/${s.stream_id}.ts`,
  })) };
}

const zones = new Map();   // source id → the provider's time zone
async function providerZone(src) {
  if (!zones.has(src.source_id)) {
    let zone = 'UTC'; try { zone = JSON.parse(await getText(xtreamApi(src, {}), 10000)).server_info?.timezone || 'UTC'; } catch { /* keep UTC */ }
    zones.set(src.source_id, zone);
  }
  return zones.get(src.source_id);
}

/** The coming programmes of a channel, times in seconds since 1970; [] when there is no guide for it. */
export async function guide(channelId, limit = 3) {
  const c = db.prepare('SELECT c.*, s.kind, s.url surl, s.username, s.password FROM iptv_channels c JOIN iptv_sources s ON s.id = c.source_id WHERE c.id = ?').get(channelId);
  if (!c) return [];
  const count = Math.max(1, Math.min(60, limit));
  if (c.kind !== 'xtream') return db.prepare('SELECT title, description, start_at start, end_at end FROM epg WHERE source_id = ? AND channel = ? AND end_at > ? ORDER BY start_at LIMIT ?').all(c.source_id, epgKey(c), now(), count);
  try {
    const src = { source_id: c.source_id, url: c.surl, username: c.username, password: c.password };
    const data = JSON.parse(await getText(xtreamApi(src, { action: 'get_short_epg', stream_id: c.ext_id, limit: String(count) }), 10000));
    const b64 = (s) => { try { return Buffer.from(String(s || ''), 'base64').toString('utf8'); } catch { return ''; } };
    const list = data.epg_listings || [];
    // The timestamps are what counts. A provider that leaves them out only gives its own local time.
    const zone = list.some((p) => !(Number(p.start_timestamp) > 0 && Number(p.stop_timestamp) > 0)) ? await providerZone(src) : 'UTC';
    return list.map((p) => ({ title: b64(p.title), description: b64(p.description), start: Number(p.start_timestamp) || zonedTime(p.start, zone), end: Number(p.stop_timestamp) || zonedTime(p.end || p.stop, zone) })).filter((p) => p.start > 0 && p.end > p.start);
  } catch { return []; }
}

/**
 * Puts a freshly fetched list in the place of the old one. Channels keep their row, and with it the
 * favourites and recordings that point at it, also when the provider changed their number, address
 * or name (one of the three is enough). A favourite that is missing from the list is only hidden.
 */
export const applyChannels = db.transaction((src, channels) => {
  const rows = db.prepare('SELECT * FROM iptv_channels WHERE source_id = ? ORDER BY ord, id').all(src.id);
  const free = new Set(rows), match = new Map();
  const pair = (key, { unique = false } = {}) => {
    const have = new Map(), want = new Map();
    const put = (m, k, v) => { if (k) m.set(k, [...(m.get(k) || []), v]); };
    for (const r of free) put(have, key(r), r);
    for (const c of channels) if (!match.has(c)) put(want, key(c), c);
    for (const [k, cs] of want) {
      const rs = have.get(k) || [];
      // Several with the same name can only be told apart by their order, and only when none came or went.
      if (unique && rs.length !== cs.length) continue;
      cs.slice(0, rs.length).forEach((c, i) => { match.set(c, rs[i]); free.delete(rs[i]); });
    }
  };
  pair((c) => `${c.ext_id}\n${c.url}`);
  pair((c) => c.url);
  pair((c) => c.ext_id);
  pair((c) => `${shorten(c.name)}\n${shorten(c.category)}`, { unique: true });
  pair((c) => shorten(c.name), { unique: true });

  const inUse = db.prepare(`SELECT EXISTS (SELECT 1 FROM iptv_favs WHERE channel_id = @id) OR EXISTS (SELECT 1 FROM record_rules WHERE channel_id = @id)
    OR EXISTS (SELECT 1 FROM recordings WHERE channel_id = @id AND status IN ('scheduled','recording')) used`);
  const drop = db.prepare('DELETE FROM iptv_channels WHERE id = ?'), hide = db.prepare('UPDATE iptv_channels SET gone_at = COALESCE(gone_at, ?), ext_id = ? WHERE id = ?');
  for (const r of free) {
    if ((!r.gone_at || r.gone_at > now() - 180 * 86400) && inUse.get({ id: r.id }).used) hide.run(now(), `weg:${r.id}`, r.id);
    else drop.run(r.id);
  }
  // Two channels may have swapped ids, so changed ones step aside first.
  const aside = db.prepare('UPDATE iptv_channels SET ext_id = ? WHERE id = ?');
  for (const [c, r] of match) if (r.ext_id !== c.ext_id) aside.run(`wissel:${r.id}`, r.id);
  const upd = db.prepare('UPDATE iptv_channels SET ext_id = ?, tvg_id = ?, name = ?, logo = ?, category = ?, url = ?, ord = ?, gone_at = NULL WHERE id = ?');
  const add = db.prepare('INSERT INTO iptv_channels (ext_id, tvg_id, name, logo, category, url, ord, source_id) VALUES (?,?,?,?,?,?,?,?)');
  channels.forEach((c, i) => {
    const r = match.get(c), values = [c.ext_id, c.tvg_id || '', c.name, c.logo, c.category, c.url, i];
    if (!r) add.run(...values, src.id);
    else if (r.gone_at || r.ord !== i || ['ext_id', 'name', 'logo', 'category', 'url'].some((k) => r[k] !== c[k]) || r.tvg_id !== (c.tvg_id || '')) upd.run(...values, r.id);
  });
});

/** `force`: accept the list even when it is suspiciously short. */
export async function syncSource(src, { force = false } = {}) {
  try {
    const { channels, guides } = await fetchChannels(src);
    // A provider in trouble answers with an error page or an empty list, and calls it a success.
    if (!channels.length) throw new Error(src.kind === 'm3u' ? 'Op dit adres staat geen zenderlijst.' : 'De aanbieder gaf een lege zenderlijst.');
    const had = db.prepare('SELECT COUNT(*) c FROM iptv_channels WHERE source_id = ? AND gone_at IS NULL').get(src.id).c;
    if (!force && had >= 20 && channels.length < had / 2) throw new HttpError(409, `De nieuwe lijst heeft maar ${channels.length} van de ${had} zenders. Er is niets gewijzigd.`);
    applyChannels(src, channels);
    db.prepare('UPDATE iptv_sources SET last_sync = ?, last_error = NULL, epg_found = ? WHERE id = ?').run(now(), guides, src.id);
    return channels.length;
  } catch (e) {
    db.prepare('UPDATE iptv_sources SET last_error = ? WHERE id = ?').run(String(e.message || e).slice(0, 200), src.id);
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, `Zenders ophalen mislukt: ${e.message || e}`);
  }
}

/** Fetches the XMLTV guide of a playlist source, when it has one. Returns the number of programmes. */
export async function syncGuide(sourceId) {
  const src = db.prepare('SELECT * FROM iptv_sources WHERE id = ?').get(sourceId);
  const urls = src && src.kind === 'm3u' ? (src.epg_url || src.epg_found).split(',').filter(Boolean) : [];
  if (!urls.length) return 0;
  // Set by the admin, or on the machine the playlist itself came from (a tv server at home).
  const host = (u) => { try { return new URL(u).hostname; } catch { return ''; } }, trusted = (u) => !!src.epg_url || (host(u) !== '' && host(u) === host(src.url));
  let error = null, n = 0;
  try { n = await fetchGuide(src.id, urls, trusted); if (!n) error = 'In de programmagids staat niets voor deze zenders.'; } catch (e) { error = `Programmagids ophalen mislukt: ${e.message}`; }
  db.prepare('UPDATE iptv_sources SET epg_error = ? WHERE id = ?').run(error && error.slice(0, 200), src.id);
  return n;
}
const guideLater = guarded('gids', (id) => syncGuide(id));

/** Called on a timer: refreshes the sources whose list is older than `hours`. */
export async function syncAllSources({ hours = 0 } = {}) {
  for (const s of db.prepare('SELECT * FROM iptv_sources WHERE COALESCE(last_sync, 0) <= ?').all(now() - hours * 3600)) {
    try { await syncSource(s); await syncGuide(s.id); } catch (e) { console.warn('[iptv]', s.name, e.message); }
  }
}

/** What the provider calls it, as long as that is a media type. */
const liveType = (v) => { const t = String(v || '').split(';')[0].trim().toLowerCase(); return /^(?:video|audio)\/[\w.+-]+$/.test(t) || t === 'application/vnd.apple.mpegurl' || t === 'application/x-mpegurl' ? t : 'video/mp2t'; };

function channelOut(c, favs, proxy, user) {
  return {
    id: c.id, name: c.name, logo: c.logo, category: c.category, favorite: favs.has(c.id),
    // With relay on, the provider URL (and its credentials) never leaves the server.
    url: proxy.get(c.source_id) ? `/api/iptv/stream/${c.id}/${sign(user, c.id)}` : c.url,
  };
}

// ---------------------------------------------------------------------------
// Live relay: ffmpeg pulls the channel once and repackages it as HLS. That
// plays in every browser (which can't do raw MPEG-TS, mixed content or a
// provider without CORS headers) and keeps the provider login on the server.
// Viewers of the same channel share one provider connection.
// ---------------------------------------------------------------------------
const live = new Map(); // channel id → session
const LIVE_IDLE = 30_000;
// Repackaging a channel is light work (the picture is copied), so more fit than real conversions.
const MAX_LIVE = Math.max(4, os.cpus().length * 3);
const relays = new Map();   // session hash -> Set(raw response) of channels passed straight through

function stopLive(id) {
  const s = live.get(id);
  if (!s) return;
  live.delete(id);
  try { s.proc.kill('SIGKILL'); } catch { /* already gone */ }
  fs.rm(s.dir, { recursive: true, force: true }, () => {});
}

/** ffmpeg's options for reading a channel. Those about http make it refuse any other kind of address (udp, rtsp).
 * A connection that stays open without sending anything counts as broken after twenty seconds. */
export const inputArgs = (url, retry = 5) => [...(/^https?:/i.test(url) ? ['-user_agent', 'VLC/3.0.20 LibVLC/3.0.20', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', String(retry), '-rw_timeout', '20000000'] : []), '-i', url];

function startLive(channel) {
  const dir = dataPath('transcode', `live-${channel.id}-${randomToken(4)}`);
  fs.mkdirSync(dir, { recursive: true });
  const args = ['-hide_banner', '-loglevel', 'error', ...inputArgs(channel.url),
    '-map', '0:v:0?', '-map', '0:a:0?', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-ac', '2',
    '-f', 'hls', '-hls_time', '2', '-hls_list_size', '8', '-hls_flags', 'delete_segments+omit_endlist',
    '-hls_segment_filename', path.join(dir, '%05d.ts'), path.join(dir, 'index.m3u8')];
  const proc = spawn(config.ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const s = { id: randomToken(6), name: channel.name || '', viewers: new Map(), dir, proc, last: Date.now(), error: '', exited: false };
  proc.stderr.on('data', (d) => { s.error = (s.error + d).slice(-600); });
  proc.on('error', (e) => { s.exited = true; s.error = e.message; });
  proc.on('exit', () => { s.exited = true; if (live.get(channel.id) === s) stopLive(channel.id); });
  live.set(channel.id, s);
  return s;
}

setInterval(() => { const n = Date.now(); for (const [id, s] of live) if (n - s.last > LIVE_IDLE) stopLive(id); }, 10_000).unref();
for (const d of fs.readdirSync(dataPath('transcode'))) if (d.startsWith('live-')) fs.rmSync(dataPath('transcode', d), { recursive: true, force: true });
process.on('exit', () => { for (const s of live.values()) { try { s.proc.kill('SIGKILL'); } catch { /* gone */ } } });

addConversions({
  list: () => [...live.values()].map((s) => ({ id: s.id, kind: 'live', user: [...new Set(s.viewers.values())].join(', '), file: s.name, pipeline: 'live tv', running: !s.exited, paused: false, hdr: false })),
  stop(id) { const hit = [...live].find(([, s]) => s.id === id); if (!hit) return null; stopLive(hit[0]); return hit[1].name; },
});
onAccessChange(() => {
  for (const [hash, set] of relays) { const u = sessionUser(hash); if (!u || isKid(u)) for (const raw of set) raw.destroy(); }
});

export default async function routes(app) {
  // Channels carry no age rating, so an account with an age limit gets no live tv at all.
  const noKids = async (req) => { await requireUser(req); if (isKid(req.user)) throw new HttpError(403, 'Live tv is niet beschikbaar voor dit account.'); };

  app.post('/api/iptv/:id/live', { preHandler: noKids }, async (req) => {
    const c = db.prepare('SELECT id, name, url FROM iptv_channels WHERE id = ?').get(req.params.id);
    if (!c) throw new HttpError(404, 'Zender niet gevonden.');
    // Zapping: what only this device was watching stops at once instead of after half a minute.
    for (const [id, other] of [...live]) if (id !== c.id && other.viewers.delete(req.user.session) && !other.viewers.size) stopLive(id);
    if (!live.has(c.id) && live.size >= MAX_LIVE) throw new HttpError(503, `Er worden al ${live.size} zenders tegelijk bekeken. Probeer het zo opnieuw.`);
    const s = live.get(c.id) || startLive(c);
    s.viewers.set(req.user.session, req.user.name);
    s.last = Date.now();
    const playlist = path.join(s.dir, 'index.m3u8');
    for (let i = 0; i < 100 && !s.exited && !fs.existsSync(playlist); i++) { await new Promise((r) => setTimeout(r, 200)); s.last = Date.now(); }
    if (!fs.existsSync(playlist)) {
      const why = s.error.trim().split('\n').pop() || '';
      stopLive(c.id);
      console.warn('[iptv] zender start niet:', why);
      throw new HttpError(502, /404|Not Found/i.test(why) ? 'Deze zender bestaat niet meer bij de aanbieder. Werk de zenders bij in het beheer.' : /40[13]|Forbidden|Unauthorized/i.test(why) ? 'De aanbieder weigert deze zender. Is het abonnement verlopen, of kijken er te veel mensen tegelijk?' : 'Deze zender geeft op dit moment geen beeld.');
    }
    return { url: `/api/iptv/live/${c.id}/${sign(req.user, c.id)}/index.m3u8` };
  });

  app.get('/api/iptv/live/:id/:sig/:file', async (req, reply) => {
    if (!signedUser(Number(req.params.id), req.params.sig)) throw new HttpError(403, 'Ongeldige link.');
    const s = live.get(Number(req.params.id));
    const file = req.params.file;
    if (!s || !/^(index\.m3u8|\d{5}\.ts)$/.test(file)) throw new HttpError(404, 'De zender is gestopt.');
    s.last = Date.now();
    let buf; try { buf = await fs.promises.readFile(path.join(s.dir, file)); } catch { throw new HttpError(404, 'Segment niet gevonden.'); }
    return reply.header('Content-Type', file.endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl').header('Cache-Control', 'no-store').send(buf);
  });

  app.get('/api/iptv', { preHandler: requireUser }, async (req) => {
    if (isKid(req.user)) return { enabled: false, categories: [], groups: [], favorites: 0, channels: [] };
    const favs = new Set(db.prepare('SELECT f.channel_id FROM iptv_favs f JOIN iptv_channels c ON c.id = f.channel_id WHERE f.user_id = ? AND c.gone_at IS NULL').all(req.user.id).map((r) => r.channel_id));
    const proxy = new Map(db.prepare('SELECT id, proxy FROM iptv_sources').all().map((s) => [s.id, !!s.proxy]));
    const cats = db.prepare('SELECT category, COUNT(*) n FROM iptv_channels WHERE gone_at IS NULL GROUP BY category ORDER BY MIN(ord)').all();
    const { category, q, fav } = req.query;
    let rows;
    if (fav) rows = db.prepare('SELECT c.* FROM iptv_channels c JOIN iptv_favs f ON f.channel_id = c.id WHERE f.user_id = ? AND c.gone_at IS NULL ORDER BY c.name').all(req.user.id);
    else if (q) rows = db.prepare("SELECT * FROM iptv_channels WHERE name LIKE ? ESCAPE '\\' AND gone_at IS NULL ORDER BY ord LIMIT 300").all(`%${String(q).replace(/[\\%_]/g, '\\$&')}%`);
    else if (category) rows = db.prepare('SELECT * FROM iptv_channels WHERE category = ? AND gone_at IS NULL ORDER BY ord LIMIT 2000').all(category);
    else rows = [];
    const categories = cats.map((c) => ({ name: c.category, count: c.n }));
    return { enabled: cats.length > 0, categories, groups: groupCategories(categories), favorites: favs.size, channels: rows.map((c) => channelOut(c, favs, proxy, req.user)) };
  });

  app.put('/api/iptv/fav/:id', { preHandler: noKids }, async (req) => {
    if (!db.prepare('SELECT 1 FROM iptv_channels WHERE id = ?').get(req.params.id)) throw new HttpError(404, 'Zender niet gevonden.');
    db.prepare('INSERT OR IGNORE INTO iptv_favs (user_id, channel_id) VALUES (?,?)').run(req.user.id, req.params.id);
    return { favorite: true };
  });
  app.delete('/api/iptv/fav/:id', { preHandler: requireUser }, async (req) => {
    db.prepare('DELETE FROM iptv_favs WHERE user_id = ? AND channel_id = ?').run(req.user.id, req.params.id);
    return { favorite: false };
  });

  // Now/next from the provider's short guide (Xtream only).
  app.get('/api/iptv/:id/epg', { preHandler: noKids }, async (req) => {
    if (!db.prepare('SELECT 1 FROM iptv_channels WHERE id = ?').get(req.params.id)) throw new HttpError(404, 'Zender niet gevonden.');
    return { programs: await guide(req.params.id, 3) };
  });

  app.get('/api/iptv/stream/:id/:sig', async (req, reply) => {
    if (!signedUser(Number(req.params.id), req.params.sig)) throw new HttpError(403, 'Ongeldige link.');
    const c = db.prepare('SELECT url FROM iptv_channels WHERE id = ?').get(req.params.id);
    if (!c) throw new HttpError(404, 'Zender niet gevonden.');
    const ctl = new AbortController(), { session } = signedUser(Number(req.params.id), req.params.sig);
    if (!relays.has(session)) relays.set(session, new Set());
    relays.get(session).add(reply.raw);
    reply.raw.once('close', () => { ctl.abort(); const set = relays.get(session); if (set) { set.delete(reply.raw); if (!set.size) relays.delete(session); } });
    let r;
    try { r = await fetch(c.url, { headers: { 'User-Agent': 'Kinoko/0.1' }, signal: ctl.signal }); }
    catch { throw new HttpError(502, 'De zender is niet bereikbaar.'); }
    if (!r.ok || !r.body) throw new HttpError(502, `De aanbieder gaf een fout (${r.status}).`);
    reply.header('Content-Type', liveType(r.headers.get('content-type'))).header('Cache-Control', 'no-store');
    return reply.send(Readable.fromWeb(r.body));
  });

  // ---- admin --------------------------------------------------------------
  app.get('/api/admin/iptv', { preHandler: requireAdmin }, async () => ({
    sources: db.prepare('SELECT id, name, kind, url, username, proxy, last_sync, last_error, epg_url, epg_found, epg_error FROM iptv_sources ORDER BY id').all()
      .map((s) => ({ ...s, proxy: !!s.proxy, channels: db.prepare('SELECT COUNT(*) c FROM iptv_channels WHERE source_id = ? AND gone_at IS NULL').get(s.id).c, programs: db.prepare('SELECT COUNT(*) c FROM epg WHERE source_id = ? AND end_at > ?').get(s.id, now()).c })),
  }));
  app.post('/api/admin/iptv', { preHandler: requireAdmin }, async (req) => {
    const { name, kind, url, username = '', password = '', proxy = false } = req.body || {};
    if (!['xtream', 'm3u'].includes(kind)) throw new HttpError(400, 'Kies Xtream of M3U.');
    if (!/^https?:\/\/.+/.test(String(url || ''))) throw new HttpError(400, 'Vul een geldig adres in (http:// of https://).');
    if (kind === 'xtream' && (!username || !password)) throw new HttpError(400, 'Xtream heeft een gebruikersnaam en wachtwoord nodig.');
    const ins = db.prepare('INSERT INTO iptv_sources (name, kind, url, username, password, proxy) VALUES (?,?,?,?,?,?)')
      .run(String(name || '').trim() || (kind === 'xtream' ? 'IPTV' : 'Playlist'), kind, String(url).trim(), username, password, proxy ? 1 : 0);
    const src = db.prepare('SELECT * FROM iptv_sources WHERE id = ?').get(ins.lastInsertRowid);
    try { const channels = await syncSource(src); guideLater(src.id); return { id: src.id, channels }; }
    catch (e) { db.prepare('DELETE FROM iptv_sources WHERE id = ?').run(src.id); throw e; }
  });
  app.put('/api/admin/iptv/:id', { preHandler: requireAdmin }, async (req) => {
    const b = req.body || {}, src = db.prepare('SELECT * FROM iptv_sources WHERE id = ?').get(req.params.id);
    if (!src) throw new HttpError(404, 'Bron niet gevonden.');
    if (b.proxy !== undefined) db.prepare('UPDATE iptv_sources SET proxy = ? WHERE id = ?').run(b.proxy ? 1 : 0, src.id);
    if (typeof b.epgUrl === 'string') {
      const url = b.epgUrl.trim();
      if (url && !/^https?:\/\/.+/i.test(url)) throw new HttpError(400, 'Vul een geldig adres in (http:// of https://).');
      db.prepare('UPDATE iptv_sources SET epg_url = ?, epg_error = NULL WHERE id = ?').run(url.slice(0, 1000), src.id);
      return { ok: true, programs: await syncGuide(src.id) };
    }
    return { ok: true };
  });
  app.post('/api/admin/iptv/:id/sync', { preHandler: requireAdmin }, async (req) => {
    const src = db.prepare('SELECT * FROM iptv_sources WHERE id = ?').get(req.params.id);
    if (!src) throw new HttpError(404, 'Bron niet gevonden.');
    const channels = await syncSource(src, { force: req.body?.force === true });
    guideLater(src.id);
    return { channels };
  });
  app.delete('/api/admin/iptv/:id', { preHandler: requireAdmin }, async (req) => {
    db.prepare('DELETE FROM iptv_sources WHERE id = ?').run(req.params.id);
    return { ok: true };
  });
}
