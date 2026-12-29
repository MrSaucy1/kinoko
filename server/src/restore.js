// Putting a database backup back. The running server never swaps its own
// database: a checked copy waits as restore-pending.db and takes the place of
// kinoko.db at the next start, before anything opens it. The old database is
// moved aside together with its -wal and -shm; leaving those behind would make
// SQLite replay the old changes over the backup.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { dataPath } from './config.js';

export const pendingFile = () => dataPath('restore-pending.db');
const TABLES = ['settings', 'users', 'sessions', 'libraries', 'titles', 'episodes', 'files', 'progress'];

/**
 * Is this file a usable Kinoko database? Returns { version, users, titles, server }
 * or throws an Error with a message meant for the admin.
 */
export function inspectBackup(file, maxVersion) {
  const head = Buffer.alloc(16);
  let fd; try { fd = fs.openSync(file, 'r'); } catch { throw new Error('Het bestand is niet te lezen.'); }
  try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
  if (head.toString('latin1') !== 'SQLite format 3\0') throw new Error('Dit is geen Kinoko-back-up (geen databasebestand).');
  let d;
  try {
    d = new Database(file, { fileMustExist: true });
    if (d.pragma('quick_check(1)', { simple: true }) !== 'ok') throw new Error('beschadigd');
    // A copy of a live kinoko.db is still in WAL mode; make it a single file before it is moved around.
    d.pragma('journal_mode = DELETE');
  } catch { try { d?.close(); } catch { /* not open */ } throw new Error('Deze back-up is beschadigd en kan niet worden teruggezet.'); }
  try {
    const have = new Set(d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    if (TABLES.some((t) => !have.has(t))) throw new Error('Dit is een database, maar niet van Kinoko.');
    const version = d.pragma('user_version', { simple: true });
    if (version > maxVersion) throw new Error(`Deze back-up komt van een nieuwere Kinoko (databaseversie ${version}, deze server kent tot en met ${maxVersion}). Werk Kinoko eerst bij.`);
    if (!d.prepare("SELECT 1 FROM users WHERE role = 'admin'").get()) throw new Error('In deze back-up staat geen beheerder; terugzetten zou je buitensluiten.');
    const name = d.prepare("SELECT value FROM settings WHERE key = 'server_name'").get();
    let server = ''; try { server = String(JSON.parse(name.value)); } catch { /* unnamed */ }
    return { version, server, users: d.prepare('SELECT COUNT(*) c FROM users').get().c, titles: d.prepare('SELECT COUNT(*) c FROM titles').get().c };
  } finally { d.close(); }
}

/** At startup: swaps a waiting backup in. Returns true when that happened. */
export function applyPendingRestore() {
  const pending = pendingFile(), live = dataPath('kinoko.db'), aside = dataPath('kinoko-voor-terugzetten.db');
  if (!fs.existsSync(pending)) {
    // Stopped halfway through a swap: the old database is still the only one there is.
    if (!fs.existsSync(live) && fs.existsSync(aside)) for (const x of ['', '-wal', '-shm']) if (fs.existsSync(aside + x)) fs.renameSync(aside + x, live + x);
    return false;
  }
  try { inspectBackup(pending, Infinity); } catch (e) {
    console.error(`[terugzetten] overgeslagen: ${e.message}`);
    fs.renameSync(pending, dataPath('restore-geweigerd.db'));
    return false;
  }
  // Only when the live database is still in place is it moved; after an interrupted swap it already was.
  if (fs.existsSync(live)) {
    for (const x of ['', '-wal', '-shm']) fs.rmSync(aside + x, { force: true });
    for (const x of ['-wal', '-shm', '']) if (fs.existsSync(live + x)) fs.renameSync(live + x, aside + x);
  }
  for (const x of ['-wal', '-shm']) fs.rmSync(live + x, { force: true });
  fs.renameSync(pending, live);
  return true;
}

/** Local time as YYYYMMDD-HHMMSS, the way backups are named. */
export function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}
/** A complete single-file copy; appears under its final name only when it is finished. */
export function copyDatabase(database, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.rmSync(tmp, { force: true });
  try {
    database.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    try { fs.chmodSync(tmp, 0o600); } catch { /* best effort */ }
    fs.renameSync(tmp, file);
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}
/** Before an existing installation gets a newer schema, its database is copied. */
export function copyBeforeMigration(database, target) {
  const from = database.pragma('user_version', { simple: true });
  // A new, empty installation has nothing to keep; version 0 with accounts in it predates migrations.
  if (from >= target || !database.prepare('SELECT 1 FROM users LIMIT 1').get()) return;
  const file = dataPath('backups', `kinoko-${stamp()}.db`);
  try {
    copyDatabase(database, file);
    // Up to version 9 sessions were stored as they are. They must not live on in a copy; putting one back signs everybody out anyway.
    if (from < 10) { const c = new Database(file); try { c.pragma('secure_delete = ON'); c.pragma('journal_mode = DELETE'); c.exec('DELETE FROM sessions; VACUUM'); } finally { c.close(); } }
  } catch (e) { console.error('[back-up] kopie vóór het bijwerken is mislukt:', e.message); }
}
