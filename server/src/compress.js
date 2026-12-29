// Smaller answers: JSON and the web interface's own text files go out
// compressed, and carry an ETag so an unchanged answer is not sent twice.
// Media, playlists, subtitles and images are never touched.
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

const brotli = promisify(zlib.brotliCompress), gzip = promisify(zlib.gzip);
const TEXT = /^(application\/(json|manifest\+json)|text\/(html|css|javascript|plain)|application\/javascript|image\/svg\+xml)\b/i;
const MIN = 1024;                     // below this it costs more than it saves
const MAX_STREAM = 4 * 1024 * 1024;   // static files larger than this are passed on as they are

/** The best encoding the client takes: 'br', 'gzip' or null. */
export function pickEncoding(header) {
  const accepts = new Map(String(header || '').toLowerCase().split(',').map((p) => { const [name, ...rest] = p.split(';').map((x) => x.trim()); const q = rest.find((x) => x.startsWith('q=')); return [name, q ? Number(q.slice(2)) : 1]; }));
  const ok = (n) => (accepts.has(n) ? accepts.get(n) > 0 : (accepts.get('*') || 0) > 0);
  return ok('br') ? 'br' : ok('gzip') ? 'gzip' : null;
}
const squeeze = (buf, enc, level) => (enc === 'br'
  ? brotli(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: level, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } })
  : gzip(buf, { level: Math.min(9, level + 1) }));

// Static files are few and rarely change: compress each version once, thoroughly, and remember it.
const files = new Map();
async function squeezeFile(key, buf, enc) {
  let hit = files.get(key);
  if (!hit) {
    if (files.size >= 60) files.delete(files.keys().next().value);
    files.set(key, hit = squeeze(buf, enc, 9));
    hit.catch(() => files.delete(key));
  }
  return hit;
}
async function readAll(stream) { const parts = []; for await (const d of stream) parts.push(d); return Buffer.concat(parts); }

/** onSend hook for the whole server. */
export async function compressReply(req, reply, payload) {
  if (payload === null || payload === undefined || req.method === 'HEAD') return payload;
  const type = String(reply.getHeader('content-type') || '');
  if (!TEXT.test(type) || reply.getHeader('content-encoding') || reply.getHeader('content-range') || reply.getHeader('content-disposition')) return payload;
  const status = reply.statusCode, isStream = typeof payload?.pipe === 'function';
  if (!isStream && typeof payload !== 'string' && !Buffer.isBuffer(payload)) return payload;
  if (status === 204 || status === 304) return payload;

  // Never for anything that says it must not be stored: those answers carry links and keys.
  const noStore = /no-store/i.test(String(reply.getHeader('cache-control') || ''));
  // A tag set by the route itself belongs to a file: the same bytes every time, so worth remembering compressed.
  const fileTag = reply.getHeader('etag');
  if (!isStream && status === 200 && req.method === 'GET' && !noStore) {
    const tag = fileTag || `W/"${crypto.createHash('sha1').update(payload).digest('base64url')}"`;
    reply.header('ETag', tag);
    // "no-cache" means: keep it, but ask every time whether it is still right.
    if (!reply.getHeader('cache-control')) reply.header('Cache-Control', 'private, no-cache');
    if (String(req.headers['if-none-match'] || '').split(',').some((x) => x.trim() === tag)) {
      reply.code(304).removeHeader('content-type'); reply.removeHeader('content-length');
      return '';
    }
  }

  const size = isStream ? Number(reply.getHeader('content-length')) : Buffer.byteLength(payload);
  if (isStream && !(size <= MAX_STREAM)) return payload;
  if (size < MIN || noStore) return payload;
  const vary = String(reply.getHeader('vary') || '');
  if (!/accept-encoding/i.test(vary)) reply.header('Vary', vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding');
  const enc = pickEncoding(req.headers['accept-encoding']);
  if (!enc) return payload;

  const raw = isStream ? await readAll(payload) : Buffer.from(payload);
  const out = fileTag ? await squeezeFile(`${enc} ${req.url.split('?')[0]} ${fileTag}`, raw, enc) : await squeeze(raw, enc, 4);
  reply.header('Content-Encoding', enc).header('Content-Length', out.length);
  return out;
}
