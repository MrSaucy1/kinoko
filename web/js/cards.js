// Posters, rows and grids, and the poster that grows into a film page.
import { api, h, icon, go, nav, pic, move, calm, fmtRuntime, fmtLeft, toast } from './core.js';
import { startPlayback } from './player.js';

/** Cards that were on screen: a film page can show its title and poster at once and fetch the rest. */
export const seenCards = new Map();
export const facts = (c) => [c.year, c.runtime ? fmtRuntime(c.runtime) : null].filter(Boolean);
const leftOf = (r) => fmtLeft(r.duration - r.position);

/** `extra` is one more control on the card, such as taking it off a list. */
export function tile(c, { wide = false, extra = null } = {}) {
  if (c.kind === 'collection') {
    return h('a.tile.collection', { href: `/collectie/${c.id}`, title: c.title }, h('div.art', c.posters.length > 1 ? h('div.group', c.posters.map((p) => pic(p))) : pic(c.backdrop || c.posters[0])), h('span.cap', h('b', c.title), h('span', `${c.count} films`)));
  }
  seenCards.set(c.id, c);
  const r = c.resume, away = c.available === false, art = wide ? (c.backdrop || c.poster) : (c.poster || c.backdrop), href = `/titel/${c.id}`;
  const picture = h('div.art', !art && h('span.fallback.title', c.title), art && pic(art), away && h('span.badge.away', 'Niet beschikbaar'),
    r && !away && h('span.go', icon('play')), r && r.duration > 0 && r.position > 0 && h('div.progress', h('i', { style: { transform: `scaleX(${Math.min(1, r.position / r.duration)})` } })));
  const cls = `${wide ? '.wide' : ''}${away ? '.unavailable' : ''}`;
  if (r && !away) {
    const where = r.episodeId ? `S${r.season} A${r.episode}` : '', left = r.position > 0 ? leftOf(r) : '', sub = [where, left].filter(Boolean).join(', ');
    // The picture goes on where you were; the name leads to the page.
    const el = h(`div.tile${cls}`, { 'data-id': c.id }, h('button.art-hit', { 'aria-label': `Verder kijken: ${c.title}${where ? `, ${where}` : ''}`, onclick: () => startPlayback({ titleId: c.id, episodeId: r.episodeId || 0, resume: r.position }) }, picture),
      h('a.cap', { href, title: c.title }, h('b', c.title), h('span', sub ? sub[0].toUpperCase() + sub.slice(1) : c.year || '')));
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); go(href); });
    return el;
  }
  const link = h('a', { href, title: c.title, onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; lift(c.id, picture.querySelector('img')); } }, picture, h('span.cap', h('b', c.title), h('span', [c.year, c.genres && c.genres[0]].filter(Boolean).join(', '))));
  link.className = extra ? 'art-hit' : `tile${cls.replaceAll('.', ' ')}`;
  if (!extra) { link.dataset.id = c.id; return link; }
  return h(`div.tile${cls}`, { 'data-id': c.id }, link, extra);
}

/** Where "Alles" leads for the rows the server makes. */
const allOf = (row, kind) => (row.genre ? `/genre/${encodeURIComponent(row.genre)}` : { recent: `/${kind === 'movie' ? 'films' : kind === 'show' ? 'series' : 'bladeren'}?sort=recent`, mylist: '/mijn-lijst', top: '/bladeren?sort=rating', collections: '/collecties' }[row.id] || null);
const cameIn = new Set();
export function shelf(row, { all = allOf(row) } = {}) {
  const track = h('div.track', row.items.map((c) => tile(c, { wide: row.style === 'wide' })));
  const by = (d) => track.scrollBy({ left: d * track.clientWidth * 0.85, behavior: calm() ? 'auto' : 'smooth' });
  const l = h('button.arrow.l', { 'aria-label': `${row.title}: terug`, tabIndex: -1, onclick: () => by(-1) }, icon('left')), r = h('button.arrow.r', { 'aria-label': `${row.title}: verder`, tabIndex: -1, onclick: () => by(1) }, icon('right'));
  const sync = () => { l.disabled = track.scrollLeft < 8; r.disabled = track.scrollLeft + track.clientWidth > track.scrollWidth - 8; };
  track.addEventListener('scroll', sync, { passive: true });
  const el = h('section.shelf', { 'data-row': row.id || row.title }, h('header', h('h2', row.title), all && h('a', { href: all, 'aria-label': `Alles van ${row.title}` }, 'Alles')), h('div.run', l, track, r));
  new ResizeObserver(sync).observe(track);
  arrive(track, `row:${row.id || row.title}`);
  return el;
}
/** The first time a row comes into view its cards come up one after the other. */
function arrive(track, key) {
  if (cameIn.has(key) || calm() || !('IntersectionObserver' in window)) { cameIn.add(key); return; }
  const see = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    see.disconnect(); if (cameIn.has(key)) return; cameIn.add(key);
    [...track.children].slice(0, 9).forEach((c, i) => move(c, [{ opacity: 0, transform: 'translateY(18px)' }, { opacity: 1, transform: 'none' }], 280, 'ease', { delay: i * 28, fill: 'backwards' }));
  }, { threshold: 0.1 });
  see.observe(track);
}

export const ghostRow = () => h('section.shelf', h('header', h('div.skel', { style: { width: '180px', height: '22px' } })), h('div.track', Array.from({ length: 8 }, () => h('div.tile', h('div.skel', { style: { aspectRatio: '2/3' } })))));
export const ghostGrid = (n = 18) => h('div.grid', { 'aria-hidden': 'true' }, Array.from({ length: n }, () => h('div.tile', h('div.skel', { style: { aspectRatio: '2/3' } }))));

// ---------------------------------------------------------------------------
// A grid that fetches its next page when the end comes near
// ---------------------------------------------------------------------------
const kept = new Map();   // per place in the history what a grid had loaded, so "back" finds it as it was
/** `load(offset)` → { items, total }. `start`: begin further on, with a way back up. */
export function pagedGrid(first, load, { start = 0, draw = (c) => tile(c) } = {}) {
  const key = nav.key, again = nav.how === 'pop' && kept.get(key);
  const items = again && again.start === start ? again.items : [...(first.items || [])], total = first.total ?? items.length;
  const shown = new Set(items.map((c) => c.id)), grid = h('div.grid', items.map(draw)), end = h('div.more'), box = h('div', grid, end);
  let offset = start + items.length, busy = false;
  if (kept.size > 20) kept.delete(kept.keys().next().value);
  kept.set(key, { items, start });
  const seen = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) next(); }, { rootMargin: '900px' });
  async function next() {
    if (busy || offset >= total) return; busy = true;
    try {
      const d = await load(offset), fresh = d.items || [];
      if (!end.isConnected) return;
      offset += fresh.length;
      // A title that was added meanwhile shifts the pages; nothing is shown twice.
      for (const c of fresh) if (!shown.has(c.id)) { shown.add(c.id); items.push(c); grid.append(draw(c)); }
      if (!fresh.length || offset >= total) { seen.disconnect(); return; }
      // Observing again reports at once when the end is still in sight.
      seen.unobserve(end); seen.observe(end);
    } catch (e) {
      toast(e.message, 'bad'); seen.disconnect();
      end.replaceChildren(h('button.btn', { onclick: () => { end.replaceChildren(); seen.observe(end); } }, 'Meer laden'));
    } finally { busy = false; }
  }
  if (offset < total) seen.observe(end);
  box.stop = () => seen.disconnect();
  return box;
}

// ---------------------------------------------------------------------------
// From the card to the page and back: only the poster is under way
// ---------------------------------------------------------------------------
let flight = null, home = null;
/** Remembers where the poster is that was just chosen. */
export function lift(id, img) { const r = img && img.naturalWidth ? img.getBoundingClientRect() : null; flight = r && r.width ? { id, rect: r, src: img.currentSrc || img.src, img, at: performance.now() } : null; }
/** The poster picture of the card that was just chosen, if it was this one. */
export const lifted = (id) => (flight && flight.id === id ? flight.img : null);
/** A film page says goodbye: its poster may fly back to the card it came from. */
export function leave(id, img) { const r = img && img.isConnected && img.naturalWidth ? img.getBoundingClientRect() : null; home = r && r.bottom > 0 && r.top < innerHeight ? { id, rect: r, src: img.currentSrc || img.src, at: performance.now() } : null; }

let flying = null;
function fly(src, from, target, done) {
  if (flying) flying.finish();
  const to = target.getBoundingClientRect();
  if (calm() || !to.width || to.bottom < 0 || to.top > innerHeight || to.right < 0 || to.left > innerWidth) { done(); return; }
  // Laid out at the largest size and only scaled, so nothing has to be drawn anew on the way.
  const big = to.width > from.width ? to : from, at = (r) => `translate(${r.left}px, ${r.top}px) scale(${r.width / big.width}, ${r.height / big.height})`;
  const el = h('img.flyer', { src, alt: '', style: { width: `${big.width}px`, height: `${big.height}px`, transform: at(from) } });
  document.body.append(el); target.style.opacity = '0';
  const a = move(el, [{ transform: at(from) }, { transform: at(to) }], 360, 'soft-spring', { fill: 'forwards' });
  const finish = () => { if (flying !== me) return; flying = null; target.style.opacity = ''; done(); el.remove(); };
  const me = { finish }; flying = me;
  if (a) { a.onfinish = finish; a.oncancel = finish; } else finish();
}
/** On a film page: lets the chosen poster grow into `target`; `done` runs when it is there (or at once). */
export function land(id, target, done = () => {}) {
  const f = flight; flight = null;
  if (!f || f.id !== id || performance.now() - f.at > 1200) { done(); return; }
  fly(f.src, f.rect, target, done);
}
// Back in the list: the same way home, when the card is still in sight.
document.addEventListener('kinoko:placed', () => {
  const f = home; home = null;
  if (!f || performance.now() - f.at > 900) return;
  const img = [...document.querySelectorAll(`main [data-id="${Number(f.id)}"]:not(.wide) .art img`)].find((x) => { const r = x.getBoundingClientRect(); return r.width && r.top > 0 && r.bottom < innerHeight + 80 && r.left >= 0 && r.right <= innerWidth; });
  if (img) { img.classList.add('in'); fly(f.src, f.rect, img, () => {}); }
});

const PAGE = 60;
export const BROWSE_KEYS = ['kind', 'genre', 'q', 'sort', 'reverse', 'year', 'yearFrom', 'yearTo', 'minRating', 'resolution', 'library', 'unwatched'];
/** One page of /api/browse; `params` may hold any of its filters. */
export const browsePage = (params, limit = PAGE) => (offset) => {
  const p = new URLSearchParams({ limit, offset });
  for (const k of BROWSE_KEYS) if (params[k]) p.set(k, params[k]);
  return api(`/api/browse?${p}`);
};
