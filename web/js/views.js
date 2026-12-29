// Browsing: shell, home, grids, title detail, Watch Night, Live TV.
import { api, h, icon, state, go, setView, openModal, mountLayer, toast, act, setToken, fmtRuntime, fmtBitrate, fmtSize, fmtTime, fmtDate, copyText, qrSvg, confirmDialog } from './core.js';
import { startPlayback, playChannel, playExtra } from './player.js';
import { metadataDialog } from './library.js';

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------
let liveEnabled = null;
let musicEnabled = null;
async function hasMusic() {
  if (musicEnabled === null) { try { musicEnabled = !(await api('/api/music/home')).empty; } catch { musicEnabled = false; } }
  return musicEnabled;
}
async function hasLive() {
  if (liveEnabled === null) { try { liveEnabled = (await api('/api/iptv')).enabled; } catch { liveEnabled = false; } }
  return liveEnabled;
}

export function shell(active, ...content) {
  const links = [['home', '/', 'Home', 'home'], ['movie', '/films', 'Films', 'film'], ['show', '/series', 'Series', 'tv'], ['music', '/muziek', 'Muziek', 'vol'], ['live', '/live', 'Live tv', 'globe'], ['mylist', '/mijn-lijst', 'Mijn lijst', 'heart']];
  const nav = h('nav.nav'), tabs = h('nav.tabbar');
  for (const [id, href, label, ic] of links) {
    const a = h(`a${id === active ? '.on' : ''}`, { href }, label);
    const t = h(`a${id === active ? '.on' : ''}`, { href }, icon(ic), label);
    if (id === 'music') { a.classList.add('hide'); t.classList.add('hide'); hasMusic().then((on) => { if (on) { a.classList.remove('hide'); t.classList.remove('hide'); } }); }
    if (id === 'live') { a.classList.add('hide'); t.classList.add('hide'); hasLive().then((on) => { if (on) { a.classList.remove('hide'); t.classList.remove('hide'); } }); }
    nav.append(a); tabs.append(t);
  }
  const search = h('input', { type: 'search', placeholder: 'Titels, acteurs, genres', 'aria-label': 'Zoeken', value: active === 'search' ? new URLSearchParams(location.search).get('q') || '' : '' });
  let timer;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { const q = search.value.trim(); if (q) go(`/zoeken?q=${encodeURIComponent(q)}`, { replace: active === 'search' }); else if (active === 'search') go('/'); }, 320); });
  if (active === 'search') setTimeout(() => { search.focus(); search.setSelectionRange(search.value.length, search.value.length); });

  const menuWrap = h('div', { style: { position: 'relative' } });
  const avatar = h(`button.avatar.${state.user.avatar}`, { 'aria-label': 'Account', onclick: (e) => { e.stopPropagation(); toggleMenu(); } }, state.user.name[0]);
  let menu = null;
  const closeMenu = () => { if (menu) { menu.remove(); menu = null; document.removeEventListener('click', closeMenu); } };
  function toggleMenu() {
    if (menu) return closeMenu();
    menu = h('div.menu',
      h('div', { style: { padding: '8px 12px 10px' } }, h('b', state.user.name), h('div.faint', { style: { fontSize: '12.5px' } }, state.info.name)),
      h('hr'),
      state.user.role === 'admin' && h('a', { href: '/beheer' }, icon('gear'), 'Beheer'),
      h('a', { href: '/lijsten' }, icon('layers'), 'Lijsten'),
      h('a', { href: '/wrapped' }, icon('dice'), 'Jouw jaar'),
      !state.user.kids && h('a', { href: '/verzoeken' }, icon('plus'), 'Iets aanvragen'),
      h('button', { onclick: passwordDialog }, icon('tag'), 'Wachtwoord wijzigen'),
      h('button', { onclick: devicesDialog }, icon('tv'), 'Apparaten'),
      h('button', { onclick: twoFactorDialog }, icon('check'), 'Tweestapsverificatie'),
      h('button', { onclick: async () => { try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* token already invalid */ } setToken(''); state.user = null; go('/login'); } }, icon('back'), 'Uitloggen'));
    menuWrap.append(menu);
    setTimeout(() => document.addEventListener('click', closeMenu));
  }
  menuWrap.append(avatar);

  const bar = h('header.topbar', h('a.logo', { href: '/', 'aria-label': 'Kinoko home' }, h('span', 'Kinoko')), nav, h('span.spacer'),
    h('div.search', search),
    h('button.icon-btn', { title: 'Watch Night', 'aria-label': 'Watch Night', onclick: openWatchNight }, icon('dice')), menuWrap);
  const onScroll = () => bar.classList.toggle('solid', window.scrollY > 30);
  window.addEventListener('scroll', onScroll, { passive: true }); onScroll();
  setView(bar, h('main.view', content), tabs);
  return () => { window.removeEventListener('scroll', onScroll); closeMenu(); };
}

// Two-factor sign-in: scan the QR code, confirm with a code, keep the recovery codes.
function twoFactorDialog() {
  const body = h('div.stack');
  const m = openModal(body, { small: true });
  const done = (codes) => body.replaceChildren(h('h2', 'Tweestapsverificatie staat aan'), h('p.muted', 'Bewaar deze herstelcodes op een veilige plek. Elke code werkt één keer als je je telefoon kwijt bent. Ze worden niet opnieuw getoond.'),
    h('div.codebox', { style: { whiteSpace: 'pre-wrap', fontFamily: 'ui-monospace, monospace', lineHeight: '1.8' } }, h('span.grow', codes.join('   ')), h('button.btn.sm', { onclick: () => copyText(codes.join('\n'), 'Herstelcodes gekopieerd') }, icon('copy'))),
    h('button.btn.primary', { onclick: () => m.close() }, 'Ik heb ze bewaard'));
  if (state.user.twoFactor) {
    const pass = h('input.input', { type: 'password', autocomplete: 'current-password' }), code = h('input.input', { inputMode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456' });
    body.replaceChildren(h('h2', 'Tweestapsverificatie'), h('p.muted', 'Staat aan: bij het inloggen vraagt Kinoko om een code uit je authenticator-app.'),
      h('form.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => { await api('/api/auth/2fa/disable', { method: 'POST', body: { password: pass.value, code: code.value } }); state.user.twoFactor = false; toast('Tweestapsverificatie uitgezet'); m.close(); }); } },
        h('label.field', h('span', 'Wachtwoord'), pass), h('label.field', h('span', 'Code uit de app (of een herstelcode)'), code), h('button.btn.danger', 'Uitzetten')));
    return;
  }
  body.replaceChildren(h('h2', 'Tweestapsverificatie'), h('p.muted', 'Naast je wachtwoord vraagt Kinoko dan om een code uit een authenticator-app (Aegis, Google Authenticator, 1Password…).'),
    h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => {
      const s = await api('/api/auth/2fa/setup', { method: 'POST' });
      const code = h('input.input', { inputMode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456', autofocus: true });
      body.replaceChildren(h('h2', 'Scan de code'), h('div.row.wrap', { style: { gap: '18px' } }, qrSvg(s.url), h('div.grow.stack', { style: { gap: '8px' } }, h('p.muted', 'Scan dit met je authenticator-app, of typ de sleutel over:'), h('div.codebox', h('span.grow', { style: { wordBreak: 'break-all' } }, s.secret), h('button.btn.sm', { onclick: () => copyText(s.secret) }, icon('copy'))))),
        h('form.stack', { onsubmit: (ev) => { ev.preventDefault(); act(ev.submitter, async () => { const r = await api('/api/auth/2fa/enable', { method: 'POST', body: { code: code.value } }); state.user.twoFactor = true; state.user.mustSetup2fa = false; done(r.recoveryCodes); }); } },
          h('label.field', h('span', 'Vul de code in die de app nu toont'), code), h('button.btn.primary', 'Aanzetten')));
    }) }, 'Instellen'));
}

// Every place this account is signed in, with a way to sign each one out.
function devicesDialog() {
  const list = h('div.stack', { style: { gap: '8px' } }), others = h('button.btn', 'Overal anders uitloggen'), note = h('p.muted', { style: { fontSize: '13px' } });
  async function draw() {
    let d; try { d = await api('/api/auth/sessions'); } catch (e) { list.replaceChildren(h('p.muted', e.message)); return; }
    note.textContent = `Een apparaat dat ${d.idleDays} dagen niet is gebruikt, wordt vanzelf uitgelogd.`;
    others.disabled = d.sessions.length < 2;
    list.replaceChildren(...d.sessions.map((s) => h('div.device',
      h('div.grow', h('b', s.device || 'Onbekend apparaat'), s.current && h('span.badge', 'Dit apparaat'),
        h('div.faint', `Laatst gebruikt ${fmtDate(s.last_seen)} · ingelogd ${fmtDate(s.created_at)}`)),
      !s.current && h('button.btn.sm', { onclick: (e) => act(e.currentTarget, async () => { await api(`/api/auth/sessions/${s.id}`, { method: 'DELETE' }); toast('Apparaat uitgelogd'); await draw(); }) }, 'Uitloggen'))));
  }
  // draw() runs after act() so the button stays disabled when nothing else is signed in.
  others.onclick = async () => { await act(others, async () => { await api('/api/auth/sessions/revoke-others', { method: 'POST' }); toast('Alle andere apparaten zijn uitgelogd'); }); draw(); };
  openModal(h('div.stack', h('h2', 'Apparaten'), h('p.muted', 'Hier is je account ingelogd. Herken je er een niet? Log het uit en wijzig je wachtwoord.'), list, note, h('div.row', others)), { small: true });
  draw();
}

function passwordDialog() {
  const cur = h('input.input', { type: 'password', autocomplete: 'current-password' }), next = h('input.input', { type: 'password', autocomplete: 'new-password' });
  const m = openModal(h('form.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => { await api('/api/auth/password', { method: 'POST', body: { current: cur.value, next: next.value } }); toast('Wachtwoord gewijzigd'); m.close(); }); } },
    h('h2', 'Wachtwoord wijzigen'), h('label.field', h('span', 'Huidig wachtwoord'), cur), h('label.field', h('span', 'Nieuw wachtwoord'), next, h('small', 'Minstens 6 tekens. Andere apparaten worden uitgelogd.')),
    h('button.btn.primary', 'Opslaan')), { small: true });
}

// ---------------------------------------------------------------------------
// Tiles & shelves
// ---------------------------------------------------------------------------
function lazyImg(src, alt = '') {
  const img = h('img', { alt, loading: 'lazy', decoding: 'async' });
  img.addEventListener('load', () => img.classList.add('in'));
  img.addEventListener('error', () => img.remove());
  if (src) img.src = src;
  return img;
}

export function tile(c, { wide = false } = {}) {
  if (c.kind === 'collection') {
    return h('button.tile.collection', { onclick: () => go(`/collectie/${c.id}`) },
      h('div.art', c.backdrop && lazyImg(c.backdrop), h('div.fan', c.posters.map((p) => lazyImg(p))),
        h('div.ctitle', h('b', c.title), h('small', `${c.count} films`))));
  }
  const r = c.resume;
  const sub = r && r.episodeId ? `S${r.season} · A${r.episode}${r.name ? ' — ' + r.name : ''}` : [c.year, c.genres && c.genres[0]].filter(Boolean).join(' · ');
  const art = wide ? (c.backdrop || c.poster) : (c.poster || c.backdrop);
  const el = h(`button.tile${wide ? '.wide' : ''}${c.available === false ? '.unavailable' : ''}`, { onclick: () => (r && c.available !== false ? startPlayback({ titleId: c.id, episodeId: r.episodeId || 0, resume: r.position }) : openDetail(c.id)), title: c.title },
    h('div.art', h('div.fallback', c.title), art && lazyImg(art, c.title),
      c.available === false && h('span.badge.warn.away', 'Niet beschikbaar'),
      h('div.cap', h('b', c.title), h('small', sub)),
      r && r.duration > 0 && h('div.bar', h('i', { style: { width: `${Math.min(100, (r.position / r.duration) * 100)}%` } }))));
  if (r) el.addEventListener('contextmenu', (e) => { e.preventDefault(); openDetail(c.id); });
  return el;
}

function shelf(row) {
  const track = h('div.track', row.items.map((c) => tile(c, { wide: row.style === 'wide' })));
  const l = h('button.shelf-arrow.l', { 'aria-label': 'Terug', onclick: () => track.scrollBy({ left: -track.clientWidth * 0.85, behavior: 'smooth' }) }, icon('left'));
  const r = h('button.shelf-arrow.r', { 'aria-label': 'Verder', onclick: () => track.scrollBy({ left: track.clientWidth * 0.85, behavior: 'smooth' }) }, icon('right'));
  const sync = () => { l.disabled = track.scrollLeft < 8; r.disabled = track.scrollLeft + track.clientWidth > track.scrollWidth - 8; };
  track.addEventListener('scroll', sync, { passive: true }); setTimeout(sync, 50);
  return h('section.shelf', h('h2', row.title, row.genre && h('a', { href: `/genre/${encodeURIComponent(row.genre)}` }, 'Alles bekijken ›')), l, track, r);
}

function skeleton() {
  return h('div', { style: { paddingTop: '110px' } }, [0, 1, 2].map(() => h('section.shelf', h('h2', h('span.skel', { style: { width: '180px', height: '20px', display: 'block' } })),
    h('div.track', Array.from({ length: 8 }, () => h('div.tile', h('div.art.skel')))))));
}

// ---------------------------------------------------------------------------
// Trailers: a muted YouTube trailer fades in over the artwork, like Netflix.
// ---------------------------------------------------------------------------
let soundOn = false; // the viewer's choice sticks for the rest of the visit

/** Plays trailer `id` over `host`; `onDone(reason)` fires once: 'ended', 'error' or 'stopped'. */
function playTrailer(id, host, { onPlaying, onDone } = {}) {
  const frame = h('iframe.trailer', { src: `/trailer.html?v=${encodeURIComponent(id)}`, allow: 'autoplay; encrypted-media', tabIndex: -1, 'aria-hidden': 'true', title: 'Trailer' });
  const say = (cmd) => frame.contentWindow && frame.contentWindow.postMessage(cmd, location.origin);
  const mute = h('button.icon-btn.trailer-mute', { 'aria-label': 'Geluid van de trailer', title: 'Geluid aan/uit', onclick: (e) => { e.stopPropagation(); soundOn = !soundOn; say(soundOn ? 'unmute' : 'mute'); mute.replaceChildren(icon(soundOn ? 'vol' : 'mute')); } }, icon(soundOn ? 'vol' : 'mute'));
  let over = false;
  function finish(reason) {
    if (over) return;
    over = true;
    window.removeEventListener('message', onMsg); document.removeEventListener('kinoko:layer', onLayer);
    frame.classList.remove('on'); mute.remove();
    setTimeout(() => frame.remove(), 700);
    if (onDone) onDone(reason);
  }
  function onMsg(e) {
    if (e.source !== frame.contentWindow || !e.data || !e.data.kinokoTrailer) return;
    const what = e.data.kinokoTrailer;
    if (what === 'playing') { if (soundOn) say('unmute'); frame.classList.add('on'); host.append(mute); if (onPlaying) onPlaying(); }
    else finish(what === 'ended' ? 'ended' : 'error');
  }
  const onLayer = () => finish('stopped');
  window.addEventListener('message', onMsg);
  // Anything that opens on top (a player, a dialog) silences the trailer.
  setTimeout(() => { if (!over) document.addEventListener('kinoko:layer', onLayer); });
  host.append(frame);
  return { stop: () => finish('stopped') };
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------
function hero(items) {
  if (!items.length) return null;
  let index = 0, timer;
  const slides = items.map((t, i) => h(`div.hero-slide${i === 0 ? '.on' : ''}`, h('img', { src: t.backdrop, alt: '' })));
  const info = h('div.hero-info');
  const dots = h('div.hero-dots', items.map((_, i) => h(`button${i === 0 ? '.on' : ''}`, { 'aria-label': `Uitgelicht ${i + 1}`, onclick: () => show(i, true) })));
  function fill(t) {
    info.replaceChildren(
      h('h1.hero-title', t.title),
      h('div.hero-meta', t.rating && h('span', h('span.star', '★ '), t.rating.toFixed(1)), t.year && h('span', t.year), t.runtime && h('span', fmtRuntime(t.runtime)), (t.genres || []).slice(0, 3).map((g) => h('span.chip', g))),
      h('p.hero-text', t.overview),
      h('div.hero-actions',
        h('button.btn.white.lg', { onclick: () => startPlayback({ titleId: t.id }) }, icon('play'), 'Afspelen'),
        h('button.btn.ghost.lg', { onclick: () => openDetail(t.id) }, icon('info'), 'Meer info')));
  }
  function show(i, manual) {
    slides[index].classList.remove('on'); dots.children[index].classList.remove('on');
    index = i; slides[index].classList.add('on'); dots.children[index].classList.add('on'); fill(items[index]);
    if (manual) rotate();
    queueTrailer();
  }
  const next = () => show((index + 1) % items.length);
  const rotate = () => { clearInterval(timer); if (items.length > 1) timer = setInterval(next, 9000); };
  // After a moment on a slide its trailer takes over; the carousel waits until it ends.
  let trailer = null, wait;
  function stopTrailer() { clearTimeout(wait); if (trailer) trailer.stop(); }
  function queueTrailer() {
    stopTrailer();
    const t = items[index];
    if (!t.trailer || innerWidth < 700) return;
    wait = setTimeout(() => {
      if (!el.isConnected || document.hidden || document.body.classList.contains('locked') || scrollY > el.offsetHeight * 0.5) return;
      clearInterval(timer); // hold the slide while the trailer loads
      const mine = trailer = playTrailer(t.trailer, el, {
        onPlaying: () => el.classList.add('playing'),
        onDone: (reason) => {
          if (trailer === mine) trailer = null;
          el.classList.remove('playing');
          if (!el.isConnected) return;
          if (reason === 'ended' && items.length > 1) next();
          rotate();
        },
      });
    }, 2500);
  }
  fill(items[0]);
  const el = h('section.hero', slides, info, items.length > 1 && dots);
  rotate();
  const onScroll = () => { if (scrollY > el.offsetHeight * 0.6) stopTrailer(); };
  window.addEventListener('scroll', onScroll, { passive: true });
  el.stop = () => { clearInterval(timer); stopTrailer(); window.removeEventListener('scroll', onScroll); };
  queueTrailer();
  return el;
}

export async function homeView(kind = null) {
  const off = shell(kind || 'home', skeleton());
  let data;
  try { data = await api(`/api/home${kind ? `?kind=${kind}` : ''}`); } catch (e) { toast(e.message, 'bad'); return off; }
  const main = document.querySelector('main');
  if (data.empty) {
    main.replaceChildren(h('div.empty', h('h2', kind ? 'Hier staat nog niets' : 'Je bibliotheek is nog leeg'),
      h('p', state.user.role === 'admin' ? 'Voeg een map met films of series toe en Kinoko doet de rest.' : 'De beheerder heeft nog geen films of series toegevoegd.'),
      state.user.role === 'admin' && h('a.btn.primary', { href: '/beheer/bibliotheken' }, 'Bibliotheek toevoegen')));
    return off;
  }
  // Everything is away: say so, above what is left of "continue" and the own list.
  if (data.unavailable && data.rows.every((r) => r.style === 'collection' || r.items.every((c) => c.available === false))) {
    main.replaceChildren(h('div.empty', h('h2', 'Nu niet beschikbaar'), h('p', 'De bestanden zijn niet gevonden op de server. Er is niets verwijderd: alles staat er weer zodra de schijf of netwerkmap terug is.'),
      state.user.role === 'admin' && h('a.btn.primary', { href: '/beheer/bibliotheken' }, 'Naar bibliotheken')), data.rows.length > 0 && h('div.rows.flat', { style: { marginTop: 0 } }, data.rows.map((r) => shelf(r))));
    return off;
  }
  const hr = hero(data.hero);
  const chips = h('div.chips', h(`a.chip${!kind ? '.on' : ''}`, { href: '/' }, 'Alles'), h(`a.chip${kind === 'movie' ? '.on' : ''}`, { href: '/films' }, 'Films'), h(`a.chip${kind === 'show' ? '.on' : ''}`, { href: '/series' }, 'Series'),
    data.genres.map((g) => h('a.chip', { href: `/genre/${encodeURIComponent(g)}${kind ? `?kind=${kind}` : ''}` }, g)),
    h('a.chip', { href: `/bladeren${kind ? `?kind=${kind}` : ''}` }, 'Alles bekijken'));
  const rows = h(`div.rows${hr ? '' : '.flat'}`, chips);
  data.rows.forEach((row, i) => {
    rows.append(shelf(row));
    if (i === 0 && !kind) rows.append(h('div.wn-teaser', { onclick: openWatchNight, role: 'button', tabIndex: 0 },
      h('div.dice', icon('dice')), h('div.grow', h('h3', 'Watch Night'), h('p.muted', 'Geen idee wat je wilt kijken? Laat het seizoen kiezen en dobbel voor drie films.')), h('span.btn.primary', 'Dobbelen')));
  });
  main.replaceChildren(hr, rows);
  return () => { off(); if (hr) hr.stop(); };
}

// ---------------------------------------------------------------------------
// Grids: search, genre, my list, collection
// ---------------------------------------------------------------------------
/** `load(offset)` gives one page of cards; the next one is fetched when the end of the grid comes near. */
export async function gridView({ active, title, load, lead, controls }) {
  const off = shell(active, h('div.page-head', h('h1', title)), h('div.grid', Array.from({ length: 12 }, () => h('div.tile', h('div.art.skel')))));
  let data; try { data = await load(0); } catch (e) { toast(e.message, 'bad'); return off; }
  const main = document.querySelector('main');
  const items = data.items || [];
  const grid = h('div.grid', items.map((c) => tile(c)));
  main.replaceChildren(
    h('div.page-head', h('h1', data.title || title), lead && h('span.muted', lead(data))), controls,
    items.length ? grid : h('div.empty', h('h2', 'Niets gevonden'), h('p', 'Probeer een andere zoekterm of bekijk alles op de startpagina.')));
  const stop = items.length ? loadMore(grid, items, data.total, load) : null;
  return () => { if (stop) stop(); off(); };
}

/** Keeps adding pages to `grid` while its end is in sight. Returns a function that stops it. */
function loadMore(grid, first, total, load) {
  const shown = new Set(first.map((c) => c.id));
  let offset = first.length, busy = false;
  if (!(total > offset)) return () => {};
  const end = h('div', { style: { height: '1px' } });
  grid.after(end);
  const seen = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) next(); }, { rootMargin: '900px' });
  const stop = () => { seen.disconnect(); end.remove(); };
  async function next() {
    if (busy) return; busy = true;
    try {
      const d = await load(offset), items = d.items || [];
      if (!end.isConnected) return;
      offset += items.length;
      // A title that was added meanwhile shifts the pages; nothing is shown twice.
      grid.append(items.filter((c) => !shown.has(c.id)).map((c) => { shown.add(c.id); return tile(c); }));
      if (!items.length || offset >= d.total) return stop();
      // Observing again reports at once when the end is still in sight.
      seen.unobserve(end); seen.observe(end);
    } catch (e) {
      toast(e.message, 'bad'); seen.disconnect();
      end.replaceWith(h('button.btn', { onclick: (ev) => { ev.currentTarget.replaceWith(end); seen.observe(end); } }, 'Meer laden'));
    } finally { busy = false; }
  }
  seen.observe(end);
  return stop;
}

const PAGE = 60, BROWSE_KEYS = ['kind', 'genre', 'q', 'sort', 'reverse', 'year', 'yearFrom', 'yearTo', 'minRating', 'resolution', 'library', 'unwatched'];
/** One page of /api/browse; `params` may hold any of its filters. */
export const browsePage = (params) => (offset) => {
  const p = new URLSearchParams({ limit: PAGE, offset });
  for (const k of BROWSE_KEYS) if (params[k]) p.set(k, params[k]);
  return api(`/api/browse?${p}`);
};

/** Every title, a page at a time, with the filters of the address: /bladeren?kind=movie&sort=recent&unwatched=1 */
export async function browseView(query) {
  const params = Object.fromEntries(BROWSE_KEYS.map((k) => [k, query.get(k)]).filter(([, v]) => v));
  let f = { genres: [], years: [], resolutions: [], libraries: [] };
  try { f = await api(`/api/browse/filters${params.kind ? `?kind=${encodeURIComponent(params.kind)}` : ''}`); } catch { /* the grid works without */ }
  const set = (key, value) => { const p = new URLSearchParams(params); if (value) p.set(key, value); else p.delete(key); go(`/bladeren?${p}`, { replace: true }); };
  const choice = (key, label, options) => options.length > 0 && h('select.input', { 'aria-label': label, style: { width: 'auto' }, onchange: (e) => set(key, e.target.value) },
    [['', label], ...options].map(([v, text]) => h('option', { value: v, selected: String(params[key] || '') === String(v) }, text)));
  return gridView({
    active: params.kind || 'home', title: params.kind === 'movie' ? 'Alle films' : params.kind === 'show' ? 'Alle series' : 'Alles', load: browsePage(params), lead: (d) => `${d.total} titels`,
    controls: h('div.row.wrap', { style: { marginBottom: '18px' } },
      choice('sort', 'Op titel', [['recent', 'Nieuwste eerst'], ['rating', 'Hoogste beoordeling'], ['year', 'Jaar']]),
      choice('genre', 'Alle genres', f.genres.map((g) => [g.name, `${g.name} (${g.count})`])),
      choice('year', 'Alle jaren', f.years.map((y) => [y, y])),
      choice('minRating', 'Elke beoordeling', [6, 7, 8, 9].map((n) => [n, `${n} of hoger`])),
      choice('resolution', 'Elke resolutie', f.resolutions.map((r) => [r, r === 'sd' ? 'SD' : r === '4k' ? '4K' : r])),
      f.libraries.length > 1 && choice('library', 'Alle bibliotheken', f.libraries.map((l) => [l.id, l.name])),
      choice('unwatched', 'Gezien en ongezien', [['1', 'Nog niet gezien']])),
  });
}

// ---------------------------------------------------------------------------
// Title detail
// ---------------------------------------------------------------------------
const Q_LABEL = { original: 'Origineel', 1080: '1080p', 720: '720p', 480: '480p', 360: '360p' };

function versionPicker(versions, sel, onChange) {
  const box = h('div.versions');
  const draw = () => {
    box.replaceChildren(versions.map((v) => h(`button.version${v.fileId === sel.fileId ? '.on' : ''}`, { onclick: () => { sel.fileId = v.fileId; sel.quality = 'original'; draw(); onChange(); } },
      h('b', v.resolution), v.hdr && h('span.badge', 'HDR'), h('span.muted', [fmtBitrate(v.bitrate), v.vcodec.toUpperCase(), fmtSize(v.size)].filter(Boolean).join(' · ')),
      h('span.spacer'), v.best && h('span.badge.best', 'Beste kwaliteit'),
      h('span.srv', h(`i${v.server.local ? '' : '.remote'}`), v.server.name))));
    const cur = versions.find((v) => v.fileId === sel.fileId) || versions[0];
    box.append(h('div.row.wrap', { style: { marginTop: '6px' } }, h('span.muted', { style: { fontSize: '13px' } }, 'Kwaliteit'),
      cur.qualities.map((q) => h(`button.chip${String(sel.quality) === String(q) ? '.on' : ''}`, { onclick: () => { sel.quality = q; draw(); } }, Q_LABEL[q] || q)),
      sel.quality !== 'original' && h('span.faint', { style: { fontSize: '12.5px' } }, `wordt omgezet op ${cur.server.name}`)));
  };
  draw();
  return box;
}

export async function openDetail(id) {
  // A series comes with the season to continue in; the others follow when they are picked.
  let d; try { d = await api(`/api/titles/${id}?season=next`); } catch (e) { return toast(e.message, 'bad'); }
  const sel = { fileId: null, quality: 'original' };
  const body = h('div');
  let trailer = null, trailerWait;
  const m = openModal(body, { onClose: () => { clearTimeout(trailerWait); if (trailer) trailer.stop(); } });
  const play = (opts = {}) => { m.close(); startPlayback({ titleId: d.id, fileId: sel.fileId, quality: sel.quality, ...opts }); };

  const listBtn = h(`button.icon-btn${d.inList ? '.on' : ''}`, { title: 'Mijn lijst', 'aria-label': 'Mijn lijst', onclick: () => act(listBtn, async () => {
    const r = await api(`/api/mylist/${d.id}`, { method: d.inList ? 'DELETE' : 'PUT' }); d.inList = r.inList;
    listBtn.classList.toggle('on', d.inList); listBtn.replaceChildren(icon(d.inList ? 'check' : 'plus')); toast(d.inList ? 'Toegevoegd aan Mijn lijst' : 'Verwijderd uit Mijn lijst');
  }) }, icon(d.inList ? 'check' : 'plus'));

  const head = h('div.d-hero', d.backdrop && h('img', { src: d.backdrop, alt: '' }), h('div.d-head', h('h1', d.title)));
  const actions = h('div.row.wrap');
  head.querySelector('.d-head').append(actions);
  if (d.trailer) trailerWait = setTimeout(() => { if (head.isConnected) trailer = playTrailer(d.trailer, head, { onDone: () => { trailer = null; } }); }, 1200);

  const meta = h('div.hero-meta', { style: { margin: '0 0 14px' } }, d.rating && h('span', h('span.star', '★ '), d.rating.toFixed(1)), d.year && h('span', d.year), d.age && h('span.age', { title: 'Kijkwijzer: minimumleeftijd' }, d.age),
    d.kind === 'movie' ? d.runtime && h('span', fmtRuntime(d.runtime)) : d.seasons.length > 0 && h('span', `${d.seasons.length} seizoen${d.seasons.length === 1 ? '' : 'en'}`));
  const side = h('div.side',
    d.cast.length ? h('div', h('b', 'Cast: '), d.cast.slice(0, 4).map((c) => c.name).join(', ')) : null,
    d.genres.length ? h('div', h('b', 'Genres: '), d.genres.join(', ')) : null,
    d.directors.length ? h('div', h('b', d.kind === 'show' ? 'Bedenkers: ' : 'Regie: '), d.directors.join(', ')) : null,
    d.collections.map((c) => h('a', { href: `/collectie/${c.id}`, onclick: () => m.close() }, icon('layers'), c.name)));
  body.append(head, h('div.d-body', h('div', meta, d.tagline && h('p', { style: { fontStyle: 'italic', color: 'var(--lilac)', marginBottom: '10px' } }, d.tagline), h('p', { style: { color: '#d9cfee' } }, d.overview || 'Geen beschrijving beschikbaar.')), side));

  if (d.unavailable) body.querySelector('.d-body').prepend(h('div.note.warn', { style: { gridColumn: '1 / -1' } }, d.unavailable.message));
  if (state.user.role === 'admin') actions.append(h('button.icon-btn', { title: 'Gegevens aanpassen', 'aria-label': 'Gegevens aanpassen', style: { order: 9 }, onclick: () => { m.close(); metadataDialog(d.id, (id) => openDetail(id || d.id)); } }, icon('gear')));

  const together = (fileId) => act(null, async () => {
    const r = await api('/api/watch', { method: 'POST', body: { fileId } });
    m.close(); go(`/w/${r.code}`);
  });
  const download = (fileId) => act(null, async () => {
    const p = await api('/api/play', { method: 'POST', body: { fileId, quality: 'original', track: false } });
    if (!p.download) throw new Error('Het origineel downloaden is voor jouw account uitgezet door de beheerder.');
    const a = h('a', { href: p.download, download: '' }); document.body.append(a); a.click(); a.remove(); toast('Download gestart');
  });

  if (d.kind === 'movie') {
    if (!d.versions.length) { actions.append(h('span.badge.warn', 'Nu niet beschikbaar'), listBtn); return; }
    sel.fileId = d.versions[0].fileId;
    const p = d.progress;
    const resume = p && !p.watched && p.position > 30 ? p.position : 0;
    if (resume) head.querySelector('.d-head').insertBefore(h('div.d-progress', h('i', { style: { width: `${(p.position / p.duration) * 100}%` } })), actions);
    actions.append(
      h('button.btn.white.lg', { onclick: () => play({ resume }) }, icon('play'), resume ? `Verder kijken · ${fmtTime(resume)}` : 'Afspelen'),
      resume ? h('button.btn.ghost', { onclick: () => play({ resume: 0 }) }, 'Vanaf begin') : null,
      listBtn,
      h('button.icon-btn', { title: 'Samen kijken', 'aria-label': 'Samen kijken', onclick: () => together(sel.fileId) }, icon('users')),
      h('button.icon-btn', { title: 'Downloaden', 'aria-label': 'Downloaden', onclick: () => download(sel.fileId) }, icon('download')));
    body.append(h('div.d-section', h('h3', 'Versies', d.versions.length > 1 && h('span.badge', `${d.versions.length} beschikbaar`)),
      versionPicker(d.versions, sel, () => {})));
  } else {
    const all = d.seasons.flatMap((s) => s.episodes);
    const nu = all.find((e) => e.id === d.nextUp?.episodeId) || all[0];
    let season = nu ? nu.season : d.seasons[0]?.season;
    const playEp = (e, opts = {}) => { m.close(); startPlayback({ titleId: d.id, episodeId: e.id, resume: e.progress && !e.progress.watched ? e.progress.position : 0, ...opts }); };
    if (nu) actions.append(h('button.btn.white.lg', { onclick: () => playEp(nu) }, icon('play'), `${nu.progress && nu.progress.position > 0 ? 'Verder' : 'Afspelen'} · S${nu.season} A${nu.episode}`));
    actions.append(listBtn, nu && h('button.icon-btn', { title: 'Samen kijken', 'aria-label': 'Samen kijken', onclick: () => together(nu.versions[0].fileId) }, icon('users')));
    const eps = h('div.eps');
    const seasonSel = h('select.input', { style: { width: 'auto', height: '38px' }, onchange: () => { season = Number(seasonSel.value); pickSeason(season); } },
      d.seasons.map((s) => h('option', { value: s.season, selected: s.season === season }, s.season === 0 ? 'Specials' : `Seizoen ${s.season}`)));
    function drawEps() {
      const s = d.seasons.find((x) => x.season === season);
      if (!s) return;   // every episode is away for now
      eps.replaceChildren(s.episodes.map((e) => {
        const best = e.versions[0];
        const others = [...new Set(e.versions.map((v) => v.server.name))];
        return h(`div.ep${nu && e.id === nu.id ? '.next' : ''}`, { role: 'button', tabIndex: 0, onclick: () => playEp(e), onkeydown: (ev) => { if (ev.key === 'Enter') playEp(e); } },
          h('div.n', e.episode),
          h('div.thumb', e.still && h('img', { src: e.still, alt: '', loading: 'lazy' }), e.progress && (e.progress.watched || e.progress.position > 0) && h('div.bar', h('i', { style: { width: e.progress.watched ? '100%' : `${(e.progress.position / (e.progress.duration || 1)) * 100}%` } }))),
          h('div', h('b', e.name), h('p', e.overview), h('div.row', { style: { marginTop: '6px', gap: '6px' } }, best && h('span.badge', best.resolution), best && h('span.faint', { style: { fontSize: '12px' } }, others.join(' + ')))),
          h('div.row.dur', { style: { gap: '4px' } }, h('span.muted', { style: { fontSize: '13px' } }, e.duration ? `${Math.round(e.duration / 60)} min` : ''),
            best && h('button.icon-btn', { title: 'Downloaden', 'aria-label': 'Downloaden', style: { width: '34px', height: '34px' }, onclick: (ev) => { ev.stopPropagation(); download(best.fileId); } }, icon('download'))));
      }));
    }
    async function pickSeason(n) {
      const s = d.seasons.find((x) => x.season === n);
      if (s.episodes.length < s.count) {
        try { s.episodes = (await api(`/api/titles/${d.id}?season=${n}`)).seasons.find((x) => x.season === n)?.episodes || []; } catch (e) { toast(e.message, 'bad'); return; }
      }
      if (season === n) drawEps();   // another season may have been picked while this one was on its way
    }
    drawEps();
    if (d.unavailableEpisodes) eps.after(h('p.muted', `Nu niet beschikbaar: ${d.unavailableEpisodes.map((e) => `S${e.season} A${e.episode}`).join(', ')}`));
    if (d.seasons.length) body.append(h('div.d-section', h('h3', 'Afleveringen', h('span.spacer'), d.seasons.length > 1 ? seasonSel : h('span.muted', { style: { fontSize: '14px', fontWeight: 500 } }, `Seizoen ${season}`)), eps));
  }

  if (d.cast.length) body.append(h('div.d-section', h('h3', 'Cast'), h('div.cast', d.cast.slice(0, 16).map((c) => h('div', h('div.ph', c.photo ? h('img', { src: c.photo, alt: '', loading: 'lazy' }) : c.name[0]), h('b', c.name), c.role && h('small', c.role))))));
  actions.append(h('button.icon-btn', { title: 'Aan een lijst toevoegen', 'aria-label': 'Aan een lijst toevoegen', onclick: () => addToListDialog(d) }, icon('layers')));
  if (d.extras && d.extras.length) body.append(h('div.d-section', h('h3', "Extra's"), h('div.extras', d.extras.map((x) => h('button.extra', { onclick: () => playExtra(x) }, icon('play'), h('span.grow', h('b', x.name), h('small', x.label)), x.duration ? h('small', fmtTime(x.duration)) : null)))));
  if (d.similar.length) body.append(h('div.d-section', h('h3', 'Meer zoals dit'), h('div.d-similar', d.similar.map((c) => { const t = tile(c); t.addEventListener('click', () => m.close(), { capture: true }); return t; }))));
}

// ---------------------------------------------------------------------------
// Watch Night
// ---------------------------------------------------------------------------
// Seasonal particles are drawn as shapes (not emoji) so they look the same on every device.
const PARTICLE_COLORS = { snow: ['#ffffff', '#e9d5ff'], leaves: ['#f59e0b', '#ea580c', '#c084fc'], hearts: ['#ff6fb5', '#f0abfc'], bats: ['#ff7a1a', '#b266ff'], petals: ['#fbcfe8', '#d8b4fe'], fireflies: ['#fde68a', '#facc15'] };

function drawParticle(ctx, kind, s) {
  ctx.beginPath();
  if (kind === 'snow' || kind === 'fireflies') ctx.arc(0, 0, s * 0.22, 0, 6.283);
  else if (kind === 'hearts') { const r = s * 0.3; ctx.moveTo(0, r); ctx.bezierCurveTo(-r * 2, -r * 0.4, -r * 0.8, -r * 1.7, 0, -r * 0.6); ctx.bezierCurveTo(r * 0.8, -r * 1.7, r * 2, -r * 0.4, 0, r); }
  else if (kind === 'bats') { const r = s * 0.5; ctx.moveTo(0, -r * 0.2); ctx.quadraticCurveTo(r * 0.5, -r * 0.9, r, -r * 0.1); ctx.quadraticCurveTo(r * 0.6, 0, r * 0.4, r * 0.5); ctx.quadraticCurveTo(0, 0, -r * 0.4, r * 0.5); ctx.quadraticCurveTo(-r * 0.6, 0, -r, -r * 0.1); ctx.quadraticCurveTo(-r * 0.5, -r * 0.9, 0, -r * 0.2); }
  else { ctx.ellipse(0, 0, s * 0.42, s * 0.2, 0, 0, 6.283); } // leaves, petals
  ctx.fill();
}

function particleCanvas(kind) {
  const c = h('canvas'); const ctx = c.getContext('2d');
  const colors = PARTICLE_COLORS[kind] || PARTICLE_COLORS.snow;
  let w, hgt, raf; const parts = [];
  const resize = () => { w = c.width = innerWidth; hgt = c.height = innerHeight; };
  resize(); window.addEventListener('resize', resize);
  for (let i = 0; i < 54; i++) parts.push({ x: Math.random(), y: Math.random(), s: 8 + Math.random() * 18, v: 0.0006 + Math.random() * 0.0016, d: Math.random() * 6.28, c: colors[i % colors.length], r: Math.random() * 6.28 });
  const rising = kind === 'fireflies' || kind === 'hearts';
  const tick = () => {
    ctx.clearRect(0, 0, w, hgt);
    for (const p of parts) {
      p.y += rising ? -p.v : p.v; p.d += 0.012; p.r += 0.012;
      if (p.y > 1.05) p.y = -0.05; if (p.y < -0.05) p.y = 1.05;
      ctx.save(); ctx.translate((p.x + Math.sin(p.d) * 0.02) * w, p.y * hgt); ctx.rotate(kind === 'hearts' ? Math.sin(p.r) * 0.3 : p.r);
      ctx.globalAlpha = kind === 'fireflies' ? 0.25 + Math.abs(Math.sin(p.d * 3)) * 0.7 : 0.5; ctx.fillStyle = p.c;
      if (kind === 'fireflies') { ctx.shadowColor = p.c; ctx.shadowBlur = 14; }
      drawParticle(ctx, kind, p.s); ctx.restore();
    }
    raf = requestAnimationFrame(tick);
  };
  tick();
  c.stop = () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize); };
  return c;
}

export async function openWatchNight() {
  let data; try { data = await api('/api/watchnight'); } catch (e) { return toast(e.message, 'bad'); }
  if (!data.picks.length) return toast('Voeg eerst films toe om te kunnen dobbelen.');
  const canvas = particleCanvas(data.theme.particle);
  const cards = h('div.wn-cards');
  const rollBtn = h('button.btn.primary.lg', { onclick: () => roll(false) }, h('span.wn-dice', icon('dice')), 'Opnieuw dobbelen');
  const el = h('div.wn', { style: { '--wn-a': data.theme.colors[0] + '55', '--wn-b': data.theme.colors[0], '--wn-c': data.theme.colors[1] } }, canvas,
    h('button.icon-btn.wn-close', { 'aria-label': 'Sluiten', onclick: () => close() }, icon('x')),
    h('div.wn-inner', h('div.wn-eyebrow', 'Watch Night'), h('h1', data.theme.name), h('p', data.theme.tagline), cards,
      h('div.row.wrap', { style: { justifyContent: 'center' } }, rollBtn, h('button.btn.lg', { title: 'Open een kamer waarin iedereen op één van deze drie stemt', onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/watch/vote', { method: 'POST', body: { titleIds: data.picks.map((p) => p.id) } }); close(); go(r.path); }) }, icon('users'), 'Samen stemmen')), h('p.faint', { style: { marginTop: '18px', fontSize: '13px' } }, `Gekozen uit ${data.poolSize} films die bij dit moment passen.`)));
  const unmount = mountLayer(el);
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  function close() { canvas.stop(); document.removeEventListener('keydown', onKey); unmount(); }
  let seen = [];

  async function roll(first) {
    if (!first) { rollBtn.disabled = true; rollBtn.classList.add('rolling-dice'); try { data = await api(`/api/watchnight?exclude=${seen.join(',')}`); } catch (e) { toast(e.message, 'bad'); } }
    seen = [...seen, ...data.picks.map((p) => p.id)].slice(-12);
    cards.replaceChildren();
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    data.picks.forEach((p, i) => {
      // Slot-machine reel: a strip of random posters that decelerates onto the pick.
      const strip = [...data.reel.filter((u) => u !== p.poster)].sort(() => Math.random() - 0.5).slice(0, 9);
      const reel = h('div.wn-reel', strip.map((u) => h('img', { src: u, alt: '' })), p.poster ? h('img', { src: p.poster, alt: p.title }) : h('div', { style: { aspectRatio: '2/3', display: 'grid', placeItems: 'center', padding: '14px', fontWeight: 700 } }, p.title));
      const slot = h('div.wn-slot.rolling', { onclick: () => { close(); openDetail(p.id); } }, reel);
      const card = h('div.wn-card', slot, h('div.info', h('b', p.title), h('small', [p.year, p.fit].filter(Boolean).join(' · '))));
      cards.append(card);
      const dur = reduce ? 0 : 1500 + i * 650;
      requestAnimationFrame(() => {
        const dist = slot.clientHeight * strip.length;
        reel.animate([{ transform: 'translateY(0)' }, { transform: `translateY(-${dist}px)` }], { duration: dur, easing: 'cubic-bezier(.12,.72,.18,1)', fill: 'forwards' });
        setTimeout(() => { slot.classList.remove('rolling'); slot.classList.add('landed'); card.classList.add('show'); if (i === data.picks.length - 1) { rollBtn.disabled = false; rollBtn.classList.remove('rolling-dice'); } }, dur);
      });
    });
  }
  roll(true);
}

// ---------------------------------------------------------------------------
// Shared lists
// ---------------------------------------------------------------------------
async function addToListDialog(d) {
  const box = h('div.stack', { style: { gap: '8px' } });
  const name = h('input.input', { placeholder: 'Nieuwe lijst…', maxLength: 60 });
  async function draw() {
    const r = await api(`/api/lists?title=${d.id}`);
    const mine = r.lists.filter((l) => l.canEdit);
    box.replaceChildren(...(mine.length ? mine.map((l) => h('label.device', h('input', { type: 'checkbox', checked: l.has, onchange: (e) => act(null, async () => { await api(`/api/lists/${l.id}/items/${d.id}`, { method: e.target.checked ? 'PUT' : 'DELETE' }); toast(e.target.checked ? `Toegevoegd aan ${l.name}` : `Verwijderd uit ${l.name}`); }) }),
      h('div.grow', h('b', l.name), h('div.faint', l.mine ? `${l.count} titels` : `van ${l.owner}`)))) : [h('p.muted', 'Je hebt nog geen lijsten.')]));
  }
  openModal(h('div.stack', h('h2', 'Aan een lijst toevoegen'), box, h('form.row', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => { const r = await api('/api/lists', { method: 'POST', body: { name: name.value } }); await api(`/api/lists/${r.id}/items/${d.id}`, { method: 'PUT' }); name.value = ''; toast('Lijst gemaakt'); await draw(); }); } }, name, h('button.btn.primary', 'Maken'))), { small: true });
  draw().catch((e) => toast(e.message, 'bad'));
}

export async function listsView() {
  const grid = h('div.lists');
  const off = shell('lists', h('div.page', h('h1', 'Lijsten'), h('p.lead', 'Maak lijsten en deel ze met anderen op deze server — om samen te vullen of alleen om te bekijken.'),
    h('div.row', { style: { marginBottom: '20px' } }, h('button.btn.primary', { onclick: async () => { const n = prompt('Naam van de lijst'); if (n && n.trim()) act(null, async () => { const r = await api('/api/lists', { method: 'POST', body: { name: n } }); go(`/lijsten/${r.id}`); }); } }, icon('plus'), 'Nieuwe lijst')), grid));
  try {
    const d = await api('/api/lists');
    grid.replaceChildren(...(d.lists.length ? d.lists.map((l) => h('a.list-card', { href: `/lijsten/${l.id}` }, h('div.fan', l.posters.map((p) => h('img', { src: p, alt: '', loading: 'lazy' }))),
      h('b', l.name), h('small', `${l.count} titels · ${l.mine ? (l.shared ? `gedeeld met ${l.shared}` : 'alleen jij') : `van ${l.owner}`}`))) : [h('p.muted', 'Nog geen lijsten. Maak er een, of voeg vanaf een titel iets toe.')]));
  } catch (e) { toast(e.message, 'bad'); }
  return off;
}

export async function listView({ id }) {
  const main = h('div.page');
  const off = shell('lists', main);
  async function draw() {
    let d; try { d = await api(`/api/lists/${id}`); } catch (e) { main.replaceChildren(h('div.empty', h('h2', 'Lijst niet gevonden'), h('p', e.message), h('a.btn', { href: '/lijsten' }, 'Naar lijsten'))); return; }
    const grid = h('div.grid', d.items.map((c) => { const t = tile(c); if (d.canEdit) t.append(h('span.tile-x', { role: 'button', title: 'Uit de lijst halen', onclick: (e) => { e.stopPropagation(); act(null, async () => { await api(`/api/lists/${id}/items/${c.id}`, { method: 'DELETE' }); draw(); }); } }, icon('x'))); return t; }));
    main.replaceChildren(h('h1', d.name), h('p.lead', `${d.count} titels · ${d.mine ? 'jouw lijst' : `van ${d.owner}${d.canEdit ? ' · je mag bewerken' : ' · alleen bekijken'}`}`),
      h('div.row.wrap', { style: { marginBottom: '20px' } },
        d.mine && h('button.btn', { onclick: () => shareDialog(d, draw) }, icon('users'), d.shares.length ? `Gedeeld met ${d.shares.length}` : 'Delen'),
        d.mine && h('button.btn', { onclick: () => { const n = prompt('Nieuwe naam', d.name); if (n && n.trim()) act(null, async () => { await api(`/api/lists/${id}`, { method: 'PUT', body: { name: n } }); draw(); }); } }, 'Hernoemen'),
        h('button.btn.danger', { onclick: async () => { if (await confirmDialog(d.mine ? 'Lijst verwijderen?' : 'Lijst verlaten?', d.mine ? `"${d.name}" verdwijnt voor iedereen.` : 'De lijst verdwijnt uit jouw overzicht.', d.mine ? 'Verwijderen' : 'Verlaten')) { await api(`/api/lists/${id}`, { method: 'DELETE' }); go('/lijsten'); } } }, d.mine ? 'Verwijderen' : 'Verlaten')),
      d.items.length ? grid : h('p.muted', 'Deze lijst is nog leeg. Open een titel en kies het lijst-icoon.'));
  }
  await draw();
  return off;
}

async function shareDialog(d, after) {
  const dir = (await api('/api/users/directory')).users;
  const cur = new Map(d.shares.map((s) => [s.id, s.edit]));
  const rows = dir.map((u) => { const on = h('input', { type: 'checkbox', checked: cur.has(u.id) }), edit = h('input', { type: 'checkbox', checked: cur.get(u.id) === true }); return { u, on, edit }; });
  const m = openModal(h('form.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => { await api(`/api/lists/${d.id}/shares`, { method: 'PUT', body: { users: rows.filter((r) => r.on.checked).map((r) => ({ id: r.u.id, edit: r.edit.checked })) } }); toast('Opgeslagen'); m.close(); after(); }); } },
    h('h2', `"${d.name}" delen`), rows.length ? h('div.stack', { style: { gap: '8px' } }, rows.map((r) => h('div.device', h('label.row.grow', r.on, h('b', r.u.name)), h('label.row', r.edit, h('span.faint', 'mag bewerken'))))) : h('p.muted', 'Er zijn nog geen andere gebruikers op deze server.'),
    h('button.btn.primary', 'Opslaan')), { small: true });
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------
export async function requestsView() {
  const STATUS = { pending: 'In behandeling', approved: 'Goedgekeurd — komt eraan', declined: 'Afgewezen', available: 'Staat in de bibliotheek' };
  let kind = 'movie', timer;
  const results = h('div.lists'), mine = h('div.list');
  const q = h('input.input', { type: 'search', placeholder: 'Zoek een film of serie die je mist…', style: { maxWidth: '420px' }, oninput: () => { clearTimeout(timer); timer = setTimeout(search, 350); } });
  const kindSel = h('select.input', { style: { width: 'auto' }, onchange: () => { kind = kindSel.value; search(); } }, h('option', { value: 'movie' }, 'Films'), h('option', { value: 'show' }, 'Series'));
  const off = shell('requests', h('div.page', h('h1', 'Iets aanvragen'), h('p.lead', 'Mis je een film of serie? Vraag hem aan; de beheerder beslist.'), h('div.row.wrap', { style: { marginBottom: '18px' } }, q, kindSel), results,
    h('h2', { style: { margin: '30px 0 12px' } }, 'Jouw verzoeken'), mine));
  async function search() {
    const term = q.value.trim();
    if (term.length < 2) { results.replaceChildren(); return; }
    let d; try { d = await api(`/api/requests/search?kind=${kind}&q=${encodeURIComponent(term)}`); } catch (e) { results.replaceChildren(h('p.muted', e.message)); return; }
    if (q.value.trim() !== term) return;
    results.replaceChildren(...(d.results.length ? d.results.map((r) => h('div.list-card', r.poster ? h('img', { src: r.poster, alt: '', loading: 'lazy', style: { width: '100%', aspectRatio: '2/3', objectFit: 'cover', borderRadius: '10px', marginBottom: '8px' } }) : h('div.fan'),
      h('b', r.title), h('small', r.year || ''),
      r.available ? h('span.badge', 'Al in de bibliotheek') : r.requested ? h('span.badge', 'Al aangevraagd')
        : h('button.btn.primary.sm', { style: { marginTop: '6px' }, onclick: (e) => act(e.currentTarget, async () => { await api('/api/requests', { method: 'POST', body: { kind: r.kind, title: r.title, year: r.year, imdbId: r.imdbId, tmdbId: r.tmdbId, poster: r.poster, overview: r.overview } }); toast('Aangevraagd'); r.requested = true; search(); list(); }) }, 'Aanvragen'))) : [h('p.muted', 'Niets gevonden.')]));
  }
  async function list() {
    const d = await api('/api/requests');
    mine.replaceChildren(...(d.requests.length ? d.requests.map((r) => h('div.list-item', h('div.grow', h('b', `${r.title}${r.year ? ` (${r.year})` : ''}`), h('small', `${STATUS[r.status]}${r.note ? ` · "${r.note}"` : ''}`)),
      r.status === 'pending' && h('button.btn.sm', { onclick: () => act(null, async () => { await api(`/api/requests/${r.id}`, { method: 'DELETE' }); list(); }) }, 'Intrekken'))) : [h('p.muted', 'Je hebt nog niets aangevraagd.')]));
  }
  list().catch((e) => toast(e.message, 'bad'));
  return off;
}

// ---------------------------------------------------------------------------
// Kinoko Wrapped
// ---------------------------------------------------------------------------
const hoursText = (sec) => (sec >= 3600 ? `${(sec / 3600).toFixed(1).replace('.', ',')} uur` : `${Math.round(sec / 60)} min`);
function wrappedCards(w) {
  if (w.empty) return h('div.empty', h('h2', `Nog niets gekeken in ${w.year}`), h('p', 'Zodra je kijkt, bouwt je jaaroverzicht zich vanzelf op.'));
  const max = Math.max(1, ...w.months);
  const m = w.music && !w.music.empty ? w.music : null;
  return h('div.wr-grid',
    h('div.wr-card.big', h('small', `${w.name} · ${w.year}`), h('b.wr-num', hoursText(w.seconds)), h('span', `gekeken op ${w.days} ${w.days === 1 ? 'dag' : 'dagen'} · ${w.movies} films · ${w.shows} series`),
      h('div.wr-months', w.months.map((s, i) => h('i', { title: ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'][i], style: { height: `${6 + (s / max) * 54}px` } })))),
    w.topTitles.length ? h('div.wr-card', h('small', 'Meest gekeken'), h('div.wr-top', w.topTitles.map((t, i) => h('div', h('span.wr-rank', String(i + 1)), t.poster ? h('img', { src: t.poster, alt: '' }) : h('span'), h('div.grow', h('b', t.title), h('small', hoursText(t.seconds))))))) : null,
    w.topGenres.length ? h('div.wr-card', h('small', 'Jouw genres'), w.topGenres.map((g) => h('div.wr-bar', h('span', g.name), h('i', { style: { width: `${Math.max(4, g.share)}%` } }), h('small', `${g.share}%`)))) : null,
    w.longestSession ? h('div.wr-card', h('small', 'Langste kijksessie'), h('b.wr-num', hoursText(w.longestSession.seconds)), h('span', `${w.longestSession.title} · ${new Date(`${w.longestSession.day}T12:00:00`).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long' })}`)) : null,
    w.favoriteDay ? h('div.wr-card', h('small', 'Favoriete kijkdag'), h('b.wr-num', w.favoriteDay.name), h('span', `${hoursText(w.favoriteDay.seconds)} in totaal`)) : null,
    m ? h('div.wr-card.big', h('small', 'Muziek'), h('b.wr-num', `${Math.round(m.seconds / 60)} min`), h('span', `geluisterd · ${m.tracks} nummers · ${m.artists} artiesten`)) : null,
    m && m.topArtists.length ? h('div.wr-card', h('small', 'Meest geluisterde artiesten'), h('div.wr-top', m.topArtists.map((a, i) => h('div', h('span.wr-rank', String(i + 1)), h('div.grow', h('b', a.name), h('small', `${Math.round(a.seconds / 60)} min`)))))) : null,
    m && m.topTracks.length ? h('div.wr-card', h('small', 'Meest gedraaide nummers'), h('div.wr-top', m.topTracks.map((t, i) => h('div', h('span.wr-rank', String(i + 1)), h('div.grow', h('b', t.title), h('small', `${t.artist} · ${t.plays}×`)))))) : null,
    m && m.topGenres.length ? h('div.wr-card', h('small', 'Muziekgenres'), m.topGenres.map((g) => h('div.wr-bar', h('span', g.name), h('i', { style: { width: `${Math.max(4, g.share)}%` } }), h('small', `${g.share}%`)))) : null);
}

export async function wrappedView(_, query) {
  const main = h('div.page.wr');
  const off = shell('wrapped', main);
  async function draw(year) {
    let w; try { w = await api(`/api/wrapped${year ? `?year=${year}` : ''}`); } catch (e) { return toast(e.message, 'bad'); }
    const years = [...new Set([w.year, ...w.years])].sort((a, b) => b - a);
    const url = w.sharePath ? location.origin + w.sharePath : null;
    main.replaceChildren(h('div.row.wrap', h('h1.grow', 'Jouw jaar'), years.length > 1 && h('select.input', { style: { width: 'auto' }, onchange: (e) => draw(e.target.value) }, years.map((y) => h('option', { value: y, selected: y === w.year }, y)))),
      h('p.lead', 'Alleen jij ziet dit, tot je het zelf deelt.'), wrappedCards(w),
      !w.empty && h('div.card-box.stack', { style: { marginTop: '22px' } }, url
        ? [h('p.muted', 'Iedereen met deze link kan je overzicht zien, ook zonder account.'), h('div.codebox', h('span.grow', url), h('button.btn.sm', { onclick: () => copyText(url, 'Link gekopieerd') }, icon('copy'))), h('div.row', h('button.btn.danger', { onclick: (e) => act(e.currentTarget, async () => { await api(`/api/wrapped/share?year=${w.year}`, { method: 'DELETE' }); toast('Niet meer gedeeld'); draw(w.year); }) }, 'Stoppen met delen'))]
        : [h('div.row', h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/wrapped/share', { method: 'POST', body: { year: w.year } }); draw(w.year); }) }, icon('link'), 'Deellink maken'))]));
  }
  await draw(query.get('jaar'));
  return off;
}

export async function sharedWrappedView({ token }) {
  let w;
  try { w = await api(`/api/wrapped/shared/${encodeURIComponent(token)}`); }
  catch (e) { setView(h('div.auth', h('div.auth-card', h('div.logo', h('span', 'Kinoko')), h('h1', 'Niet beschikbaar'), h('p', e.message)))); return; }
  setView(h('main.view.page.wr', { style: { paddingTop: '40px' } }, h('div.logo', h('span', 'Kinoko')), h('h1', `Het jaar van ${w.name}`), h('p.lead', `${w.year} in cijfers.`), wrappedCards(w)));
}

// ---------------------------------------------------------------------------
// Live TV
// ---------------------------------------------------------------------------
export async function liveView() {
  const list = h('div.channels'), cats = h('div.live-cats'), side = h('div.live-side');
  const off = shell('live', h('div.live', side, list));
  let current = null;
  async function load(params, key, title) {
    current = key;
    list.replaceChildren(Array.from({ length: 9 }, () => h('div.skel', { style: { height: '72px' } })));
    let d; try { d = await api(`/api/iptv?${params}`); } catch (e) { return toast(e.message, 'bad'); }
    if (current !== key) return;
    mark();
    list.replaceChildren(h('h2.live-title', title, h('span.faint', ` ${d.channels.length}`)), d.channels.length ? d.channels.map((c) => {
      const star = h('button', { title: 'Favoriet', 'aria-label': 'Favoriet', style: { color: c.favorite ? '#fcd34d' : 'var(--faint)', fontSize: '18px' }, onclick: (e) => { e.stopPropagation(); act(star, async () => { const r = await api(`/api/iptv/fav/${c.id}`, { method: c.favorite ? 'DELETE' : 'PUT' }); c.favorite = r.favorite; star.style.color = c.favorite ? '#fcd34d' : 'var(--faint)'; }); } }, '★');
      return h('div.channel', { role: 'button', tabIndex: 0, onclick: () => playChannel(c), onkeydown: (e) => { if (e.key === 'Enter') playChannel(c); } },
        c.logo ? h('img', { src: c.logo, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(h('div.ph', c.name[0])) }) : h('div.ph', c.name[0]),
        h('div.grow', h('b', c.name), h('small.faint', c.category)), star);
    }) : h('p.muted', key === 'fav' ? 'Nog geen favorieten. Tik op de ster bij een zender.' : 'Geen zenders gevonden.'));
  }
  const mark = () => { for (const b of side.querySelectorAll('button[data-key]')) b.classList.toggle('on', b.dataset.key === current); };
  let d; try { d = await api('/api/iptv'); } catch (e) { toast(e.message, 'bad'); return off; }
  if (!d.enabled) {
    document.querySelector('main').replaceChildren(h('div.empty', h('h2', 'Live tv staat nog uit'), h('p', 'Voeg in Beheer een IPTV-abonnement (Xtream) of M3U-playlist toe.'), state.user.role === 'admin' && h('a.btn.primary', { href: '/beheer/live-tv' }, 'Live tv instellen')));
    return off;
  }
  // Country → category → channels. Without recognisable countries it stays a flat list.
  const groups = d.groups && d.groups.length ? d.groups : [{ code: '', name: 'Overig', count: 0, categories: d.categories.map((c) => ({ ...c, label: c.name })) }];
  const flat = groups.length === 1;
  const openCat = (g, c) => load(`category=${encodeURIComponent(c.name)}`, 'c:' + c.name, flat ? c.label : `${g.name} · ${c.label}`);
  function showCountries() {
    cats.replaceChildren(h('div.live-label', 'Landen'), groups.map((g) => h('button.country', { onclick: () => showCountry(g, true) }, g.code && h('span.cc', g.code), h('span.grow', g.name), h('span.faint', g.count), icon('right'))));
  }
  function showCountry(g, open) {
    try { localStorage.setItem('kinoko_live_country', g.code); } catch { /* private mode */ }
    cats.replaceChildren(!flat && h('button.back', { onclick: showCountries }, icon('left'), 'Alle landen'), h('div.live-label', flat ? 'Categorieën' : g.name),
      g.categories.map((c) => h('button', { 'data-key': 'c:' + c.name, onclick: () => openCat(g, c) }, h('span.grow', c.label), h('span.faint', c.count))));
    mark();
    if (open && g.categories[0]) openCat(g, g.categories[0]);
  }
  const search = h('input.input', { type: 'search', placeholder: 'Zender zoeken', oninput: () => { const q = search.value.trim(); if (q.length >= 2) load(`q=${encodeURIComponent(q)}`, 'q:' + q, `Zoeken: ${q}`); } });
  side.append(search, h('button.fav', { 'data-key': 'fav', onclick: () => load('fav=1', 'fav', 'Favorieten') }, h('span.grow', '★ Favorieten'), h('span.faint', d.favorites)), cats);
  let saved = null; try { saved = localStorage.getItem('kinoko_live_country'); } catch { /* private mode */ }
  const start = groups.find((g) => g.code === saved) || groups[0];
  showCountry(start, !d.favorites);
  if (d.favorites) load('fav=1', 'fav', 'Favorieten');
  return off;
}

export function inviteDialog(code) {
  const url = `${location.origin}/w/${code}`;
  openModal(h('div.stack', h('h2', 'Nodig iemand uit'), h('p.muted', 'Stuur deze link. Wie hem opent kijkt direct mee — pauzeren, spoelen en afspelen gaat voor iedereen tegelijk.'),
    h('div.codebox', h('span.grow', url), h('button.btn.sm', { onclick: () => copyText(url, 'Link gekopieerd') }, icon('copy'), 'Kopieer')),
    h('div.row', { style: { justifyContent: 'center', gap: '22px', marginTop: '6px' } }, window.qrcode ? qrSvg(url) : null,
      h('div', h('div.faint', { style: { fontSize: '12px', textTransform: 'uppercase', letterSpacing: '.1em' } }, 'Code voor de app'), h('div', { style: { fontSize: '34px', fontWeight: 800, letterSpacing: '.12em' } }, code)))), { small: true });
}
