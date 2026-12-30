// Tickets: an unguessable, expiring address for one piece of media. Players,
// televisions and download managers cannot send headers, so the ticket in the
// URL is the credential. It is not a free pass: a ticket belongs to whoever it
// was given to, and every use asks again whether that session still exists and
// may still see the file. Signing out, removing an account or taking away a
// library therefore ends its links at once, running transfers included.
import { db, randomToken } from './db.js';
import { sessionUser, onAccessChange, accessChanged } from './auth.js';
import { scopeFor, canSeeFile, canSeeExtra, trackSql } from './access.js';

/** The owner of what is handed out: a signed-in session, a linked server, or a guest in a watch room. */
export const sessionOwner = (user) => ({ type: 'session', session: user.session, userId: user.id });
export const peerOwner = (peer) => ({ type: 'peer', peerId: peer.id, key: peer.in_key_hash });
export const guestOwner = (code, guest, hostId) => ({ type: 'guest', code, guest, userId: hostId });
/** Whose share of the server this uses. Guests count for the person who opened the room. */
export const ownerKey = (o) => (o.type === 'peer' ? `p:${o.peerId}` : `u:${o.userId}`);

let guestHost = () => null;
/** watch.js registers who opened a guest's room, or null when that guest may not (or no longer) watch `ref`. */
export const setGuestCheck = (fn) => { guestHost = fn; };

function peerMay(ref) {
  if (ref.kind === 'file') return !!db.prepare('SELECT 1 FROM files f JOIN libraries l ON l.id = f.library_id WHERE f.id = ? AND f.peer_id IS NULL AND l.shared = 1').get(ref.id);
  if (ref.kind === 'track') return !!db.prepare('SELECT 1 FROM tracks t JOIN libraries l ON l.id = t.library_id WHERE t.id = ? AND t.peer_id IS NULL AND l.shared = 1').get(ref.id);
  return false;
}
function userMay(user, ref) {
  const scope = scopeFor(user);
  if (ref.kind === 'file') { const f = db.prepare('SELECT * FROM files WHERE id = ?').get(ref.id); return !!f && canSeeFile(scope, f); }
  if (ref.kind === 'extra') { const x = db.prepare('SELECT * FROM extras WHERE id = ?').get(ref.id); return !!x && canSeeExtra(scope, x); }
  if (ref.kind === 'track') return !!db.prepare(`SELECT 1 FROM tracks t WHERE t.id = ? AND ${trackSql(scope)}`).get(ref.id);
  return false;
}
/**
 * May this owner have this right now? Returns null, or `{ user }`: the account whose limits apply
 * (the host for a guest, null for a linked server).
 */
export function allowed(owner, ref) {
  if (!owner || !ref) return null;
  if (owner.type === 'peer') {
    const p = db.prepare('SELECT in_key_hash FROM peers WHERE id = ?').get(owner.peerId);
    return p && p.in_key_hash && p.in_key_hash === owner.key && peerMay(ref) ? { user: null } : null;
  }
  const user = owner.type === 'guest' ? guestHost(owner, ref) : sessionUser(owner.session);
  return user && userMay(user, ref) ? { user } : null;
}

const tickets = new Map();     // ticket -> { owner, ref, expires, open, ... }
const byOwner = new Map();     // owner key -> Set(ticket), so one owner cannot fill the memory
const MAX_PER_OWNER = 20_000;

/**
 * `extra` may carry `relay` (a linked server's address), `original` (the untouched file), `list` (collects what was
 * issued) or `onEnd` (runs once when the ticket stops being valid, for what is kept elsewhere on its behalf).
 */
export function issueTicket(owner, ref, hours = 12, { list = null, ...extra } = {}) {
  if (!owner) throw new Error('ticket zonder eigenaar');
  const t = randomToken(24), key = ownerKey(owner);
  tickets.set(t, { ...extra, owner, ref, expires: Date.now() + hours * 3600_000, open: new Set() });
  if (!byOwner.has(key)) byOwner.set(key, new Set());
  const mine = byOwner.get(key); mine.add(t);
  if (mine.size > MAX_PER_OWNER) revokeTicket(mine.values().next().value);
  if (list) list.push(t);
  return t;
}
export function revokeTicket(t) {
  const e = tickets.get(t);
  if (!e) return;
  tickets.delete(t);
  const mine = byOwner.get(ownerKey(e.owner)); if (mine) { mine.delete(t); if (!mine.size) byOwner.delete(ownerKey(e.owner)); }
  for (const raw of e.open) raw.destroy();
  if (e.onEnd) e.onEnd();
}
/** The viewer is done with this ticket: ends it when something is kept on its behalf. */
export const finishTicket = (t) => { if (tickets.get(t)?.onEnd) revokeTicket(t); };
/** What a ticket stands for, when it is of this kind and its owner still has access. Adds `user` (see `allowed`). */
export function useTicket(t, kind, { relay = false } = {}) {
  const e = tickets.get(String(t));
  if (!e || e.expires <= Date.now() || (kind && e.ref.kind !== kind) || !!e.relay !== relay) return null;
  const ok = allowed(e.owner, e.ref);
  if (!ok) { revokeTicket(String(t)); return null; }
  return { ticket: String(t), entry: e, id: e.ref.id, owner: e.owner, user: ok.user };
}
/** Runs `fn` once, when the ticket is first used. */
export const onFirstUse = (t, fn) => { const e = tickets.get(t); if (e) e.pending = fn; };
/** Ties a running response to its ticket, so revoking the ticket also cuts the transfer. */
export function hold(use, reply) {
  const { entry } = use, { raw } = reply;
  if (entry.pending) { const fn = entry.pending; entry.pending = null; fn(); }
  entry.open.add(raw);
  raw.once('close', () => entry.open.delete(raw));
}
export const openTransfers = (list) => list.reduce((n, t) => n + (tickets.get(t)?.open.size || 0), 0);

function sweep() {
  const t = Date.now();
  // Unused tickets are checked when they are used; what runs now, here or on their behalf on a linked server, ends here.
  for (const [id, e] of tickets) if (e.expires < t || ((e.open.size || e.onEnd) && !allowed(e.owner, e.ref))) revokeTicket(id);
}
onAccessChange(sweep);
// Catches what has no event of its own: an idle session that ran out, a library no longer shared.
setInterval(accessChanged, 30_000).unref();
