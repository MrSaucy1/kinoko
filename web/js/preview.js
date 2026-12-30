// A trailer as moving artwork: a muted YouTube trailer fades in over the picture. Only when somebody asks for it,
// or has said in Voorkeuren that trailers may start by themselves.
import { h, icon } from './core.js';

let soundOn = false;   // the viewer's choice sticks for the rest of the visit
/**
 * Plays trailer `id` in `box` (which holds the picture); the sound button goes in `host`. `sound`: asked for, so with
 * sound. `onDone(reason)` fires once: 'ended', 'error' or 'stopped'.
 */
export function playTrailer(id, host, box, { sound = false, onDone } = {}) {
  if (sound) soundOn = true;
  const frame = h('iframe.trailer', { src: `/trailer.html?v=${encodeURIComponent(id)}`, allow: 'autoplay; encrypted-media', tabIndex: -1, 'aria-hidden': 'true', title: 'Trailer' });
  const say = (cmd) => frame.contentWindow && frame.contentWindow.postMessage(cmd, location.origin);
  const draw = () => { mute.setAttribute('aria-pressed', String(soundOn)); mute.replaceChildren(icon(soundOn ? 'vol' : 'mute')); };
  const mute = h('button.icon-btn.trailer-mute', { 'aria-label': 'Geluid van de trailer', onclick: () => { soundOn = !soundOn; say(soundOn ? 'unmute' : 'mute'); draw(); } });
  draw();
  let over = false;
  function finish(reason) {
    if (over) return; over = true;
    window.removeEventListener('message', onMsg); document.removeEventListener('kinoko:layer', onLayer);
    frame.classList.remove('on'); mute.remove(); setTimeout(() => frame.remove(), 450);
    if (onDone) onDone(reason);
  }
  function onMsg(e) {
    if (e.source !== frame.contentWindow || !e.data || !e.data.kinokoTrailer) return;
    const what = e.data.kinokoTrailer;
    if (what === 'playing') { if (soundOn) say('unmute'); frame.classList.add('on'); host.append(mute); } else finish(what === 'ended' ? 'ended' : 'error');
  }
  const onLayer = () => finish('stopped');
  window.addEventListener('message', onMsg);
  // Anything that opens on top (a player, a dialog) silences the trailer.
  setTimeout(() => { if (!over) document.addEventListener('kinoko:layer', onLayer); });
  box.append(frame);
  return { stop: () => finish('stopped') };
}
