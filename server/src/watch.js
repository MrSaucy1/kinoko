// Watch Together: a room keeps one shared playback state; whoever presses
// play, pause or seeks moves everyone. Guests join through the invite link
// without needing an account on this server.
import crypto from 'node:crypto';
import { db, now, randomToken, HttpError, settings } from './db.js';
import { requireUser, userFromToken, tokenFromRequest, sessionUser, onAccessChange, accessChanged, ipKey } from './auth.js';
import { card } from './catalog.js';
import { openFile, applyLimit, limitFor, stripOriginal } from './stream.js';
import { trackPlay, endPlays } from './activity.js';
import { sessionOwner, guestOwner, setGuestCheck } from './tickets.js';
import { plain, plainPlay } from './plain.js';
import { sameOrigin } from './origin.js';
import { requireFile, requireTitle, canSeeFile, scopeFor } from './access.js';

const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** Names a room to the conversions its viewers share; the code itself would let a linked server in. */
const newShare = () => randomToken(15);
const newCode = () => Array.from({ length: 6 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');

// ---- guests ------------------------------------------------------------------
// A guest has no account, so nothing is known about who it is. Three rules keep that safe:
//  1. A guest never gets more than the person who opened the room: their libraries, age limit and quality.
//  2. A guest only watches; there is no download link.
//  3. Unless the host decides otherwise, guests are let in only when everybody with an account here may
//     see the film. Otherwise an account that is kept away from it could simply come back as a guest.
const accountOf = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
const playable = (room) => (room.fileId ? [room.fileId] : room.vote ? room.vote.options.map((o) => o.fileId) : []).map((id) => db.prepare('SELECT * FROM files WHERE id = ?').get(id)).filter(Boolean);
/** Why guests cannot come in now, or '' when they can. */
export function guestsBlocked(room) {
  if (settings.get('watch_guests', true) === false) return 'Gasten zijn op deze server uitgezet. Log in om mee te kijken.';
  const host = accountOf(room.hostId), files = playable(room);
  if (!host || !files.length || files.some((f) => !canSeeFile(scopeFor(host), f))) return 'Deze kijksessie is niet beschikbaar voor gasten.';
  if (room.guestsAllowed === true) return '';
  const off = 'Gasten staan uit voor deze kijksessie. Vraag de host om gasten toe te laten, of log in.';
  if (room.guestsAllowed === false) return off;
  const limited = db.prepare("SELECT * FROM users WHERE role != 'admin' AND (all_libraries = 0 OR max_age IS NOT NULL)").all().map(scopeFor);
  return files.some((f) => limited.some((s) => !canSeeFile(s, f))) ? off : '';
}
const GUESTS = 20, GUEST_WAIT = 5 * 60_000;
/**
 * How many guests take up a place. Whoever signed up but never connected is forgotten after a few minutes. Somebody
 * who was in and dropped out may come back with the same token, but does not keep others out in the meantime.
 */
function guestCount(room) {
  const here = new Set([...room.clients.values()].map((c) => c.token)), away = [];
  let n = 0;
  for (const [token, g] of room.guests) {
    if (here.has(token) || Date.now() - g.at < GUEST_WAIT) n++;
    else if (g.joined) away.push(token);
    else room.guests.delete(token);
  }
  for (const token of away.slice(0, -100)) room.guests.delete(token);
  return n;
}
setGuestCheck((owner, ref) => {
  const room = rooms.get(owner.code);
  return room && room.guests.has(owner.guest) && ref.kind === 'file' && ref.id === room.fileId && !guestsBlocked(room) ? accountOf(room.hostId) : null;
});
/** Sends away whoever may not (or no longer) be in the room. */
function screen(room) {
  const files = playable(room), closed = guestsBlocked(room);
  for (const [sock, c] of [...room.clients]) {
    const user = c.guest ? null : sessionUser(c.session);
    if (c.guest ? !closed : user && files.every((f) => canSeeFile(scopeFor(user), f))) continue;
    room.clients.delete(sock);
    try { sock.close(4003, 'forbidden'); } catch { /* closing */ }
  }
  if (!room.clients.size) room.emptySince = Date.now();
}
onAccessChange(() => {
  for (const [code, room] of rooms) {
    if (!accountOf(room.hostId)) { for (const sock of room.clients.keys()) { try { sock.close(4004, 'closed'); } catch { /* closing */ } } if (room.vote) clearTimeout(room.vote.timer); rooms.delete(code); continue; }
    const n = room.clients.size;
    screen(room);
    if (room.clients.size !== n) broadcast(room, { t: 'members', members: members(room) });
  }
});

// Guessing codes: after a number of wrong ones an address has to wait a minute.
const misses = new Map();
const MISS_LIMIT = 15, MISS_WINDOW = 60_000;
function lookup(req) {
  const key = ipKey(req.ip), t = Date.now();
  let m = misses.get(key);
  if (m && t - m.at >= MISS_WINDOW) { misses.delete(key); m = null; }
  if (m && m.count >= MISS_LIMIT) throw new HttpError(429, 'Te veel onbekende codes geprobeerd. Wacht een minuut en probeer het opnieuw.');
  const room = rooms.get(String(req.params.code || '').toUpperCase());
  if (room) return room;
  if (!m) { if (misses.size > 5000) misses.clear(); misses.set(key, m = { at: t, count: 0 }); }
  m.count++;
  throw new HttpError(404, 'Deze kijksessie bestaat niet (meer).');
}

function describe(room) {
  const t = room.titleId ? db.prepare('SELECT * FROM titles WHERE id = ?').get(room.titleId) : null;
  const e = room.episodeId ? db.prepare('SELECT * FROM episodes WHERE id = ?').get(room.episodeId) : null;
  return {
    code: room.code, host: room.hostName, server: settings.get('server_name'),
    title: t ? card(t) : null,
    episode: e ? { id: e.id, season: e.season, episode: e.episode, name: e.name || `Aflevering ${e.episode}` } : null,
    fileId: room.fileId, members: members(room), vote: voteState(room), guests: !guestsBlocked(room),
  };
}
const members = (room) => [...room.clients.values()].map((c) => ({ id: c.id, name: c.name, avatar: c.avatar, guest: c.guest }));

// ---- chat --------------------------------------------------------------------
// Messages live in memory with the room and are gone when it closes: a chat
// next to a film is not something to keep.
const HISTORY = 50;
/** A small token bucket per participant: `max` messages, refilled over `perMs`. */
export function allow(bucket, max, perMs, t = Date.now()) {
  const b = bucket;
  if (b.tokens === undefined) { b.tokens = max; b.at = t; }
  b.tokens = Math.min(max, b.tokens + ((t - b.at) / perMs) * max); b.at = t;
  if (b.tokens < 1) return false;
  b.tokens -= 1; return true;
}

// ---- Watch Night vote ----------------------------------------------------------
// A room can start without a film: everyone votes on the three rolled picks and
// the winner starts for all. Decided by a majority of who is there, or by the timer.
const VOTE_SECONDS = 90;
function voteState(room) {
  const v = room.vote;
  if (!v) return null;
  const counts = Object.fromEntries(v.options.map((o) => [o.id, 0]));
  for (const id of v.votes.values()) counts[id]++;
  return { options: v.options, counts, voted: v.votes.size, endsAt: v.endsAt, winner: v.winner || null };
}
export function pickWinner(options, votes, rnd = Math.random) {
  const counts = new Map(options.map((o) => [o.id, 0]));
  for (const id of votes.values()) counts.set(id, counts.get(id) + 1);
  const best = Math.max(...counts.values());
  const top = options.filter((o) => counts.get(o.id) === best);
  return top[Math.floor(rnd() * top.length)];
}
function finishVote(room) {
  const v = room.vote;
  if (!v || v.winner) return;
  clearTimeout(v.timer);
  const win = pickWinner(v.options, v.votes);
  v.winner = win.id;
  Object.assign(room, { fileId: win.fileId, titleId: win.id, episodeId: 0 });
  room.state = { playing: false, position: 0, at: Date.now() };
  screen(room);
  broadcast(room, { t: 'load', by: 'De stemming', byId: '', room: describe(room), state: currentState(room), winner: win.title });
}
function castVote(room, me, titleId) {
  const v = room.vote;
  if (!v || v.winner || !v.options.some((o) => o.id === titleId)) return;
  v.votes.set(me.id, titleId);
  const present = new Set([...room.clients.values()].map((c) => c.id));
  const counts = new Map();
  for (const [who, id] of v.votes) if (present.has(who)) counts.set(id, (counts.get(id) || 0) + 1);
  // More than half of the people in the room agree: no need to wait for the timer.
  if (present.size >= 2 && Math.max(...counts.values()) > present.size / 2) return finishVote(room);
  broadcast(room, { t: 'vote', vote: voteState(room) });
}

function currentState(room) {
  const s = room.state;
  // Report where playback is *now*, so late joiners land in sync.
  const position = s.playing ? s.position + (Date.now() - s.at) / 1000 : s.position;
  return { playing: s.playing, position, fileId: room.fileId, titleId: room.titleId, episodeId: room.episodeId };
}

function broadcast(room, msg, except = null) {
  const data = JSON.stringify({ ...msg, now: Date.now() });
  for (const [sock] of room.clients) { if (sock !== except && sock.readyState === 1) sock.send(data); }
}

function identify(room, req) {
  const user = userFromToken(tokenFromRequest(req) || req.query.token);
  if (user) return { id: `u${user.id}`, name: user.name, avatar: user.avatar, guest: false, session: user.session, user };
  const token = String(req.headers['x-guest'] || req.query.guest || ''), g = room.guests.get(token);
  if (g) g.at = Date.now();
  if (g) return { id: `g${g.n}`, name: g.name, avatar: 'lilac', guest: true, token };
  return null;
}

setInterval(() => {
  for (const [code, room] of rooms) if (!room.clients.size && Date.now() - room.emptySince > 30 * 60_000) { if (room.vote) clearTimeout(room.vote.timer); rooms.delete(code); } else guestCount(room);
}, 60_000).unref();

export default async function routes(app) {
  app.post('/api/watch', { preHandler: requireUser }, async (req) => {
    const { fileId, position = 0, guests } = plain(req.body, ['fileId', 'position']);
    const file = requireFile(req.user, fileId);
    let code; do { code = newCode(); } while (rooms.has(code));
    rooms.set(code, {
      code, hostName: req.user.name, hostId: req.user.id, guestsAllowed: typeof guests === 'boolean' ? guests : null, titleId: file.title_id, episodeId: file.episode_id || 0, fileId: file.id,
      state: { playing: false, position: Number(position) || 0, at: Date.now() },
      clients: new Map(), guests: new Map(), guestSeq: 0, emptySince: Date.now(), createdAt: now(), chat: [], share: newShare(),
    });
    return { code, path: `/w/${code}` };
  });

  // An account that may not see what the room plays is turned away, even with the code.
  const allowedIn = (room, user) => {
    if (!user) return;
    const file = room.fileId ? db.prepare('SELECT * FROM files WHERE id = ?').get(room.fileId) : null;
    // While voting: every option must be something this account may see.
    if (!file && room.vote && room.vote.options.some((o) => { const f = db.prepare('SELECT * FROM files WHERE id = ?').get(o.fileId); return f && !canSeeFile(scopeFor(user), f); })) throw new HttpError(403, 'Je account heeft geen toegang tot wat hier wordt gekeken.');
    if (file && !canSeeFile(scopeFor(user), file)) throw new HttpError(403, 'Je account heeft geen toegang tot wat hier wordt gekeken.');
  };
  // Watch Night together: a room that starts with a vote instead of a film.
  app.post('/api/watch/vote', { preHandler: requireUser }, async (req) => {
    const ids = [...new Set((Array.isArray(req.body?.titleIds) ? req.body.titleIds : []).map(Number))].slice(0, 3);
    if (ids.length < 2) throw new HttpError(400, 'Kies minstens twee films om over te stemmen.');
    const scope = scopeFor(req.user);
    const options = ids.map((id) => {
      requireTitle(req.user, id);
      const t = db.prepare("SELECT * FROM titles WHERE id = ? AND kind = 'movie'").get(id);
      if (!t) throw new HttpError(400, 'Stemmen kan alleen over films.');
      // Same choice as the detail page makes: the highest bitrate the host may see, local first on a tie.
      const file = db.prepare('SELECT * FROM files WHERE title_id = ?').all(id).filter((f) => canSeeFile(scope, f)).sort((a, b) => b.bitrate - a.bitrate || (a.peer_id ? 1 : 0) - (b.peer_id ? 1 : 0))[0];
      if (!file) throw new HttpError(404, 'Titel niet gevonden.');
      const c = card(t);
      return { id: t.id, title: c.title, year: c.year, poster: c.poster, backdrop: c.backdrop, fileId: file.id };
    });
    let code; do { code = newCode(); } while (rooms.has(code));
    const room = {
      code, hostName: req.user.name, hostId: req.user.id, guestsAllowed: typeof req.body?.guests === 'boolean' ? req.body.guests : null, titleId: 0, episodeId: 0, fileId: null,
      state: { playing: false, position: 0, at: Date.now() }, clients: new Map(), guests: new Map(), guestSeq: 0, emptySince: Date.now(), createdAt: now(), chat: [], share: newShare(),
      vote: { options, votes: new Map(), endsAt: Date.now() + VOTE_SECONDS * 1000, winner: null, timer: null },
    };
    room.vote.timer = setTimeout(() => finishVote(room), VOTE_SECONDS * 1000); room.vote.timer.unref();
    rooms.set(code, room);
    return { code, path: `/w/${code}` };
  });

  app.get('/api/watch/:code', async (req) => {
    const room = lookup(req), user = userFromToken(tokenFromRequest(req)), closed = !user && guestsBlocked(room);
    allowedIn(room, user);
    // Someone without an account who cannot come in learns that there is a room, not what it plays or who is there.
    if (closed) return { code: room.code, host: room.hostName, server: settings.get('server_name'), title: null, episode: null, fileId: null, members: [], vote: null, guests: false, message: closed };
    return describe(room);
  });

  // The host opens the room to guests, or closes it to them.
  app.put('/api/watch/:code', { preHandler: requireUser }, async (req) => {
    const room = lookup(req);
    if (room.hostId !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'Alleen wie de kijksessie begon kan dit aanpassen.');
    if (typeof req.body?.guests !== 'boolean') throw new HttpError(400, 'Kies of gasten mogen meekijken.');
    room.guestsAllowed = req.body.guests;
    accessChanged();
    const why = guestsBlocked(room);
    if (room.guestsAllowed && why) throw new HttpError(403, why);
    return { guests: !why };
  });

  app.post('/api/watch/:code/guest', async (req) => {
    const room = lookup(req), why = guestsBlocked(room);
    if (why) throw new HttpError(403, why);
    const name = String(req.body?.name || '').trim().slice(0, 24);
    if (name.length < 2) throw new HttpError(400, 'Vul een naam in van minstens 2 tekens.');
    if (guestCount(room) >= GUESTS) throw new HttpError(429, 'Deze kijksessie zit vol.');
    const token = randomToken(18);
    room.guests.set(token, { name, n: ++room.guestSeq, at: Date.now(), joined: false });
    return { guest: token, name };
  });

  // Members (guests included) get a stream for whatever the room is watching.
  app.post('/api/watch/:code/play', async (req) => {
    const room = lookup(req);
    const me = identify(room, req);
    if (!me) throw new HttpError(401, 'Doe eerst mee met de kijksessie.');
    if (me.guest) { const why = guestsBlocked(room); if (why) throw new HttpError(403, why); }
    allowedIn(room, me.user);
    if (!room.fileId) throw new HttpError(409, 'Er wordt nog gestemd over de film.');
    const file = db.prepare('SELECT * FROM files WHERE id = ?').get(room.fileId);
    if (!file) throw new HttpError(404, 'Deze versie bestaat niet meer.');
    // A guest watches under the limit of whoever opened the room.
    const lim = applyLimit(file, plainPlay(req.body), limitFor(me.user || accountOf(room.hostId)));
    const ctx = { owner: me.guest ? guestOwner(room.code, me.token, room.hostId) : sessionOwner(me.user), name: me.guest ? `${me.name} (gast van ${room.hostName})` : me.name, user: me.user, tickets: [], share: room.share };
    endPlays(ctx.owner);
    const play = await openFile(file, lim.body, ctx);
    trackPlay(ctx, file, play, ctx.tickets);
    if (me.guest) delete play.download;
    return { ...stripOriginal(play, lim.capped), room: describe(room), state: currentState(room) };
  });

  app.get('/api/watch/:code/ws', { websocket: true }, (socket, req) => {
    let room; try { room = sameOrigin(req) && lookup(req); } catch { room = null; }
    const me = room && identify(room, req);
    if (!me) { socket.close(4001, 'unauthorized'); return; }
    try { if (me.guest && guestsBlocked(room)) throw new Error('guests'); allowedIn(room, me.user); } catch { socket.close(4003, 'forbidden'); return; }
    room.clients.set(socket, me);
    if (me.guest) room.guests.get(me.token).joined = true;
    const limits = { chat: {}, react: {}, vote: {}, control: {} };
    socket.send(JSON.stringify({ t: 'hello', you: me.id, room: describe(room), state: currentState(room), chat: room.chat, now: Date.now() }));
    broadcast(room, { t: 'members', members: members(room), joined: me.name }, socket);

    socket.on('message', (raw) => {
      // Someone who was sent away has nothing to say any more, and an account is looked up again every
      // time: it may have been removed or limited since it joined.
      if (raw.length > 8000 || String(raw).length > 2000 || !room.clients.has(socket)) return;
      const user = me.guest ? null : sessionUser(me.session);
      if (!me.guest && !user) { room.clients.delete(socket); socket.close(4001, 'unauthorized'); return; }
      let m; try { m = JSON.parse(String(raw)); } catch { return; }
      if (!m || typeof m !== 'object') return;
      const pos = Math.max(0, Number(m.position) || 0);
      switch (m.t) {
        case 'play': case 'pause': case 'seek': {
          if (!room.fileId || !allow(limits.control, 60, 10_000)) return;   // still voting, or a flood
          const playing = m.t === 'seek' ? room.state.playing : m.t === 'play';
          room.state = { playing, position: pos, at: Date.now() };
          broadcast(room, { t: 'state', action: m.t, by: me.name, byId: me.id, state: currentState(room) });
          break;
        }
        case 'load': {
          // Switching episode/version is for account holders; guests follow.
          if (me.guest) return;
          const file = db.prepare('SELECT * FROM files WHERE id = ?').get(Number(m.fileId));
          if (!file || !canSeeFile(scopeFor(user), file)) return;
          // At the end of an episode every player asks for the next one. Whoever is late joins what is already
          // playing (byId is empty: nobody started anything) instead of stopping it for the others.
          const state = currentState(room);
          if (file.id === room.fileId && state.playing && !(file.duration > 0 && state.position >= file.duration)) {
            socket.send(JSON.stringify({ t: 'load', by: me.name, byId: '', room: describe(room), state, now: Date.now() }));
            break;
          }
          Object.assign(room, { fileId: file.id, titleId: file.title_id, episodeId: file.episode_id || 0 });
          room.state = { playing: false, position: 0, at: Date.now() };
          // Whoever may not see the new file leaves the room before it is announced.
          screen(room);
          broadcast(room, { t: 'load', by: me.name, byId: me.id, room: describe(room), state: currentState(room) });
          break;
        }
        case 'chat': {
          const text = String(m.text || '').trim().slice(0, 300);
          if (!text) break;
          // Five messages per ten seconds per person; the sender hears when they are over it.
          if (!allow(limits.chat, 5, 10_000)) { socket.send(JSON.stringify({ t: 'slow', what: 'chat' })); break; }
          const msg = { from: me.name, fromId: me.id, text, at: Date.now() };
          room.chat.push(msg); if (room.chat.length > HISTORY) room.chat.shift();
          broadcast(room, { t: 'chat', ...msg });
          break;
        }
        case 'react':
          if (typeof m.emoji === 'string' && m.emoji.length <= 8 && !/[<>&"'\s]/.test(m.emoji) && allow(limits.react, 10, 10_000)) broadcast(room, { t: 'react', from: me.name, fromId: me.id, emoji: m.emoji });
          break;
        case 'vote':
          if (allow(limits.vote, 10, 10_000)) castVote(room, me, Number(m.titleId));
          break;
        case 'ping':
          socket.send(JSON.stringify({ t: 'pong', c: m.c, now: Date.now() }));
          break;
        default:
      }
    });
    socket.on('close', () => {
      room.clients.delete(socket);
      if (me.guest && room.guests.has(me.token)) room.guests.get(me.token).at = Date.now();
      if (!room.clients.size) room.emptySince = Date.now();
      broadcast(room, { t: 'members', members: members(room), left: me.name });
    });
  });
}
