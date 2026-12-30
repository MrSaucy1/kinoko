// The page of a film or series: /titel/:id. Title and poster are there at once when you come from a card; what the
// server still has to tell follows. The colour comes out of the poster (tint.js).
import { api, h, icon, swap, state, go, openModal, openMenu, toast, act, fmtRuntime, fmtBitrate, fmtSize, fmtTime, fmtLeft, move, pic, tabs, select, emptyState, habit, pageTitle } from './core.js';
import { startPlayback, playExtra } from './player.js';
import { browserCaps } from './playback.js';
import { shell, markNav } from './shell.js';
import { shelf, seenCards, land, leave, lifted } from './cards.js';
import { tint, tintNow, LIGHT } from './tint.js';
import { playTrailer } from './preview.js';
import { addToListDialog } from './views.js';
import { metadataDialog } from './library.js';

const Q_LABEL = { original: 'Origineel', 1080: '1080p', 720: '720p', 480: '480p', 360: '360p' };
const CODEC = { h264: 'H.264', hevc: 'HEVC', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg4: 'MPEG-4', mpeg2video: 'MPEG-2' };
const seasonName = (n) => (n === 0 ? 'Specials' : `Seizoen ${n}`);

/** What playing this version comes down to, as far as it is certain beforehand; the server has the last word. */
function describeVersion(v, quality) {
  if (!v.vcodec && !v.duration) return ['Dit bestand is niet te lezen', 'Het is beschadigd of nog niet helemaal gekopieerd.'];
  if (quality !== 'original') return [`Speelt in ${Q_LABEL[quality]} vanaf ${v.server.name}`, 'De server zet de film om naar deze kwaliteit.'];
  const c = browserCaps(), plain = c.containers.includes(v.container) && c.vcodecs.includes(v.vcodec) && c.acodecs.includes(v.acodec) && !v.hdr, known = c.vcodecs.includes(v.vcodec) || (c.remux && c.remux.vcodecs.includes(v.vcodec));
  const line = [plain ? `Zonder omzetten, ${fmtBitrate(v.bitrate)}.` : known ? `${fmtBitrate(v.bitrate)}.` : `${fmtBitrate(v.bitrate)}. De server zet het beeld om, want deze browser kent geen ${CODEC[v.vcodec] || v.vcodec.toUpperCase()}.`,
    v.hdr && !c.hdr.length && 'HDR wordt gewoon beeld, want dit scherm toont geen HDR.', (v.subs || []).some((s) => /^(nl|dut|nld)$/.test(s.lang)) && 'Nederlandse ondertiteling aanwezig.'].filter(Boolean).join(' ');
  return [`Speelt in ${v.resolution}${v.hdr ? ' HDR' : ''} vanaf ${v.server.name}`, line];
}
function versionDialog(versions, sel, done) {
  const box = h('div.stack');
  const draw = (focus) => {
    const cur = versions.find((v) => v.fileId === sel.fileId) || versions[0];
    box.replaceChildren(
      versions.length > 1 && h('div.stack.tight', { role: 'radiogroup', 'aria-label': 'Versie' }, h('h3', 'Versie'), versions.map((v) => h('button.pick', { type: 'button', role: 'radio', 'aria-checked': String(v.fileId === cur.fileId), 'data-k': `v${v.fileId}`, onclick: () => { sel.fileId = v.fileId; if (!v.qualities.map(String).includes(String(sel.quality))) sel.quality = 'original'; draw(`v${v.fileId}`); } },
        h('span.grow', h('b', `${v.resolution}${v.hdr ? ' HDR' : ''}${v.edition ? `, ${v.edition}` : ''}`), h('small', [fmtBitrate(v.bitrate), CODEC[v.vcodec] || v.vcodec.toUpperCase(), fmtSize(v.size), v.server.name].filter(Boolean).join(', ')), v.best && h('small', 'Beste kwaliteit')), icon('check')))),
      h('div.stack.tight', { role: 'radiogroup', 'aria-label': 'Kwaliteit' }, h('h3', 'Kwaliteit'), cur.qualities.map((q) => h('button.pick', { type: 'button', role: 'radio', 'aria-checked': String(String(sel.quality) === String(q)), 'data-k': `q${q}`, onclick: () => { sel.quality = q; draw(`q${q}`); } }, h('span.grow', h('b', Q_LABEL[q] || q), h('small', q === 'original' ? fmtBitrate(cur.bitrate) : 'De server zet de film om')), icon('check')))));
    if (focus) box.querySelector(`[data-k="${focus}"]`)?.focus();
  };
  draw();
  const m = openModal(h('div.stack', h('h2', versions.length > 1 ? 'Versie en kwaliteit' : 'Kwaliteit'), box, h('div.foot', h('button.btn.primary', { onclick: () => m.close() }, 'Klaar'))), { small: true, onClose: done });
}

export async function titleView(id) {
  const card = seenCards.get(id), poster = h('div.poster'), text = h('div'), tone = h('div.tint'), layers = h('div.layers', h('div')), more = h('div');
  const headEl = h('section.film-head', poster, text), film = h('div.film', layers, tone, headEl, more);
  // The colour lies under the picture.
  film.prepend(tone);
  const { main, off } = shell(card ? card.kind : 'movie', { title: card ? card.title : '', bleed: true }, film);
  let trailer = null, wait = null, gone = false, posterUrl = null;
  const stopTrailer = () => { clearTimeout(wait); if (trailer) trailer.stop(); trailer = null; };
  const bye = () => { gone = true; stopTrailer(); leave(id, poster.querySelector('img')); off(); };

  function paintPoster(c) {
    if (poster.firstChild && posterUrl === c.poster) return; posterUrl = c.poster;
    const from = lifted(id), img = c.poster ? h('img', { src: from && from.src.endsWith(c.poster) ? from.src : c.poster, alt: `Poster van ${c.title}` }) : null;
    poster.replaceChildren(img || h('span.fallback.title', { style: { position: 'absolute', inset: 0, padding: '16px', display: 'flex', alignItems: 'flex-end', fontSize: '30px' } }, c.title));
    const now = tintNow(c.poster, LIGHT.film, from); if (now) film.style.setProperty('--tint', now);
    else tint(c.poster || c.backdrop).then((t) => { if (t && !gone) { film.style.setProperty('--tint', t); move(tone, [{ opacity: 0 }, { opacity: 1 }], 400, 'linear'); } });
  }
  function paintBackdrop(c) {
    if (!c.backdrop || layers.querySelector('img')) return;
    const img = h('img', { src: c.backdrop, alt: '' }); layers.firstChild.append(img);
    img.decode().then(() => { if (!gone) img.classList.add('on'); }, () => img.remove());
  }
  const factLine = (c) => h('div.facts', c.year && h('span', c.year), c.kind === 'movie' ? c.runtime && h('span', fmtRuntime(c.runtime)) : c.seasons && c.seasons.length > 0 && h('span', `${c.seasons.length} ${c.seasons.length === 1 ? 'seizoen' : 'seizoenen'}`),
    c.age && h('span.age', { title: 'Kijkwijzer: minimumleeftijd' }, c.age), c.genres.length > 0 && h('span', c.genres.map((g, i) => [i ? ', ' : '', h('a', { href: `/genre/${encodeURIComponent(g)}` }, g)])), c.rating && h('span', `Cijfer ${c.rating.toFixed(1).replace('.', ',')}`));
  const words = (c, ...rest) => text.replaceChildren(h(`h1.title${c.title.length > 24 ? '.long' : ''}`, c.title), factLine(c), c.tagline && h('p.tagline', c.tagline), h('p.story', c.overview || 'Er is nog geen beschrijving.'), rest);

  if (card) {
    paintPoster(card); words(card, h('div.acts'));
    // Only the poster moves; the picture behind it comes when the poster has landed.
    requestAnimationFrame(() => { if (!gone) land(id, poster, () => { if (!gone) paintBackdrop(card); }); });
    move(text, [{ opacity: 0 }, { opacity: 1 }], 200, 'linear');
  } else { poster.replaceChildren(h('div.skel', { style: { position: 'absolute', inset: 0 } })); text.replaceChildren(h('div.skel', { style: { height: '72px', maxWidth: '520px' } }), h('div.skel', { style: { height: '110px', maxWidth: '560px', marginTop: '20px' } })); }

  // A series comes with the season to continue in; the others follow when they are picked.
  let d; try { d = await api(`/api/titles/${id}?season=next`); }
  catch (e) { main.classList.remove('bleed'); main.replaceChildren(h('div.wrapper', e.status === 404 ? emptyState('Deze titel is er niet (meer)', 'Hij is weggehaald, of je hebt er geen toegang toe.', h('a.btn', { href: '/' }, 'Naar home')) : emptyState('De pagina kon niet worden geladen', e.message, h('button.btn', { onclick: () => go(location.pathname, { replace: true }) }, icon('refresh'), 'Opnieuw proberen')))); return bye; }
  if (gone) return bye;
  pageTitle(d.title); if (!card) paintPoster(d); if (!card) paintBackdrop(d);
  if (!card) markNav(d.kind);

  const again = () => go(location.pathname, { replace: true }), admin = state.user.role === 'admin', show = d.kind === 'show', sel = { fileId: null, quality: 'original' };
  const listBtn = h(`button.btn.lg${d.inList ? '.on' : ''}`, { 'aria-pressed': String(d.inList), onclick: () => setList(!d.inList) }, swap('plus', 'check'), 'Mijn lijst');
  const setList = (on, quiet = false) => act(listBtn, async () => {
    const r = await api(`/api/mylist/${d.id}`, { method: on ? 'PUT' : 'DELETE' }); d.inList = r.inList; listBtn.classList.toggle('on', d.inList); listBtn.setAttribute('aria-pressed', String(d.inList));
    if (!quiet) toast(d.inList ? 'Staat in Mijn lijst' : 'Uit Mijn lijst gehaald', '', { label: 'Ongedaan maken', run: () => setList(!on, true) });
  });
  const together = (fileId) => act(null, async () => { const r = await api('/api/watch', { method: 'POST', body: { fileId } }); go(`/w/${r.code}`); });
  const download = (fileId) => act(null, async () => {
    const p = await api('/api/play', { method: 'POST', body: { fileId, quality: 'original', track: false } });
    if (!p.download) throw new Error('Het origineel downloaden is voor jouw account uitgezet door de beheerder.');
    const a = h('a', { href: p.download, download: '' }); document.body.append(a); a.click(); a.remove(); toast('Het downloaden is begonnen');
  });
  const mark = (episodeId, duration, watched) => act(null, async () => { await api('/api/progress', { method: 'POST', body: { titleId: d.id, episodeId, position: 0, duration: duration || 0, watched } }); toast(watched ? 'Gemarkeerd als gezien' : 'Gemarkeerd als niet gezien'); again(); });
  const startTrailer = (sound) => { stopTrailer(); window.scrollTo({ top: 0 }); trailer = playTrailer(d.trailer, film, layers, { sound, onDone: (why) => { trailer = null; if (why === 'error' && sound) toast('De trailer kan nu niet worden afgespeeld.', 'bad'); } }); };
  const common = () => ['-', { label: 'Aan een lijst toevoegen', icon: 'list', onclick: () => addToListDialog(d) }, d.trailer && { label: 'Trailer bekijken', icon: 'film', onclick: () => startTrailer(true) }, admin && { label: 'Gegevens aanpassen', icon: 'gear', onclick: () => metadataDialog(d.id, (to) => (to && to !== d.id ? go(`/titel/${to}`) : again())) }];
  const menuBtn = (label, items, cls = '.lg') => { const b = h(`button.btn.square${cls}`, { 'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => openMenu(b, items()) }, icon('more')); return b; };
  const acts = h('div.acts'), done = h('div'), rest = [];

  const names = (list, n) => list.slice(0, n).map((p) => h('a', { href: `/zoeken?q=${encodeURIComponent(p.name)}`, title: p.role ? `${p.name} als ${p.role}` : p.name }, p.name));
  if (d.directors.length || d.cast.length) {
    const cast = d.cast.slice(0, 16), box = h('p.billing', d.directors.length > 0 && [h('span', show ? 'Bedacht door' : 'Regie'), names(d.directors.map((name) => ({ name })), 4)], cast.length > 0 && h('span', 'Met'), names(cast, 6), ' ');
    if (cast.length > 6 || cast.some((c) => c.role)) box.append(h('button', { onclick: () => castDialog(cast) }, 'Hele cast'));
    rest.push(box);
  }
  if (d.unavailable) rest.push(h('div.wrapper', { style: { marginTop: '32px' } }, h('div.note.warn', d.unavailable.message)));

  if (!show) {
    const p = d.progress, resume = p && !p.watched && p.position > 30 ? p.position : 0;
    if (!d.versions.length) acts.append(h('button.btn.lg', { disabled: true }, 'Nu niet beschikbaar'), listBtn, menuBtn('Meer', () => common().slice(1)));
    else {
      sel.fileId = d.versions[0].fileId;
      const wish = habit.get('quality'); if (wish && d.versions[0].qualities.map(String).includes(wish)) sel.quality = wish;
      const play = (opts = {}) => startPlayback({ titleId: d.id, fileId: sel.fileId, quality: sel.quality, ...opts });
      if (resume) done.append(h('div.done', h('p', fmtLeft(p.duration - p.position).replace('nog', 'Nog')), h('div.progress', h('i', { style: { transform: `scaleX(${p.position / p.duration})` } }))));
      acts.append(h('button.btn.primary.lg', { onclick: () => play({ resume }) }, icon('play'), resume ? 'Verder kijken' : 'Afspelen'), listBtn, h('button.btn.lg', { onclick: () => together(sel.fileId) }, icon('users'), 'Samen kijken'),
        menuBtn('Meer', () => [resume > 0 && { label: 'Vanaf het begin', icon: 'refresh', onclick: () => play({ resume: 0 }) }, { label: 'Downloaden', icon: 'download', onclick: () => download(sel.fileId) }, { label: p && p.watched ? 'Markeren als niet gezien' : 'Markeren als gezien', icon: 'check', onclick: () => mark(0, d.versions[0].duration, !(p && p.watched)) }, ...common()]));
      const line = h('div.grow');
      const drawLine = () => { const v = d.versions.find((x) => x.fileId === sel.fileId) || d.versions[0], [a, b] = describeVersion(v, sel.quality); line.replaceChildren(h('b', a), h('div', h('span', b))); };
      drawLine();
      rest.push(h('section.version', { 'aria-label': 'Versie' }, line, (d.versions.length > 1 || d.versions[0].qualities.length > 1) && h('button.btn', { onclick: () => versionDialog(d.versions, sel, drawLine) }, d.versions.length > 1 ? 'Andere versie of kwaliteit' : 'Andere kwaliteit')));
    }
  } else rest.push(episodes());

  function episodes() {
    const all = d.seasons.flatMap((s) => s.episodes), nu = all.find((e) => e.id === d.nextUp?.episodeId) || all[0], here = d.seasons.map((s) => s.season);
    let season = nu ? nu.season : here[0];
    const part = (e) => (e.progress && !e.progress.watched ? e.progress.position : 0), playEp = (e, opts = {}) => startPlayback({ titleId: d.id, episodeId: e.id, resume: part(e), ...opts });
    if (nu) {
      if (part(nu) > 0) done.append(h('div.done', h('p', `S${nu.season} A${nu.episode}, ${fmtLeft((nu.progress.duration || nu.duration) - part(nu))}`), h('div.progress', h('i', { style: { transform: `scaleX(${part(nu) / (nu.progress.duration || 1)})` } }))));
      acts.append(h('button.btn.primary.lg', { onclick: () => playEp(nu) }, icon('play'), part(nu) > 0 ? 'Verder kijken' : `Afspelen, S${nu.season} A${nu.episode}`));
    } else acts.append(h('button.btn.lg', { disabled: true }, d.nextUp || d.seasons.length ? 'Alles gezien' : 'Nu niet beschikbaar'));
    acts.append(listBtn, nu && h('button.btn.lg', { onclick: () => together(nu.versions[0].fileId) }, icon('users'), 'Samen kijken'), menuBtn('Meer', () => [nu && part(nu) > 0 && { label: 'Aflevering vanaf het begin', icon: 'refresh', onclick: () => playEp(nu, { resume: 0 }) }, ...common()].filter(Boolean).filter((x, i) => !(i === 0 && x === '-'))));
    if (!here.length) return null;
    const list = h('ul.eps');
    // Resolution and server only where they differ from one episode to the next.
    const trait = (e) => { const v = e.versions[0]; return v ? `${v.resolution}, ${v.server.name}` : ''; };
    function row(e, mixed) {
      const best = e.versions[0], seen = e.progress && e.progress.watched, at = part(e), left = at > 0 ? fmtLeft((e.progress.duration || e.duration) - at) : '';
      return h(`li${seen ? '.seen' : ''}${nu && e.id === nu.id ? '.next-up' : ''}`, h('button.ep', { onclick: () => playEp(e) }, h('span.thumb', e.still && pic(e.still), at > 0 && h('span.progress', { style: { display: 'block' } }, h('i', { style: { transform: `scaleX(${Math.min(1, at / (e.progress.duration || 1))})` } }))),
        h('span', { style: { minWidth: 0 } }, h('b', `${e.episode}. ${e.name}`), h('p', e.overview)), h('span.when', seen && icon('check'), seen ? 'Gezien' : left || (e.duration ? `${Math.round(e.duration / 60)} min` : ''), mixed && best && h('span', `, ${trait(e)}`))),
      best && menuBtn(`Meer over aflevering ${e.episode}`, () => [at > 0 && { label: 'Vanaf het begin', icon: 'refresh', onclick: () => playEp(e, { resume: 0 }) }, { label: 'Samen kijken', icon: 'users', onclick: () => together(best.fileId) }, { label: 'Downloaden', icon: 'download', onclick: () => download(best.fileId) }, { label: seen ? 'Markeren als niet gezien' : 'Markeren als gezien', icon: 'check', onclick: () => mark(e.id, e.duration, !seen) }], '.quiet'));
    }
    function draw(dir = 0) {
      const s = d.seasons.find((x) => x.season === season), mixed = new Set(s.episodes.map(trait)).size > 1;
      list.replaceChildren(...s.episodes.map((e) => row(e, mixed)));
      if (dir) [...list.children].slice(0, 9).forEach((x, i) => move(x, [{ opacity: 0, transform: `translateX(${dir * 28}px)` }, { opacity: 1, transform: 'none' }], 220, 'ease', { delay: i * 22, fill: 'backwards' }));
    }
    async function pickSeason(n, dir = 0) {
      season = n; const s = d.seasons.find((x) => x.season === n);
      if (s.episodes.length < s.count) {
        list.style.opacity = '.5';
        try { s.episodes = (await api(`/api/titles/${d.id}?season=${n}`)).seasons.find((x) => x.season === n)?.episodes || []; } catch (e) { list.replaceChildren(h('li', emptyState('Dit seizoen kon niet worden geladen', e.message, h('button.btn', { onclick: () => pickSeason(n) }, 'Opnieuw proberen')))); return; } finally { list.style.opacity = ''; }
      }
      if (season === n) draw(dir);   // another season may have been picked while this one was on its way
    }
    draw();
    const chooser = here.length > 7 ? h('div.row', h('h2.sub-title.grow', 'Afleveringen'), select(here.map((n) => [n, seasonName(n)]), season, (e) => pickSeason(Number(e.target.value)), { 'aria-label': 'Seizoen', className: 'input auto' }))
      : here.length > 1 ? tabs(here.map((n) => [n, seasonName(n)]), season, pickSeason, 'Seizoen') : h('h2.sub-title', here[0] === 0 ? 'Specials' : 'Afleveringen');
    return h('section.section', { 'aria-label': 'Afleveringen' }, chooser, list, d.unavailableEpisodes && h('p.muted', { style: { marginTop: '16px' } }, `Nu niet beschikbaar: ${d.unavailableEpisodes.map((e) => `S${e.season} A${e.episode}`).join(', ')}`));
  }

  if (d.collections.length) rest.push(h('section.section', h('div.chips', d.collections.map((c) => h('a.chip', { href: `/collectie/${c.id}` }, `Hoort bij ${c.name}`)))));
  if (d.extras && d.extras.length) rest.push(h('section.section', h('h2', "Extra's"), h('div.extras', d.extras.map((x) => h('button', { onclick: () => playExtra(x) }, icon('play'), h('span.grow', h('b', x.name), h('small', x.label)), x.duration ? h('small.num', fmtTime(x.duration)) : null)))));
  if (d.similar.length) rest.push(shelf({ id: `similar:${d.id}`, title: 'Lijkt hierop', items: d.similar }, { all: null }));
  words(d, done, acts); more.replaceChildren(...rest);
  if (card) move(acts, [{ opacity: 0 }, { opacity: 1 }], 160, 'linear');
  if (d.trailer && habit.get('trailers') === '1' && !state.user.kids && innerWidth > 900) wait = setTimeout(() => { if (!gone && scrollY < 250 && !document.body.classList.contains('locked')) startTrailer(false); }, 2500);
  return bye;
}

function castDialog(cast) {
  openModal(h('div.stack', h('h2', 'Cast'), h('ul.list', cast.map((c) => h('li', c.photo ? h('img', { src: c.photo, alt: '', loading: 'lazy', style: { width: '44px', height: '44px', borderRadius: '50%', objectFit: 'cover' } }) : null, h('div.grow', h('b', c.name), c.role && h('small', c.role)), h('a.link', { href: `/zoeken?q=${encodeURIComponent(c.name)}`, onclick: (e) => e.target.closest('dialog').querySelector('.icon-btn').click(), style: { padding: '12px 0' } }, 'Meer van'))))), { small: true });
}
