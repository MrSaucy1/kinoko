// Playback: direct streaming with Range support, and on-demand HLS: the
// original picture in another wrapping (remux) or a conversion (hardware
// accelerated where the box allows it). decide.js chooses between them.
import { Readable } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { db, now, json, randomToken, sha256, HttpError, settings } from './db.js';
import { config, dataPath } from './config.js';
import { activeBackend, detectHardware, usesHardware, probe } from './ffmpeg.js';
import { requireUser, requireAdmin, onAccessChange } from './auth.js';
import { notifyUser } from './events.js';
import { emit } from './webhooks.js';
import { decide, isV2, rangeOf } from './decide.js';
import { keyframes, pieces } from './keyframes.js';
import { splitFragments, TIME_OFFSET } from './fragments.js';
import playerPrefs from './playerprefs.js';
import { plain, plainPlay } from './plain.js';
import { requireFile, requireTitle, scopeFor, canSeeExtra, canSeeFile } from './access.js';
import { alsoInFile } from './titles.js';
import { logWatch } from './watchlog.js';
import { trackPlay, touchPlay, endPlays, setStopper, stopStream, playOfHls } from './activity.js';
import { issueTicket, revokeTicket, useTicket, onFirstUse, hold, allowed, ownerKey, sessionOwner, finishTicket } from './tickets.js';

export const SEG = 4; // seconds per HLS segment
export const QUALITIES = { __proto__: null,
  1080: { height: 1080, video: 8_000_000, label: '1080p · 8 Mbps' },
  720: { height: 720, video: 4_000_000, label: '720p · 4 Mbps' },
  480: { height: 480, video: 1_500_000, label: '480p · 1,5 Mbps' },
  360: { height: 360, video: 700_000, label: '360p · 0,7 Mbps' },
};

const MIME = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.avi': 'video/x-msvideo', '.mov': 'video/quicktime', '.ts': 'video/mp2t' };

export function sendFile(req, reply, file, { download = false, type = null } = {}) {
  let st; try { st = fs.statSync(file); } catch { throw new HttpError(404, 'Bestand niet gevonden op schijf.'); }
  const total = st.size, etag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`, modified = new Date(Math.floor(st.mtimeMs / 1000) * 1000).toUTCString();
  reply.header('Accept-Ranges', 'bytes').header('ETag', etag).header('Last-Modified', modified).header('Content-Type', type || MIME[path.extname(file).toLowerCase()] || 'application/octet-stream');
  if (download) reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`);
  // HEAD asks for the headers alone; Fastify would otherwise read the whole file to answer it.
  const body = (range) => (req.method === 'HEAD' ? Readable.from([]) : fs.createReadStream(file, range));
  // A download that goes on after the file was replaced starts again, instead of gluing two files together.
  const same = !req.headers['if-range'] || req.headers['if-range'] === etag || req.headers['if-range'] === modified;
  const range = same && total > 0 ? /^bytes=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(req.headers.range || '') : null;
  // Anything that is not one well-formed range (several at once, back to front) is ignored, as the standard says.
  if (range && (range[1] || range[2]) && !(range[1] && range[2] && Number(range[1]) > Number(range[2]))) {
    const start = range[1] ? Number(range[1]) : Math.max(0, total - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), total - 1) : total - 1;
    if (start >= total) return reply.code(416).header('Content-Range', `bytes */${total}`).send();
    reply.code(206).header('Content-Range', `bytes ${start}-${end}/${total}`).header('Content-Length', end - start + 1);
    return reply.send(body({ start, end }));
  }
  reply.header('Content-Length', total);
  return reply.send(body());
}

// ---------------------------------------------------------------------------
// HLS sessions: remuxes and conversions
// ---------------------------------------------------------------------------
// A session is one ffmpeg and what it makes; a view is one viewer's address for it. Usually there is one of each,
// but people who watch together share a session. Access is a matter of the view, places are counted per session.
const sessions = new Map();
const views = new Map();
const uses = (s, key) => [...s.views].some((v) => ownerKey(v.owner) === key);

// How many conversions may run at once. Each one is an ffmpeg that takes real processor time and
// memory; a server that starts one for everybody who asks ends up playing for nobody.
const CORES = Math.max(1, os.cpus().length);
const autoTotal = () => (usesHardware() ? Math.max(4, CORES) : Math.max(2, Math.ceil(CORES / 2)));
const chosen = (key, max) => { const n = Number(settings.get(key, 0)); return Number.isInteger(n) && n >= 1 && n <= max ? n : 0; };
export function transcodeLimits() {
  const auto = { total: autoTotal(), perUser: 3, music: Math.max(1, Math.min(4, Math.floor(CORES / 2))) };
  const total = chosen('max_transcodes', 64) || auto.total;
  return { total, perUser: Math.min(total, chosen('max_transcodes_user', 64) || auto.perUser), music: chosen('max_music_transcodes', 16) || auto.music, auto,
    set: { total: chosen('max_transcodes', 64), perUser: chosen('max_transcodes_user', 64), music: chosen('max_music_transcodes', 16) } };
}
/** Takes up a place: an encoder that runs, or one that is about to (a player asks for its first segment within seconds). */
const occupies = (s) => !!s.proc || s.starting || (!s.procSeen && Date.now() - s.createdAt < 30_000);
/**
 * A remux copies the picture and at most converts sound, so four of them count as one conversion. The house has one
 * conversion's worth of room more than its limit, for remuxes; as an account never gets that extra, however many
 * remuxes it starts there is still room for somebody else. Does one more (light or not) fit?
 */
const LIGHT = 4;
const load = (list) => { const lights = list.filter((s) => s.remux).length; return { full: list.length - lights, all: list.length - lights + lights / LIGHT }; };
function fitsHouse(light, max, list) { const now = load(list); return light ? now.all + 1 / LIGHT <= max + 1 : now.full < max && now.all <= max; }
function fitsAccount(light, max, list) { return load(list).all + (light ? 1 / LIGHT : 1) <= max; }
function hasPlace(light, except = null) {
  const { total } = transcodeLimits();
  const fits = () => fitsHouse(light, total, [...sessions.values()].filter((s) => s !== except && occupies(s)));
  if (fits()) return true;
  // Full: encoders nobody has asked anything of for a while make room first. They start again when needed.
  for (const s of sessions.values()) if (s !== except && s.proc && Date.now() - s.lastAccess > 45_000) stopProc(s);
  return fits();
}
function requirePlace(owner, light) {
  const lim = transcodeLimits();
  if (!hasPlace(light)) throw new HttpError(503, `De server is al bezig met het maximale aantal omzettingen (${lim.total}). Kies "Origineel" of probeer het over een paar minuten opnieuw.`);
  requireShare(owner, light, lim);
}
function hasShare(key, light, lim = transcodeLimits(), except = null) {
  const theirs = () => [...sessions.values()].filter((s) => s !== except && occupies(s) && uses(s, key)), fits = () => fitsAccount(light, lim.perUser, theirs());
  if (fits()) return true;
  for (const s of theirs()) if (s.proc && Date.now() - s.lastAccess > 45_000) stopProc(s);
  return fits();
}
/** Does one more fit within what one account (or linked server) may use? */
function requireShare(owner, light, lim = transcodeLimits()) {
  if (!hasShare(ownerKey(owner), light, lim)) throw new HttpError(503, `Er lopen al ${lim.perUser} omzettingen voor dit account. Stop er eerst een, of kies "Origineel".`);
}
const segPath = (s, n) => path.join(s.dir, `${String(n).padStart(5, '0')}.${s.remux ? 'm4s' : 'ts'}`);
const segStart = (s, n) => (s.starts ? s.starts[Math.min(n, s.segCount - 1)] : n * SEG);

/**
 * HDR (PQ/HLG) sources are tone-mapped to SDR while transcoding, otherwise the
 * picture comes out grey and washed. `filters` says what this ffmpeg can do.
 *   software: zscale + tonemap (needs libzimg)   VA-API: tonemap_vaapi on the GPU
 */
export const SW_TONEMAP = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv';

/** ffmpeg argument sets to try in order: full hardware → hardware encode → software. */
export function pipelines(backend, s, filters = {}) {
  const h = s.height;
  // Software tone-mapping, used by the software pipeline and by "hardware encode only" ones.
  const tm = s.hdr && filters.zscale && filters.tonemap ? `${SW_TONEMAP},` : '';
  const sw = { name: tm ? 'software+tonemap' : 'software', pre: [], vf: `${tm}scale=-2:${h},format=yuv420p`, enc: ['-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-sc_threshold', '0'] };
  // If the tone-mapping chain itself fails on this build, plain software still gives a picture.
  const plain = { name: 'software', pre: [], vf: `scale=-2:${h},format=yuv420p`, enc: sw.enc };
  const all = [...hardwarePipelines(backend, s, filters, tm, sw), ...(tm ? [plain] : [])];
  // Deinterlacing and drawing subtitles into the picture happen in ordinary memory, so decoding does too.
  const list = s.interlaced || Number.isInteger(s.burn) ? all.filter((p) => !p.pre.includes('-hwaccel')) : all;
  return s.interlaced ? list.map((p) => ({ ...p, vf: `yadif=deint=interlaced,${p.vf}` })) : list;
}

function hardwarePipelines(backend, s, filters, tm, sw) {
  const h = s.height;
  const dev = backend.device || '/dev/dri/renderD128';
  switch (backend.id) {
    case 'vaapi': return [
      // With HDR and no tonemap_vaapi, the all-GPU path would give washed colours: skip straight to the next.
      ...(s.hdr && !filters.tonemap_vaapi ? [] : [{ name: s.hdr ? 'vaapi+tonemap' : 'vaapi', pre: ['-hwaccel', 'vaapi', '-hwaccel_device', dev, '-hwaccel_output_format', 'vaapi'],
        vf: s.hdr ? `tonemap_vaapi=format=nv12:t=bt709:m=bt709:p=bt709,scale_vaapi=w=-2:h=${h}:format=nv12` : `scale_vaapi=w=-2:h=${h}:format=nv12`, enc: ['-c:v', 'h264_vaapi'] }]),
      { name: 'vaapi-encode', pre: ['-vaapi_device', dev], vf: `${tm}scale=-2:${h},format=nv12,hwupload`, enc: ['-c:v', 'h264_vaapi'] },
      sw];
    case 'qsv': return [
      // Quick Sync has no tone-mapping filter we can rely on; HDR goes through software filters + QSV encode.
      ...(s.hdr ? [] : [{ name: 'qsv', pre: ['-hwaccel', 'qsv', '-hwaccel_output_format', 'qsv'], vf: `scale_qsv=w=-1:h=${h}:format=nv12`, enc: ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-forced_idr', '1'] }]),
      { name: 'qsv-encode', pre: [], vf: `${tm}scale=-2:${h},format=nv12`, enc: ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-forced_idr', '1'] },
      sw];
    case 'nvenc': return [
      ...(s.hdr ? [] : [{ name: 'nvenc', pre: ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda'], vf: `scale_cuda=-2:${h}:format=yuv420p`, enc: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-forced-idr', '1'] }]),
      { name: 'nvenc-encode', pre: [], vf: `${tm}scale=-2:${h},format=yuv420p`, enc: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-forced-idr', '1'] },
      sw];
    case 'v4l2m2m': return [{ name: 'v4l2m2m', pre: [], vf: `${tm}scale=-2:${h},format=yuv420p`, enc: ['-c:v', 'h264_v4l2m2m'] }, sw];
    default: return [sw];
  }
}

/** The picture filters, with picture subtitles (PGS, DVD) drawn on top when asked for. */
export function videoFilter(s, pipe) {
  if (!Number.isInteger(s.burn)) return ['-vf', pipe.vf, '-map', '0:V:0'];
  const up = pipe.vf.endsWith(',hwupload') ? ',hwupload' : '', base = up ? pipe.vf.slice(0, -up.length) : pipe.vf;
  // The subtitle canvas is as wide as the film but may be higher (black bars cut off): line up the bottoms.
  return ['-filter_complex', `[0:V:0]${base}[v];[0:s:${s.burn}]scale=${s.width}:-2[t];[v][t]overlay=x=(W-w)/2:y=H-h:eof_action=pass${up ? ',format=nv12,hwupload' : ',format=yuv420p'}[out]`, '-map', '[out]'];
}

function ffArgs(s, pipe, startSeg) {
  const t = startSeg * SEG;
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    ...pipe.pre, '-ss', String(t), '-i', s.file,
    ...videoFilter(s, pipe), '-map', `0:a:${s.audio}?`, '-sn', '-dn',
    ...pipe.enc,
    '-b:v', String(s.video), '-maxrate', String(s.video), '-bufsize', String(s.video * 2),
    '-g', '9999', '-force_key_frames', `expr:gte(t,n_forced*${SEG})`,
    ...soundArgs(s),
    '-max_muxing_queue_size', '2048', '-output_ts_offset', String(t),
    '-f', 'hls', '-hls_time', String(SEG), '-hls_list_size', '0', '-hls_segment_type', 'mpegts',
    '-hls_flags', 'temp_file+independent_segments', '-start_number', String(startSeg),
    '-hls_segment_filename', path.join(s.dir, '%05d.ts'), path.join(s.dir, 'ff.m3u8'),
  ];
}
const soundArgs = (s) => ['-c:a', 'aac', '-ac', String(s.channels), '-ar', '48000', '-b:a', s.channels > 2 ? '384k' : '160k'];

/**
 * Copies the picture into fragments, one per keyframe; fragments.js makes the pieces. Reading starts a little
 * before the wanted piece (what comes too early is thrown away), because a seek lands on a keyframe at or before
 * the time asked for, not exactly on it. That also lets converted sound run on smoothly over the join.
 */
export function remuxArgs(s, startSeg, back = s.container === 'ts' ? 2 : 0.01) {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-copyts', '-start_at_zero',
    ...(startSeg ? ['-ss', Math.max(0, s.starts[startSeg] - back).toFixed(3), '-noaccurate_seek'] : []), '-i', s.file,
    '-map', '0:V:0', '-map', `0:a:${s.audio}?`, '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-c:v', 'copy', ...(s.vcodec === 'hevc' ? ['-tag:v', 'hvc1'] : []), // AAC from a transport stream carries its description in every packet; MP4 wants it once.
    ...(s.copyAudio ? ['-c:a', 'copy', ...(s.container === 'ts' && s.acodec === 'aac' ? ['-bsf:a', 'aac_adtstoasc'] : [])] : soundArgs(s)),
    '-max_muxing_queue_size', '2048', '-output_ts_offset', String(TIME_OFFSET), '-avoid_negative_ts', 'disabled', '-strict', '-2',
    // Without an edit list the times in the fragments are the real ones; browsers ignore edit lists here.
    '-f', 'mp4', '-movflags', '+frag_keyframe+empty_moov+default_base_moof+frag_discont+delay_moov', '-use_editlist', '0', 'pipe:1',
  ];
}

function stopProc(s) {
  if (s.proc) { const p = s.proc; s.proc = null; try { p.kill('SIGCONT'); p.kill('SIGKILL'); } catch { /* already gone */ } }
  s.paused = false;
}

const pipelinesFor = async (s) => (s.remux ? [{ name: 'remux' }] : pipelines(await activeBackend(), s, (await detectHardware()).filters));

async function startProc(s, startSeg, back) {
  stopProc(s);
  // Two requests may get here at once, and the session may be closed meanwhile; only the last one starts an encoder.
  const turn = ++s.turn;
  s.starting = true;
  let list;
  try { list = await pipelinesFor(s); await fs.promises.mkdir(s.dir, { recursive: true }); } finally { if (turn === s.turn) s.starting = false; }
  if (s.closed || turn !== s.turn) return;
  s.procSeen = true;
  const pipe = list[Math.min(s.pipeIndex, list.length - 1)];
  s.pipeline = pipe.name; s.procStart = startSeg; s.head = startSeg - 1; s.exited = false; s.stderr = '';
  const proc = spawn(config.ffmpeg, s.remux ? remuxArgs(s, startSeg, back) : ffArgs(s, pipe, startSeg), { stdio: ['ignore', s.remux ? 'pipe' : 'ignore', 'pipe'] });
  s.proc = proc;
  proc.stderr.on('data', (d) => { if (s.stderr.length < 4000) s.stderr += d; });
  const ended = new Promise((resolve) => { proc.on('error', (e) => { if (s.proc === proc) s.stderr += String(e); resolve(-1); }); proc.on('close', resolve); });
  const over = (code) => { if (s.proc === proc) { s.proc = null; s.exited = true; s.exitCode = code; } };
  if (!s.remux) { ended.then(over); return; }
  splitFragments(proc.stdout, {
    starts: s.starts, from: startSeg, init: path.join(s.dir, 'init.mp4'), part: path.join(s.dir, `${turn}.part`),
    file: (n) => segPath(s, n), gate: (n) => waitTurn(s, proc, n), finished: async () => (await ended) === 0 && s.proc === proc,
  }).then(async (first) => {
    const code = await ended;
    if (s.proc !== proc) return;
    // Landed past the wanted keyframe (some files have a loose index): begin further back, once.
    if (code === 0 && first !== startSeg && startSeg && back === undefined) { startProc(s, startSeg, 15).catch(() => {}); return; }
    over(first < 0 && code === 0 ? -1 : code);
  }).catch((e) => { try { proc.kill('SIGKILL'); } catch { /* gone */ } if (s.proc === proc) s.stderr += e.message; over(-1); });
}

/** Holds a remux up while it is far ahead of the viewer; ffmpeg waits for us to read on. */
async function waitTurn(s, proc, n) {
  while (s.proc === proc && farAhead(s, n)) { s.paused = true; await new Promise((r) => setTimeout(r, 250)); }
  if (s.proc === proc) s.paused = false;
}
const AHEAD = 180, BEHIND = 300;   // seconds of film kept ready after and before the place the viewer is at
const NEAR = 2;                    // pieces around a viewer that always stay
const MB = 1024 * 1024;
/** The same, in bytes per session: a 4K film fills a small disk long before three minutes are ready. */
export const SPACE = {
  ahead: 400 * MB, behind: 200 * MB,
  /** Fewer bytes left than there should be? Then only what is needed right now is made and kept. */
  low() {
    if (Date.now() - measured.at > 2000) {
      measured.at = Date.now();
      try { const d = fs.statfsSync(dataPath('transcode')); measured.low = d.bavail * d.bsize < Math.min(1024 * MB, d.blocks * d.bsize / 10); } catch { measured.low = false; }
    }
    return measured.low;
  },
};
const measured = { at: 0, low: false };
const sizeOf = (s, n) => { try { return fs.statSync(segPath(s, n)).size; } catch { return 0; } };
/** Is piece n further than needed from the viewers? What somebody waits for, and one more, is always made. */
function farAhead(s, n) {
  const at = Math.max(s.lastRequested, s.procStart, ...[...s.views].filter((v) => v.waiting).map((v) => v.lastRequested));
  if (n <= at + 1) return false;
  if (segStart(s, n) - segStart(s, at) > AHEAD || SPACE.low()) return true;
  let bytes = 0; for (let k = at + 1; k < n; k++) if ((bytes += sizeOf(s, k)) > SPACE.ahead) return true;
  return false;
}

function advanceHead(s) { while (fs.existsSync(segPath(s, s.head + 1))) s.head++; }

/** Resuming after a long pause needs a place again; wait a little for one. */
async function waitForPlace(s) {
  const fits = () => hasPlace(s.remux, s) && [...new Set([...s.views].map((v) => ownerKey(v.owner)))].every((key) => hasShare(key, s.remux, undefined, s));
  for (const until = Date.now() + 20_000; !s.proc && !s.starting && !fits();) {
    if (s.closed) throw new HttpError(404, 'Afspeelsessie verlopen.');
    if (Date.now() > until) throw new HttpError(503, 'De server is druk met andere omzettingen. Probeer het zo opnieuw.');
    await new Promise((r) => setTimeout(r, 400));
  }
}

/** Will the encoder, as it runs now, get to piece n by itself? */
const reaches = (s, n, far) => n >= s.procStart && n <= s.head + far;
/** Another viewer of the same session waits for a piece that is being made: they get it before the encoder moves away. */
async function othersFirst(v) {
  const s = v.s, until = Date.now() + 20_000;
  const waits = () => s.proc && [...s.views].some((x) => x !== v && x.waiting && reaches(s, x.lastRequested, 60) && !fs.existsSync(segPath(s, x.lastRequested)));
  while (!s.closed && Date.now() < until && waits()) await new Promise((r) => setTimeout(r, 100));
}

async function ensureSegment(v, n) {
  v.waiting = (v.waiting || 0) + 1;
  try { return await waitForSegment(v, n); } finally { v.waiting--; }
}
async function waitForSegment(v, n) {
  const s = v.s;
  v.lastAccess = s.lastAccess = Date.now(); v.lastRequested = s.lastRequested = n;
  const file = segPath(s, n);
  if (fs.existsSync(file)) return file;
  advanceHead(s);
  const near = () => (s.proc || s.exited) && n > s.head && reaches(s, n, 8) && (s.proc || s.starting || s.exitCode === 0);
  if (!near() && s.views.size > 1) { await othersFirst(v); advanceHead(s); if (fs.existsSync(file)) return file; }
  if (!near()) { await waitForPlace(s); await startProc(s, n); }
  else if (s.paused && !s.remux) { try { s.proc.kill('SIGCONT'); } catch { /* gone */ } s.paused = false; }
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return file;
    if (s.closed) break;
    if (!s.starting && !reaches(s, n, 60)) {
      // The viewer went elsewhere and the encoder with them: nobody is making this piece any more.
      if (v.lastRequested !== n) break;
      // Somebody else in the room took the encoder along; take turns.
      if (s.views.size > 1) { await othersFirst(v); if (!fs.existsSync(file) && !reaches(s, n, 60)) await startProc(s, n); continue; }
    }
    if (s.exited && !s.proc) {
      if (fs.existsSync(file)) return file;
      if (s.exitCode === 0) break; // finished cleanly but the segment is past the end
      // The pipeline failed: fall back to the next one (hardware → software).
      const list = await pipelinesFor(s);
      if (s.pipeIndex < list.length - 1) {
        console.warn(`[transcode] pipeline "${s.pipeline}" faalde, val terug. ${s.stderr.trim().split('\n').slice(-2).join(' | ')}`);
        s.pipeIndex++;
        await startProc(s, n);
        continue;
      }
      throw new HttpError(500, `${s.remux ? 'De verpakking aanpassen' : 'Transcoderen'} is mislukt: ` + (s.stderr.trim().split('\n').pop() || 'onbekende fout'));
    }
    await new Promise((r) => setTimeout(r, s.remux ? 40 : 120));
  }
  throw new HttpError(404, 'Segment niet beschikbaar.');
}

/** The header comes out of the first run, wherever that starts; after that it stays, also when the pieces have been cleared. */
async function ensureInit(v, init) {
  const { s } = v;
  for (const until = Date.now() + 45_000; !fs.existsSync(init);) {
    if (s.closed || Date.now() > until) throw new HttpError(404, 'Segment niet beschikbaar.');
    // Players ask for the header and a first piece side by side; that piece decides where the encoder starts.
    if (s.proc || s.starting || [...s.views].some((x) => x.waiting)) await new Promise((r) => setTimeout(r, 40));
    else await ensureSegment(v, Math.min(s.lastRequested, s.segCount - 1)).catch((e) => { if (s.closed || (!v.waiting && !fs.existsSync(init))) throw e; });
  }
}

/**
 * `access` = { owner, ref, name, share }: who it is for and what it shows; checked again on every request. Viewers
 * with the same `share` (a watch room) and the same choices get an address of their own for one and the same session.
 * Returns the view.
 * `remux` = { starts, copyAudio } copies the picture; without it the film is converted to `quality`.
 */
/** No film lasts longer than this, whatever its header says; the length decides how long the playlist gets. */
const MAX_LENGTH = 100 * 3600;
export function createHlsSession(file, { quality = 720, audio = 0, remux = null, details = {}, burn = null, channels = 2, reason = '', position = 0 } = {}, access) {
  const alike = access.share ? JSON.stringify([access.share, access.ref.kind, access.ref.id, remux ? 'remux' : Number(quality), Number(audio) || 0, burn, channels, !!remux?.copyAudio]) : null;
  const twin = alike && [...sessions.values()].find((s) => s.alike === alike);
  if (twin) {
    if (occupies(twin) && !uses(twin, ownerKey(access.owner))) requireShare(access.owner, twin.remux);
    return addView(twin, access);
  }
  requirePlace(access.owner, !!remux);
  const q = QUALITIES[quality] || QUALITIES[720];
  const srcH = file.height || q.height;
  const height = Math.max(144, Math.min(q.height, srcH) & ~1);
  const id = randomToken(18), duration = Math.max(0, Math.min(Number(file.duration) || 0, MAX_LENGTH));
  const s = {
    id, views: new Set(), alike, quality: remux ? 'original' : QUALITIES[quality] ? Number(quality) : 720, createdAt: Date.now(), turn: 0, starting: false, procSeen: false,
    source: { height: file.height, bitrate: file.bitrate }, reason,
    file: file.path, dir: dataPath('transcode', id), duration, height, width: file.width > 0 && srcH ? Math.round(file.width * height / srcH / 2) * 2 : Math.round(height * 16 / 18) * 2,
    hdr: rangeOf(file, details) !== 'sdr', interlaced: !!details.interlaced, burn, channels,
    video: Math.round(q.video * Math.min(1, (height / q.height) ** 1.5)), audio: Number(audio) || 0,
    remux: !!remux, starts: remux?.starts || null, copyAudio: !!remux?.copyAudio, acodec: remux?.acodec, vcodec: file.vcodec, container: file.container,
    segCount: remux ? remux.starts.length : Math.max(1, Math.ceil(duration / SEG)), proc: null, procStart: 0, head: -1, pipeIndex: 0,
    lastAccess: Date.now(), lastRequested: 0, paused: false, exited: false, stderr: '', pipeline: '',
  };
  // Where the viewer is going to begin, so the first run starts there and not at the front of the film.
  if (position > 0) while (s.lastRequested + 1 < s.segCount && segStart(s, s.lastRequested + 1) <= position) s.lastRequested++;
  fs.mkdirSync(s.dir, { recursive: true });
  sessions.set(id, s);
  // Sleeping sessions cost next to nothing, but not without end.
  const key = ownerKey(access.owner), mine = [...sessions.values()].filter((x) => x !== s && !x.proc && uses(x, key)).sort((x, y) => x.lastAccess - y.lastAccess);
  for (const x of mine.slice(0, Math.max(0, mine.length - MAX_ASLEEP))) closeSession(x);
  return addView(s, access);
}
const MAX_ASLEEP = 60, MAX_VIEWS = 60;
function addView(s, { owner, ref, name = '' }) {
  if (s.views.size >= MAX_VIEWS) closeView(s.views.values().next().value);
  const v = { id: randomToken(18), s, owner, ref, who: name, lastAccess: Date.now(), lastRequested: 0, waiting: 0 };
  views.set(v.id, v); s.views.add(v);
  return v;
}
/** One viewer leaves; the session ends with the last of them. */
function closeView(v) {
  views.delete(v.id); v.s.views.delete(v);
  if (!v.s.views.size) closeSession(v.s);
}

function playlist(s) {
  const from = (i) => (i < s.segCount ? segStart(s, i) : Math.max(s.duration, segStart(s, s.segCount - 1) + 0.1));
  const lengths = Array.from({ length: s.segCount }, (_, i) => from(i + 1) - from(i));
  const lines = ['#EXTM3U', `#EXT-X-VERSION:${s.remux ? 7 : 3}`, `#EXT-X-TARGETDURATION:${s.remux ? Math.ceil(lengths.reduce((x, y) => Math.max(x, y), 0)) : SEG}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-INDEPENDENT-SEGMENTS', ...(s.remux ? ['#EXT-X-MAP:URI="init.mp4"'] : [])];
  lengths.forEach((d, i) => lines.push(`#EXTINF:${d.toFixed(3)},`, path.basename(segPath(s, i))));
  lines.push('#EXT-X-ENDLIST');
  return lines.join('\n') + '\n';
}

function closeSession(s) {
  s.closed = true; s.turn++;
  stopProc(s);
  sessions.delete(s.id);
  for (const v of s.views) views.delete(v.id);
  fs.rm(s.dir, { recursive: true, force: true }, () => {});
}

/**
 * Throws finished pieces away: all of them, or those out of reach of the viewers, in seconds or in bytes. They are
 * made again when needed, so going back further than what is kept only takes a moment longer.
 */
function sweepPieces(s, all) {
  let names; try { names = fs.readdirSync(s.dir); } catch { return; }
  const here = [...s.views].filter((v) => Date.now() - v.lastAccess < 60_000).map((v) => v.lastRequested); if (!here.length) here.push(s.lastRequested);
  const from = Math.min(...here), to = Math.max(...here), low = SPACE.low();
  const have = names.map((name) => /^(\d{5})\.(?:ts|m4s)$/.exec(name)).filter(Boolean).map((m) => Number(m[1])).sort((x, y) => x - y);
  const drop = (n) => fs.rm(segPath(s, n), { force: true }, () => {});
  if (all) { have.forEach(drop); return; }
  let behind = 0, ahead = 0;
  for (const n of have.filter((x) => x < from).reverse()) {
    behind += sizeOf(s, n);
    if (n < from - NEAR && (low || behind > SPACE.behind || segStart(s, n) < segStart(s, from) - BEHIND)) drop(n);
  }
  // Ahead of the viewer the encoder holds itself back; what an earlier run left there is counted here.
  for (const n of have.filter((x) => x > from + NEAR)) {
    if (here.some((x) => Math.abs(n - x) <= NEAR)) continue;
    ahead += sizeOf(s, n);
    if (segStart(s, n) > segStart(s, to) + AHEAD * 3 || ((low || ahead > SPACE.ahead) && !(s.proc && n >= s.procStart && n <= s.head))) drop(n);
  }
}

/** A paused film goes on for as long as its links live; only what it costs is let go. */
export const IDLE = { stop: 90_000, clear: 15 * 60_000, forget: 24 * 3600_000 };
// Housekeeping: pause encoders that run far ahead, stop idle ones, clear up after viewers, drop dead sessions.
export function tidySessions(t = Date.now()) {
  for (const s of [...sessions.values()]) {
    const idle = t - s.lastAccess;
    if (idle > IDLE.forget) { closeSession(s); continue; }
    if (idle > IDLE.clear) { if (s.proc) stopProc(s); if (!s.cleared) { s.cleared = true; sweepPieces(s, true); } continue; }
    s.cleared = false;
    if (idle > IDLE.stop) { if (s.proc) stopProc(s); if (SPACE.low()) sweepPieces(s, true); continue; }
    advanceHead(s);
    sweepPieces(s, false);
    if (!s.proc || s.remux) continue;
    const ahead = s.head - s.lastRequested, low = SPACE.low();
    try {
      if (!s.paused && ahead > (low ? NEAR : AHEAD / SEG)) { s.proc.kill('SIGSTOP'); s.paused = true; }
      else if (s.paused && ahead < (low ? NEAR : 20)) { s.proc.kill('SIGCONT'); s.paused = false; }
    } catch { /* process gone */ }
  }
}
setInterval(tidySessions, 3000).unref();

/** Shown instead of the session id, which is itself the key to the stream. */
const shortId = (s) => sha256(s.id).slice(0, 12);
/** For the admin dashboard. */
export const transcodeSessions = () => [...sessions.values()].filter((s) => s.proc || s.starting || Date.now() - s.lastAccess < IDLE.clear).map((s) => ({ id: shortId(s), kind: 'video', method: s.remux ? 'remux' : 'transcode', reason: s.reason, user: [...new Set([...s.views].map((v) => v.who))].join(', '), file: path.basename(s.file), height: s.height, pipeline: s.pipeline, hdr: s.hdr && !s.remux, running: !!s.proc, paused: s.paused }));
/** Ends one conversion by the id the dashboard shows; returns the file name, or null when it is gone. */
export function stopTranscode(id) {
  const s = [...sessions.values()].find((x) => shortId(x) === id);
  if (!s) return null;
  for (const v of [...s.views]) stopStream(playOfHls(v.id));
  closeSession(s);
  return path.basename(s.file);
}
// Cutting a stream: the transcode ends and every link that was handed out for it stops working.
setStopper((p) => {
  const v = p.hlsId && views.get(p.hlsId);
  if (v) closeView(v);
  for (const t of p.tickets || []) revokeTicket(t);
}, (p) => views.get(p.hlsId)?.lastAccess || 0);

/** Is the original of this file (or extra, of which no bitrate is known) above a quality limit? */
const tooMuch = (file, limit, ref) => (ref.kind === 'extra' ? limit > 0 && !(file.height > 0 && file.height <= QUALITIES[limit].height) : applyLimit(file, {}, limit).capped);
/** May this session still be watched? A lowered quality limit counts too. */
function hlsAllowed({ s, owner, ref }) {
  const ok = allowed(owner, ref), limit = ok ? limitFor(ok.user) : 0;
  return !!ok && !(limit && (s.remux ? tooMuch(s.source, limit, ref) : s.quality > limit));
}
function requireHls(id) {
  const v = views.get(id);
  if (v && !hlsAllowed(v)) { closeView(v); throw new HttpError(403, 'Je hebt geen toegang (meer) tot deze stream.'); }
  if (!v) throw new HttpError(404, 'Afspeelsessie verlopen.');
  return v;
}
onAccessChange(() => { for (const v of [...views.values()]) if (!hlsAllowed(v)) closeView(v); });

export function cleanupTranscodes() {
  for (const s of [...sessions.values()]) closeSession(s);
  try { for (const d of fs.readdirSync(dataPath('transcode'))) fs.rmSync(dataPath('transcode', d), { recursive: true, force: true }); } catch { /* nothing to clean */ }
}

// ---------------------------------------------------------------------------
// Deciding how to play a file
// ---------------------------------------------------------------------------
let remotePlayer = null;
/** federation.js registers how to play a file that lives on a linked server. */
export const setRemotePlayer = (fn) => { remotePlayer = fn; };

const extraDetails = new Map();   // bonus material has no place in the database for this
/**
 * What the picture and sound of a file are like (colour depth, HDR kind, interlacing). Files scanned by an older
 * version are measured the first time they are played, and remembered.
 */
async function streamsOf(file, ref) {
  const known = ref.kind === 'extra' ? extraDetails.get(`${file.id}:${file.mtime}`) : json(file.streams, {});
  if (known?.video) return known;
  const p = await probe(file.path);
  const streams = { audio: [], subs: [], ...known, ...(p ? { ...p.streams, chapters: p.chapters, fps: p.fps } : {}) };
  if (!p) return streams;
  if (ref.kind === 'extra') { if (extraDetails.size > 500) extraDetails.clear(); extraDetails.set(`${file.id}:${file.mtime}`, streams); }
  else db.prepare('UPDATE files SET streams = ? WHERE id = ? AND mtime = ? AND peer_id IS NULL').run(JSON.stringify(streams), file.id, file.mtime);
  return streams;
}

/** Decides how a file plays for this client and opens a session when one is needed. */
async function open(file, ref, { quality = 'original', audio = 0, caps = 'any', avoid = [], burnSub, limited = false, position = 0 } = {}, ctx) {
  const original = !QUALITIES[quality], v2 = isV2(caps);
  const need = !original || v2 || decide(file, null, caps).method !== 'direct';
  const streams = need ? await streamsOf(file, ref) : { audio: [], subs: [], ...json(file.streams, {}) };
  const pictures = (streams.subs || []).filter((x) => !x.text && PICTURE_SUBS.has(x.codec));
  let burn = v2 && pictures.some((x) => x.index === burnSub) ? burnSub : null;
  const want = { quality: original ? 'original' : quality, audio, burnSub: burn, avoid: Array.isArray(avoid) ? avoid : [], limited };
  let d = decide(file, streams, caps, want), starts = null;
  if (d.method === 'remux') {
    const times = await keyframes(ref.kind === 'extra' ? `x${file.id}` : String(file.id), file.path, { size: file.size, mtime: file.mtime, start: streams.video?.start || 0, duration: file.duration });
    if (times) starts = pieces(times, Math.min(file.duration, MAX_LENGTH));
    else { d = decide(file, streams, caps, { ...want, avoid: [...want.avoid, 'remux'] }); d.codes.push('noindex'); d.reason += ' De verpakking aanpassen kan bij dit bestand (nog) niet.'; }
  }
  const audioLang = streams.audio?.[d.audio]?.lang || 'und';
  if (d.method === 'transcode' && v2 && burnSub === undefined) {
    // Lines for the foreign parts of a film belong in the picture. When it is converted anyway that costs nothing extra.
    const forced = pictures.find((x) => x.forced && x.lang === audioLang);
    if (forced) burn = forced.index;
  }
  const info = {
    method: d.method, reason: d.reason, reasons: d.codes, audioIndex: d.audio, burnSub: burn,
    burnSubs: pictures.map((x) => ({ index: x.index, lang: x.lang, title: x.title, forced: !!x.forced })),
    video: { codec: file.vcodec, bits: streams.video?.bits || 0, range: rangeOf(file, streams.video), height: file.height, bitrate: file.bitrate || 0, container: file.container },
    audioOut: d.method === 'direct' || d.copyAudio ? streams.audio?.[d.audio]?.codec || file.acodec : 'aac',
  };
  if (d.method === 'direct') return { play: { ...info, mode: 'direct', quality: 'original' }, streams, audioLang };
  const channels = v2 && Number(caps.audioChannels) >= 6 && (streams.audio?.[d.audio]?.channels || 2) >= 6 ? 6 : 2;
  // "original" that has to be converted: at the size of the source. A file within a limit so never ends up above it.
  const q = original ? (file.height > 720 ? 1080 : file.height > 480 ? 720 : file.height > 360 || !file.height ? 480 : 360) : Number(quality);
  const s = createHlsSession(file, { quality: q, audio: d.audio, remux: starts && { starts, copyAudio: d.copyAudio, acodec: streams.audio?.[d.audio]?.codec || file.acodec }, details: streams.video, burn, channels, reason: d.reason, position: Number(position) || 0 }, { ...ctx, ref });
  return { play: { ...info, mode: 'hls', quality: starts ? 'original' : String(q), url: `/api/hls/${s.id}/index.m3u8`, sessionId: s.id }, streams, audioLang };
}
const PICTURE_SUBS = new Set(['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub']);

export function markersFor(fileId) {
  const out = {};
  for (const m of db.prepare('SELECT kind, start, end, source FROM markers WHERE file_id = ?').all(fileId)) out[m.kind] = { start: m.start, end: m.end, source: m.source };
  return out;
}

/**
 * Builds the play response for a local file. Paths are relative to this server.
 * `ctx` = { owner, name, tickets }: who gets the links; every ticket issued is added to `tickets`.
 */
export async function playLocal(file, body = {}, ctx) {
  if (!fs.existsSync(file.path)) throw new HttpError(404, 'Het bestand staat niet meer op schijf. Scan de bibliotheek opnieuw.');
  // ffprobe found nothing in it: a conversion would only fail, again and again.
  if (!file.vcodec && !file.acodec && !file.duration && file.probe_tries > 0) throw new HttpError(422, 'Dit bestand is niet te lezen. Het is beschadigd of nog niet helemaal gekopieerd.');
  const ref = { kind: 'file', id: file.id };
  const { play, streams, audioLang } = await open(file, ref, body, ctx);
  const ticket = (hours, extra) => issueTicket(ctx.owner, ref, hours, { list: ctx.tickets, ...extra });
  const isForced = (s) => (s.forced === undefined ? /geforceerd|forced/i.test(s.label) : !!s.forced);
  const subtitles = db.prepare('SELECT * FROM subtitles WHERE file_id = ? ORDER BY lang, id').all(file.id)
    .map((s) => ({ id: s.id, lang: s.lang, label: s.label, source: s.source, forced: isForced(s), url: `/api/subs/${s.id}/${ticket()}.vtt` }));
  const base = {
    fileId: file.id, duration: file.duration, markers: markersFor(file.id), audio: streams.audio || [], subtitles,
    // The lines to show to somebody who has subtitles off: foreign parts of the film, in the language of its sound.
    forcedSub: subtitles.find((s) => s.forced && s.lang === audioLang)?.id ?? null,
    chapters: (streams.chapters || []).filter((c) => c.end > c.start).map((c, i) => ({ start: c.start, end: c.end, title: c.title || `Hoofdstuk ${i + 1}` })),
    download: `/api/stream/${ticket(48, { original: true })}?download=1`,
    hdr: !!file.hdr,
  };
  const trick = file.trickplay && file.trickplay !== 'none' ? json(file.trickplay, null) : null;
  if (trick) base.trickplay = { ...trick, base: `/api/trickplay/${ticket()}/` };
  if (play.mode === 'direct') play.url = `/api/stream/${ticket(12, { original: true })}`;
  return { ...base, ...play };
}

// ---------------------------------------------------------------------------
// Per-user quality limit (set by the admin)
// ---------------------------------------------------------------------------
export const limitFor = (user) => (QUALITIES[user?.max_quality] ? Number(user.max_quality) : 0);

/**
 * Applies a user's limit to a play request. The original may still be played
 * when it is itself within the limit; anything above is transcoded down.
 * Returns the request to use and whether the original is off limits.
 */
export function applyLimit(file, body, limit) {
  if (!limit) return { body, capped: false };
  const cap = QUALITIES[limit];
  const fits = file.height > 0 && file.height <= cap.height && file.bitrate > 0 && file.bitrate <= cap.video * 1.25;
  const want = body.quality;
  if (QUALITIES[want] && Number(want) <= limit) return { body, capped: !fits };
  if (fits && (want === undefined || want === 'original' || !QUALITIES[want])) return { body, capped: false };
  return { body: { ...body, quality: String(limit), limited: true }, capped: true };
}
/** A capped user gets no link to the original file. */
export const stripOriginal = (play, capped) => { if (capped && play) { delete play.download; play.limited = true; } return play; };

/** Bonus material plays directly when the client can, otherwise as a transcode. */
export async function playExtra(x, { caps = 'any', avoid = [], position = 0 } = {}, limit = 0, ctx) {
  if (!fs.existsSync(x.path)) throw new HttpError(404, 'Het bestand staat niet meer op schijf. Scan de bibliotheek opnieuw.');
  const ref = { kind: 'extra', id: x.id }, over = tooMuch(x, limit, ref);
  const { play } = await open(x, ref, { caps, avoid, position, limited: over, quality: over ? String(limit) : 'original' }, ctx);
  if (play.mode === 'direct') play.url = `/api/stream/${issueTicket(ctx.owner, ref, 12, { list: ctx.tickets, original: true })}`;
  return { ...play, duration: x.duration, audio: [], subtitles: [], markers: {}, chapters: [] };
}

/** Plays a file wherever it lives: here, or on a linked server. */
export async function openFile(file, body, ctx) {
  if (!file.peer_id) return playLocal(file, body, ctx);
  if (!remotePlayer) throw new HttpError(500, 'Gekoppelde servers zijn niet beschikbaar.');
  return remotePlayer(file, body, ctx);
}
/** Registers a transfer in the activity overview at the first use of one of its links. */
function whenUsed(ctx, file, play) {
  let done = false;
  for (const t of ctx.tickets) onFirstUse(t, () => { if (!done) { done = true; trackPlay(ctx, file, play, ctx.tickets, { transfer: true }); } });
}

const announced = new Map();   // "user:title" -> time, so a quality switch is not a new "started watching"
function announcePlayback(user, file) {
  const key = `${user.id}:${file.title_id}:${file.episode_id || 0}`;
  if (Date.now() - (announced.get(key) || 0) < 15 * 60_000) return;
  announced.set(key, Date.now());
  if (announced.size > 500) for (const [k, v] of announced) if (Date.now() - v > 15 * 60_000) announced.delete(k);
  const t = db.prepare('SELECT title FROM titles WHERE id = ?').get(file.title_id);
  const e = file.episode_id ? db.prepare('SELECT season, episode FROM episodes WHERE id = ?').get(file.episode_id) : null;
  if (t) emit('playback.started', { text: `${user.name} kijkt ${t.title}${e ? ` (S${e.season}A${e.episode})` : ''}`, fields: { user: user.name, title: t.title, season: e?.season, episode: e?.episode } });
}

export default async function routes(app) {
  await playerPrefs(app);
  app.get('/api/stream/:ticket', async (req, reply) => {
    const use = useTicket(req.params.ticket, null), kind = use?.entry.ref.kind;
    if (!use || !['file', 'extra'].includes(kind)) throw new HttpError(403, 'Deze link is verlopen.');
    const file = kind === 'extra' ? db.prepare('SELECT * FROM extras WHERE id = ?').get(use.id)
      : db.prepare('SELECT * FROM files WHERE id = ? AND peer_id IS NULL').get(use.id);
    if (!file) throw new HttpError(404, 'Bestand niet gevonden.');
    const download = req.query.download === '1';
    // The limit may have been lowered since the link was made, and a guest watches but takes nothing home.
    const limit = limitFor(use.user), over = tooMuch(file, limit, use.entry.ref);
    if (over || (download && use.owner.type === 'guest')) throw new HttpError(403, 'Het origineel is niet beschikbaar voor dit account.');
    hold(use, reply);
    return sendFile(req, reply, file.path, { download });
  });

  app.get('/api/hls/:id/index.m3u8', async (req, reply) => {
    const v = requireHls(req.params.id), { s } = v;
    v.lastAccess = s.lastAccess = Date.now();
    return reply.header('Content-Type', 'application/vnd.apple.mpegurl').header('Cache-Control', 'no-store').send(playlist(s));
  });
  app.get('/api/hls/:id/init.mp4', async (req, reply) => {
    const v = requireHls(req.params.id), { s } = v, init = path.join(s.dir, 'init.mp4');
    if (!s.remux) throw new HttpError(404, 'Niet gevonden.');
    await ensureInit(v, init);
    return reply.header('Content-Type', 'video/mp4').header('Cache-Control', 'no-store').send(await fs.promises.readFile(init));
  });
  const piece = (ext) => async (req, reply) => {
    const v = requireHls(req.params.id), { s } = v;
    const n = Number(req.params.seg);
    if ((ext === 'm4s') !== s.remux || !Number.isInteger(n) || n < 0 || n >= s.segCount) throw new HttpError(404, 'Segment bestaat niet.');
    const file = await ensureSegment(v, n);
    return reply.header('Content-Type', s.remux ? 'video/iso.segment' : 'video/mp2t').header('Cache-Control', 'no-store').send(fs.createReadStream(file));
  };
  app.get('/api/hls/:id/:seg.ts', piece('ts'));
  app.get('/api/hls/:id/:seg.m4s', piece('m4s'));
  app.delete('/api/hls/:id', async (req) => {
    const v = views.get(req.params.id);
    if (v) closeView(v); else finishTicket(req.params.id);   // or the address of one on a linked server
    return { ok: true };
  });

  app.post('/api/play', { preHandler: requireUser }, async (req) => {
    const body = plainPlay(req.body);
    const file = requireFile(req.user, body.fileId);
    const lim = applyLimit(file, body, limitFor(req.user));
    const ctx = { owner: sessionOwner(req.user), name: req.user.name, user: req.user, tickets: [] };
    const offset = () => { const off = db.prepare('SELECT offset_ms FROM sub_offsets WHERE user_id = ? AND file_id = ?').get(req.user.id, file.id); return off ? off.offset_ms : 0; };
    // Asking only for the download link (the detail page does) is not a stream, and never starts a conversion.
    // It shows up in the activity overview once the link is really used.
    if (body.track === false && !QUALITIES[body.quality]) {
      if (lim.capped) return { fileId: file.id, mode: 'direct', quality: 'original', url: null, subtitles: [], audio: [], markers: {}, limited: true, subOffsetMs: offset() };
      const play = await openFile(file, { quality: 'original' }, ctx);
      whenUsed(ctx, file, play);
      return { ...play, subOffsetMs: offset() };
    }
    endPlays(ctx.owner);   // the previous film on this device makes room first
    const play = await openFile(file, lim.body, ctx);
    announcePlayback(req.user, file);
    trackPlay(ctx, file, play, ctx.tickets);
    return { ...stripOriginal(play, lim.capped), subOffsetMs: offset() };
  });

  app.post('/api/extras/:id/play', { preHandler: requireUser }, async (req) => {
    const x = db.prepare('SELECT * FROM extras WHERE id = ?').get(Number(req.params.id));
    if (!x || !canSeeExtra(scopeFor(req.user), x)) throw new HttpError(404, 'Dit extra bestaat niet meer.');
    const ctx = { owner: sessionOwner(req.user), name: req.user.name, user: req.user, tickets: [] };
    endPlays(ctx.owner);
    const play = await playExtra(x, plainPlay(req.body), limitFor(req.user), ctx);
    trackPlay(ctx, { ...x, extraName: x.name }, play, ctx.tickets);
    return play;
  });

  // Subtitle timing correction, remembered per user and file.
  app.put('/api/files/:id/sub-offset', { preHandler: requireUser }, async (req) => {
    const fileId = Number(req.params.id), ms = Math.round(Number(plain(req.body, ['offsetMs']).offsetMs));
    requireFile(req.user, fileId);
    if (!Number.isFinite(ms) || Math.abs(ms) > 600_000) throw new HttpError(400, 'Ongeldige verschuiving.');
    if (ms === 0) db.prepare('DELETE FROM sub_offsets WHERE user_id = ? AND file_id = ?').run(req.user.id, fileId);
    else db.prepare('INSERT INTO sub_offsets (user_id, file_id, offset_ms) VALUES (?,?,?) ON CONFLICT(user_id, file_id) DO UPDATE SET offset_ms = excluded.offset_ms').run(req.user.id, fileId, ms);
    return { offsetMs: ms };
  });

  // `at`: when this was so, in seconds, for a client that could not report it at the time. What the server
  // heard about a later moment stays. A clock that runs ahead counts as now.
  app.post('/api/progress', { preHandler: requireUser }, async (req) => {
    const { titleId, episodeId = 0, position = 0, duration = 0, watched, paused, at, fileId } = plain(req.body, ['titleId', 'episodeId', 'position', 'duration', 'at', 'fileId']);
    if (at !== undefined && !(Number.isFinite(at) && at > 0 && at < 1e11)) throw new HttpError(400, 'Ongeldig tijdstip: geef seconden sinds 1970.');
    requireTitle(req.user, titleId);
    const key = [req.user.id, Number(titleId), Number(episodeId) || 0];
    const prev = db.prepare('SELECT watched, position, updated_at FROM progress WHERE user_id = ? AND title_id = ? AND episode_id = ?').get(...key);
    const when = at === undefined ? now() : Math.min(now(), Math.floor(at)), late = now() - when > 60;
    if (at !== undefined && prev && when < prev.updated_at) return { ok: true, watched: !!prev.watched, ignored: true };
    // Viewing time for the yearly overview: only forward steps that fit the time that really passed count.
    const step = Number(position) - (prev ? prev.position : 0), wall = prev ? when - prev.updated_at : 0;
    if (prev && step > 0 && step <= 120 && wall <= 180) logWatch(req.user.id, key[1], key[2], Math.min(step, wall + 5), new Date(when * 1000));
    // Explicit true/false marks (un)watched; otherwise it follows the position.
    const finished = watched === true || (watched === undefined && duration > 0 && position / duration > 0.92);
    const flag = watched === false ? 0 : finished ? 1 : (prev ? prev.watched : 0);
    const pos = finished || watched === false ? 0 : Number(position) || 0;
    db.prepare(`INSERT INTO progress (user_id, title_id, episode_id, position, duration, watched, updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(user_id, title_id, episode_id) DO UPDATE SET position = excluded.position, duration = excluded.duration,
      watched = excluded.watched, updated_at = excluded.updated_at`).run(...key, pos, Number(duration) || 0, flag, when);
    // "S01E01-E02" is one file: seen to the end, so both are. Not when somebody skipped ahead halfway through.
    if (finished && key[2] && duration > 0 && (!position || position / duration > 0.75)) {
      const scope = scopeFor(req.user);
      for (const e of alsoInFile(key[2], { fileId, duration: Number(duration), ok: (f) => f.title_id === key[1] && canSeeFile(scope, f) })) {
        db.prepare(`INSERT INTO progress (user_id, title_id, episode_id, position, duration, watched, updated_at) VALUES (?,?,?,0,?,1,?)
          ON CONFLICT(user_id, title_id, episode_id) DO UPDATE SET position = 0, watched = 1, updated_at = excluded.updated_at WHERE excluded.updated_at >= updated_at`).run(key[0], key[1], e, Number(duration), when);
      }
    }
    if (!late) touchPlay(req.user, key[1], key[2], pos, duration, paused);
    // Paused here: offer to continue on the user's other open devices.
    if (paused === true && !flag && pos > 30 && !late) {
      const t = db.prepare('SELECT id, kind, title FROM titles WHERE id = ?').get(Number(titleId));
      const e = key[2] ? db.prepare('SELECT season, episode FROM episodes WHERE id = ?').get(key[2]) : null;
      notifyUser(req.user.id, { t: 'resume', titleId: t.id, kind: t.kind, title: t.title, episodeId: key[2], season: e?.season, episode: e?.episode, position: pos },
        { exceptSession: req.user.session.slice(0, 12) });
    }
    return { ok: true, watched: !!flag };
  });

  app.get('/api/admin/transcoding', { preHandler: requireAdmin }, async () => {
    const { detectHardware } = await import('./ffmpeg.js');
    return {
      hardware: await detectHardware(), choice: settings.get('hwaccel', 'auto'), active: (await activeBackend()).id,
      sessions: transcodeSessions(), limits: transcodeLimits(),
    };
  });
  app.put('/api/admin/transcoding', { preHandler: requireAdmin }, async (req) => {
    const { choice, redetect } = req.body || {};
    const { detectHardware, HW_BACKENDS } = await import('./ffmpeg.js');
    if (choice) {
      if (!['auto', 'none', ...Object.keys(HW_BACKENDS)].includes(choice)) throw new HttpError(400, 'Onbekende keuze.');
      settings.set('hwaccel', choice);
    }
    // 0 = let Kinoko choose, from the number of processor cores and whether there is a video card.
    for (const [field, key, max] of [['maxTranscodes', 'max_transcodes', 64], ['maxPerUser', 'max_transcodes_user', 64], ['maxMusic', 'max_music_transcodes', 16]]) {
      const v = req.body?.[field];
      if (v === undefined) continue;
      if (!Number.isInteger(v) || v < 0 || v > max) throw new HttpError(400, `Kies een aantal tussen 0 en ${max} (0 = automatisch).`);
      settings.set(key, v);
    }
    if (redetect) await detectHardware(true);
    return { ok: true };
  });
}
