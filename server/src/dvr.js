// Recording live tv. The admin picks a programme from the guide (once, or
// every episode of a series); ffmpeg copies the channel's stream to a file for
// that time, and the result appears in the "Opnames" library.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { db, now, json, settings, HttpError } from './db.js';
import { config, dataPath } from './config.js';
import { requireAdmin } from './auth.js';
import { guide, inputArgs } from './iptv.js';
import { run } from './ffmpeg.js';
import { guarded } from './guard.js';
import { scanPath } from './library.js';
import { emit } from './webhooks.js';
import { audit } from './audit.js';

export const PAD_BEFORE = 60, PAD_AFTER = 180;       // start a minute early, run three minutes over
const MAX_LENGTH = 8 * 3600;
export const dvrDir = () => path.resolve(settings.get('dvr_dir', '') || dataPath('recordings'));
const limitBytes = () => Math.max(1, Number(settings.get('dvr_limit_gb', 50)) || 50) * 1024 ** 3;
// Room that has to stay free on the disk: to begin recording, and while it runs. The gap keeps a recording from stopping and starting all the time.
const GB = 1024 ** 3, FREE_START = GB, FREE_STOP = GB / 2;
const keepDays = () => Math.max(0, Number(settings.get('dvr_keep_days', 0)) || 0);

/** A file name that is safe on every file system and still readable. */
export function fileName(title, startAt) {
  const d = new Date(startAt * 1000), p = (n) => String(n).padStart(2, '0');
  const clean = String(title).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/^\.+/, '').trim().slice(0, 80) || 'Opname';
  return `${clean} - ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.mkv`;
}

/** Folder and file name of one recording. The number in front keeps recordings with the same title and time apart. */
const recordingName = (rec) => `Opname ${rec.id} - ${path.basename(fileName(rec.title, rec.start_at), '.mkv')}`;
const esc = (s) => String(s || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
/** Tells the scanner what this is, so every broadcast is a title of its own and no film database is asked about it. */
function sidecar(rec) {
  const at = new Date(rec.start_at * 1000), time = at.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<movie>\n  <kinoko>local</kinoko>\n  <title>${esc(rec.title)} · ${at.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })} ${time}</title>\n  <year>${at.getFullYear()}</year>\n  <plot>Opgenomen van ${esc(rec.channel_name)} op ${at.toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} om ${time}.</plot>\n</movie>\n`;
}

/** The library the recordings show up in; made the first time something is recorded. */
function ensureLibrary() {
  const dir = dvrDir();
  fs.mkdirSync(dir, { recursive: true });
  const have = db.prepare('SELECT id, paths FROM libraries').all().find((l) => json(l.paths, []).includes(dir));
  if (!have) db.prepare("INSERT INTO libraries (name, type, paths, shared, created_at) VALUES ('Opnames', 'movies', ?, 0, ?)").run(JSON.stringify([dir]), now());
  return dir;
}

/** Bytes in use by recordings: what is finished, and what the ones that are running have written so far. */
export function usage() {
  return db.prepare("SELECT COALESCE(SUM(size), 0) n FROM recordings WHERE status = 'done' AND path IS NOT NULL").get().n
    + db.prepare("SELECT * FROM recordings WHERE status = 'recording'").all().reduce((n, r) => n + partsOf(r).reduce((m, p) => m + p.size, 0), 0);
}
/** Free bytes on the disk that holds `dir` (or the folder it will be made in); null when the system does not say. */
function freeSpace(dir) {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    try { const st = fs.statfsSync(at); return st.blocks > 0 ? st.bavail * st.bsize : null; } catch { if (at === path.dirname(at)) return null; }
  }
}
const amount = (n) => (n >= GB ? `${(n / GB).toFixed(1).replace('.', ',')} GB` : `${Math.round(n / 1024 ** 2)} MB`);
const RESUMES = ' De opname gaat verder zodra er ruimte is.';
/** Why there is no room to record into `dir`, or '' when there is. */
function noRoom(dir, need) {
  const free = freeSpace(dir);
  if (free !== null && free < need) return `Te weinig schijfruimte voor opnames: nog ${amount(free)} vrij.${RESUMES}`;
  if (usage() >= limitBytes()) return `De opslaglimiet van ${amount(limitBytes())} is bereikt.${RESUMES}`;
  return '';
}
/** Removes a recording from the disk, with the folder that was made for it. */
function removeFiles(file) {
  if (!file) return;
  try { fs.unlinkSync(file); } catch { /* already gone */ }
  const dir = path.dirname(file);
  if (path.basename(dir) !== path.basename(file, '.mkv')) return;   // older recordings lie loose in the main folder
  try { for (const n of fs.readdirSync(dir)) if (n === 'movie.nfo' || /^deel \d+\.mkv$/.test(n)) fs.unlinkSync(path.join(dir, n)); fs.rmdirSync(dir); } catch { /* something else in there: leave it */ }
}
/** Makes room: recordings past their keep time go, then the oldest until the limit fits, but not `spare`. Returns how many were removed. */
export function cleanup(extra = 0, spare = 0) {
  let removed = 0;
  const drop = (r) => { removeFiles(r.path); db.prepare('DELETE FROM recordings WHERE id = ?').run(r.id); removed++; };
  const days = keepDays();
  if (days > 0) for (const r of db.prepare("SELECT * FROM recordings WHERE status = 'done' AND end_at < ?").all(now() - days * 86400)) drop(r);
  const limit = limitBytes();
  for (const r of db.prepare("SELECT * FROM recordings WHERE status = 'done' ORDER BY end_at").all()) { if (usage() + extra <= limit) break; if (r.id !== spare) drop(r); }
  if (removed) scanPath(dvrDir());
  return removed;
}

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------
export function schedule({ userId = null, channelId, title, start, end, ruleId = null }) {
  const ch = db.prepare('SELECT id, name FROM iptv_channels WHERE id = ?').get(Number(channelId));
  if (!ch) throw new HttpError(404, 'Zender niet gevonden.');
  const s = Math.trunc(Number(start)), e = Math.trunc(Number(end));
  const name = String(title || '').trim().slice(0, 200);
  if (!name) throw new HttpError(400, 'Geef de opname een titel.');
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) throw new HttpError(400, 'De eindtijd moet na de begintijd liggen.');
  if (e <= now()) throw new HttpError(400, 'Dit programma is al afgelopen.');
  if (e - s > MAX_LENGTH) throw new HttpError(400, 'Een opname kan hooguit acht uur duren.');
  if (db.prepare("SELECT 1 FROM recordings WHERE channel_id = ? AND start_at = ? AND status IN ('scheduled','recording','done')").get(ch.id, s)) throw new HttpError(409, 'Dit programma staat al ingepland.');
  return Number(db.prepare('INSERT INTO recordings (user_id, channel_id, rule_id, channel_name, title, start_at, end_at, created_at) VALUES (?,?,?,?,?,?,?,?)').run(userId, ch.id, ruleId, ch.name, name, s, e, now()).lastInsertRowid);
}

/** Series rules: every programme on the rule's channel whose title contains the text gets scheduled. */
export async function applyRules(fetchGuide = guide) {
  let added = 0;
  for (const rule of db.prepare('SELECT * FROM record_rules').all()) {
    const needle = rule.match.toLowerCase();
    let programs = []; try { programs = await fetchGuide(rule.channel_id, 40); } catch (e) { console.warn('[opnames] gids:', e.message); }
    for (const p of programs) {
      if (!p.title.toLowerCase().includes(needle) || p.end <= now()) continue;
      // The guide moves a programme now and then: that is the same broadcast, not another one. One that was called off stays off.
      const known = db.prepare("SELECT * FROM recordings WHERE rule_id = ? AND title = ? AND start_at < ? AND end_at > ? ORDER BY id LIMIT 1").get(rule.id, p.title.trim().slice(0, 200), p.end, p.start);
      if (known) {
        if (known.status === 'scheduled' && (known.start_at !== p.start || known.end_at !== p.end) && p.end - p.start <= MAX_LENGTH) db.prepare('UPDATE recordings SET start_at = ?, end_at = ? WHERE id = ?').run(p.start, p.end, known.id);
        else if (known.status === 'recording' && p.end > known.end_at && p.end - p.start <= MAX_LENGTH) db.prepare('UPDATE recordings SET end_at = ? WHERE id = ?').run(p.end, known.id);
        continue;
      }
      try { schedule({ userId: rule.user_id, channelId: rule.channel_id, title: p.title, start: p.start, end: p.end, ruleId: rule.id }); added++; } catch { /* already planned, or too long */ }
    }
  }
  return added;
}

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------
// While it runs, a recording is a row of parts in a hidden folder (.opname/12-1.mkv, 12-2.mkv, …): a new one each
// time the stream breaks off or Kinoko restarts. When the programme is over they become one file in the library.
const running = new Map();   // recording id -> child process
const merging = new Set();   // recording ids being put together
const waiting = new Map();   // recording id -> { at, tries }: when to try the channel again
let stopping = false;        // the server is going down: whatever stops now is continued after the restart
const WORK = '.opname';

const partsOf = (rec) => {
  if (!rec.path || path.basename(path.dirname(rec.path)) !== WORK) return [];
  const dir = path.dirname(rec.path), re = new RegExp(`^${rec.id}-(\\d+)\\.mkv$`);
  let names; try { names = fs.readdirSync(dir); } catch { return []; }
  return names.map((n) => re.exec(n)).filter(Boolean).map((m) => ({ n: Number(m[1]), file: path.join(dir, m[0]) })).sort((x, y) => x.n - y.n)
    .map((p) => { let size = 0; try { size = fs.statSync(p.file).size; } catch { /* just gone */ } return { ...p, size }; });
};
const rowOf = (id) => db.prepare('SELECT * FROM recordings WHERE id = ?').get(id);
const sizeOf = (file) => { try { return fs.statSync(file).size; } catch { return 0; } };

/** Something is in the way; it is tried again until the programme is over. The admin hears about it once. */
function hold(rec, reason) {
  const before = waiting.get(rec.id), tries = (before ? before.tries : 0) + 1;
  waiting.set(rec.id, { at: now() + Math.min(300, 10 * 2 ** Math.min(tries - 1, 5)), tries });
  db.prepare('UPDATE recordings SET error = ? WHERE id = ?').run(reason.slice(0, 300), rec.id);
  if (tries === 1) emit('error', { text: `Opname hapert: ${rec.title} (${rec.channel_name}). ${reason}` });
}
function fail(rec, reason) {
  reason = reason.replace(RESUMES, '');
  waiting.delete(rec.id);
  db.prepare("UPDATE recordings SET status = 'failed', error = ? WHERE id = ?").run(reason.slice(0, 300), rec.id);
  emit('error', { text: `Opname mislukt: ${rec.title} (${rec.channel_name}). ${reason}` });
}
const DISK = /No space left on device|Permission denied|Read-only file system|Disk quota exceeded|Input\/output error/i;
const NO_PICTURE = 'De zender gaf geen beeld (abonnement verlopen of te veel gelijktijdige kijkers?).';

/** A part has ended: by itself, because of an error, or because we asked. */
function partEnded(id, file, { code, stopped, why, log, began }) {
  const rec = rowOf(id), size = sizeOf(file);
  if (!size) { try { fs.unlinkSync(file); } catch { /* nothing written */ } }
  if (stopping || !rec || rec.status !== 'recording') return;
  if (size && now() - began > 60) waiting.delete(id);   // it did work, so the next try may come soon
  const disk = log.match(DISK), reason = why || (disk ? `Schrijven in de opnamemap lukt niet: ${disk[0]}.` : size ? 'De zender viel weg; de opname gaat verder zodra er weer beeld is.' : NO_PICTURE);
  if (!stopped && rec.end_at - now() > 30) return hold(rec, reason);
  finalize(rec, { clean: code === 0 || stopped || !!why, why, reason: size ? '' : reason });
}

/** Turns the parts into one file in the library. */
async function finalize(rec, { clean = false, reason = '', why = '' } = {}) {
  if (merging.has(rec.id)) return;
  merging.add(rec.id); waiting.delete(rec.id);
  try {
    const parts = partsOf(rec).filter((p) => p.size > 0);
    if (!parts.length) { fail(rec, reason || rec.error || NO_PICTURE); return; }
    const work = path.dirname(rec.path), name = recordingName(rec), dir = path.join(path.dirname(work), name), file = path.join(dir, `${name}.mkv`);
    let note = parts.length > 1 ? 'De opname is onderbroken geweest; er kan een stukje ontbreken.' : clean ? '' : 'De opname is eerder gestopt dan gepland.';
    // Still waiting for room when the programme ended: say that, it is something the admin can do about.
    const full = why || (rec.error.endsWith(RESUMES) ? rec.error : '');
    if (full) note = `${full.replace(RESUMES, '')} Daardoor ontbreekt er een deel.`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'movie.nfo'), sidecar(rec));
    const total = parts.reduce((n, p) => n + p.size, 0), free = freeSpace(work);
    if (parts.length === 1 && clean) fs.renameSync(parts[0].file, file);
    else {
      // Also for a single part that was cut off: writing it anew gives it a length and an index.
      const list = path.join(work, `${rec.id}-lijst.txt`), whole = path.join(work, `${rec.id}-samen.mkv`);
      fs.writeFileSync(list, parts.map((p) => `file '${path.basename(p.file)}'\n`).join(''));
      // The new file is written next to the parts, so there must be room for both.
      const r = free !== null && free < total + FREE_STOP ? { code: -1 } : await run(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-fflags', '+genpts', '-f', 'concat', '-i', list, '-map', '0', '-c', 'copy', '-f', 'matroska', '-y', whole], { timeout: 3 * 3600_000 });
      if (r.code === 0 && sizeOf(whole) > total * 0.7) {
        fs.renameSync(whole, file);
        for (const p of parts) fs.unlinkSync(p.file);
      } else {
        // Better loose pieces than nothing.
        try { fs.unlinkSync(whole); } catch { /* not made */ }
        fs.renameSync(parts[0].file, file);
        parts.slice(1).forEach((p, i) => fs.renameSync(p.file, path.join(dir, `deel ${i + 2}.mkv`)));
        if (parts.length > 1) note = 'De delen van deze opname konden niet worden samengevoegd; ze staan er los in.';
      }
      try { fs.unlinkSync(list); } catch { /* gone */ }
    }
    db.prepare("UPDATE recordings SET status = 'done', size = ?, path = ?, error = ? WHERE id = ?").run(sizeOf(file), file, note, rec.id);
    scanPath(dir);
    cleanup(0, rec.id);   // never the one that was just made
  } catch (e) {
    // The parts stay where they are, so nothing that was recorded is lost.
    console.error('[opnames]', rec.title, e.message);
    guarded('opnames', () => { if (rowOf(rec.id)?.status === 'recording') fail(rec, `De opname kon niet worden opgeslagen: ${e.code || e.message}. De ruwe delen staan nog in ${path.dirname(rec.path)}.`); })();
  } finally { merging.delete(rec.id); }
}

/** Starts (or continues) recording. Returns the process, or null when that is not possible now. */
export function startRecording(rec) {
  const ch = rec.channel_id && db.prepare('SELECT url FROM iptv_channels WHERE id = ?').get(rec.channel_id);
  if (!ch) { if (partsOf(rec).length) finalize(rec); else fail(rec, 'De zender bestaat niet meer.'); return null; }
  let file;
  try {
    const earlier = partsOf(rec), work = earlier.length ? path.dirname(rec.path) : path.join(ensureLibrary(), WORK);
    fs.mkdirSync(work, { recursive: true });
    fs.accessSync(work, fs.constants.W_OK);
    file = path.join(work, `${rec.id}-${earlier.length ? earlier.at(-1).n + 1 : 1}.mkv`);
  } catch (e) {
    // A share that is gone or read-only may be back in a minute.
    hold(rec, `In de opnamemap kan niet worden geschreven (${e.code || e.message}).`);
    return null;
  }
  cleanup();
  const full = noRoom(path.dirname(file), FREE_START);
  if (full) { hold(rec, full); return null; }
  const seconds = Math.max(30, rec.end_at + PAD_AFTER - now()), began = now();
  // Stream copy: no transcoding, so recording costs almost no CPU.
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', ...inputArgs(ch.url, 10), '-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-t', String(seconds), '-f', 'matroska', '-y', file];
  const proc = spawn(config.ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  running.set(rec.id, proc);
  db.prepare("UPDATE recordings SET status = 'recording', path = ?, error = '' WHERE id = ?").run(file, rec.id);
  let stopped = false, log = '';
  proc.stoppedByUs = () => { stopped = true; };
  proc.stderr.on('data', (d) => { log = (log + d).slice(-2000); });
  const ended = guarded('opnames', (code) => { if (running.get(rec.id) !== proc) return; running.delete(rec.id); partEnded(rec.id, file, { code, stopped, why: proc.why, log, began }); });
  proc.on('error', () => ended(-1));
  proc.on('close', (code) => ended(code));
  return proc;
}

export function stopRecording(id) {
  const proc = running.get(id);
  if (proc?.leaving) { proc.stoppedByUs(); return true; }   // asked already; a third signal would make ffmpeg drop the file
  if (!proc) {
    // Between two tries: keep what there is.
    const rec = rowOf(id);
    if (stopping || !rec || rec.status !== 'recording') return false;
    finalize(rec, { clean: true });
    return true;
  }
  proc.stoppedByUs(); end(id, proc);
  return true;
}
function end(id, proc) {
  proc.leaving = true;
  // Either signal lets ffmpeg close the file properly; it takes two to pull it out of a channel that sends nothing any more.
  try { proc.kill('SIGINT'); proc.kill('SIGTERM'); } catch { /* already gone */ }
  setTimeout(() => { if (running.get(id) === proc) { try { proc.kill('SIGKILL'); } catch { /* gone */ } } }, 15_000).unref();
}
/** Running recordings fill the disk too: older ones make way, and when that is not enough the last one that began has to wait. */
function watchSpace() {
  const going = [...running].filter(([, p]) => !p.leaving);
  if (!going.length) return;
  if (usage() >= limitBytes()) cleanup();
  const [id, proc] = going.at(-1), full = noRoom(path.dirname(rowOf(id)?.path || dvrDir()), FREE_STOP);
  if (full) { proc.why = full; end(id, proc); }
}

/** Called on a timer: starts what is due, continues what was interrupted, gives up on what was missed. One bad recording never holds up the rest. */
export function tick() {
  const t = now();
  const each = (rows, fn) => { for (const r of rows) { if (running.has(r.id) || merging.has(r.id)) continue; try { fn(r); } catch (e) { console.error('[opnames]', r.title, e.message); guarded('opnames', hold)(r, `Onverwachte fout: ${e.message}`); } } };
  // ffmpeg counts what it received, not the time: on a channel that falls silent it would wait for the rest for ever.
  for (const id of [...running.keys()]) { const r = rowOf(id); if (r && r.end_at + PAD_AFTER + 60 <= t) stopRecording(id); }
  guarded('opnames', watchSpace)();
  const due = (r) => (waiting.get(r.id)?.at || 0) <= t;
  each(db.prepare("SELECT * FROM recordings WHERE status = 'scheduled' AND start_at - ? <= ?").all(PAD_BEFORE, t), (r) => {
    if (r.end_at <= t) fail(r, r.error || 'Gemist: de server stond uit of was bezet.');
    else if (due(r)) startRecording(r);
  });
  each(db.prepare("SELECT * FROM recordings WHERE status = 'recording'").all(), (r) => {
    if (r.end_at <= t) finalize(r);
    else if (due(r)) startRecording(r);
  });
}
/** After a restart: a recording that was running is picked up again if its programme is still on, and otherwise finished with what there is. */
export function resume() {
  stopping = false;
  // Started by a version that wrote straight into the library: that file is all there is.
  for (const r of db.prepare("SELECT * FROM recordings WHERE status = 'recording'").all()) {
    if (running.has(r.id) || (r.path && path.basename(path.dirname(r.path)) === WORK)) continue;
    const size = r.path ? sizeOf(r.path) : 0;
    if (size > 0) db.prepare("UPDATE recordings SET status = 'done', size = ?, error = 'Onderbroken door een herstart van de server.' WHERE id = ?").run(size, r.id);
    else db.prepare("UPDATE recordings SET status = 'failed', error = 'Onderbroken door een herstart van de server.' WHERE id = ?").run(r.id);
  }
  tick();
}
/** The server is going down. */
export function stopAll() { stopping = true; for (const id of [...running.keys()]) stopRecording(id); }

const out = (r) => ({ id: r.id, title: r.title, channel: r.channel_name, channelId: r.channel_id, start: r.start_at, end: r.end_at, status: r.status, size: r.size, error: r.error, series: !!r.rule_id });

export default async function routes(app) {
  app.get('/api/admin/dvr', { preHandler: requireAdmin }, async () => ({
    recordings: db.prepare("SELECT * FROM recordings ORDER BY (status IN ('recording','scheduled')) DESC, start_at DESC LIMIT 300").all().map(out),
    rules: db.prepare('SELECT r.id, r.match, r.channel_id channelId, c.name channel FROM record_rules r JOIN iptv_channels c ON c.id = r.channel_id ORDER BY r.id').all(),
    used: usage(), limitGb: Number(settings.get('dvr_limit_gb', 50)) || 50, keepDays: keepDays(), dir: dvrDir(), free: freeSpace(dvrDir()),
  }));
  // The guide of one channel, to pick a programme from.
  app.get('/api/admin/dvr/guide/:channelId', { preHandler: requireAdmin }, async (req) => ({ programs: (await guide(Number(req.params.channelId), 40)).filter((p) => p.end > now()) }));
  app.get('/api/admin/dvr/channels', { preHandler: requireAdmin }, async (req) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return { channels: [] };
    return { channels: db.prepare("SELECT id, name, category FROM iptv_channels WHERE name LIKE ? ESCAPE '\\' AND gone_at IS NULL ORDER BY ord LIMIT 40").all(`%${q.replace(/[\\%_]/g, '\\$&')}%`) };
  });

  app.post('/api/admin/dvr', { preHandler: requireAdmin }, async (req) => {
    const b = req.body || {};
    const id = schedule({ userId: req.user.id, channelId: b.channelId, title: b.title, start: b.start, end: b.end });
    audit('settings.change', { user: req.user, ip: req.ip, detail: `Opname ingepland: ${String(b.title).slice(0, 80)}` });
    tick();
    return { id };
  });
  // Cancels a planned recording, stops a running one (what was recorded is kept), or removes a finished one with its file.
  app.delete('/api/admin/dvr/:id', { preHandler: requireAdmin }, async (req) => {
    const r = db.prepare('SELECT * FROM recordings WHERE id = ?').get(Number(req.params.id));
    if (!r) throw new HttpError(404, 'Opname niet gevonden.');
    if (r.status === 'recording') { stopRecording(r.id); return { ok: true, stopped: true }; }
    if (r.status === 'scheduled') db.prepare("UPDATE recordings SET status = 'cancelled' WHERE id = ?").run(r.id);
    else {
      // Only ever a file inside the recordings folder, whatever the row says.
      if (r.path && path.resolve(r.path).startsWith(dvrDir() + path.sep)) { removeFiles(r.path); scanPath(dvrDir()); }
      db.prepare('DELETE FROM recordings WHERE id = ?').run(r.id);
    }
    return { ok: true };
  });

  app.post('/api/admin/dvr/rules', { preHandler: requireAdmin }, async (req) => {
    const match = String(req.body?.match || '').trim().slice(0, 100), channelId = Number(req.body?.channelId);
    if (match.length < 2) throw new HttpError(400, 'Vul (een deel van) de titel in.');
    if (!db.prepare('SELECT 1 FROM iptv_channels WHERE id = ?').get(channelId)) throw new HttpError(404, 'Zender niet gevonden.');
    const id = Number(db.prepare('INSERT INTO record_rules (user_id, channel_id, match, created_at) VALUES (?,?,?,?)').run(req.user.id, channelId, match, now()).lastInsertRowid);
    return { id, scheduled: await applyRules() };
  });
  app.delete('/api/admin/dvr/rules/:id', { preHandler: requireAdmin }, async (req) => {
    db.prepare('DELETE FROM record_rules WHERE id = ?').run(Number(req.params.id));
    return { ok: true };
  });
  app.put('/api/admin/dvr', { preHandler: requireAdmin }, async (req) => {
    const b = req.body || {};
    if (b.limitGb !== undefined) { const n = Number(b.limitGb); if (!(n >= 1 && n <= 100000)) throw new HttpError(400, 'Kies een limiet tussen 1 en 100000 GB.'); settings.set('dvr_limit_gb', n); }
    if (b.keepDays !== undefined) { const n = Number(b.keepDays); if (!Number.isInteger(n) || n < 0 || n > 3650) throw new HttpError(400, 'Kies een aantal dagen tussen 0 en 3650.'); settings.set('dvr_keep_days', n); }
    if (typeof b.dir === 'string') {
      const dir = b.dir.trim();
      if (dir) { const abs = path.resolve(dir); try { fs.mkdirSync(abs, { recursive: true }); fs.accessSync(abs, fs.constants.W_OK); } catch { throw new HttpError(400, 'In deze map kan Kinoko niet schrijven.'); } settings.set('dvr_dir', abs); }
      else settings.set('dvr_dir', '');
    }
    cleanup();
    return { ok: true };
  });
}
