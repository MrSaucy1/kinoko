import crypto from 'node:crypto';
import fs from 'node:fs';
import { db, now, randomToken, sha256, json, HttpError, settings } from './db.js';
import { dataPath } from './config.js';
import { newSecret, verifyCode, otpauthUrl, newRecoveryCodes, normalizeRecovery } from './totp.js';
import { audit, logAuthFailure, queryAudit, auditDays, ACTIONS } from './audit.js';

const AVATARS = ['violet', 'orchid', 'plum', 'lilac', 'grape', 'iris'];

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32);
  return `s1$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [, saltHex, hashHex] = stored.split('$');
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

export const userCount = () => db.prepare('SELECT COUNT(*) c FROM users').get().c;
export const needsSetup = () => userCount() === 0;

export function createUser({ name, password, role = 'user' }) {
  name = String(name || '').trim();
  if (name.length < 2 || name.length > 32) throw new HttpError(400, 'Naam moet 2 tot 32 tekens zijn.');
  if (String(password || '').length < 6) throw new HttpError(400, 'Wachtwoord moet minstens 6 tekens zijn.');
  if (db.prepare('SELECT 1 FROM users WHERE name = ?').get(name)) throw new HttpError(409, 'Die naam is al in gebruik.');
  const avatar = AVATARS[userCount() % AVATARS.length];
  const info = db.prepare('INSERT INTO users (name, pass, role, avatar, created_at) VALUES (?,?,?,?,?)')
    .run(name, hashPassword(password), role, avatar, now());
  return info.lastInsertRowid;
}

export function createSession(userId, device = '') {
  const token = randomToken(32);
  // Only a hash is kept: whoever reads the database (or a backup of it) cannot sign in with what is there.
  db.prepare('INSERT INTO sessions (token, user_id, device, created_at, last_seen) VALUES (?,?,?,?,?)')
    .run(sha256(token), userId, String(device).slice(0, 80), now(), now());
  return token;
}

export const mustSetup2fa = (u) => u.role === 'admin' && !u.totp_enabled && settings.get('require_2fa_admins', false) === true;
/** The address for links that are sent to others; empty when this server is only used at home. */
const shareUrl = () => (settings.get('remote_mode', 'lan') === 'lan' ? '' : String(settings.get('public_url', '') || '').replace(/\/+$/, ''));
export const publicUser = (u) => ({ id: u.id, shareUrl: shareUrl(), name: u.name, role: u.role, avatar: u.avatar, maxQuality: u.max_quality || '', twoFactor: !!u.totp_enabled, mustSetup2fa: mustSetup2fa(u),
  kids: u.role !== 'admin' && Number.isInteger(u.max_age), kidsHome: u.role !== 'admin' && Number.isInteger(u.max_age) && !!u.kids_home });

/** Checks the second factor: an authenticator code, or one of the recovery codes (which is then used up). */
export function checkSecondFactor(u, code) {
  const step = verifyCode(u.totp_secret, code, { after: u.totp_last });
  if (step) { db.prepare('UPDATE users SET totp_last = ? WHERE id = ?').run(step, u.id); return true; }
  const rec = normalizeRecovery(code);
  if (rec.length !== 8) return false;
  const left = json(u.recovery_codes, []), hash = sha256(rec);
  if (!left.includes(hash)) return false;
  db.prepare('UPDATE users SET recovery_codes = ? WHERE id = ?').run(JSON.stringify(left.filter((h) => h !== hash)), u.id);
  return true;
}

// Failed sign-ins are counted per client address and per account name. Small and in-memory on
// purpose: it only has to make online guessing impractical. A good sign-in clears what was counted
// for that name and nothing else, so signing in to one account does not buy tries on another.
const WINDOW = 5 * 60_000, PER_IP = 8, PER_NAME = 25, MAX_KEYS = 5000;
const byIp = new Map(), byName = new Map();   // key -> { at, count, names?: Map(name -> count) }
const nameKey = (name) => String(name || '').trim().toLowerCase().slice(0, 64);
/** An IPv6 user owns a whole /64, so that is what counts as one address. */
export function ipKey(ip) {
  const s = String(ip || '').toLowerCase().replace(/^::ffff:(?=\d+\.)/, '').split('%')[0];
  if (!s.includes(':')) return s;
  const [head, tail] = s.split('::'), h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// Where an account signed in before: the per-name limit does not lock its owner out there. Kept over a restart, as a
// hash only. There are few enough IPv4 addresses to try them all, so the key it takes is a file of its own: whoever
// has just the database or a backup cannot tell the addresses. Without the file everybody is simply unknown again.
const PLACE_DAYS = 90, PLACES = 50;
let placeKey = null;
function keyOfPlaces() {
  if (placeKey) return placeKey;
  const file = dataPath('login-places.key');
  try { const have = fs.readFileSync(file); if (have.length === 32) return (placeKey = have); } catch { /* the first time */ }
  placeKey = crypto.randomBytes(32);
  try { fs.writeFileSync(file, placeKey, { mode: 0o600 }); } catch (e) { console.warn('[inloggen] sleutelbestand:', e.message); }
  return placeKey;
}
const placeOf = (userId, ip) => crypto.createHmac('sha256', keyOfPlaces()).update(`${userId}|${ipKey(ip)}`).digest('base64url');
function isKnown(name, ip) {
  const u = db.prepare('SELECT id FROM users WHERE name = ?').get(name);
  return !!u && !!db.prepare('SELECT 1 FROM login_places WHERE user_id = ? AND place = ? AND seen_at > ?').get(u.id, placeOf(u.id, ip), now() - PLACE_DAYS * 86400);
}
function remember(userId, ip) {
  const place = placeOf(userId, ip);
  db.prepare('INSERT INTO login_places (user_id, place, seen_at) VALUES (?,?,?) ON CONFLICT(user_id, place) DO UPDATE SET seen_at = excluded.seen_at').run(userId, place, now());
  db.prepare('DELETE FROM login_places WHERE user_id = ? AND place NOT IN (SELECT place FROM login_places WHERE user_id = ? ORDER BY place = ? DESC, seen_at DESC LIMIT ?)').run(userId, userId, place, PLACES);
}
export const purgePlaces = () => db.prepare('DELETE FROM login_places WHERE seen_at <= ?').run(now() - PLACE_DAYS * 86400).changes;

const live = (map, key) => { const f = map.get(key); if (f && Date.now() - f.at >= WINDOW) { map.delete(key); return undefined; } return f; };
function throttle(ip, name = '') {
  const addr = ipKey(ip), n = nameKey(name);
  if ((live(byIp, addr)?.count || 0) >= PER_IP || (n && (live(byName, n)?.count || 0) >= PER_NAME && !isKnown(n, ip))) throw new HttpError(429, 'Te veel pogingen. Probeer het over een paar minuten opnieuw.');
}
function count(map, key) {
  if (!live(map, key)) {
    if (map.size >= MAX_KEYS) { for (const k of [...map.keys()]) live(map, k); if (map.size >= MAX_KEYS) map.delete(map.keys().next().value); }
    map.set(key, { at: Date.now(), count: 0, names: new Map() });
  }
  const f = map.get(key); f.count++; return f;
}
function failed(ip, name = '') {
  const n = nameKey(name), f = count(byIp, ipKey(ip));
  f.names.set(n, (f.names.get(n) || 0) + 1);
  if (n) count(byName, n);
}
function succeeded(ip, name, userId) {
  const addr = ipKey(ip), n = nameKey(name), f = live(byIp, addr);
  if (f) { f.count -= f.names.get(n) || 0; f.names.delete(n); if (f.count <= 0) byIp.delete(addr); }
  byName.delete(n);
  remember(userId, ip);
}

// Checked against when a name does not exist, so the answer takes as long as for one that does.
const NOBODY = hashPassword(randomToken(12));

export function login(name, password, device, ip, code = '') {
  try { throttle(ip, name); } catch (e) { logAuthFailure(ip, 'throttled'); throw e; }
  const u = db.prepare('SELECT * FROM users WHERE name = ?').get(String(name || '').trim());
  const good = verifyPassword(String(password || ''), u ? u.pass : NOBODY);
  if (!u || !good) {
    failed(ip, name); logAuthFailure(ip, 'password');
    audit('login.fail', { ip, detail: `Naam: ${String(name || '').trim().slice(0, 40)}` });
    throw new HttpError(401, 'Naam of wachtwoord klopt niet.');
  }
  if (u.totp_enabled) {
    // The password alone is not enough; the client asks for the code and sends both again.
    if (!String(code || '').trim()) return { totpRequired: true };
    if (!checkSecondFactor(u, code)) {
      failed(ip, name); logAuthFailure(ip, 'totp');
      audit('login.fail', { user: u, ip, detail: 'Verkeerde code bij tweestapsverificatie' });
      throw new HttpError(401, 'De code klopt niet. Probeer de volgende code uit je app.');
    }
  }
  succeeded(ip, name, u.id);
  audit('login.ok', { user: u, ip, detail: String(device || '').slice(0, 40) });
  return { token: createSession(u.id, device), user: publicUser(u) };
}

const sessionStmt = db.prepare('SELECT u.*, s.last_seen, s.token AS session, s.device AS device FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?');
const touchStmt = db.prepare('UPDATE sessions SET last_seen = ? WHERE token = ?');
const dropStmt = db.prepare('DELETE FROM sessions WHERE token = ?');

/** Seconds a session may stay unused before it stops working (setting `session_idle_days`). */
export function sessionIdleSeconds() {
  const days = Number(settings.get('session_idle_days', 90));
  return (days >= 1 && days <= 3650 ? days : 90) * 86400;
}

/** Removes every session that has been idle for too long. */
export const purgeSessions = () => db.prepare('DELETE FROM sessions WHERE last_seen < ?').run(now() - sessionIdleSeconds()).changes;

/** How a session is stored and referred to inside the server. */
export const sessionHash = (token) => sha256(String(token || ''));
/** What the client sees instead of the token: enough to tell sessions apart, useless for signing in. */
export const sessionId = (token) => sessionHash(token).slice(0, 12);

const watchers = [];
/** Called after anything that may take access away: signing out, a removed account, other permissions. */
export const onAccessChange = (fn) => watchers.push(fn);
export function accessChanged() { for (const fn of watchers) { try { fn(); } catch (e) { console.error('[toegang]', e.message); } } }

export function listSessions(userId, currentToken) {
  const current = sessionHash(currentToken);
  return db.prepare('SELECT token AS hash, device, created_at, last_seen FROM sessions WHERE user_id = ? ORDER BY last_seen DESC').all(userId)
    .filter((s) => now() - s.last_seen <= sessionIdleSeconds())
    .map((s) => ({ id: s.hash.slice(0, 12), device: s.device, created_at: s.created_at, last_seen: s.last_seen, current: s.hash === current }));
}

/** Signs out one of the user's own sessions; false when there is no such session. */
export function revokeSession(userId, id) {
  let n = 0;
  for (const s of db.prepare('SELECT token AS hash FROM sessions WHERE user_id = ?').all(userId)) if (s.hash.slice(0, 12) === id) n += dropStmt.run(s.hash).changes;
  if (n) accessChanged();
  return n > 0;
}

export function revokeOtherSessions(userId, keepToken) {
  const n = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(userId, sessionHash(keepToken)).changes;
  if (n) accessChanged();
  return n;
}

/** The user behind a stored session, or null when it ended. Does not count as use of the session. */
export function sessionUser(hash) {
  const u = hash ? sessionStmt.get(hash) : null;
  return u && now() - u.last_seen <= sessionIdleSeconds() ? u : null;
}

export function userFromToken(token) {
  if (!token) return null;
  const hash = sessionHash(token), u = sessionStmt.get(hash);
  if (!u) return null;
  if (now() - u.last_seen > sessionIdleSeconds()) { dropStmt.run(hash); return null; }
  if (now() - u.last_seen > 300) touchStmt.run(now(), hash);
  return u;
}

export function tokenFromRequest(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7);
  return null;
}

/** Fastify preHandler: any signed-in user. */
export async function requireUser(req) {
  const u = userFromToken(tokenFromRequest(req));
  if (!u) throw new HttpError(401, 'Niet ingelogd.');
  req.user = u;
}

/** Fastify preHandler: admins only. */
export async function requireAdmin(req) {
  await requireUser(req);
  if (req.user.role !== 'admin') throw new HttpError(403, 'Alleen voor beheerders.');
  if (mustSetup2fa(req.user)) throw new HttpError(403, 'Stel eerst tweestapsverificatie in voor je account (Voorkeuren → Tweestapsverificatie).');
}

export default async function routes(app) {
  app.get('/api/info', async () => ({
    name: settings.get('server_name'),
    id: settings.get('server_id'),
    version: (await import('./config.js')).config.version,
    needsSetup: needsSetup(),
    product: 'kinoko',
  }));

  app.post('/api/auth/login', async (req) => {
    const { name, password, device, code } = req.body || {};
    return login(name, password, device, req.ip, code);
  });

  app.post('/api/auth/logout', { preHandler: requireUser }, async (req) => {
    dropStmt.run(req.user.session);
    accessChanged();
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: requireUser }, async (req) => ({ user: publicUser(req.user) }));

  // Join with an account invite created by the admin.
  app.get('/api/auth/invite/:code', async (req) => {
    const inv = db.prepare('SELECT * FROM user_invites WHERE code = ?').get(req.params.code);
    return { valid: !!inv && !inv.used_by && inv.expires_at > now(), server: settings.get('server_name') };
  });
  app.post('/api/auth/register', async (req) => {
    const { code, name, password, device } = req.body || {};
    const inv = db.prepare('SELECT * FROM user_invites WHERE code = ?').get(String(code || ''));
    if (!inv || inv.used_by || inv.expires_at < now()) throw new HttpError(403, 'Deze uitnodiging is niet (meer) geldig.');
    const id = createUser({ name, password });
    db.prepare('UPDATE user_invites SET used_by = ? WHERE code = ?').run(id, inv.code);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    audit('user.create', { user: u, ip: req.ip, detail: 'Via uitnodiging' });
    return { token: createSession(id, device), user: publicUser(u) };
  });

  app.post('/api/auth/password', { preHandler: requireUser }, async (req) => {
    const { current, next } = req.body || {};
    throttle(req.ip, req.user.name);
    if (!verifyPassword(String(current || ''), req.user.pass)) { failed(req.ip, req.user.name); throw new HttpError(403, 'Huidig wachtwoord klopt niet.'); }
    if (String(next || '').length < 6) throw new HttpError(400, 'Wachtwoord moet minstens 6 tekens zijn.');
    db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(hashPassword(next), req.user.id);
    revokeOtherSessions(req.user.id, tokenFromRequest(req));
    audit('user.password', { user: req.user, ip: req.ip });
    return { ok: true };
  });

  // --- two-factor sign-in --------------------------------------------------
  app.post('/api/auth/2fa/setup', { preHandler: requireUser }, async (req) => {
    if (req.user.totp_enabled) throw new HttpError(400, 'Tweestapsverificatie staat al aan.');
    const secret = newSecret();
    db.prepare('UPDATE users SET totp_secret = ? WHERE id = ?').run(secret, req.user.id);
    // Shown once, to the account's own owner, so it can go into an authenticator app.
    return { secret, url: otpauthUrl(secret, req.user.name, settings.get('server_name') || 'Kinoko') };
  });
  app.post('/api/auth/2fa/enable', { preHandler: requireUser }, async (req) => {
    throttle(req.ip, req.user.name);
    if (req.user.totp_enabled) throw new HttpError(400, 'Tweestapsverificatie staat al aan.');
    const step = verifyCode(req.user.totp_secret, req.body?.code);
    if (!step) { failed(req.ip, req.user.name); throw new HttpError(400, 'De code klopt niet. Controleer de tijd op je telefoon en probeer het opnieuw.'); }
    const codes = newRecoveryCodes();
    db.prepare('UPDATE users SET totp_enabled = 1, totp_last = ?, recovery_codes = ? WHERE id = ?').run(step, JSON.stringify(codes.map((c) => sha256(normalizeRecovery(c)))), req.user.id);
    audit('2fa.enable', { user: req.user, ip: req.ip });
    return { ok: true, recoveryCodes: codes };
  });
  app.post('/api/auth/2fa/disable', { preHandler: requireUser }, async (req) => {
    throttle(req.ip, req.user.name);
    if (!req.user.totp_enabled) return { ok: true };
    if (req.user.role === 'admin' && settings.get('require_2fa_admins', false) === true) throw new HttpError(403, 'Tweestapsverificatie is verplicht voor beheerders.');
    const { password, code } = req.body || {};
    if (!verifyPassword(String(password || ''), req.user.pass) || !checkSecondFactor(req.user, code)) { failed(req.ip, req.user.name); logAuthFailure(req.ip, 'totp'); throw new HttpError(403, 'Wachtwoord of code klopt niet.'); }
    db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last = 0, recovery_codes = '[]' WHERE id = ?").run(req.user.id);
    audit('2fa.disable', { user: req.user, ip: req.ip });
    return { ok: true };
  });

  // --- admin: audit log ----------------------------------------------------
  app.get('/api/admin/audit', { preHandler: requireAdmin }, async (req) => ({
    entries: queryAudit({ action: String(req.query.action || ''), q: String(req.query.q || ''), before: req.query.before, limit: req.query.limit }),
    actions: Object.entries(ACTIONS).map(([id, label]) => ({ id, label })), days: auditDays(),
  }));
  app.put('/api/admin/audit', { preHandler: requireAdmin }, async (req) => {
    const n = Number(req.body?.days);
    if (!Number.isInteger(n) || n < 1 || n > 3650) throw new HttpError(400, 'Kies een aantal dagen tussen 1 en 3650.');
    settings.set('audit_days', n);
    audit('settings.change', { user: req.user, ip: req.ip, detail: `Bewaartermijn audit-log: ${n} dagen` });
    return { ok: true };
  });

  // --- own sessions ("Apparaten") -----------------------------------------
  app.get('/api/auth/sessions', { preHandler: requireUser }, async (req) => ({
    sessions: listSessions(req.user.id, tokenFromRequest(req)), idleDays: sessionIdleSeconds() / 86400,
  }));
  app.post('/api/auth/sessions/revoke-others', { preHandler: requireUser }, async (req) => ({
    ok: true, revoked: revokeOtherSessions(req.user.id, tokenFromRequest(req)),
  }));
  app.delete('/api/auth/sessions/:id', { preHandler: requireUser }, async (req) => {
    if (!revokeSession(req.user.id, String(req.params.id))) throw new HttpError(404, 'Dit apparaat is al uitgelogd.');
    return { ok: true };
  });

  // --- admin: users -------------------------------------------------------
  app.get('/api/admin/users', { preHandler: requireAdmin }, async () => ({
    users: db.prepare('SELECT id, name, role, avatar, created_at, max_quality AS maxQuality, totp_enabled, all_libraries, allow_peers, max_age, hide_unrated, kids_home FROM users ORDER BY id').all()
      .map(({ totp_enabled, all_libraries, allow_peers, max_age, hide_unrated, kids_home, ...u }) => ({ ...u, twoFactor: !!totp_enabled, allLibraries: !!all_libraries, allowPeers: !!allow_peers,
        maxAge: max_age, hideUnrated: !!hide_unrated, kidsHome: !!kids_home,
        libraries: db.prepare('SELECT library_id FROM library_access WHERE user_id = ?').all(u.id).map((r) => r.library_id) })),
    libraries: db.prepare('SELECT id, name, type FROM libraries ORDER BY id').all(),
    invites: db.prepare('SELECT code, expires_at FROM user_invites WHERE used_by IS NULL AND expires_at > ? ORDER BY created_at DESC').all(now()),
  }));
  app.post('/api/admin/users', { preHandler: requireAdmin }, async (req) => {
    const { name, password, role } = req.body || {};
    const id = createUser({ name, password, role: role === 'admin' ? 'admin' : 'user' });
    audit('user.create', { user: req.user, ip: req.ip, detail: `${String(name).trim()} (${role === 'admin' ? 'beheerder' : 'kijker'})` });
    return { id };
  });
  app.put('/api/admin/users/:id', { preHandler: requireAdmin }, async (req) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) throw new HttpError(404, 'Gebruiker niet gevonden.');
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const { maxQuality, allLibraries, allowPeers, libraries, reset2fa, maxAge, hideUnrated, kidsHome } = req.body || {};
    if (maxAge !== undefined) {
      if (maxAge !== null && ![0, 6, 9, 12, 14, 16, 18].includes(maxAge)) throw new HttpError(400, 'Kies een leeftijd uit de lijst.');
      db.prepare('UPDATE users SET max_age = ? WHERE id = ?').run(maxAge, id);
    }
    if (typeof hideUnrated === 'boolean') db.prepare('UPDATE users SET hide_unrated = ? WHERE id = ?').run(hideUnrated ? 1 : 0, id);
    if (typeof kidsHome === 'boolean') db.prepare('UPDATE users SET kids_home = ? WHERE id = ?').run(kidsHome ? 1 : 0, id);
    if (maxQuality !== undefined) {
      if (!['', '1080', '720', '480', '360'].includes(String(maxQuality))) throw new HttpError(400, 'Onbekende kwaliteit.');
      db.prepare('UPDATE users SET max_quality = ? WHERE id = ?').run(String(maxQuality), id);
    }
    if (typeof allLibraries === 'boolean') db.prepare('UPDATE users SET all_libraries = ? WHERE id = ?').run(allLibraries ? 1 : 0, id);
    if (typeof allowPeers === 'boolean') db.prepare('UPDATE users SET allow_peers = ? WHERE id = ?').run(allowPeers ? 1 : 0, id);
    if (Array.isArray(libraries)) {
      db.transaction(() => {
        db.prepare('DELETE FROM library_access WHERE user_id = ?').run(id);
        for (const lib of new Set(libraries.map(Number))) if (db.prepare('SELECT 1 FROM libraries WHERE id = ?').get(lib)) db.prepare('INSERT INTO library_access (user_id, library_id) VALUES (?,?)').run(id, lib);
      })();
    }
    if (reset2fa === true) {
      db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last = 0, recovery_codes = '[]' WHERE id = ?").run(id);
      audit('2fa.reset', { user: req.user, ip: req.ip, detail: target.name });
    }
    if (maxAge !== undefined || typeof hideUnrated === 'boolean' || maxQuality !== undefined || typeof allLibraries === 'boolean' || typeof allowPeers === 'boolean' || Array.isArray(libraries)) audit('user.update', { user: req.user, ip: req.ip, detail: `${target.name}: rechten of limiet aangepast` });
    accessChanged();
    return { ok: true };
  });
  app.delete('/api/admin/users/:id', { preHandler: requireAdmin }, async (req) => {
    const id = Number(req.params.id);
    if (id === req.user.id) throw new HttpError(400, 'Je kunt je eigen account niet verwijderen.');
    const gone = db.prepare('SELECT name FROM users WHERE id = ?').get(id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    if (gone) audit('user.delete', { user: req.user, ip: req.ip, detail: gone.name });
    accessChanged();
    return { ok: true };
  });
  app.post('/api/admin/users/invite', { preHandler: requireAdmin }, async () => {
    const code = randomToken(9);
    db.prepare('INSERT INTO user_invites (code, created_at, expires_at) VALUES (?,?,?)').run(code, now(), now() + 7 * 86400);
    return { code };
  });
  app.delete('/api/admin/users/invite/:code', { preHandler: requireAdmin }, async (req) => {
    db.prepare('DELETE FROM user_invites WHERE code = ?').run(req.params.code);
    return { ok: true };
  });
}
