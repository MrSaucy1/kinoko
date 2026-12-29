// Admin: libraries, files that are away, what was not recognised, and
// correcting one title. Layout is deliberately plain; the pages only use the
// building blocks of the rest of the admin GUI.
import { api, h, icon, openModal, toast, act, confirmDialog, fmtDate, fmtSize, state } from './core.js';

// ---------------------------------------------------------------------------
// Libraries
// ---------------------------------------------------------------------------
function folderPicker(onPick) {
  const list = h('div.folder-list'), places = h('div.row.wrap', { style: { gap: '6px' } });
  const typed = h('input.input', { 'aria-label': 'Pad van de map', spellcheck: false, autocomplete: 'off' });
  let current = '';
  async function open(path) {
    try {
      const d = await api(`/api/admin/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`);
      current = d.path; typed.value = d.path;
      places.replaceChildren(d.places.map((p) => h('button.btn.sm', { type: 'button', onclick: () => open(p) }, p)));
      list.replaceChildren(d.parent !== null && h('button', { type: 'button', onclick: () => open(d.parent) }, icon('back'), '..'),
        d.dirs.map((n) => h('button', { type: 'button', onclick: () => open(d.path === '/' ? `/${n}` : `${d.path}/${n}`) }, icon('folder'), n)),
        !d.dirs.length && h('p.muted', { style: { padding: '12px 14px' } }, 'Geen submappen.'));
      return true;
    } catch (e) {
      toast(e.message, 'bad');
      // Nothing on screen yet: there must always be somewhere to go from.
      if (!current && path !== '/') return open('/');
      return false;
    }
  }
  const m = openModal(h('div.stack', h('h2', 'Kies een map'), h('p.muted', 'Blader naar de map op de server, of typ het pad.'), places,
    h('form.row', { onsubmit: (e) => { e.preventDefault(); open(typed.value.trim()); } }, h('div.grow', typed), h('button.btn', 'Openen')), list,
    h('div.row', h('span.spacer'), h('button.btn.primary', { type: 'button', onclick: async () => { if (typed.value.trim() !== current && !(await open(typed.value.trim()))) return; onPick(current); m.close(); } }, 'Deze map kiezen'))), { small: true });
  open('');
}

const KIND = { movies: ['Films', 'film', 'Eén bestand per film'], shows: ['Series', 'tv', 'Mappen met seizoenen'], music: ['Muziek', 'vol', 'Artiest / album / nummers'] };
/** Adding a library, or changing the name and folders of `lib`. */
function libraryForm(onDone, lib = null) {
  let type = lib ? lib.type : 'movies'; const paths = lib ? [...lib.paths] : [];
  const name = h('input.input', { placeholder: 'Films', required: true, value: lib ? lib.name : 'Films' });
  const pathBox = h('div.stack', { style: { gap: '8px' } }), types = h('div.row');
  const drawTypes = () => types.replaceChildren(Object.keys(KIND).map((t) => h(`button.option${t === type ? '.on' : ''}`, { type: 'button', style: { flex: 1 }, onclick: () => { type = t; if (!name.value || ['Films', 'Series', 'Muziek'].includes(name.value)) name.value = KIND[t][0]; drawTypes(); } },
    h('div.ico', icon(KIND[t][1])), h('div', h('b', KIND[t][0]), h('span', KIND[t][2])))));
  const drawPaths = () => pathBox.replaceChildren(paths.map((p, i) => h('div.codebox', h('span.grow', p), h('button', { type: 'button', 'aria-label': 'Verwijder map', onclick: () => { paths.splice(i, 1); drawPaths(); } }, icon('x')))),
    h('button.btn', { type: 'button', onclick: () => folderPicker((p) => { if (!paths.includes(p)) paths.push(p); drawPaths(); }) }, icon('folder'), paths.length ? 'Nog een map' : 'Map kiezen'));
  const shared = h('input', { type: 'checkbox', checked: lib ? lib.shared : true });
  if (!lib) drawTypes();
  drawPaths();
  const m = openModal(h('form.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => {
    // Unchanged folders are not sent: one that is away right now would be refused.
    const samePaths = lib && lib.paths.join('\n') === paths.join('\n');
    if (lib) await api(`/api/admin/libraries/${lib.id}`, { method: 'PUT', body: { name: name.value, shared: shared.checked, ...(!samePaths && { paths }) } });
    else await api('/api/admin/libraries', { method: 'POST', body: { name: name.value, type, paths, shared: shared.checked } });
    toast(lib ? 'Opgeslagen' : 'Bibliotheek toegevoegd — scannen is gestart'); m.close(); onDone();
  }); } }, h('h2', lib ? 'Bibliotheek wijzigen' : 'Bibliotheek toevoegen'), !lib && types, h('label.field', h('span', 'Naam'), name), h('div.field', h('span', 'Mappen'), pathBox),
    lib && h('p.muted', { style: { fontSize: '13px' } }, 'Verhuisd naar een andere map? Voeg de nieuwe toe en haal de oude weg: voortgang en lijsten blijven bewaard.'),
    h('label.row', h('span.switch', shared, h('i')), h('span', 'Delen met gekoppelde servers')), h('button.btn.primary', lib ? 'Opslaan' : 'Toevoegen en scannen')), { small: true });
}

/** Warnings about folders where files vanished; nothing is cleaned up there until it is back or the admin says so. */
const guardNotes = (guards, onDone) => guards.map((g) => h('div.note.warn', { role: 'status' }, h('b', `${g.library}: `), g.message,
  h('div.row.wrap', { style: { marginTop: '10px' } }, h('button.btn.sm', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/scan', { method: 'POST' }); toast('Scan gestart'); onDone(); }) }, icon('refresh'), 'Opnieuw kijken'),
    h('button.btn.sm.danger', { onclick: async (e) => {
      const btn = e.currentTarget;
      if (await confirmDialog('Zijn deze bestanden echt weg?', `Kinoko vergeet de ${g.missing} ontbrekende bestanden in ${g.root}. Doe dit niet als alleen de schijf of netwerkmap even los is.${g.type === 'music' ? ' Likes en plekken in afspeellijsten van deze nummers verdwijnen mee.' : ' Wat er bekeken is, blijft bewaard.'}`, 'Ja, opruimen')) act(btn, async () => { await api('/api/admin/library/cleanup', { method: 'POST', body: { what: 'missing', root: g.root, libraryId: g.libraryId } }); toast('Opgeruimd'); onDone(); });
    } }, 'Ze zijn echt weg'))));

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function librariesPanel() {
  const box = h('div.stack'); let timer;
  async function draw() {
    let d; try { d = await api('/api/admin/libraries'); } catch { return; }
    const scan = d.scan, gone = d.missing.files + d.missing.tracks;
    const review = [d.issues && `${plural(d.issues, 'bestand', 'bestanden')} niet herkend`, gone && `${plural(gone, 'bestand', 'bestanden')} niet gevonden`].filter(Boolean).join(' · ');
    box.replaceChildren(guardNotes(d.guards, draw),
      d.libraries.length ? h('div.list', d.libraries.map((l) => h('div.list-item', h('div.option', { style: { width: 'auto', padding: '8px', border: 0, background: 'none', cursor: 'default' } }, h('div.ico', icon(l.type === 'movies' ? 'film' : l.type === 'music' ? 'vol' : 'tv'))),
        h('div.grow', h('b', l.name), h('small', l.paths.join(' · ')), h('small', `${l.titles} ${l.type === 'music' ? 'albums' : 'titels'} · ${l.files} ${l.type === 'music' ? 'nummers' : 'bestanden'}${l.shared ? ' · gedeeld met koppelingen' : ''}`)),
        l.type !== 'music' && h('label.row', { title: 'Kleine voorbeeldplaatjes bij het spoelen. Het maken kost eenmalig rekentijd per bestand.' }, h('span.switch', h('input', { type: 'checkbox', checked: l.trickplay, onchange: (e) => act(null, async () => { await api(`/api/admin/libraries/${l.id}`, { method: 'PUT', body: { trickplay: e.target.checked } }); toast(e.target.checked ? 'Previews worden op de achtergrond gemaakt' : 'Previews uitgezet'); }) }), h('i')), h('small', 'Spoel-previews')),
        h('button.btn.sm', { onclick: () => libraryForm(draw, l) }, 'Wijzigen'),
        h('button.btn.sm.danger', { 'aria-label': `${l.name} verwijderen`, onclick: async () => { if (await confirmDialog('Bibliotheek verwijderen?', `"${l.name}" verdwijnt uit Kinoko. Je bestanden op schijf blijven staan.${l.type === 'music' ? ' Likes en plekken in afspeellijsten van deze nummers verdwijnen mee.' : ' Wat er bekeken is, blijft bewaard.'}`, 'Verwijderen')) { await api(`/api/admin/libraries/${l.id}`, { method: 'DELETE' }); draw(); } } }, icon('trash')))))
        : h('p.muted', 'Nog geen bibliotheken. Voeg een map met films of series toe.'),
      scan.running && h('div.note', h('b', scan.phase === 'scan' ? `Scannen: ${scan.library}` : `Bezig met ${scan.phase}…`), scan.total > 0 && scan.phase === 'scan' && h('div.progress', { style: { marginTop: '10px' } }, h('i', { style: { width: `${(scan.done / scan.total) * 100}%` } }))),
      scan.error && h('div.note.warn', scan.error),
      h('div.row.wrap', h('button.btn.primary', { onclick: () => libraryForm(draw) }, icon('plus'), 'Bibliotheek toevoegen'),
        d.libraries.length ? h('button.btn', { disabled: scan.running, onclick: () => act(null, async () => { await api('/api/admin/scan', { method: 'POST' }); toast('Scan gestart'); draw(); }) }, icon('refresh'), 'Nu scannen') : null,
        review && h('a.btn', { href: '/beheer/nakijken' }, icon('search'), review)));
    clearTimeout(timer);
    if (scan.running && box.isConnected) timer = setTimeout(draw, 1500);
  }
  draw();
  return box;
}

// ---------------------------------------------------------------------------
// Choosing which film or series something is
// ---------------------------------------------------------------------------
const nameOf = (t) => `${t.title}${t.year ? ` (${t.year})` : ''}`;
/** A search field with results to pick from. `fetchResults(q)` returns { local, results }; `pick` gets { titleId } or { imdb | tmdb, title, year }. */
function titleSearch(start, fetchResults, pick) {
  const q = h('input.input', { type: 'search', value: start, 'aria-label': 'Zoek een titel', placeholder: 'Titel, of plak een IMDb-link' }), list = h('div.list', { 'aria-live': 'polite' });
  const row = (t, note, choice) => h('div.list-item', h('div.grow', h('b', nameOf(t)), note && h('small', note)), h('button.btn.sm', { type: 'button', onclick: (e) => act(e.currentTarget, () => pick(choice)) }, 'Kies'));
  const search = (btn) => act(btn, async () => {
    const text = q.value.trim(), imdb = (text.match(/tt\d{6,}/) || [])[0];
    if (imdb) { list.replaceChildren(row({ title: imdb }, 'IMDb-link', { imdb })); return; }
    list.replaceChildren(h('p.muted', 'Zoeken…'));
    let d; try { d = await fetchResults(text); } catch (e) { list.replaceChildren(h('p.muted', e.message)); return; }
    const local = (d.local || []).map((t) => row(t, 'Staat al in je bibliotheek', { titleId: t.id }));
    const found = d.results.map((t) => row(t, (t.overview || '').slice(0, 140), { ...(t.imdbId ? { imdb: t.imdbId } : { tmdb: String(t.tmdbId) }), title: t.title, year: t.year }));
    list.replaceChildren(local, found, !local.length && !found.length && h('p.muted', 'Niets gevonden. Probeer de oorspronkelijke titel of plak de IMDb-link.'));
  });
  if (start) search(null);
  return h('div.stack', h('form.row', { onsubmit: (e) => { e.preventDefault(); search(e.submitter); } }, h('div.grow', q), h('button.btn', icon('search'), 'Zoeken')), list);
}

/** Links a title to the right film or series. */
export function matchDialog(t, onDone = () => {}) {
  const m = openModal(h('div.stack.pad', h('h2', `Welke ${t.kind === 'show' ? 'serie' : 'film'} is dit?`), h('p.muted', nameOf(t)),
    titleSearch(t.title, (q) => api(`/api/admin/titles/${t.id}/candidates?q=${encodeURIComponent(q)}`), async (c) => {
      const r = await api(`/api/admin/titles/${t.id}/match`, { method: 'POST', body: { imdb: c.imdb, tmdb: c.tmdb } });
      toast(r.message || 'Gekoppeld'); m.close(); onDone(r.titleId);
    })));
}

/** Tells Kinoko what one file is. */
function placeDialog(f, onDone) {
  const show = f.type === 'shows', num = (v) => h('input.input', { type: 'number', min: 0, max: 9999, value: v, required: true, style: { maxWidth: '110px' } });
  const guess = f.name.match(/(\d{1,4})(?!.*\d)/), season = num(1), first = num(guess ? Number(guess[1]) : 1), last = num('');
  last.required = false;
  const m = openModal(h('div.stack.pad', h('h2', 'Bestand plaatsen'), h('div.codebox', h('span.grow', { style: { wordBreak: 'break-all' } }, f.path)),
    show && h('div.row.wrap', h('label.field', h('span', 'Seizoen'), season), h('label.field', h('span', 'Aflevering'), first), h('label.field', h('span', 't/m (optioneel)'), last)),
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
  const inputs = { title: text('title', { required: true }), year: text('year', { type: 'number', min: 1870, max: 2200 }), sort_title: text('sort_title', { placeholder: 'Zelfde als de titel' }), genres: h('input.input', { value: d.genres.join(', ') }), overview: h('textarea.input', { rows: 5, value: d.overview || '', style: { height: 'auto', padding: '10px 12px' } }) };
  const read = { title: () => inputs.title.value.trim(), year: () => (inputs.year.value === '' ? null : Number(inputs.year.value)), sort_title: () => inputs.sort_title.value.trim(), genres: () => inputs.genres.value.split(',').map((x) => x.trim()).filter(Boolean), overview: () => inputs.overview.value.trim() };
  const was = Object.fromEntries(Object.entries(read).map(([f, fn]) => [f, JSON.stringify(fn())]));
  const locks = Object.fromEntries(d.fields.map((f) => [f, h('input', { type: 'checkbox', checked: d.locked.includes(f) })]));
  // What is changed here is meant to stay.
  for (const f of Object.keys(inputs)) inputs[f].addEventListener('input', () => { if (JSON.stringify(read[f]()) !== was[f]) locks[f].checked = true; });
  const m = openModal(h('form.stack.pad', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => {
    const body = { locked: d.fields.filter((f) => locks[f].checked) };
    for (const f of Object.keys(inputs)) if (JSON.stringify(read[f]()) !== was[f]) body[f] = read[f]();
    await api(`/api/admin/titles/${id}/metadata`, { method: 'PUT', body }); toast('Opgeslagen'); m.close(); onDone(id);
  }); } }, h('h2', 'Gegevens aanpassen'),
    h('div.row.wrap', h('span.muted.grow', d.imdbId ? `Gekoppeld aan ${d.imdbId}${d.pinned ? ', door jou gekozen' : ''}` : d.tmdbId ? `Gekoppeld aan TMDB ${d.tmdbId}` : 'Nog nergens aan gekoppeld'),
      h('button.btn.sm', { type: 'button', onclick: () => { m.close(); matchDialog({ id, kind: d.kind, title: d.title, year: d.year }, onDone); } }, icon('link'), 'Andere titel kiezen')),
    Object.entries(inputs).map(([f, el]) => h('label.field', h('span', FIELD[f]), el, f === 'genres' && h('small', 'Met komma’s ertussen.'))),
    h('div.field', h('span', 'Vastgezet: deze gegevens veranderen niet meer vanzelf'), h('div.row.wrap', { style: { gap: '6px 16px' } }, d.fields.map((f) => h('label.row', { style: { gap: '6px' } }, locks[f], h('span', FIELD[f] || f))))),
    d.files.length > 0 && h('details', h('summary', { style: { cursor: 'pointer' } }, `Bestanden (${d.files.length})`), h('div.list', { style: { marginTop: '10px' } }, d.files.map((f) => h('div.list-item', h('div.grow', h('small', { style: { wordBreak: 'break-all' } }, f.path), !f.available && h('span.badge.warn', 'Niet gevonden')),
      f.available && h('button.btn.sm', { type: 'button', onclick: () => { m.close(); placeDialog({ path: f.path, name: f.path.split('/').pop(), type: d.kind === 'show' ? 'shows' : 'movies' }, onDone); } }, 'Verplaatsen'),
      f.pinned && h('button.btn.sm', { type: 'button', onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/library/assign', { method: 'POST', body: { path: f.path, auto: true } }); toast('De naam bepaalt weer waar dit bestand hoort'); m.close(); onDone(); }) }, 'Weer automatisch'))))),
    h('button.btn.primary', 'Opslaan')));
}

// ---------------------------------------------------------------------------
// The "to look at" page
// ---------------------------------------------------------------------------
export function reviewPanel() {
  const box = h('div.stack');
  async function draw() {
    let u, g; try { [u, g] = await Promise.all([api('/api/admin/library/unmatched'), api('/api/admin/library/missing')]); } catch (e) { box.replaceChildren(h('p.muted', e.message)); return; }
    const files = u.files.filter((f) => f.reason !== 'unreadable-folder'), folders = u.files.filter((f) => f.reason === 'unreadable-folder');
    const days = h('input.input', { type: 'number', min: 0, max: 3650, value: g.missingDays, style: { maxWidth: '110px' } });
    const ep = (f) => (f.season != null ? ` · S${f.season} A${f.episode}` : '');
    const clean = (what, title, text, ok) => async (e) => { const btn = e.currentTarget; if (await confirmDialog(title, text, ok)) act(btn, async () => { const r = await api('/api/admin/library/cleanup', { method: 'POST', body: { what } }); toast(`${r.removed} opgeruimd`); draw(); }); };
    const section = (title, count, lead, ...rest) => h('div.section', h('h2', title, count > 0 && h('span.badge.warn', String(count))), h('p.muted', { style: { marginBottom: '10px' } }, lead), rest);
    box.replaceChildren(guardNotes(g.guards, draw),
      folders.length > 0 && h('div.note.warn', h('b', 'Mappen die Kinoko niet kan lezen'), folders.map((f) => h('div', { style: { wordBreak: 'break-all' } }, f.path))),
      section('Niet herkende bestanden', files.length, files.length ? 'Kies per bestand wat het is, of geef het een duidelijke naam en scan opnieuw.' : 'Alles in je mappen is herkend.',
        files.length > 0 && h('div.list', files.map((f) => h('div.list-item', h('div.grow', h('b', { style: { wordBreak: 'break-all' } }, f.name), h('small', f.message), h('small', { style: { wordBreak: 'break-all' } }, f.path)), f.reason !== 'unreadable' && h('button.btn.sm', { onclick: () => placeDialog(f, draw) }, 'Plaatsen'))))),
      section('Titels zonder gegevens', u.titles.length, u.titles.length ? 'Hier is geen film of serie bij gevonden. Kies de juiste, of vul zelf iets in.' : 'Alle titels hebben gegevens.',
        u.titles.length > 0 && h('div.list', u.titles.map((t) => h('div.list-item', h('div.grow', h('b', nameOf(t)), h('small', t.kind === 'movie' ? 'Film' : 'Serie')), h('button.btn.sm', { onclick: () => matchDialog(t, draw) }, 'Koppelen'), h('button.btn.sm', { onclick: () => metadataDialog(t.id, draw) }, 'Zelf invullen'))))),
      section('Niet gevonden op schijf', g.missing.files + g.missing.tracks, g.missing.files + g.missing.tracks ? 'Deze bestanden zijn weg. Komen ze terug, ook onder een andere naam, dan gaat alles verder waar het was.' : 'Er ontbreken geen bestanden.',
        g.files.length > 0 && h('div.list', g.files.map((f) => h('div.list-item', h('div.grow', h('b', `${f.title}${ep(f)}`), h('small', { style: { wordBreak: 'break-all' } }, f.path)), h('span.badge', f.elsewhere ? 'andere versie aanwezig' : `sinds ${fmtDate(f.since)}`)))),
        g.missing.tracks > 0 && h('p.muted', `En ${plural(g.missing.tracks, 'muzieknummer', 'muzieknummers')}.`),
        h('div.row.wrap', { style: { marginTop: '12px' } }, h('label.row', h('span', 'Zelf opruimen na'), days, h('span', 'dagen (0 = nooit)')), h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/library/settings', { method: 'PUT', body: { missingDays: days.value === '' ? null : Number(days.value) } }); toast('Opgeslagen'); }) }, 'Opslaan'),
          g.missing.files + g.missing.tracks > 0 && h('button.btn.danger', { onclick: clean('missing', 'Ontbrekende bestanden vergeten?', 'Doe dit niet als alleen een schijf of netwerkmap los is. Wat er bekeken is, blijft bewaard; likes en plekken in afspeellijsten van ontbrekende nummers niet.', 'Opruimen') }, 'Nu opruimen'))),
      g.keptTitles.length > 0 && section('Bewaard kijkgedrag', g.keptTitles.length, 'Deze titels hebben geen bestand meer, maar iemand heeft ze bekeken of op een lijst staan. Ze zijn voor niemand zichtbaar en pakken de draad weer op als het bestand terugkomt.',
        h('p.muted', g.keptTitles.slice(0, 40).map(nameOf).join(', ') + (g.keptTitles.length > 40 ? '…' : '')),
        h('button.btn.danger', { style: { marginTop: '10px' }, onclick: clean('kept', 'Kijkgedrag wissen?', 'Voortgang, kijktijd en lijstplekken van deze titels worden voor alle gebruikers definitief gewist.', 'Wissen') }, 'Wissen')),
      h('div.row', h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/library/reidentify', { method: 'POST' }); toast('Alle bestandsnamen worden opnieuw gelezen'); }) }, icon('refresh'), 'Alle namen opnieuw lezen')));
  }
  draw();
  return box;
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
  if (!(await confirmDialog('Back-up terugzetten?', `Alles gaat terug naar ${what}: accounts, voortgang, lijsten en instellingen. Kinoko maakt eerst een kopie van nu. Iedereen moet daarna opnieuw inloggen.`, 'Terugzetten'))) return;
  const box = h('div.stack', h('h2', 'Back-up controleren…'), h('p.muted', 'Even geduld.')), m = openModal(box, { small: true });
  try {
    const res = await fetch('/api/admin/backups/restore', { method: 'POST', headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': source.file ? 'application/octet-stream' : 'application/json' }, body: source.file || JSON.stringify({ name: source.name }) });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(r.error || `Fout ${res.status}`);
    if (r.restart === 'automatic') { waitForRestart(box); return; }
    box.replaceChildren(h('h2', 'De back-up staat klaar'), h('p', r.message), h('button.btn.primary', { onclick: () => m.close() }, 'Begrepen')); onDone();
  } catch (e) { m.close(); toast(e.message, 'bad'); }
}
