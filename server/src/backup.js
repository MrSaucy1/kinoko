// Database backups: a consistent copy made with VACUUM INTO, daily, keeping
// the last N, and putting one back (the swap itself is in restore.js). A backup holds everything in the database (accounts, password
// hashes, sessions), so listing and downloading is for admins only.
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { db, settings, now, HttpError, MIGRATIONS } from './db.js';
import { dataPath } from './config.js';
import { copyDatabase, inspectBackup, pendingFile, stamp } from './restore.js';
import { requireAdmin } from './auth.js';
import { audit } from './audit.js';

const NAME = /^kinoko-\d{8}-\d{6}\.db$/;
const dir = () => dataPath('backups');
const keep = () => { const n = Number(settings.get('backup_keep', 7)); return Number.isInteger(n) && n >= 1 && n <= 365 ? n : 7; };

export function listBackups() {
  let names = [];
  try { names = fs.readdirSync(dir()).filter((n) => NAME.test(n)); } catch { /* no directory yet */ }
  return names.sort().reverse().map((name) => {
    const st = fs.statSync(path.join(dir(), name));
    return { name, size: st.size, created_at: Math.floor(st.mtimeMs / 1000) };
  });
}

export function createBackup(date = new Date()) {
  const name = `kinoko-${stamp(date)}.db`, file = path.join(dir(), name);
  if (fs.existsSync(file)) return name;
  copyDatabase(db, file);
  settings.set('backup_last', now());
  // Keep the newest N; older ones are removed.
  for (const old of listBackups().slice(keep())) { try { fs.unlinkSync(path.join(dir(), old.name)); } catch { /* already gone */ } }
  return name;
}

// ---------------------------------------------------------------------------
// Putting one back
// ---------------------------------------------------------------------------
/** Will something start Kinoko again after it stops? systemd and containers do; "npm start" does not. */
export function restartsItself() {
  if (process.env.KINOKO_RESTART) return process.env.KINOKO_RESTART === 'auto';
  return !!process.env.INVOCATION_ID || fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv');
}
let restart = () => {};
/** index.js supplies the clean stop. */
export const setRestart = (fn) => { restart = fn; };

const MANUAL = 'Stop Kinoko nu en start het opnieuw; bij het starten wordt de back-up teruggezet. Wat je tot die tijd nog doet, gaat verloren.';
export function pendingRestore() {
  let st; try { st = fs.statSync(pendingFile()); } catch { return null; }
  return { size: st.size, since: Math.floor(st.mtimeMs / 1000), automatic: restartsItself(), message: restartsItself() ? 'Kinoko herstart om de back-up terug te zetten.' : MANUAL };
}

/** Checks `source` (moved or copied into place), saves the current state and has the server restart. */
function prepareRestore(source, { move = false, user, ip, label }) {
  const tmp = `${pendingFile()}.nieuw`;
  let info;
  try {
    if (!move) fs.copyFileSync(source, tmp); else if (source !== tmp) fs.renameSync(source, tmp);
    try { fs.chmodSync(tmp, 0o600); } catch { /* best effort */ }
    try { info = inspectBackup(tmp, MIGRATIONS.length); } catch (e) { throw new HttpError(400, e.message); }
    let safety; try { safety = createBackup(); } catch (e) { throw new HttpError(500, `Er is niets teruggezet: een kopie van de huidige stand maken lukte niet (${e.message}).`); }
    fs.renameSync(tmp, pendingFile());
    audit('backup.restore', { user, ip, detail: `${label}; huidige stand bewaard als ${safety}` });
    const automatic = restartsItself();
    // Give the answer time to arrive before the server goes down.
    if (automatic) setTimeout(() => restart(), 800).unref();
    return { ok: true, info, safety, restart: automatic ? 'automatic' : 'manual', message: automatic ? 'Kinoko herstart en zet de back-up terug. Log daarna opnieuw in.' : MANUAL };
  } finally { for (const x of ['', '-wal', '-shm', '-journal']) fs.rmSync(tmp + x, { force: true }); }
}

/** Called on a timer: makes a backup when the last one is a day old. */
export function backupIfDue() {
  if (settings.get('backup_daily', true) === false) return null;
  if (now() - Number(settings.get('backup_last', 0)) < 86400) return null;
  try { return createBackup(); } catch (e) { console.error('[backup] mislukt:', e.message); return null; }
}

export default async function routes(app) {
  app.get('/api/admin/backups', { preHandler: requireAdmin }, async () => ({
    backups: listBackups(), keep: keep(), daily: settings.get('backup_daily', true) !== false, last: settings.get('backup_last', 0),
    pending: pendingRestore(), restoredAt: settings.get('restored_at', 0),
  }));

  // An uploaded backup is streamed to disk; it can be far larger than the limit for ordinary requests.
  const MAX_UPLOAD = 8 * 1024 ** 3;
  app.addContentTypeParser('application/octet-stream', (req, payload, done) => done(null, payload));
  app.post('/api/admin/backups/restore', { preHandler: requireAdmin, bodyLimit: MAX_UPLOAD }, async (req) => {
    if (typeof req.body?.pipe !== 'function') {
      const name = String(req.body?.name || '');
      if (!NAME.test(name)) throw new HttpError(400, 'Kies een back-up uit de lijst of stuur een bestand mee.');
      const file = path.join(dir(), name);
      if (!fs.existsSync(file)) throw new HttpError(404, 'Deze back-up bestaat niet (meer).');
      return prepareRestore(file, { user: req.user, ip: req.ip, label: name });
    }
    const tmp = `${pendingFile()}.nieuw`;
    let size = 0;
    const limit = new Transform({ transform(chunk, enc, cb) { size += chunk.length; cb(size > MAX_UPLOAD ? new HttpError(413, 'Dit bestand is te groot.') : null, chunk); } });
    try { await pipeline(req.body, limit, fs.createWriteStream(tmp, { mode: 0o600 })); }
    catch (e) { fs.rmSync(tmp, { force: true }); throw e instanceof HttpError ? e : new HttpError(400, 'Het uploaden is afgebroken; er is niets veranderd.'); }
    return prepareRestore(tmp, { move: true, user: req.user, ip: req.ip, label: 'geüpload bestand' });
  });
  app.delete('/api/admin/backups/restore', { preHandler: requireAdmin }, async (req) => {
    if (!pendingRestore()) throw new HttpError(404, 'Er staat geen back-up klaar om terug te zetten.');
    fs.rmSync(pendingFile(), { force: true });
    audit('backup.restore', { user: req.user, ip: req.ip, detail: 'terugzetten geannuleerd' });
    return { ok: true };
  });
  app.post('/api/admin/backups', { preHandler: requireAdmin }, async (req) => {
    try { const name = createBackup(); audit('backup.create', { user: req.user, ip: req.ip, detail: name }); return { name }; } catch (e) { throw new HttpError(500, `Back-up maken is mislukt: ${e.message}`); }
  });
  app.put('/api/admin/backups', { preHandler: requireAdmin }, async (req) => {
    const b = req.body || {};
    if (b.keep !== undefined) {
      const n = Number(b.keep);
      if (!Number.isInteger(n) || n < 1 || n > 365) throw new HttpError(400, 'Kies een aantal tussen 1 en 365.');
      settings.set('backup_keep', n);
    }
    if (typeof b.daily === 'boolean') settings.set('backup_daily', b.daily);
    return { ok: true };
  });
  app.get('/api/admin/backups/:name', { preHandler: requireAdmin }, async (req, reply) => {
    const name = String(req.params.name);
    // The pattern allows no slashes or dots beyond the extension, so the name cannot leave the directory.
    if (!NAME.test(name)) throw new HttpError(400, 'Ongeldige naam.');
    const file = path.join(dir(), name);
    if (!fs.existsSync(file)) throw new HttpError(404, 'Deze back-up bestaat niet (meer).');
    audit('backup.download', { user: req.user, ip: req.ip, detail: name });
    return reply.header('Content-Type', 'application/octet-stream').header('Content-Disposition', `attachment; filename="${name}"`)
      .header('Content-Length', fs.statSync(file).size).header('Cache-Control', 'no-store').send(fs.createReadStream(file));
  });
  app.delete('/api/admin/backups/:name', { preHandler: requireAdmin }, async (req) => {
    const name = String(req.params.name);
    if (!NAME.test(name)) throw new HttpError(400, 'Ongeldige naam.');
    try { fs.unlinkSync(path.join(dir(), name)); } catch { throw new HttpError(404, 'Deze back-up bestaat niet (meer).'); }
    return { ok: true };
  });
}
