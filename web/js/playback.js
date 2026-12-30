// Getting a film into a <video> element, without any interface: what this browser can play, opening a file or an
// HLS stream, and what to do when that fails. player.js draws on top of it.

/** What this browser plays, in the form the server decides with (see server/src/decide.js). */
let caps = null;
export function browserCaps() {
  if (caps) return caps;
  const video = document.createElement('video'), can = (t) => video.canPlayType(t) !== '';
  const mse = window.Hls && window.Hls.isSupported() ? (window.ManagedMediaSource || window.MediaSource) : null;
  // Without MediaSource (iPhone) the browser reads HLS itself.
  const own = !mse && can('application/vnd.apple.mpegurl');
  const hls = (t) => (mse ? mse.isTypeSupported(t) : own && can(t));
  const mp4 = (c) => `video/mp4; codecs="${c}"`, H264 = 'avc1.640028', HEVC = 'hvc1.1.6.L120.B0', AV1 = 'av01.0.08M.08', VP9 = 'vp09.00.40.08';
  const pick = (test, list) => list.filter(([, type]) => test(type)).map(([name]) => name);
  const deep = (type) => (can(type) || hls(type) ? 10 : 8);
  const bright = window.matchMedia && window.matchMedia('(dynamic-range: high)').matches;
  let speakers = 2; try { const c = new (window.AudioContext || window.webkitAudioContext)(); speakers = c.destination.maxChannelCount; c.close(); } catch { /* stereo */ }
  caps = {
    v: 2, containers: ['mp4', 'mov', ...(can('video/webm') ? ['webm'] : [])],
    vcodecs: ['h264', ...pick(can, [['hevc', mp4(HEVC)], ['av1', mp4(AV1)], ['vp9', 'video/webm; codecs="vp9"'], ['vp8', 'video/webm; codecs="vp8"']])],
    acodecs: ['aac', 'mp3', ...pick(can, [['opus', 'audio/webm; codecs="opus"'], ['vorbis', 'audio/webm; codecs="vorbis"'], ['flac', 'audio/flac'], ['ac3', 'audio/mp4; codecs="ac-3"'], ['eac3', 'audio/mp4; codecs="ec-3"']])],
    video: { h264: { bits: deep(mp4('avc1.6e0028')), level: 52 }, hevc: { bits: deep(mp4('hvc1.2.4.L120.B0')) }, av1: { bits: deep(mp4('av01.0.08M.10')) }, vp9: { bits: deep(mp4('vp09.02.40.10')) }, vp8: { bits: 8 } },
    hdr: bright ? ['hdr10', 'hlg'] : [],
    audioChannels: speakers >= 6 ? 6 : 2,
  };
  if (mse || own) caps.remux = { vcodecs: pick(hls, [['h264', mp4(H264)], ['hevc', mp4(HEVC)], ['av1', mp4(AV1)], ['vp9', mp4(VP9)]]), acodecs: pick(hls, [['aac', 'audio/mp4; codecs="mp4a.40.2"'], ['mp3', 'audio/mp4; codecs="mp3"'], ['opus', 'audio/mp4; codecs="opus"'], ['flac', 'audio/mp4; codecs="flac"'], ['ac3', 'audio/mp4; codecs="ac-3"'], ['eac3', 'audio/mp4; codecs="ec-3"']]) };
  return caps;
}

/**
 * What to do after a failure. `play`: the server's answer; `kind`: 'media' (this browser cannot show it) or
 * 'network' (the connection or the address), or 'busy' (the server has no place for a conversion now). `tries`: attempts in a row without a picture in between.
 * Returns { action: 'avoid', step } to try the next way of playing, { action: 'again', wait } or { action: 'stop' }.
 */
export function afterFailure(play, kind, tries, avoid = []) {
  const step = (play && play.method) || (play && play.mode === 'hls' ? 'transcode' : 'direct');
  if (kind === 'media' && step !== 'transcode' && !avoid.includes(step)) return { action: 'avoid', step };
  // The server has already waited for a place itself; asking on by ourselves only keeps the viewer in the dark.
  if (kind === 'busy') return { action: 'stop', busy: true };
  if (tries < 4) return { action: 'again', wait: tries ? Math.min(8000, 1000 * 2 ** (tries - 1)) : 0 };
  return { action: 'stop' };
}
/**
 * The server does not answer at all (a restart, an update, the network): ask again, less and less often, for five
 * minutes. Returns how long to wait, or null when it has been long enough.
 */
export const untilBack = (tries) => (tries < 33 ? Math.min(10_000, 1000 * 2 ** tries) : null);
/** No answer, or only one from the proxy in front of the server. An answer of Kinoko's own is about the film. */
export const isAway = (e) => !(e && e.status) || e.status === 502 || e.status === 504;

/** A stream that breaks off also "ends"; the film is over only near its end. */
export const reallyEnded = (time, duration) => !(duration > 0) || time >= duration - Math.max(5, Math.min(30, duration * 0.02));

/** The next episode that can be played. One that is in the file just watched ("S01E01-E02") has been seen already. */
export function episodeAfter(episodes, id, fileId) {
  const i = episodes.findIndex((e) => e.id === id);
  return i < 0 ? null : episodes.slice(i + 1).find((e) => e.versions.length && !e.versions.some((v) => v.fileId === fileId)) || null;
}

/** The server may need a while for a piece (a slow disk, a heavy conversion), so wait longer than usual. */
const HLS_OPTIONS = {
  maxBufferLength: 30, backBufferLength: 60,
  fragLoadPolicy: { default: { maxTimeToFirstByteMs: 60_000, maxLoadTimeMs: 180_000, timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 6000 } } },
};

/**
 * Loads `play` into the element at `position`. `onFail(kind)` is called at most once, when it cannot go on.
 * Returns { hls, close() }.
 */
export function openMedia(video, play, { position = 0, autoplay = true, onFail = () => {}, onBlocked = () => {} } = {}) {
  let done = false, hls = null, healed = false;
  const off = []; const on = (type, fn) => { video.addEventListener(type, fn); off.push(() => video.removeEventListener(type, fn)); };
  const fail = (kind) => { if (done) return; close(); onFail(kind); };
  const start = () => { if (autoplay && !done) video.play().catch((e) => { if (!done && e && e.name === 'NotAllowedError') onBlocked(); }); };
  function close() { if (done) return; done = true; for (const f of off) f(); if (hls) { hls.destroy(); hls = null; } }

  if (play.mode === 'hls' && window.Hls && window.Hls.isSupported()) {
    const { Events, ErrorTypes } = window.Hls;
    hls = new window.Hls({ ...HLS_OPTIONS, startPosition: position > 1 ? position : 0 });
    hls.on(Events.MANIFEST_PARSED, start);
    hls.on(Events.ERROR, (_, d) => {
      if (done) return;
      if (d.response && d.response.code === 503) { fail('busy'); return; }
      if (!d.fatal) return;
      if (d.type === ErrorTypes.MEDIA_ERROR && !healed) { healed = true; hls.recoverMediaError(); return; }
      fail(d.type === ErrorTypes.NETWORK_ERROR ? 'network' : 'media');
    });
    hls.loadSource(play.url); hls.attachMedia(video);
  } else {
    let shown = false;
    on('loadedmetadata', () => { if (position > 1) video.currentTime = position; start(); });
    on('loadeddata', () => {
      shown = true;
      // Sound without a picture: the browser opened the file but does not know the video in it.
      if (play.video && play.video.codec && !video.videoWidth) fail('media');
    });
    on('error', () => fail(video.error && (video.error.code === 2 || (video.error.code === 4 && shown)) ? 'network' : 'media'));
    video.src = play.url;
  }
  return { get hls() { return hls; }, close };
}
