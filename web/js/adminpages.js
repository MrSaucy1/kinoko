// The pages of the admin GUI, one function each. `ui` (admin.js) shows them, makes rows from the register and saves.
import { api, h, icon, state, go, openModal, openMenu, toast, act, copyText, confirmDialog, askDialog, emptyState, fmtDate, fmtSize, toggle, select, linkTo } from './core.js';
import { libraryList, reviewPage, restoreBackup } from './library.js';
import { meters, streamLine, portNote } from './admin.js';

const n = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const put = (path) => (body) => api(path, { method: 'PUT', body });
const number = (value, props = {}) => h('input.input.short', { type: 'number', inputMode: 'numeric', value: value ?? '', ...props });
const unit = (input, word) => h('span.unit', input, word);
/** A switch that is stored at once, and goes back when that fails. */
const direct = (on, save, props) => toggle(on, (e) => { const box = e.target, now = box.checked; act(null, async () => { try { await save(now); toast('Bewaard'); } catch (err) { box.checked = !now; throw err; } }); }, props);
const pick = (options, value, save, props) => { let was = value; return select(options, value, (e) => { const box = e.target; act(null, async () => { try { await save(box.value); was = box.value; toast('Bewaard'); } catch (err) { box.value = was; throw err; } }); }, props); };
const add = (label, onclick) => h('button.btn.primary', { onclick }, icon('plus'), label);
const more = (label, items) => { const b = h('button.icon-btn', { 'aria-label': `Meer over ${label}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => openMenu(b, items) }, icon('more')); return b; };
const copy = (text, said, label = 'Kopiëren') => h('button.icon-btn', { type: 'button', 'aria-label': label, onclick: () => copyText(text, said) }, icon('copy'));
/** Asks first, then removes, then draws again. */
const removal = (ui, title, text, ok, path) => async () => { if (await confirmDialog(title, text, ok)) act(null, async () => { await api(path, { method: 'DELETE' }); await ui.redraw(); }); };
/** A dialog with a form; `send` runs when it is sent and may refuse with an error, which is shown at the form. */
function formDialog(title, lead, fields, ok, send, small = true) {
  const problem = h('p.err.hide', { role: 'alert' });
  const m = openModal(h('form.stack', { onsubmit: (e) => { e.preventDefault(); problem.classList.add('hide'); act(e.submitter, async () => { try { await send(); } catch (err) { problem.textContent = err.message; problem.classList.remove('hide'); return; } m.close(); }); } }, h('h2', title), lead && h('p.muted', lead), fields, problem, h('div.foot', h('button.btn', { type: 'button', onclick: () => m.close() }, 'Annuleren'), h('button.btn.primary', ok))), { small });
  const first = m.modal.querySelector('input, select, textarea'); if (first) first.focus(); return m;
}
const AGES = [[0, 'Alleen AL (alle leeftijden)'], [6, 'Tot en met 6 jaar'], [9, 'Tot en met 9 jaar'], [12, 'Tot en met 12 jaar'], [14, 'Tot en met 14 jaar'], [16, 'Tot en met 16 jaar'], [18, 'Tot en met 18 jaar']];
const LIMITS = [['', 'Geen limiet'], ['1080', '1080p (8 Mbps)'], ['720', '720p (4 Mbps)'], ['480', '480p (1,5 Mbps)'], ['360', '360p (0,7 Mbps)']];
const helperNote = (text) => h('div.note.warn', text);

async function activity(ui) {
  await ui.load(async () => {
    const d = await api('/api/admin/activity'), s = d.system;
    const stopStream = async (p) => { const message = await askDialog({ title: `Stream van ${p.user} stoppen?`, text: `${p.title} stopt meteen. Je kunt er een bericht bij zetten.`, label: 'Bericht voor de kijker (mag leeg blijven)', ok: 'Stream stoppen', empty: true }); if (message === null) return; act(null, async () => { await api(`/api/admin/activity/${p.id}/stop`, { method: 'POST', body: { message } }); toast('Stream gestopt'); await ui.redraw(); }); };
    ui.show(ui.section('Drukte', meters(d), h('p.muted.small', { style: { marginTop: '12px' } }, `Belasting ${String(s.load[0]).replace('.', ',')} op ${n(s.cores, 'kern', 'kernen')}. Ververst elke drie seconden.`)),
      ui.section('Nu aan het kijken', d.streams.length ? h('ul.list', d.streams.map((p) => h('li', h('div.grow', h('b', `${p.user}: ${p.title}${p.episode ? `, ${p.episode}` : ''}`), h('small', streamLine(p)), p.duration > 0 && h('div.progress', { style: { marginTop: '8px', maxWidth: '360px' } }, h('i', { style: { transform: `scaleX(${Math.min(1, p.position / p.duration)})` } }))), h('div.acts', h('button.btn', { 'aria-label': `Stream van ${p.user} stoppen`, onclick: () => stopStream(p) }, 'Stoppen'))))) : h('p.muted', 'Er kijkt nu niemand.')),
      d.transcodes.length > 0 && ui.section('Omzettingen', h('ul.list', d.transcodes.map((t) => h('li', h('div.grow', h('b.break', t.file), h('small', [t.user, t.height ? `${t.height}p` : null, t.pipeline || 'begint', t.hdr ? 'HDR naar gewoon beeld' : null, t.queued ? 'in de rij' : t.running ? (t.paused ? 'loopt vooruit, even gepauzeerd' : 'bezig') : 'wacht'].filter(Boolean).join(', '))),
        h('div.acts', h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api(`/api/admin/activity/transcodes/${t.id}/stop`, { method: 'POST', body: {} }); toast('Omzetting gestopt'); await ui.redraw(); }) }, 'Stoppen')))))));
    return true;
  }, 3000);
}

const folders = (ui) => libraryList(ui);

async function details(ui) {
  await ui.load(async () => {
    const [d, ages, m, x] = await Promise.all([api('/api/admin/metadata'), api('/api/admin/ratings'), api('/api/admin/music'), api('/api/admin/music/extras')]), save = put('/api/admin/metadata'), hasMusic = m.counts.tracks || m.counts.albums;
    const label = (a) => (a === null ? 'onbekend' : a === 0 ? 'AL' : String(a));
    ui.show(h('p', { style: { maxWidth: '62ch', marginTop: '24px' } }, 'Dit gaat vanzelf. Kinoko leest eerst .nfo-bestanden en posters in je eigen mappen. Wat ontbreekt komt uit Cinemeta en Wikidata, gratis en zonder sleutel.'),
      d.unmatched.length > 0 && h('div.note.warn', { style: { marginTop: '16px' } }, `${n(d.unmatched.length, 'titel heeft', 'titels hebben')} nog geen gegevens. `, h('a', { href: '/beheer/nakijken' }, 'Nakijken')),
      ui.section('Films en series', ui.row('tmdbKey', ui.field('tmdbKey', h('input.input', { value: d.tmdbKey, autocomplete: 'off', spellcheck: false }), save)),
        ui.row('lang', pick([['nl-NL', 'Nederlands'], ['en-US', 'Engels'], ['de-DE', 'Duits'], ['fr-FR', 'Frans'], ['es-ES', 'Spaans'], ['tr-TR', 'Turks']], d.lang, (lang) => save({ tmdbKey: d.tmdbKey, lang }))),
        ui.row('refreshMeta', h('button.btn', { onclick: async (e) => { const b = e.currentTarget; if (await confirmDialog('Alles opnieuw ophalen?', 'Bij een grote bibliotheek duurt dit even. Je kunt ondertussen gewoon kijken.', 'Opnieuw ophalen')) act(b, async () => { await api('/api/admin/metadata/refresh', { method: 'POST', body: { all: true } }); toast('Kinoko haalt alles opnieuw op'); }); } }, 'Opnieuw ophalen'))),
      hasMusic && ui.section('Muziek', h('p.muted', `${m.counts.artists} artiesten, ${m.counts.albums} albums, ${m.counts.tracks} nummers. ${m.counts.noCover ? `${n(m.counts.noCover, 'album heeft', 'albums hebben')} geen hoes.` : 'Alle albums hebben een hoes.'}${m.state.running ? ` Bezig met opzoeken: ${m.state.done} van ${m.state.total}.` : ''}`),
        ui.row('musicOnline', direct(m.online, (online) => api('/api/admin/music', { method: 'PUT', body: { online } }))), ui.row('lyricsOnline', direct(x.lyricsOnline, (lyricsOnline) => api('/api/admin/music/extras', { method: 'PUT', body: { lyricsOnline } }))),
        m.counts.noCover > 0 && m.online && h('div', { style: { marginTop: '16px' } }, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/music', { method: 'PUT', body: { retry: true } }); toast('Kinoko zoekt opnieuw'); await ui.redraw(); }) }, 'Ontbrekende hoezen nu zoeken'))),
      ui.section('Leeftijden', h('p.muted', { style: { maxWidth: '62ch' } }, 'Kijkwijzer: AL, 6, 9, 12, 14, 16 of 18. Per gebruiker stel je bij Gebruikers in tot welke leeftijd iemand mag kijken.'), h('p', { style: { marginTop: '8px' } }, ages.counts.map((c) => `${label(c.age)}: ${c.n}`).join('   ')),
        ages.unrated.length ? h('details.adv', h('summary', icon('right'), `${n(ages.unrated.length, 'titel', 'titels')} zonder leeftijd zelf instellen`), h('ul.list', ages.unrated.map((t) => h('li', h('div.grow', h('b', t.title), h('small', [t.kind === 'show' ? 'Serie' : 'Film', t.year].filter(Boolean).join(', '))),
          pick([['', 'Onbekend'], [0, 'AL'], ...[6, 9, 12, 14, 16, 18].map((v) => [v, v])], '', (v) => api(`/api/admin/titles/${t.id}/age`, { method: 'PUT', body: { age: v === '' ? null : Number(v) } }), { 'aria-label': `Leeftijd voor ${t.title}`, className: 'input auto' }))))) : h('p.muted', 'Alle titels hebben een leeftijd.')),
      h('p.muted.small', { style: { marginTop: '40px' } }, 'This product uses the TMDB API but is not endorsed or certified by TMDB. ', h('a', { href: 'https://www.themoviedb.org', target: '_blank', rel: 'noopener' }, 'themoviedb.org')));
  });
}

async function requests(ui) {
  const STATUS = { pending: 'Wacht op jou', approved: 'Goedgekeurd', declined: 'Afgewezen', available: 'Staat in de bibliotheek' };
  await ui.load(async () => {
    const d = await api('/api/admin/requests');
    const decide = (r, status) => async (e) => {
      const btn = e && e.currentTarget; let note = '';
      if (status === 'declined') { note = await askDialog({ title: `${r.title} afwijzen?`, text: `${r.user} krijgt hiervan bericht.`, label: 'Reden (mag leeg blijven)', ok: 'Verzoek afwijzen', empty: true }); if (note === null) return; }
      act(btn, async () => { const x = await api(`/api/admin/requests/${r.id}`, { method: 'PUT', body: { status, note } }); toast(x.forwardError ? `Goedgekeurd, maar doorsturen mislukte: ${x.forwardError}` : x.forwarded ? `Goedgekeurd en doorgestuurd naar ${x.forwarded === 'radarr' ? 'Radarr' : 'Sonarr'}` : status === 'approved' ? 'Goedgekeurd' : 'Afgewezen', x.forwardError ? 'bad' : ''); await ui.redraw(); });
    };
    const line = (r) => h('li', r.poster ? h('img.cover', { src: r.poster, alt: '' }) : h('span.cover.none'), h('div.grow', h('b', `${r.title}${r.year ? ` (${r.year})` : ''}`), h('small', `${r.kind === 'show' ? 'Serie' : 'Film'}, gevraagd door ${r.user} op ${fmtDate(r.created_at)}. ${STATUS[r.status]}${r.forwarded ? ' en doorgestuurd' : ''}.${r.note ? ` “${r.note}”` : ''}${r.onServer ? ' Staat al op deze server, maar de aanvrager heeft er geen toegang toe.' : ''}`), r.forwardError && h('small.err', `Doorsturen mislukt: ${r.forwardError}`)),
      h('div.acts', r.status !== 'available' && r.status !== 'approved' && h('button.btn', { 'aria-label': `${r.title} goedkeuren`, onclick: decide(r, 'approved') }, 'Goedkeuren'), more(r.title, [r.status === 'pending' && { label: 'Afwijzen', icon: 'x', onclick: decide(r, 'declined') }, { label: 'Uit de lijst halen', icon: 'trash', danger: true, onclick: () => act(null, async () => { await api(`/api/admin/requests/${r.id}`, { method: 'DELETE' }); await ui.redraw(); }) }])));
    const open = d.requests.filter((r) => r.status === 'pending'), rest = d.requests.filter((r) => r.status !== 'pending');
    ui.show(d.requests.length ? [ui.section('Wacht op jou', open.length ? h('ul.list', open.map(line)) : h('p.muted', 'Er wacht niets.')), rest.length > 0 && ui.section('Afgehandeld', h('ul.list', rest.map(line)))] : emptyState('Nog geen verzoeken', 'Gebruikers kunnen films en series aanvragen via hun accountmenu. Ze komen dan hier te staan.'),
      !d.radarr.url && !d.sonarr.url && h('p.muted', { style: { marginTop: '32px' } }, 'Gebruik je Radarr of Sonarr? Dan gaat een goedgekeurd verzoek vanzelf door. ', h('a', { href: '/beheer/radarr-sonarr' }, 'Instellen')));
  });
}

async function arr(ui) {
  await ui.load(async () => {
    const d = await api('/api/admin/requests'), save = put('/api/admin/requests/settings'), hook = d.hookPath ? location.origin + d.hookPath : null, again = (body, said) => act(null, async () => { await save(body); if (said) toast(said); await ui.redraw(); });
    // Address and key belong together: one that changes is sent with the other.
    const pair = (which, example) => { const url = h('input.input', { value: d[which].url, placeholder: example, 'aria-label': 'Adres', inputMode: 'url' }), key = h('input.input', { value: d[which].key, placeholder: 'API-sleutel', 'aria-label': 'API-sleutel', autocomplete: 'off' }), send = () => save({ [which]: { url: url.value, key: key.value } }); ui.field('url', url, send); ui.field('key', key, send); return ui.row(which, h('div.stack.tight', { style: { width: '100%' } }, url, key), { full: true }); };
    ui.show(ui.section('Waar ze staan', pair('radarr', 'http://192.168.1.10:7878'), pair('sonarr', 'http://192.168.1.10:8989'), h('p.muted.small', { style: { marginTop: '12px' } }, 'Kinoko gebruikt de eerste map en het eerste kwaliteitsprofiel dat daar is ingesteld.')),
      ui.section('Terug naar Kinoko', ui.row('arrHook', hook ? h('div.grow', h('div.codebox', h('span.grow', hook), copy(hook, 'Adres gekopieerd', 'Adres kopiëren')), h('div.row.wrap', { style: { marginTop: '8px' } }, h('button.btn', { onclick: async () => { if (await confirmDialog('Nieuw adres maken?', 'Het oude adres werkt daarna niet meer. Pas het aan in Radarr en Sonarr.', 'Nieuw adres maken')) again({ newHook: true }); } }, 'Nieuw adres'), h('button.btn.danger', { onclick: () => again({ removeHook: true }, 'Staat uit') }, 'Uitzetten'))) : h('button.btn', { onclick: () => again({ newHook: true }) }, 'Aanzetten'), { full: !!hook })),
      ui.advanced(ui.row('pathMap', ui.field('pathMap', h('textarea.input', { rows: 2, placeholder: '/movies = /mnt/media/films' }, d.pathMap), save), { full: true })));
  });
}

async function archive(ui) {
  await ui.load(async () => {
    const d = await api('/api/admin/archive');
    const create = () => { const name = h('input.input', { maxLength: 80, required: true, placeholder: 'Kookkanaal' }), url = h('input.input', { required: true, inputMode: 'url', placeholder: 'https://www.youtube.com/@kanaal' }), kind = select([['video', 'Beeld en geluid'], ['audio', 'Alleen geluid (podcast, muziek)']], 'video'), max = number(20, { min: 1, max: 200 });
      formDialog('Wat wil je bewaren?', 'Een kanaal, playlist of podcast. Bewaar alleen wat je mag bewaren.', [h('label.field', h('span', 'Adres'), url), h('label.field', h('span', 'Naam'), name), h('label.field', h('span', 'Wat ophalen'), kind), h('label.field', h('span', 'Hoeveel per keer'), unit(max, 'nieuwste'))], 'Toevoegen', async () => { await api('/api/admin/archive', { method: 'POST', body: { name: name.value, url: url.value, kind: kind.value, maxItems: Number(max.value) } }); toast('Toegevoegd'); await ui.redraw(); }); };
    ui.title('Archief', 'Bewaar kanalen en playlists in je eigen bibliotheek. Kinoko haalt geregeld op wat nieuw is.', add('Bron toevoegen', create));
    ui.show(!d.installed && helperNote(d.helper ? 'yt-dlp is nog niet geïnstalleerd. Zonder dat programma kan Kinoko niets ophalen.' : 'yt-dlp ontbreekt. De beheerhulp is er op deze server ook niet; zet yt-dlp dan zelf in /usr/local/bin.'),
      ui.section('Bronnen', d.state.running && h('p.muted', { role: 'status' }, `Bezig met ${d.state.source}: ${d.state.done} van ${d.state.total}`), d.sources.length ? h('ul.list', d.sources.map((s) => h('li', h('div.grow', h('b', s.name), h('small.break', `${s.kind === 'audio' ? 'Geluid' : 'Beeld en geluid'}, ${s.url}`), h('small', `${s.items} opgehaald, ${s.lastRun ? `laatst op ${fmtDate(s.lastRun)}` : 'nog niet opgehaald'}`), s.lastError && h('small.err', s.lastError)), h('div.acts', h('button.btn', { 'aria-label': `${s.name} verwijderen`, onclick: removal(ui, `${s.name} verwijderen?`, 'Wat al is opgehaald blijft in de bibliotheek staan.', 'Bron verwijderen', `/api/admin/archive/${s.id}`) }, 'Verwijderen'))))) : emptyState('Nog geen bronnen', 'Voeg een kanaal of playlist toe, dan bewaart Kinoko wat er nieuw bij komt.'),
        d.sources.length > 0 && h('div', { style: { marginTop: '16px' } }, h('button.btn', { disabled: !d.installed || d.state.running, onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/archive/run', { method: 'POST' }); toast('Het ophalen is begonnen'); await ui.redraw(); }) }, icon('refresh'), 'Nu ophalen'))),
      ui.section('Instellingen', ui.row('archiveHours', unit(ui.field('hours', number(d.hours, { min: 1, max: 720 }), put('/api/admin/archive')), 'uur'), { help: `Zo vaak kijkt Kinoko of er iets nieuws is. Bestanden komen in ${d.dir}.` }),
        ui.row('ytdlp', d.helper ? h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/archive/ytdlp', { method: 'POST', body: { update: d.installed } }); toast(`yt-dlp ${r.version}`); await ui.redraw(); }) }, d.installed ? 'Bijwerken' : 'Installeren') : h('span.muted', d.installed ? 'Geïnstalleerd' : 'Niet gevonden'), { help: `Het programma dat ophaalt${d.installed ? `, versie ${d.version || 'onbekend'}` : ''}. Sites veranderen vaak: werkt ophalen niet meer, werk het dan bij.` })));
    return d.state.running;
  }, 5000);
}

async function users(ui) {
  if (ui.sub) { await user(ui); return; }
  await ui.load(async () => {
    const d = await api('/api/admin/users'), link = (c) => linkTo(`/join/${c}`);
    const sum = (u) => (u.role === 'admin' ? 'Beheerder, ziet alles' : [u.allLibraries ? 'Alle mappen' : `${u.libraries.length} van ${n(d.libraries.length, 'map', 'mappen')}`, u.maxQuality ? `tot ${u.maxQuality}p` : null, u.maxAge !== null && u.maxAge !== undefined ? `tot en met ${u.maxAge === 0 ? 'AL' : `${u.maxAge} jaar`}` : null].filter(Boolean).join(', '));
    ui.title('Gebruikers', 'Iedereen heeft een eigen account met eigen voortgang, lijsten en aanbevelingen.', h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/users/invite', { method: 'POST' }); await copyText(link(r.code), 'Uitnodiging gekopieerd'); await ui.redraw(); }) }, icon('link'), 'Iemand uitnodigen'));
    ui.show(ui.section('', h('ul.list', d.users.map((u) => h('li.whole', h('a.row.grow', { href: `/beheer/gebruikers/${u.id}`, style: { gap: '16px' } }, h('span.avatar', u.name[0]), h('span.grow', h('b', u.name, u.id === state.user.id && h('span.muted', { style: { fontWeight: 400 } }, ' (jij)')), h('small', `${sum(u)}${u.twoFactor ? '. Tweestapsverificatie aan' : ''}`)), icon('right')))))),
      d.invites.length > 0 && ui.section('Openstaande uitnodigingen', h('p.muted', 'Wie de link opent kiest zelf een naam en wachtwoord. Een link werkt één keer en is zeven dagen geldig.'), h('ul.list', d.invites.map((i) => h('li', h('span.grow.mono', link(i.code)), h('div.acts', copy(link(i.code), 'Link gekopieerd', 'Link kopiëren'), h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api(`/api/admin/users/invite/${i.code}`, { method: 'DELETE' }); toast('Uitnodiging ingetrokken'); await ui.redraw(); }) }, 'Intrekken')))))));
  });
}
async function user(ui) {
  await ui.load(async () => {
    const d = await api('/api/admin/users'), u = d.users.find((x) => String(x.id) === ui.sub), back = h('a.btn', { href: '/beheer/gebruikers' }, icon('back'), 'Alle gebruikers');
    if (!u) { ui.title('Gebruiker', '', back); ui.show(emptyState('Deze gebruiker is er niet (meer)', '')); return; }
    const save = put(`/api/admin/users/${u.id}`), mine = u.id === state.user.id, kinds = { movies: 'films', shows: 'series', music: 'muziek' };
    ui.title(u.name, u.role === 'admin' ? 'Beheerder. Ziet alle mappen en kan alles instellen.' : `Kijker sinds ${fmtDate(u.created_at)}.`, back);
    const row = (label, help, control, full) => h(`div.setting${full ? '.full' : ''}`, h('span.label', label), help && h('p', help), h('div.control', control));
    const boxes = d.libraries.map((l) => [l.id, h('input', { type: 'checkbox', checked: u.libraries.includes(l.id), onchange: () => act(null, async () => { await save({ libraries: boxes.filter(([, b]) => b.checked).map(([id]) => id) }); toast('Bewaard'); }) }), `${l.name} (${kinds[l.type]})`]);
    const libs = h('div', boxes.map(([, b, name]) => h('label.check', b, name))), kids = h('div'), sync = (all) => { libs.classList.toggle('hide', all); }, syncAge = (v) => kids.classList.toggle('hide', v === '');
    const age = u.maxAge === null || u.maxAge === undefined ? '' : String(u.maxAge); sync(u.allLibraries); syncAge(age);
    kids.append(row('Titels zonder leeftijd ook verbergen', 'Veiliger, maar er valt dan soms een kinderfilm weg.', direct(u.hideUnrated !== false, (hideUnrated) => save({ hideUnrated }), { 'aria-label': 'Titels zonder leeftijd ook verbergen' })), row('Eenvoudige home voor kinderen', 'Alleen verder kijken, nieuw, de eigen lijst en een paar genres.', direct(!!u.kidsHome, (kidsHome) => save({ kidsHome }), { 'aria-label': 'Eenvoudige home voor kinderen' })));
    ui.show(u.role !== 'admin' && ui.section('Wat iemand ziet', h('p.muted', 'Wat uit staat bestaat voor deze gebruiker niet: niet op home, niet bij zoeken en niet bij samen kijken.'), row('Alle mappen', 'Ook mappen die er later bij komen.', direct(u.allLibraries, async (allLibraries) => { await save({ allLibraries }); sync(allLibraries); }, { 'aria-label': 'Alle mappen' })), libs,
        row('Titels van gekoppelde servers', '', direct(u.allowPeers, (allowPeers) => save({ allowPeers }), { 'aria-label': 'Titels van gekoppelde servers' })), row('Leeftijd', 'Alles boven deze leeftijd wordt overal verborgen. Live tv is dan ook uit.', pick([['', 'Geen grens'], ...AGES], age, async (v) => { await save({ maxAge: v === '' ? null : Number(v) }); syncAge(v); }, { 'aria-label': 'Leeftijdsgrens' })), kids),
      ui.section('Afspelen', row('Hoogste kwaliteit', 'Handig als je internetverbinding naar buiten niet snel is. Thuis en buiten geldt dezelfde grens.', pick(LIMITS, u.maxQuality || '', (maxQuality) => save({ maxQuality }), { 'aria-label': 'Hoogste kwaliteit' }))),
      ui.section('Account', row('Tweestapsverificatie', u.twoFactor ? mine ? 'Staat aan. Uitzetten doe je bij Voorkeuren.' : 'Staat aan. Is iemand zijn telefoon kwijt, dan kun je het hier uitzetten; daarna volstaat het wachtwoord.' : 'Staat uit. De gebruiker zet het zelf aan bij Voorkeuren.', u.twoFactor && !mine ? h('button.btn', { onclick: async () => { if (await confirmDialog(`Tweestapsverificatie van ${u.name} uitzetten?`, `${u.name} logt daarna weer in met alleen het wachtwoord en kan het opnieuw instellen.`, 'Uitzetten')) act(null, async () => { await save({ reset2fa: true }); toast('Tweestapsverificatie staat uit'); await ui.redraw(); }); } }, 'Uitzetten') : h('span.muted', u.twoFactor ? 'Aan' : 'Uit')),
        !mine && row('Account verwijderen', 'De kijkgeschiedenis en lijsten van deze gebruiker verdwijnen mee.', h('button.btn.danger', { onclick: async () => { if (await confirmDialog(`${u.name} verwijderen?`, `${u.name} kan niet meer inloggen en de kijkgeschiedenis wordt gewist. Dit kan niet ongedaan worden gemaakt.`, 'Gebruiker verwijderen')) act(null, async () => { await api(`/api/admin/users/${u.id}`, { method: 'DELETE' }); toast(`${u.name} is verwijderd`); go('/beheer/gebruikers'); }); } }, 'Verwijderen'))));
  });
}

async function transcoding(ui) {
  await ui.load(async () => {
    const [d, m, x] = await Promise.all([api('/api/admin/transcoding'), api('/api/admin/music'), api('/api/admin/music/extras')]), hw = d.hardware, save = put('/api/admin/transcoding'), l = d.limits, names = Object.entries(hw.backends || {}), now = d.active === 'none' ? 'processor' : hw.backends[d.active].label;
    const options = [['auto', `Automatisch (nu: ${now})`], ...names.filter(([id, b]) => b.available || d.choice === id).map(([id, b]) => [id, b.available ? b.label : `${b.label}, niet gevonden`]), ['none', 'Alleen de processor']];
    const send = (v) => save(Object.fromEntries(Object.entries(v).map(([k, y]) => [k, y || 0]))), lim = (key, field, auto, max) => ui.field(field, number(l.set[key] || '', { min: 1, max, placeholder: String(auto) }), send);
    ui.show(!hw.ffmpeg && h('div.note.bad', 'ffmpeg is niet gevonden. Installeer het op de server; zonder kan Kinoko niet scannen of omzetten.'),
      ui.section('Hoe er wordt omgezet', ui.row('hwaccel', pick(options, d.choice, async (choice) => { await save({ choice }); ui.redraw(); }), { help: d.active === 'none' ? 'Kinoko vond geen videokaart en gebruikt de processor. Dat werkt altijd, maar kost veel rekenkracht. Zit er wel een in, geef de container dan toegang tot /dev/dri (Intel, AMD) of de NVIDIA-driver.' : 'Omzetten gebeurt op de videokaart. Lukt dat bij een bestand niet, dan neemt de processor het vanzelf over.' }),
        ui.row('redetect', h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await save({ redetect: true }); toast('Opnieuw gezocht'); await ui.redraw(); }) }, 'Opnieuw zoeken'), { help: `Gezocht naar ${names.map(([, b]) => b.label).join(', ')}. Gevonden: ${names.filter(([, b]) => b.available).map(([, b]) => b.label).join(', ') || 'geen'}.` })),
      l && ui.section('Grenzen', ui.row('maxTranscodes', unit(lim('total', 'maxTranscodes', l.auto.total, 64), 'films'), { help: `Wie daarboven komt, krijgt de melding dat de server vol zit en kan het origineel kiezen. Laat je het leeg, dan kiest Kinoko: nu ${l.auto.total}.` })),
      d.sessions.length > 0 && ui.section('Nu bezig', h('ul.list', d.sessions.map((s) => h('li', h('div.grow', h('b.break', s.file), h('small', `${s.height}p, ${s.pipeline || 'wacht'}, ${s.running ? (s.paused ? 'gepauzeerd' : 'bezig') : 'klaar'}`)))))),
      ui.advanced(l && ui.row('maxPerUser', unit(lim('perUser', 'maxPerUser', l.auto.perUser, 64), 'films')), l && ui.row('maxMusic', unit(lim('music', 'maxMusic', l.auto.music, 16), 'nummers')), ui.row('cacheMb', unit(ui.field('cacheMb', number(m.cacheMb, { min: 100, max: 500000, required: true }), put('/api/admin/music')), 'MB')),
        ui.row('loudness', direct(x.loudness, (loudness) => api('/api/admin/music/extras', { method: 'PUT', body: { loudness } })), { help: `Meet op de achtergrond hoe hard nummers zijn die dat zelf niet aangeven.${x.loudnessState.running ? ` Bezig: ${x.loudnessState.done} van ${x.loudnessState.total}.` : x.unmeasured ? ` Nog ${x.unmeasured} te gaan.` : ''}` })));
  });
}

async function intros(ui) {
  await ui.load(async () => {
    const [d, lib] = await Promise.all([api('/api/admin/markers'), api('/api/admin/libraries')]), sum = (kind, src) => d.counts.filter((c) => c.kind === kind && (!src || c.source === src)).reduce((a, c) => a + c.n, 0), video = lib.libraries.filter((l) => l.type !== 'music');
    ui.show(ui.section("Intro's en aftiteling", h('p', `${n(sum('intro'), 'intro', "intro's")} en ${n(sum('credits', 'audio') + sum('credits', 'chapter'), 'aftiteling', 'aftitelingen')} gevonden. Daarmee werken “Intro overslaan” en het doorgaan naar de volgende aflevering.`), d.state.running && h('p.muted', { role: 'status' }, `Bezig: ${d.state.done} van ${d.state.total}`), !d.chromaprint && h('div.note.warn', { style: { marginTop: '12px' } }, 'De ffmpeg op deze server mist chromaprint. Kinoko gebruikt nu alleen hoofdstukken uit het bestand.'),
        ui.row('redetectIntros', h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/markers/redetect', { method: 'POST' }); toast('Kinoko zoekt opnieuw'); await ui.redraw(); }) }, 'Opnieuw zoeken'))),
      ui.section('Previews', ui.row('previews', h('span.muted', `${video.filter((l) => l.trickplay).length} van ${n(video.length, 'map', 'mappen')} aan`)), video.map((l) => h('div.setting', h('span.label', l.name), h('p.break', l.paths.join(', ')), h('div.control', direct(l.trickplay, (trickplay) => api(`/api/admin/libraries/${l.id}`, { method: 'PUT', body: { trickplay } }), { 'aria-label': `Plaatjes bij het spoelen voor ${l.name}` })))), !video.length && h('p.muted', 'Voeg eerst een map met films of series toe.')));
    return d.state.running;
  }, 5000);
}

async function channels(ui) {
  async function sync(s, force = false) {
    try { const r = await api(`/api/admin/iptv/${s.id}/sync`, { method: 'POST', body: { force } }); toast(n(r.channels, 'zender', 'zenders')); } catch (e) {
      // Far fewer channels than before: more often a fault at the provider than what they meant.
      if (e.status !== 409 || force) { ui.redraw(); throw e; }
      if (await confirmDialog('Veel minder zenders overnemen?', `${e.message} Favorieten blijven bewaard.`, 'Overnemen')) return sync(s, true);
    }
    return ui.redraw();
  }
  const guide = (s) => { const url = h('input.input', { value: s.epg_url || '', placeholder: s.epg_found || 'https://voorbeeld.nl/gids.xml.gz', inputMode: 'url' }); formDialog('Waar staat de programmagids?', s.epg_found ? 'Laat je het leeg, dan gebruikt Kinoko de gids die de lijst zelf noemt.' : 'Het adres van een XMLTV-gids. Daarmee zie je wat er op is en kun je uit de gids opnemen.', h('label.field', h('span', 'Adres van de gids'), url), 'Bewaren en ophalen', async () => { const r = await api(`/api/admin/iptv/${s.id}`, { method: 'PUT', body: { epgUrl: url.value } }); toast(`${r.programs} programma's gevonden`); await ui.redraw(); }); };
  const create = () => {
    const kind = select([['xtream', 'Abonnement (Xtream Codes)'], ['m3u', 'Lijst (M3U)']], 'xtream', () => draw()), name = h('input.input', { required: true, placeholder: 'Mijn zenders' }), url = h('input.input', { required: true, inputMode: 'url' }), who = h('input.input', { autocomplete: 'off' }), pass = h('input.input', { type: 'password', autocomplete: 'new-password' }), proxy = h('input', { type: 'checkbox' });
    const creds = h('div.stack', h('label.field', h('span', 'Gebruikersnaam'), who), h('label.field', h('span', 'Wachtwoord'), pass)), draw = () => { creds.classList.toggle('hide', kind.value !== 'xtream'); url.placeholder = kind.value === 'xtream' ? 'http://aanbieder.voorbeeld:8080' : 'https://voorbeeld.nl/lijst.m3u'; }; draw();
    formDialog('Welke zenders wil je toevoegen?', 'Je voegt ze één keer toe; daarna staan ze op elk apparaat.', [h('label.field', h('span', 'Soort'), kind), h('label.field', h('span', 'Naam'), name), h('label.field', h('span', 'Adres'), url), creds, h('label.check', proxy, 'Streams via deze server laten lopen, zodat kijkers je inloggegevens nooit zien')], 'Zenders ophalen', async () => { const r = await api('/api/admin/iptv', { method: 'POST', body: { name: name.value, kind: kind.value, url: url.value, username: who.value, password: pass.value, proxy: proxy.checked } }); toast(`${r.channels} zenders toegevoegd`); await ui.redraw(); });
  };
  await ui.load(async () => {
    const d = await api('/api/admin/iptv');
    ui.title('Zenders', 'Je IPTV-abonnement of M3U-lijst, voor alle apparaten tegelijk.', add('Bron toevoegen', create));
    ui.show(d.sources.length ? ui.section('', h('ul.list', d.sources.map((s) => h('li', h('div.grow', h('b', s.name), h('small', `${s.kind === 'xtream' ? 'Abonnement' : 'M3U-lijst'}, ${n(s.channels, 'zender', 'zenders')}${s.programs > 0 ? `, ${s.programs} programma's in de gids` : ''}. Bijgewerkt ${fmtDate(s.last_sync)}.`), [s.last_error, s.epg_error].filter(Boolean).map((e) => h('small.err', e))),
      h('label.row', { title: 'De stream loopt via Kinoko; inloggegevens van de aanbieder blijven op de server' }, h('small', 'Via server'), direct(s.proxy, (proxy) => api(`/api/admin/iptv/${s.id}`, { method: 'PUT', body: { proxy } }), { 'aria-label': `${s.name} via deze server` })), h('div.acts', more(s.name, [{ label: 'Nu bijwerken', icon: 'refresh', onclick: () => act(null, () => sync(s)) }, s.kind === 'm3u' && { label: 'Programmagids', icon: 'calendar', onclick: () => guide(s) }, { label: 'Verwijderen', icon: 'trash', danger: true, onclick: removal(ui, `${s.name} verwijderen?`, 'Alle zenders van deze bron verdwijnen, ook uit favorieten.', 'Bron verwijderen', `/api/admin/iptv/${s.id}`) }])))))) : emptyState('Nog geen zenders', 'Heb je een IPTV-abonnement of een M3U-lijst? Voeg die toe, dan verschijnt Live tv in het menu.'));
  });
}

async function recordings(ui) {
  const STATUS = { scheduled: 'Ingepland', recording: 'Neemt nu op', done: 'Klaar', failed: 'Mislukt', cancelled: 'Geannuleerd' };
  const time = (s) => new Date(s * 1000).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
  /** Channel first, then a programme from its guide, or a time of one's own. */
  function record() {
    const q = h('input.input', { type: 'search', placeholder: 'Naam van de zender', 'aria-label': 'Zender zoeken' }), box = h('div', h('p.muted', 'Zoek eerst de zender.')); let t;
    const m = openModal(h('div.stack', h('h2', 'Wat wil je opnemen?'), q, box)); q.focus();
    q.oninput = () => { clearTimeout(t); t = setTimeout(async () => { let r; try { r = await api(`/api/admin/dvr/channels?q=${encodeURIComponent(q.value.trim())}`); } catch (e) { box.replaceChildren(h('p.err', e.message)); return; } box.replaceChildren(r.channels.length ? h('ul.list', r.channels.map((c) => h('li', h('div.grow', h('b', c.name), h('small', c.category)), h('div.acts', h('button.btn', { onclick: (e) => act(e.currentTarget, () => guide(c)) }, 'Kiezen'))))) : h('p.muted', 'Geen zender gevonden.')); }, 300); };
    async function guide(c) {
      const g = await api(`/api/admin/dvr/guide/${c.id}`), done = async (said) => { m.close(); toast(said); await ui.redraw(); };
      const own = () => { const title = h('input.input', { value: c.name, required: true }), start = h('input.input', { type: 'datetime-local', required: true }), mins = number(60, { min: 1, max: 480, required: true }); m.close(); formDialog(`Zelf een tijd kiezen voor ${c.name}`, '', [h('label.field', h('span', 'Titel'), title), h('label.field', h('span', 'Begint om'), start), h('label.field', h('span', 'Duurt'), unit(mins, 'minuten'))], 'Opname inplannen', async () => { const s = Math.floor(new Date(start.value).getTime() / 1000); await api('/api/admin/dvr', { method: 'POST', body: { channelId: c.id, title: title.value, start: s, end: s + Number(mins.value) * 60 } }); toast('Ingepland'); await ui.redraw(); }); };
      q.value = c.name; box.replaceChildren(h('div.row.wrap', h('h3.grow', `Gids van ${c.name}`), h('button.btn', { onclick: own }, 'Zelf een tijd kiezen')), g.programs.length ? h('ul.list', g.programs.map((p) => h('li', h('div.grow', h('b', p.title), h('small', `${fmtDate(p.start)} tot ${time(p.end)}`)), h('div.acts', h('button.btn', { 'aria-label': `${p.title} opnemen`, onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/dvr', { method: 'POST', body: { channelId: c.id, title: p.title, start: p.start, end: p.end } }); await done('Ingepland'); }) }, 'Opnemen'),
        h('button.btn', { title: 'Elke uitzending met deze titel op deze zender', onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/dvr/rules', { method: 'POST', body: { channelId: c.id, match: p.title } }); await done(`Hele serie: ${n(r.scheduled, 'uitzending', 'uitzendingen')} ingepland`); }) }, 'Hele serie'))))) : h('p.muted', { style: { marginTop: '12px' } }, 'Deze zender heeft geen gids. Kies zelf een tijd.'));
    }
  }
  await ui.load(async () => {
    const d = await api('/api/admin/dvr'), save = async (v) => api('/api/admin/dvr', { method: 'PUT', body: { limitGb: v.limitGb ?? d.limitGb, keepDays: v.keepDays ?? d.keepDays, dir: v.dir ?? d.dir } });
    ui.title('Opnames', 'Neem een programma op, één keer of elke aflevering. Opnames verschijnen in je bibliotheek.', add('Opname plannen', record));
    const act2 = (r) => (r.status === 'recording' ? 'Stoppen' : r.status === 'scheduled' ? 'Annuleren' : 'Verwijderen'), drop = (r) => async (e) => { const b = e.currentTarget; if ((r.status === 'done' || r.status === 'recording') && !(await confirmDialog(r.status === 'done' ? `${r.title} verwijderen?` : `Opname van ${r.title} stoppen?`, r.status === 'done' ? 'De opname wordt van de schijf gewist.' : 'Wat al is opgenomen blijft bewaard.', r.status === 'done' ? 'Opname verwijderen' : 'Opname stoppen'))) return; act(b, async () => { await api(`/api/admin/dvr/${r.id}`, { method: 'DELETE' }); await ui.redraw(); }); };
    ui.show(d.recordings.length ? ui.section('', h('ul.list', d.recordings.map((r) => h('li', h(`span.dot-status.${{ failed: 'bad', recording: 'ok', done: 'ok' }[r.status] || 'idle'}`), h('div.grow', h('b', r.title), h('small', `${STATUS[r.status]}. ${r.channel}, ${fmtDate(r.start)}${r.size ? `, ${fmtSize(r.size)}` : ''}${r.series ? ', hele serie' : ''}`), r.error && h('small.err', r.error)), r.status !== 'cancelled' && h('div.acts', h('button.btn', { 'aria-label': `${r.title}: ${act2(r).toLowerCase()}`, onclick: drop(r) }, act2(r))))))) : emptyState('Nog geen opnames', 'Plan een opname uit de gids, of kies zelf een zender en tijd.'),
      d.rules.length > 0 && ui.section('Hele series', h('ul.list', d.rules.map((r) => h('li', h('div.grow', h('b', r.match), h('small', r.channel)), h('div.acts', h('button.btn', { 'aria-label': `${r.match} niet meer opnemen`, onclick: (e) => act(e.currentTarget, async () => { await api(`/api/admin/dvr/rules/${r.id}`, { method: 'DELETE' }); await ui.redraw(); }) }, 'Stoppen')))))),
      ui.section('Opslag', h('p.muted', `${fmtSize(d.used)} van ${d.limitGb} GB in gebruik, lopende opnames meegeteld.${d.free !== null ? ` Vrij op de schijf: ${fmtSize(d.free)}. Onder 1 GB begint er geen opname.` : ''}`), ui.row('dvrLimit', unit(ui.field('limitGb', number(d.limitGb, { min: 1, required: true }), save), 'GB')), ui.row('dvrKeep', unit(ui.field('keepDays', number(d.keepDays, { min: 0, required: true }), save), 'dagen'))),
      ui.advanced(ui.row('dvrDir', ui.field('dir', h('input.input', { value: d.dir, spellcheck: false, required: true }), save))));
    return d.recordings.some((r) => r.status === 'recording');
  }, 15000);
}

/** How this server is reached from outside. Also a step when setting up (`brief`). */
export async function remote(ui, brief = false) {
  await ui.load(async () => {
    const d = await api('/api/admin/remote'), save = async (body) => { await api('/api/admin/remote', { method: 'PUT', body }); state.user = (await api('/api/auth/me')).user; }, port = location.port || 8096, redraw = () => ui.redraw();
    const modes = [['lan', 'home', 'Alleen thuis', 'Bereikbaar in je eigen netwerk'], ['tailscale', 'lock', 'Tailscale', 'Een eigen, besloten netwerk. Veilig, zonder poorten open te zetten'], ['cloudflare', 'cloud', 'Cloudflare Tunnel', 'Je eigen domein, zonder poorten open te zetten'], ['custom', 'globe', 'Eigen domein', 'Via een reverse proxy zoals Nginx, Caddy of Traefik']];
    const box = h('div.stack'), help = !d.helper && helperNote('De beheerhulp ontbreekt op deze installatie. De knoppen hieronder werken alleen als Kinoko met het installatiescript is geïnstalleerd; je kunt de stappen ook zelf op de server uitvoeren.'), did = (text) => h('span.badge.ok', icon('check'), text);
    const url = () => { const input = ui.field('publicUrl', h('input.input', { value: d.publicUrl, placeholder: 'https://kinoko.voorbeeld.nl', inputMode: 'url' }), (v) => save({ ...v, mode: d.mode })); return ui.row('publicUrl', [input, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/remote/test', { method: 'POST', body: { url: input.value } }); toast(r.ok ? 'Kinoko is bereikbaar op dit adres' : r.reason, r.ok ? '' : 'bad'); }) }, 'Testen')].reduce((a, x) => { a.append(x); return a; }, h('div.row.wrap')), d.mode === 'custom' ? { help: `Stuur je domein door naar poort ${port} van deze server. Laat ook WebSockets door, die zijn nodig voor Samen kijken.` } : {}); };
    if (d.mode === 'lan') box.append(h('p', 'Thuis bereik je Kinoko op:'), h('div.stack.tight', d.lan.map((u) => h('div.codebox', h('span.grow', u), copy(u, 'Adres gekopieerd', 'Adres kopiëren')))));
    if (d.mode === 'tailscale') {
      const ts = d.tailscale, run = (action) => (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/remote/tailscale', { method: 'POST', body: { action } }); if (r.output) openModal(h('div.stack', h('h2', 'Aanmelden bij Tailscale'), h('p.muted', 'Open deze link en log in om de server aan je Tailscale-netwerk toe te voegen.'), h('div.codebox', h('span.grow', r.output), copy(r.output, 'Link gekopieerd'))), { small: true }); await redraw(); });
      box.append(help, h('ol.steps-list', h('li', h('div.row.wrap', h('b.grow', 'Tailscale installeren'), ts.installed ? did('Gedaan') : h('button.btn', { onclick: run('install') }, 'Installeren'))), h('li', h('div.row.wrap', h('b.grow', 'Aanmelden'), ts.running ? did(ts.dnsName || 'Verbonden') : h('button.btn', { disabled: !ts.installed, onclick: run('up') }, 'Aanmelden'))),
        h('li', h('div.row.wrap', h('div.grow', h('b', 'Beveiligd adres'), h('p.muted.small', 'Alleen apparaten in jouw Tailscale-netwerk kunnen erbij.')), ts.serving ? did('Actief') : h('button.btn', { disabled: !ts.running, onclick: run('serve') }, 'Aanzetten'))), h('li', h('div.row.wrap', h('div.grow', h('b', 'Openbaar maken (Funnel)'), h('p.muted.small', 'Alleen nodig als vrienden zonder Tailscale moeten meekijken of koppelen.')), ts.funnel ? h('span.badge.warn', 'Openbaar') : h('button.btn', { disabled: !ts.running, onclick: run('funnel') }, 'Openbaar maken')))),
        ts.url && h('div.codebox', h('span.grow', ts.url), copy(ts.url, 'Adres gekopieerd', 'Adres kopiëren')));
    }
    if (d.mode === 'cloudflare') {
      const cf = d.cloudflare, run = (body, said) => (e) => act(e.currentTarget, async () => { await api('/api/admin/remote/cloudflare', { method: 'POST', body }); if (said) toast(said); await redraw(); });
      const connect = () => { const token = h('input.input', { type: 'password', required: true, placeholder: 'eyJ…' }), host = h('input.input', { required: true, placeholder: 'kinoko.voorbeeld.nl' }); formDialog('Tunnel verbinden', 'Het token kopieer je uit het Cloudflare-dashboard.', [h('label.field', h('span', 'Token van de tunnel'), token), h('label.field', h('span', 'Je domein'), host)], 'Verbinden', async () => { await api('/api/admin/remote/cloudflare', { method: 'POST', body: { action: 'connect', token: token.value, hostname: host.value } }); toast('Tunnel verbonden'); await redraw(); }); };
      box.append(help, h('ol.steps-list', h('li', 'Maak in het Cloudflare-dashboard onder Zero Trust, Networks, Tunnels een tunnel aan en kopieer het token.'), h('li', 'Voeg bij de tunnel een Public hostname toe die wijst naar ', h('span.mono', `http://localhost:${port}`), '.'), h('li', h('div.row.wrap', h('b.grow', 'cloudflared installeren'), cf.installed ? did('Gedaan') : h('button.btn', { onclick: run({ action: 'install' }) }, 'Installeren'))),
        h('li', h('div.row.wrap', h('b.grow', 'Verbinden'), cf.running ? [did('Verbonden'), h('button.btn.danger', { onclick: run({ action: 'disconnect' }, 'Verbinding verbroken') }, 'Verbreken')] : h('button.btn', { disabled: !cf.installed, onclick: connect }, 'Verbinden')))));
    }
    const fix = !d.publicUrl && h('div', { style: { marginTop: '10px' } }, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await save({ publicUrl: d.refusedPort.origin, mode: d.mode === 'lan' ? 'custom' : d.mode }); toast('Adres bewaard. Ververs de pagina op dat adres.'); await redraw(); }) }, 'Dit adres gebruiken'));
    ui.show(portNote(d.refusedPort, d.publicUrl, fix), h('section.section', { role: 'radiogroup', 'aria-label': 'Hoe wil je Kinoko bereiken' }, h('div.stack.tight', modes.map(([id, ic, label, text]) => h('button.pick', { role: 'radio', 'aria-checked': String(d.mode === id), onclick: () => act(null, async () => { await save({ mode: id }); await redraw(); }) }, h('span.pick-ic', icon(ic)), h('span.grow', h('b', label), h('small', text)), icon('check'))))),
      h('section.section', box, (d.mode === 'custom' || (d.mode !== 'lan' && !brief)) && url()));
  });
}

async function servers(ui) {
  await ui.load(async () => {
    const d = await api('/api/admin/peers');
    const invite = () => { const mutual = h('input', { type: 'checkbox', checked: true }); formDialog('Een server uitnodigen', 'Je krijgt een koppellink. Stuur die naar de beheerder van de andere Kinoko.', h('label.check', mutual, 'Ik wil hun bibliotheek ook zien'), 'Koppellink maken', async () => { const r = await api('/api/admin/peers/invite', { method: 'POST', body: { mutual: mutual.checked } }); await copyText(r.link, 'Koppellink gekopieerd'); await ui.redraw(); }); };
    const paste = () => { const link = h('input.input', { required: true, placeholder: 'https://…/link/…' }); formDialog('Koppellink gekregen?', 'Plak hem hier. Daarna zie je de titels van die server tussen je eigen films.', h('label.field', h('span', 'Koppellink'), link), 'Koppelen', async () => { const r = await api('/api/admin/peers/link', { method: 'POST', body: { link: link.value } }); toast(`Gekoppeld met ${r.name}, ${n(r.files, 'bestand', 'bestanden')}`); await ui.redraw(); }); };
    ui.title('Gekoppelde servers', 'Deel bibliotheken met een andere Kinoko. Staat een film op beide servers, dan kiest Kinoko de beste versie.', h('button.btn', { onclick: paste }, 'Koppellink plakken'), h('button.btn.primary', { onclick: invite }, icon('link'), 'Koppellink maken'));
    ui.show(!d.publicUrl && h('div.note.warn', 'De andere server moet jou kunnen bereiken en er is nog geen publiek adres. ', h('a', { href: '/beheer/toegang' }, 'Naar Toegang van buiten')),
      d.peers.length ? ui.section('', h('ul.list', d.peers.map((p) => h('li', h('div.grow', h('b', p.name), h('small.break', p.url), h('small', `${[p.receiving && 'Jij ziet hun bibliotheek', p.sharing && 'zij zien de jouwe'].filter(Boolean).join(', ') || 'Nog niets gedeeld'}. ${n(p.files, 'bestand', 'bestanden')}, bijgewerkt ${fmtDate(p.last_sync)}.`), p.last_error && h('small.err', p.last_error)),
        h('div.acts', p.receiving && h('button.btn', { 'aria-label': `${p.name} bijwerken`, onclick: (e) => act(e.currentTarget, async () => { const r = await api(`/api/admin/peers/${p.id}/sync`, { method: 'POST' }); toast(`${n(r.files, 'bestand', 'bestanden')} bijgewerkt`); await ui.redraw(); }) }, 'Bijwerken'), more(p.name, [{ label: 'Koppeling verbreken', icon: 'trash', danger: true, onclick: removal(ui, `Koppeling met ${p.name} verbreken?`, `Titels van ${p.name} verdwijnen uit je bibliotheek en zij kunnen niet meer bij de jouwe.`, 'Koppeling verbreken', `/api/admin/peers/${p.id}`) }])))))) : emptyState('Nog geen koppelingen', 'Maak een koppellink voor een vriend met een eigen Kinoko, of plak de link die je kreeg.'),
      d.invites.length > 0 && ui.section('Openstaande koppellinks', h('ul.list', d.invites.map((i) => h('li', h('span.grow.mono', i.link), h('div.acts', copy(i.link, 'Koppellink gekopieerd', 'Koppellink kopiëren'), h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api(`/api/admin/peers/invite/${i.token}`, { method: 'DELETE' }); toast('Koppellink ingetrokken'); await ui.redraw(); }) }, 'Intrekken')))))));
  });
}

async function notifications(ui) {
  await ui.load(async () => {
    const [d, x] = await Promise.all([api('/api/admin/webhooks'), api('/api/admin/music/extras')]);
    const form = (hook = null) => {
      const name = h('input.input', { value: hook ? hook.name : '', maxLength: 40, required: true, placeholder: 'Discord' }), url = h('input.input', { required: !hook, autocomplete: 'off', inputMode: 'url', placeholder: hook ? 'Leeg laten houdt het adres zoals het is' : 'https://discord.com/api/webhooks/…' }), format = select([['discord', 'Discord'], ['json', 'Algemeen (JSON)']], hook ? hook.format : 'discord'), boxes = d.events.map((e) => [e.id, h('input', { type: 'checkbox', checked: hook ? hook.events.includes(e.id) : e.id !== 'playback.started' }), e.label]);
      formDialog(hook ? `${hook.name} wijzigen` : 'Waar moeten meldingen heen?', '', [h('label.field', h('span', 'Naam'), name), h('label.field', h('span', 'Adres van de webhook'), url, hook && h('small.break', `Nu: ${hook.url}`)), h('label.field', h('span', 'Vorm'), format), h('div', h('h3', 'Stuur een bericht bij'), boxes.map(([, b, label]) => h('label.check', b, label)))], 'Bewaren', async () => { await api(hook ? `/api/admin/webhooks/${hook.id}` : '/api/admin/webhooks', { method: hook ? 'PUT' : 'POST', body: { name: name.value, format: format.value, events: boxes.filter(([, b]) => b.checked).map(([id]) => id), ...(url.value.trim() && { url: url.value }) } }); toast('Bewaard'); await ui.redraw(); }, false);
    };
    ui.title('Meldingen', 'Laat Kinoko een bericht sturen als er iets gebeurt, bijvoorbeeld naar een Discord-kanaal.', add('Melding toevoegen', () => form()));
    const lastfm = () => { const key = h('input.input', { required: true, autocomplete: 'off', placeholder: x.lastfmKey }), secret = h('input.input', { type: 'password', required: !x.lastfmSecret, autocomplete: 'off', placeholder: x.lastfmSecret ? 'Is ingesteld' : '' }); formDialog('Last.fm instellen', 'Sleutel en geheim maak je aan op last.fm/api.', [h('label.field', h('span', 'API-sleutel'), key), h('label.field', h('span', 'Gedeeld geheim'), secret)], 'Bewaren', async () => { await api('/api/admin/music/extras', { method: 'PUT', body: { lastfmKey: key.value, lastfmSecret: secret.value } }); toast('Bewaard'); await ui.redraw(); }); };
    ui.show(d.webhooks.length ? ui.section('', h('ul.list', d.webhooks.map((w) => h('li', h('div.grow', h('b', w.name), h('small.break', `${w.format === 'discord' ? 'Discord' : 'JSON'}, ${n(w.events.length, 'gebeurtenis', 'gebeurtenissen')}. ${w.url}`), w.last_error && h('small.err', `Laatste poging mislukt: ${w.last_error} (${fmtDate(w.last_at)})`)),
      h('div.acts', h('button.btn', { 'aria-label': `${w.name} testen`, onclick: (e) => act(e.currentTarget, async () => { await api(`/api/admin/webhooks/${w.id}/test`, { method: 'POST' }); toast('Testbericht verstuurd'); await ui.redraw(); }) }, 'Testen'), more(w.name, [{ label: 'Wijzigen', icon: 'gear', onclick: () => form(w) }, { label: 'Verwijderen', icon: 'trash', danger: true, onclick: removal(ui, `${w.name} verwijderen?`, 'Er gaan dan geen berichten meer naartoe.', 'Melding verwijderen', `/api/admin/webhooks/${w.id}`) }])))))) : emptyState('Nog geen meldingen', 'Voeg er een toe om bericht te krijgen bij een nieuwe film, een verzoek of een mislukte opname.'),
      ui.section('Luisteren bijhouden', ui.row('lastfm', h('div.row.wrap', h('button.btn', { onclick: lastfm }, x.lastfmKey ? 'Wijzigen' : 'Instellen'), x.lastfmKey && h('button.btn.danger', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/music/extras', { method: 'PUT', body: { clearLastfm: true } }); toast('Last.fm staat uit'); await ui.redraw(); }) }, 'Wissen')))));
  });
}

async function general(ui) {
  await ui.load(async () => {
    const d = await api('/api/admin/settings'), save = async (body) => { await api('/api/admin/settings', { method: 'PUT', body }); if (body.serverName) state.info.name = body.serverName; };
    ui.show(ui.section('', ui.row('serverName', ui.field('serverName', h('input.input', { value: d.serverName, maxLength: 40, required: true }), save))),
      ui.section('Inloggen', ui.row('sessionIdleDays', unit(ui.field('sessionIdleDays', number(d.sessionIdleDays, { min: 1, max: 3650, required: true }), save), 'dagen')), ui.row('require2fa', direct(d.require2faAdmins, (require2faAdmins) => save({ require2faAdmins }))), ui.row('watchGuests', direct(d.watchGuests, (watchGuests) => save({ watchGuests })))),
      ui.section('Versie', ui.row('update', h('button.btn', { onclick: async (e) => { const b = e.currentTarget; if (await confirmDialog('Kinoko bijwerken?', 'De server haalt de nieuwste versie op en herstart. Lopende films worden kort onderbroken.', 'Bijwerken')) act(b, async () => { await api('/api/admin/update', { method: 'POST' }); toast('Bijgewerkt. De server herstart nu.'); }); } }, 'Bijwerken'), { help: `Dit is versie ${d.version}. Bijwerken haalt de nieuwste op en herstart; lopende films worden kort onderbroken.` })));
  });
}

async function backups(ui) {
  await ui.load(async () => {
    const d = await api('/api/admin/backups'), save = put('/api/admin/backups');
    const download = (name) => act(null, async () => {
      // The download needs the session header, so it is fetched and handed to the browser as a file.
      const r = await fetch(`/api/admin/backups/${name}`, { headers: { Authorization: `Bearer ${state.token}` } }); if (!r.ok) throw new Error('Downloaden is mislukt.');
      const a = h('a', { href: URL.createObjectURL(await r.blob()), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
    const file = h('input', { type: 'file', accept: '.db', hidden: true, onchange: () => { const [f] = file.files; file.value = ''; if (f) restoreBackup({ file: f }, ui.redraw); } });
    ui.title('Back-ups', 'Accounts, voortgang, lijsten en instellingen. Je films en muziek zitten er niet in.', h('button.btn', { onclick: () => file.click() }, 'Bestand terugzetten'), h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/backups', { method: 'POST' }); toast('Back-up gemaakt'); await ui.redraw(); }) }, 'Nu een back-up maken'), file);
    ui.show(d.pending && h('div.note.warn', h('b', 'Er staat een back-up klaar om terug te zetten. '), d.pending.message, h('div', { style: { marginTop: '10px' } }, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/backups/restore', { method: 'DELETE' }); toast('Terugzetten geannuleerd'); await ui.redraw(); }) }, 'Toch niet terugzetten'))),
      ui.section('', ui.row('backupDaily', direct(d.daily, (daily) => save({ daily }))), ui.row('backupKeep', unit(ui.field('keep', number(d.keep, { min: 1, max: 365, required: true }), save), 'back-ups'))),
      ui.section('Bewaard', d.backups.length ? h('ul.list', d.backups.map((b) => h('li', h('div.grow', h('b', fmtDate(b.created_at)), h('small.break', `${b.name}, ${fmtSize(b.size)}`)), h('div.acts', h('button.btn', { 'aria-label': `Back-up van ${fmtDate(b.created_at)} terugzetten`, onclick: () => restoreBackup({ name: b.name, at: b.created_at }, ui.redraw) }, 'Terugzetten'), more(`de back-up van ${fmtDate(b.created_at)}`, [{ label: 'Downloaden', icon: 'download', onclick: () => download(b.name) }, { label: 'Verwijderen', icon: 'trash', danger: true, onclick: removal(ui, 'Back-up verwijderen?', `${b.name} wordt van de server gewist.`, 'Back-up verwijderen', `/api/admin/backups/${b.name}`) }]))))) : h('p.muted', 'Er is nog geen back-up.')),
      h('p.muted.small', { style: { marginTop: '32px', maxWidth: '62ch' } }, 'Een back-up bevat ook de wachtwoorden (onleesbaar gemaakt) en de sleutels van gekoppelde servers en diensten. Bewaar een gedownloade kopie op een veilige plek. Posters, ondertitels en previews maakt Kinoko na het terugzetten opnieuw. Met een back-up kan niemand inloggen, behalve met kopieën van vóór deze versie; die verdwijnen vanzelf uit de lijst.'));
  });
}

async function log(ui) {
  let action = '', q = '', timer, last = 0, filled = false;
  const body = h('tbody'), more2 = h('button.btn.hide', 'Meer laden'), none = h('p.muted.hide', 'Niets gevonden.'), filter = select([['', 'Alles']], '', () => { action = filter.value; list(true).catch((e) => toast(e.message, 'bad')); }, { 'aria-label': 'Soort', className: 'input auto' });
  const search = h('input.input', { type: 'search', placeholder: 'Naam, IP-adres of omschrijving', 'aria-label': 'Zoeken in het logboek', oninput: () => { clearTimeout(timer); timer = setTimeout(() => { q = search.value.trim(); list(true).catch((e) => toast(e.message, 'bad')); }, 300); } });
  let days = 0;
  async function list(reset) {
    if (reset) last = 0;
    const d = await api(`/api/admin/audit?action=${encodeURIComponent(action)}&q=${encodeURIComponent(q)}${last ? `&before=${last}` : ''}`);
    if (reset) body.replaceChildren(); if (!filled) { filled = true; filter.append(...d.actions.map((a) => h('option', { value: a.id }, a.label))); } days = d.days;
    body.append(...d.entries.map((e) => h('tr', h('td.num', fmtDate(e.at)), h('td', e.user || ''), h('td', e.action === 'login.fail' ? h('span.err', e.label) : e.label), h('td.break', [e.detail, e.ip].filter(Boolean).join(', ')))));
    none.classList.toggle('hide', body.children.length > 0); last = d.entries.length ? d.entries[d.entries.length - 1].id : last; more2.classList.toggle('hide', d.entries.length < 100);
  }
  more2.onclick = () => act(more2, () => list(false));
  await ui.load(async () => {
    await list(true);
    ui.show(h('div.row.wrap', { style: { margin: '24px 0 16px' } }, h('div', { style: { flex: '1 1 240px', maxWidth: '360px' } }, search), filter), h('table.log', h('thead', h('tr', ['Wanneer', 'Wie', 'Wat', 'Details'].map((x) => h('th', { scope: 'col' }, x)))), body), none, h('div', { style: { marginTop: '16px' } }, more2),
      ui.section('', ui.row('auditDays', unit(ui.field('days', number(days, { min: 1, max: 3650, required: true }), put('/api/admin/audit')), 'dagen'))));
  });
}

export const PAGES = { activiteit: activity, mappen: folders, nakijken: reviewPage, gegevens: details, verzoeken: requests, archief: archive, gebruikers: users, omzetten: transcoding, intros, zenders: channels, opnames: recordings, toegang: remote, servers, 'radarr-sonarr': arr, meldingen: notifications, algemeen: general, 'back-ups': backups, logboek: log };
