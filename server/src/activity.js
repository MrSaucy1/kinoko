// What is being watched right now, for the admin dashboard: who, what, how
// (direct or transcode), on which device and how far. Plus the load on the box.
import os from 'node:os';
import fs from 'node:fs';
import { db, randomToken, HttpError } from './db.js';
import { requireAdmin } from './auth.js';
import { notifyUser } from './events.js';
import { run, which } from './ffmpeg.js';
import { audit } from './audit.js';
import { openTransfers } from './tickets.js';

const plays = new Map();          // id -> stream
const STALE = 5 * 60_000;         // no sign of life for this long: not watching any more
const FORGET = 48 * 3600_000;     // by now every link of a stream has expired
let stopper = () => {}, pulse = () => 0;
/** stream.js registers how to really cut a stream (close the transcode, revoke its links) and when its transcode was last asked for something. */
export const setStopper = (fn, lastUse) => { stopper = fn; if (lastUse) pulse = lastUse; };

/** One viewer: a signed-in device or a guest. A new film there replaces the previous one. */
const viewerKey = (o) => (o.type === 'session' ? `s:${o.session}` : o.type === 'guest' ? `g:${o.guest}` : null);
/** Ends what this device was watching, so its place is free before the next film asks for one. */
export function endPlays(owner) {
  const key = viewerKey(owner);
  if (key) for (const [id, p] of plays) if (p.viewer === key && !p.transfer) { stopper(p, false); plays.delete(id); }
}

/**
 * Called when a play response is handed out. `who` is { owner, name, user? }; one stream per device.
 * `transfer`: a download, or a link that was asked for without playing it; it appears once it is really used.
 */
export function trackPlay(who, file, play, tickets = [], { transfer = false } = {}) {
  if (!transfer) endPlays(who.owner);
  const t = db.prepare('SELECT title, kind FROM titles WHERE id = ?').get(file.title_id);
  const e = file.episode_id ? db.prepare('SELECT season, episode FROM episodes WHERE id = ?').get(file.episode_id) : null;
  const id = randomToken(9);
  plays.set(id, {
    id, viewer: viewerKey(who.owner), transfer, userId: who.user?.id || 0, user: who.name, session: who.owner.session?.slice(0, 12) || '', device: who.device ?? who.user?.device ?? '', titleId: file.title_id, episodeId: file.episode_id || 0,
    title: t ? t.title : '', episode: e ? `S${e.season} A${e.episode}` : (file.extraName || ''), mode: transfer ? 'download' : play.mode, method: transfer ? null : play.method || null, reason: transfer ? '' : play.reason || '', quality: play.quality, remote: !!file.peer_id,
    height: file.height, bitrate: file.bitrate, hlsId: play.sessionId || null, tickets, position: 0, duration: file.duration || 0,
    paused: false, startedAt: Date.now(), lastSeen: Date.now(),
  });
  return id;
}

/** Called on every progress report. */
export function touchPlay(user, titleId, episodeId, position, duration, paused) {
  for (const p of plays.values()) {
    if (p.viewer === `s:${user.session}` && !p.transfer && p.titleId === titleId && p.episodeId === (episodeId || 0)) {
      Object.assign(p, { position: Number(position) || 0, duration: Number(duration) || p.duration, paused: paused === true, lastSeen: Date.now() });
    }
  }
}

export function activeStreams() {
  const t = Date.now();
  for (const [id, p] of plays) {
    // Guests, linked servers and downloads report no progress; that data is still flowing says enough.
    p.lastSeen = Math.max(p.lastSeen, pulse(p), openTransfers(p.tickets) ? t : 0);
    if (t - p.lastSeen > FORGET) plays.delete(id);
  }
  // A quiet stream is only left out of the list: its links still work, and it is back as soon as one is used.
  return [...plays.values()].filter((p) => t - p.lastSeen <= (p.transfer ? 20_000 : STALE)).map(({ tickets, session, viewer, userId, hlsId, ...p }) => ({ ...p, transcoding: !!hlsId, idleSeconds: Math.round((t - p.lastSeen) / 1000) }));
}

export function stopStream(id, message) {
  const p = plays.get(id);
  if (!p) return false;
  stopper(p, true);
  plays.delete(id);
  // Only the device that was playing hears about it.
  if (p.userId && p.session && !p.transfer) notifyUser(p.userId, { t: 'stopped', titleId: p.titleId, message: message || 'De beheerder heeft deze stream gestopt.' }, { onlySession: p.session });
  return p;
}
/** The stream a transcode belongs to, if it was handed out as one. */
export const playOfHls = (hlsId) => [...plays.values()].find((p) => p.hlsId === hlsId)?.id || null;

// ---- load ---------------------------------------------------------------------
let lastCpu = null, cpuPercent = null;
function sampleCpu() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) { for (const v of Object.values(c.times)) total += v; idle += c.times.idle; }
  if (lastCpu && total > lastCpu.total) cpuPercent = Math.round(100 * (1 - (idle - lastCpu.idle) / (total - lastCpu.total)));
  lastCpu = { idle, total };
}
sampleCpu();
setInterval(sampleCpu, 3000).unref();

/** GPU use where the system tells us; null when it does not. */
async function gpuPercent() {
  try {
    for (const card of fs.readdirSync('/sys/class/drm').filter((n) => /^card\d+$/.test(n))) {
      const f = `/sys/class/drm/${card}/device/gpu_busy_percent`;   // AMD
      if (fs.existsSync(f)) return Number(fs.readFileSync(f, 'utf8').trim());
    }
  } catch { /* no drm */ }
  if (which('nvidia-smi')) {
    const r = await run('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], { timeout: 4000 });
    const n = Number(r.stdout.trim().split('\n')[0]);
    if (r.code === 0 && Number.isFinite(n)) return n;
  }
  return null;
}

const others = [];
/** Other modules that run conversions (music, live tv) show them here too: { list(), stop(id) }. */
export const addConversions = (o) => others.push(o);

export default async function routes(app) {
  app.get('/api/admin/activity', { preHandler: requireAdmin }, async () => {
    const { transcodeSessions, transcodeLimits } = await import('./stream.js');
    return {
      streams: activeStreams(), transcodes: [...transcodeSessions(), ...others.flatMap((o) => o.list())], limits: transcodeLimits(),
      system: { cpu: cpuPercent, cores: os.cpus().length, load: os.loadavg().map((n) => Math.round(n * 100) / 100), memUsed: os.totalmem() - os.freemem(), memTotal: os.totalmem(), gpu: await gpuPercent() },
    };
  });
  app.post('/api/admin/activity/:id/stop', { preHandler: requireAdmin }, async (req) => {
    const p = stopStream(String(req.params.id), String(req.body?.message || '').trim().slice(0, 200));
    if (!p) throw new HttpError(404, 'Deze stream loopt niet meer.');
    audit('stream.stop', { user: req.user, ip: req.ip, detail: `${p.user}: ${p.title}` });
    return { ok: true };
  });
  // Any single conversion, whoever or whatever started it.
  app.post('/api/admin/activity/transcodes/:id/stop', { preHandler: requireAdmin }, async (req) => {
    const { stopTranscode } = await import('./stream.js'), id = String(req.params.id);
    const name = stopTranscode(id) || others.map((o) => o.stop(id)).find(Boolean);
    if (!name) throw new HttpError(404, 'Deze omzetting loopt niet meer.');
    audit('stream.stop', { user: req.user, ip: req.ip, detail: `Omzetting: ${name}` });
    return { ok: true };
  });
}
