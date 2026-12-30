// Requests come as JSON, so a field that should be a number or a name can hold an object, even one that cannot be
// turned into either. Said at the door, that is a mistake of the client and not a fault of the server.
import { HttpError } from './db.js';

const loose = (v) => v !== null && typeof v === 'object';
/** The body of a request, once the fields in `keys` are single values (or absent). */
export function plain(body, keys) {
  if (!loose(body)) return {};
  for (const k of keys) if (loose(body[k])) throw new HttpError(400, `Ongeldige waarde voor "${k}".`);
  return body;
}
/** The same for a request to play something, with what the client says it can play. */
export function plainPlay(body) {
  const b = plain(body, ['fileId', 'trackId', 'quality', 'audio', 'position', 'burnSub']), caps = b.caps;
  if (loose(caps)) {
    plain(caps, ['audioChannels']);
    if (loose(caps.video)) for (const v of Object.values(caps.video)) plain(v, ['bits', 'level']);
  }
  return b;
}
