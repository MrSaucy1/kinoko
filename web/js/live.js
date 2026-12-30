// Live tv: countries, categories, favourites and the channels.
import { api, h, icon, state, act, emptyState, failure, habit, go } from './core.js';
import { playChannel } from './player.js';
import { shell } from './shell.js';

export function channelRow(c, play = playChannel) {
  const letter = () => h('span.ph', c.name[0]);
  const star = h('button.icon-btn.star', { 'aria-label': `${c.name} als favoriet`, 'aria-pressed': String(!!c.favorite), onclick: () => act(star, async () => { const r = await api(`/api/iptv/fav/${c.id}`, { method: c.favorite ? 'DELETE' : 'PUT' }); c.favorite = r.favorite; star.setAttribute('aria-pressed', String(!!c.favorite)); }) }, icon('heart'));
  return h('li', h('button.channel', { onclick: () => play(c) }, c.logo ? h('img', { src: c.logo, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(letter()) }) : letter(), h('span.grow', h('b', c.name), h('small', c.category))), star);
}
export async function liveView() {
  const list = h('div'), cats = h('div'), side = h('div.live-side'), { main, off } = shell('live', { title: 'Live tv' }, h('div.head', h('h1.page-title', 'Live tv')), h('div.live', side, list));
  const ghost = () => h('div.stack.tight', Array.from({ length: 8 }, () => h('div.skel', { style: { height: '60px' } })));
  let current = null;
  async function load(params, key, title) {
    current = key; mark(); list.replaceChildren(ghost());
    let d; try { d = await api(`/api/iptv?${params}`); } catch (e) { if (current === key) list.replaceChildren(failure('De zenders konden niet worden geladen', e, () => load(params, key, title))); return; }
    if (current !== key) return;
    list.replaceChildren(d.channels.length ? h('section', h('h2.sub-title', title, h('span.muted', { style: { fontWeight: 400 } }, ` ${d.channels.length}`)), h('ul.channels', d.channels.map((c) => channelRow(c))))
      : key === 'fav' ? emptyState('Nog geen favorieten', 'Tik op het hart bij een zender, dan staat hij hier.') : emptyState('Geen zenders gevonden', 'Probeer een ander woord.'));
  }
  const mark = () => { for (const b of side.querySelectorAll('button[data-key]')) if (b.dataset.key === current) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); };
  list.append(ghost());
  let d; try { d = await api('/api/iptv'); } catch (e) { list.replaceChildren(failure('Live tv kon niet worden geladen', e, () => go('/live', { replace: true }))); return off; }
  if (!d.enabled) {
    main.replaceChildren(h('div.head', h('h1.page-title', 'Live tv')), h('div.wrapper', emptyState('Er zijn nog geen zenders', state.user.role === 'admin' ? 'Voeg een IPTV-abonnement of een M3U-lijst toe.' : 'De beheerder heeft nog geen zenders toegevoegd.', state.user.role === 'admin' && h('a.btn.primary', { href: '/beheer/zenders' }, 'Zenders toevoegen'))));
    return off;
  }
  // Country → category → channels. Without recognisable countries it stays a flat list.
  const groups = d.groups && d.groups.length ? d.groups : [{ code: '', name: 'Overig', count: 0, categories: d.categories.map((c) => ({ ...c, label: c.name })) }];
  const flat = groups.length === 1, openCat = (g, c) => load(`category=${encodeURIComponent(c.name)}`, `c:${c.name}`, flat ? c.label : `${g.name}, ${c.label}`);
  function showCountries() { cats.replaceChildren(h('h2', 'Landen'), groups.map((g) => h('button', { onclick: () => showCountry(g, true) }, g.code && h('span.cc', g.code), h('span.grow', g.name), h('span.muted', g.count), icon('right')))); }
  function showCountry(g, open) {
    habit.set('live_country', g.code);
    cats.replaceChildren(!flat && h('button', { onclick: () => { showCountries(); cats.querySelector('button').focus(); } }, icon('left'), 'Alle landen'), h('h2', flat ? 'Categorieën' : g.name),
      g.categories.map((c) => h('button', { 'data-key': `c:${c.name}`, onclick: () => openCat(g, c) }, h('span.grow', c.label), h('span.muted', c.count))));
    mark(); if (open && g.categories[0]) openCat(g, g.categories[0]);
  }
  let timer; const search = h('input.input', { type: 'search', placeholder: 'Zender zoeken', 'aria-label': 'Zender zoeken', oninput: () => { clearTimeout(timer); timer = setTimeout(() => { const q = search.value.trim(); if (q.length >= 2) load(`q=${encodeURIComponent(q)}`, `q:${q}`, `Zoeken naar “${q}”`); }, 250); } });
  side.append(search, h('button', { 'data-key': 'fav', onclick: () => load('fav=1', 'fav', 'Favorieten') }, icon('heart'), h('span.grow', 'Favorieten')), cats);
  const saved = habit.get('live_country', null);
  showCountry(groups.find((g) => g.code === saved) || groups[0], !d.favorites);
  if (d.favorites) load('fav=1', 'fav', 'Favorieten');
  return () => { clearTimeout(timer); off(); };
}
