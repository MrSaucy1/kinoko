// How a file reaches a player: as it is, in another wrapping (remux: the picture is copied untouched, sound is
// converted only when needed), or converted. Pure functions; stream.js carries the decision out.
//
// A client describes itself in `caps`. Two generations exist:
//   'any' or { containers, vcodecs, acodecs }   older apps: direct when all three fit, otherwise converted. Unchanged.
//   { v: 2, … }                                  every field may be left out, which means "no limit":
//     containers, vcodecs, acodecs   what plays from a plain file
//     video    { h264: { bits, level }, hevc: …, vp9: …, av1: … }   deepest colour and highest level per codec
//     hdr      ['hdr10', 'hlg', 'dv']  what comes out right on this screen (absent = everything)
//     remux    { vcodecs, acodecs }    what plays from HLS with fragmented MP4; absent = no remuxing
//     audioTracks  true when the player can pick another sound track inside a file by itself
//     audioChannels  most channels it wants in converted sound (2, 6)

const VNAME = { h264: 'H.264', hevc: 'HEVC', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg2video: 'MPEG-2', mpeg4: 'MPEG-4', vc1: 'VC-1', msmpeg4v3: 'DivX 3' };
const ANAME = { aac: 'AAC', mp3: 'MP3', mp2: 'MP2', ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus', dts: 'DTS', truehd: 'Dolby TrueHD', flac: 'FLAC', opus: 'Opus', vorbis: 'Vorbis' };
export const videoName = (c) => VNAME[c] || String(c || 'onbekend').toUpperCase();
export const audioName = (c) => ANAME[c] || (/^pcm/.test(c) ? 'PCM' : String(c || 'onbekend').toUpperCase());

// What can be copied into fragmented MP4, and from which wrappings that is reliable (AVI has no usable timestamps).
const COPY_VIDEO = new Set(['h264', 'hevc', 'av1', 'vp9']), COPY_AUDIO = new Set(['aac', 'mp3', 'ac3', 'eac3', 'flac', 'opus']);
const COPY_FROM = new Set(['mkv', 'webm', 'mp4', 'mov', 'ts']);

export const isV2 = (caps) => !!caps && typeof caps === 'object' && caps.v === 2;
const fits = (list, v) => !Array.isArray(list) || list.includes(v);

/** The kind of high dynamic range a file really needs: 'sdr', 'hdr10', 'hlg' or 'dv' (Dolby Vision without a usable base layer). */
export function rangeOf(file, v = {}) {
  if (v.dv) {
    // Profile 5 has no picture an ordinary decoder can show; 7 and 8 carry a normal one underneath.
    if (v.dv.profile === 5 || (v.dv.compat === 0 && v.dv.profile !== 7)) return 'dv';
    if (v.dv.compat === 4) return 'hlg';
    if (v.dv.compat === 2) return 'sdr';
    if (v.dv.profile === 7 || v.dv.compat === 1 || v.dv.compat === 6) return 'hdr10';
  }
  if (v.transfer === 'arib-std-b67') return 'hlg';
  if (v.transfer === 'smpte2084' || file.hdr) return 'hdr10';
  return 'sdr';
}

/** Why the picture itself cannot be shown untouched, as [code, text]; null when it can. */
function videoProblem(file, v, caps, codecs) {
  const name = videoName(file.vcodec);
  if (!file.vcodec || !fits(codecs, file.vcodec)) return ['videocodec', `Dit apparaat speelt ${name} niet af.`];
  const can = caps.video && typeof caps.video === 'object' ? caps.video[file.vcodec] : null;
  if (can && v.bits && v.bits > (can.bits || 8)) return ['bitdepth', `Dit apparaat speelt ${v.bits}-bits ${name} niet af.`];
  if (can && can.level && v.level > can.level) return ['level', `Dit ${name}-bestand vraagt meer dan dit apparaat aankan.`];
  if (can && v.chroma && v.chroma !== '420') return ['chroma', `Dit apparaat speelt ${name} met deze kleurcodering niet af.`];
  const range = rangeOf(file, v);
  if (range !== 'sdr' && Array.isArray(caps.hdr) && !caps.hdr.includes(range)) return range === 'dv' ? ['dolbyvision', 'Dit apparaat kan dit Dolby Vision-beeld niet tonen.'] : ['hdr', 'HDR wordt omgerekend voor dit scherm.'];
  return null;
}

/**
 * file: a files row; `streams` parsed ({ audio, subs, video }).
 * want: { quality, audio, burnSub, avoid, limited }. avoid = steps that already failed on this client.
 * Returns { method: 'direct' | 'remux' | 'transcode', audio, copyAudio, codes, reason }.
 */
export function decide(file, streams, caps, want = {}) {
  const tracks = streams?.audio || [], v = streams?.video || {};
  const audio = Number.isInteger(Number(want.audio)) && Number(want.audio) > 0 && (!tracks.length || Number(want.audio) < tracks.length) ? Number(want.audio) : 0;
  const track = tracks[audio], acodec = track ? track.codec : file.acodec;
  const wantsOriginal = !want.quality || want.quality === 'original';
  const why = [];
  const result = (method, copyAudio = false) => ({ method, audio, copyAudio, codes: why.map(([c]) => c), reason: why.length ? why.map(([, t]) => t).join(' ') : 'Het bestand wordt ongewijzigd afgespeeld.' });

  if (!wantsOriginal) { why.push(want.limited ? ['limit', `Dit account kijkt in hooguit ${want.quality}p.`] : ['quality', `Je koos ${want.quality}p.`]); return result('transcode'); }
  if (!isV2(caps)) {
    // Older apps get what they always got.
    if (!caps || caps === 'any' || (fits(caps.containers, file.container) && fits(caps.vcodecs, file.vcodec) && (!file.acodec || fits(caps.acodecs, file.acodec)))) return result('direct');
    why.push(['client', 'Deze app kan het bestand niet rechtstreeks afspelen.']);
    return result('transcode');
  }

  const avoid = Array.isArray(want.avoid) ? want.avoid : [];
  if (want.burnSub !== null && want.burnSub !== undefined) { why.push(['burn', 'De ondertitels zijn plaatjes en worden in het beeld gezet.']); return result('transcode'); }

  const wrapped = fits(caps.containers, file.container);
  const sound = !acodec || fits(caps.acodecs, acodec);
  const picture = videoProblem(file, v, caps, caps.vcodecs);
  const other = audio > 0 && caps.audioTracks !== true;
  const wrapWhy = wrapped ? [] : [['container', `De verpakking (${String(file.container || '?').toUpperCase()}) wordt aangepast; het beeld blijft origineel.`]];
  const soundWhy = (ok) => (ok ? [] : [['audiocodec', `Het geluid (${audioName(acodec)}) wordt omgezet.`]]);
  if (wrapped && sound && !picture && !other && !avoid.includes('direct')) return result('direct');

  const remux = caps.remux && typeof caps.remux === 'object' ? caps.remux : null;
  const block = !remux ? null : videoProblem(file, v, caps, remux.vcodecs || []);
  if (remux && !avoid.includes('remux') && !block && COPY_VIDEO.has(file.vcodec) && COPY_FROM.has(file.container)) {
    const copy = !acodec || (COPY_AUDIO.has(acodec) && fits(remux.acodecs || [], acodec));
    why.push(...wrapWhy, ...(other ? [['audiotrack', 'Je koos een ander geluidsspoor; het beeld blijft origineel.']] : []), ...soundWhy(copy));
    if (!why.length) why.push(['fallback', 'Rechtstreeks afspelen lukte niet; de verpakking wordt aangepast.']);
    return result('remux', copy);
  }

  const cause = block || picture;   // what stands in the way of a remux says more than what stands in the way of the bare file
  if (cause) why.push(cause);
  else if (avoid.length) why.push(['fallback', 'Het origineel afspelen lukte niet op dit apparaat.']);
  else why.push(...wrapWhy.map(() => ['container', `Dit apparaat opent geen ${String(file.container || '?').toUpperCase()}-bestanden.`]), ...(other ? [['audiotrack', 'Je koos een ander geluidsspoor.']] : []), ...soundWhy(sound));
  return result('transcode');
}
