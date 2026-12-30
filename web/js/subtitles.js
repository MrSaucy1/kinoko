// Subtitles on the picture. The browser reads the file and keeps the time; the lines are drawn here, over the shade
// under the controls (which would make them grey) and clear of whatever lies on the picture: the bar at the bottom,
// "skip intro", the card of the next episode, an open panel.
import { h } from './core.js';

/**
 * Where the lines go. `stage`: { w, h, top }, top being where the bar at the top ends; `boxes`: what lies on the picture,
 * as { x, y, h, kind } with kind 'bar', 'card', 'panel' or 'buttons' (the large ones in the middle of a phone); `rest`: how
 * far from the bottom the lines stand by themselves; `tall`: how high they are now. Returns { from, to, lift } in pixels:
 * the room at the left and right that stays free, and how far the lines go up.
 */
export function placeLines(stage, boxes, rest, tall = 0) {
  const side = Math.round(stage.w * 0.05), gap = 12, top = stage.top || 0; let from = side, to = side, lift = 0;
  const over = (b) => { lift = Math.max(lift, stage.h - b.y + gap - rest); }, beside = (b) => { to = Math.max(to, stage.w - b.x + gap); };
  const room = (b) => b.x - gap - side >= stage.w * 0.4, fits = (b) => b.y - gap - tall >= top;
  for (const b of boxes.filter((x) => x.kind !== 'buttons')) {
    if (b.kind === 'bar') { over(b); continue; }
    // Beside a panel there is often a good part of the picture left: the lines go to the middle of that.
    if (b.kind === 'panel') { if (room(b)) beside(b); else if (fits(b)) over(b); continue; }
    // Something small in the corner: shorter lines that stay in the middle. Otherwise above it, or beside it on a low screen.
    const free = 2 * (b.x - gap - stage.w / 2);
    if (free >= stage.w * 0.6) from = to = Math.max(from, to, Math.round((stage.w - free) / 2)); else if (fits(b) || !room(b)) over(b); else beside(b);
  }
  for (const b of boxes) { const low = stage.h - rest - lift; if (b.kind === 'buttons' && low - tall < b.y + b.h && low > b.y && fits(b)) over(b); }
  return { from, to, lift: Math.max(0, Math.round(Math.min(lift, stage.h - rest - tall))) };
}
/** Does this line ask for a place in the upper half (a sign, or a line that would hide a caption)? */
export const isHigh = (c) => typeof c.line === 'number' && (c.snapToLines === false ? c.line < 50 : c.line >= 0 && c.line < 8);

/** The layer for `video`; `shown` is the <track> whose lines are on the picture. */
export function subtitleLayer(video) {
  const low = h('div.low'), high = h('div.high'), layer = h('div.p-subs', { 'aria-hidden': 'true' }, high, low), off = [];
  let shown = null, own = false, player = null;   // own: the browser shows the film, and so the lines, by itself
  const on = (target, type, fn) => { target.addEventListener(type, fn); off.push(() => target.removeEventListener(type, fn)); };
  const modes = () => { for (const t of video.querySelectorAll('track')) { const want = t !== shown ? 'disabled' : own ? 'showing' : 'hidden'; if (t.track.mode !== want) t.track.mode = want; } };
  function draw() {
    const cues = shown && shown.track.activeCues ? [...shown.track.activeCues] : [];
    const line = (c) => h('p', c.align === 'left' || c.align === 'start' ? { style: { justifySelf: 'start', textAlign: 'left' } } : c.align === 'right' || c.align === 'end' ? { style: { justifySelf: 'end', textAlign: 'right' } } : null, h('span', c.getCueAsHTML()));
    low.replaceChildren(...cues.filter((c) => !isHigh(c)).map(line)); high.replaceChildren(...cues.filter(isHigh).map(line));
  }
  function place() {
    if (!player) return;
    const w = layer.offsetWidth, hh = layer.offsetHeight; if (!w || !hh) return;
    const box = (el, kind) => ({ kind, x: el.offsetLeft, y: el.offsetTop, h: el.offsetHeight }), find = (sel) => [...player.querySelectorAll(sel)], idle = player.classList.contains('idle');
    const boxes = [...find('.p-bottom').filter(() => !idle).map((el) => box(el, 'bar')), ...find('.p-skip, .upnext').map((el) => box(el, 'card')), ...find('.p-panel').map((el) => box(el, 'panel'))], mid = player.querySelector('.p-mid'), top = player.querySelector('.p-top');
    // The large buttons are centred with `translate`, which offsetTop leaves out.
    if (mid && !idle && mid.offsetHeight) boxes.push({ kind: 'buttons', x: 0, y: mid.offsetTop - mid.offsetHeight / 2, h: mid.offsetHeight });
    const at = placeLines({ w, h: hh, top: !idle && top ? top.offsetTop + top.offsetHeight : 0 }, boxes, hh - (low.offsetTop + low.offsetHeight), low.offsetHeight);
    layer.style.setProperty('--from', `${at.from}px`); layer.style.setProperty('--to', `${at.to}px`); layer.style.setProperty('--lift', at.lift);
    layer.style.setProperty('--drop', !idle && top ? Math.max(0, top.offsetTop + top.offsetHeight + 8 - high.offsetTop) : 0);
  }
  const alone = (yes) => { own = yes; layer.classList.toggle('away', yes); modes(); };
  return {
    el: layer, place,
    get shown() { return shown; },
    show(t) { if (shown) shown.track.removeEventListener('cuechange', draw); shown = t; if (t) t.track.addEventListener('cuechange', draw); modes(); draw(); },
    start(el) {
      player = el;
      // Browsers turn on a track of their own choice as well, just after loading.
      on(video.textTracks, 'change', modes);
      for (const [type, yes] of [['webkitbeginfullscreen', true], ['webkitendfullscreen', false], ['enterpictureinpicture', true], ['leavepictureinpicture', false]]) on(video, type, () => alone(yes));
      const seen = new MutationObserver(place); seen.observe(el, { attributes: true, attributeFilter: ['class'], subtree: true, childList: true }); off.push(() => seen.disconnect());
      const size = new ResizeObserver(place); size.observe(layer); off.push(() => size.disconnect());
      place();
    },
    stop() { for (const f of off.splice(0)) f(); if (shown) shown.track.removeEventListener('cuechange', draw); shown = null; },
  };
}
