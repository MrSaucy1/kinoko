// Music in the browser, in three parts: the library on the left, the page in the middle and what is playing on the
// right. The player itself (queue, bar, panel) is in musicplayer.js.
import { api, h, icon, state, go, nav, toast, act, openMenu, confirmDialog, askDialog, emptyState, failure, pic, move, calm, habit, pageTitle } from './core.js';
import { shell } from './shell.js';
import { shareWith } from './views.js';
import { lift, land, leave } from './cards.js';
import { tint, LIGHT } from './tint.js';
import { P, bars, heart, markAll, playRound, playTracks, playShuffled, playNext, addToQueue, addToPlaylist, radio, toggle, trackMenu, placeSide, restoreQueue, current } from './musicplayer.js';

const fmt = (s) => { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const long = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} u ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`);
const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;

// ---------------------------------------------------------------------------
// Cards, tiles and tracks
// ---------------------------------------------------------------------------
const loadAlbum = (id) => async () => (await api(`/api/music/albums/${id}`)).items;
const loadPlaylist = (id) => async () => (await api(`/api/music/playlists/${id}`)).items;
const loadLiked = async () => (await api('/api/music/likes?limit=200')).items;
/** One picture, four together, a heart, or a note when there is nothing to show. */
const art = (covers, cls = '') => h(`div.mart${cls}`, covers === 'liked' ? h('span.liked', icon('heart')) : covers.length >= 4 ? h('div.quad', covers.slice(0, 4).map((c) => pic(c))) : covers.length ? pic(covers[0]) : h('span.none', icon('note')));
function item(kind, x) {
  if (kind === 'album') return { key: `album:${x.id}`, id: `album:${x.id}`, href: `/muziek/album/${x.id}`, name: x.title, sub: [x.artist, x.year].filter(Boolean).join(', '), label: `Album, ${x.artist}`, covers: x.cover ? [x.cover] : [], load: loadAlbum(x.id) };
  if (kind === 'artist') return { key: `artist:${x.id}`, id: `artist:${x.id}`, href: `/muziek/artiest/${x.id}`, name: x.name, sub: 'Artiest', label: 'Artiest', covers: x.image ? [x.image] : [], round: true, load: async () => (await api(`/api/music/artists/${x.id}`)).topTracks };
  if (kind === 'playlist') return { key: `playlist:${x.id}`, id: `playlist:${x.id}`, href: `/muziek/playlist/${x.id}`, name: x.name, sub: `${many(x.count, 'nummer', 'nummers')}${x.mine ? '' : `, van ${x.owner}`}`, label: x.mine ? 'Playlist' : `Playlist van ${x.owner}`, covers: x.covers, load: loadPlaylist(x.id) };
  if (kind === 'mix') return { key: `mix:${x.id}`, href: `/muziek/mix/${encodeURIComponent(x.id)}`, name: x.title, sub: [...new Set(x.items.map((t) => t.artist))].slice(0, 3).join(', '), label: 'Elke dag anders', covers: [...new Set(x.items.map((t) => t.cover).filter(Boolean))].slice(0, 4), load: async () => x.items };
  return { key: 'liked', href: '/muziek/leuk', name: 'Gelikete nummers', sub: many(x.count, 'nummer', 'nummers'), label: `Playlist, ${many(x.count, 'nummer', 'nummers')}`, covers: 'liked', load: loadLiked };
}
const onLift = (it) => (e) => { if (it.id && it.covers.length < 4) lift(it.id, e.currentTarget.querySelector('.mart img')); };
const card = (it) => h(`div.mcard${it.round ? '.round' : ''}`, { 'data-id': it.id || '' }, h('a', { href: it.href, title: it.name, onclick: onLift(it) }, art(it.covers), h('span.cap', h('b', it.name), h('span', it.sub))), playRound(it, it.load, '.float'));
const tileOf = (it) => h('div.mtile', { 'data-set': it.key }, h('a', { href: it.href, onclick: onLift(it) }, art(it.covers), h('b', it.name)), bars(), playRound(it, it.load, '.small'));
const row = (title, items, all = null) => items.length > 0 && h('section.mrow', h('header', h('h2', title), all && h('a.link', { href: all, 'aria-label': `Alles van ${title}` }, 'Alles')), h('div.mtrack', items.map(card)));

/** `source`: where the tracks come from. `number`: an album shows numbers where other lists show the cover. */
function trackRow(t, all, i, source, { number = false, extra = null } = {}) {
  const more = h('button.icon-btn', { 'aria-label': `Meer over ${t.title}`, 'aria-haspopup': 'menu', onclick: () => openMenu(more, trackMenu(t, { extra: extra ? extra() : [] })) }, icon('more'));
  const main = h('button.nr-main', { onclick: () => { if (current() && current().id === t.id && (!P.source || P.source.key === source.key)) toggle(); else playTracks(all, i, source); } },
    h('span.lead-cell', number ? h('span.no.num', String(t.trackNo || i + 1)) : t.cover ? h('img', { src: t.cover, alt: '', loading: 'lazy' }) : h('span.no', icon('note')), bars()), h('span.grow', h('b', t.title), h('small', t.explicit && h('span.badge', { title: 'Expliciete tekst' }, 'E'), number ? t.artist : `${t.artist}, ${t.album}`)));
  const li = h('li.nr', { 'data-track': t.id }, main, h('span.dur.num', fmt(t.duration)), heart(t), more);
  li.addEventListener('contextmenu', (e) => { if (e.target.closest('button') !== main) return; e.preventDefault(); more.click(); });
  return li;
}
const trackList = (tracks, source, o) => h('ul.nrs', tracks.map((t, i) => trackRow(t, tracks, i, source, typeof o === 'function' ? o(t, i) : o)));

// ---------------------------------------------------------------------------
// The library on the left (and as a page of its own on a small screen)
// ---------------------------------------------------------------------------
const FILTERS = [['all', 'Alles'], ['playlists', 'Playlists'], ['albums', 'Albums'], ['artists', 'Artiesten']];
const SOON = new Set();
document.addEventListener('kinoko:library', () => { for (const f of SOON) f(); });
function library() {
  let filter = habit.get('music_filter', 'all'), sort = habit.get('music_sort', 'recent'), grid = habit.get('music_grid') === '1', turn = 0;
  const list = h('ul.lib'), scroll = h('div.lib-scroll', list), chips = h('div.chips', { role: 'group', 'aria-label': 'Bibliotheek filteren' }), sortBtn = h('button.btn.quiet', { onclick: () => { sort = sort === 'recent' ? 'name' : 'recent'; habit.set('music_sort', sort); draw(); } }), gridBtn = h('button.icon-btn', { onclick: () => { grid = !grid; habit.set('music_grid', grid ? '1' : ''); flip(); } });
  const make = h('button.icon-btn', { 'aria-label': 'Nieuwe playlist', title: 'Nieuwe playlist', onclick: newPlaylist }, icon('plus'));
  const box = h('div.library', h('header', h('h2', 'Bibliotheek'), make), chips, h('div.lib-bar', sortBtn, gridBtn), scroll);
  const byName = new Intl.Collator('nl', { numeric: true }).compare;
  const line = (it) => h('li', { 'data-set': it.key, 'data-key': it.key }, h(`a${it.round ? '.round' : ''}`, { href: it.href, title: it.name, onclick: onLift(it) }, art(it.covers), h('span.grow', h('b', it.name), h('small', it.label)), bars()));
  function heads() {
    chips.replaceChildren(FILTERS.map(([id, label]) => h('button.chip', { 'aria-pressed': String(id === filter), onclick: () => { filter = id; habit.set('music_filter', id); draw(); } }, label)));
    sortBtn.replaceChildren(icon('sort'), sort === 'recent' ? 'Recent' : 'Naam'); sortBtn.setAttribute('aria-label', `Volgorde: ${sort === 'recent' ? 'recent' : 'naam'}`);
    gridBtn.replaceChildren(icon(grid ? 'list' : 'grid')); gridBtn.setAttribute('aria-label', grid ? 'Als lijst tonen' : 'Als raster tonen'); list.classList.toggle('as-grid', grid);
  }
  /** From list to grid: every cover slides to its new place. */
  function flip() {
    const seen = [...list.children].filter((x) => { const r = x.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).slice(0, 40), from = seen.map((x) => x.querySelector('.mart').getBoundingClientRect());
    heads(); if (calm()) return;
    seen.forEach((x, i) => { const m = x.querySelector('.mart'), to = m.getBoundingClientRect(); if (!to.width) return; move(m, [{ transformOrigin: '0 0', transform: `translate(${from[i].left - to.left}px, ${from[i].top - to.top}px) scale(${from[i].width / to.width})` }, { transformOrigin: '0 0', transform: 'none' }], 300, 'soft-spring'); move(x.querySelector('.grow'), [{ opacity: 0 }, { opacity: 1 }], 220, 'linear', { delay: 60, fill: 'backwards' }); });
  }
  async function draw() {
    const mine = ++turn; heads();
    try {
      const need = (f) => filter === 'all' || filter === f, by = sort === 'recent' ? 'recent' : 'title';
      const [pl, al, ar, lk] = await Promise.all([need('playlists') ? api('/api/music/playlists') : null, need('albums') ? api(`/api/music/albums?sort=${by}&limit=${filter === 'all' ? 50 : 200}`) : null, filter === 'artists' ? api('/api/music/artists?limit=200') : null, need('playlists') ? api('/api/music/likes?limit=1') : null]);
      if (mine !== turn) return;
      let rows = [...(pl ? pl.items.map((x) => item('playlist', x)) : []), ...(al ? al.items.map((x) => item('album', x)) : []), ...(ar ? ar.items.map((x) => item('artist', x)) : [])]; if (sort === 'name') rows.sort((a, b) => byName(a.name, b.name));
      if (lk) rows = [item('liked', { count: lk.total }), ...rows];
      const y = scroll.scrollTop, all = { all: '/muziek/albums', albums: '/muziek/albums', artists: '/muziek/artiesten' }[filter], more = (al && al.total > al.items.length) || (ar && ar.total > ar.items.length);
      list.replaceChildren(...rows.map(line)); scroll.querySelector('.lib-more')?.remove(); if (more) scroll.append(h('div.lib-more', h('a.btn.quiet', { href: all }, filter === 'artists' ? 'Alle artiesten' : 'Alle albums')));
      scroll.scrollTop = y; markAll(box); markPlace(box);
    } catch (e) { if (mine === turn) list.replaceChildren(h('li', failure('De bibliotheek kon niet worden geladen', e, draw))); }
  }
  SOON.add(draw); draw(); box.stop = () => SOON.delete(draw); return box;
}
async function newPlaylist() { const name = await askDialog({ title: 'Hoe heet de playlist?', label: 'Naam', ok: 'Playlist maken', maxLength: 80, placeholder: 'Onderweg' }); if (name === null) return; act(null, async () => { const r = await api('/api/music/playlists', { method: 'POST', body: { name } }); document.dispatchEvent(new Event('kinoko:library')); go(`/muziek/playlist/${r.id}`); }); }

// ---------------------------------------------------------------------------
// The frame of the three parts; it stays while the page in the middle changes
// ---------------------------------------------------------------------------
let frame = null; const heights = new Map();
function markPlace(root) { for (const a of root.querySelectorAll('.lib a, .m-top a, .m-tabs a')) { const on = a.getAttribute('href') === location.pathname; if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); } }
function enter(title) {
  if (!frame || !frame.root.isConnected || frame.user !== state.user.id) {
    if (frame) frame.lib.stop();
    const links = () => [h('a', { href: '/muziek' }, icon('home'), 'Home'), h('a', { href: '/muziek/zoeken' }, icon('search'), 'Zoeken')], lib = library(), mid = h('div.m-mid');
    const root = h('div.music', h('div.m-left', h('nav.m-top', { 'aria-label': 'Muziek' }, links()), lib), h('div.m-page', h('nav.m-tabs', { 'aria-label': 'Muziek' }, links(), h('a', { href: '/muziek/bibliotheek' }, icon('list'), 'Bibliotheek')), mid));
    const { main, off } = shell('music', { title, bleed: true }, root); main.classList.add('music-main');
    frame = { root, lib, mid, off, user: state.user.id };
  } else pageTitle(title);
  document.body.classList.add('music-page'); placeSide(); markPlace(frame.root);
  const page = h('div.m-scroll', { tabIndex: -1 }); frame.mid.replaceChildren(page); return page;
}
const greeting = () => { const u = new Date().getHours(); return u < 6 ? 'Goedenacht' : u < 12 ? 'Goedemorgen' : u < 18 ? 'Goedemiddag' : 'Goedenavond'; };
const ghosts = () => h('div', h('div.m-head', h('div.skel', { style: { width: '220px', height: '34px' } })), h('div.mgrid', Array.from({ length: 10 }, () => h('div.mcard', h('div.skel', { style: { aspectRatio: '1' } })))));

/** A list that loads the next page when you scroll near its end. */
function paged(page, box, load, draw) {
  let offset = 0, busy = false, done = false;
  const more = async () => {
    if (busy || done || !box.isConnected) return; busy = true;
    try { const d = await load(offset); offset += d.items.length; box.append(...d.items.map(draw)); done = !d.items.length || offset >= d.total; if (!offset) box.replaceWith(emptyState('Hier staat nog niets', '')); markAll(box); }
    catch (e) { done = true; box.after(h('div.more', h('button.btn', { onclick: (ev) => { ev.currentTarget.parentElement.remove(); done = false; more(); } }, 'Meer laden'))); toast(e.message, 'bad'); }
    busy = false; if (!done && box.getBoundingClientRect().bottom < innerHeight + 700) more();
  };
  page.addEventListener('scroll', () => { if (box.getBoundingClientRect().bottom < innerHeight + 700) more(); }, { passive: true });
  return more();
}

/** The page of an album, playlist, artist or mix: cover, tone, one purple button and the tracks. */
function collection(page, { it, kind, title, meta, cover, round = false, tracks, number = false, menu = [], rows = null, under = [], lead = null }) {
  const source = { key: it.key, name: title, href: it.href }, art1 = art(cover, round ? '.round' : ''), play = playRound({ key: it.key, name: title }, async () => tracks);
  const more = h('button.icon-btn', { 'aria-label': 'Meer', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => openMenu(more, menu) }, icon('more')), tone = h('div.m-tone');
  const barTitle = h('b', title), top = h('div.m-bar', h('button.icon-btn', { 'aria-label': 'Terug', onclick: () => (history.length > 1 ? history.back() : go('/muziek')) }, icon('back')), barTitle);
  const names = h('div', h(`h1.title${title.length > 22 ? '.longer' : ''}`, title), h('p.meta', meta), lead && h('p.m-lead', lead)), list = rows || trackList(tracks, source, { number });
  page.replaceChildren(tone, top, h('div.m-cover', art1, names), h('div.m-acts', tracks.length > 0 && play, tracks.length > 1 && h('button.icon-btn', { 'aria-label': 'Door elkaar afspelen', title: 'Door elkaar afspelen', onclick: () => playShuffled(tracks, source) }, icon('shuffle')), menu.length > 0 && more), list, under);
  const first = cover === 'liked' ? null : cover[0], paint = (c) => { page.style.setProperty('--tone', c); move(tone, [{ opacity: 0 }, { opacity: 1 }], 400, 'linear'); }; if (cover === 'liked') paint('var(--violet-tint)'); else tint(first, LIGHT.album).then((c) => paint(c || 'var(--surface-2)'));
  const onScroll = () => top.classList.toggle('solid', page.scrollTop > 190); page.addEventListener('scroll', onScroll, { passive: true }); onScroll();
  if (it.id && cover.length < 4) requestAnimationFrame(() => land(it.id, art1)); [...list.children].slice(0, 12).forEach((x, i) => move(x, [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }], 220, 'ease', { delay: 60 + i * 20, fill: 'backwards' }));
  page.bye = () => { if (it.id && cover.length < 4) leave(it.id, art1.querySelector('img')); };
}
const setMenu = (tracks, name, what) => [{ label: 'Speel hierna', icon: 'next', onclick: () => playNext(tracks) }, { label: 'Aan wachtrij toevoegen', icon: 'list', onclick: () => addToQueue(tracks) }, { label: 'Aan playlist toevoegen', icon: 'plus', onclick: () => addToPlaylist(tracks, name) }, what && { label: 'Start radio', icon: 'radio', onclick: () => radio(what, name) }];

// ---------------------------------------------------------------------------
// The pages
// ---------------------------------------------------------------------------
async function homePage(page) {
  const d = await api('/api/music/home');
  if (d.empty) { page.replaceChildren(h('div.m-head', h('h1.page-title', 'Muziek')), h('div.m-pad', emptyState('Hier komt je muziek', state.user.role === 'admin' ? 'Voeg een map met muziek toe. Kinoko zoekt de hoezen er zelf bij.' : 'De beheerder heeft nog geen muziek toegevoegd.', state.user.role === 'admin' && h('a.btn.primary', { href: '/beheer/mappen' }, 'Map toevoegen')))); return; }
  const of = (id) => (d.rows.find((r) => r.id === id) || { items: [] }).items, mixes = d.rows.filter((r) => r.id.startsWith('mix:')), played = of('recent-played'), top = of('top'), lists = of('playlists');
  const once = (list, key, make) => { const seen = new Set(); return list.filter((t) => !seen.has(t[key]) && seen.add(t[key])).map(make); };
  const albumOf = (t) => item('album', { id: t.albumId, title: t.album, artist: t.artist, year: t.year, cover: t.cover }), recent = once(played, 'albumId', albumOf), again = d.rows.find((r) => r.id === 'rediscover');
  const often = once(top, 'artistId', (t) => ({ ...item('artist', { id: t.artistId, name: t.artist }), covers: t.cover ? [t.cover] : [] })).slice(0, 12);
  const tiles = [d.liked > 0 && item('liked', { count: d.liked }), ...lists.slice(0, 2).map((x) => item('playlist', x)), ...recent.slice(0, 2), mixes[0] && item('mix', mixes[0])].filter(Boolean);
  for (const x of of('new')) { if (tiles.length >= 6) break; const it = item('album', x); if (!tiles.some((y) => y.key === it.key)) tiles.push(it); }
  const parts = { playlists: [row('Dagmixen', mixes.map((x) => item('mix', x))), row('Jouw playlists', lists.map((x) => item('playlist', x)), '/muziek/playlists'), again && row('Opnieuw ontdekken', [item('mix', again)])], albums: [row('Recent gespeeld', recent), row('Recent toegevoegd', of('new').map((x) => item('album', x)), '/muziek/albums')], artists: [row('Artiesten die je vaak draait', often, '/muziek/artiesten')] };
  const body = h('div'), chips = h('div.chips.m-pad', { role: 'group', 'aria-label': 'Tonen' }); let filter = 'all';
  function draw() {
    chips.replaceChildren(FILTERS.map(([id, label]) => h('button.chip', { 'aria-pressed': String(id === filter), onclick: () => { filter = id; draw(); chips.querySelector('[aria-pressed=true]').focus(); } }, label)));
    const all = filter === 'all', links = h('div.chips.m-pad', { style: { marginTop: '32px' } }, h('a.chip', { href: '/muziek/albums' }, 'Alle albums'), h('a.chip', { href: '/muziek/artiesten' }, 'Alle artiesten'), h('a.chip', { href: '/muziek/nummers' }, 'Alle nummers'), h('a.chip', { href: '/muziek/playlists' }, 'Alle playlists'));
    body.replaceChildren(all && h('div.mtiles', tiles.map(tileOf)), all ? [parts.playlists[0], parts.albums[0], parts.playlists[1], parts.albums[1], parts.artists[0], top.length > 0 && h('section.mrow', h('header', h('h2', 'Veel gedraaid'), h('a.link', { href: '/muziek/mix/top', 'aria-label': 'Alles van Veel gedraaid' }, 'Alles')), trackList(top.slice(0, 6), { key: 'mix:top', name: 'Veel gedraaid' })), parts.playlists[2]] : parts[filter], links);
    markAll(body);
  }
  draw(); page.replaceChildren(h('div.m-head', h('h1.page-title', greeting())), chips, body);
}
async function searchPage(page, query) {
  const q = query.get('q') || '', input = h('input', { type: 'search', value: q, placeholder: 'Artiest, album of nummer', 'aria-label': 'Zoeken in muziek', autocomplete: 'off' }), box = h('div'); let timer, turn = 0;
  page.replaceChildren(h('div.m-head', h('h1.page-title', 'Zoeken')), h('label.m-find', icon('search'), input), box);
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { const v = input.value.trim(); history.replaceState(history.state, '', `/muziek/zoeken${v ? `?q=${encodeURIComponent(v)}` : ''}`); find(v); }, 200); });
  async function find(v) {
    const mine = ++turn; if (v.length < 2) { genres(mine); return; }
    let d; try { d = await api(`/api/music/search?q=${encodeURIComponent(v)}`); } catch (e) { box.replaceChildren(h('div.m-pad', failure('Zoeken is niet gelukt', e, () => find(v)))); return; }
    if (mine !== turn) return;
    if (!d.artists.length && !d.albums.length && !d.tracks.length && !d.playlists.length) { box.replaceChildren(h('div.m-pad', emptyState('Niets gevonden', 'Een typfout is geen probleem, een ander woord helpt vaak.'))); return; }
    box.replaceChildren(row('Beste resultaten', [...d.artists.slice(0, 2).map((x) => item('artist', x)), ...d.albums.slice(0, 2).map((x) => item('album', x)), ...d.playlists.slice(0, 1).map((x) => item('playlist', x))].slice(0, 4)) || '', d.tracks.length > 0 && h('section.mrow', h('header', h('h2', 'Nummers')), trackList(d.tracks, { key: `search:${v}`, name: `Zoeken: ${v}` })),
      row('Artiesten', d.artists.map((x) => item('artist', x))), row('Albums', d.albums.map((x) => item('album', x))), row('Playlists', d.playlists.map((x) => item('playlist', x)))); markAll(box);
  }
  async function genres(mine) {
    let g; try { g = (await api('/api/music/genres')).items; } catch { return; } if (mine !== turn) return;
    const tiles = g.slice(0, 40).map((x) => h('a.genre', { href: `/muziek/genre/${x.id}` }, h('b', x.name))); box.replaceChildren(h('section.mrow', h('header', h('h2', 'Genres')), h('div.genres', tiles)));
    // A cover and its tone per genre; they come in one by one and nothing waits for them.
    for (const [i, x] of g.slice(0, 24).entries()) { if (!box.isConnected || mine !== turn) return; try { const a = (await api(`/api/music/albums?genre=${x.id}&sort=recent&limit=8`)).items.filter((y) => y.cover), c = a[i % Math.max(1, a.length)]; if (c) { tiles[i].append(pic(c.cover)); tint(c.cover, LIGHT.field).then((t) => { if (t) tiles[i].style.background = t; }); } } catch { /* stays plain */ } }
  }
  await find(q.trim()); if (innerWidth > 900 || !q) input.focus({ preventScroll: true });
}
const TITLES = { albums: 'Albums', artiesten: 'Artiesten', playlists: 'Playlists', nummers: 'Nummers', leuk: 'Gelikete nummers', zoeken: 'Zoeken', bibliotheek: 'Bibliotheek' };

async function draw(page, section, id, query) {
  if (section === '') return homePage(page);
  if (section === 'zoeken') return searchPage(page, query);
  if (section === 'bibliotheek') { const lib = library(); page.classList.add('lib-page'); page.replaceChildren(h('h1.sr', 'Bibliotheek'), lib); page.bye = lib.stop; return undefined; }
  if (section === 'albums' || section === 'artiesten') {
    const albums = section === 'albums', grid = h('div.mgrid'), sort = query.get('sort') || 'title';
    const order = albums && h('select.input.auto', { 'aria-label': 'Sorteren', onchange: (e) => go(`/muziek/albums?sort=${e.target.value}`, { replace: true }) }, [['title', 'Titel'], ['artist', 'Artiest'], ['year', 'Jaar'], ['recent', 'Nieuw toegevoegd']].map(([v, l]) => h('option', { value: v, selected: v === sort }, l)));
    page.replaceChildren(h('div.m-head', h('h1.page-title', TITLES[section]), order), grid);
    return paged(page, grid, (o) => api(albums ? `/api/music/albums?sort=${encodeURIComponent(sort)}&limit=60&offset=${o}` : `/api/music/artists?limit=60&offset=${o}`), (x) => card(item(albums ? 'album' : 'artist', x)));
  }
  if (section === 'nummers') {
    const list = h('ul.nrs'), all = [], source = { key: 'tracks', name: 'Alle nummers' }; page.replaceChildren(h('div.m-head', h('h1.page-title', 'Nummers')), list);
    return paged(page, list, async (o) => { const d = await api(`/api/music/tracks?limit=100&offset=${o}`); all.push(...d.items); return d; }, (t) => trackRow(t, all, all.indexOf(t), source));
  }
  if (section === 'playlists') {
    const d = await api('/api/music/playlists');
    page.replaceChildren(h('div.m-head', h('h1.page-title', 'Playlists'), h('button.btn.primary', { onclick: newPlaylist }, icon('plus'), 'Nieuwe playlist')), d.items.length ? h('div.mgrid', d.items.map((x) => card(item('playlist', x)))) : h('div.m-pad', emptyState('Nog geen playlists', 'Maak er een, of kies bij een nummer voor Meer en dan Aan playlist toevoegen.')));
    return undefined;
  }
  if (section === 'leuk') {
    const d = await api('/api/music/likes?limit=200'), all = d.items, it = item('liked', { count: d.total }), source = { key: 'liked', name: it.name }, list = h('ul.nrs', all.map((t, i) => trackRow(t, all, i, source)));
    if (!all.length) { page.replaceChildren(h('div.m-head', h('h1.page-title', it.name)), h('div.m-pad', emptyState('Nog geen nummers', 'Tik op het hart bij een nummer, dan staat het hier.'))); return undefined; }
    collection(page, { it, title: it.name, meta: it.sub, cover: 'liked', tracks: all, rows: list, menu: setMenu(all, it.name) });
    let busy = false; page.addEventListener('scroll', async () => { if (busy || all.length >= d.total || list.getBoundingClientRect().bottom > innerHeight + 700) return; busy = true; try { const m = await api(`/api/music/likes?limit=200&offset=${all.length}`), at = all.length; all.push(...m.items); list.append(m.items.map((t, i) => trackRow(t, all, at + i, source))); markAll(list); if (!m.items.length) d.total = all.length; } catch { /* the next scroll tries again */ } busy = false; }, { passive: true });
    return undefined;
  }
  if (section === 'album') {
    const a = await api(`/api/music/albums/${id}`), it = item('album', a); pageTitle(a.title);
    const rest = await api(`/api/music/artists/${a.artistId}`).then((x) => x.albums.filter((y) => y.id !== a.id), () => []);
    collection(page, { it, title: a.title, meta: [h('a', { href: `/muziek/artiest/${a.artistId}` }, `Album van ${a.artist}`), `${a.year ? `, ${a.year}` : ''}. ${many(a.items.length, 'nummer', 'nummers')}, ${long(a.duration)}`], cover: it.covers, tracks: a.items, number: true, menu: [...setMenu(a.items, a.title, `album=${a.id}`), { label: 'Naar artiest', icon: 'users', href: `/muziek/artiest/${a.artistId}` }], under: [a.genres.length > 0 && h('div.chips.m-pad', { style: { marginTop: '24px' } }, a.genres.map((g) => h('a.chip', { href: `/muziek/genre/${g.id}` }, g.name))), row(`Meer van ${a.artist}`, rest.map((x) => item('album', x)))] });
    return undefined;
  }
  if (section === 'artiest') {
    const a = await api(`/api/music/artists/${id}`), it = item('artist', a), cover = it.covers.length ? it.covers : a.albums.map((x) => x.cover).filter(Boolean).slice(0, 1); pageTitle(a.name);
    collection(page, { it, title: a.name, meta: many(a.albums.length, 'album', 'albums'), lead: a.bio, cover, round: true, tracks: a.topTracks, menu: setMenu(a.topTracks, a.name, `artist=${a.id}`), under: [row('Albums', a.albums.map((x) => item('album', x)))] });
    return undefined;
  }
  if (section === 'genre') {
    const g = await api(`/api/music/genres/${id}?limit=200`), key = `genre:${id}`, covers = [...new Set(g.items.map((t) => t.cover).filter(Boolean))].slice(0, 4); pageTitle(g.name);
    collection(page, { it: { key, href: location.pathname }, title: g.name, meta: `Genre, ${many(g.items.length, 'nummer', 'nummers')}`, cover: covers, tracks: g.items, menu: setMenu(g.items, g.name) }); return undefined;
  }
  if (section === 'mix') {
    const d = await api('/api/music/home'), r = d.rows.find((x) => x.id === id && x.kind === 'tracks'); if (!r) throw new Error('Deze mix is er vandaag niet meer. Morgen staat er een nieuwe.');
    const it = item('mix', r); pageTitle(r.title); collection(page, { it, title: r.title, meta: `${id.startsWith('mix:') ? 'Elke dag anders, ' : ''}${many(r.items.length, 'nummer', 'nummers')}`, cover: it.covers, tracks: r.items, menu: setMenu(r.items, r.title, `track=${r.items.slice(0, 5).map((t) => t.id).join(',')}`) }); return undefined;
  }
  if (section === 'playlist') return playlistPage(page, id);
  throw new Error('Deze pagina bestaat niet.');
}
async function playlistPage(page, id) {
  const p = await api(`/api/music/playlists/${id}`), it = item('playlist', p), again = async () => { const y = page.scrollTop; await playlistPage(page, id); markAll(page); page.scrollTop = y; document.dispatchEvent(new Event('kinoko:library')); }; pageTitle(p.name);
  const order = (from, to) => { if (to < 0 || to >= p.items.length || from === to) return; const ids = p.items.map((x) => x.itemId); ids.splice(to, 0, ids.splice(from, 1)[0]); act(null, async () => { await api(`/api/music/playlists/${id}/order`, { method: 'PUT', body: { itemIds: ids } }); await again(); }); };
  const takeOut = (t) => act(null, async () => { await api(`/api/music/playlists/${id}/items/${t.itemId}`, { method: 'DELETE' }); await again(); toast(`${t.title} is uit de playlist gehaald`); });
  const extra = (t, i) => () => (p.canEdit ? ['-', i > 0 && { label: 'Omhoog', icon: 'up', onclick: () => order(i, i - 1) }, i < p.items.length - 1 && { label: 'Omlaag', icon: 'down', onclick: () => order(i, i + 1) }, { label: 'Uit deze playlist halen', icon: 'x', danger: true, onclick: () => takeOut(t) }] : []);
  const list = trackList(p.items, { key: it.key, name: p.name, href: it.href }, (t, i) => ({ extra: extra(t, i) }));
  if (p.canEdit) [...list.children].forEach((r, i) => { r.draggable = true; r.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', String(i)); r.classList.add('dragged'); }); r.addEventListener('dragend', () => r.classList.remove('dragged')); r.addEventListener('dragover', (e) => { e.preventDefault(); r.classList.add('drop'); }); r.addEventListener('dragleave', () => r.classList.remove('drop')); r.addEventListener('drop', (e) => { e.preventDefault(); r.classList.remove('drop'); const from = Number(e.dataTransfer.getData('text/plain')); if (!Number.isNaN(from)) order(from, i); }); });
  const rename = async () => { const name = await askDialog({ title: 'Hoe moet de playlist heten?', label: 'Naam', value: p.name, ok: 'Naam bewaren', maxLength: 80 }); if (name !== null) act(null, async () => { await api(`/api/music/playlists/${id}`, { method: 'PUT', body: { name } }); await again(); }); };
  const share = () => act(null, () => shareWith({ title: `Met wie deel je “${p.name}”?`, shares: p.shares, save: async (users) => { await api(`/api/music/playlists/${id}/shares`, { method: 'PUT', body: { users } }); await again(); } }));
  const remove = async () => { if (await confirmDialog(p.mine ? `Playlist “${p.name}” verwijderen?` : `Playlist “${p.name}” verlaten?`, p.mine ? 'De playlist verdwijnt voor iedereen. De nummers zelf blijven staan.' : 'De playlist verdwijnt uit jouw overzicht.', p.mine ? 'Playlist verwijderen' : 'Playlist verlaten')) act(null, async () => { await api(`/api/music/playlists/${id}`, { method: 'DELETE' }); document.dispatchEvent(new Event('kinoko:library')); go('/muziek/playlists'); }); };
  collection(page, { it, title: p.name, meta: `${it.label}, ${many(p.count, 'nummer', 'nummers')}, ${long(p.duration)}${p.shares && p.shares.length ? `. Gedeeld met ${p.shares.length}` : ''}`, cover: p.covers, tracks: p.items, rows: p.items.length ? list : h('div.m-pad', emptyState('Deze playlist is nog leeg', 'Kies bij een nummer voor Meer en dan Aan playlist toevoegen.')),
    menu: [...(p.items.length ? setMenu(p.items, p.name, `track=${p.items.slice(0, 5).map((t) => t.id).join(',')}`) : []), p.items.length > 0 && '-', p.mine && { label: 'Delen', icon: 'users', onclick: share }, p.mine && { label: 'Naam wijzigen', icon: 'list', onclick: rename }, { label: p.mine ? 'Playlist verwijderen' : 'Playlist verlaten', icon: p.mine ? 'trash' : 'exit', danger: true, onclick: remove }] });
}

export async function musicView({ section = '', id = null } = {}, query = new URLSearchParams()) {
  const how = nav.how, key = nav.key, page = enter(TITLES[section] || 'Muziek'); page.append(ghosts());
  const away = () => { heights.set(key, page.scrollTop); if (page.bye) page.bye(); if (!location.pathname.startsWith('/muziek')) { document.body.classList.remove('music-page'); placeSide(); } };
  try { await draw(page, section, id, query); } catch (e) { page.replaceChildren(h('div.m-head', h('h1.page-title', TITLES[section] || 'Muziek')), h('div.m-pad', e.status === 404 ? emptyState('Dit is er niet (meer)', e.message, h('a.btn', { href: '/muziek' }, 'Naar muziek')) : failure('Dit kon niet worden geladen', e, () => go(location.pathname + location.search, { replace: true })))); }
  markAll(page); if (how === 'pop') page.scrollTop = heights.get(key) || 0;
  restoreQueue();
  return away;
}
// The space bar plays and pauses on the music pages, unless something else wants it.
document.addEventListener('keydown', (e) => { if (e.key === ' ' && e.target === document.body && document.body.classList.contains('music-page') && P.audio) { e.preventDefault(); toggle(); } });
