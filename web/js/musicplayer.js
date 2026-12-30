// The music player: one <audio>, a queue, the bar at the bottom of every page and the panel beside it (what is
// playing, the queue, the words). It keeps playing while you move around. The pages themselves are in music.js.
import { api, h, icon, toast, act, openModal, openMenu, move, calm, habit, tabs, emptyState, fmtTime } from './core.js';

export const P = { queue: [], index: -1, audio: null, bar: null, listened: 0, lastTick: 0, saveTimer: null, source: null, shuffled: null, repeat: habit.get('music_repeat', 'off'), me: null };
export const current = () => P.queue[P.index] || null;
const canOgg = () => document.createElement('audio').canPlayType('audio/ogg; codecs="opus"') !== '';
const quality = () => habit.get('music_q', 'original');
const playing = () => !!(P.audio && !P.audio.paused);

function report() {
  const t = current();
  if (t && P.listened >= 5) api('/api/music/plays', { method: 'POST', body: { trackId: t.id, seconds: Math.round(P.listened) } }).catch(() => {});
  P.listened = 0;
}
function saveQueue() {
  clearTimeout(P.saveTimer);
  P.saveTimer = setTimeout(() => api('/api/music/queue', { method: 'PUT', body: { trackIds: P.queue.map((t) => t.id), index: Math.max(0, P.index), position: P.audio ? P.audio.currentTime : 0 } }).catch(() => {}), 1500);
}
const changed = () => { saveQueue(); drawSide(); };

// ---------------------------------------------------------------------------
// Small parts that show what is going on, wherever they are on the page
// ---------------------------------------------------------------------------
/** Three little bars; they move only while something plays. */
export const bars = () => h('span.eq', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
/** Play and pause in one place, changing into each other. */
const playPause = () => h('span.pp', icon('play'), icon('pause'));
/** Marks rows, tiles and buttons that belong to what plays now. Everything is found by its data attributes. */
export function markAll(root = document) {
  const t = current(), on = playing(); document.body.classList.toggle('music-on', on);
  for (const e of root.querySelectorAll('[data-track]')) { const now = !!t && Number(e.dataset.track) === t.id; e.classList.toggle('now', now); const b = e.querySelector('.nr-main'); if (b) { if (now) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); } }
  for (const e of root.querySelectorAll('[data-set]')) { const own = !!t && !!P.source && P.source.key === e.dataset.set; e.classList.toggle('now', own); if (e.classList.contains('play-round')) { e.classList.toggle('is-playing', own && on); e.setAttribute('aria-label', `${own && on ? 'Pauzeren' : 'Afspelen'}: ${e.dataset.name}`); } }
}
export function heart(t) {
  const b = h('button.icon-btn.heart', { 'aria-pressed': String(!!t.liked), 'data-like': t.id, 'aria-label': `${t.title}: vind ik leuk`, onclick: () => like(t, b) }, icon('heart'));
  return b;
}
const showLike = (t) => { for (const b of document.querySelectorAll(`[data-like="${Number(t.id)}"]`)) b.setAttribute('aria-pressed', String(!!t.liked)); for (const x of P.queue) if (x.id === t.id) x.liked = t.liked; };
function like(t, b) {
  t.liked = !t.liked; showLike(t);
  if (t.liked) move(b.firstElementChild, [{ transform: 'scale(1)' }, { transform: 'scale(.72)', offset: 0.3 }, { transform: 'scale(1.28)', offset: 0.65 }, { transform: 'scale(1)' }], 250, 'linear');
  api(`/api/music/likes/${t.id}`, { method: t.liked ? 'PUT' : 'DELETE' }).then(() => document.dispatchEvent(new Event('kinoko:library')), (e) => { t.liked = !t.liked; showLike(t); toast(e.message, 'bad'); });
}
/** A round button that plays a collection, or pauses it when it is the one playing. `load()` gives the tracks. */
export function playRound(source, load, cls = '') {
  const b = h(`button.play-round${cls}`, { 'data-set': source.key, 'data-name': source.name, 'aria-label': `Afspelen: ${source.name}`, onclick: (e) => { e.preventDefault(); e.stopPropagation(); if (P.source && P.source.key === source.key && current()) toggle(); else act(b, async () => { const t = await load(); if (t.length) playTracks(t, 0, source); else toast('Hier staan nog geen nummers.'); }); } }, playPause());
  return b;
}
/** Two pictures on top of each other: the new one fades in when it is ready. */
function coverStack(cls) {
  const box = h(`div.${cls}`, h('img', { alt: '' }), h('img', { alt: '' }), h('span.no-cover', icon('note')));
  let at = 0, url = null;
  box.show = (src) => {
    if (src === url) return; url = src; const old = box.children[at], next = box.children[at = 1 - at];
    if (!src) { old.classList.remove('on'); next.classList.remove('on'); return; }
    next.src = src; const ready = () => { if (url !== src) return; next.classList.add('on'); old.classList.remove('on'); }; next.decode().then(ready, () => next.classList.remove('on'));
  };
  return box;
}
/** A bar to drag or click in, that also listens to the arrow keys. */
function slider(label, { set, step }) {
  const fill = h('i'), dot = h('span.dot', h('i')), el = h('div.slider', { role: 'slider', tabIndex: 0, 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('div.line', fill), dot);
  let held = false; const at = (e) => { const r = el.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
  el.draw = (f, text) => { if (held) return; paint(f); el.setAttribute('aria-valuenow', String(Math.round(f * 100))); el.setAttribute('aria-valuetext', text); };
  const paint = (f) => { fill.style.transform = `scaleX(${f})`; dot.style.transform = `translateX(${f * 100}%)`; };
  el.addEventListener('pointerdown', (e) => { if (e.button) return; el.setPointerCapture(e.pointerId); held = true; paint(at(e)); });
  el.addEventListener('pointermove', (e) => { if (held) paint(at(e)); });
  el.addEventListener('pointerup', (e) => { if (!held) return; held = false; set(at(e)); }); el.addEventListener('pointercancel', () => { held = false; });
  el.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); step(d); } });
  return el;
}

// ---------------------------------------------------------------------------
// The bar and the panel
// ---------------------------------------------------------------------------
const transport = () => {
  const b = (label, ic, onclick, cls = '') => h(`button.icon-btn${cls}`, { 'aria-label': label, title: label, onclick }, icon(ic));
  return h('div.transport', b('Willekeurige volgorde', 'shuffle', shuffle, '.js-shuffle'), b('Vorige', 'prev', () => step(-1)), h('button.play-round.white.js-play', { 'aria-label': 'Afspelen', onclick: toggle }, playPause()), b('Volgende', 'next', () => step(1)), b('Herhalen: uit', 'repeat', nextRepeat, '.js-repeat'));
};
const seekBar = () => { const s = slider('Plek in het nummer', { set: (f) => { const d = length(); if (d) seekTo(f * d); }, step: (d) => seekTo(P.audio.currentTime + d * 5) }), a = h('span.num', '0:00'), b = h('span.num', '0:00'); const box = h('div.seek-line', a, s, b); box.draw = () => { const t = P.audio ? P.audio.currentTime : 0, d = length(); s.draw(d ? Math.min(1, t / d) : 0, `${fmtTime(t)} van ${fmtTime(d)}`); a.textContent = fmtTime(t); b.textContent = fmtTime(d); }; return box; };
const length = () => (P.audio && Number.isFinite(P.audio.duration) && P.audio.duration) || (current() || {}).duration || 0;
function seekTo(s) { if (!P.audio) return; P.audio.currentTime = Math.max(0, Math.min(length() - 0.5, s)); drawTime(); reportState(); }
export function toggle() { const a = P.audio; if (!a) return; if (a.paused) a.play().catch(() => {}); else a.pause(); }

let bar = null, side = null;
const moreButton = (cls = '') => { const b = h(`button.icon-btn${cls}`, { 'aria-label': 'Meer over dit nummer', 'aria-haspopup': 'menu', onclick: () => { const t = current(); if (t) openMenu(b, [...trackMenu(t, { playing: true }), '-', { label: 'Speler sluiten', icon: 'x', onclick: stop }]); } }, icon('more')); return b; };
const deviceButton = () => { const b = h('button.icon-btn.dev', { 'aria-label': 'Afspelen op een ander apparaat', title: 'Afspelen op een ander apparaat', 'aria-haspopup': 'menu', onclick: () => act(b, () => devices(b)) }, icon('screen')); return b; };
// A film and music at the same time is never what somebody wants.
document.addEventListener('kinoko:layer', () => setTimeout(() => { if (document.querySelector('#layer .player') && playing()) P.audio.pause(); }));
function ensureBar() {
  if (bar) return;
  const a = P.audio = new Audio(); a.preload = 'auto'; a.volume = Math.max(0, Math.min(1, Number(habit.get('music_vol', '1')) || 0));
  const cover = coverStack('b-cover'), names = h('div.names'), seek = seekBar(), like = h('div.like'), vol = slider('Geluid', { set: (f) => volume(f), step: (d) => volume(a.volume + d * 0.05) }), mute = h('button.icon-btn', { 'aria-label': 'Geluid uit of aan', onclick: () => { a.muted = !a.muted; drawVolume(); } }, icon('vol')), line = h('i');
  const open = (tab, label, ic) => h('button.icon-btn', { 'aria-label': label, title: label, 'data-side': tab, 'aria-expanded': 'false', onclick: () => showSide(tab) }, icon(ic));
  const more = moreButton('.b-more');
  const now = h('div.b-now', h('button.b-open', { 'aria-label': 'Speler openen', onclick: () => showSide('now') }), cover, names, like, more);
  bar = P.bar = h('section.playbar', { 'aria-label': 'Muziekspeler' }, now, h('div.b-mid', transport(), seek), h('div.b-end', open('words', 'Songtekst', 'lyrics'), open('queue', 'Wachtrij', 'list'), deviceButton(), h('div.b-vol', mute, vol)), h('button.play-round.white.js-play.b-small', { 'aria-label': 'Afspelen', onclick: toggle }, playPause()), h('div.b-line', line));
  bar.draw = () => { const t = current(); if (!t) return; cover.show(t.cover); names.replaceChildren(h('a.n', { href: `/muziek/album/${t.albumId}` }, t.title), h('a.s', { href: `/muziek/artiest/${t.artistId}` }, t.artist)); like.replaceChildren(heart(t)); };
  bar.time = () => { seek.draw(); const d = length(); line.style.transform = `scaleX(${d ? a.currentTime / d : 0})`; };
  bar.volume = () => { const v = a.muted ? 0 : a.volume; vol.draw(v, `${Math.round(v * 100)}%`); mute.replaceChildren(icon(v === 0 ? 'mute' : 'vol')); };
  side = buildSide(); document.body.append(side, bar); document.body.classList.add('has-bar'); drawVolume(); drawModes(); placeSide();
  a.addEventListener('play', () => { P.lastTick = Date.now(); drawPlaying(); reportState(); }); a.addEventListener('pause', () => { drawPlaying(); reportState(); saveQueue(); });
  a.addEventListener('timeupdate', () => { const n = Date.now(); if (!a.paused && n - P.lastTick < 2000) P.listened += (n - P.lastTick) / 1000; P.lastTick = n; drawTime(); });
  a.addEventListener('durationchange', drawTime); a.addEventListener('ended', () => step(1, true));
  a.addEventListener('error', () => { if (a.src && a.getAttribute('src')) toast('Dit nummer kan nu niet worden afgespeeld.', 'bad', { label: 'Volgende', run: () => step(1) }); });
  if ('mediaSession' in navigator) { navigator.mediaSession.setActionHandler('nexttrack', () => step(1)); navigator.mediaSession.setActionHandler('previoustrack', () => step(-1)); }
  window.addEventListener('pagehide', report);
}
const drawTime = () => { if (bar) bar.time(); if (side) side.time(); };
function drawPlaying() { const on = playing(); for (const b of document.querySelectorAll('.js-play')) { b.classList.toggle('is-playing', on); b.setAttribute('aria-label', on ? 'Pauzeren' : 'Afspelen'); } markAll(); }
function volume(v) { v = Math.max(0, Math.min(1, v)); P.audio.volume = v; P.audio.muted = false; habit.set('music_vol', String(v)); drawVolume(); }
const drawVolume = () => bar && bar.volume();
function drawModes() {
  const text = { off: 'uit', all: 'alles', one: 'dit nummer' }[P.repeat];
  for (const b of document.querySelectorAll('.js-shuffle')) { b.classList.toggle('on', !!P.shuffled); b.setAttribute('aria-pressed', String(!!P.shuffled)); }
  for (const b of document.querySelectorAll('.js-repeat')) { b.classList.toggle('on', P.repeat !== 'off'); b.setAttribute('aria-label', `Herhalen: ${text}`); b.title = `Herhalen: ${text}`; b.replaceChildren(icon(P.repeat === 'one' ? 'repeat1' : 'repeat')); }
}
function nextRepeat() { P.repeat = { off: 'all', all: 'one', one: 'off' }[P.repeat] || 'off'; habit.set('music_repeat', P.repeat === 'off' ? '' : P.repeat); drawModes(); }
const mix = (list) => { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
/** Shuffles what still has to come; off again puts it back in its own order. */
function shuffle() {
  const t = current(); if (!t) return;
  if (P.shuffled) { const order = P.shuffled; P.shuffled = null; const left = new Set(P.queue), back = order.filter((x) => left.has(x)), extra = P.queue.filter((x) => !order.includes(x)); P.queue = [...back, ...extra]; P.index = P.queue.indexOf(t); }
  else { P.shuffled = P.queue.slice(); P.queue = [...P.queue.slice(0, P.index + 1), ...mix(P.queue.slice(P.index + 1))]; }
  drawModes(); changed();
}
export function stop() {
  report(); clearTimeout(P.saveTimer); if (P.audio) { P.audio.pause(); P.audio.removeAttribute('src'); window.removeEventListener('pagehide', report); }
  if (bar) { bar.remove(); side.remove(); bar = P.bar = side = null; P.audio = null; } document.body.classList.remove('has-bar', 'side-docked', 'side-open'); P.queue = []; P.index = -1; P.source = null; P.shuffled = null; markAll(); reportState();
}
window.addEventListener('kinoko:signout', stop);

let asked = 0;
async function start(index, position = 0, autoplay = true) {
  report(); P.index = index; const t = current(), mine = ++asked; if (!t) return;
  ensureBar(); bar.draw(); drawSide(); markAll();
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album, artwork: t.cover ? [{ src: t.cover }] : [] });
  try {
    const r = await api(`/api/music/tracks/${t.id}/play`, { method: 'POST', body: { quality: quality(), format: canOgg() ? 'opus' : 'aac' } });
    if (mine !== asked || !P.audio) return;   // the user moved on while this was loading
    P.audio.src = r.url;
    if (position > 1) P.audio.addEventListener('loadedmetadata', () => { if (mine === asked) P.audio.currentTime = position; }, { once: true });
    if (autoplay) await P.audio.play().catch(() => {});
  } catch (e) { if (mine === asked) toast(e.message, 'bad'); }
  saveQueue(); document.dispatchEvent(new Event('kinoko:track'));
}
export function step(d, ended = false) {
  if (!P.audio) return;
  if (ended && P.repeat === 'one') { report(); P.audio.currentTime = 0; P.audio.play().catch(() => {}); return; }
  if (d < 0 && P.audio.currentTime > 4) { P.audio.currentTime = 0; return; }
  let n = P.index + d;
  if (n < 0) { if (P.repeat !== 'all') { P.audio.currentTime = 0; return; } n = P.queue.length - 1; }
  if (n >= P.queue.length) { if (P.repeat !== 'all') { if (ended) { report(); P.audio.pause(); } return; } n = 0; }
  start(n);
}
/** Replaces the queue with these tracks and starts at `index`. `source`: { key, name, href } says where they come from. */
export function playTracks(tracks, index = 0, source = null) { if (!tracks.length) return; P.queue = tracks.slice(); P.source = source; P.shuffled = null; start(index); drawModes(); }
export function playShuffled(tracks, source) { if (tracks.length) { const all = tracks.slice(); playTracks(mix(all), 0, source); P.shuffled = all; drawModes(); } }
const undoQueue = (was, index) => ({ label: 'Ongedaan maken', run: () => { const t = current(); P.queue = was; P.index = t ? was.indexOf(t) : index; changed(); } });
export function playNext(tracks) { if (P.index < 0) { playTracks(tracks); return; } const was = P.queue.slice(); P.queue.splice(P.index + 1, 0, ...tracks); changed(); toast('Speelt hierna', '', undoQueue(was, P.index)); }
export function addToQueue(tracks) { if (P.index < 0) { playTracks(tracks); return; } const was = P.queue.slice(); P.queue.push(...tracks); changed(); toast('Staat in de wachtrij', '', undoQueue(was, P.index)); }
/** Endless music that goes with a track, album or artist. `what` is the question to the server, such as "album=3". */
export const radio = (what, name, first = []) => act(null, async () => { const r = await api(`/api/music/radio?${what}`), all = [...first, ...r.items]; if (!all.length) throw new Error('Kinoko vond niets dat hierbij past.'); playTracks(all, 0, { key: `radio:${what}`, name: `Radio: ${name}` }); toast(`Radio bij ${name}`); });

/** What can be done with one track; the same menu everywhere. */
export function trackMenu(t, { playing: isNow = false, extra = [] } = {}) {
  return [h('div.menu-head', h('b', t.title), h('span', `${t.artist}, ${t.album}`)),
    !isNow && { label: 'Speel hierna', icon: 'next', onclick: () => playNext([t]) }, !isNow && { label: 'Aan wachtrij toevoegen', icon: 'list', onclick: () => addToQueue([t]) },
    { label: 'Aan playlist toevoegen', icon: 'plus', onclick: () => addToPlaylist([t], t.title) }, { label: 'Start radio', icon: 'radio', onclick: () => radio(`track=${t.id}`, t.title, [t]) },
    { label: 'Naar album', icon: 'note', href: `/muziek/album/${t.albumId}` }, { label: 'Naar artiest', icon: 'users', href: `/muziek/artiest/${t.artistId}` }, ...extra];
}
export async function addToPlaylist(tracks, name) {
  const box = h('div.stack.tight', h('p.muted', 'Playlists laden…')), field = h('input.input', { placeholder: 'Nieuwe playlist', 'aria-label': 'Naam van een nieuwe playlist', maxLength: 80 }), ids = tracks.map((t) => t.id);
  const done = (p) => { m.close(); toast(`Toegevoegd aan ${p}`); document.dispatchEvent(new Event('kinoko:library')); };
  const m = openModal(h('div.stack', h('h2', 'Aan welke playlist?'), h('p.muted', name), box, h('form.row', { onsubmit: (e) => { e.preventDefault(); if (!field.value.trim()) { field.focus(); return; } act(e.submitter, async () => { const r = await api('/api/music/playlists', { method: 'POST', body: { name: field.value } }); await api(`/api/music/playlists/${r.id}/items`, { method: 'POST', body: { trackIds: ids } }); done(field.value.trim()); }); } }, h('div.grow', field), h('button.btn', 'Maken'))), { small: true });
  try {
    const mine = (await api(`/api/music/playlists?track=${ids[0]}`)).items.filter((p) => p.canEdit);
    box.replaceChildren(...(mine.length ? mine.map((p) => h(`button.pick${tracks.length === 1 && p.has ? '.on' : ''}`, { onclick: (e) => act(e.currentTarget, async () => { await api(`/api/music/playlists/${p.id}/items`, { method: 'POST', body: { trackIds: ids } }); done(p.name); }) }, h('span.grow', h('b', p.name), h('small', tracks.length === 1 && p.has ? 'Staat er al in' : `${p.count} nummers`)), icon('check'))) : [h('p.muted', 'Je hebt nog geen playlists. Maak er hieronder een.')]));
  } catch (e) { box.replaceChildren(h('p.err', e.message)); }
}

// ---------------------------------------------------------------------------
// Playing somewhere else: other Kinokos of this account, Chromecasts, tv's and amplifiers
// ---------------------------------------------------------------------------
async function devices(btn) {
  const [own, cast] = await Promise.all([api('/api/music/devices').catch(() => ({ devices: [] })), Promise.race([api('/api/cast/devices').catch(() => ({ devices: [] })), new Promise((r) => { setTimeout(() => r({ devices: [], late: true }), 6000); })])]);
  if (!btn.isConnected) return;
  const t = current(), others = own.devices.filter((d) => d.id !== P.me);
  const remote = (name, ctl) => {
    for (const x of document.querySelectorAll('.offer')) x.remove();
    let paused = false; const box = h('div.offer', h('div.grow', h('small', `Speelt op ${name}`), h('b', t.title)), h('button.btn', { onclick: (e) => { paused = !paused; ctl(paused ? 'pause' : 'play'); e.currentTarget.textContent = paused ? 'Verder' : 'Pauze'; } }, 'Pauze'), h('button.btn', { onclick: () => { ctl('stop'); box.remove(); toggle(); } }, 'Hier verder')); document.body.append(box);
  };
  const fail = (e) => toast(e.message, 'bad');
  openMenu(btn, [h('div.menu-head', h('b', 'Waar wil je luisteren?')), { label: 'Deze browser', icon: 'screen', on: true, onclick: () => { if (!playing()) toggle(); } },
    others.map((d) => ({ label: d.name, icon: 'screen', note: d.state && d.state.playing ? 'speelt nu' : 'Kinoko', onclick: () => act(null, async () => {
      const cmd = (body) => api(`/api/music/devices/${d.id}/command`, { method: 'POST', body });
      await cmd({ cmd: 'load', trackIds: P.queue.map((x) => x.id), index: P.index, position: P.audio.currentTime }); P.audio.pause(); remote(d.name, (c) => cmd({ cmd: c === 'stop' ? 'pause' : c }).catch(fail));
    }) })),
    cast.devices.map((d) => ({ label: d.name, icon: d.kind === 'chromecast' ? 'tv' : 'vol', note: d.busy ? 'in gebruik' : d.kind === 'chromecast' ? 'Chromecast' : 'DLNA', onclick: () => act(null, async () => { await api(`/api/cast/${d.id}/play`, { method: 'POST', body: { trackId: t.id, position: P.audio.currentTime } }); P.audio.pause(); remote(d.name, (c) => api(`/api/cast/${d.id}/control`, { method: 'POST', body: { cmd: c } }).catch(fail)); }) })),
    !others.length && !cast.devices.length && h('p.menu-note', cast.late ? 'Er antwoordde nog geen ander apparaat. Probeer het zo nog eens.' : 'Geen andere apparaten gevonden. Open Kinoko op je telefoon, of zet je tv of luidspreker aan.')]);
}

// ---------------------------------------------------------------------------
// The panel on the right
// ---------------------------------------------------------------------------
const wide = () => innerWidth > 1180 && document.body.classList.contains('music-page');
let drawer = false, tab = 'now';
/** On a wide music page the panel is a column of its own; anywhere else it slides over the page. */
export function placeSide() {
  if (!side) return;
  const docked = wide() && habit.get('music_side') !== 'off', open = docked || drawer; document.body.classList.toggle('side-docked', docked); document.body.classList.toggle('side-open', open && !docked);
  side.inert = !open; for (const b of document.querySelectorAll('[data-side]')) b.setAttribute('aria-expanded', String(open && b.dataset.side === tab));
}
window.addEventListener('resize', placeSide); window.addEventListener('popstate', () => { if (drawer) { drawer = false; placeSide(); } });
let opener = null;
function showSide(want) {
  const open = document.body.classList.contains('side-docked') || drawer;
  if (open && tab === want) { closeSide(); return; }
  if (!open) { opener = document.activeElement; if (wide()) habit.set('music_side', ''); else drawer = true; }
  side.tabs.set(want); side.pick(want); placeSide(); if (!open) side.tabs.querySelector('[aria-selected=true]').focus({ preventScroll: true });
}
export function closeSide() { if (wide()) habit.set('music_side', 'off'); drawer = false; placeSide(); if (opener && opener.isConnected) opener.focus({ preventScroll: true }); opener = null; }
function buildSide() {
  const cover = coverStack('s-cover'), info = h('div'), next = h('div'), seek = seekBar(), now = h('div.pane', cover, info, h('div.s-big', seek, transport(), h('div.s-tools', deviceButton(), moreButton())), next), queue = h('div.pane'), words = h('div.pane.words'), panes = { now, queue, words };
  const pick = (v, dir = 0) => { tab = v; for (const [k, p] of Object.entries(panes)) p.classList.toggle('hide', k !== v); if (dir) move(panes[v], [{ opacity: 0, transform: `translateX(${dir * 16}px)` }, { opacity: 1, transform: 'none' }], 240, 'ease'); if (v === 'words') loadWords(); placeSide(); };
  const el = h('aside.side', { 'aria-label': 'Speelt nu' }), t = tabs([['now', 'Speelt nu'], ['queue', 'Wachtrij'], ['words', 'Tekst']], 'now', pick, 'Speler');
  el.append(h('div.s-top', t, h('button.icon-btn', { 'aria-label': 'Paneel sluiten', onclick: closeSide }, icon('x'))), now, queue, words); el.tabs = t; el.pick = pick;
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drawer) { e.stopPropagation(); closeSide(); } });
  el.draw = () => {
    const x = current(); if (!x) return; cover.show(x.cover);
    info.replaceChildren(h('div.s-info', h('div.grow', h('a.title', { href: `/muziek/album/${x.albumId}` }, x.title), h('a.muted', { href: `/muziek/artiest/${x.artistId}` }, x.artist)), heart(x)));
    const n = P.queue[P.index + 1]; next.replaceChildren(...(n ? [h('h3', 'Hierna'), queueRow(n, P.index + 1, false)] : []));
    drawQueue(queue); if (tab === 'words') loadWords();
  };
  el.time = () => { seek.draw(); wordsTime(); };
  // Words: the line that is sung is bright and stays at a third of the height.
  let lines = null, rows = [], at = -1, of = 0, still = 0;
  words.addEventListener('wheel', () => { still = Date.now() + 4000; }, { passive: true }); words.addEventListener('touchmove', () => { still = Date.now() + 4000; }, { passive: true });
  async function loadWords() {
    const x = current(); if (!x || of === x.id) return; of = x.id; lines = null; at = -1; words.replaceChildren(h('div.skel', { style: { height: '160px' } })); words.scrollTop = 0;
    let d; try { d = await api(`/api/music/tracks/${x.id}/lyrics`); } catch (e) { of = 0; words.replaceChildren(emptyState('De tekst kon niet worden geladen', e.message)); return; }
    if (of !== x.id) return;
    if (d.synced) { lines = d.lines; rows = lines.map((l) => h('button.verse', { onclick: () => { still = 0; seekTo(l.t); if (P.audio.paused) toggle(); } }, l.text || '♪')); words.replaceChildren(...rows); wordsTime(); }
    else if (d.plain) words.replaceChildren(h('p.plain', d.plain)); else words.replaceChildren(emptyState('Geen songtekst', 'Zet een .lrc-bestand met dezelfde naam naast het nummer, of de tekst in het bestand zelf.'));
  }
  function wordsTime() {
    if (!lines || tab !== 'words' || side.inert) return; const t = P.audio.currentTime + 0.2, i = lines.findLastIndex((l) => l.t <= t); if (i === at) return; at = i;
    rows.forEach((r, k) => { r.classList.toggle('sung', k < i); r.classList.toggle('sings', k === i); });
    if (i >= 0 && Date.now() > still) words.scrollTo({ top: rows[i].offsetTop - words.clientHeight / 3, behavior: calm() ? 'auto' : 'smooth' });
  }
  setTimeout(() => pick('now')); return el;
}
const drawSide = () => { if (side) { side.draw(); markAll(side); } };
function queueRow(t, i, full = true) {
  const grip = full && h('button.icon-btn.grip', { 'aria-label': `${t.title} verplaatsen, plek ${i + 1}. Gebruik pijl omhoog en omlaag.`, 'data-i': i }, icon('grip')), row = h('li.nr', { 'data-i': i }, h('button.nr-main', { onclick: () => (i === P.index ? toggle() : start(i)) }, t.cover ? h('img', { src: t.cover, alt: '', loading: 'lazy' }) : h('span.no', icon('note')), h('span.grow', h('b', t.title), h('small', t.artist))), i === P.index && bars(),
    full && i !== P.index && h('button.icon-btn', { 'aria-label': `${t.title} uit de wachtrij halen`, onclick: () => { const was = P.queue.slice(), at = P.index; P.queue.splice(i, 1); if (i < P.index) P.index--; changed(); toast('Uit de wachtrij gehaald', '', undoQueue(was, at)); } }, icon('x')), grip);
  if (i === P.index) row.classList.add('now'); if (grip) dragRow(row, grip, i); return full ? row : h('ul', row);
}
function moveTo(from, to) { if (to < 0 || to >= P.queue.length || from === to) return false; const cur = current(); P.queue.splice(to, 0, P.queue.splice(from, 1)[0]); P.index = P.queue.indexOf(cur); changed(); return true; }
function drawQueue(box) { const y = box.scrollTop, from = Math.max(0, P.index), list = P.queue.slice(from, from + 200); box.replaceChildren(h('p.muted.small', `${P.queue.length - from} ${P.queue.length - from === 1 ? 'nummer' : 'nummers'}${P.source ? `, uit ${P.source.name}` : ''}`), h('ul.queue', list.map((t, k) => queueRow(t, from + k)))); box.scrollTop = y; }
/** Dragging by the grip: the others make room while you move, and the queue changes when you let go. */
function dragRow(row, grip, i) {
  grip.addEventListener('keydown', (e) => { const d = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (!d || i + d <= P.index) return; e.preventDefault(); if (moveTo(i, i + d)) side.querySelector(`.grip[data-i="${i + d}"]`)?.focus(); });
  grip.addEventListener('pointerdown', (e) => {
    if (i === P.index) return; e.preventDefault(); grip.setPointerCapture(e.pointerId);
    const y0 = e.clientY, hgt = row.offsetHeight, rows = [...row.parentElement.children], me = rows.indexOf(row); let to = me; row.classList.add('dragged');
    const go2 = (ev) => { const dy = ev.clientY - y0; to = Math.max(1, Math.min(rows.length - 1, me + Math.round(dy / hgt))); row.style.transform = `translateY(${dy}px)`; rows.forEach((r, k) => { if (r !== row) r.style.transform = k > me && k <= to ? `translateY(${-hgt}px)` : k < me && k >= to ? `translateY(${hgt}px)` : ''; }); };
    const end = () => { grip.removeEventListener('pointermove', go2); row.classList.remove('dragged'); if (!moveTo(i, i + to - me)) rows.forEach((r) => { r.style.transform = ''; }); };
    grip.addEventListener('pointermove', go2); grip.addEventListener('pointerup', end, { once: true }); grip.addEventListener('pointercancel', end, { once: true });
  });
}

// ---------------------------------------------------------------------------
// Kinoko Connect: this browser is a player the user's other devices can see and control
// ---------------------------------------------------------------------------
function reportState() {
  const t = current();
  window.dispatchEvent(new CustomEvent('kinoko:send', { detail: { t: 'player', state: { trackId: t ? t.id : null, title: t ? t.title : '', artist: t ? t.artist : '', cover: t ? t.cover : null, playing: playing(), position: P.audio ? P.audio.currentTime : 0, duration: t ? t.duration : 0 } } }));
}
document.addEventListener('kinoko:track', reportState);
setInterval(() => { if (playing()) reportState(); }, 10_000);
window.addEventListener('kinoko:event', (e) => {
  const m = e.detail; if (m && m.t === 'hello') P.me = m.id;
  if (!m || m.t !== 'control') return;
  if (m.cmd === 'load' && Array.isArray(m.items) && m.items.length) { P.queue = m.items; P.source = null; P.shuffled = null; start(Math.min(m.index || 0, m.items.length - 1), m.position || 0, m.play !== false); return; }
  if (!P.audio) return;
  if (m.cmd === 'play') P.audio.play().catch(() => {}); else if (m.cmd === 'pause') P.audio.pause(); else if (m.cmd === 'next') step(1); else if (m.cmd === 'previous') step(-1);
  else if (m.cmd === 'seek') P.audio.currentTime = m.position || 0; else if (m.cmd === 'volume') volume(m.volume);
  setTimeout(reportState, 300);
});
/** Brings back the queue from last time, paused, so the bar is there when music was playing before. */
export async function restoreQueue() {
  if (P.index >= 0 || P.asked) return; P.asked = true;
  try { const q = await api('/api/music/queue'); if (q.items.length && P.index < 0) { P.queue = q.items; await start(q.index, q.position, false); } } catch { /* no music, or not signed in */ }
}
