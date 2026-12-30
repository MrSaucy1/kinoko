// The pages for choosing something: home, films and series, search, lists, requests and the year in numbers.
import { api, h, icon, state, go, setView, openModal, openMenu, toast, act, fmtLeft, copyText, qrSvg, confirmDialog, askDialog, emptyState, failure, pic, select, logo, habit, pageTitle, move } from './core.js';
import { startPlayback, playChannel } from './player.js';
import { shell, kinds, searchField, hasMusic, hasLive } from './shell.js';
import { tile, shelf, facts, pagedGrid, browsePage, ghostRow, ghostGrid, BROWSE_KEYS } from './cards.js';
import { openWatchNight } from './watchnight.js';
import { playTrailer } from './preview.js';
import { channelRow } from './live.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** The head of a page: its name, a line about it, and what you can do there. */
export const head = (title, lead, ...actions) => h('div.head', h('div', h('h1.page-title', title), lead && h('p.lead', lead)), actions.flat().filter(Boolean).length > 0 && h('div.row.wrap', actions));

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------
/** Four titles to begin with: where you were, two new ones and a tip. Only the viewer changes the picture. */
function heroChoices(data) {
  const row = (id) => (data.rows.find((r) => r.id === id) || { items: [] }).items.filter((c) => c.available !== false && c.backdrop), out = [];
  const add = (c) => { if (c && out.length < 4 && !out.some((x) => x.id === c.id)) out.push(c); };
  add(row('continue')[0]);
  const fresh = row('recent'); let n = 0; for (const c of fresh) { if (n === 2) break; if (!out.some((x) => x.id === c.id)) { add(c); n++; } }
  for (const c of data.hero) add(c);
  return out;
}
function hero(items, trailers) {
  if (!items.length) return null;
  const a = h('img', { alt: '' }), b = h('img', { alt: '' }), text = h('div.hero-text');
  let top = a, now = 0, turn = 0, trailer = null, wait = null;
  const stopTrailer = () => { clearTimeout(wait); if (trailer) trailer.stop(); trailer = null; };
  function words(c) {
    const r = c.resume, show = c.kind === 'show', left = r && r.position > 0 ? fmtLeft(r.duration - r.position) : '', where = r && r.episodeId ? `Seizoen ${r.season}, aflevering ${r.episode}` : '';
    text.replaceChildren(h(`h1.title${c.title.length > 26 ? '.long' : ''}`, c.title),
      r ? h('div', { style: { marginTop: '16px' } }, h('p', { style: { fontWeight: 550 } }, [where, left && (where ? left : left[0].toUpperCase() + left.slice(1))].filter(Boolean).join(', ')), r.position > 0 && h('div.progress', h('i', { style: { transform: `scaleX(${Math.min(1, r.position / (r.duration || 1))})` } })))
        : h('div.facts', facts(c).map((x) => h('span', x)), c.age && h('span.age', c.age), c.genres.length > 0 && h('span', c.genres.slice(0, 2).join(', ')), c.rating && h('span', `Cijfer ${c.rating.toFixed(1).replace('.', ',')}`)),
      h('div.row', h('button.btn.primary.lg', { onclick: () => startPlayback(r ? { titleId: c.id, episodeId: r.episodeId || 0, resume: r.position } : { titleId: c.id }) }, icon('play'), r ? 'Verder kijken' : 'Afspelen'),
        h('a.btn.lg', { href: `/titel/${c.id}` }, show ? 'Over deze serie' : 'Over deze film')));
  }
  async function show(i, first = false) {
    const mine = ++turn, c = items[i], next = first ? a : top === a ? b : a;
    stopTrailer(); now = i;
    [...picker.children].forEach((x, k) => x.setAttribute('aria-pressed', String(k === i)));
    next.src = c.backdrop;
    try { await next.decode(); } catch { /* then without the picture */ }
    if (mine !== turn) return;
    if (!first) { top.classList.remove('on'); [...text.children].forEach((x) => x.getAnimations().forEach((y) => y.cancel())); words(c); [...text.children].forEach((x, k) => rise(x, 60 + k * 40)); }
    next.classList.add('on'); top = next;
    if (trailers && c.trailer && innerWidth > 900) wait = setTimeout(() => { if (!el.isConnected || document.hidden || document.body.classList.contains('locked') || scrollY > 250) return; trailer = playTrailer(c.trailer, el, layers, { onDone: () => { trailer = null; } }); }, 2500);
  }
  const picker = h('div.picker', { role: 'group', 'aria-label': 'Andere titel vooraan' }, items.map((c, i) => h('button', { 'aria-pressed': 'false', 'aria-label': c.title, title: c.title, onclick: () => { if (i !== now) show(i); } }, h('span', pic(c.backdrop)), h('i'))));
  const layers = h('div.layers', h('div', a, b)), el = h('section.hero', { 'aria-label': 'Uitgelicht' }, layers, text, items.length > 1 && picker);
  words(items[0]); show(0, true);
  const onScroll = () => { if (scrollY > 300) stopTrailer(); };
  window.addEventListener('scroll', onScroll, { passive: true });
  el.stop = () => { stopTrailer(); window.removeEventListener('scroll', onScroll); };
  return el;
}
const rise = (el, delay) => move(el, [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }], 240, 'ease', { delay, fill: 'backwards' });

export async function homeView() {
  const { main, off } = shell('home', { bleed: true }, h('div', { style: { paddingTop: '540px' } }, ghostRow(), ghostRow()));
  let data; try { data = await api('/api/home'); } catch (e) { main.classList.remove('bleed'); main.replaceChildren(h('div.wrapper', failure('Home kon niet worden geladen', e, () => go('/', { replace: true })))); return off; }
  const admin = state.user.role === 'admin', plain = (...x) => { main.classList.remove('bleed'); main.replaceChildren(...x); };
  if (data.empty) {
    plain(head('Home'), h('div.wrapper', emptyState('Hier komen je films en series', admin ? 'Voeg een map met films of series toe. Kinoko zoekt de posters en gegevens er zelf bij.' : 'De beheerder heeft nog geen films of series toegevoegd.', admin && h('a.btn.primary', { href: '/beheer/mappen' }, 'Map toevoegen'))));
    return off;
  }
  // Everything is away: say so, above what is left of "continue" and the own list.
  if (data.unavailable && data.rows.every((r) => r.style === 'collection' || r.items.every((c) => c.available === false))) {
    plain(head('Home'), h('div.wrapper', emptyState('Nu niet beschikbaar', 'De bestanden zijn niet gevonden op de server. Er is niets verwijderd: alles staat er weer zodra de schijf of netwerkmap terug is.', admin && h('a.btn', { href: '/beheer/mappen' }, 'Naar Mappen'))), data.rows.map((r) => shelf(r)));
    return off;
  }
  const top = hero(heroChoices(data), habit.get('trailers') === '1' && !data.kids);
  if (!top) main.classList.remove('bleed');
  // A row of one or two only makes the page restless, unless there is little else.
  const full = data.rows.filter((r) => r.items.length >= 3), keep = new Set(['continue', 'collections', 'mylist', 'recent']);
  const rows = full.length > 2 ? data.rows.filter((r) => r.items.length >= 3 || keep.has(r.id)) : data.rows;
  const strip = h('section.strip', icon('dice'), h('div.grow', h('h2.sub-title', 'Watch Night'), h('p.muted', 'Geen idee wat je wilt kijken? Dobbel voor drie films die bij het seizoen passen.')), h('button.btn', { onclick: openWatchNight }, 'Dobbelen'));
  main.replaceChildren(top, rows.map((r, i) => [shelf(r), i === Math.min(1, rows.length - 1) && !data.kids && strip]),
    data.genres.length > 0 && h('section.wrapper', h('h2.sub-title', { style: { marginBottom: '12px' } }, 'Genres'), h('div.chips', data.genres.map((g) => h('a.chip', { href: `/genre/${encodeURIComponent(g)}` }, g)))));
  return () => { off(); if (top) top.stop(); };
}

// ---------------------------------------------------------------------------
// Films, series and everything: a grid with filters, kept in the address
// ---------------------------------------------------------------------------
const ORDER = [['', 'Titel (A–Z)'], ['recent', 'Nieuw toegevoegd'], ['year', 'Jaar, nieuwste eerst'], ['rating', 'Cijfer, hoogste eerst']];
const letterOf = (title) => { const c = title.normalize('NFD').replace(/^[^\p{L}\p{N}]+/u, '')[0]?.toUpperCase() || '#'; return c >= 'A' && c <= 'Z' ? c : '#'; };
const order = new Intl.Collator();

/** /films?genre=Drama&sort=recent&unwatched=1 — `kind` is fixed by the page, or free on /bladeren. */
export async function browseView(kind, query) {
  const params = Object.fromEntries(BROWSE_KEYS.map((k) => [k, query.get(k)]).filter(([, v]) => v)); if (kind) params.kind = kind;
  const base = kind === 'movie' ? '/films' : kind === 'show' ? '/series' : '/bladeren', name = params.kind === 'movie' ? 'Films' : params.kind === 'show' ? 'Series' : 'Films en series';
  const start = Math.max(0, Number(query.get('vanaf')) || 0);
  const same = document.querySelector(`main [data-browse="${base}"]`);   // another filter on the same page: keep the head and the focus
  const { main, off } = same ? { main: same.closest('main'), off: () => {} } : shell(params.kind || 'home', { title: name }, kind && kinds(kind), h('div', { 'data-browse': base }, head(name)), ghostGrid());
  const set = (key, value) => { const p = new URLSearchParams(Object.entries(params).filter(([k]) => k !== 'kind' || !kind)); if (value) p.set(key, value); else p.delete(key); go(`${base}${p.size ? `?${p}` : ''}`, { replace: true }); };
  const load = browsePage(params);
  let first, f = { genres: [], years: [], resolutions: [], libraries: [] };
  try { [first, f] = await Promise.all([load(start), api(`/api/browse/filters${params.kind ? `?kind=${encodeURIComponent(params.kind)}` : ''}`).catch(() => f)]); }
  catch (e) { main.replaceChildren(kind && kinds(kind), h('div', { 'data-browse': base }, head(name)), h('div.wrapper', failure('De titels konden niet worden geladen', e, () => go(location.pathname + location.search, { replace: true })))); return off; }
  const focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : '';
  const choice = (key, label, options) => options.length > 0 && select([['', label], ...options], params[key] || '', (e) => set(key, e.target.value), { 'aria-label': label, 'data-key': key, className: `input${params[key] ? ' set' : ''}` });
  const chosen = BROWSE_KEYS.filter((k) => params[k] && k !== 'sort' && !(k === 'kind' && kind));
  const filters = h('div.filters', { role: 'group', 'aria-label': 'Sorteren en filteren' }, select(ORDER, params.sort || '', (e) => set('sort', e.target.value), { 'aria-label': 'Sorteren', 'data-key': 'sort' }),
    !kind && choice('kind', 'Films en series', [['movie', 'Alleen films'], ['show', 'Alleen series']]), choice('genre', 'Alle genres', f.genres.map((g) => [g.name, `${g.name} (${g.count})`])), choice('year', 'Alle jaren', f.years.map((y) => [y, y])),
    choice('unwatched', 'Gezien en ongezien', [['1', 'Nog niet gezien']]), choice('resolution', 'Elke kwaliteit', f.resolutions.map((r) => [r, r === 'sd' ? 'SD' : r === '4k' ? '4K' : r])), choice('minRating', 'Elk cijfer', [6, 7, 8, 9].map((n) => [n, `${n} of hoger`])),
    f.libraries.length > 1 && choice('library', 'Alle mappen', f.libraries.map((l) => [l.id, l.name])), chosen.length > 0 && h('button.btn.quiet', { onclick: () => go(`${base}${params.sort ? `?sort=${params.sort}` : ''}`, { replace: true }) }, 'Filters wissen'));
  const grid = first.items.length ? pagedGrid(first, load, { start }) : h('div.wrapper', chosen.length ? emptyState('Niets met deze filters', 'Haal er een weg om meer te zien.', h('button.btn', { onclick: () => go(base, { replace: true }) }, 'Filters wissen')) : emptyState('Hier staat nog niets', 'Zodra er een map met titels is, verschijnen ze hier.'));
  const letters = !params.sort && !params.reverse && !params.q && first.total >= 200 && letterBar(load, first.total, start, params);
  if (letters) grid.classList.add('with-letters');
  main.replaceChildren(kind && kinds(kind), h('div', { 'data-browse': base }, head(name, plural(first.total, 'titel', 'titels'))), filters, letters, start > 0 && h('div.back-up', h('button.btn', { onclick: () => set('vanaf', '') }, 'Naar het begin van de lijst')), grid);
  if (focus) { const el = filters.querySelector(`[data-key="${focus}"]`) || filters.querySelector('select'); if (el) el.focus({ preventScroll: true }); }
  if (start > 0) window.scrollTo(0, 0);
  return () => { off(); if (grid.stop) grid.stop(); };

  /** Where a letter begins is looked up when it is asked for: halving the list takes a dozen small questions. */
  function letterBar(ask, total, from) {
    const one = browsePage(params, 1), first0 = first.items[0] && letterOf(first.items[0].title);
    const jump = async (l) => {
      let low = 0, high = total;
      while (low < high) { const mid = (low + high) >> 1, t = (await one(mid)).items[0]; if (!t || order.compare(t.title, l) >= 0) high = mid; else low = mid + 1; }
      const p = new URLSearchParams(Object.entries(params).filter(([k]) => k !== 'kind' || !kind)); if (low > 0) p.set('vanaf', Math.min(low, total - 1));
      go(`${base}${p.size ? `?${p}` : ''}`, { replace: true });
    };
    return h('nav.letters', { 'aria-label': 'Naar een letter' }, ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => h('button', { 'aria-label': l === '#' ? 'Cijfers en tekens' : `Letter ${l}`, ...(from > 0 && l === first0 && { 'aria-current': 'true' }), onclick: (e) => (l === '#' ? set('vanaf', '') : act(e.currentTarget, () => jump(l))) }, l)));
  }
}

/** A plain grid of titles: a genre, a collection, the own list. `load(offset)` gives a page of cards. */
export async function gridView({ active = '', title, load, lead, none = ['Hier staat nog niets', ''], bar = null, extra = null }) {
  const { main, off } = shell(active, { title }, bar, head(title), ghostGrid());
  let d; try { d = await load(0); } catch (e) { main.replaceChildren(bar || '', head(title), h('div.wrapper', failure('Dit kon niet worden geladen', e, () => go(location.pathname + location.search, { replace: true })))); return off; }
  const name = d.title || title, grid = d.items.length ? pagedGrid(d, load, { draw: (c) => tile(c, { extra: extra && extra(c) }) }) : h('div.wrapper', emptyState(...none));
  pageTitle(name);
  main.replaceChildren(bar || '', head(name, d.items.length ? lead ? lead(d) : plural(d.total ?? d.items.length, 'titel', 'titels') : ''), grid);
  return () => { off(); if (grid.stop) grid.stop(); };
}
export const collectionsView = () => gridView({ title: 'Collecties', active: 'movie', lead: (d) => plural(d.items.length, 'filmreeks', 'filmreeksen'), none: ['Nog geen collecties', 'Kinoko maakt ze zelf zodra er meer films uit dezelfde reeks zijn.'],
  load: async (o) => (o ? { items: [] } : api('/api/collections')) });
export const myListView = () => gridView({ title: 'Mijn lijst', active: 'lists', bar: kinds('lists'), load: async (o) => (o ? { items: [] } : api('/api/mylist')), none: ['Je lijst is nog leeg', 'Kies bij een film of serie voor Mijn lijst, dan staat hij hier.'] });

// ---------------------------------------------------------------------------
// Search: one page for films, series, music and channels
// ---------------------------------------------------------------------------
export async function searchView(query) {
  const q = (query.get('q') || '').trim();
  const old = document.querySelector('main[data-search]'), field = old ? null : searchField('.find');
  // Typing on: the page stays, so the field keeps the focus and the results do not flash.
  const { main, off } = old ? { main: old, off: () => {} } : shell('search', { title: 'Zoeken' }, h('h1.sr', 'Zoeken'), field, h('div', { 'data-results': '' }));
  main.dataset.search = '1';
  const box = main.querySelector('[data-results]'), input = main.querySelector('.find input');
  if (input && document.activeElement !== input) { input.value = q; if (!old && input.offsetWidth) input.focus(); }
  if (!q) { box.replaceChildren(h('div.wrapper', emptyState('Waar heb je zin in?', 'Zoek op titel, acteur, regisseur of genre.'), h('div.chips', { id: 'genres' }))); try { const f = await api('/api/browse/filters'); box.querySelector('#genres')?.replaceChildren(...f.genres.map((g) => h('a.chip', { href: `/genre/${encodeURIComponent(g.name)}` }, g.name))); } catch { /* the field works without */ } return off; }
  if (!old) box.replaceChildren(ghostGrid(12));
  const load = browsePage({ q }), [music, live] = await Promise.all([hasMusic(), hasLive()]);
  const [titles, sound, channels] = await Promise.all([load(0).catch((e) => ({ error: e, items: [], total: 0 })), music && q.length > 1 ? api(`/api/music/search?q=${encodeURIComponent(q)}`).catch(() => null) : null, live && q.length > 1 ? api(`/api/iptv?q=${encodeURIComponent(q)}`).catch(() => null) : null]);
  if (new URLSearchParams(location.search).get('q')?.trim() !== q) return off;   // typed on meanwhile
  const kids = [], group = (title, n, href, ...body) => kids.push(h('section', { style: { marginBottom: '40px' } }, h('div.head', { style: { marginBottom: '12px', alignItems: 'baseline' } }, h('h2.sub-title', title, n ? h('span.muted', { style: { fontWeight: 400 } }, ` ${n}`) : ''), href && h('a.link', { href }, 'Alles')), body));
  let grid = null;
  if (titles.error) kids.push(h('div.wrapper', failure('Zoeken is niet gelukt', titles.error, () => go(location.pathname + location.search, { replace: true }))));
  if (titles.items.length) { grid = pagedGrid(titles, load); group('Films en series', titles.total, null, grid); }
  if (sound && (sound.artists.length || sound.albums.length || sound.tracks.length || sound.playlists.length)) {
    const line = (href, img, name, sub, round) => h('li', h('a.row.grow', { href, style: { gap: '16px' } }, h('div.mart', { className: `mart small${round ? ' round' : ''}` }, img ? pic(img) : icon('note')), h('div.grow', h('b', name), h('small', sub))));
    group('Muziek', '', `/muziek/zoeken?q=${encodeURIComponent(q)}`, h('ul.list.wrapper', sound.artists.slice(0, 2).map((a) => line(`/muziek/artiest/${a.id}`, a.image, a.name, 'Artiest', true)), sound.albums.slice(0, 3).map((a) => line(`/muziek/album/${a.id}`, a.cover, a.title, `Album van ${a.artist}`)), sound.tracks.slice(0, 5).map((t) => line(`/muziek/album/${t.albumId}`, t.cover, t.title, `Nummer van ${t.artist}`))));
  }
  if (channels && channels.channels && channels.channels.length) group('Zenders', channels.channels.length, null, h('ul.channels.wrapper', channels.channels.slice(0, 8).map((c) => channelRow(c, playChannel))));
  if (!kids.length) kids.push(h('div.wrapper', emptyState(`Niets gevonden voor “${q}”`, 'Controleer de spelling of probeer een ander woord.', !state.user.kids && h('a.btn', { href: `/verzoeken?q=${encodeURIComponent(q)}` }, 'Vraag deze titel aan'))));
  box.replaceChildren(h('p.sr', { role: 'status' }, `${plural(titles.total, 'titel', 'titels')} gevonden`), kids);
  return () => { off(); if (grid) grid.stop(); };
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------
const four = (posters) => h('div.art', h('div.four', Array.from({ length: 4 }, (_, i) => (posters[i] ? pic(posters[i]) : h('span')))));
async function newList(titleId) {
  const name = await askDialog({ title: 'Hoe heet de lijst?', label: 'Naam', ok: 'Lijst maken', maxLength: 60, placeholder: 'Voor de feestdagen' });
  if (name === null) return null;
  return act(null, async () => { const r = await api('/api/lists', { method: 'POST', body: { name } }); if (titleId) await api(`/api/lists/${r.id}/items/${titleId}`, { method: 'PUT' }); return { ...r, name }; });
}
export async function listsView() {
  const make = h('button.btn.primary', { onclick: async () => { const r = await newList(); if (r) go(`/lijsten/${r.id}`); } }, icon('plus'), 'Nieuwe lijst');
  const { main, off } = shell('lists', { title: 'Lijsten' }, kinds('lists'), head('Lijsten', 'Bewaar wat je nog wilt zien, en deel lijsten met anderen op deze server.', make), h('div.cards.wrapper', Array.from({ length: 4 }, () => h('div.skel', { style: { aspectRatio: '8/3' } }))));
  const box = main.lastElementChild;
  try {
    const [mine, d] = await Promise.all([api('/api/mylist'), api('/api/lists')]);
    const card = (href, name, sub, posters) => h('a.lcard', { href }, four(posters), h('span.cap', h('b', name), h('span', sub)));
    box.replaceChildren(card('/mijn-lijst', 'Mijn lijst', plural(mine.total, 'titel', 'titels'), mine.items.map((c) => c.poster).filter(Boolean).slice(0, 4)),
      d.lists.map((l) => card(`/lijsten/${l.id}`, l.name, `${plural(l.count, 'titel', 'titels')}, ${l.mine ? (l.shared ? `gedeeld met ${l.shared}` : 'alleen voor jou') : `van ${l.owner}`}`, l.posters)));
    if (!d.lists.length) box.after(h('div.wrapper', { style: { marginTop: '24px' } }, emptyState('Nog geen eigen lijsten', 'Maak er een, of kies bij een film voor Meer en dan Aan een lijst toevoegen.')));
  } catch (e) { box.replaceWith(h('div.wrapper', failure('De lijsten konden niet worden geladen', e, () => go('/lijsten', { replace: true })))); }
  return off;
}

export async function listView({ id }) {
  const { main, off } = shell('lists', { title: 'Lijst' }, head('Lijst'), ghostGrid(6));
  async function draw() {
    let d; try { d = await api(`/api/lists/${id}`); } catch (e) { main.replaceChildren(h('div.wrapper', emptyState('Lijst niet gevonden', e.message, h('a.btn', { href: '/lijsten' }, 'Naar Lijsten')))); return; }
    pageTitle(d.name);
    const put = (c, on) => api(`/api/lists/${id}/items/${c.id}`, { method: on ? 'PUT' : 'DELETE' });
    const takeOff = (c) => h('button.icon-btn.out', { 'aria-label': `${c.title} uit de lijst halen`, title: 'Uit de lijst halen', onclick: (e) => act(e.currentTarget, async () => { await put(c, false); await draw(); toast(`${c.title} is uit de lijst gehaald`, '', { label: 'Ongedaan maken', run: () => act(null, async () => { await put(c, true); await draw(); }) }); }) }, icon('x'));
    const remove = async () => { if (!(await confirmDialog(d.mine ? `Lijst “${d.name}” verwijderen?` : `Lijst “${d.name}” verlaten?`, d.mine ? 'De lijst verdwijnt voor iedereen. De titels zelf blijven staan.' : 'De lijst verdwijnt uit jouw overzicht.', d.mine ? 'Lijst verwijderen' : 'Lijst verlaten'))) return; act(null, async () => { await api(`/api/lists/${id}`, { method: 'DELETE' }); go('/lijsten'); }); };
    const rename = async () => { const name = await askDialog({ title: 'Hoe moet de lijst heten?', label: 'Naam', value: d.name, ok: 'Naam bewaren', maxLength: 60 }); if (name !== null) act(null, async () => { await api(`/api/lists/${id}`, { method: 'PUT', body: { name } }); await draw(); }); };
    const more = h('button.btn.square', { 'aria-label': 'Meer', 'aria-haspopup': 'menu', onclick: () => openMenu(more, [d.mine && { label: 'Naam wijzigen', icon: 'list', onclick: rename }, { label: d.mine ? 'Lijst verwijderen' : 'Lijst verlaten', icon: d.mine ? 'trash' : 'exit', danger: true, onclick: remove }]) }, icon('more'));
    main.replaceChildren(head(d.name, `${plural(d.count, 'titel', 'titels')}, ${d.mine ? 'jouw lijst' : `van ${d.owner}${d.canEdit ? ', je mag bewerken' : ''}`}`, d.mine && h('button.btn', { onclick: () => act(null, () => shareDialog(d, draw)) }, icon('users'), d.shares.length ? `Gedeeld met ${d.shares.length}` : 'Delen'), more),
      d.items.length ? h('div.grid', d.items.map((c) => tile(c, { extra: d.canEdit && takeOff(c) }))) : h('div.wrapper', emptyState('Deze lijst is nog leeg', 'Open een film of serie en kies Meer, dan Aan een lijst toevoegen.')));
  }
  await draw();
  return off;
}
/** Who may see a list or playlist, and who may change it. `save(users)` stores it. */
export async function shareWith({ title, shares, save }) {
  const dir = (await api('/api/users/directory')).users, cur = new Map(shares.map((s) => [s.id, s.edit]));
  const rows = dir.map((u) => { const on = h('input', { type: 'checkbox', checked: cur.has(u.id) }), edit = h('input', { type: 'checkbox', checked: cur.get(u.id) === true, disabled: !cur.has(u.id) }); on.onchange = () => { edit.disabled = !on.checked; if (!on.checked) edit.checked = false; }; return { u, on, edit }; });
  const m = openModal(h('form.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => { await save(rows.filter((r) => r.on.checked).map((r) => ({ id: r.u.id, edit: r.edit.checked }))); toast('Delen is aangepast'); m.close(); }); } },
    h('h2', title), rows.length ? h('ul.list', rows.map((r) => h('li', h('label.check.grow', r.on, h('b', r.u.name)), h('label.check', r.edit, h('span.muted', 'mag bewerken'))))) : h('p.muted', 'Er zijn nog geen andere gebruikers op deze server.'),
    rows.length > 0 && h('div.foot', h('button.btn.primary', 'Delen bewaren'))), { small: true });
}
const shareDialog = (d, after) => shareWith({ title: `Met wie deel je “${d.name}”?`, shares: d.shares, save: async (users) => { await api(`/api/lists/${d.id}/shares`, { method: 'PUT', body: { users } }); after(); } });

export async function addToListDialog(d) {
  const box = h('ul.list');
  async function draw() {
    const mine = (await api(`/api/lists?title=${d.id}`)).lists.filter((l) => l.canEdit);
    box.replaceChildren(...(mine.length ? mine.map((l) => h('li', h('label.check.grow', h('input', { type: 'checkbox', checked: l.has, onchange: (e) => { const on = e.target.checked; act(null, async () => { try { await api(`/api/lists/${l.id}/items/${d.id}`, { method: on ? 'PUT' : 'DELETE' }); } catch (err) { e.target.checked = !on; throw err; } toast(on ? `Toegevoegd aan ${l.name}` : `Uit ${l.name} gehaald`); }); } }),
      h('span', h('b', l.name), h('small', l.mine ? plural(l.count, 'titel', 'titels') : `van ${l.owner}`))))) : [h('li.muted', 'Je hebt nog geen lijsten.')]));
  }
  const m = openModal(h('div.stack', h('h2', 'Aan een lijst toevoegen'), box, h('div.foot', h('button.btn', { onclick: async () => { const r = await newList(d.id); if (r) { toast(`Toegevoegd aan ${r.name}`); draw().catch(() => {}); } } }, icon('plus'), 'Nieuwe lijst'), h('button.btn.primary', { onclick: () => m.close() }, 'Klaar'))), { small: true });
  draw().catch((e) => box.replaceChildren(h('li.err', e.message)));
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------
export async function requestsView(query) {
  const STATUS = { pending: 'De beheerder moet nog beslissen', approved: 'Goedgekeurd, komt eraan', declined: 'Afgewezen', available: 'Staat in de bibliotheek' };
  let kind = 'movie', timer;
  const results = h('div.asks'), mine = h('ul.list');
  const q = h('input.input', { type: 'search', value: (query && query.get('q')) || '', placeholder: 'Titel', 'aria-label': 'Titel van de film of serie', oninput: () => { clearTimeout(timer); timer = setTimeout(search, 350); } });
  const kindSel = select([['movie', 'Films'], ['show', 'Series']], kind, () => { kind = kindSel.value; search(); }, { 'aria-label': 'Soort', className: 'input auto' });
  const { off } = shell('requests', { title: 'Iets aanvragen' }, head('Iets aanvragen', 'Mis je een film of serie? Zoek hem hier op en vraag hem aan. De beheerder beslist.'),
    h('div.wrapper', h('div.row', { style: { maxWidth: '560px' } }, h('div.grow', q), kindSel), results, h('section.section', h('h2', 'Jouw verzoeken'), mine)));
  async function search() {
    const term = q.value.trim();
    if (term.length < 2) { results.replaceChildren(); return; }
    let d; try { d = await api(`/api/requests/search?kind=${kind}&q=${encodeURIComponent(term)}`); } catch (e) { results.replaceChildren(h('p.muted', { role: 'alert' }, e.message)); return; }
    if (q.value.trim() !== term) return;
    const ask = (r) => (e) => act(e.currentTarget, async () => { await api('/api/requests', { method: 'POST', body: { kind: r.kind, title: r.title, year: r.year, imdbId: r.imdbId, tmdbId: r.tmdbId, poster: r.poster, overview: r.overview } }); toast(`${r.title} is aangevraagd`); r.requested = true; search(); list(); });
    results.replaceChildren(...(d.results.length ? d.results.map((r) => h('div', h('div.art', r.poster ? pic(r.poster) : h('span.fallback.title', r.title)), h('b', r.title), h('span.muted', r.year || ''), h('div', r.available ? h('span.badge.ok', 'Al in de bibliotheek') : r.requested ? h('span.badge', 'Aangevraagd') : h('button.btn', { 'aria-label': `${r.title} aanvragen`, onclick: ask(r) }, 'Aanvragen')))) : [h('p.muted', 'Niets gevonden. Probeer de oorspronkelijke titel.')]));
  }
  async function list() {
    const d = await api('/api/requests');
    mine.replaceChildren(...(d.requests.length ? d.requests.map((r) => h('li', h('div.grow', h('b', `${r.title}${r.year ? ` (${r.year})` : ''}`), h('small', `${STATUS[r.status]}${r.note ? `: “${r.note}”` : ''}`)),
      r.status === 'pending' && h('div.acts', h('button.btn', { 'aria-label': `Verzoek voor ${r.title} intrekken`, onclick: (e) => act(e.currentTarget, async () => { await api(`/api/requests/${r.id}`, { method: 'DELETE' }); await list(); }) }, 'Intrekken')))) : [h('li.muted', 'Je hebt nog niets aangevraagd.')]));
  }
  list().catch((e) => mine.replaceChildren(h('li.err', e.message)));
  if (q.value) search(); else if (innerWidth > 900) q.focus({ preventScroll: true });
  return () => { clearTimeout(timer); off(); };
}

// ---------------------------------------------------------------------------
// The year in numbers
// ---------------------------------------------------------------------------
const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const hoursText = (sec) => (sec >= 3600 ? `${(sec / 3600).toFixed(1).replace('.', ',')} uur` : `${Math.round(sec / 60)} min`);
function yearBody(w) {
  if (w.empty) return emptyState(`Nog niets gekeken in ${w.year}`, 'Zodra je kijkt, vult dit overzicht zich vanzelf.');
  const max = Math.max(1, ...w.months), m = w.music && !w.music.empty ? w.music : null;
  const rank = (title, items) => items.length > 0 && h('section', h('h2', title), h('ol', items.map((x, i) => h('li.rank', h('span.num', String(i + 1)), x.poster && h('img', { src: x.poster, alt: '' }), h('div', h('b', x.name), h('small', x.sub))))));
  const share = (title, items) => items.length > 0 && h('section', h('h2', title), items.map((g) => h('div.share-bar', h('span', g.name), h('span.muted.num', `${g.share}%`), h('div.progress', h('i', { style: { transform: `scaleX(${g.share / 100})` } })))));
  return h('div', h('p.total.title.num', hoursText(w.seconds)), h('p.lead', { style: { fontSize: '17px' } }, `gekeken op ${plural(w.days, 'dag', 'dagen')}: ${plural(w.movies, 'film', 'films')} en ${plural(w.shows, 'serie', 'series')}.`,
    w.longestSession && ` De langste avond duurde ${hoursText(w.longestSession.seconds)}, met ${w.longestSession.title} op ${new Date(`${w.longestSession.day}T12:00:00`).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long' })}.`, w.favoriteDay && ` Op ${w.favoriteDay.name} keek je het meest.`),
  h('div.months', { role: 'img', 'aria-label': `Uren per maand: ${w.months.map((s, i) => `${MONTHS[i]} ${hoursText(s)}`).join(', ')}` }, w.months.map((s, i) => h('div', { title: `${MONTHS[i]}: ${hoursText(s)}` }, h('i', { style: { height: `${Math.max(1, (s / max) * 78)}%` } }), h('span', MONTHS[i])))),
  h('div.year-cols', rank('Meest gekeken', w.topTitles.map((t) => ({ name: t.title, poster: t.poster, sub: hoursText(t.seconds) }))), share('Genres', w.topGenres),
    m && h('section', h('h2', 'Muziek'), h('p', `${Math.round(m.seconds / 60)} minuten geluisterd, naar ${plural(m.tracks, 'nummer', 'nummers')} van ${plural(m.artists, 'artiest', 'artiesten')}.`)),
    m && rank('Artiesten', m.topArtists.map((a) => ({ name: a.name, sub: `${Math.round(a.seconds / 60)} min` }))), m && rank('Nummers', m.topTracks.map((t) => ({ name: t.title, sub: `${t.artist}, ${t.plays} keer` }))), m && share('Muziekgenres', m.topGenres)));
}
export async function wrappedView(_, query) {
  const { main, off } = shell('wrapped', { title: 'Jouw jaar' }, head('Jouw jaar'), h('div.wrapper', h('div.skel', { style: { height: '320px' } })));
  async function draw(year) {
    let w; try { w = await api(`/api/wrapped${year ? `?year=${year}` : ''}`); } catch (e) { main.replaceChildren(head('Jouw jaar'), h('div.wrapper', failure('Je jaar kon niet worden geladen', e, () => draw(year)))); return; }
    const years = [...new Set([w.year, ...w.years])].sort((a, b) => b - a), url = w.sharePath ? location.origin + w.sharePath : null;
    const again = (body, text) => (e) => act(e.currentTarget, async () => { await api(...body); if (text) toast(text); await draw(w.year); });
    main.replaceChildren(head(`Jouw ${w.year}`, url ? 'Iedereen met de link kan dit zien, ook zonder account.' : 'Alleen jij ziet dit, tot je het zelf deelt.', years.length > 1 && select(years.map((y) => [y, y]), w.year, (e) => draw(e.target.value), { 'aria-label': 'Jaar', className: 'input auto' }),
      !w.empty && (url ? h('button.btn', { onclick: again([`/api/wrapped/share?year=${w.year}`, { method: 'DELETE' }], 'Niet meer gedeeld') }, 'Stoppen met delen') : h('button.btn', { onclick: again(['/api/wrapped/share', { method: 'POST', body: { year: w.year } }]) }, icon('link'), 'Deellink maken'))),
    h('div.wrapper.year', url && h('div.codebox', h('span.grow', url), h('button.icon-btn', { 'aria-label': 'Link kopiëren', onclick: () => copyText(url, 'Link gekopieerd') }, icon('copy'))), yearBody(w)));
  }
  await draw(query.get('jaar'));
  return off;
}
export async function sharedWrappedView({ token }) {
  let w; try { w = await api(`/api/wrapped/shared/${encodeURIComponent(token)}`); }
  catch (e) { setView(h('main.auth', h('div.auth-in', logo(), h('h1', 'Niet beschikbaar'), h('p', e.message)))); return; }
  pageTitle(`Het jaar van ${w.name}`);
  setView(h('main.view', h('div.wrapper.year', logo(), h('h1.page-title', { style: { marginTop: '32px' } }, `Het jaar van ${w.name}: ${w.year}`), yearBody(w))));
}

export function inviteDialog(code) {
  const url = `${location.origin}/w/${code}`;
  openModal(h('div.stack', h('h2', 'Nodig iemand uit'), h('p.muted', 'Stuur deze link. Wie hem opent kijkt meteen mee: pauzeren, spoelen en afspelen gaat voor iedereen tegelijk.'),
    h('div.codebox', h('span.grow', url), h('button.btn', { autofocus: true, onclick: () => copyText(url, 'Link gekopieerd') }, icon('copy'), 'Kopiëren')),
    h('div.row.wrap', { style: { gap: '24px' } }, window.qrcode ? qrSvg(url) : null, h('div', h('div.muted', 'Code voor de app'), h('div.title.num', { style: { fontSize: '40px' } }, code)))), { small: true });
}
