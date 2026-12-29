// Subtitles: sidecar files, embedded text tracks, and downloads from the
// keyless OpenSubtitles catalogue. Everything is served to clients as WebVTT.
import fs from 'node:fs';
import path from 'node:path';
import { db, json, HttpError } from './db.js';
import { config, dataPath } from './config.js';
import { run, shortLang } from './ffmpeg.js';
import { readBytes } from './peerdata.js';
import { langName, langFromWord, decodeText } from './languages.js';
import { requireUser } from './auth.js';
import { requireFile } from './access.js';
import { onScanFinished } from './library.js';
import { VIDEO_EXT } from './parse.js';
import { under } from './vanish.js';
import { issueTicket, useTicket, sessionOwner } from './tickets.js';

export { langName };

// ---------------------------------------------------------------------------
// Everything becomes WebVTT
// ---------------------------------------------------------------------------
/** SRT (or already-VTT) text → WebVTT. */
export function toVtt(text) {
  text = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  if (/^WEBVTT/.test(text)) return text;
  const body = text.split('\n').map((line) => (/-->/.test(line) ? line.replace(/(\d),(\d{3})/g, '$1.$2') : line)).join('\n')
    .replace(/\{\\[^}]*\}/g, '');
  return 'WEBVTT\n\n' + body.trim() + '\n';
}
const stampOf = (s) => { const ms = Math.max(0, Math.round(s * 1000)), p = (n, w = 2) => String(n).padStart(w, '0'); return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}.${p(ms % 1000, 3)}`; };
const cues = (list) => `WEBVTT\n\n${list.filter((c) => c.text && c.end > c.start).sort((a, b) => a.start - b.start).map((c) => `${stampOf(c.start)} --> ${stampOf(c.end)}\n${c.text}\n`).join('\n')}`;

/** ASS/SSA → WebVTT: the text and its line breaks; styling and drawings are dropped. */
export function assToVtt(text) {
  const time = (t) => { const m = String(t).trim().match(/^(\d+):(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?$/); return m ? m[1] * 3600 + m[2] * 60 + Number(m[3]) + (m[4] ? Number(`0.${m[4]}`) : 0) : NaN; };
  let fields = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'], events = false;
  const out = [];
  for (const line of text.replace(/^\ufeff/, '').split(/\r\n?|\n/)) {
    if (/^\s*\[/.test(line)) { events = /^\s*\[events\]/i.test(line); continue; }
    if (!events) continue;
    const f = line.match(/^\s*Format:\s*(.*)$/i); if (f) { fields = f[1].split(',').map((x) => x.trim().toLowerCase()); continue; }
    const d = line.match(/^\s*Dialogue:\s*(.*)$/i); if (!d) continue;
    // Only the last field may contain commas.
    const parts = d[1].split(','), row = {}; fields.forEach((k, i) => { row[k] = i === fields.length - 1 ? parts.slice(i).join(',') : parts[i]; });
    if (/\{[^}]*\\p[1-9]/.test(row.text || '')) continue;
    out.push({ start: time(row.start), end: time(row.end), text: String(row.text || '').replace(/\{[^}]*\}/g, '').replace(/\\N/g, '\n').replace(/\\n|\\h/g, ' ').replace(/\n{2,}/g, '\n').trim() });
  }
  return cues(out);
}
/** MicroDVD ("{frame}{frame}text|text") → WebVTT. */
export function microDvdToVtt(text, fps) {
  const out = []; let rate = fps > 0 ? fps : 23.976;
  for (const line of text.replace(/^\ufeff/, '').split(/\r\n?|\n/)) {
    const m = line.match(/^\{(\d+)\}\{(\d+)\}(.*)$/); if (!m) continue;
    // By convention the first line may give the frame rate.
    if (m[1] === m[2] && /^\d+([.,]\d+)?$/.test(m[3].trim())) { rate = Number(m[3].replace(',', '.')) || rate; continue; }
    out.push({ start: m[1] / rate, end: m[2] / rate, text: m[3].replace(/\{[^}]*\}/g, '').split('|').join('\n').trim() });
  }
  return cues(out);
}
const MICRODVD = /^\ufeff?\s*\{\d+\}\{\d+\}/;
function render(sub, buf) {
  const text = decodeText(buf, sub.lang), ext = path.extname(sub.path).toLowerCase();
  if (ext === '.ass' || ext === '.ssa') return assToVtt(text);
  if (MICRODVD.test(text)) return microDvdToVtt(text, json(db.prepare('SELECT streams FROM files WHERE id = ?').get(sub.file_id)?.streams, {}).fps);
  return toVtt(text);
}

// ---------------------------------------------------------------------------
// Files next to the video
// ---------------------------------------------------------------------------
const SUB_EXT = /\.(srt|vtt|ass|ssa|sub)$/i;
const SUB_DIR = /^(?:subs?|subtitles?|ondertitel(?:s|ing)|untertitel|sous-titres|subt[ií]tulos)$/i;
const FORCED = /^(?:forced|foreign|geforceerd)$/i, SDH = /^(?:sdh|cc|hoh|hearing|impaired)$/i, SKIP = /^(?:default|\d+|hi|hearing|impaired|full)$/i;

/** What the part of a subtitle's name after the film's name says: language, forced, for the hard of hearing, and other words. */
export function readSubName(rest) {
  const words = String(rest).split(/[\s._()[\]+-]+/).filter(Boolean);
  const out = { lang: 'und', region: '', forced: words.some((w) => FORCED.test(w)), sdh: words.some((w) => SDH.test(w)), title: '' };
  // The last word that is a language counts. "hi" is Hindi in a list of codes, but in practice nearly always "hearing impaired".
  let at = -1;
  for (let i = words.length - 1; i >= 0 && at < 0; i--) if (!/^hi$/i.test(words[i]) && langFromWord(words[i])) at = i;
  if (words.some((w) => /^hi$/i.test(w))) out.sdh = true;
  if (at >= 0) {
    // "pt-BR", "zh-TW": the second half is the country, although "br" could be read as a language too.
    if (at > 0 && /^[A-Za-z]{2}$/.test(words[at]) && /^[a-z]{2}$/i.test(words[at - 1]) && langFromWord(words[at - 1]) && !/^hi$/i.test(words[at - 1])) at--;
    out.lang = langFromWord(words[at]);
    if (/^(?:[A-Z]{2}|Hans|Hant|419)$/i.test(words[at + 1] || '') && words[at].length === 2 && !/^(?:hi|cc)$/i.test(words[at + 1])) out.region = words[at + 1].toUpperCase();
  }
  out.title = words.filter((w, i) => i !== at && !(out.region && i === at + 1) && !FORCED.test(w) && !SDH.test(w) && !SKIP.test(w)).join(' ');
  return out;
}
const labelOf = (s) => `${langName(s.lang)}${s.region ? ` (${s.region})` : ''}${s.forced ? ' (geforceerd)' : ''}${s.sdh ? ' (SDH)' : ''}${s.title ? ` · ${s.title}` : ''}`;

/** Which of these videos (names without extension) does the subtitle `base` belong to? Returns { stem, rest } or null. */
export function matchSub(base, stems) {
  const low = base.toLowerCase();
  // The longest name wins: "Film 2.nl.srt" is not for "Film.mkv" when "Film 2.mkv" is there.
  for (const stem of [...stems].sort((a, b) => b.length - a.length)) {
    if (!low.startsWith(stem.toLowerCase())) continue;
    const rest = base.slice(stem.length);
    if (!rest) return { stem, rest };
    if (/^[\p{L}\p{N}]/u.test(rest)) continue;
    const info = readSubName(rest);
    // "Film 2.srt" next to "Film.mkv" is for a film we do not have.
    if (info.lang !== 'und' || info.forced || info.sdh || (rest[0] === '.' && info.title)) return { stem, rest };
  }
  return null;
}

/** All subtitle files for the videos in one folder: Map of video path → [{ path, rest }]. Null when the folder cannot be read. */
async function subsInFolder(dir, isRoot) {
  let entries; try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return null; }
  const stemOf = (n) => path.basename(n, path.extname(n)), isVideo = (e) => !e.isDirectory() && VIDEO_EXT.has(path.extname(e.name).toLowerCase());
  const videos = new Map(entries.filter(isVideo).map((e) => [stemOf(e.name), []]));
  const only = videos.size === 1 && !isRoot ? [...videos.keys()][0] : null;
  const take = (folder, name) => {
    if (!SUB_EXT.test(name) || name.startsWith('.')) return;
    const base = name.replace(SUB_EXT, ''), m = matchSub(base, videos.keys());
    if (m) videos.get(m.stem).push({ path: path.join(folder, name), rest: m.rest });
    else if (only) videos.get(only).push({ path: path.join(folder, name), rest: base });   // "English.srt" in a film's own folder
  };
  for (const e of entries) {
    if (!e.isDirectory()) take(dir, e.name);
    else if (SUB_DIR.test(e.name)) {
      const sub = path.join(dir, e.name);
      let inner = []; try { inner = await fs.promises.readdir(sub, { withFileTypes: true }); } catch { return null; }
      for (const i of inner) {
        if (!i.isDirectory()) take(sub, i.name);
        // Subs/<name of the episode>/2_English.srt
        else if (videos.has(i.name)) { let deep = []; try { deep = await fs.promises.readdir(path.join(sub, i.name)); } catch { return null; } for (const n of deep) if (SUB_EXT.test(n)) videos.get(i.name).push({ path: path.join(sub, i.name, n), rest: n.replace(SUB_EXT, '') }); }
      }
    }
  }
  return new Map(entries.filter((e) => isVideo(e)).map((e) => [path.join(dir, e.name), videos.get(stemOf(e.name))]));
}

const addStmt = db.prepare('INSERT INTO subtitles (file_id, lang, label, path, source, forced, sdh) VALUES (?,?,?,?,?,?,?)');

/** Makes the table match the subtitle files on disk: new ones in, deleted ones out. */
async function syncSidecars(file, list) {
  const known = new Map(db.prepare("SELECT id, path, label FROM subtitles WHERE file_id = ? AND source = 'sidecar'").all(file.id).map((r) => [r.path, r]));
  for (const { path: p, rest } of list) {
    const info = readSubName(rest), prev = known.get(p);
    known.delete(p);
    if (prev) { if (prev.label !== labelOf(info)) db.prepare('UPDATE subtitles SET lang = ?, label = ?, forced = ?, sdh = ? WHERE id = ?').run(info.lang, labelOf(info), info.forced ? 1 : 0, info.sdh ? 1 : 0, prev.id); continue; }
    if (/\.sub$/i.test(p)) {
      // .sub is either text (MicroDVD) or the pictures of a DVD; only text can be shown.
      let head = ''; try { const fh = await fs.promises.open(p); try { head = (await fh.read(Buffer.alloc(200), 0, 200, 0)).buffer.toString('latin1'); } finally { await fh.close(); } } catch { continue; }
      if (!MICRODVD.test(head.replace(/^ï»¿/, ''))) continue;
    }
    addStmt.run(file.id, info.lang, labelOf(info), p, 'sidecar', info.forced ? 1 : 0, info.sdh ? 1 : 0);
  }
  for (const r of known.values()) db.prepare('DELETE FROM subtitles WHERE id = ?').run(r.id);
}

/** Extracts the embedded text tracks of a file, in one pass over it. Returns false when that did not work. */
async function extractEmbedded(file) {
  const tracks = (json(file.streams, { subs: [] }).subs || []).filter((s) => s.text)
    // The name changes with the file, so a replaced film never shows the old one's lines.
    .map((s) => ({ ...s, out: dataPath('subs', `${file.id}-${file.mtime.toString(36)}-${file.size.toString(36)}-e${s.index}.vtt`) }));
  if (!tracks.length) return true;
  const ff = (list) => run(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', file.path, ...list.flatMap((s) => ['-map', `0:s:${s.index}`, '-f', 'webvtt', s.out])], { timeout: 15 * 60_000 });
  const todo = tracks.filter((s) => !fs.existsSync(s.out));
  let ok = true;
  if (todo.length) {
    const r = await ff(todo);
    if (r.code !== 0) {
      for (const s of todo) await fs.promises.rm(s.out, { force: true });
      // One broken track spoils the whole run; try them one by one.
      if (todo.length > 1 && r.code !== null) { for (const s of todo) if ((await ff([s])).code !== 0) { await fs.promises.rm(s.out, { force: true }); ok = false; } } else ok = false;
    }
  }
  const have = new Set(db.prepare('SELECT path FROM subtitles WHERE file_id = ?').all(file.id).map((r) => r.path));
  if (!db.prepare('SELECT 1 FROM files WHERE id = ?').get(file.id)) return true;   // removed meanwhile
  for (const s of tracks) {
    if (have.has(s.out) || !fs.existsSync(s.out)) continue;
    const info = { lang: s.lang, region: '', forced: s.forced, sdh: /\b(sdh|cc|hearing)\b/i.test(s.title), title: s.title.replace(/^\W*(?:sdh|cc|forced)\W*$/i, '') };
    addStmt.run(file.id, s.lang, labelOf(info), s.out, 'embedded', info.forced ? 1 : 0, info.sdh ? 1 : 0);
  }
  return ok;
}

/** Brings the subtitles of these files up to date. */
export async function indexSubtitles(files) {
  const byDir = new Map(), roots = new Set(db.prepare('SELECT paths FROM libraries').all().flatMap((l) => json(l.paths, [])));
  for (const f of files) { const d = path.dirname(f.path); if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(f); }
  for (const [dir, list] of byDir) {
    const subs = await subsInFolder(dir, roots.has(dir));
    for (const f of list) {
      try {
        if (subs && subs.has(f.path)) await syncSidecars(f, subs.get(f.path));
        // 1 = done, 0, -1, -2 = tries so far: a file that keeps failing is not read again at every scan.
        if (f.subs_done <= 0 && f.subs_done > -3) { const ok = await extractEmbedded(f); db.prepare('UPDATE files SET subs_done = ? WHERE id = ? AND mtime = ?').run(ok ? 1 : f.subs_done - 1, f.id, f.mtime); }
      } catch (e) { console.error('[subs]', f.path, e.message); }
    }
  }
}

/** Extracted and downloaded subtitles that no file points at any more. */
function sweepSubs() {
  const used = new Set(db.prepare("SELECT path FROM subtitles WHERE source != 'sidecar'").all().map((r) => r.path));
  let names = []; try { names = fs.readdirSync(dataPath('subs')); } catch { return; }
  for (const n of names) { const p = dataPath('subs', n); try { if (!used.has(p) && Date.now() - fs.statSync(p).mtimeMs > 3600_000) fs.unlinkSync(p); } catch { /* gone already */ } }
}

onScanFinished(async (state) => {
  state.phase = 'ondertitels';
  await indexSubtitles(db.prepare('SELECT * FROM files WHERE peer_id IS NULL AND missing_since IS NULL').all().filter((f) => !state.only || under(f.path, state.only)));
  if (!state.only) sweepSubs();
});

// ---------------------------------------------------------------------------
// Online search (OpenSubtitles through the public Stremio add-on: no key)
// ---------------------------------------------------------------------------
const OS = 'https://opensubtitles-v3.strem.io';

function imdbRef(file) {
  const t = db.prepare('SELECT kind, imdb_id FROM titles WHERE id = ?').get(file.title_id);
  if (!t || !t.imdb_id) return null;
  if (t.kind === 'movie') return `movie/${t.imdb_id}`;
  const e = db.prepare('SELECT season, episode FROM episodes WHERE id = ?').get(file.episode_id);
  return e ? `series/${t.imdb_id}:${e.season}:${e.episode}` : null;
}

export async function searchOnline(file, langs) {
  const ref = imdbRef(file);
  if (!ref) throw new HttpError(409, 'Deze titel heeft geen IMDb-koppeling; zonder kan er niet gezocht worden.');
  let res;
  try {
    const r = await fetch(`${OS}/subtitles/${ref}.json`, { headers: { 'User-Agent': 'Kinoko/0.1' }, signal: AbortSignal.timeout(20000) });
    res = r.ok ? await r.json() : null;
  } catch { res = null; }
  if (!res) throw new HttpError(502, 'De ondertitelbron is nu niet bereikbaar.');
  const want = new Set(langs);
  const seen = new Map();
  const out = [];
  for (const s of res.subtitles || []) {
    const lang = shortLang(s.lang);
    if (want.size && !want.has(lang)) continue;
    const n = (seen.get(lang) || 0) + 1; seen.set(lang, n);
    if (n > 6) continue;
    out.push({ id: String(s.id), lang, label: `${langName(lang)} #${n}`, url: s.url });
  }
  return out.sort((a, b) => langs.indexOf(a.lang) - langs.indexOf(b.lang));
}

/** An address on the subtitle source's own domain; "iets-strem.io" is somebody else's. */
export const isStremio = (url) => /^https:\/\/(?:[a-z0-9-]+\.)*strem\.io\//.test(String(url));

export async function downloadOnline(file, { url, lang }) {
  if (!isStremio(url)) throw new HttpError(400, 'Onbekende ondertitelbron.');
  let buf;
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'Kinoko/0.1' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(String(r.status));
    buf = await readBytes(r, 3 * 1024 * 1024) || Buffer.alloc(0);
  } catch { throw new HttpError(502, 'Downloaden van de ondertitel is mislukt.'); }
  if (buf.length > 3 * 1024 * 1024 || !/-->/.test(buf.toString('latin1'))) throw new HttpError(502, 'Dit bestand is geen geldige ondertitel.');
  const l = shortLang(lang);
  const n = db.prepare("SELECT COUNT(*) c FROM subtitles WHERE file_id = ? AND source = 'online' AND lang = ?").get(file.id, l).c + 1;
  const out = dataPath('subs', `${file.id}-o-${l}-${Date.now()}.vtt`);
  await fs.promises.writeFile(out, toVtt(decodeText(buf, l)));
  const info = addStmt.run(file.id, l, `${langName(l)} (gedownload${n > 1 ? ' ' + n : ''})`, out, 'online', 0, 0);
  return { id: Number(info.lastInsertRowid), lang: l };
}

let remote = null;
/** federation.js registers how to search/download for files on a linked server. */
export const setRemoteSubs = (impl) => { remote = impl; };

export default async function routes(app) {
  // Ticket in the path: players fetch subtitle tracks without auth headers.
  app.get('/api/subs/:id/:ticket.vtt', async (req, reply) => {
    const s = db.prepare('SELECT * FROM subtitles WHERE id = ?').get(Number(req.params.id));
    // The ticket must be for the very file this subtitle belongs to.
    const use = useTicket(req.params.ticket, 'file');
    if (!s || !use || use.id !== s.file_id) throw new HttpError(404, 'Ondertitel niet gevonden.');
    let buf; try { buf = await fs.promises.readFile(s.path); } catch { throw new HttpError(404, 'Ondertitelbestand ontbreekt.'); }
    return reply.header('Content-Type', 'text/vtt; charset=utf-8').header('Access-Control-Allow-Origin', '*').send(render(s, buf));
  });

  app.get('/api/files/:id/subtitles/search', { preHandler: requireUser }, async (req) => {
    const file = requireFile(req.user, req.params.id, 'Bestand niet gevonden.');
    const langs = String(req.query.langs || 'nl,en').split(',').map((s) => s.trim()).filter(Boolean);
    if (file.peer_id) { if (!remote) throw new HttpError(501, 'Niet beschikbaar.'); return remote.search(file, langs); }
    return { results: await searchOnline(file, langs) };
  });
  app.post('/api/files/:id/subtitles/download', { preHandler: requireUser }, async (req) => {
    const file = requireFile(req.user, req.params.id, 'Bestand niet gevonden.');
    if (file.peer_id) { if (!remote) throw new HttpError(501, 'Niet beschikbaar.'); return remote.download(file, req.body || {}, sessionOwner(req.user)); }
    const sub = await downloadOnline(file, req.body || {});
    const row = db.prepare('SELECT id, lang, label, source FROM subtitles WHERE id = ?').get(sub.id);
    return { subtitle: { ...row, url: `/api/subs/${row.id}/${issueTicket(sessionOwner(req.user), { kind: 'file', id: file.id })}.vtt` } };
  });
}
