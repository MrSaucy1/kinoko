// Linked servers. One server creates an invite link; the other pastes it.
// After that each side can browse the other's shared libraries as if they
// were its own, and streams are relayed through the user's own server.
import { Readable } from 'node:stream';
import { db, now, json, randomToken, sha256, settings, HttpError } from './db.js';
import { requireAdmin, accessChanged } from './auth.js';
import { findOrCreateTitle, findOrCreateEpisode, pruneOrphans } from './library.js';
import { rebuildCollections } from './collections.js';
import { playLocal, setRemotePlayer, applyLimit, limitFor } from './stream.js';
import { audit } from './audit.js';
import { searchOnline, downloadOnline, setRemoteSubs, toVtt } from './subtitles.js';
import { imgUrl, setPeerPicture, sniff } from './metadata.js';
import { issueTicket, useTicket, hold, peerOwner } from './tickets.js';
import { plainPlay } from './plain.js';
import { trackPlay } from './activity.js';
import { httpUrl, isLoopbackUrl } from './outbound.js';
import { LIMITS, text, cleanTitle, cleanPlay, cleanSubtitle, cleanSubSearch, cleanPlaylist, mediaKind, mediaQuery, streamType, parsePeerImage, readJson, readBytes } from './peerdata.js';

export function publicUrl(req = null) {
  const set = String(settings.get('public_url', '') || '').replace(/\/+$/, '');
  if (set) return set;
  if (req) return `${req.protocol}://${req.headers.host}`;
  return '';
}

/**
 * A request to a linked server. A redirect is followed only to the same machine and port (or from http on
 * port 80 to https on 443); a linked server cannot send this one on to some other address or service.
 */
async function peerRequest(peer, path, opts = {}) {
  const { hostname, port } = new URL(peer.url);   // port is '' for the usual one of the protocol
  for (let hop = 0, at = peer.url + path; hop < 4; hop++) {
    const r = await fetch(at, { ...opts, redirect: 'manual' });
    const to = r.status >= 300 && r.status < 400 && r.status !== 304 && r.headers.get('location');
    if (!to) return r;
    await r.body?.cancel().catch(() => {});
    const u = new URL(to, at);
    if (u.hostname !== hostname || u.port !== port || !/^https?:$/.test(u.protocol) || (u.protocol === 'http:' && at.startsWith('https:'))) break;
    at = u.href;
  }
  throw new Error('redirect');
}

export async function peerFetch(peer, path, { method = 'GET', body = null, timeout = 30000, max = LIMITS.replyBytes } = {}) {
  let r, data;
  try {
    r = await peerRequest(peer, path, {
      method, signal: AbortSignal.timeout(timeout),
      headers: { Authorization: `Peer ${peer.out_key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    data = await readJson(r, max);
  } catch { throw new HttpError(502, `Server "${peer.name}" is niet bereikbaar.`); }
  if (!r.ok) throw new HttpError(r.status === 401 || r.status < 400 ? 502 : r.status, text(data?.error) || `Server "${peer.name}" gaf een fout (${r.status}).`);
  if (!data || typeof data !== 'object') throw new HttpError(502, `Server "${peer.name}" gaf een onbruikbaar antwoord.`);
  return data;
}
setPeerPicture(async (source, opts) => {
  const p = parsePeerImage(source), peer = p && db.prepare('SELECT * FROM peers WHERE id = ?').get(p.peerId);
  return peer ? peerRequest(peer, p.path, opts) : null;
});

export async function requirePeer(req) {
  const h = req.headers.authorization || '';
  const peer = h.startsWith('Peer ') ? db.prepare('SELECT * FROM peers WHERE in_key_hash = ?').get(sha256(h.slice(5))) : null;
  if (!peer) throw new HttpError(401, 'Onbekende of ingetrokken koppeling.');
  req.peer = peer;
}

// ---------------------------------------------------------------------------
// Playing a file that lives on a linked server
// ---------------------------------------------------------------------------
/**
 * The address on this server for media of a linked one. It carries a ticket of our own next to the linked
 * server's: only the viewer it was made for can use it, only while that viewer may see the title, and only for
 * this one address (a playlist or a set of preview sheets: for what is in the same folder).
 */
const scopeOf = (path) => { const p = path.split('?')[0]; return /^hls\/|\/$/.test(p) ? p.replace(/[^/]*$/, '') : p; };
const inScope = (scope, path) => (scope.endsWith('/') ? path.startsWith(scope) : path === scope);
export const relay = (peer, path, owner, ref, opts = {}) => `/api/peer/${peer.id}/${issueTicket(owner, ref, 48, { ...opts, relay: peer.id, scope: scopeOf(path) })}/${path}`;

// A conversion on a linked server takes up a place there. When its viewer is done, here or because the link was
// withdrawn, that server is told at once; the next film from there waits for it, so it finds the place free.
const closing = new Map();   // promise -> peer id
function release(peerId, path) {
  const peer = db.prepare('SELECT * FROM peers WHERE id = ?').get(peerId);
  if (!peer?.out_key) return;
  const job = peerFetch(peer, `/api/${path.replace(/\/index\.m3u8$/, '')}`, { method: 'DELETE', timeout: 5000 }).catch(() => {}).finally(() => closing.delete(job));
  closing.set(job, peerId);
}

export async function remotePlay(file, body, ctx) {
  const peer = db.prepare('SELECT * FROM peers WHERE id = ?').get(file.peer_id);
  if (!peer || !peer.out_key) throw new HttpError(502, 'De koppeling met deze server bestaat niet meer.');
  await Promise.all([...closing].filter(([, id]) => id === peer.id).map(([job]) => job));
  const r = cleanPlay(await peerFetch(peer, '/api/federation/play', { method: 'POST', body: { fileId: file.remote_id, quality: body.quality, audio: body.audio, caps: body.caps, avoid: body.avoid, burnSub: body.burnSub, position: body.position, relay: 2, share: ctx.share } }));
  if (!r) throw new HttpError(502, `Server "${peer.name}" gaf een onbruikbaar antwoord.`);
  const ref = { kind: 'file', id: file.id }, via = (path, opts) => relay(peer, path, ctx.owner, ref, { list: ctx.tickets, ...opts });
  const { path, download, trickplay, subtitles, ...rest } = r;
  const url = via(path, r.mode === 'direct' ? { original: true } : { onEnd: () => release(peer.id, path) });
  return {
    ...rest, fileId: file.id, url, ...(r.mode === 'hls' && { sessionId: ctx.tickets.at(-1) }), ...(download && { download: via(download, { original: true }) }),
    ...(trickplay && { trickplay: { ...trickplay, path: undefined, base: via(trickplay.path) } }),
    subtitles: subtitles.map(({ path: p, ...x }) => ({ ...x, url: via(p) })),
    via: peer.name,
  };
}
setRemotePlayer(remotePlay);
setRemoteSubs({
  async search(file, langs) {
    const peer = db.prepare('SELECT * FROM peers WHERE id = ?').get(file.peer_id);
    return cleanSubSearch(await peerFetch(peer, `/api/federation/files/${file.remote_id}/subtitles/search?langs=${encodeURIComponent(langs.join(','))}`));
  },
  async download(file, body, owner) {
    const peer = db.prepare('SELECT * FROM peers WHERE id = ?').get(file.peer_id);
    const r = cleanSubtitle((await peerFetch(peer, `/api/federation/files/${file.remote_id}/subtitles/download`, { method: 'POST', body })).subtitle);
    if (!r) throw new HttpError(502, `Server "${peer.name}" gaf een onbruikbaar antwoord.`);
    const { path, ...rest } = r;
    return { subtitle: { ...rest, url: relay(peer, path, owner, { kind: 'file', id: file.id }) } };
  },
});

// ---------------------------------------------------------------------------
// Catalogue exchange
// ---------------------------------------------------------------------------
function exportCatalog(base) {
  const abs = (p) => (p ? base + p : null);
  const files = db.prepare(`SELECT f.* FROM files f JOIN libraries l ON l.id = f.library_id WHERE f.peer_id IS NULL AND l.shared = 1 AND f.missing_since IS NULL`).all();
  const titles = new Map();
  for (const f of files) {
    if (!titles.has(f.title_id)) {
      const t = db.prepare('SELECT * FROM titles WHERE id = ?').get(f.title_id);
      titles.set(f.title_id, {
        kind: t.kind, title: t.title, year: t.year, imdb_id: t.imdb_id, tmdb_id: t.tmdb_id, overview: t.overview, tagline: t.tagline,
        genres: json(t.genres, []), cast: json(t.cast_json, []), directors: json(t.directors, []), rating: t.rating, runtime: t.runtime, age: t.age,
        poster: abs(imgUrl('t', t.id, 'poster', t.poster)), backdrop: abs(imgUrl('t', t.id, 'backdrop', t.backdrop)), trailer: t.trailer,
        tmdb_collection: json(t.tmdb_collection, null), series: json(t.series_json, []), files: [],
      });
    }
    let ep = null;
    if (f.episode_id) {
      const e = db.prepare('SELECT * FROM episodes WHERE id = ?').get(f.episode_id);
      ep = { season: e.season, episode: e.episode, name: e.name, overview: e.overview, still: abs(imgUrl('e', e.id, 'still', e.still)), air_date: e.air_date };
    }
    titles.get(f.title_id).files.push({
      id: f.id, episode: ep, size: f.size, duration: f.duration, bitrate: f.bitrate, width: f.width, height: f.height,
      vcodec: f.vcodec, acodec: f.acodec, container: f.container, hdr: f.hdr, streams: json(f.streams, {}),
    });
  }
  return [...titles.values()];
}

export const importCatalog = db.transaction((peer, titles) => {
  const seen = new Set();
  for (const raw of Array.isArray(titles) ? titles.slice(0, LIMITS.titles) : []) {
    const rt = cleanTitle(raw, peer.id);
    if (!rt || !rt.files.length) continue;
    if (seen.size > LIMITS.files) break;
    const t = findOrCreateTitle({ kind: rt.kind, title: rt.title, year: rt.year, imdb_id: rt.imdb_id });
    // What the admin corrected or matched by hand is not taken over from somebody else either.
    if (!t.meta_at && !t.match_pinned && t.locked === '[]') {
      const local = !!db.prepare('SELECT 1 FROM files WHERE title_id = ? AND peer_id IS NULL').get(t.id);
      // No local metadata yet: adopt what the other server already worked out.
      db.prepare(`UPDATE titles SET imdb_id = COALESCE(imdb_id, ?), tmdb_id = COALESCE(tmdb_id, ?), overview = ?, tagline = ?, genres = ?, cast_json = ?, directors = ?,
        rating = ?, runtime = ?, poster = ?, backdrop = ?, trailer = ?, tmdb_collection = ?, series_json = ?, meta_source = 'peer', meta_at = ?, age = COALESCE(age, ?) WHERE id = ?`)
        .run(rt.imdb_id && !db.prepare('SELECT 1 FROM titles WHERE kind = ? AND imdb_id = ? AND id != ?').get(rt.kind, rt.imdb_id, t.id) ? rt.imdb_id : null, rt.tmdb_id,
          rt.overview, rt.tagline, JSON.stringify(rt.genres), JSON.stringify(rt.cast), JSON.stringify(rt.directors),
          rt.rating, rt.runtime, rt.poster, rt.backdrop, rt.trailer, rt.tmdb_collection ? JSON.stringify(rt.tmdb_collection) : null, JSON.stringify(rt.series),
          // Titles we also hold locally keep meta_at empty so our own lookup still runs, and what a child may
          // see of our own files is never decided by another server.
          local ? null : now(), local ? null : rt.age, t.id);
    }
    for (const rf of rt.files) {
      let epId = null;
      if (rf.episode) {
        const e = findOrCreateEpisode(t.id, rf.episode.season, rf.episode.episode, rf.episode.name);
        epId = e.id;
        if (!e.overview && !e.still) db.prepare("UPDATE episodes SET name = CASE WHEN name = '' THEN ? ELSE name END, overview = ?, still = ?, air_date = ? WHERE id = ?")
          .run(rf.episode.name || '', rf.episode.overview || '', rf.episode.still, rf.episode.air_date, e.id);
        else if (!e.still && rf.episode.still && db.prepare("SELECT 1 FROM titles WHERE id = ? AND meta_source = 'peer'").get(t.id)) db.prepare('UPDATE episodes SET still = ? WHERE id = ?').run(rf.episode.still, e.id);
      }
      const cols = [t.id, epId, rf.size || 0, rf.duration || 0, rf.bitrate || 0, rf.width || 0, rf.height || 0, rf.vcodec || '', rf.acodec || '', rf.container || '', rf.hdr, JSON.stringify(rf.streams)];
      const prev = db.prepare('SELECT id FROM files WHERE peer_id = ? AND remote_id = ?').get(peer.id, rf.id);
      if (prev) db.prepare('UPDATE files SET title_id=?, episode_id=?, size=?, duration=?, bitrate=?, width=?, height=?, vcodec=?, acodec=?, container=?, hdr=?, streams=? WHERE id=?').run(...cols, prev.id);
      else db.prepare(`INSERT INTO files (peer_id, remote_id, path, title_id, episode_id, size, duration, bitrate, width, height, vcodec, acodec, container, hdr, streams, markers_done, added_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`).run(peer.id, rf.id, `peer:${peer.id}:${rf.id}`, ...cols, now());
      seen.add(rf.id);
    }
  }
  for (const f of db.prepare('SELECT id, remote_id FROM files WHERE peer_id = ?').all(peer.id)) if (!seen.has(f.remote_id)) db.prepare('DELETE FROM files WHERE id = ?').run(f.id);
  pruneOrphans();
  rebuildCollections();
  return seen.size;
});

const alsoSync = [];
/** Other catalogues (music) that travel along with a peer sync. */
export const onPeerSync = (fn) => alsoSync.push(fn);

export async function syncPeer(peer) {
  if (!peer.out_key) return 0;
  for (const fn of alsoSync) { try { await fn(peer); } catch (e) { if (!(e instanceof HttpError)) console.error('[sync]', e.message); } }
  try {
    const data = await peerFetch(peer, '/api/federation/catalog', { timeout: 120_000, max: LIMITS.catalogBytes });
    const n = importCatalog(peer, data.titles);
    db.prepare('UPDATE peers SET last_sync = ?, last_error = NULL, name = ? WHERE id = ?').run(now(), text(data.name, 60) || peer.name, peer.id);
    return n;
  } catch (e) {
    db.prepare('UPDATE peers SET last_error = ? WHERE id = ?').run(String(e.message || e), peer.id);
    throw e;
  }
}

export async function syncAllPeers() {
  for (const p of db.prepare('SELECT * FROM peers WHERE out_key IS NOT NULL').all()) { try { await syncPeer(p); } catch (e) { console.warn('[peer]', p.name, e.message); } }
}

/** Keys end up in a header, so they are held to the characters Kinoko itself uses. */
const validKey = (k) => typeof k === 'string' && /^[\w-]{24,200}$/.test(k);

/** Takes a link away. Its titles stay behind for a moment, so linking the same server again keeps everybody's progress. */
function dropPeer(id) {
  // Pictures that came through this link are let go; another server (or our own lookup) may fill them in again.
  const mine = `peer:${Number(id)}:%`;
  db.prepare("UPDATE titles SET poster = NULL, backdrop = NULL, meta_at = NULL WHERE meta_source = 'peer' AND (poster LIKE ? OR backdrop LIKE ?)").run(mine, mine);
  db.prepare('UPDATE episodes SET still = NULL WHERE still LIKE ?').run(mine);
  db.prepare('UPDATE albums SET cover = NULL, meta_at = NULL WHERE cover LIKE ?').run(mine);
  db.prepare('DELETE FROM peers WHERE id = ?').run(id); // files cascade
  accessChanged();
}
function removePeer(id) {
  dropPeer(id);
  pruneOrphans();
  rebuildCollections();
}

// ---------------------------------------------------------------------------
export default async function routes(app) {
  // ---- admin side ---------------------------------------------------------
  app.get('/api/admin/peers', { preHandler: requireAdmin }, async (req) => ({
    publicUrl: publicUrl(), guessedUrl: publicUrl(req),
    peers: db.prepare('SELECT id, name, url, last_sync, last_error, out_key IS NOT NULL AS receiving, in_key_hash IS NOT NULL AS sharing FROM peers ORDER BY name').all()
      .map((p) => ({ ...p, receiving: !!p.receiving, sharing: !!p.sharing, files: db.prepare('SELECT COUNT(*) c FROM files WHERE peer_id = ?').get(p.id).c })),
    invites: db.prepare('SELECT token, mutual, expires_at FROM peer_invites WHERE used = 0 AND expires_at > ?').all(now()).map((i) => ({ ...i, link: `${publicUrl(req)}/link/${i.token}` })),
  }));

  app.post('/api/admin/peers/invite', { preHandler: requireAdmin }, async (req) => {
    const token = randomToken(24);
    const mutual = req.body?.mutual !== false;
    db.prepare('INSERT INTO peer_invites (token, mutual, created_at, expires_at) VALUES (?,?,?,?)').run(token, mutual ? 1 : 0, now(), now() + 7 * 86400);
    return { link: `${publicUrl(req)}/link/${token}`, mutual };
  });
  app.delete('/api/admin/peers/invite/:token', { preHandler: requireAdmin }, async (req) => {
    db.prepare('DELETE FROM peer_invites WHERE token = ?').run(req.params.token);
    return { ok: true };
  });

  // Paste a link made on another server.
  app.post('/api/admin/peers/link', { preHandler: requireAdmin }, async (req) => {
    const m = /^(https?:\/\/[^\s]+?)\/link\/([A-Za-z0-9_-]{16,})\/?$/.exec(String(req.body?.link || '').trim());
    if (!m) throw new HttpError(400, 'Dit is geen geldige Kinoko-koppellink.');
    const url = httpUrl(m[1]), token = m[2];
    if (!url) throw new HttpError(400, 'Dit is geen geldige Kinoko-koppellink.');
    const info = await peerRequest({ url }, `/api/federation/invite/${token}`, { signal: AbortSignal.timeout(15000) }).then((r) => (r.ok ? readJson(r) : null)).catch(() => null);
    if (!info || typeof info !== 'object') throw new HttpError(502, 'Die server is niet bereikbaar of de link is verlopen.');
    if (info.id === settings.get('server_id')) throw new HttpError(400, 'Dit is een link van deze server zelf.');
    const mine = publicUrl(req);
    // If they want our libraries too, hand them a key to call us with.
    const keyForThem = info.mutual ? randomToken(32) : null;
    let res;
    try {
      const r = await peerRequest({ url }, '/api/federation/accept', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000),
        body: JSON.stringify({ token, name: settings.get('server_name'), id: settings.get('server_id'), url: mine, key: keyForThem }),
      });
      const data = await readJson(r);
      if (!r.ok) throw new HttpError(r.status < 400 ? 502 : r.status, text(data?.error) || 'Koppelen geweigerd.');
      if (!validKey(data?.key)) throw new HttpError(502, 'Koppelen is mislukt: de andere server gaf een onbruikbaar antwoord.');
      res = { name: text(data.name, 60) || 'Kinoko', key: data.key };
    } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(502, 'Koppelen is mislukt: de andere server reageerde niet.'); }
    for (const old of db.prepare('SELECT id FROM peers WHERE url = ?').all(url)) dropPeer(old.id);
    const ins = db.prepare('INSERT INTO peers (name, url, out_key, in_key_hash, created_at) VALUES (?,?,?,?,?)')
      .run(res.name, url, res.key, keyForThem ? sha256(keyForThem) : null, now());
    const peer = db.prepare('SELECT * FROM peers WHERE id = ?').get(ins.lastInsertRowid);
    audit('peer.link', { user: req.user, ip: req.ip, detail: `${res.name} (${url})` });
    let titles = 0; try { titles = await syncPeer(peer); } catch { /* shown as last_error in the list */ }
    return { ok: true, name: res.name, files: titles, mutual: !!info.mutual };
  });

  app.post('/api/admin/peers/:id/sync', { preHandler: requireAdmin }, async (req) => {
    const peer = db.prepare('SELECT * FROM peers WHERE id = ?').get(req.params.id);
    if (!peer) throw new HttpError(404, 'Koppeling niet gevonden.');
    return { files: await syncPeer(peer) };
  });
  app.delete('/api/admin/peers/:id', { preHandler: requireAdmin }, async (req) => {
    const peer = db.prepare('SELECT * FROM peers WHERE id = ?').get(req.params.id);
    if (peer?.out_key) peerFetch(peer, '/api/federation/unlink', { method: 'POST', timeout: 8000 }).catch(() => {});
    removePeer(req.params.id);
    if (peer) audit('peer.unlink', { user: req.user, ip: req.ip, detail: peer.name });
    return { ok: true };
  });

  // ---- server-to-server ---------------------------------------------------
  app.get('/api/federation/invite/:token', async (req) => {
    const inv = db.prepare('SELECT * FROM peer_invites WHERE token = ? AND used = 0 AND expires_at > ?').get(req.params.token, now());
    if (!inv) throw new HttpError(404, 'Deze koppellink is verlopen of al gebruikt.');
    return { name: settings.get('server_name'), id: settings.get('server_id'), mutual: !!inv.mutual };
  });

  app.post('/api/federation/accept', async (req) => {
    const { token, url, key } = req.body || {}, name = text(req.body?.name, 60) || 'Kinoko';
    const inv = db.prepare('SELECT * FROM peer_invites WHERE token = ? AND used = 0 AND expires_at > ?').get(String(token || ''), now());
    if (!inv) throw new HttpError(403, 'Deze koppellink is verlopen of al gebruikt.');
    const cleanUrl = httpUrl(url);
    if (!cleanUrl) throw new HttpError(400, 'De andere server gaf geen geldig adres door.');
    const wantBack = !!inv.mutual && validKey(key);
    // An address on the home network is fine (two servers in one house); one that leads back to this machine is not.
    if (wantBack && await isLoopbackUrl(cleanUrl)) throw new HttpError(400, 'Het adres van de server die wil koppelen werkt alleen op die computer zelf. Stel op die server eerst een adres in bij Toegang van buiten, of open het beheer daar via het netwerkadres.');
    const keyForThem = randomToken(32);
    db.prepare('UPDATE peer_invites SET used = 1 WHERE token = ?').run(inv.token);
    for (const old of db.prepare('SELECT id FROM peers WHERE url = ?').all(cleanUrl)) dropPeer(old.id);
    const ins = db.prepare('INSERT INTO peers (name, url, out_key, in_key_hash, created_at) VALUES (?,?,?,?,?)')
      .run(name, cleanUrl, wantBack ? key : null, sha256(keyForThem), now());
    audit('peer.link', { ip: req.ip, detail: `${name} (${cleanUrl}) via koppellink` });
    if (wantBack) {
      const peer = db.prepare('SELECT * FROM peers WHERE id = ?').get(ins.lastInsertRowid);
      setTimeout(() => syncPeer(peer).catch(() => {}), 3000);
    }
    return { name: settings.get('server_name'), id: settings.get('server_id'), key: keyForThem };
  });

  app.get('/api/federation/catalog', { preHandler: requirePeer }, async (req) => ({
    name: settings.get('server_name'), titles: exportCatalog(publicUrl(req)),
  }));

  const sharedFile = (id) => {
    const f = db.prepare('SELECT f.* FROM files f JOIN libraries l ON l.id = f.library_id WHERE f.id = ? AND f.peer_id IS NULL AND l.shared = 1').get(id);
    if (!f) throw new HttpError(404, 'Dit bestand wordt niet (meer) gedeeld.');
    return f;
  };
  app.post('/api/federation/play', { preHandler: requirePeer }, async (req) => {
    const body = plainPlay(req.body), file = sharedFile(Number(body.fileId));
    const ctx = { owner: peerOwner(req.peer), name: `${req.peer.name} (gekoppelde server)`, tickets: [] };
    const { quality, audio, caps, avoid, burnSub, position, relay: version, share } = body;
    // People who watch together over there may share one conversion here.
    if (typeof share === 'string' && /^[\w-]{12,64}$/.test(share)) ctx.share = `p${req.peer.id}:${share}`;
    // An older server cannot pass a remux on, so its viewers get what that version knows: the file itself or a conversion.
    const play = await playLocal(file, version >= 2 ? { quality, audio, caps, avoid, burnSub, position } : { quality, audio, caps: caps?.v ? { ...caps, v: undefined } : caps }, ctx);
    trackPlay(ctx, file, play, ctx.tickets, { transfer: play.mode === 'direct' });
    return play;
  });
  app.get('/api/federation/files/:id/subtitles/search', { preHandler: requirePeer }, async (req) => ({
    results: await searchOnline(sharedFile(req.params.id), String(req.query.langs || 'nl,en').split(',')),
  }));
  app.post('/api/federation/files/:id/subtitles/download', { preHandler: requirePeer }, async (req) => {
    const file = sharedFile(req.params.id);
    const sub = await downloadOnline(file, req.body || {});
    const row = db.prepare('SELECT id, lang, label, source FROM subtitles WHERE id = ?').get(sub.id);
    return { subtitle: { ...row, url: `/api/subs/${row.id}/${issueTicket(peerOwner(req.peer), { kind: 'file', id: file.id })}.vtt` } };
  });
  app.post('/api/federation/unlink', { preHandler: requirePeer }, async (req) => { removePeer(req.peer.id); return { ok: true }; });

  // ---- relay: our clients reach a linked server's streams through us ------
  // The linked server decides what bytes come back, so it does not get to decide what they are: the type
  // is ours, playlists and subtitles are rebuilt, and nothing is served that a browser would run.
  app.get('/api/peer/:id/:ticket/*', async (req, reply) => {
    const use = useTicket(req.params.ticket, null, { relay: true }), rest = req.params['*'], kind = mediaKind(rest);
    const peer = use && use.entry.relay === Number(req.params.id) && db.prepare('SELECT * FROM peers WHERE id = ?').get(use.entry.relay);
    if (!peer) throw new HttpError(403, 'Deze link is verlopen.');
    if (!kind) throw new HttpError(404, 'Niet gevonden.');
    if (!inScope(use.entry.scope, rest)) throw new HttpError(403, 'Deze link is niet voor dit bestand.');
    const query = mediaQuery(req.raw.url.split('?').slice(1).join('?')), download = kind === 'stream' && /[?&]download=1/.test(query);
    // A stream is the original by definition, whatever the link was handed out as.
    if (use.entry.original || kind === 'stream') {
      const file = db.prepare('SELECT * FROM files WHERE id = ?').get(use.id);
      if (!file || applyLimit(file, {}, limitFor(use.user)).capped || (download && use.owner.type === 'guest')) throw new HttpError(403, 'Het origineel is niet beschikbaar voor dit account.');
    }
    const ctl = new AbortController();
    reply.raw.once('close', () => ctl.abort());
    hold(use, reply);
    const range = /^bytes=\d*-\d*$/.test(req.headers.range || '') ? { Range: req.headers.range } : {};
    let r;
    try { r = await peerRequest(peer, `/api/${rest}${query}`, { headers: { 'Accept-Encoding': 'identity', ...range }, signal: ctl.signal }); }
    catch { throw new HttpError(502, `Server "${peer.name}" is niet bereikbaar.`); }
    reply.header('Content-Security-Policy', "sandbox; default-src 'none'; frame-ancestors 'none'").header('X-Content-Type-Options', 'nosniff');
    if (r.status !== 200 && r.status !== 206) {
      await r.body?.cancel().catch(() => {});
      const full = /^bytes \*\/\d+$/.exec(r.headers.get('content-range') || '');
      if (r.status === 416 && full) return reply.code(416).header('Content-Range', full[0]).send();
      throw new HttpError([403, 404, 503].includes(r.status) ? r.status : 502, `Server "${peer.name}" kon dit niet leveren (${r.status}).`);
    }
    const whole = async (max) => { const b = await readBytes(r, max).catch(() => null); if (!b) throw new HttpError(502, `Server "${peer.name}" gaf een onbruikbaar antwoord.`); return b; };
    if (kind === 'playlist') {
      const list = cleanPlaylist((await whole(4 * 1024 * 1024)).toString('utf8'));
      if (!list) throw new HttpError(502, `Server "${peer.name}" gaf een onbruikbaar antwoord.`);
      return reply.header('Content-Type', 'application/vnd.apple.mpegurl').header('Cache-Control', 'no-store').send(list);
    }
    if (kind === 'subs') return reply.header('Content-Type', 'text/vtt; charset=utf-8').header('Access-Control-Allow-Origin', '*').send(toVtt((await whole(8 * 1024 * 1024)).toString('utf8')));
    if (kind === 'sheet') {
      const buf = await whole(8 * 1024 * 1024);
      if (sniff(buf) !== 'image/jpeg') throw new HttpError(404, 'Niet gevonden.');
      return reply.header('Content-Type', 'image/jpeg').header('Cache-Control', 'private, max-age=86400').send(buf);
    }
    reply.code(r.status).header('Content-Type', kind === 'segment' ? (rest.endsWith('.ts') ? 'video/mp2t' : 'video/mp4') : streamType(r.headers.get('content-type')));
    for (const [h, re] of [['content-length', /^\d+$/], ['content-range', /^bytes \d+-\d+\/\d+$/], ['accept-ranges', /^bytes$/]]) { const v = r.headers.get(h); if (v && re.test(v)) reply.header(h, v); }
    if (kind === 'segment') reply.header('Cache-Control', 'no-store');
    if (download) { const name = /^attachment; filename\*=UTF-8''([\w%.!~*'()-]{1,600})$/.exec(r.headers.get('content-disposition') || ''); reply.header('Content-Disposition', name ? name[0] : 'attachment'); }
    return reply.send(r.body ? Readable.fromWeb(r.body) : '');
  });
}
