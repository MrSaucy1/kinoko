import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { config } from './config.js';
import { db, settings, sha256, closeDb, HttpError } from './db.js';
import authRoutes, { needsSetup, createUser, createSession, publicUser, requireAdmin, purgeSessions, purgePlaces, accessChanged } from './auth.js';
import { audit, purgeAudit } from './audit.js';
import libraryRoutes, { scanAll, scanState, setLibrariesChanged } from './library.js';
import eventRoutes from './events.js';
import backupRoutes, { backupIfDue, setRestart } from './backup.js';
import webhookRoutes from './webhooks.js';
import trickplayRoutes, { trickState } from './trickplay.js';
import listRoutes from './lists.js';
import wrappedRoutes from './wrapped.js';
import activityRoutes from './activity.js';
import requestRoutes from './requests.js';
import musicRoutes from './musicapi.js';
import musicExtraRoutes from './musicextra.js';
import castRoutes from './cast.js';
import archiveRoutes, { fetchIfDue as archiveIfDue } from './archive.js';
import dvrRoutes, { tick as dvrTick, resume as dvrResume, applyRules as dvrRules, stopAll as dvrStop } from './dvr.js';
import { watchLibraries, checkRoots, watchState, stopWatching } from './watcher.js';
import metadataRoutes, { metaState } from './metadata.js';
import streamRoutes, { cleanupTranscodes } from './stream.js';
import subtitleRoutes from './subtitles.js';
import markerRoutes, { markerState } from './markers.js';
import catalogRoutes from './catalog.js';
import watchRoutes from './watch.js';
import federationRoutes, { syncAllPeers, publicUrl } from './federation.js';
import iptvRoutes, { syncAllSources } from './iptv.js';
import remoteRoutes, { lanUrls } from './remote.js';
import { refusedPort } from './origin.js';
import { detectHardware, ffmpegAvailable } from './ffmpeg.js';
import { compressReply } from './compress.js';
import { mediaCors } from './cors.js';
import { guarded, every, after } from './guard.js';
import { securityHeaders, redactUrl } from './headers.js';

const require = createRequire(import.meta.url);
// Forwarded addresses are believed only from a proxy on this machine or the local network (Tailscale,
// cloudflared, a reverse proxy at home). Otherwise anyone could pick the address that ends up in the
// sign-in throttle and the fail2ban log. Override with KINOKO_TRUST_PROXY (comma separated, or "all").
const trustProxy = process.env.KINOKO_TRUST_PROXY === 'all' ? true : (process.env.KINOKO_TRUST_PROXY || 'loopback,linklocal,uniquelocal').split(',').map((s) => s.trim()).filter(Boolean);
const app = Fastify({ trustProxy, forceCloseConnections: true, bodyLimit: 2 * 1024 * 1024, logger: process.env.KINOKO_LOG ? { level: process.env.KINOKO_LOG, serializers: { req: (r) => ({ method: r.method, url: redactUrl(r.url), remoteAddress: r.ip }) } } : false });
securityHeaders(app);

app.setErrorHandler((err, req, reply) => {
  if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
  if (err.validation || err.statusCode === 400) return reply.code(400).send({ error: 'Ongeldig verzoek.' });
  if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
  console.error(`[fout] ${req.method} ${redactUrl(req.url)}`, err);
  return reply.code(500).send({ error: 'Er ging iets mis op de server.' });
});

app.addHook('onRequest', mediaCors);
app.addHook('onSend', compressReply);

await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

// ---- first-run setup ------------------------------------------------------
app.post('/api/setup', async (req) => {
  if (!needsSetup()) throw new HttpError(403, 'Deze server is al ingesteld.');
  const { name, password, serverName, device } = req.body || {};
  const id = createUser({ name, password, role: 'admin' });
  if (String(serverName || '').trim()) settings.set('server_name', String(serverName).trim().slice(0, 40));
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  return { token: createSession(id, typeof device === 'string' && device ? device : 'Web'), user: publicUser(u) };
});

app.get('/api/admin/settings', { preHandler: requireAdmin }, async (req) => ({
  serverName: settings.get('server_name'), publicUrl: publicUrl(), currentUrl: publicUrl(req), lan: lanUrls(), refusedPort: refusedPort(),
  onboarded: settings.get('onboarded', false), scanHours: settings.get('scan_hours', 6), version: config.version,
  ffmpeg: await ffmpegAvailable(), fingerprint: settings.get('fingerprint', true), sessionIdleDays: settings.get('session_idle_days', 90), require2faAdmins: settings.get('require_2fa_admins', false) === true, watchGuests: settings.get('watch_guests', true) !== false,
  counts: {
    movies: db.prepare("SELECT COUNT(*) c FROM titles WHERE kind = 'movie'").get().c,
    shows: db.prepare("SELECT COUNT(*) c FROM titles WHERE kind = 'show'").get().c,
    episodes: db.prepare('SELECT COUNT(*) c FROM episodes').get().c,
    files: db.prepare('SELECT COUNT(*) c FROM files WHERE peer_id IS NULL').get().c,
    remoteFiles: db.prepare('SELECT COUNT(*) c FROM files WHERE peer_id IS NOT NULL').get().c,
    size: db.prepare('SELECT COALESCE(SUM(size),0) c FROM files WHERE peer_id IS NULL').get().c,
    users: db.prepare('SELECT COUNT(*) c FROM users').get().c,
    collections: db.prepare('SELECT COUNT(*) c FROM collections').get().c,
    channels: db.prepare('SELECT COUNT(*) c FROM iptv_channels').get().c,
  },
  tasks: { scan: scanState, metadata: metaState, markers: markerState, trickplay: trickState }, watching: watchState,
}));
app.put('/api/admin/settings', { preHandler: requireAdmin }, async (req) => {
  const b = req.body || {};
  if (typeof b.serverName === 'string' && b.serverName.trim()) settings.set('server_name', b.serverName.trim().slice(0, 40));
  if (typeof b.onboarded === 'boolean') settings.set('onboarded', b.onboarded);
  if (Number(b.scanHours) >= 1 && Number(b.scanHours) <= 168) settings.set('scan_hours', Number(b.scanHours));
  if (typeof b.fingerprint === 'boolean') settings.set('fingerprint', b.fingerprint);
  if (Number.isInteger(Number(b.sessionIdleDays)) && Number(b.sessionIdleDays) >= 1 && Number(b.sessionIdleDays) <= 3650) settings.set('session_idle_days', Number(b.sessionIdleDays));
  if (typeof b.require2faAdmins === 'boolean') {
    if (b.require2faAdmins && !req.user.totp_enabled) throw new HttpError(400, 'Zet eerst tweestapsverificatie aan voor je eigen account; anders sluit je jezelf buiten.');
    settings.set('require_2fa_admins', b.require2faAdmins);
  }
  if (typeof b.watchGuests === 'boolean') { settings.set('watch_guests', b.watchGuests); accessChanged(); }
  const changed = Object.keys(b).filter((k) => ['serverName', 'scanHours', 'fingerprint', 'sessionIdleDays', 'require2faAdmins', 'watchGuests'].includes(k));
  if (changed.length) audit('settings.change', { user: req.user, ip: req.ip, detail: changed.join(', ') });
  return { ok: true };
});

for (const r of [authRoutes, libraryRoutes, metadataRoutes, streamRoutes, subtitleRoutes, markerRoutes, catalogRoutes, watchRoutes, federationRoutes, iptvRoutes, remoteRoutes, eventRoutes, backupRoutes, webhookRoutes, trickplayRoutes, listRoutes, wrappedRoutes, activityRoutes, requestRoutes, musicRoutes, musicExtraRoutes, dvrRoutes, archiveRoutes, castRoutes]) {
  await app.register(r);
}

// ---- web GUI --------------------------------------------------------------
const vendor = {
  '/vendor/hls.js': require.resolve('hls.js/dist/hls.min.js'),
  '/vendor/qrcode.js': require.resolve('qrcode-generator'),
};
for (const [url, file] of Object.entries(vendor)) {
  const body = fs.readFileSync(file), tag = `W/"${sha256(body).slice(0, 24)}"`;
  app.get(url, (req, reply) => reply.header('Content-Type', 'text/javascript; charset=utf-8').header('Cache-Control', 'public, max-age=86400').header('ETag', tag).send(body));
}
await app.register(fastifyStatic, { root: config.webDir, index: false, cacheControl: false, 
  // The typeface never changes under the same name; everything else is checked each time.
  setHeaders: (res, file) => res.setHeader('Cache-Control', file.endsWith('.woff2') ? 'public, max-age=31536000, immutable' : 'no-cache') });
const indexHtml = () => fs.readFileSync(path.join(config.webDir, 'index.html'), 'utf8');
app.setNotFoundHandler((req, reply) => {
  if (req.url.startsWith('/api/') || req.method !== 'GET') return reply.code(404).send({ error: 'Niet gevonden.' });
  // Single-page app: every other path (/w/CODE, /link/TOKEN, ...) boots the GUI.
  return reply.header('Content-Type', 'text/html; charset=utf-8').header('Cache-Control', 'no-cache').send(indexHtml());
});
app.get('/', (req, reply) => reply.header('Content-Type', 'text/html; charset=utf-8').header('Cache-Control', 'no-cache').send(indexHtml()));

// ---- background work ------------------------------------------------------
cleanupTranscodes();
await app.listen({ port: config.port, host: config.host });
console.log(`Kinoko ${config.version} luistert op poort ${config.port}`);
for (const u of lanUrls()) console.log(`  → ${u}`);

detectHardware().then((hw) => {
  const on = Object.entries(hw.backends).filter(([, b]) => b.available).map(([id]) => id);
  console.log(hw.ffmpeg ? `ffmpeg gevonden; hardware-acceleratie: ${on.join(', ') || 'geen (software)'}` : 'LET OP: ffmpeg niet gevonden — transcoderen en scannen van details staat uit.');
}).catch((e) => console.error('[ffmpeg]', e.message));

// Nothing here may take the server down: every/after log what goes wrong and carry on.
let lastScan = Date.now();
after(4000, 'scan', () => scanAll());
every(10 * 60_000, 'scan', () => {
  if (Date.now() - lastScan >= settings.get('scan_hours', 6) * 3600_000) { lastScan = Date.now(); return scanAll(); }
  return undefined;
});
after(20_000, 'koppeling', () => syncAllPeers());
every(30 * 60_000, 'koppeling', () => syncAllPeers());
// By the age of the list, not of the process: a server that is restarted every day still gets new channels.
after(90_000, 'iptv', () => syncAllSources({ hours: 12 }));
every(3600_000, 'iptv', () => syncAllSources({ hours: 12 }));
// New or removed files: scan about half a minute after the last change in a library folder.
const changed = guarded('scan', () => { lastScan = Date.now(); return scanAll(); });
const rewatch = guarded('mapbewaking', () => watchLibraries(changed));
rewatch(); setLibrariesChanged(rewatch);
const roots = guarded('mapbewaking', () => checkRoots(changed));
roots(); every(60_000, 'mapbewaking', roots);
after(60_000, 'back-up', () => backupIfDue());
every(3600_000, 'back-up', () => backupIfDue());
// Recordings: start what is due, and look at the guide for series now and then.
guarded('opnames', dvrResume)();
every(20_000, 'opnames', () => dvrTick());
every(30 * 60_000, 'opnames', () => dvrRules());
every(30 * 60_000, 'archief', () => archiveIfDue());
const purge = () => { purgeSessions(); purgePlaces(); purgeAudit(); };
guarded('opruimen', purge)();
every(6 * 3600_000, 'opruimen', purge);
// The last net: a promise somebody forgot to catch is a line in the log, not the end of everyone's film.
process.on('unhandledRejection', (e) => console.error('[onafgevangen]', e));

// Stopping: open streams are cut, and the database is written into one complete file and closed. A
// paused player or a slow disk may not hold that up, so after a few seconds it happens anyway.
let stopping = false;
const stop = async (code = 0) => {
  if (stopping) return;
  stopping = true;
  const finish = () => { try { closeDb(); } catch (e) { console.error('[stop]', e.message); } process.exit(code); };
  setTimeout(finish, 5000).unref();
  guarded('opnames', dvrStop)();
  try { cleanupTranscodes(); stopWatching(); await app.close(); } catch (e) { console.error('[stop]', e.message); }
  finish();
};
process.on('SIGTERM', () => stop());
process.on('SIGINT', () => stop());
// Ends with an error code on purpose: the service is set to restart only after a failure.
setRestart(() => stop(75));
