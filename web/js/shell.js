// The frame around every page: top bar, search field, account menu and, on a small screen, the bar at the bottom.
// It stays where it is when you go to another page; only what is inside <main> changes.
import { api, h, icon, state, go, app, openMenu, setToken, slideLine, logo, pageTitle } from './core.js';
import { openWatchNight } from './watchnight.js';

const has = new Map();   // per account: is there music, is there live tv
async function once(key, ask) { const k = `${state.user && state.user.id} ${key}`; if (!has.has(k)) has.set(k, ask().catch(() => { has.delete(k); return false; })); return has.get(k); }
export const hasMusic = () => once('music', async () => !(await api('/api/music/home')).empty);
export const hasLive = () => once('live', async () => (await api('/api/iptv')).enabled);
export const forget = () => has.clear();

const LINKS = [['home', '/', 'Home'], ['movie', '/films', 'Films'], ['show', '/series', 'Series'], ['music', '/muziek', 'Muziek', hasMusic], ['live', '/live', 'Live tv', hasLive], ['lists', '/lijsten', 'Lijsten']];
const TABS = [['home', '/', 'Home', 'home'], ['browse', '/films', 'Bladeren', 'film'], ['search', '/zoeken', 'Zoeken', 'search'], ['music', '/muziek', 'Muziek', 'note', hasMusic], ['live', '/live', 'Live tv', 'tv', hasLive]];
const BROWSE = ['movie', 'show', 'lists'];

let frame = null;
function build() {
  const nav = h('nav.nav', { 'aria-label': 'Hoofdmenu' }), tabbar = h('nav.tabbar', { 'aria-label': 'Hoofdmenu' }), links = new Map();
  const add = (box, id, href, body, test) => { const a = h('a', { href }, body); links.set(`${box === nav ? 'n' : 't'}:${id}`, a); if (test) { a.classList.add('hide'); test().then((on) => { a.classList.toggle('hide', !on); slideLine(nav); }); } box.append(a); };
  for (const [id, href, label, test] of LINKS) add(nav, id, href, label, test);
  for (const [id, href, label, ic, test] of TABS) add(tabbar, id, href, [icon(ic), label], test);
  const search = searchField();
  const avatar = h('button.avatar', { 'aria-label': `Account van ${state.user.name}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => openMenu(avatar, accountMenu()) }, state.user.name[0]);
  const bar = h('header.topbar', h('a', { href: '/', 'aria-label': 'Kinoko, naar home' }, logo()), nav, search, avatar);
  const onScroll = () => bar.classList.toggle('solid', window.scrollY > 24);
  window.addEventListener('scroll', onScroll, { passive: true });
  new ResizeObserver(() => slideLine(nav)).observe(nav);
  if (document.fonts) document.fonts.ready.then(() => slideLine(nav));
  return { user: state.user.id, bar, nav, tabbar, links, search: search.querySelector('input'), onScroll };
}
const accountMenu = () => [
  h('div.menu-head', h('b', state.user.name), h('span', state.info.name)),
  { label: 'Voorkeuren', icon: 'sliders', href: '/voorkeuren' }, { label: 'Jouw jaar', icon: 'calendar', href: '/wrapped' }, !state.user.kids && { label: 'Iets aanvragen', icon: 'plus', href: '/verzoeken' }, { label: 'Watch Night', icon: 'dice', onclick: openWatchNight },
  state.user.role === 'admin' && { label: 'Beheer', icon: 'gear', href: '/beheer' }, '-',
  { label: 'Uitloggen', icon: 'exit', onclick: signOut },
];
export async function signOut() { try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* token already invalid */ } window.dispatchEvent(new Event('kinoko:signout')); setToken(''); state.user = null; frame = null; forget(); go('/login'); }

/** Typing searches along; every field that searches everything behaves the same. */
export function searchField(cls = '') {
  let timer;
  const input = h('input', { type: 'search', placeholder: 'Titel, acteur of genre', 'aria-label': 'Zoeken', autocomplete: 'off', spellcheck: false, enterKeyHint: 'search' });
  const run = () => { clearTimeout(timer); const q = input.value.trim(), here = location.pathname === '/zoeken'; if (q) go(`/zoeken?q=${encodeURIComponent(q)}`, { replace: here }); else if (here) go('/zoeken', { replace: true }); };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 250); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
  return h(`label.search${cls}`, icon('search'), input);
}
// "/" goes to the search field, wherever you are.
document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || !frame || !frame.bar.isConnected || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || document.getElementById('layer').children.length) return;
  const field = frame.search.offsetWidth ? frame.search : null; e.preventDefault();
  if (field) { field.focus(); field.select(); } else go('/zoeken');
});

/**
 * Shows a page in the frame. `active` is the entry of the menu it belongs to; `title` goes in the browser's tab;
 * `bleed` lets it begin under the top bar. Returns { main, off }.
 */
export function shell(active, { title = '', bleed = false } = {}, ...content) {
  const fresh = !frame || frame.user !== state.user.id || !frame.bar.isConnected;
  if (fresh) { if (frame) window.removeEventListener('scroll', frame.onScroll); frame = build(); }
  const main = h(`main.view${bleed ? '.bleed' : ''}`, content);
  if (fresh) app().replaceChildren(frame.bar, main, frame.tabbar); else app().querySelector(':scope > main').replaceWith(main);
  document.body.classList.add('has-tabs');
  markNav(active);
  if (document.activeElement !== frame.search) frame.search.value = active === 'search' ? new URLSearchParams(location.search).get('q') || '' : '';
  pageTitle(title); frame.onScroll();
  return { main, off: () => {} };
}
/** Marks where we are in both menus. */
export function markNav(active) {
  const tab = BROWSE.includes(active) ? 'browse' : active;
  for (const [key, a] of frame.links) { if (key === `n:${active}` || key === `t:${tab}`) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
  slideLine(frame.nav);
}
/** Films, Series and Lijsten above each other on a small screen, where the menu has one entry for them. */
export const kinds = (active) => { const box = h('nav.tabs.kinds', { 'aria-label': 'Bladeren' }, [['movie', '/films', 'Films'], ['show', '/series', 'Series'], ['lists', '/lijsten', 'Lijsten']].map(([id, href, label]) => h('a', { href, ...(id === active && { 'aria-current': 'page' }) }, label))); requestAnimationFrame(() => slideLine(box)); return box; };
