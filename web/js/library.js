// Admin: libraries, files that are away, what was not recognised, and
// correcting one title. Layout is deliberately plain; the pages only use the
// building blocks of the rest of the admin GUI.
import { api, h, icon, openModal, openMenu, toast, act, confirmDialog, emptyState, fmtDate, fmtSize, state } from './core.js';

// ---------------------------------------------------------------------------
// Libraries
// ---------------------------------------------------------------------------
function folderPicker(onPick) {
  const list = h('div.folders', { 'aria-live': 'polite' }), places = h('div.chips');
  const typed = h('input.input', { 'aria-label': 'Pad van de map', spellcheck: false, autocomplete: 'off' });
  let current = '';
  async function open(path) {
    try {
      const d = await api(`/api/admin/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`);
      current = d.path; typed.value = d.path;
      places.replaceChildren(d.places.map((p) => h('button.chip', { type: 'button', onclick: () => open(p) }, p)));
      list.replaceChildren(d.parent !== null && h('button', { type: 'button', onclick: () => open(d.parent) }, icon('up'), 'Een map omhoog'),
        d.dirs.map((n) => h('button', { type: 'button', onclick: () => open(d.path === '/' ? `/${n}` : `${d.path}/${n}`) }, icon('folder'), n)),
        !d.dirs.length && h('p.muted', { style: { padding: '12px' } }, 'Hier zitten geen mappen in.'));
      return true;
    } catch (e) {
      toast(e.message, 'bad');
      // Nothing on screen yet: there must always be somewhere to go from.
      if (!current && path !== '/') return open('/');
      return false;
    }
  }
  const m = openModal(h('div.stack', h('h2', 'In welke map staan ze?'), h('p.muted', 'Blader naar de map op de server, of typ waar hij staat.'), places,
    h('form.row', { onsubmit: (e) => { e.preventDefault(); open(typed.value.trim()); } }, h('div.grow', typed), h('button.btn', 'Openen')), list,
    h('div.foot', h('button.btn.primary', { type: 'button', onclick: async () => { if (typed.value.trim() !== current && !(await open(typed.value.trim()))) return; onPick(current); m.close(); } }, 'Deze map kiezen'))));
  open('');
}

const KIND = { movies: ['Films', 'film', 'Eén bestand per film'], shows: ['Series', 'tv', 'Mappen met seizoenen'], music: ['Muziek', 'note', 'Artiest / album / nummers'] };
/** Adding a library, or changing the name and folders of `lib`. */
function libraryForm(onDone, lib = null) {
  let type = lib ? lib.type : 'movies'; const paths = lib ? [...lib.paths] : [];
  const name = h('input.input', { placeholder: 'Films', required: true, value: lib ? lib.name : 'Films' });
  const pathBox = h('div.stack.tight'), types = h('div.stack.tight', { role: 'radiogroup', 'aria-label': 'Wat staat erin' });
  const drawTypes = () => types.replaceChildren(Object.keys(KIND).map((t) => h('button.pick', { type: 'button', role: 'radio', 'aria-checked': String(t === type), onclick: () => { type = t; if (!name.value || ['Films', 'Series', 'Muziek'].includes(name.value)) name.value = KIND[t][0]; drawTypes(); types.querySelector('[aria-checked=true]').focus(); } },
    h('span.pick-ic', icon(KIND[t][1])), h('span.grow', h('b', KIND[t][0]), h('small', KIND[t][2])), icon('check'))));
  const drawPaths = () => pathBox.replaceChildren(paths.map((p, i) => h('div.codebox', h('span.grow', p), h('button.icon-btn', { type: 'button', 'aria-label': `${p} weghalen`, onclick: () => { paths.splice(i, 1); drawPaths(); } }, icon('x')))),
    h('button.btn', { type: 'button', onclick: () => folderPicker((p) => { if (!paths.includes(p)) paths.push(p); drawPaths(); }) }, icon('folder'), paths.length ? 'Nog een map' : 'Map kiezen'));
  const shared = h('input', { type: 'checkbox', checked: lib ? lib.shared : true });
  if (!lib) drawTypes();
  drawPaths();
  const problem = h('p.err.hide', { role: 'alert' });
  const m = openModal(h('form.stack', { onsubmit: (e) => { e.preventDefault(); problem.classList.add('hide'); act(e.submitter, async () => { try {
    // Unchanged folders are not sent: one that is away right now would be refused.
    const samePaths = lib && lib.paths.join('\n') === paths.join('\n');
    if (lib) await api(`/api/admin/libraries/${lib.id}`, { method: 'PUT', body: { name: name.value, shared: shared.checked, ...(!samePaths && { paths }) } });
    else await api('/api/admin/libraries', { method: 'POST', body: { name: name.value, type, paths, shared: shared.checked } });
    toast(lib ? 'Bewaard' : 'Map toegevoegd. Het scannen is begonnen.'); m.close(); onDone();
  } catch (err) { problem.textContent = err.message; problem.classList.remove('hide'); } }); } }, h('h2', lib ? `${lib.name} wijzigen` : 'Wat wil je toevoegen?'), !lib && types, h('label.field', h('span', 'Naam'), name), h('div.field', h('span', 'Waar staat het'), pathBox),
    lib && h('p.muted.small', 'Verhuisd naar een andere map? Voeg de nieuwe toe en haal de oude weg: voortgang en lijsten blijven bewaard.'),
    h('label.check', shared, 'Delen met gekoppelde servers'), problem, h('div.foot', h('button.btn', { type: 'button', onclick: () => m.close() }, 'Annuleren'), h('button.btn.primary', lib ? 'Bewaren' : 'Toevoegen en scannen'))), { small: true });
}

/** Warnings about folders where files vanished; nothing is cleaned up there until it is back or the admin says so. */
const guardNotes = (guards, onDone) => guards.map((g) => h('div.note.warn', { role: 'status' }, h('b', `${g.library}: `), g.message,
  h('div.row.wrap', { style: { marginTop: '12px' } }, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/scan', { method: 'POST' }); toast('Kinoko kijkt opnieuw'); await onDone(); }) }, icon('refresh'), 'Opnieuw kijken'),
    h('button.btn.danger', { onclick: async (e) => {
      const btn = e.currentTarget;
      if (await confirmDialog('Zijn deze bestanden echt weg?', `Kinoko vergeet de ${g.missing} ontbrekende bestanden in ${g.root}. Doe dit niet als alleen de schijf of netwerkmap even los is.${g.type === 'music' ? ' Likes en plekken in playlists van deze nummers verdwijnen mee.' : ' Wat er bekeken is, blijft bewaard.'}`, 'Bestanden vergeten')) act(btn, async () => { await api('/api/admin/library/cleanup', { method: 'POST', body: { what: 'missing', root: g.root, libraryId: g.libraryId } }); toast('Opgeruimd'); await onDone(); });
    } }, 'Ze zijn echt weg'))));

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export async function libraryList(ui) {
  await ui.load(async () => {
    const d = await api('/api/admin/libraries'), scan = d.scan, gone = d.missing.files + d.missing.tracks, draw = ui.redraw;
    const review = [d.issues && `${plural(d.issues, 'bestand', 'bestanden')} niet herkend`, gone && `${plural(gone, 'bestand', 'bestanden')} niet gevonden`].filter(Boolean).join(', ');
    const start = () => libraryForm(draw), rescan = h('button.btn', { disabled: scan.running, onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/scan', { method: 'POST' }); toast('Het scannen is begonnen'); await draw(); }) }, icon('refresh'), 'Nu scannen'), plus = h('button.btn.primary', { onclick: start }, icon('plus'), 'Map toevoegen');
    const row = (l) => {
      const music = l.type === 'music', more = h('button.icon-btn', { 'aria-label': `Meer over ${l.name}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => openMenu(more, [{ label: 'Wijzigen', icon: 'gear', onclick: () => libraryForm(draw, l) }, { label: 'Verwijderen', icon: 'trash', danger: true, onclick: remove }]) }, icon('more'));
      const remove = async () => { if (await confirmDialog(`${l.name} verwijderen?`, `${l.name} verdwijnt uit Kinoko. Je bestanden op schijf blijven staan.${music ? ' Likes en plekken in playlists van deze nummers verdwijnen mee.' : ' Wat er bekeken is, blijft bewaard.'}`, 'Uit Kinoko halen')) act(null, async () => { await api(`/api/admin/libraries/${l.id}`, { method: 'DELETE' }); toast(`${l.name} is uit Kinoko gehaald`); await draw(); }); };
      return h('li', h('span.pick-ic', icon(KIND[l.type][1])), h('div.grow', h('b', l.name), h('small.break', l.paths.join(', ')), h('small', `${music ? `${plural(l.titles, 'album', 'albums')}, ${plural(l.files, 'nummer', 'nummers')}` : `${plural(l.titles, 'titel', 'titels')}, ${plural(l.files, 'bestand', 'bestanden')}`}${l.shared ? '. Gedeeld met gekoppelde servers' : ''}`)), h('div.acts', more));
    };
    ui.title('Mappen', 'Waar je films, series en muziek staan. Kinoko ziet nieuwe bestanden vanzelf.', d.libraries.length > 0 && rescan, plus);
    ui.show(guardNotes(d.guards, draw), scan.running && h('div.note', { role: 'status' }, h('b', scan.phase === 'scan' ? `Bezig met scannen: ${scan.library}` : `Bezig met ${scan.phase}`), scan.total > 0 && scan.phase === 'scan' && h('div.progress', { style: { marginTop: '10px' } }, h('i', { style: { transform: `scaleX(${scan.done / scan.total})` } }))), scan.error && h('div.note.bad', scan.error),
      h('section.section', d.libraries.length ? h('ul.list', d.libraries.map(row)) : emptyState('Nog geen mappen', 'Voeg een map met films, series of muziek toe. Je bestanden blijven staan waar ze staan.', h('button.btn.primary.in-setup', { onclick: start }, icon('plus'), 'Map toevoegen'))),
      d.libraries.length > 0 && h('button.btn.in-setup', { style: { marginTop: '16px' }, onclick: start }, icon('plus'), 'Nog een map toevoegen'), review && h('p', { style: { marginTop: '24px' } }, `${review}. `, h('a.link', { href: '/beheer/nakijken' }, 'Nakijken')));
    return scan.running;
  }, 1500);
}

// ---------------------------------------------------------------------------
// Choosing which film or series something is
// ---------------------------------------------------------------------------
const nameOf = (t) => `${t.title}${t.year ? ` (${t.year})` : ''}`;
/** A search field with results to pick from. `fetchResults(q)` returns { local, results }; `pick` gets { titleId } or { imdb | tmdb, title, year }. */
function titleSearch(start, fetchResults, pick) {
  const q = h('input.input', { type: 'search', value: start, 'aria-label': 'Zoek een titel', placeholder: 'Titel, of plak een IMDb-link' }), list = h('ul.list', { 'aria-live': 'polite' });
  const row = (t, note, choice) => h('li', h('div.grow', h('b', nameOf(t)), note && h('small', note)), h('div.acts', h('button.btn', { type: 'button', 'aria-label': `${nameOf(t)} kiezen`, onclick: (e) => act(e.currentTarget, () => pick(choice)) }, 'Kiezen')));
  const search = (btn) => act(btn, async () => {
    const text = q.value.trim(), imdb = (text.match(/tt\d{6,}/) || [])[0];
    if (imdb) { list.replaceChildren(row({ title: imdb }, 'IMDb-link', { imdb })); return; }
    list.replaceChildren(h('li.muted', 'Zoeken…'));
    let d; try { d = await fetchResults(text); } catch (e) { list.replaceChildren(h('li.err', e.message)); return; }
    const local = (d.local || []).map((t) => row(t, 'Staat al in je bibliotheek', { titleId: t.id }));
    const found = d.results.map((t) => row(t, (t.overview || '').slice(0, 140), { ...(t.imdbId ? { imdb: t.imdbId } : { tmdb: String(t.tmdbId) }), title: t.title, year: t.year }));
    list.replaceChildren(local, found, !local.length && !found.length && h('li.muted', 'Niets gevonden. Probeer de oorspronkelijke titel of plak de IMDb-link.'));
  });
  if (start) search(null);
  return h('div.stack', h('form.row', { onsubmit: (e) => { e.preventDefault(); search(e.submitter); } }, h('div.grow', q), h('button.btn', icon('search'), 'Zoeken')), list);
}

/** Links a title to the right film or series. */
export function matchDialog(t, onDone = () => {}) {
  const m = openModal(h('div.stack', h('h2', `Welke ${t.kind === 'show' ? 'serie' : 'film'} is dit?`), h('p.muted', nameOf(t)),
    titleSearch(t.title, (q) => api(`/api/admin/titles/${t.id}/candidates?q=${encodeURIComponent(q)}`), async (c) => {
      const r = await api(`/api/admin/titles/${t.id}/match`, { method: 'POST', body: { imdb: c.imdb, tmdb: c.tmdb } });
      toast(r.message || 'Gekoppeld'); m.close(); onDone(r.titleId);
    })));
}

/** Tells Kinoko what one file is. */
function placeDialog(f, onDone) {
  const show = f.type === 'shows', num = (v) => h('input.input', { type: 'number', min: 0, max: 9999, value: v, required: true, className: 'input short' });
  const guess = f.name.match(/(\d{1,4})(?!.*\d)/), season = num(1), first = num(guess ? Number(guess[1]) : 1), last = num('');
  last.required = false;
  const m = openModal(h('div.stack', h('h2', show ? 'Welke aflevering is dit?' : 'Welke film is dit?'), h('p.mono', f.path),
    show && h('div.row.wrap', h('label.field', h('span', 'Seizoen'), season), h('label.field', h('span', 'Aflevering'), first), h('label.field', h('span', 'Tot en met (mag leeg)'), last)),
    titleSearch(f.name.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').slice(0, 60), (q) => api(`/api/admin/library/search?kind=${show ? 'show' : 'movie'}&q=${encodeURIComponent(q)}`), async (c) => {
      const from = Number(first.value), to = last.value === '' ? from : Number(last.value);
      if (show && (first.value === '' || season.value === '' || to < from || to - from > 59)) throw new Error('Vul het seizoen en de aflevering in.');
      await api('/api/admin/library/assign', { method: 'POST', body: { path: f.path, titleId: c.titleId, title: c.titleId ? undefined : c.title || c.imdb, year: c.year, imdb: c.imdb, tmdb: c.tmdb,
        ...(show && { season: Number(season.value), episodes: Array.from({ length: to - from + 1 }, (_, i) => from + i) }) } });
      toast('Geplaatst'); m.close(); onDone();
    })));
}

const FIELD = { title: 'Titel', year: 'Jaar', overview: 'Beschrijving', tagline: 'Slagzin', genres: 'Genres', cast: 'Acteurs', directors: 'Regie', rating: 'Beoordeling', runtime: 'Speelduur', poster: 'Poster', backdrop: 'Achtergrond', trailer: 'Trailer', original_title: 'Oorspronkelijke titel', sort_title: 'Sorteertitel', studio: 'Studio', tags: 'Labels', premiered: 'Eerste uitzending', age: 'Leeftijd' };
/** Correcting the details of a title, and choosing which ones stay as they are. */
export async function metadataDialog(id, onDone = () => {}) {
  let d; try { d = await api(`/api/admin/titles/${id}/metadata`); } catch (e) { toast(e.message, 'bad'); return; }
  const text = (f, props = {}) => h('input.input', { value: d[f] ?? '', ...props });
  const inputs = { title: text('title', { required: true }), year: text('year', { type: 'number', min: 1870, max: 2200 }), sort_title: text('sort_title', { placeholder: 'Zelfde als de titel' }), genres: h('input.input', { value: d.genres.join(', ') }), overview: h('textarea.input', { rows: 5, value: d.overview || '' }) };
  const read = { title: () => inputs.title.value.trim(), year: () => (inputs.year.value === '' ? null : Number(inputs.year.value)), sort_title: () => inputs.sort_title.value.trim(), genres: () => inputs.genres.value.split(',').map((x) => x.trim()).filter(Boolean), overview: () => inputs.overview.value.trim() };
  const was = Object.fromEntries(Object.entries(read).map(([f, fn]) => [f, JSON.stringify(fn())]));
  const locks = Object.fromEntries(d.fields.map((f) => [f, h('input', { type: 'checkbox', checked: d.locked.includes(f) })]));
  // What is changed here is meant to stay.
  for (const f of Object.keys(inputs)) inputs[f].addEventListener('input', () => { if (JSON.stringify(read[f]()) !== was[f]) locks[f].checked = true; });
  const m = openModal(h('form.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => {
    const body = { locked: d.fields.filter((f) => locks[f].checked) };
    for (const f of Object.keys(inputs)) if (JSON.stringify(read[f]()) !== was[f]) body[f] = read[f]();
    await api(`/api/admin/titles/${id}/metadata`, { method: 'PUT', body }); toast('Bewaard'); m.close(); onDone(id);
  }); } }, h('h2', 'Gegevens aanpassen'),
    h('div.row.wrap', h('span.muted.grow', d.imdbId ? `Gekoppeld aan ${d.imdbId}${d.pinned ? ', door jou gekozen' : ''}` : d.tmdbId ? `Gekoppeld aan TMDB ${d.tmdbId}` : 'Nog nergens aan gekoppeld'),
      h('button.btn', { type: 'button', onclick: () => { m.close(); matchDialog({ id, kind: d.kind, title: d.title, year: d.year }, onDone); } }, icon('link'), 'Andere titel kiezen')),
    Object.entries(inputs).map(([f, el]) => h('label.field', h('span', FIELD[f]), el, f === 'genres' && h('small', 'Met komma’s ertussen.'))),
    h('div.field', h('span', 'Vastzetten'), h('small', 'Wat aangevinkt is, verandert niet meer vanzelf.'), h('div.locks', d.fields.map((f) => h('label.check', locks[f], h('span', FIELD[f] || f))))),
    d.files.length > 0 && h('details.adv', h('summary', icon('right'), `Bestanden (${d.files.length})`), h('ul.list', d.files.map((f) => h('li', h('div.grow', h('small.break', f.path), !f.available && h('span.badge.warn', 'Niet gevonden')),
      h('div.acts', f.available && h('button.btn', { type: 'button', onclick: () => { m.close(); placeDialog({ path: f.path, name: f.path.split('/').pop(), type: d.kind === 'show' ? 'shows' : 'movies' }, onDone); } }, 'Verplaatsen'),
      f.pinned && h('button.btn', { type: 'button', onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/library/assign', { method: 'POST', body: { path: f.path, auto: true } }); toast('De naam bepaalt weer waar dit bestand hoort'); m.close(); onDone(); }) }, 'Weer automatisch')))))),
    h('div.foot', h('button.btn', { type: 'button', onclick: () => m.close() }, 'Annuleren'), h('button.btn.primary', 'Gegevens bewaren'))));
}

// ---------------------------------------------------------------------------
// The "to look at" page
// ---------------------------------------------------------------------------
export async function reviewPage(ui) {
  await ui.load(async () => {
    const [u, g] = await Promise.all([api('/api/admin/library/unmatched'), api('/api/admin/library/missing')]), draw = ui.redraw, lost = g.missing.files + g.missing.tracks;
    const files = u.files.filter((f) => f.reason !== 'unreadable-folder'), folders = u.files.filter((f) => f.reason === 'unreadable-folder'), ep = (f) => (f.season != null ? `, S${f.season} A${f.episode}` : '');
    const clean = (what, title, text, ok) => async (e) => { const btn = e.currentTarget; if (await confirmDialog(title, text, ok)) act(btn, async () => { const r = await api('/api/admin/library/cleanup', { method: 'POST', body: { what } }); toast(`${r.removed} opgeruimd`); await draw(); }); };
    const part = (title, count, lead, ...rest) => h('section.section', h('h2', title, count > 0 && h('span.muted', { style: { fontWeight: 400 } }, ` ${count}`)), h('p.muted', { style: { maxWidth: '62ch' } }, lead), rest);
    ui.show(guardNotes(g.guards, draw), folders.length > 0 && h('div.note.warn', h('b', 'Mappen die Kinoko niet kan lezen'), folders.map((f) => h('div.break', f.path))),
      part('Niet herkende bestanden', files.length, files.length ? 'Kies per bestand wat het is, of geef het een duidelijke naam en scan opnieuw.' : 'Alles in je mappen is herkend.',
        files.length > 0 && h('ul.list', files.map((f) => h('li', h('div.grow', h('b.break', f.name), h('small', f.message), h('small.break', f.path)), f.reason !== 'unreadable' && h('div.acts', h('button.btn', { 'aria-label': `${f.name}: kiezen wat het is`, onclick: () => placeDialog(f, draw) }, 'Kiezen')))))),
      part('Titels zonder gegevens', u.titles.length, u.titles.length ? 'Hier is geen film of serie bij gevonden. Kies de juiste, of vul zelf iets in.' : 'Alle titels hebben gegevens.',
        u.titles.length > 0 && h('ul.list', u.titles.map((t) => h('li', h('div.grow', h('b', nameOf(t)), h('small', t.kind === 'movie' ? 'Film' : 'Serie')), h('div.acts', h('button.btn', { 'aria-label': `${nameOf(t)} koppelen`, onclick: () => matchDialog(t, draw) }, 'Koppelen'), h('button.btn', { 'aria-label': `${nameOf(t)} zelf invullen`, onclick: () => metadataDialog(t.id, draw) }, 'Zelf invullen')))))),
      part('Niet gevonden op schijf', lost, lost ? 'Deze bestanden zijn weg. Komen ze terug, ook onder een andere naam, dan gaat alles verder waar het was.' : 'Er ontbreken geen bestanden.',
        g.files.length > 0 && h('ul.list', g.files.map((f) => h('li', h('div.grow', h('b', `${f.title}${ep(f)}`), h('small.break', f.path), h('small', f.elsewhere ? 'Een andere versie is er nog' : `Weg sinds ${fmtDate(f.since)}`))))), g.missing.tracks > 0 && h('p.muted', `En ${plural(g.missing.tracks, 'muzieknummer', 'muzieknummers')}.`),
        ui.row('missingDays', h('span.unit', ui.field('missingDays', h('input.input.short', { type: 'number', min: 0, max: 3650, value: g.missingDays }), (v) => api('/api/admin/library/settings', { method: 'PUT', body: v })), 'dagen')),
        lost > 0 && h('div', { style: { marginTop: '16px' } }, h('button.btn.danger', { onclick: clean('missing', 'Ontbrekende bestanden vergeten?', 'Doe dit niet als alleen een schijf of netwerkmap los is. Wat er bekeken is, blijft bewaard; likes en plekken in playlists van ontbrekende nummers niet.', 'Bestanden vergeten') }, 'Nu opruimen'))),
      g.keptTitles.length > 0 && part('Bewaard kijkgedrag', g.keptTitles.length, 'Deze titels hebben geen bestand meer, maar iemand heeft ze bekeken of op een lijst staan. Ze zijn voor niemand zichtbaar en gaan verder als het bestand terugkomt.',
        h('p', { style: { marginTop: '8px' } }, g.keptTitles.slice(0, 40).map(nameOf).join(', ') + (g.keptTitles.length > 40 ? '…' : '')), h('div', { style: { marginTop: '12px' } }, h('button.btn.danger', { onclick: clean('kept', 'Kijkgedrag wissen?', 'Voortgang, kijktijd en lijstplekken van deze titels worden voor alle gebruikers definitief gewist.', 'Kijkgedrag wissen') }, 'Wissen'))),
      h('section.section', h('h2', 'Klopt er veel niet?'), h('p.muted', { style: { marginBottom: '12px' } }, 'Kinoko leest dan alle bestandsnamen nog een keer. Wat je zelf hebt gekozen, blijft staan.'), h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/library/reidentify', { method: 'POST' }); toast('Kinoko leest alle namen opnieuw'); }) }, icon('refresh'), 'Alle namen opnieuw lezen')));
  });
}

// ---------------------------------------------------------------------------
// Putting a backup back
// ---------------------------------------------------------------------------
/** Waits until the server has gone and come back, then asks to sign in again. */
async function waitForRestart(box) {
  box.replaceChildren(h('h2', 'Kinoko herstart…'), h('p.muted', 'De back-up wordt teruggezet. Dit duurt meestal minder dan een minuut.'));
  const up = async () => { try { return (await fetch('/api/admin/backups', { headers: { Authorization: `Bearer ${state.token}` }, signal: AbortSignal.timeout(4000) })).status; } catch { return 0; } };
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    // The backup signs everybody out, so a refused session means it is in place.
    if ((await up()) === 401) { location.href = '/login'; return; }
  }
  box.replaceChildren(h('h2', 'Kinoko is nog niet terug'), h('p.muted', 'Kijk op de server of Kinoko draait (systemctl status kinoko) en start het zo nodig zelf. De back-up staat klaar en wordt bij het starten teruggezet.'));
}
/** `source`: { name } of a stored backup, or { file } picked by the admin. */
export async function restoreBackup(source, onDone) {
  const what = source.file ? `${source.file.name} (${fmtSize(source.file.size)})` : source.name;
  if (!(await confirmDialog('Deze back-up terugzetten?', `Alles gaat terug naar ${source.at ? `hoe het was op ${fmtDate(source.at)}` : `wat er in ${what} staat`}: accounts, voortgang, lijsten en instellingen. Kinoko maakt eerst een kopie van nu. Iedereen moet daarna opnieuw inloggen.`, 'Terugzetten'))) return;
  const box = h('div.stack', h('h2', 'Back-up controleren…'), h('p.muted', 'Even geduld.')), m = openModal(box, { small: true });
  try {
    const res = await fetch('/api/admin/backups/restore', { method: 'POST', headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': source.file ? 'application/octet-stream' : 'application/json' }, body: source.file || JSON.stringify({ name: source.name }) });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(r.error || `Fout ${res.status}`);
    if (r.restart === 'automatic') { waitForRestart(box); return; }
    box.replaceChildren(h('h2', 'De back-up staat klaar'), h('p', r.message), h('div.foot', h('button.btn.primary', { onclick: () => m.close() }, 'Sluiten'))); onDone();
  } catch (e) { m.close(); toast(e.message, 'bad'); }
}
