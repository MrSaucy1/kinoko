// Everything a linked server sends goes through here before it is stored or
// passed on. That server is run by somebody else, so nothing it says is taken
// at face value: every field has a type, a range and a maximum length, unknown
// fields are dropped, and pictures are only ever fetched from that server itself.
// Pure functions without database access, so the migration can use them too.

const AGES = [0, 6, 9, 12, 14, 16, 18];
export const LIMITS = { titles: 100_000, files: 400_000, tracks: 1_000_000, catalogBytes: 192 * 1024 * 1024, replyBytes: 2 * 1024 * 1024 };

/** Text: control characters out (line breaks stay), trimmed to `max`. Anything that is not a string becomes ''. */
export const text = (v, max = 200) => (typeof v === 'string' ? v.replace(/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029]+/g, ' ').slice(0, max).trim() : '');
const num = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);
const int = (v, min, max) => (Number.isSafeInteger(v) && v >= min && v <= max ? v : null);
const list = (v, max, fn) => (Array.isArray(v) ? v.slice(0, max).map(fn).filter((x) => x !== null && x !== '') : []);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const word = (v, max = 32) => (typeof v === 'string' && v.length <= max && /^[\w.,-]*$/.test(v) ? v : '');
const texts = (v, max, len) => list(v, max, (x) => text(x, len));

export const cleanImdb = (v) => (typeof v === 'string' && /^tt\d{5,10}$/.test(v) ? v : null);
export const cleanTrailer = (v) => (typeof v === 'string' && /^[\w-]{6,20}$/.test(v) ? v : null);

// Photos of actors are loaded by the viewer's browser, so only the film database's own address will do.
const photo = (v) => (typeof v === 'string' && v.length <= 300 && /^https:\/\/image\.tmdb\.org\/t\/p\/[\w/]+\.(?:jpe?g|png|webp)$/i.test(v) ? v : null);
export const cleanCast = (v) => list(v, 40, (c) => { const p = obj(c), name = text(p.name, 120); return name ? { name, role: text(p.role, 200), photo: photo(p.photo) } : null; });
export const cleanSeries = (v) => list(v, 10, (s) => { const p = obj(s), name = text(p.name, 120); return name && /^Q\d{1,12}$/.test(String(p.id)) ? { id: String(p.id), name } : null; });
export const cleanCollection = (v) => { const p = obj(v), id = int(p.id, 1, 1e12), name = text(p.name, 120); return id && name ? { id, name } : null; };

const IMAGE_PATH = /\/api\/(?:img\/t\/\d{1,12}\/(?:poster|backdrop)|img\/e\/\d{1,12}\/still|music\/cover\/(?:album|artist)\/\d{1,12})(?:\?v=[0-9a-f]{1,16})?$/;
/**
 * A picture of a linked server, stored as "peer:<id>:<path>". Only the path is kept, and only when it is
 * one of Kinoko's own picture addresses; the host always comes from the link itself.
 */
export function peerImage(peerId, v) {
  if (typeof v !== 'string' || v.length > 500 || !/^https?:\/\//.test(v)) return null;
  const m = IMAGE_PATH.exec(v);
  return m ? `peer:${Number(peerId)}:${m[0]}` : null;
}
export function parsePeerImage(source) {
  const m = /^peer:(\d+):(\/api\/.+)$/.exec(String(source));
  return m && IMAGE_PATH.exec(m[2])?.index === 0 ? { peerId: Number(m[1]), path: m[2] } : null;
}

const audioTrack = (a, i) => { const p = obj(a); return { index: int(p.index, 0, 200) ?? i, codec: word(p.codec), channels: int(p.channels, 1, 64) ?? 2, lang: word(p.lang, 8) || 'und', title: text(p.title, 100), default: p.default === true }; };
const subTrack = (s, i) => { const p = obj(s); return { index: int(p.index, 0, 200) ?? i, codec: word(p.codec), text: p.text === true, lang: word(p.lang, 8) || 'und', title: text(p.title, 100), forced: p.forced === true }; };
const videoInfo = (v) => { const p = obj(v), dv = obj(p.dv), profile = int(dv.profile, 0, 20); return { profile: text(p.profile, 40), level: int(p.level, 0, 1000) ?? 0, bits: int(p.bits, 0, 16) ?? 0, chroma: word(p.chroma, 4), transfer: word(p.transfer), start: num(p.start, -1e6, 1e6) ?? 0, interlaced: p.interlaced === true, ...(profile !== null && { dv: { profile, compat: int(dv.compat, 0, 20) ?? 0 } }) }; };
export const cleanStreams = (v) => ({ audio: list(obj(v).audio, 60, audioTrack), subs: list(obj(v).subs, 100, subTrack), ...(obj(v).video && { video: videoInfo(v.video) }) });

function cleanEpisode(v, peerId) {
  const p = obj(v), season = int(p.season, 0, 9999), episode = int(p.episode, 0, 99999);
  if (season === null || episode === null) return null;
  return { season, episode, name: text(p.name, 200), overview: text(p.overview, 4000), still: peerImage(peerId, p.still), air_date: /^\d{4}-\d{2}-\d{2}$/.test(String(p.air_date)) ? String(p.air_date) : null };
}
function cleanFile(v, kind, peerId) {
  const p = obj(v), id = int(p.id, 1, Number.MAX_SAFE_INTEGER);
  if (!id) return null;
  const episode = kind === 'show' ? cleanEpisode(p.episode, peerId) : null;
  if (kind === 'show' && !episode) return null;   // an episode file without its number has no place in a series
  return { id, episode, size: int(p.size, 0, 1e15) ?? 0, duration: num(p.duration, 0, 1e7) ?? 0, bitrate: int(p.bitrate, 0, 1e10) ?? 0, width: int(p.width, 0, 32768) ?? 0, height: int(p.height, 0, 32768) ?? 0,
    vcodec: word(p.vcodec), acodec: word(p.acodec), container: word(p.container), hdr: p.hdr ? 1 : 0, streams: cleanStreams(p.streams) };
}
/** One title out of a linked server's catalogue, or null when it cannot be used. */
export function cleanTitle(v, peerId) {
  const p = obj(v), title = text(p.title, 300);
  if (!title || (p.kind !== 'movie' && p.kind !== 'show')) return null;
  return {
    kind: p.kind, title, year: int(p.year, 1870, 2200), imdb_id: cleanImdb(p.imdb_id), tmdb_id: int(p.tmdb_id, 1, 1e12), overview: text(p.overview, 8000), tagline: text(p.tagline, 500),
    genres: texts(p.genres, 20, 60), cast: cleanCast(p.cast), directors: texts(p.directors, 20, 120), rating: num(p.rating, 0, 10), runtime: int(p.runtime, 0, 100_000), age: AGES.includes(p.age) ? p.age : null,
    poster: peerImage(peerId, p.poster), backdrop: peerImage(peerId, p.backdrop), trailer: cleanTrailer(p.trailer), tmdb_collection: cleanCollection(p.tmdb_collection), series: cleanSeries(p.series),
    files: list(p.files, LIMITS.files, (f) => cleanFile(f, p.kind, peerId)),
  };
}
/** One track out of a linked server's music catalogue, or null. */
export function cleanTrack(v, peerId) {
  const p = obj(v), id = int(p.id, 1, Number.MAX_SAFE_INTEGER), title = text(p.title, 300);
  if (!id || !title) return null;
  const g = Array.isArray(p.gain) ? p.gain : [], db = (x) => num(x, -100, 100);
  return { id, title, artist: text(p.artist, 200), albumArtist: text(p.albumArtist, 200), album: text(p.album, 300), year: int(p.year, 0, 9999), trackNo: int(p.trackNo, 0, 100_000) ?? 0, discNo: int(p.discNo, 0, 1000) || 1,
    duration: num(p.duration, 0, 1e7) ?? 0, codec: word(p.codec), container: word(p.container), bitrate: int(p.bitrate, 0, 1e10) ?? 0, sampleRate: int(p.sampleRate, 0, 1e7) ?? 0, explicit: p.explicit === true, size: int(p.size, 0, 1e15) ?? 0,
    gain: [db(g[0]), db(g[1]), db(g[2]), db(g[3])], genres: texts(p.genres, 6, 40), cover: peerImage(peerId, p.cover) };
}

// ---------------------------------------------------------------------------
// Playing: the addresses a linked server may hand out, and what we call their contents
// ---------------------------------------------------------------------------
const T = '[\\w-]{8,100}';
const MEDIA_PATHS = [
  ['stream', new RegExp(`^stream/${T}$`)], ['playlist', new RegExp(`^hls/${T}/index\\.m3u8$`)], ['segment', new RegExp(`^hls/${T}/(?:\\d{1,6}\\.(?:ts|m4s)|init\\.mp4)$`)],
  ['subs', new RegExp(`^subs/\\d{1,12}/${T}\\.vtt$`)], ['sheet', new RegExp(`^trickplay/${T}/\\d{1,3}\\.jpg$`)], ['music', new RegExp(`^music/stream/${T}$`)],
];
/** What kind of media a path (without "/api/") is, or null when it is not one we pass on. */
export function mediaKind(path) { for (const [kind, re] of MEDIA_PATHS) if (re.test(path)) return kind; return null; }
const QUERY = { download: /^1$/, q: /^(?:320|160|96)$/, f: /^(?:opus|aac)$/ };
/** Keeps the few query parameters media addresses use; everything else is dropped. */
export function mediaQuery(search) {
  const out = new URLSearchParams();
  for (const [k, v] of new URLSearchParams(search)) if (Object.hasOwn(QUERY, k) && QUERY[k].test(v)) out.set(k, v);
  return out.size ? `?${out}` : '';
}
/** "/api/stream/abc?x=1" → "stream/abc"; null when a linked server hands out anything else than a media address. */
export function mediaPath(v, kinds) {
  if (typeof v !== 'string' || v.length > 400 || !v.startsWith('/api/')) return null;
  const [path, search = ''] = v.slice(5).split('?');
  return kinds.includes(mediaKind(path)) ? path + mediaQuery(search) : null;
}

const STREAM_TYPES = new Set(['video/mp4', 'video/x-matroska', 'video/webm', 'video/x-msvideo', 'video/quicktime', 'video/mp2t',
  'audio/mpeg', 'audio/flac', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'audio/aiff', 'audio/x-ms-wma']);
/** A media type from the fixed list, or the neutral one. */
export const streamType = (v) => { const t = String(v || '').split(';')[0].trim().toLowerCase(); return STREAM_TYPES.has(t) ? t : 'application/octet-stream'; };

/** Only the playlists Kinoko makes itself: numbered segments next to the playlist, no other addresses. */
export function cleanPlaylist(body) {
  const lines = String(body).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U') return null;
  for (const l of lines) if (l.startsWith('#') ? !/^#EXT(?:M3U|INF:[\d.]+,|-X-(?:VERSION:\d+|TARGETDURATION:\d+|MEDIA-SEQUENCE:\d+|PLAYLIST-TYPE:VOD|INDEPENDENT-SEGMENTS|MAP:URI="init\.mp4"|ENDLIST))$/.test(l) : !/^\d{1,6}\.(?:ts|m4s)$/.test(l)) return null;
  return lines.join('\n') + '\n';
}

const span = (m) => { const p = obj(m), start = num(p.start, 0, 1e7), end = num(p.end, 0, 1e7); return start !== null && end !== null && end > start ? { start, end, source: word(p.source) } : null; };
export const cleanSubtitle = (v) => { const p = obj(v), path = mediaPath(p.url, ['subs']); return path ? { id: int(p.id, 1, Number.MAX_SAFE_INTEGER) ?? 0, lang: word(p.lang, 8) || 'und', label: text(p.label, 120), source: word(p.source), forced: p.forced === true, path } : null; };
/** How it is played and why. An older server says nothing about it; then these fields are left out. */
function cleanHow(p) {
  if (!['direct', 'remux', 'transcode'].includes(p.method)) return {};
  const v = obj(p.video);
  return {
    method: p.method, reason: text(p.reason, 400), reasons: list(p.reasons, 12, (x) => word(x)), audioIndex: int(p.audioIndex, 0, 200) ?? 0, burnSub: int(p.burnSub, 0, 200), forcedSub: int(p.forcedSub, 1, Number.MAX_SAFE_INTEGER),
    burnSubs: list(p.burnSubs, 100, (x) => { const s = obj(x), index = int(s.index, 0, 200); return index === null ? null : { index, lang: word(s.lang, 8) || 'und', title: text(s.title, 100), forced: s.forced === true }; }),
    video: { codec: word(v.codec), bits: int(v.bits, 0, 16) ?? 0, range: word(v.range, 8), height: int(v.height, 0, 32768) ?? 0, bitrate: int(v.bitrate, 0, 1e10) ?? 0, container: word(v.container) }, audioOut: word(p.audioOut),
    chapters: list(p.chapters, 300, (x) => { const c = obj(x), start = num(c.start, 0, 1e7), end = num(c.end, 0, 1e7); return start !== null && end !== null && end > start ? { start, end, title: text(c.title, 200) } : null; }),
  };
}
/** The answer to "play this file": known fields only, with media addresses as paths still to be relayed. */
export function cleanPlay(v) {
  const p = obj(v), mode = p.mode === 'hls' ? 'hls' : 'direct', path = mediaPath(p.url, [mode === 'hls' ? 'playlist' : 'stream']);
  if (!path) return null;
  const m = obj(p.markers), intro = span(m.intro), credits = span(m.credits), t = obj(p.trickplay);
  // The preview base ends in a slash; it is checked as if its first sheet were asked for.
  const sheets = typeof t.base === 'string' && t.base.endsWith('/') ? mediaPath(`${t.base}1.jpg`, ['sheet']) : null;
  const dims = ['interval', 'width', 'height', 'cols', 'rows', 'count', 'sheets'].map((k) => [k, int(t[k], 1, 1e6)]);
  return {
    mode, quality: ['original', '1080', '720', '480', '360'].includes(String(p.quality)) ? String(p.quality) : 'original', path, download: mediaPath(p.download, ['stream']),
    duration: num(p.duration, 0, 1e7) ?? 0, hdr: p.hdr === true, markers: { ...(intro && { intro }), ...(credits && { credits }) }, audio: cleanStreams({ audio: p.audio }).audio,
    subtitles: list(p.subtitles, 200, cleanSubtitle), ...cleanHow(p), ...(sheets && dims.every(([, n]) => n) && { trickplay: { ...Object.fromEntries(dims), path: sheets.slice(0, -5) } }),
  };
}
export const cleanSubSearch = (v) => ({ results: list(obj(v).results, 50, (r) => { const p = obj(r); return typeof p.url === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)*strem\.io\//.test(p.url) ? { id: text(String(p.id ?? ''), 60), lang: word(p.lang, 8) || 'und', label: text(p.label, 120), url: p.url.slice(0, 500) } : null; }) });

/** Reads a JSON answer, giving up as soon as it is larger than `max` bytes. */
export async function readJson(res, max = LIMITS.replyBytes) {
  const buf = await readBytes(res, max);
  if (!buf) return null;
  try { return JSON.parse(buf.toString('utf8')); } catch { return null; }
}
export async function readBytes(res, max) {
  if (!res.body || Number(res.headers.get('content-length')) > max) { res.body?.cancel().catch(() => {}); return null; }
  const parts = []; let size = 0;
  for await (const chunk of res.body) { size += chunk.length; if (size > max) return null; parts.push(chunk); }
  return Buffer.concat(parts);
}
