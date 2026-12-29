// Libraries and the scanner. The title model is in titles.js, what happens to
// files that disappear in vanish.js, reading names in parse.js.
import fs from 'node:fs';
import path from 'node:path';
import { db, now, json, HttpError } from './db.js';
import { probe, ffmpegAvailable } from './ffmpeg.js';
import { VIDEO_EXT, PARSE_VERSION, parseMovie, parseEpisode, isSpecialsDir } from './parse.js';
import { findOrCreateTitle, findOrCreateEpisode, titleFor, placeFile, initEpisodes, episodesOf, pruneOrphans, keptTitles, forgetKept } from './titles.js';
import { settleRoot, guards, cleanMissing, missingDays, setMissingDays, under } from './vanish.js';
import { requireAdmin } from './auth.js';
import { audit } from './audit.js';
import { emit } from './webhooks.js';

export { findOrCreateTitle, findOrCreateEpisode, pruneOrphans };
export { mergeTitles } from './titles.js';

const SKIP_DIRS = /^(samples?|\..*|@eadir|#recycle|#snapshot|\$recycle\.bin|system volume information|lost\+found|theme-music|backdrops)$/i;
// Bonus material: lives in one of these folders, or carries one of these
// suffixes ("Film-trailer.mkv"). It is shown on the title's page, never as a title.
const EXTRA_DIRS = [
  [/^trailers?$/i, 'trailer'], [/^featurettes?$/i, 'featurette'], [/^behind[ ._-]?the[ ._-]?scenes$/i, 'behind'],
  [/^deleted[ ._-]?scenes?$/i, 'deleted'], [/^interviews?$/i, 'interview'], [/^(extras?|specials?|shorts?|scenes?|other|bonus)$/i, 'extra'],
];
const EXTRA_SUFFIX = /[-_. ](trailer|featurette|behindthescenes|deleted|interview|scene|short|other|extra)$/i;
const SUFFIX_KIND = { trailer: 'trailer', featurette: 'featurette', behindthescenes: 'behind', deleted: 'deleted', interview: 'interview' };
export const EXTRA_LABEL = { trailer: 'Trailer', featurette: 'Featurette', behind: 'Achter de schermen', deleted: 'Verwijderde scène', interview: 'Interview', extra: 'Extra' };
const extraDirKind = (name) => { for (const [re, kind] of EXTRA_DIRS) if (re.test(name)) return kind; return null; };

/** Is this file bonus material? Returns { kind, name, base } or null. `inExtraDir` = kind of the enclosing extras folder. */
export function classifyExtra(file, inExtraDir = null) {
  const stem = path.basename(file, path.extname(file));
  const m = stem.match(EXTRA_SUFFIX);
  if (inExtraDir) return { kind: m ? (SUFFIX_KIND[m[1].toLowerCase()] || inExtraDir) : inExtraDir, name: (m ? stem.slice(0, m.index) : stem).replace(/[._]/g, ' ').trim() || stem, main: null };
  if (m && stem.slice(0, m.index).trim()) return { kind: SUFFIX_KIND[m[1].toLowerCase()] || 'extra', name: EXTRA_LABEL[SUFFIX_KIND[m[1].toLowerCase()] || 'extra'], main: stem.slice(0, m.index) };
  return null;
}

// ---------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------

export const scanState = { running: false, phase: 'idle', library: '', done: 0, total: 0, startedAt: 0, finishedAt: 0, error: null, only: null };
const scanners = {};
/** A module that owns a library type registers how to scan it. */
export const registerScanner = (type, fn) => { scanners[type] = fn; };
const afterScan = [];
const afterToggle = [];
/** Called when previews are switched on for a library, so they start without waiting for a scan. */
export const onTrickplayEnabled = (fn) => afterToggle.push(fn);
/** Other modules (metadata, markers, collections) hook in here. */
export const onScanFinished = (fn) => afterScan.push(fn);

const EPISODE_NAME = /(?<![a-z])s\d{1,4}[ ._-]*e\d{1,4}|(?<!\d)\d{1,2}x\d{2}(?!\d)/i;
/**
 * Collects what is under `dir` into ctx: { files: [{ file, special }], extras, nfos, failed }.
 * ctx.shows: a series library (Specials is season 0). ctx.skip: folders that are scanned on their own.
 */
async function walk(dir, ctx, { extraKind = null, extraBase = null, special = null, top = false } = {}) {
  let entries;
  // A folder that cannot be read says nothing about the files in it; one that is gone does.
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { if (top || !['ENOENT', 'ENOTDIR'].includes(e.code)) ctx.failed.push(dir); return !top; }
  for (const e of entries) {
    const full = path.join(dir, e.name), ext = path.extname(e.name).toLowerCase();
    let isDir = e.isDirectory(), isFile = e.isFile();
    if (e.isSymbolicLink()) {
      try {
        const st = await fs.promises.stat(full); isDir = st.isDirectory(); isFile = st.isFile();
        // A link back up the tree would never end.
        if (isDir && under(dir, await fs.promises.realpath(full))) continue;
      } catch { ctx.failed.push(full); continue; }
    }
    if (isDir) {
      if (SKIP_DIRS.test(e.name) || ctx.skip.has(full)) continue;
      if (ctx.shows && !extraKind && isSpecialsDir(e.name)) { await walk(full, ctx, { special: special || dir }); continue; }
      // The top folders of a series library are series, also when one is called "Extras" or "Shorts".
      const kind = extraKind || (ctx.shows && top ? null : extraDirKind(e.name));
      // `base` is the folder the extras belong to: the one that holds the Extras folder.
      await walk(full, ctx, { extraKind: kind, extraBase: kind ? (extraBase || dir) : null, special });
    } else if (isFile && ext === '.nfo') ctx.nfos.push(full);
    else if (isFile && VIDEO_EXT.has(ext) && !/[\s._-]sample\./i.test(e.name) && !e.name.startsWith('.')) {
      if (ctx.shows && EPISODE_NAME.test(e.name) && !classifyExtra(full)) { ctx.files.push({ file: full }); continue; }
      let x = classifyExtra(full, extraKind);
      // A suffix alone proves nothing ("The Other.mkv" is a film): the main file must sit next to it.
      if (x && x.main && !entries.some((o) => o.name !== e.name && VIDEO_EXT.has(path.extname(o.name).toLowerCase()) && path.basename(o.name, path.extname(o.name)) === x.main)) x = null;
      if (x) ctx.extras.push({ file: full, ...x, base: extraBase || dir });
      else ctx.files.push({ file: full, special });
    }
  }
  return true;
}

/** Links bonus files to the title they sit next to. Runs after the main files of the library are in. */
async function scanExtras(lib, roots, found, only = null, settled = []) {
  const like = (dir) => dir.replace(/[\\%_]/g, '\\$&') + path.sep + '%';
  const existing = new Map(db.prepare('SELECT id, path, size, mtime FROM extras WHERE library_id = ?').all(lib.id).filter((r) => !only || r.path.startsWith(only + path.sep)).map((r) => [r.path, r]));
  const seen = new Set();
  for (const x of found) {
    let st; try { st = await fs.promises.stat(x.file); } catch { continue; }
    const mtime = Math.floor(st.mtimeMs / 1000);
    let titleId = null;
    if (x.main) {
      // "Film-trailer.mkv" next to "Film.mkv".
      const sib = db.prepare("SELECT title_id, path FROM files WHERE peer_id IS NULL AND library_id = ? AND path LIKE ? ESCAPE '\\'").all(lib.id, like(x.base))
        .find((f) => path.dirname(f.path) === x.base && path.basename(f.path, path.extname(f.path)) === x.main);
      if (sib) titleId = sib.title_id;
    }
    if (!titleId && !roots.includes(x.base)) {
      // Everything under the folder must be one title, otherwise we would be guessing.
      const ids = db.prepare("SELECT DISTINCT title_id FROM files WHERE peer_id IS NULL AND library_id = ? AND path LIKE ? ESCAPE '\\' LIMIT 2").all(lib.id, like(x.base));
      if (ids.length === 1) titleId = ids[0].title_id;
    }
    if (!titleId) continue;
    seen.add(x.file);
    const prev = existing.get(x.file);
    if (prev && prev.size === st.size && prev.mtime === mtime) { db.prepare('UPDATE extras SET title_id = ?, name = ?, kind = ? WHERE id = ?').run(titleId, x.name, x.kind, prev.id); continue; }
    const info = (await probe(x.file)) || {};
    const cols = { library_id: lib.id, title_id: titleId, path: x.file, name: x.name, kind: x.kind, size: st.size, mtime, duration: info.duration || 0,
      width: info.width || 0, height: info.height || 0, vcodec: info.vcodec || '', acodec: info.acodec || '', container: info.container || path.extname(x.file).slice(1) };
    if (prev) db.prepare('UPDATE extras SET title_id=@title_id, name=@name, kind=@kind, size=@size, mtime=@mtime, duration=@duration, width=@width, height=@height, vcodec=@vcodec, acodec=@acodec, container=@container WHERE id=@id').run({ title_id: cols.title_id, name: cols.name, kind: cols.kind, size: cols.size, mtime: cols.mtime, duration: cols.duration, width: cols.width, height: cols.height, vcodec: cols.vcodec, acodec: cols.acodec, container: cols.container, id: prev.id });
    else db.prepare('INSERT INTO extras (library_id, title_id, path, name, kind, size, mtime, duration, width, height, vcodec, acodec, container, added_at) VALUES (@library_id, @title_id, @path, @name, @kind, @size, @mtime, @duration, @width, @height, @vcodec, @acodec, @container, @added_at)').run({ ...cols, added_at: now() });
  }
  for (const [p, row] of existing) {
    if (seen.has(p)) continue;
    // Same rule as for files: a share that is away or half readable must not wipe what we know.
    const root = settled.find((r) => under(p, r.root));
    if (!root || (!root.guarded && !root.failed.some((d) => under(p, d)))) db.prepare('DELETE FROM extras WHERE id = ?').run(row.id);
  }
}

// ---- which library owns a folder --------------------------------------------
const videoLibs = () => db.prepare("SELECT * FROM libraries WHERE type != 'music' ORDER BY id").all().map((l) => ({ ...l, roots: [...new Set(json(l.paths, []))] }));
/**
 * A file belongs to one library: the one whose folder is closest around it,
 * and between equals the oldest. Overlap is refused when a library is made,
 * but older installations may have it.
 */
function ownRoots(lib, libs) {
  return lib.roots.filter((r) => !libs.some((o) => o.id < lib.id && o.roots.includes(r)));
}

/** Reads a path the way its library wants it. Null when it cannot be placed. */
function identify(lib, root, file) {
  if (lib.type === 'movies') { const p = parseMovie(file, root); return p.title ? { ...p, kind: 'movie' } : null; }
  const p = parseEpisode(file, root);
  return p ? { ...p, kind: 'show' } : null;
}

const rowByPath = (p) => db.prepare('SELECT * FROM files WHERE path = ? AND peer_id IS NULL').get(p);
const exists = (p) => fs.promises.access(p).then(() => true, () => false);

/** A renamed or moved file: the same size, and the same time or name, as one that is no longer where it was. */
async function findMoved(file, st) {
  const mtime = Math.floor(st.mtimeMs / 1000), base = path.basename(file);
  let hits = db.prepare('SELECT * FROM files WHERE size = ? AND peer_id IS NULL AND path != ?').all(st.size, file)
    .filter((r) => path.basename(r.path) === base || (st.size >= 65536 && r.mtime === mtime));
  if (hits.length > 1) { const named = hits.filter((r) => path.basename(r.path) === base); if (named.length) hits = named; }
  const gone = []; for (const r of hits.slice(0, 20)) if (!(await exists(r.path))) gone.push(r);
  return gone.length === 1 ? gone[0] : null;
}

/** What we derived from the contents of a file that has been replaced by another one. */
function forgetContents(row) {
  for (const s of db.prepare("SELECT path FROM subtitles WHERE file_id = ? AND source = 'embedded'").all(row.id)) fs.rm(s.path, { force: true }, () => {});
  db.prepare("DELETE FROM subtitles WHERE file_id = ? AND source = 'embedded'").run(row.id);
  db.prepare("DELETE FROM markers WHERE file_id = ? AND source != 'manual'").run(row.id);
  db.prepare('UPDATE files SET trickplay = NULL, markers_done = 0, subs_done = 0, probe_tries = 0 WHERE id = ?').run(row.id);
}

/**
 * Brings one file up to date: details, title, episodes. `place` is where the
 * admin wants it ({ titleId, season, episodes }); otherwise the name decides.
 * Returns null, or the reason it could not be placed.
 */
async function processFile(lib, root, file, st, place = null) {
  let row = rowByPath(file);
  const mtime = Math.floor(st.mtimeMs / 1000), hasProbe = !!(await ffmpegAvailable());
  const same = row && row.size === st.size && row.mtime === mtime;
  const retry = same && row.duration === 0 && row.probe_tries < 5 && hasProbe;
  if (same && !retry && !place && row.parse_v === PARSE_VERSION && row.missing_since === null && row.library_id === lib.id) return null;

  const keep = !place && row && row.pinned;
  const id = place || keep ? null : identify(lib, root, file);
  // Known from before and not understood now: it stays where it is.
  if (!place && !keep && !id && !row) return lib.type === 'movies' ? 'no-title' : 'no-episode';

  const info = same && !retry ? null : ((await probe(file)) || {});
  row = rowByPath(file);   // probing takes time; a parallel request may have added it
  db.transaction(() => {
    let titleId = row ? row.title_id : null, eps = row ? episodesOf(row) : [];
    if (place) { titleId = place.titleId; eps = place.episodes.map((n) => findOrCreateEpisode(titleId, place.season, n).id); }
    else if (id) {
      titleId = titleFor(id, row, (p) => { const r = lib.roots.find((x) => under(p, x)); return r ? identify(lib, r, p) : null; }).id;
      if (id.kind === 'show') eps = (id.episodes || [id.episode]).map((n, i) => findOrCreateEpisode(titleId, id.season, n, i ? '' : id.name, id.airDate).id);
    }
    if (row && !same) forgetContents(row);
    if (row) {
      placeFile(row, titleId, eps);
      db.prepare('UPDATE files SET library_id = ?, missing_since = NULL, parse_v = ?, pinned = ? WHERE id = ?').run(lib.id, PARSE_VERSION, place ? 1 : row.pinned, row.id);
    } else {
      const fid = db.prepare('INSERT INTO files (library_id, title_id, episode_id, path, parse_v, pinned, added_at) VALUES (?,?,?,?,?,?,?)').run(lib.id, titleId, eps[0] ?? null, file, PARSE_VERSION, place ? 1 : 0, now()).lastInsertRowid;
      initEpisodes(fid, eps);
      row = { id: fid };
    }
    if (id) db.prepare('UPDATE files SET part = ?, edition = ? WHERE id = ?').run(id.part || 0, id.edition || '', row.id);
    if (info) {
      const known = info.duration > 0;
      db.prepare(`UPDATE files SET size=@size, mtime=@mtime, duration=@duration, bitrate=@bitrate, width=@width, height=@height, vcodec=@vcodec, acodec=@acodec,
        container=@container, hdr=@hdr, streams=@streams, markers_done=0, subs_done=0, probe_tries=CASE WHEN @known THEN 0 ELSE probe_tries + @tried END WHERE id=@id`).run({
        id: row.id, size: st.size, mtime, known: known ? 1 : 0, tried: hasProbe ? 1 : 0,
        duration: info.duration || 0, bitrate: info.bitrate || 0, width: info.width || 0, height: info.height || 0,
        vcodec: info.vcodec || '', acodec: info.acodec || '', container: info.container || path.extname(file).slice(1).toLowerCase(),
        hdr: info.hdr || 0, streams: JSON.stringify({ ...(info.streams || { audio: [], subs: [] }), chapters: info.chapters || [], fps: info.fps || 0 }),
      });
    }
  })();
  return null;
}

/** `only`: limit the scan to this folder inside the library (a webhook said something changed there). */
async function scanLibrary(lib, only = null) {
  const libs = videoLibs(), roots = ownRoots(lib, libs);
  const allRoots = new Set(libs.flatMap((l) => l.roots));
  const issues = [], extras = [], settled = [], nfos = [], work = [];
  scanState.library = lib.name;

  for (const root of roots) {
    // The closest folder around `only` is the one that scans it.
    if (only && (!under(only, root) || [...allRoots].some((r) => r !== root && under(r, root) && under(only, r)))) continue;
    const ctx = { files: [], extras: [], nfos: [], failed: [], shows: lib.type === 'shows', skip: new Set([...allRoots].filter((r) => r !== root)) };
    const ok = await walk(only || root, ctx, { top: !only || only === root });
    extras.push(...ctx.extras); nfos.push(...ctx.nfos);
    for (const d of ctx.failed) issues.push([d, 'unreadable-folder']);
    work.push({ root, ok, ...ctx });
  }
  scanState.total += work.reduce((n, w) => n + w.files.length, 0);

  // First follow what was renamed or moved, all of it, so a whole renamed series is seen as such.
  const stats = new Map();
  for (const w of work) for (const { file } of w.files) {
    let st; try { st = await fs.promises.stat(file); } catch { continue; }
    stats.set(file, st);
    if (rowByPath(file) || !st.size) continue;
    const moved = await findMoved(file, st);
    if (moved && !rowByPath(file)) db.prepare('UPDATE files SET path = ?, mtime = ?, library_id = ?, missing_since = NULL, parse_v = 0 WHERE id = ?').run(file, Math.floor(st.mtimeMs / 1000), lib.id, moved.id);
  }

  for (const w of work) {
    for (const { file, special } of w.files) {
      scanState.done++;
      const st = stats.get(file); if (!st) continue;
      // One file that goes wrong must not stop the rest.
      try {
        const reason = await processFile(lib, w.root, file, st);
        // Something in a Specials folder without a number is bonus material of the series.
        if (reason && special) extras.push({ file, kind: 'extra', name: path.basename(file, path.extname(file)).replace(/[._]/g, ' ').trim(), main: null, base: special });
        else if (reason) issues.push([file, reason]);
      } catch (e) { console.error('[scan]', file, e.message); issues.push([file, 'error']); }
    }
  }

  // What is no longer there.
  const mine = db.prepare('SELECT id, path, missing_since FROM files WHERE peer_id IS NULL AND library_id = ?').all(lib.id);
  const rootOf = (p, list) => list.filter((r) => under(p, r)).sort((a, b) => b.length - a.length)[0];
  for (const w of work) {
    const rows = mine.filter((r) => rootOf(r.path, roots) === w.root), scoped = only ? rows.filter((r) => under(r.path, only)) : rows;
    const r = settleRoot({ table: 'files', lib, root: w.root, rows: scoped, found: new Set(w.files.map((f) => f.file)), failed: w.failed.filter((d) => d !== w.root), ok: w.ok, partial: !!only && only !== w.root, total: rows.length });
    settled.push({ root: w.root, guarded: r.guarded || !w.ok, failed: w.failed });
  }
  if (!only) {
    // Folders taken out of the library, or that belong to another one. Titles keep their viewing data (see titles.js).
    for (const r of mine) if (!rootOf(r.path, roots) && !rootOf(r.path, [...allRoots])) db.prepare('DELETE FROM files WHERE id = ?').run(r.id);
    for (const g of db.prepare('SELECT root FROM scan_guards WHERE library_id = ?').all(lib.id)) if (!roots.includes(g.root)) db.prepare('DELETE FROM scan_guards WHERE library_id = ? AND root = ?').run(lib.id, g.root);
  }
  const like = (dir) => `${dir.replace(/[\\%_]/g, '\\$&')}${path.sep}%`;
  db.transaction(() => {
    if (only) db.prepare("DELETE FROM scan_issues WHERE library_id = ? AND path LIKE ? ESCAPE '\\'").run(lib.id, like(only)); else db.prepare('DELETE FROM scan_issues WHERE library_id = ?').run(lib.id);
    const add = db.prepare('INSERT OR REPLACE INTO scan_issues (path, library_id, reason, seen_at) VALUES (?,?,?,?)');
    for (const [p, reason] of issues) add.run(p, lib.id, reason, now());
    for (const r of db.prepare('SELECT path FROM files WHERE library_id = ? AND duration = 0 AND probe_tries > 0 AND missing_since IS NULL').all(lib.id)) add.run(r.path, lib.id, 'unreadable', now());
  })();

  await scanExtras(lib, roots, extras, only, settled);
  for (const fn of nfoSeen) await fn(lib, nfos);
}
const nfoSeen = [];
/** metadata.js wants to know which .nfo files a scan came across. */
export const onNfoFiles = (fn) => nfoSeen.push(fn);

/** Tells the webhooks what a scan brought in. */
function announce(since) {
  const added = db.prepare('SELECT title, year, kind FROM titles WHERE added_at >= ? AND id IN (SELECT title_id FROM files WHERE peer_id IS NULL) ORDER BY id').all(since);
  for (const t of added.slice(0, 10)) emit('title.added', { text: `${t.kind === 'show' ? 'Serie' : 'Film'}: ${t.title}${t.year ? ` (${t.year})` : ''}`, fields: { title: t.title, year: t.year, kind: t.kind } });
  if (added.length > 10) emit('title.added', { text: `…en nog ${added.length - 10} andere nieuwe titels.` });
  emit('scan.finished', { text: `Scan klaar: ${scanState.total} bestanden bekeken, ${added.length} nieuwe ${added.length === 1 ? 'titel' : 'titels'}.`, fields: { files: scanState.total, added: added.length } });
}

/**
 * Scans one folder right away (Sonarr/Radarr just put something there).
 * Returns 'path' when the folder lies inside a library, 'full' when it does
 * not and everything is scanned instead.
 */
export function scanPath(p) {
  let dir = path.resolve(String(p));
  try { if (fs.statSync(dir).isFile()) dir = path.dirname(dir); } catch { dir = path.extname(dir) ? path.dirname(dir) : dir; }
  const inside = db.prepare('SELECT paths FROM libraries').all().some((l) => json(l.paths, []).some((r) => under(dir, r)));
  scanAll(inside && fs.existsSync(dir) ? { only: dir } : {});
  return inside ? 'path' : 'full';
}

/** Set by index.js: called whenever the set of library folders changes. */
let onLibrariesChanged = () => {};
export const setLibrariesChanged = (fn) => { onLibrariesChanged = fn; };

const queue = [];        // folders waiting for a scan; null = everything
let swept = [];          // what this round has scanned so far
let sweeping = false, again = false;
async function sweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    while (queue.length) {
      const only = queue.includes(null) ? null : queue[0];
      if (only === null) queue.length = 0; else queue.shift();
      swept.push(only);
      for (const lib of db.prepare('SELECT * FROM libraries ORDER BY id').all()) {
        lib.roots = [...new Set(json(lib.paths, []))];
        if (only && !lib.roots.some((r) => under(only, r))) continue;
        // Other kinds of library (music) bring their own scanner. One library that fails does not hold up the others.
        try { if (scanners[lib.type]) await scanners[lib.type](lib, only, scanState); else await scanLibrary(lib, only); }
        catch (e) {
          console.error('[scan]', lib.name, e);
          scanState.error = `${lib.name}: ${e.message || e}`;
          emit('error', { text: `Scannen is mislukt: ${scanState.error}` });
        }
      }
      pruneOrphans();
    }
  } finally { sweeping = false; }
}

/**
 * Scans, then runs what follows a scan (metadata, subtitles, intros). A request
 * that comes in while those are still busy does not wait for them: new files
 * show up at once, and the rest follows in another round.
 */
export async function scanAll({ only = null } = {}) {
  queue.push(only);
  if (scanState.running) { if (!sweeping) { again = true; sweep().catch((e) => console.error('[scan]', e)); } return false; }
  Object.assign(scanState, { running: true, phase: 'scan', library: '', done: 0, total: 0, startedAt: now(), error: null });
  try {
    if (!(await ffmpegAvailable())) scanState.error = 'ffmpeg/ffprobe niet gevonden — bestanden worden zonder technische details toegevoegd.';
    do {
      again = false;
      swept = [];
      scanState.phase = 'scan';
      await sweep();
      while (sweeping) await new Promise((r) => setTimeout(r, 50));
      scanState.only = swept.length === 1 ? swept[0] : null;
      for (const fn of afterScan) {
        try { await fn(scanState); } catch (e) { console.error('[scan] na-stap mislukt:', e); }
      }
    } while (again || queue.length);
    announce(scanState.startedAt);
  } catch (e) {
    console.error('[scan]', e);
    scanState.error = String(e.message || e);
    emit('error', { text: `Scannen is mislukt: ${scanState.error}` });
  } finally {
    Object.assign(scanState, { running: false, phase: 'idle', finishedAt: now(), only: null });
  }
  return true;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** Checks the folders of a library. Two video libraries (or two music libraries) may not share files. */
function cleanPaths(paths, type, ownId = 0) {
  if (!Array.isArray(paths) || !paths.length) throw new HttpError(400, 'Kies minstens één map.');
  const out = paths.map((p) => {
    const abs = path.resolve(String(p));
    let st; try { st = fs.statSync(abs); } catch { throw new HttpError(400, `Map bestaat niet: ${abs}`); }
    if (!st.isDirectory()) throw new HttpError(400, `Geen map: ${abs}`);
    return abs;
  });
  const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
  const clash = (a, b) => under(real(a), real(b)) || under(real(b), real(a));
  out.forEach((a, i) => { const b = out.slice(i + 1).find((x) => clash(a, x)); if (b) throw new HttpError(400, `${a} en ${b} overlappen. Kies alleen de bovenste map.`); });
  for (const l of db.prepare('SELECT * FROM libraries WHERE id != ?').all(ownId)) {
    if ((l.type === 'music') !== (type === 'music')) continue;
    for (const b of json(l.paths, [])) { const a = out.find((x) => clash(x, b)); if (a) throw new HttpError(409, `${a} overlapt met ${b} van bibliotheek "${l.name}". Een bestand kan maar in één bibliotheek staan.`); }
  }
  return out;
}

const REASONS = {
  'no-episode': 'Geen afleveringsnummer in de naam gevonden (bijvoorbeeld S01E02).', 'no-title': 'Geen titel in de naam gevonden.',
  unreadable: 'Het bestand is niet te lezen: beschadigd, nog niet compleet of geen video.', 'unreadable-folder': 'Deze map is niet te lezen. Controleer de rechten.', error: 'Er ging iets mis bij het verwerken; zie het logboek.',
};
const count = (sql) => db.prepare(sql).get().c;
/** The state of the libraries in numbers, for the admin pages. */
const status = () => ({
  guards: guards(), missingDays: missingDays(),
  missing: { files: count('SELECT COUNT(*) c FROM files WHERE missing_since IS NOT NULL'), tracks: count('SELECT COUNT(*) c FROM tracks WHERE missing_since IS NOT NULL') },
  kept: count('SELECT COUNT(*) c FROM titles WHERE NOT EXISTS (SELECT 1 FROM files WHERE title_id = titles.id)'),
  issues: count('SELECT COUNT(*) c FROM scan_issues'),
});

/** Where a file should go according to the admin: an existing title, or a new one by id or name. */
function wantedPlace(lib, b) {
  const kind = lib.type === 'movies' ? 'movie' : 'show';
  let title;
  if (b.titleId) {
    title = db.prepare('SELECT * FROM titles WHERE id = ? AND kind = ?').get(Number(b.titleId), kind);
    if (!title) throw new HttpError(404, 'Titel niet gevonden in deze soort bibliotheek.');
  } else {
    const name = String(b.title || '').trim().slice(0, 200), imdb = (String(b.imdb || '').match(/tt\d{6,}/) || [])[0] || null, tmdb = Number(b.tmdb) || null;
    if (!name) throw new HttpError(400, 'Kies een titel of vul een naam in.');
    title = findOrCreateTitle({ kind, title: name, year: Number(b.year) || null, imdb_id: imdb, tmdb_id: tmdb });
  }
  if (kind === 'movie') return { titleId: title.id, season: null, episodes: [] };
  const season = Number(b.season), episodes = (Array.isArray(b.episodes) ? b.episodes : [b.episode]).map(Number);
  if (!Number.isInteger(season) || season < 0 || season > 9999 || !episodes.length || episodes.length > 60 || episodes.some((n) => !Number.isInteger(n) || n < 0 || n > 9999)) throw new HttpError(400, 'Vul het seizoen en de aflevering in.');
  return { titleId: title.id, season, episodes };
}

export default async function routes(app) {
  // ---- files that are away, and files that were not understood ----------------
  app.get('/api/admin/library/status', { preHandler: requireAdmin }, async () => status());
  app.get('/api/admin/library/missing', { preHandler: requireAdmin }, async () => ({
    ...status(),
    files: db.prepare(`SELECT f.id, f.path, f.library_id libraryId, f.missing_since since, t.id titleId, t.title, t.kind, e.season, e.episode,
      EXISTS (SELECT 1 FROM files o WHERE o.title_id = f.title_id AND o.episode_id IS f.episode_id AND o.missing_since IS NULL) elsewhere
      FROM files f JOIN titles t ON t.id = f.title_id LEFT JOIN episodes e ON e.id = f.episode_id WHERE f.missing_since IS NOT NULL ORDER BY t.title, e.season, e.episode LIMIT 500`).all().map((f) => ({ ...f, elsewhere: !!f.elsewhere })),
    keptTitles: keptTitles(),
  }));
  app.put('/api/admin/library/settings', { preHandler: requireAdmin }, async (req) => { setMissingDays(req.body?.missingDays); return { missingDays: missingDays() }; });
  // Deliberate tidying. "missing": these files are really gone. "kept": also forget what people watched of titles without files.
  app.post('/api/admin/library/cleanup', { preHandler: requireAdmin }, async (req) => {
    const b = req.body || {};
    if (scanState.running && scanState.phase === 'scan') throw new HttpError(409, 'Er loopt een scan. Probeer het zo opnieuw.');
    let removed;
    if (b.what === 'missing') { removed = cleanMissing({ libraryId: Number(b.libraryId) || null, root: b.root ? String(b.root) : null }); pruneOrphans(); }
    else if (b.what === 'kept') removed = forgetKept();
    else throw new HttpError(400, 'Kies wat er opgeruimd moet worden.');
    audit('library.cleanup', { user: req.user, ip: req.ip, detail: `${b.what === 'missing' ? 'ontbrekende bestanden' : 'titels zonder bestand, met kijkgegevens'}: ${removed}${b.root ? ` in ${b.root}` : ''}` });
    return { removed, ...status() };
  });
  app.get('/api/admin/library/unmatched', { preHandler: requireAdmin }, async () => ({
    files: db.prepare('SELECT s.path, s.reason, s.library_id libraryId, l.name library, l.type FROM scan_issues s JOIN libraries l ON l.id = s.library_id ORDER BY s.path LIMIT 1000').all()
      .map((f) => ({ ...f, name: path.basename(f.path), message: REASONS[f.reason] || REASONS.error })),
    titles: db.prepare("SELECT id, kind, title, year FROM titles WHERE (meta_source IS NULL OR meta_source = 'none') AND locked = '[]' AND id IN (SELECT title_id FROM files WHERE peer_id IS NULL) ORDER BY title LIMIT 500").all(),
  }));
  // Puts one file where the admin says; the scanner leaves it there. `auto` hands it back to the scanner.
  app.post('/api/admin/library/assign', { preHandler: requireAdmin }, async (req) => {
    const b = req.body || {}, file = String(b.path || '');
    // Only files the scanner itself came across; this is not a way to add any path on the server.
    const known = db.prepare('SELECT library_id FROM files WHERE path = ? AND peer_id IS NULL').get(file) || db.prepare("SELECT library_id FROM scan_issues WHERE path = ? AND reason != 'unreadable-folder'").get(file);
    if (!known) throw new HttpError(404, 'Dit bestand staat niet in een bibliotheek. Scan eerst opnieuw.');
    const lib = videoLibs().find((l) => l.id === known.library_id), root = lib && lib.roots.filter((r) => under(file, r)).sort((x, y) => y.length - x.length)[0];
    if (!root) throw new HttpError(404, 'De bibliotheek van dit bestand bestaat niet meer.');
    let st; try { st = await fs.promises.stat(file); } catch { throw new HttpError(409, 'Dit bestand is nu niet beschikbaar.'); }
    if (b.auto === true) db.prepare('UPDATE files SET pinned = 0, parse_v = 0 WHERE path = ? AND peer_id IS NULL').run(file);
    const reason = await processFile(lib, root, file, st, b.auto === true ? null : wantedPlace(lib, b));
    if (reason) throw new HttpError(409, REASONS[reason]);
    db.prepare('DELETE FROM scan_issues WHERE path = ?').run(file);
    pruneOrphans();
    const row = rowByPath(file);
    audit('library.match', { user: req.user, ip: req.ip, detail: path.basename(file) });
    scanAll({ only: path.dirname(file) });   // metadata and subtitles follow
    return { ok: true, fileId: row.id, titleId: row.title_id, episodeIds: episodesOf(row) };
  });
  // Reads every name again, e.g. after renaming habits changed. Files placed by hand stay put.
  app.post('/api/admin/library/reidentify', { preHandler: requireAdmin }, async () => {
    db.prepare('UPDATE files SET parse_v = 0 WHERE peer_id IS NULL AND pinned = 0').run();
    scanAll();
    return { started: true };
  });

  app.get('/api/admin/libraries', { preHandler: requireAdmin }, async () => ({
    libraries: db.prepare('SELECT * FROM libraries ORDER BY id').all().map((l) => ({
      ...l, paths: json(l.paths, []), shared: !!l.shared, trickplay: !!l.trickplay,
      files: l.type === 'music' ? db.prepare('SELECT COUNT(*) c FROM tracks WHERE library_id = ?').get(l.id).c : db.prepare('SELECT COUNT(*) c FROM files WHERE library_id = ?').get(l.id).c,
      titles: l.type === 'music' ? db.prepare('SELECT COUNT(DISTINCT album_id) c FROM tracks WHERE library_id = ?').get(l.id).c : db.prepare('SELECT COUNT(DISTINCT title_id) c FROM files WHERE library_id = ?').get(l.id).c,
    })),
    scan: scanState, ...status(),
  }));

  app.post('/api/admin/libraries', { preHandler: requireAdmin }, async (req) => {
    const { name, type, paths, shared = true } = req.body || {};
    if (!String(name || '').trim()) throw new HttpError(400, 'Geef de bibliotheek een naam.');
    if (!['movies', 'shows', 'music'].includes(type)) throw new HttpError(400, 'Kies films, series of muziek.');
    const info = db.prepare('INSERT INTO libraries (name, type, paths, shared, created_at) VALUES (?,?,?,?,?)')
      .run(String(name).trim(), type, JSON.stringify(cleanPaths(paths, type)), shared ? 1 : 0, now());
    onLibrariesChanged(); scanAll();
    return { id: info.lastInsertRowid };
  });

  app.put('/api/admin/libraries/:id', { preHandler: requireAdmin }, async (req) => {
    const lib = db.prepare('SELECT * FROM libraries WHERE id = ?').get(req.params.id);
    if (!lib) throw new HttpError(404, 'Bibliotheek niet gevonden.');
    const { name = lib.name, paths, shared = !!lib.shared, trickplay = !!lib.trickplay } = req.body || {};
    db.prepare('UPDATE libraries SET name = ?, paths = ?, shared = ?, trickplay = ? WHERE id = ?')
      .run(String(name).trim() || lib.name, paths ? JSON.stringify(cleanPaths(paths, lib.type, lib.id)) : lib.paths, shared ? 1 : 0, trickplay ? 1 : 0, lib.id);
    if (trickplay && !lib.trickplay) for (const fn of afterToggle) fn();
    if (paths) { onLibrariesChanged(); scanAll(); }
    return { ok: true };
  });

  app.delete('/api/admin/libraries/:id', { preHandler: requireAdmin }, async (req) => {
    db.prepare('DELETE FROM libraries WHERE id = ?').run(req.params.id);
    pruneOrphans(); onLibrariesChanged();
    return { ok: true };
  });

  app.post('/api/admin/scan', { preHandler: requireAdmin }, async () => ({ started: (scanAll(), true) }));
  app.get('/api/admin/scan', { preHandler: requireAdmin }, async () => scanState);

  // Folder picker for the admin GUI. Without a path: the first usual place that exists, plus the others as shortcuts.
  app.get('/api/admin/browse', { preHandler: requireAdmin }, async (req) => {
    const places = ['/media', '/mnt', '/data', '/srv', '/volume1', '/home'].filter((p) => { try { return fs.readdirSync(p).length > 0; } catch { return false; } });
    const dir = path.resolve(String(req.query.path || places[0] || '/'));
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch (e) { throw new HttpError(400, e.code === 'ENOENT' ? 'Deze map bestaat niet.' : e.code === 'EACCES' ? 'Kinoko mag deze map niet lezen. Geef de gebruiker waaronder Kinoko draait leesrechten.' : 'Kan deze map niet lezen.'); }
    const dirs = [];
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      let isDir = e.isDirectory();
      if (e.isSymbolicLink()) { try { isDir = fs.statSync(path.join(dir, e.name)).isDirectory(); } catch { isDir = false; } }
      if (isDir) dirs.push(e.name);
    }
    dirs.sort((a, b) => a.localeCompare(b));
    return { path: dir, parent: dir === '/' ? null : path.dirname(dir), dirs, places };
  });
}
