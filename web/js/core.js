// Shared plumbing for the web GUI: API client, tiny DOM helper, router, toasts.

export const state = { user: null, info: null, token: localStorage.getItem('kinoko_token') || '' };

export class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }

// Everything that arrives as JSON (from the server, a socket or storage) goes through here. Its objects get
// a mark, and h() below never takes a marked object for a set of attributes: data stays data, whatever it holds.
class Data {}
export const parseData = (text) => JSON.parse(text, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.setPrototypeOf(v, Data.prototype) : v));

export async function api(path, { method = 'GET', body, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: { ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch { throw new ApiError(0, 'Kinoko is niet bereikbaar. Controleer je verbinding en of de server aanstaat.'); }
  let data = null;
  try { data = parseData(await res.text()); } catch { /* empty body */ }
  if (!res.ok) {
    if (res.status === 401 && state.token && !path.startsWith('/api/auth/login')) { setToken(''); state.user = null; go('/login'); }
    throw new ApiError(res.status, (data && data.error) || `Fout ${res.status}`);
  }
  return data;
}

/** A link to send to somebody else: at the public address of this server when it has one. */
export const linkTo = (path) => `${(state.user && state.user.shareUrl) || location.origin}${path}`;
/** Where a phone at home finds this server, also when the admin sits at the server itself. `d`: /api/admin/settings. */
export const homeAddress = (d) => (state.user && state.user.shareUrl) || (/^https?:\/\/(localhost|127\.|\[::1\])/.test(d.currentUrl) && d.lan[0]) || d.currentUrl;
/** What this browser is called in lists of devices: "Chrome op Windows". */
export function deviceName(ua = navigator.userAgent, touch = navigator.maxTouchPoints || 0) {
  const pick = (list) => (list.find(([, re]) => re.test(ua)) || [''])[0];
  const app = pick([['Edge', /Edg/], ['Opera', /OPR\//], ['Samsung Internet', /SamsungBrowser/], ['Firefox', /Firefox|FxiOS/], ['Chrome', /Chrome|CriOS/], ['Safari', /Safari/]]) || 'Browser';
  const on = pick([['iPhone', /iPhone/], ['iPad', /iPad/], ['Android', /Android/], ['Windows', /Windows/], ['ChromeOS', /CrOS/], ['Mac', /Mac OS X/], ['Linux', /Linux/]]);
  return on ? `${app} op ${on === 'Mac' && touch > 1 ? 'iPad' : on}` : app;
}

export function setToken(t) { state.token = t; if (t) localStorage.setItem('kinoko_token', t); else localStorage.removeItem('kinoko_token'); }

// The views build DOM with nested arrays and `cond && node`. Native append /
// replaceChildren would print those as "[object …]" / "false", so within this
// app they flatten arrays and skip empty values — the same rules h() follows.
const tidy = (kids) => kids.flat(Infinity).filter((k) => k != null && k !== false);
for (const method of ['append', 'replaceChildren']) {
  const native = Element.prototype[method];
  Element.prototype[method] = function patched(...kids) { return native.apply(this, tidy(kids)); };
}

// Attributes that would turn a string into markup or code. There is no way to set them through h().
const NEVER = new Set(['innerhtml', 'outerhtml', 'srcdoc', 'html', 'nonce', '__proto__', 'prototype', 'constructor']);
const LINKS = new Set(['href', 'src', 'action', 'formaction', 'data', 'poster', 'xlink:href']);
/** Addresses must lead somewhere, not do something: no javascript:, and data: only for pictures. */
const safeLink = (v) => { const s = String(v).replace(/[\u0000-\u0020]+/g, '').toLowerCase(); return !/^[a-z][a-z0-9+.-]*:/.test(s) || /^(?:https?|blob|kinoko|mailto):/.test(s) || /^data:image\/(?:png|jpeg|gif|webp|avif);/.test(s); };
function setAttr(el, k, v) {
  if (v == null || v === false) return;
  const name = k.toLowerCase();
  if (NEVER.has(name)) { console.warn(`h(): "${k}" kan niet worden gezet`); return; }
  if (name.startsWith('on')) { if (typeof v === 'function') el.addEventListener(name.slice(2), v); return; }
  if (LINKS.has(name) && !safeLink(v)) return;
  if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
  else if (k in el && k !== 'list') { try { el[k] = v; } catch { el.setAttribute(k, v); } }
  else el.setAttribute(k, v === true ? '' : v);
}
const isAttrs = (x) => x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;

/**
 * h('div.card', { onclick }, child, …) → element. Strings become text, never HTML. Only an object written
 * out in our own code sets attributes; an object from the server in a place where text was expected is skipped.
 */
export function h(spec, ...rest) {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const part of rest.flat(Infinity)) {
    if (part == null || part === false) continue;
    if (part instanceof Node) el.append(part);
    else if (isAttrs(part)) for (const [k, v] of Object.entries(part)) setAttr(el, k, v);
    else if (typeof part !== 'object' && typeof part !== 'function') el.append(String(part));
  }
  return el;
}
const SVG = 'http://www.w3.org/2000/svg';
/** The same for drawings: svg('path', { d }) → SVG element. */
export function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids);
  return el;
}

const ICON = {
  play: '<path d="M7 4.500v15a1 1 0 0 0 1.500.860l12.500-7.500a1 1 0 0 0 0-1.720L8.500 3.640A1 1 0 0 0 7 4.500z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4" width="4.500" height="16" rx="1.200" fill="currentColor" stroke="none"/><rect x="13.500" y="4" width="4.500" height="16" rx="1.200" fill="currentColor" stroke="none"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', check: '<path d="m5 12.500 4.500 4.500L19 7.500"/>', x: '<path d="M6 6l12 12M18 6 6 18"/>',
  left: '<path d="m15 5-7 7 7 7"/>', right: '<path d="m9 5 7 7-7 7"/>', back: '<path d="M19 12H5m6-7-7 7 7 7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.500v.500"/>',
  users: '<circle cx="9" cy="8" r="3.500"/><path d="M2.500 20c.500-3.500 3-5.500 6.500-5.500s6 2 6.500 5.500M16 4.800a3.500 3.500 0 0 1 0 6.400M18.500 14.800c1.800.800 2.800 2.600 3 5.200"/>',
  download: '<path d="M12 4v11m0 0-4.500-4.500M12 15l4.500-4.500M5 19.500h14"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.500v3M12 18.500v3M2.500 12h3M18.500 12h3M5.300 5.300l2.100 2.100M16.600 16.600l2.100 2.100M5.300 18.700l2.100-2.100M16.600 7.400l2.100-2.100"/>',
  subs: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 13h4M13.500 13H17M7 16h7"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>', vol: '<path d="M4 9.500v5h3.500L12 19V5L7.500 9.500z" fill="currentColor"/><path d="M15.500 9a4 4 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11"/>',
  mute: '<path d="M4 9.500v5h3.500L12 19V5L7.500 9.500z" fill="currentColor"/><path d="m16 9.500 5 5M21 9.500l-5 5"/>',
  back10: '<path d="M4 12a8 8 0 1 0 2.600-5.900M4 4v4.500h4.500"/><text x="12" y="15.500" font-size="7" text-anchor="middle" fill="currentColor" stroke="none" font-weight="700">10</text>',
  fwd10: '<path d="M20 12a8 8 0 1 1-2.600-5.900M20 4v4.500h-4.500"/><text x="12" y="15.500" font-size="7" text-anchor="middle" fill="currentColor" stroke="none" font-weight="700">10</text>',
  next: '<path d="M6 5v14l10-7z" fill="currentColor" stroke="none"/><path d="M18.500 5v14"/>',
  home: '<path d="M4 11 12 4l8 7v8.500a.500.500 0 0 1-.500.500H15v-6H9v6H4.500a.500.500 0 0 1-.500-.500z"/>',
  film: '<rect x="3.500" y="4" width="17" height="16" rx="2.500"/><path d="M8 4v16M16 4v16M3.500 9H8M3.500 15H8M16 9h4.500M16 15h4.500"/>',
  tv: '<rect x="3" y="6" width="18" height="12.500" rx="2.500"/><path d="M8 21.500h8M9 2.500l3 3.500 3-3.500"/>',
  dice: '<rect x="4" y="4" width="16" height="16" rx="3.500"/><circle cx="9" cy="9" r="1.100" fill="currentColor"/><circle cx="15" cy="15" r="1.100" fill="currentColor"/><circle cx="15" cy="9" r="1.100" fill="currentColor"/><circle cx="9" cy="15" r="1.100" fill="currentColor"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1"/>',
  copy: '<rect x="8.500" y="8.500" width="11" height="11" rx="2.500"/><path d="M15.500 5.500h-8a2 2 0 0 0-2 2v8"/>',
  star: '<path d="m12 3.500 2.600 5.400 5.900.800-4.300 4.100 1 5.900L12 16.900l-5.200 2.800 1-5.900L3.500 9.700l5.900-.800z" fill="currentColor" stroke="none"/>',
  server: '<rect x="3.500" y="4" width="17" height="7" rx="2"/><rect x="3.500" y="13" width="17" height="7" rx="2"/><path d="M7 7.500h.500M7 16.500h.500"/>',
  folder: '<path d="M3.500 7a2 2 0 0 1 2-2h4l2 2.500h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.800 3 2.800 15 0 18M12 3c-2.800 3-2.800 15 0 18"/>',
  chip: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M10 3.500V7M14 3.500V7M10 17v3.500M14 17v3.500M3.500 10H7M3.500 14H7M17 10h3.500M17 14h3.500"/>',
  heart: '<path d="M12 20s-7.500-4.600-7.500-10A4.300 4.300 0 0 1 12 7.300 4.300 4.300 0 0 1 19.500 10c0 5.400-7.500 10-7.500 10z"/>',
  chat: '<path d="M4.500 6.500a2.500 2.500 0 0 1 2.500-2.500h10a2.500 2.500 0 0 1 2.500 2.500v7A2.500 2.500 0 0 1 17 16h-5l-4.500 4v-4H7a2.500 2.500 0 0 1-2.500-2.500z"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.600-5.900M20 4v4.500h-4.500"/>', trash: '<path d="M5 7h14M10 7V4.500h4V7M7 7l.800 12.500h8.400L17 7"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.500-3.500"/>', tag: '<path d="M4 4h7.500l8.500 8.500-7.500 7.500L4 11.500z"/><circle cx="8.500" cy="8.500" r="1.200"/>',
  skip: '<path d="M5 5v14l9-7z" fill="currentColor" stroke="none"/><path d="M14 5v14l6-7z" fill="currentColor" stroke="none"/>',
  bolt: '<path d="M13 2.500 5 13.500h6l-1 8 8-11h-6z"/>', spark: '<path d="M12 3v5M12 16v5M3 12h5M16 12h5M6 6l3 3M15 15l3 3M6 18l3-3M15 9l3-3"/>', cpu: '<rect x="5" y="5" width="14" height="14" rx="2.500"/><path d="M9.500 9.500h5v5h-5z"/>',
  lock: '<rect x="5" y="10.500" width="14" height="9.500" rx="2.500"/><path d="M8.500 10.500V8a3.500 3.500 0 0 1 7 0v2.500"/>', cloud: '<path d="M7 18.500a4 4 0 0 1-.500-7.970A5.500 5.500 0 0 1 17.200 9.600 4.500 4.500 0 0 1 17 18.500z"/>',
  layers: '<path d="m12 3.500 9 4.500-9 4.500-9-4.500zM3.500 12.500l8.500 4.300 8.500-4.300M3.500 16.500l8.500 4.300 8.500-4.300"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.900"/><circle cx="12" cy="12" r="1.900"/><circle cx="19" cy="12" r="1.900"/></g>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4.500 6h.010M4.500 12h.010M4.500 18h.010"/>',
  sliders: '<path d="M3 7h9M18 7h3M3 17h3M12 17h9"/><circle cx="15" cy="7" r="2.500"/><circle cx="9" cy="17" r="2.500"/>',
  note: '<path d="M9.500 17.500V5.500l10-2v12"/><circle cx="7" cy="17.500" r="2.500"/><circle cx="17" cy="15.500" r="2.500"/>',
  key: '<circle cx="8" cy="15.500" r="4"/><path d="m11 12.500 8.500-8.500M16 7.500l3 3"/>',
  shield: '<path d="M12 3.500 5 6v5.500c0 4.300 2.900 7.600 7 9 4.100-1.400 7-4.700 7-9V6z"/><path d="m9 12 2.200 2.200L15.200 10"/>',
  exit: '<path d="M10 4H6a1.500 1.500 0 0 0-1.500 1.500v13A1.500 1.500 0 0 0 6 20h4M14.500 8l4 4-4 4M18.500 12H9.500"/>',
  calendar: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8.500 3v4M15.500 3v4"/>',
  prev: '<path d="M18 5v14L8 12z" fill="currentColor" stroke="none"/><path d="M5.500 5v14"/>',
  shuffle: '<path d="M3.500 7h3.200c1.300 0 2.500.700 3.200 1.800l4.200 6.400c.700 1.100 1.900 1.800 3.200 1.800h3.200M3.500 17h3.200c1.300 0 2.500-.700 3.200-1.800M14.100 8.800c.700-1.100 1.900-1.800 3.200-1.800h3.200M18 4.500 20.500 7 18 9.500M18 14.500l2.500 2.500-2.500 2.500"/>',
  repeat: '<path d="M17 3.500 19.500 6 17 8.500M4.500 11.500V9A3 3 0 0 1 7.500 6h12M7 20.500 4.500 18 7 15.500M19.500 12.500V15a3 3 0 0 1-3 3h-12"/>',
  repeat1: '<path d="M17 3.500 19.500 6 17 8.500M4.500 11.500V9A3 3 0 0 1 7.500 6h12M7 20.500 4.500 18 7 15.500M19.500 12.500V15a3 3 0 0 1-3 3h-12M11 10.500l1.500-1v5"/>',
  grid: '<rect x="4" y="4" width="6.500" height="6.500" rx="1.200"/><rect x="13.500" y="4" width="6.500" height="6.500" rx="1.200"/><rect x="4" y="13.500" width="6.500" height="6.500" rx="1.200"/><rect x="13.500" y="13.500" width="6.500" height="6.500" rx="1.200"/>',
  sort: '<path d="M8 4.500v15M4.500 16 8 19.500 11.500 16M16 19.500v-15M12.500 8 16 4.500 19.500 8"/>',
  lyrics: '<path d="M4 5.500h16M4 10h11M4 14.500h16M4 19h8"/>',
  screen: '<rect x="3" y="4.500" width="18" height="12.500" rx="2"/><path d="M8.500 20.500h7M12 17v3.500"/>',
  grip: '<path d="M5 9h14M5 15h14"/>',
  up: '<path d="M12 19V5M5.500 11.500 12 5l6.500 6.500"/>', down: '<path d="M12 5v14M5.500 12.500 12 19l6.500-6.500"/>',
  eye: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="3"/>',
  radio: '<circle cx="12" cy="12" r="2"/><path d="M8 16a5.700 5.700 0 0 1 0-8M16 8a5.700 5.700 0 0 1 0 8M5 19a9.900 9.900 0 0 1 0-14M19 5a9.900 9.900 0 0 1 0 14"/>',
};
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'ic'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.750'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
  s.innerHTML = Object.hasOwn(ICON, name) ? ICON[name] : '';   // our own drawings above, nothing else
  return s;
}

/** A drawing that can turn into another one: swap('plus', 'check') shows the second inside an element with .on. */
export const swap = (from, to) => h('span.swap', icon(from), icon(to));

/** Our mushroom, in two flat colours. */
export const logo = () => h('span.logo', svg('svg', { viewBox: '0 0 64 64', 'aria-hidden': 'true' }, svg('path', { d: 'M32 8C17 8 7 18 7 29c0 4 2.500 6 6.500 6h37c4 0 6.500-2 6.500-6C57 18 47 8 32 8z', fill: '#8f63f5' }),
  svg('path', { d: 'M25 35h14l2.500 16c.500 3.500-2 6-5.500 6h-8c-3.500 0-6-2.500-5.500-6z', fill: '#f2f0f5' }), ...[[21.5, 22, 4], [36, 16.5, 3], [45, 26, 3.4]].map(([cx, cy, r]) => svg('circle', { cx, cy, r, fill: '#f2f0f5' }))), 'Kinoko');

// ---- motion ------------------------------------------------------------------
/** True when nothing should move: the system says so, or the viewer did (Voorkeuren). */
export const calm = () => document.documentElement.classList.contains('calm') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const curve = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
/** element.animate() with one of our curves ('ease', 'spring', 'soft-spring', 'linear'); null when at rest. */
export function move(el, frames, duration, easing = 'ease', options = {}) {
  if (calm() || !el.animate) return null;
  let how = easing === 'linear' ? 'linear' : curve(`--${easing}`);
  if (how.startsWith('var(')) how = curve('--ease');
  return el.animate(frames, { duration, easing: how || 'ease', ...options });
}
/** Choices about how this browser looks and behaves (Voorkeuren). */
export const habit = {
  get: (name, fallback = '') => { try { return localStorage.getItem(`kinoko_${name}`) ?? fallback; } catch { return fallback; } },
  set: (name, value) => { try { if (value === '' || value == null) localStorage.removeItem(`kinoko_${name}`); else localStorage.setItem(`kinoko_${name}`, value); } catch { /* private mode */ } applyHabits(); },
};
export function applyHabits() {
  document.documentElement.classList.toggle('calm', habit.get('calm') === '1');
  document.documentElement.classList.toggle('no-titles', habit.get('titles') === 'off');
}

/** Says something at the bottom of the screen for five seconds. `action`: { label, run } such as undoing it. */
export function toast(message, kind = '', action = null) {
  const box = document.getElementById('toasts');
  const el = h(`div.toast${kind ? '.' + kind : ''}`, h('span', message), action && h('button', { onclick: () => { gone(); action.run(); } }, action.label), h('button.x', { 'aria-label': 'Melding sluiten', onclick: () => gone() }, icon('x')));
  let timer = null;
  const gone = () => { clearTimeout(timer); el.classList.add('out'); setTimeout(() => { el.remove(); if (!box.children.length && box.hidePopover && box.matches(':popover-open')) box.hidePopover(); }, calm() ? 0 : 220); };
  const wait = () => { clearTimeout(timer); timer = setTimeout(gone, 5000); };
  el.addEventListener('mouseenter', () => clearTimeout(timer)); el.addEventListener('mouseleave', wait);
  el.addEventListener('focusin', () => clearTimeout(timer)); el.addEventListener('focusout', wait);
  for (const old of [...box.children]) if (old.firstElementChild.textContent === message) old.remove();
  while (box.children.length > 2) box.firstElementChild.remove();
  box.append(el);
  // The top layer, so that it is seen over a dialog and over a film that fills the screen.
  if (box.showPopover) { try { if (box.matches(':popover-open')) box.hidePopover(); box.showPopover(); } catch { /* the message is there all the same */ } }
  wait();
}
/** Runs an async action from a button: disables it meanwhile, shows errors as a toast. */
export async function act(btn, fn) {
  const focused = btn && document.activeElement === btn;
  if (btn) btn.disabled = true;
  try { return await fn(); }
  catch (e) { toast(e.message || 'Er ging iets mis.', 'bad'); return undefined; }
  finally { if (btn) { btn.disabled = false; if (focused && btn.isConnected && document.activeElement === document.body) btn.focus({ preventScroll: true }); } }
}
export async function copyText(text, label = 'Gekopieerd') {
  let done = true;
  try { await navigator.clipboard.writeText(text); }
  catch {
    // Without https there is no clipboard, only this old way. An open dialog makes the rest of the page unreachable, so it goes in there.
    const back = document.activeElement, t = h('textarea', { value: text, style: { position: 'fixed', opacity: 0 } });
    ([...document.querySelectorAll('dialog[open]')].pop() || document.body).append(t); t.select(); done = document.execCommand('copy'); t.remove();
    if (back && back.focus) back.focus({ preventScroll: true });
  }
  if (done) toast(label); else toast('Kopiëren lukt niet in deze browser. Selecteer de tekst en kopieer hem zelf.', 'bad');
}

export const fmtTime = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
};
export const fmtRuntime = (min) => (min ? (min >= 60 ? `${Math.floor(min / 60)} u${min % 60 ? ` ${min % 60} min` : ''}` : `${min} min`) : '');
/** "nog 51 min"; `sec` seconds left. */
export const fmtLeft = (sec) => (sec > 0 ? `nog ${fmtRuntime(Math.max(1, Math.round(sec / 60)))}` : '');
export const fmtBitrate = (b) => (b ? (b >= 1e6 ? `${(b / 1e6).toFixed(1).replace('.', ',')} Mbps` : `${Math.round(b / 1000)} kbps`) : '');
export const fmtSize = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1).replace('.', ',')} GB` : `${Math.round(b / 1e6)} MB`);
export const fmtDate = (ts) => (ts ? new Date(ts * 1000).toLocaleString('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'nooit');

// ---- what lies on top: dialogs, menus, the player ---------------------------
const layer = () => document.getElementById('layer');
const lock = () => document.body.classList.toggle('locked', layer().children.length > 0);
let dialogs = 0;
/** A dialog; the browser keeps the focus inside and gives it back. `onClose` runs once, however it was closed. */
export function openModal(content, { small = false, onClose } = {}) {
  let closed = false;
  const back = document.activeElement;
  const close = () => {
    if (closed) return; closed = true;
    el.close(); setTimeout(() => { el.remove(); lock(); }, calm() ? 0 : 200);
    if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
    if (onClose) onClose();
  };
  const el = h(`dialog.modal${small ? '.small' : ''}`, content, h('button.icon-btn', { type: 'button', onclick: close, 'aria-label': 'Sluiten' }, icon('x')));
  const head = el.querySelector('h2'); if (head) { head.id = `dialog-${++dialogs}`; el.setAttribute('aria-labelledby', head.id); }
  el.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  el.addEventListener('mousedown', (e) => { if (e.target !== el) return; const r = el.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close(); });
  // Keys are for the dialog, not for the player or the page under it.
  el.addEventListener('keydown', (e) => e.stopPropagation());
  document.dispatchEvent(new Event('kinoko:layer'));
  layer().append(el); lock(); el.showModal();
  return { close, modal: el };
}
/** Puts `el` over the page, which cannot be reached until the returned function is called. */
export function mountLayer(el) {
  const back = document.activeElement;
  document.dispatchEvent(new Event('kinoko:layer'));
  layer().append(el); lock(); app().inert = true;
  return () => { el.remove(); lock(); if (![...layer().children].some((x) => x.tagName !== 'DIALOG')) app().inert = false; if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true }); };
}

/** Asks before something happens: the title is the question, the text says what follows. Resolves to true or false. */
export function confirmDialog(title, text, okLabel = 'Bevestigen') {
  return new Promise((resolve) => {
    let done = false;
    const m = openModal(h('div.stack', h('h2', title), h('p.muted', text), h('div.foot', h('button.btn', { type: 'button', onclick: () => m.close() }, 'Annuleren'),
      h('button.btn.primary', { type: 'button', autofocus: true, onclick: () => { done = true; m.close(); } }, okLabel))), { small: true, onClose: () => resolve(done) });
  });
}
/** Asks for one line of text. Resolves to that text, or null when cancelled; `empty` allows leaving it blank. */
export function askDialog({ title, text = '', label, value = '', ok, empty = false, maxLength = 200, placeholder = '' }) {
  return new Promise((resolve) => {
    let answer = null;
    const field = h('input.input', { value, maxLength, placeholder, autofocus: true }), problem = h('small.err.hide', { role: 'alert' }, 'Vul eerst iets in.');
    const m = openModal(h('form.stack', { noValidate: true, onsubmit: (e) => { e.preventDefault(); if (!empty && !field.value.trim()) { problem.classList.remove('hide'); field.setAttribute('aria-invalid', 'true'); field.focus(); return; } answer = field.value.trim(); m.close(); } },
      h('h2', title), text && h('p.muted', text), h('label.field', h('span', label), field, problem),
      h('div.foot', h('button.btn', { type: 'button', onclick: () => m.close() }, 'Annuleren'), h('button.btn.primary', ok))), { small: true, onClose: () => resolve(answer) });
    field.select();
  });
}

/**
 * A menu at a button. `items`: { label, icon, onclick | href, danger, on, note }, '-' for a line, or an element.
 * Arrow keys walk through it, Escape and a click elsewhere close it.
 */
let openedMenu = null;
export function openMenu(anchor, items) {
  if (openedMenu) { const same = openedMenu.anchor === anchor; openedMenu.close(); if (same) return null; }
  const el = h('div.menu', { role: 'menu', tabIndex: -1 }, items.flat().filter(Boolean).map((it) => {
    if (it === '-') return h('hr');
    if (it instanceof Node) return it;
    return h(`${it.href ? 'a' : 'button'}${it.danger ? '.danger' : ''}${it.on ? '.on' : ''}`, { role: 'menuitem', ...(it.href ? { href: it.href } : { type: 'button' }), onclick: () => { close(true); if (it.onclick) it.onclick(); } }, it.icon && icon(it.icon), h('span.grow', it.label), it.note && h('small', it.note), it.on && icon('check'));
  }));
  const shade = h('div.menu-shade'), host = anchor.closest('dialog, .player') || document.body;
  function close(focus = false) {
    if (openedMenu !== me) return; openedMenu = null;
    document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', away); window.removeEventListener('popstate', away); shade.remove();
    anchor.setAttribute('aria-expanded', 'false'); el.classList.add('out'); el.inert = true; setTimeout(() => el.remove(), calm() ? 0 : 240);
    if (focus && anchor.isConnected) anchor.focus({ preventScroll: true });
  }
  const me = { anchor, close }; openedMenu = me;
  const away = () => close(), outside = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) close(); };
  el.addEventListener('keydown', (e) => {
    const all = [...el.querySelectorAll('[role=menuitem]')], i = all.indexOf(document.activeElement);
    const to = { ArrowDown: all[(i + 1) % all.length], ArrowUp: all[(i - 1 + all.length) % all.length], Home: all[0], End: all[all.length - 1] }[e.key];
    if (to) { e.preventDefault(); to.focus(); } else if (e.key === 'Escape') { e.preventDefault(); close(true); } else if (e.key === 'Tab') close(true);
    e.stopPropagation();
  });
  host.append(shade, el); anchor.setAttribute('aria-expanded', 'true');
  const r = anchor.getBoundingClientRect(), w = el.offsetWidth, hgt = el.offsetHeight, up = r.bottom + hgt + 12 > innerHeight && r.top > innerHeight - r.bottom, right = r.left + w + 12 > innerWidth;
  el.style.left = `${Math.max(8, right ? Math.min(r.right, innerWidth - 8) - w : r.left)}px`;
  el.style.top = `${Math.max(8, up ? r.top - hgt - 6 : Math.min(r.bottom + 6, innerHeight - hgt - 8))}px`;
  el.style.transformOrigin = `${right ? '100%' : '0'} ${up ? '100%' : '0'}`;
  document.addEventListener('pointerdown', outside, true); window.addEventListener('resize', away); window.addEventListener('popstate', away);
  (el.querySelector('[role=menuitem]') || el).focus({ preventScroll: true });
  return me;
}

// ---- what a page shows when there is nothing, or when it went wrong -----------
export const emptyState = (title, text, ...actions) => h('div.empty', h('h2', title), text && h('p', text), actions.flat().filter(Boolean).length > 0 && h('div.row', actions));
export const failure = (title, error, retry) => h('div.empty', { role: 'alert' }, h('h2', title), h('p', (error && error.message) || String(error || '')), retry && h('div.row', h('button.btn', { onclick: retry }, icon('refresh'), 'Opnieuw proberen')));
/** A picture that fades in over its empty place; a picture that is already there simply stands there. */
export function pic(src, alt = '') {
  const img = h('img.pic', { alt, loading: 'lazy', decoding: 'async', draggable: false });
  img.addEventListener('load', () => img.classList.add('in')); img.addEventListener('error', () => img.remove());
  if (src) img.src = src;
  if (img.complete && img.naturalWidth) img.classList.add('in');
  return img;
}
/** One line in a list of settings: the name and what it does on the left, the control on the right. */
export function setting(label, help, control, { full = false } = {}) {
  const target = control instanceof Node && (control.matches('input, select, textarea') ? control : control.querySelector('input, select, textarea'));
  if (target && !target.id) target.id = `f${Math.random().toString(36).slice(2, 9)}`;
  return h(`div.setting${full ? '.full' : ''}`, target ? h('label.label', { htmlFor: target.id }, label) : h('span.label', label), help && h('p', help), h('div.control', control));
}
export const toggle = (checked, onchange, props = {}) => h('label.switch', h('input', { type: 'checkbox', role: 'switch', checked, onchange, ...props }), h('i'));
export const select = (options, value, onchange, props = {}) => h('select.input', { onchange, ...props }, options.map(([v, text]) => h('option', { value: v, selected: String(v) === String(value) }, text)));
/** Moves the line under a row of tabs to the chosen one. */
export function slideLine(box, on = box.querySelector('[aria-current], [aria-selected=true]')) {
  let line = box.querySelector(':scope > .slide');
  if (!line) box.append(line = h('i.slide'));
  line.style.transform = on && on.offsetWidth ? `translateX(${on.offsetLeft}px) scaleX(${on.offsetWidth / 100})` : 'scaleX(0)';
}
/** Tabs with arrow keys. `items`: [value, label]; `pick(value, direction)`. */
export function tabs(items, value, pick, label = '') {
  const box = h('div.tabs', { role: 'tablist', 'aria-label': label });
  const set = (v) => { for (const b of box.querySelectorAll('button')) { const on = b.dataset.value === String(v); b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; } slideLine(box); };
  let now = value;
  const choose = (v) => { const from = items.findIndex(([x]) => x === now), to = items.findIndex(([x]) => x === v); now = v; set(v); pick(v, Math.sign(to - from)); };
  box.append(items.map(([v, text]) => h('button', { type: 'button', role: 'tab', 'data-value': String(v), onclick: () => choose(v) }, text)));
  box.addEventListener('keydown', (e) => { const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!step) return; e.preventDefault(); const all = [...box.querySelectorAll('button')], b = all[(all.indexOf(document.activeElement) + step + all.length) % all.length]; b.focus(); b.click(); });
  set(value); requestAnimationFrame(() => slideLine(box)); if (document.fonts) document.fonts.ready.then(() => slideLine(box));
  box.set = (v) => { now = v; set(v); };
  return box;
}

// ---- router ----------------------------------------------------------------
const routes = [];
export function route(pattern, handler) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:[a-z]+/gi, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '/?$');
  routes.push({ re, keys, handler });
}
/** How we came to this page: 'push', 'replace' or 'pop' (back and forward). `key` belongs to this place in the history. */
export const nav = { how: 'replace', key: 0 };
const places = new Map(); let nextKey = Date.now();
/** A page with changes that were not saved can ask first: leaveGuard.ask = async () => true | false. */
export const leaveGuard = { ask: null, path: '' };
const remember = () => places.set(nav.key, window.scrollY);
export async function go(path, { replace = false } = {}) {
  if (leaveGuard.ask && !(await leaveGuard.ask())) return;
  leaveGuard.ask = null; remember();
  nav.how = replace ? 'replace' : 'push'; if (!replace) nav.key = ++nextKey;
  if (replace) history.replaceState({ key: nav.key }, '', path); else history.pushState({ key: nav.key }, '', path);
  render();
}
/** Draws the same page again, at the same height: something on it has changed. */
export const refresh = () => { remember(); nav.how = 'pop'; render(); };
let cleanup = null, turn = 0;
export async function render() {
  const path = location.pathname, mine = ++turn;
  for (const r of routes) {
    const m = r.re.exec(path);
    if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    if (cleanup) { try { cleanup(); } catch { /* view already gone */ } cleanup = null; }
    const how = nav.how, made = r.handler(params, new URLSearchParams(location.search));
    if (how === 'push') window.scrollTo(0, 0);
    const out = await made;
    // Somebody was quicker: this page is no longer wanted.
    if (mine !== turn) { if (typeof out === 'function') { try { out(); } catch { /* gone */ } } return; }
    if (typeof out === 'function') cleanup = out;
    if (how === 'pop') { window.scrollTo(0, places.get(nav.key) || 0); document.dispatchEvent(new Event('kinoko:placed')); }
    // A new page is read from its title; whoever is typing keeps the field.
    if (how !== 'replace' && (document.activeElement === document.body || !document.activeElement)) { const top = app().querySelector('main h1'); if (top) { top.tabIndex = -1; top.focus({ preventScroll: true }); } }
    return;
  }
  go('/', { replace: true });
}
window.addEventListener('popstate', async () => {
  if (leaveGuard.ask) {
    const to = location.pathname + location.search;
    history.pushState({ key: nav.key }, '', leaveGuard.path);   // stay here while we ask
    if (await leaveGuard.ask()) { leaveGuard.ask = null; go(to); }
    return;
  }
  remember(); nav.how = 'pop'; nav.key = (history.state && history.state.key) || 0; render();
});
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="/"]');
  if (!a || e.defaultPrevented || a.target || e.metaKey || e.ctrlKey || e.shiftKey || a.hasAttribute('download')) return;
  e.preventDefault(); go(a.getAttribute('href'));
});
/** The name of the page in the tab of the browser. */
export const pageTitle = (text = '') => { const own = state.info && state.info.name && state.info.name !== 'Kinoko' ? `${state.info.name} · Kinoko` : 'Kinoko'; document.title = text ? `${text} · ${own}` : own; };

export const app = () => document.getElementById('app');
export function setView(...children) { document.body.classList.remove('has-tabs'); app().replaceChildren(...children.flat().filter(Boolean)); }

export function qrSvg(text) {
  const q = window.qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(); let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  return h('div.qr', svg('svg', { viewBox: `0 0 ${n} ${n}`, width: n * 4, height: n * 4, preserveAspectRatio: 'xMinYMin meet', role: 'img', 'aria-label': 'QR-code' }, svg('rect', { width: n, height: n, fill: '#fff' }), svg('path', { d, fill: '#000', 'shape-rendering': 'crispEdges' })));
}
