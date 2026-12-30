import { api, h, parseData, state, route, render, go, setView, setToken, act, toast, icon, logo, applyHabits, copyText, emptyState, pageTitle, nav, deviceName } from './core.js';
import { homeView, gridView, browseView, searchView, collectionsView, myListView, listsView, listView, wrappedView, sharedWrappedView, requestsView } from './views.js';
import { titleView } from './title.js';
import { liveView } from './live.js';
import { preferencesView, passwordInput } from './account.js';
import { kinds } from './shell.js';
import { browsePage } from './cards.js';
import { joinRoomView } from './player.js';
import { adminView, setupView } from './admin.js';
import { musicView } from './music.js';

applyHabits();
history.scrollRestoration = 'manual';
nav.key = (history.state && history.state.key) || 0;

const auth = (tag, props, ...kids) => { setView(h('main.auth', h(`${tag}.auth-in`, props, logo(), kids))); };
/** Shows under the field what is wrong, instead of in a message that goes away. */
function problemLine() { const el = h('p.err.hide', { role: 'alert' }); return { el, set: (text) => { el.textContent = text || ''; el.classList.toggle('hide', !text); } }; }

function loginView(_, query) {
  const next = query.get('next') || '/', problem = problemLine();
  const name = h('input.input', { autocomplete: 'username', autocapitalize: 'none', required: true, autofocus: true }), pass = passwordInput({ autocomplete: 'current-password', required: true });
  const code = h('input.input', { inputMode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456', maxLength: 12 });
  const codeField = h('label.field.hide', h('span', 'Code uit je authenticator-app'), code, h('small', 'Geen toegang tot de app? Vul een herstelcode in.'));
  pageTitle('Inloggen');
  auth('form', { onsubmit: (e) => { e.preventDefault(); problem.set(''); act(e.submitter, async () => {
    let r; try { r = await api('/api/auth/login', { method: 'POST', body: { name: name.value, password: pass.input.value, device: deviceName(), ...(code.value.trim() && { code: code.value.trim() }) } }); }
    catch (err) { problem.set(err.message); (codeField.classList.contains('hide') ? pass.input : code).focus(); return; }
    if (r.totpRequired) { codeField.classList.remove('hide'); code.required = true; code.focus(); return; }
    setToken(r.token); state.user = r.user; connectEvents();
    if (r.user.role === 'admin') { try { state.onboarded = (await api('/api/admin/settings')).onboarded; } catch { /* wizard check is best-effort */ } }
    go(next.startsWith('/') && !next.startsWith('//') ? next : '/');
  }); } }, h('h1', 'Welkom terug'), h('p', `Log in op ${state.info.name}.`), h('div.stack', h('label.field', h('span', 'Naam'), name), h('label.field', h('span', 'Wachtwoord'), pass.box), codeField, problem.el, h('button.btn.primary.lg', 'Inloggen')));
  name.focus();
}

async function joinView({ code }) {
  let inv = { valid: false };
  try { inv = await api(`/api/auth/invite/${encodeURIComponent(code)}`); } catch { /* shown as invalid */ }
  if (!inv.valid) { auth('div', {}, h('h1', 'Uitnodiging verlopen'), h('p', 'Deze link is niet (meer) geldig. Vraag de beheerder om een nieuwe.'), h('a.btn', { href: '/login' }, 'Naar inloggen')); return; }
  const problem = problemLine(), name = h('input.input', { autocomplete: 'username', autocapitalize: 'none', required: true, minLength: 2, autofocus: true }), pass = passwordInput({ autocomplete: 'new-password', required: true, minLength: 6 });
  auth('form', { onsubmit: (e) => { e.preventDefault(); problem.set(''); act(e.submitter, async () => {
    let r; try { r = await api('/api/auth/register', { method: 'POST', body: { code, name: name.value, password: pass.input.value, device: deviceName() } }); } catch (err) { problem.set(err.message); return; }
    setToken(r.token); state.user = r.user; connectEvents(); toast(`Welkom, ${r.user.name}`); go('/');
  }); } }, h('h1', `Je bent uitgenodigd voor ${inv.server}`), h('p', 'Kies een naam en wachtwoord om te beginnen met kijken.'), h('div.stack', h('label.field', h('span', 'Naam'), name), h('label.field', h('span', 'Wachtwoord'), pass.box, h('small', 'Minstens 6 tekens.')), problem.el, h('button.btn.primary.lg', 'Account aanmaken')));
}

// A server-link opened in a browser: explain what to do with it.
const linkInfoView = () => auth('div', {}, h('h1', 'Dit is een koppellink'), h('p', `Hiermee koppel je een andere Kinoko-server aan ${state.info.name}, zodat jullie elkaars films en series kunnen bekijken.`),
  h('ol.steps-list', h('li', 'Open het beheer van je eigen Kinoko-server.'), h('li', 'Ga naar Gekoppelde servers en kies Koppellink plakken.'), h('li', 'Plak daar deze link.')),
  h('div.codebox', { style: { marginTop: '16px' } }, h('span.grow', location.href), h('button.icon-btn', { 'aria-label': 'Link kopiëren', onclick: () => copyText(location.href, 'Link gekopieerd') }, icon('copy'))));

// Live messages from the server for this account (e.g. "continue here?").
let events = null, eventsFor = '';
// A page the browser keeps for "back" is not a device to play music on; it returns when the page does.
window.addEventListener('pagehide', () => { if (events) { events.onclose = null; events.close(); events = null; } });
window.addEventListener('pageshow', (e) => { if (e.persisted) connectEvents(); });
export function connectEvents() {
  if (!state.token || (events && eventsFor === state.token && events.readyState <= 1)) return;
  if (events) { events.onclose = null; events.close(); }
  eventsFor = state.token;
  const ws = events = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/events/ws?token=${encodeURIComponent(state.token)}&device=${encodeURIComponent(deviceName())}&player=1`);
  const beat = setInterval(() => { if (ws.readyState === 1) ws.send('ping'); }, 40_000);
  ws.onmessage = (ev) => {
    let m; try { m = parseData(ev.data); } catch { return; }
    window.dispatchEvent(new CustomEvent('kinoko:event', { detail: m }));
    if (m.t === 'resume' && !document.querySelector('.player')) resumeOffer(m);
    if (m.t === 'request') toast(m.status === 'available' ? `${m.title} staat nu in de bibliotheek` : m.status === 'approved' ? `Je verzoek voor ${m.title} is goedgekeurd` : m.status === 'declined' ? `Je verzoek voor ${m.title} is afgewezen${m.note ? `: ${m.note}` : ''}` : `Je verzoek voor ${m.title} is bijgewerkt`);
  };
  ws.onclose = () => { clearInterval(beat); if (events === ws) { events = null; setTimeout(() => { if (state.token && state.user) connectEvents(); }, 15_000); } };
}
function resumeOffer(m) {
  for (const old of document.querySelectorAll('.offer')) old.remove();
  const where = m.episodeId ? `, S${m.season} A${m.episode}` : '';
  const el = h('div.offer', h('div.grow', h('small', 'Gepauzeerd op een ander apparaat'), h('b', `${m.title}${where}`)),
    h('button.btn.primary', { onclick: async () => { el.remove(); (await import('./player.js')).startPlayback({ titleId: m.titleId, episodeId: m.episodeId || undefined, resume: m.position }); } }, icon('play'), 'Verder kijken'),
    h('button.icon-btn', { 'aria-label': 'Sluiten', onclick: () => el.remove() }, icon('x')));
  document.body.append(el);
  setTimeout(() => el.remove(), 30_000);
}

// Other modules (the music player) send through the same socket.
window.addEventListener('kinoko:send', (e) => { if (events && events.readyState === 1) events.send(JSON.stringify(e.detail)); });

const guard = (fn) => (params, query) => {
  if (state.info.needsSetup) { go('/setup', { replace: true }); return undefined; }
  if (!state.user) { go(`/login?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true }); return undefined; }
  if (state.user.role === 'admin' && state.onboarded === false) { go('/setup', { replace: true }); return undefined; }
  return fn(params, query);
};

route('/setup', () => { if (!state.info.needsSetup && (!state.user || state.user.role !== 'admin' || state.onboarded !== false)) return go('/', { replace: true }); return setupView(); });
route('/login', (p, q) => (state.info.needsSetup ? go('/setup', { replace: true }) : state.user ? go('/', { replace: true }) : loginView(p, q)));
route('/join/:code', joinView);
route('/w/:code', joinRoomView);
route('/link/:token', linkInfoView);
route('/', guard(() => homeView()));
route('/films', guard((_, q) => browseView('movie', q)));
route('/series', guard((_, q) => browseView('show', q)));
route('/bladeren', guard((_, q) => browseView(null, q)));
route('/live', guard(() => liveView()));
route('/mijn-lijst', guard(() => myListView()));
route('/zoeken', guard((_, q) => searchView(q)));
route('/genre/:name', guard(({ name }, q) => gridView({ active: q.get('kind') || '', title: name, load: browsePage({ genre: name, sort: 'rating', kind: q.get('kind') }), bar: q.get('kind') && kinds(q.get('kind')) })));
route('/collecties', guard(() => collectionsView()));
route('/collectie/:id', guard(({ id }) => gridView({ active: 'movie', title: 'Collectie', load: async (o) => (o ? { items: [] } : api(`/api/collections/${id}`)), lead: (d) => `${d.count} films` })));
route('/titel/:id', guard(({ id }) => titleView(Number(id))));
route('/voorkeuren', guard(() => preferencesView()));
route('/lijsten', guard(() => listsView()));
route('/lijsten/:id', guard((p) => listView(p)));
route('/wrapped', guard((p, q) => wrappedView(p, q)));
route('/verzoeken', guard((p, q) => requestsView(q)));
route('/wrapped/:token', sharedWrappedView);
route('/muziek', guard((p, q) => musicView({}, q)));
route('/muziek/:section', guard((p, q) => musicView(p, q)));
route('/muziek/:section/:id', guard((p, q) => musicView(p, q)));
route('/beheer', guard(() => adminView({})));
route('/beheer/:section', guard((p) => adminView(p)));
route('/beheer/:section/:id', guard((p) => adminView(p)));

(async () => {
  try {
    state.info = await api('/api/info');
    if (state.token) {
      try {
        state.user = (await api('/api/auth/me')).user;
        if (state.user.role === 'admin') state.onboarded = (await api('/api/admin/settings')).onboarded;
      } catch { /* expired session: api() already cleared the token */ }
    }
  } catch { auth('div', {}, h('div', { style: { marginTop: '40px' } }, emptyState('Server niet bereikbaar', 'Kinoko reageert niet. Controleer of de server aanstaat en probeer het opnieuw.', h('button.btn', { onclick: () => location.reload() }, icon('refresh'), 'Opnieuw proberen')))); return; }
  pageTitle();
  render();
  connectEvents();
})();
