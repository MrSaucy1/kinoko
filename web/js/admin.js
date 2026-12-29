// Admin GUI + first-run onboarding. The panels are shared between the two.
import { api, h, icon, state, go, setView, openModal, toast, act, copyText, confirmDialog, fmtDate, fmtSize, setToken, qrSvg } from './core.js';
import { shell } from './views.js';

// ---------------------------------------------------------------------------
// Shared panels
// ---------------------------------------------------------------------------
function folderPicker(onPick) {
  const list = h('div.folder-list'), where = h('div.codebox');
  let current = '/';
  async function open(path) {
    try {
      const d = await api(`/api/admin/browse?path=${encodeURIComponent(path)}`);
      current = d.path; where.textContent = d.path;
      list.replaceChildren(d.parent !== null && h('button', { type: 'button', onclick: () => open(d.parent) }, icon('back'), '..'),
        d.dirs.map((n) => h('button', { type: 'button', onclick: () => open(d.path === '/' ? `/${n}` : `${d.path}/${n}`) }, icon('folder'), n)),
        !d.dirs.length && h('p.muted', { style: { padding: '12px 14px' } }, 'Geen submappen.'));
    } catch (e) { toast(e.message, 'bad'); }
  }
  const m = openModal(h('div.stack', h('h2', 'Kies een map'), h('p.muted', 'Blader naar de map waar je films of series staan (bijvoorbeeld een gekoppelde NAS-share onder /mnt).'), where, list,
    h('div.row', h('span.spacer'), h('button.btn.primary', { onclick: () => { onPick(current); m.close(); } }, 'Deze map kiezen'))), { small: true });
  open('/mnt').catch(() => open('/'));
}

function libraryForm(onDone) {
  let type = 'movies'; const paths = [];
  const name = h('input.input', { placeholder: 'Films', required: true });
  const pathBox = h('div.stack', { style: { gap: '8px' } });
  const types = h('div.row');
  const KIND = { movies: ['Films', 'film', 'Eén bestand per film'], shows: ['Series', 'tv', 'Mappen met seizoenen'], music: ['Muziek', 'vol', 'Artiest / album / nummers'] };
  const drawTypes = () => types.replaceChildren(Object.keys(KIND).map((t) => h(`button.option${t === type ? '.on' : ''}`, { type: 'button', style: { flex: 1 }, onclick: () => { type = t; if (!name.value || ['Films', 'Series', 'Muziek'].includes(name.value)) name.value = KIND[t][0]; drawTypes(); } },
    h('div.ico', icon(KIND[t][1])), h('div', h('b', KIND[t][0]), h('span', KIND[t][2])))));
  const drawPaths = () => pathBox.replaceChildren(paths.map((p, i) => h('div.codebox', h('span.grow', p), h('button', { type: 'button', 'aria-label': 'Verwijder map', onclick: () => { paths.splice(i, 1); drawPaths(); } }, icon('x')))),
    h('button.btn', { type: 'button', onclick: () => folderPicker((p) => { if (!paths.includes(p)) paths.push(p); drawPaths(); }) }, icon('folder'), paths.length ? 'Nog een map' : 'Map kiezen'));
  const shared = h('input', { type: 'checkbox', checked: true });
  name.value = 'Films'; drawTypes(); drawPaths();
  const m = openModal(h('form.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => {
    await api('/api/admin/libraries', { method: 'POST', body: { name: name.value, type, paths, shared: shared.checked } });
    toast('Bibliotheek toegevoegd — scannen is gestart'); m.close(); onDone();
  }); } }, h('h2', 'Bibliotheek toevoegen'), types, h('label.field', h('span', 'Naam'), name), h('div.field', h('span', 'Mappen'), pathBox),
    h('label.row', h('span.switch', shared, h('i')), h('span', 'Delen met gekoppelde servers')), h('button.btn.primary', 'Toevoegen en scannen')), { small: true });
}

function librariesPanel() {
  const box = h('div.stack'); let timer;
  async function draw() {
    let d; try { d = await api('/api/admin/libraries'); } catch { return; }
    const scan = d.scan;
    box.replaceChildren(
      d.libraries.length ? h('div.list', d.libraries.map((l) => h('div.list-item', h('div.option', { style: { width: 'auto', padding: '8px', border: 0, background: 'none', cursor: 'default' } }, h('div.ico', icon(l.type === 'movies' ? 'film' : l.type === 'music' ? 'vol' : 'tv'))),
        h('div.grow', h('b', l.name), h('small', l.paths.join(' · ')), h('small', `${l.titles} ${l.type === 'music' ? 'albums' : 'titels'} · ${l.files} ${l.type === 'music' ? 'nummers' : 'bestanden'}${l.shared ? ' · gedeeld met koppelingen' : ''}`)),
        l.type !== 'music' && h('label.row', { title: 'Kleine voorbeeldplaatjes bij het spoelen. Het maken kost eenmalig rekentijd per bestand.' }, h('span.switch', h('input', { type: 'checkbox', checked: l.trickplay, onchange: (e) => act(null, async () => { await api(`/api/admin/libraries/${l.id}`, { method: 'PUT', body: { trickplay: e.target.checked } }); toast(e.target.checked ? 'Previews worden op de achtergrond gemaakt' : 'Previews uitgezet'); }) }), h('i')), h('small', 'Spoel-previews')),
        h('button.btn.sm.danger', { onclick: async () => { if (await confirmDialog('Bibliotheek verwijderen?', `"${l.name}" verdwijnt uit Kinoko. Je bestanden op schijf blijven staan.`, 'Verwijderen')) { await api(`/api/admin/libraries/${l.id}`, { method: 'DELETE' }); draw(); } } }, icon('trash')))))
        : h('p.muted', 'Nog geen bibliotheken. Voeg een map met films of series toe.'),
      scan.running && h('div.note', h('b', scan.phase === 'scan' ? `Scannen: ${scan.library}` : `Bezig met ${scan.phase}…`), scan.total > 0 && scan.phase === 'scan' && h('div.progress', { style: { marginTop: '10px' } }, h('i', { style: { width: `${(scan.done / scan.total) * 100}%` } }))),
      scan.error && h('div.note.warn', scan.error),
      h('div.row', h('button.btn.primary', { onclick: () => libraryForm(draw) }, icon('plus'), 'Bibliotheek toevoegen'),
        d.libraries.length ? h('button.btn', { disabled: scan.running, onclick: () => act(null, async () => { await api('/api/admin/scan', { method: 'POST' }); toast('Scan gestart'); draw(); }) }, icon('refresh'), 'Nu scannen') : null));
    clearTimeout(timer);
    if (scan.running && box.isConnected) timer = setTimeout(draw, 1500);
  }
  draw();
  return box;
}

function metadataPanel(compact = false) {
  const box = h('div.stack');
  async function draw() {
    let d; try { d = await api('/api/admin/metadata'); } catch { return; }
    const key = h('input.input', { placeholder: 'TMDB API-sleutel (optioneel)', value: d.tmdbKey });
    const lang = h('select.input', ['nl-NL', 'en-US', 'de-DE', 'fr-FR', 'es-ES', 'tr-TR'].map((l) => h('option', { value: l, selected: l === d.lang }, l)));
    box.replaceChildren(
      h('div.note', h('b', 'Werkt direct, zonder sleutel. '), 'Kinoko leest eerst lokale .nfo-bestanden en posters. Wat ontbreekt komt uit open bronnen (Cinemeta en Wikidata): poster, beschrijving, cast, genres, beoordeling en filmreeksen voor de slimme collecties.'),
      h('label.field', h('span', 'TMDB-sleutel — optioneel, voor Nederlandse teksten en foto\'s van acteurs'), key, h('small', 'Gratis aan te maken op themoviedb.org → Instellingen → API.')),
      h('label.field', h('span', 'Taal van metadata (alleen met TMDB)'), lang),
      h('div.row', h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/metadata', { method: 'PUT', body: { tmdbKey: key.value, lang: lang.value } }); toast('Opgeslagen'); draw(); }) }, 'Opslaan'),
        !compact && h('button.btn', { onclick: () => act(null, async () => { await api('/api/admin/metadata/refresh', { method: 'POST', body: { all: true } }); toast('Alle metadata wordt opnieuw opgehaald'); }) }, icon('refresh'), 'Alles opnieuw ophalen')),
      !compact && d.unmatched.length ? h('div.section', h('h2', 'Niet herkend', h('span.badge.warn', d.unmatched.length)), h('p.muted', { style: { marginBottom: '10px' } }, 'Plak de IMDb-link van de juiste titel om hem handmatig te koppelen.'),
        h('div.list', d.unmatched.map((t) => { const inp = h('input.input', { placeholder: 'https://www.imdb.com/title/tt…', style: { maxWidth: '300px', height: '38px' } });
          return h('div.list-item', h('div.grow', h('b', t.title), h('small', `${t.kind === 'movie' ? 'Film' : 'Serie'}${t.year ? ' · ' + t.year : ''}`)), inp,
            h('button.btn.sm', { onclick: (e) => act(e.currentTarget, async () => { await api(`/api/admin/titles/${t.id}/match`, { method: 'POST', body: { imdb: inp.value } }); toast('Gekoppeld'); draw(); }) }, 'Koppel')); }))) : null);
  }
  draw();
  return box;
}

function transcodePanel() {
  const box = h('div.stack');
  async function draw(redetect) {
    if (redetect) await api('/api/admin/transcoding', { method: 'PUT', body: { redetect: true } });
    let d; try { d = await api('/api/admin/transcoding'); } catch { return; }
    const hw = d.hardware;
    const options = [['auto', 'Automatisch', 'Kinoko kiest de beste beschikbare'], ...Object.entries(hw.backends || {}).map(([id, b]) => [id, b.label, b.available ? 'Beschikbaar op deze server' : 'Niet gevonden', !b.available]), ['none', 'Alleen software (CPU)', 'Werkt altijd, maar zwaarder']];
    box.replaceChildren(
      !hw.ffmpeg ? h('div.note.warn', 'ffmpeg is niet gevonden. Installeer ffmpeg op de server; zonder kan Kinoko niet scannen of omzetten.')
        : h('div.note', h('b', `Actief: ${d.active === 'none' ? 'software (CPU)' : hw.backends[d.active].label}. `), d.active === 'none' ? 'Geen videokaart gevonden. Geef de container toegang tot /dev/dri (Intel/AMD) of de NVIDIA-driver om hardware-versnelling te gebruiken.' : 'Omzetten naar een lagere kwaliteit gebeurt op de videokaart. Lukt dat bij een bestand niet, dan valt Kinoko vanzelf terug op software.'),
      h('div.stack', { style: { gap: '8px' } }, options.map(([id, label, text, disabled]) => h(`button.option${d.choice === id ? '.on' : ''}`, { disabled, style: disabled ? { opacity: 0.5 } : {}, onclick: () => act(null, async () => { await api('/api/admin/transcoding', { method: 'PUT', body: { choice: id } }); draw(); }) },
        h('div.ico', icon(id === 'auto' ? 'spark' : id === 'none' ? 'cpu' : 'bolt')), h('div.grow', h('b', label), h('span', text)), hw.backends?.[id]?.available && h('span.badge.ok', 'gevonden')))),
      h('div.row', h('button.btn', { onclick: (e) => act(e.currentTarget, () => draw(true)) }, icon('refresh'), 'Opnieuw detecteren')),
      d.limits && limitsBox(d.limits),
      d.sessions.length ? h('div.section', h('h2', 'Actieve sessies'), h('div.list', d.sessions.map((s) => h('div.list-item', h('div.grow', h('b', s.file), h('small', `${s.height}p · ${s.pipeline || 'wacht'}`)), h(`span.badge${s.running ? '.ok' : ''}`, s.running ? (s.paused ? 'gepauzeerd' : 'bezig') : 'klaar'))))) : null);
  }
  draw();
  return box;
}

// How many conversions may run at the same time; an empty field leaves the choice to Kinoko.
function limitsBox(l) {
  const field = (key, auto, max) => h('input.input', { type: 'number', min: 1, max, value: l.set[key] || '', placeholder: `Automatisch (${auto})`, style: { maxWidth: '170px' } });
  const total = field('total', l.auto.total, 64), user = field('perUser', l.auto.perUser, 64), music = field('music', l.auto.music, 16);
  return h('div.section', h('h2', 'Hoeveel tegelijk'), h('div.card-box.stack', h('p.muted', 'Te veel omzettingen tegelijk maken alles traag. Zit het vol, dan krijgt de volgende kijker een melding en kan die het origineel kiezen. Muziek wacht in een rij op zijn beurt. Leeg = Kinoko kiest op basis van deze server.'),
    h('label.field', h('span', 'Video-omzettingen op de hele server'), total), h('label.field', h('span', 'Video-omzettingen per gebruiker of gekoppelde server'), user), h('label.field', h('span', 'Nummers die tegelijk worden omgezet'), music),
    h('div.row', h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/transcoding', { method: 'PUT', body: { maxTranscodes: Number(total.value), maxPerUser: Number(user.value), maxMusic: Number(music.value) } }); toast('Opgeslagen'); }) }, 'Opslaan'))));
}

function remotePanel(compact = false) {
  const box = h('div.stack');
  async function draw() {
    let d; try { d = await api('/api/admin/remote'); } catch { return; }
    const save = (body) => api('/api/admin/remote', { method: 'PUT', body });
    const modes = [['lan', 'home', 'Alleen thuis', 'Bereikbaar binnen je eigen netwerk'], ['tailscale', 'lock', 'Tailscale', 'Privé-VPN: veilig, zonder poorten open te zetten'], ['cloudflare', 'cloud', 'Cloudflare Tunnel', 'Eigen domein via Cloudflare, zonder port-forwarding'], ['custom', 'globe', 'Eigen domein / reverse proxy', 'Nginx, Caddy, Traefik of DDNS + port-forward']];
    const detail = h('div.stack');
    const urlInput = h('input.input', { placeholder: 'https://kinoko.jouwdomein.nl', value: d.publicUrl });
    const urlRow = (hint) => h('div.stack', { style: { gap: '8px' } }, h('label.field', h('span', 'Publiek adres van deze server'), urlInput, h('small', hint)),
      h('div.row', h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => { await save({ publicUrl: urlInput.value, mode: d.mode }); toast('Adres opgeslagen'); draw(); }) }, 'Opslaan'),
        h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/remote/test', { method: 'POST', body: { url: urlInput.value } }); toast(r.ok ? 'Bereikbaar ✓' : r.reason, r.ok ? '' : 'bad'); }) }, 'Test')));
    const helperNote = !d.helper && h('div.note.warn', 'De beheerhulp is op deze installatie niet aanwezig; knoppen hieronder werken alleen bij een installatie via het Kinoko-installscript. Je kunt de stappen ook handmatig op de server uitvoeren.');
    if (d.mode === 'lan') detail.append(h('div.note', 'Thuis bereik je Kinoko op: ', d.lan.map((u) => h('div.mono', u))), h('p.muted', 'Wil je ook onderweg kijken of bibliotheken delen met vrienden? Kies dan een van de andere opties.'));
    if (d.mode === 'tailscale') {
      const ts = d.tailscale; const run = (action) => (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/remote/tailscale', { method: 'POST', body: { action } }); if (r.output) openModal(h('div.stack', h('h2', 'Tailscale aanmelden'), h('p.muted', 'Open deze link en log in om de server aan je tailnet toe te voegen:'), h('div.codebox', r.output)), { small: true }); draw(); });
      detail.append(helperNote, h('div.steps-list',
        h('div', h('b', 'Installeren '), ts.installed ? h('span.badge.ok', 'geïnstalleerd') : h('button.btn.sm', { onclick: run('install') }, 'Installeer Tailscale')),
        h('div', h('b', 'Aanmelden '), ts.running ? h('span.badge.ok', ts.dnsName || 'verbonden') : h('button.btn.sm', { disabled: !ts.installed, onclick: run('up') }, 'Aanmelden')),
        h('div', h('b', 'HTTPS binnen je tailnet '), ts.serving ? h('span.badge.ok', 'actief') : h('button.btn.sm', { disabled: !ts.running, onclick: run('serve') }, 'Zet aan'), h('div.muted', { style: { fontSize: '13px' } }, 'Alleen apparaten in jouw tailnet (en gedeelde gebruikers) kunnen erbij.')),
        h('div', h('b', 'Funnel (optioneel, openbaar) '), ts.funnel ? h('span.badge.warn', 'openbaar') : h('button.btn.sm', { disabled: !ts.running, onclick: run('funnel') }, 'Openbaar maken'), h('div.muted', { style: { fontSize: '13px' } }, 'Nodig als vrienden zonder Tailscale moeten kunnen meekijken of koppelen.'))),
        ts.url && h('div.note', 'Adres: ', h('span.mono', ts.url)));
    }
    if (d.mode === 'cloudflare') {
      const cf = d.cloudflare; const token = h('input.input', { placeholder: 'Tunnel-token (eyJ…)', type: 'password' }), host = h('input.input', { placeholder: 'kinoko.jouwdomein.nl' });
      detail.append(helperNote, h('div.steps-list',
        h('div', 'Maak in het Cloudflare-dashboard onder ', h('b', 'Zero Trust → Networks → Tunnels'), ' een tunnel aan en kopieer het token.'),
        h('div', 'Voeg bij de tunnel een ', h('b', 'Public hostname'), ' toe die wijst naar ', h('span.mono', `http://localhost:${location.port || 8096}`), '.'),
        h('div', h('b', 'cloudflared '), cf.installed ? h('span.badge.ok', cf.running ? 'verbonden' : 'geïnstalleerd') : h('button.btn.sm', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/remote/cloudflare', { method: 'POST', body: { action: 'install' } }); draw(); }) }, 'Installeer cloudflared')),
        h('div', h('div.stack', { style: { gap: '8px' } }, token, host, h('div.row', h('button.btn.primary.sm', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/remote/cloudflare', { method: 'POST', body: { action: 'connect', token: token.value, hostname: host.value } }); toast('Tunnel verbonden'); draw(); }) }, 'Verbinden'),
          cf.running && h('button.btn.sm.danger', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/remote/cloudflare', { method: 'POST', body: { action: 'disconnect' } }); draw(); }) }, 'Verbreken'))))),
        d.publicUrl && h('div.note', 'Adres: ', h('span.mono', d.publicUrl)));
    }
    if (d.mode === 'custom') detail.append(urlRow('Stuur je domein door naar poort ' + (location.port || 8096) + ' van deze server. WebSockets moeten worden doorgelaten (voor Samen kijken).'));
    box.replaceChildren(h('div.stack', { style: { gap: '8px' } }, modes.map(([id, ico, label, text]) => h(`button.option${d.mode === id ? '.on' : ''}`, { onclick: () => act(null, async () => { await save({ mode: id }); draw(); }) }, h('div.ico', icon(ico)), h('div', h('b', label), h('span', text))))), detail,
      !compact && d.mode !== 'custom' && d.mode !== 'lan' ? urlRow('Wordt automatisch ingevuld; pas alleen aan als het niet klopt.') : null);
  }
  draw();
  return box;
}

// ---------------------------------------------------------------------------
// Admin pages
// ---------------------------------------------------------------------------
const PAGES = {
  '': ['Overzicht', 'home', dashboard],
  bibliotheken: ['Bibliotheken', 'folder', () => page('Bibliotheken', 'Mappen met films en series. Kinoko scant ze automatisch en haalt posters, cast en genres erbij.', librariesPanel())],
  metadata: ['Metadata', 'tag', () => page('Metadata', 'Waar titels, posters, acteurs en genres vandaan komen.', metadataPanel(), ratingsSection(), musicSection())],
  transcoderen: ['Transcoderen', 'chip', () => page('Transcoderen', 'Als iemand een lagere kwaliteit kiest, zet de server de video live om — het liefst op de videokaart.', transcodePanel(), markersSection())],
  activiteit: ['Activiteit', 'play', activityPage],
  gebruikers: ['Gebruikers', 'users', usersPage],
  verzoeken: ['Verzoeken', 'plus', requestsPage],
  servers: ['Gekoppelde servers', 'server', peersPage],
  'live-tv': ['Live tv', 'globe', iptvPage],
  opnames: ['Opnames', 'tv', dvrPage],
  archief: ['Archief', 'folder', archivePage],
  'back-ups': ['Back-ups', 'download', backupsPage],
  meldingen: ['Meldingen', 'chat', webhooksPage],
  logboek: ['Logboek', 'layers', auditPage],
  toegang: ['Externe toegang', 'link', () => page('Externe toegang', 'Kies hoe Kinoko van buiten je huis bereikbaar is. Dit adres wordt gebruikt voor uitnodigingen en serverkoppelingen.', remotePanel())],
};
let main;
function page(title, lead, ...content) { main.replaceChildren(h('h1', title), h('p.lead', lead), ...content.filter(Boolean)); }

export function adminView({ section = '' } = {}) {
  if (state.user.role !== 'admin') { go('/', { replace: true }); return undefined; }
  if (!PAGES[section]) section = '';
  main = h('div.admin-main.view');
  const off = shell('admin', h('div.admin', h('nav.admin-nav', Object.entries(PAGES).map(([id, [label, ic]]) => h(`a${id === section ? '.on' : ''}`, { href: `/beheer${id ? '/' + id : ''}` }, icon(ic), label))), main));
  document.querySelector('main').classList.remove('view');
  PAGES[section][2]();
  return off;
}

async function dashboard() {
  page('Overzicht', 'Zo staat je server erbij.');
  let timer;
  async function draw() {
    let d; try { d = await api('/api/admin/settings'); } catch { return; }
    const name = h('input.input', { value: d.serverName, style: { maxWidth: '280px' } });
    const idle = h('input.input', { type: 'number', min: 1, max: 3650, value: d.sessionIdleDays, style: { maxWidth: '120px' } });
    const t = d.tasks;
    const busy = t.scan.running || t.metadata.running || t.markers.running;
    main.replaceChildren(h('h1', d.serverName), h('p.lead', `Kinoko ${d.version} · ${d.publicUrl || d.currentUrl}`),
      h('div.stats', [[d.counts.movies, 'films'], [d.counts.shows, 'series'], [d.counts.episodes, 'afleveringen'], [d.counts.collections, 'collecties'], [fmtSize(d.counts.size), 'op schijf'], [d.counts.remoteFiles, 'via koppelingen'], [d.counts.channels, 'tv-zenders'], [d.counts.users, 'gebruikers']].map(([v, l]) => h('div.stat', h('b', String(v)), h('span', l)))),
      !d.ffmpeg && h('div.note.warn', { style: { marginBottom: '18px' } }, 'ffmpeg ontbreekt op deze server. Installeer het (apt install ffmpeg) en herstart Kinoko.'),
      busy && h('div.note', { style: { marginBottom: '18px' } }, h('b', 'Bezig op de achtergrond: '), [t.scan.running && `bibliotheek scannen (${t.scan.phase})`, t.metadata.running && `metadata ${t.metadata.done}/${t.metadata.total}`, t.markers.running && `intro's detecteren ${t.markers.done}/${t.markers.total}`].filter(Boolean).join(' · ')),
      h('div.section', h('h2', 'Server'), h('div.card-box.stack',
        h('label.field', h('span', 'Naam van deze server (zichtbaar voor gekoppelde servers en bij versies)'), h('div.row', name, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/settings', { method: 'PUT', body: { serverName: name.value } }); toast('Opgeslagen'); state.info.name = name.value; draw(); }) }, 'Opslaan'))),
        h('label.row', h('input', { type: 'checkbox', checked: d.require2faAdmins, onchange: (e) => act(null, async () => { try { await api('/api/admin/settings', { method: 'PUT', body: { require2faAdmins: e.target.checked } }); toast('Opgeslagen'); } catch (err) { e.target.checked = !e.target.checked; throw err; } }) }), h('span', 'Tweestapsverificatie verplicht voor beheerders')),
        h('label.row', { title: 'Een gast ziet nooit meer dan wie de kijksessie begon, en kan niets downloaden.' }, h('input', { type: 'checkbox', checked: d.watchGuests, onchange: (e) => act(null, async () => { await api('/api/admin/settings', { method: 'PUT', body: { watchGuests: e.target.checked } }); toast('Opgeslagen'); }) }), h('span', 'Gasten zonder account mogen meekijken bij Samen kijken')),
        h('label.field', h('span', 'Apparaten automatisch uitloggen na zoveel dagen zonder gebruik'), h('div.row', idle, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { const n = Number(idle.value); if (!Number.isInteger(n) || n < 1 || n > 3650) throw new Error('Vul een aantal dagen in tussen 1 en 3650.'); await api('/api/admin/settings', { method: 'PUT', body: { sessionIdleDays: n } }); toast('Opgeslagen'); draw(); }) }, 'Opslaan'))),
        h('div.row.wrap', h('button.btn', { onclick: () => act(null, async () => { await api('/api/admin/scan', { method: 'POST' }); toast('Scan gestart'); draw(); }) }, icon('refresh'), 'Bibliotheken scannen'),
          h('button.btn', { onclick: async (e) => { if (await confirmDialog('Kinoko bijwerken?', 'De server haalt de nieuwste versie van GitHub en herstart. Lopende streams worden kort onderbroken.', 'Bijwerken')) act(e.currentTarget, async () => { await api('/api/admin/update', { method: 'POST' }); toast('Bijgewerkt — de server herstart'); }); } }, icon('download'), 'Kinoko bijwerken')))),
      h('div.section', h('h2', 'Apps'), h('div.card-box.row.wrap', { style: { gap: '22px' } }, qrSvg(d.publicUrl || d.currentUrl),
        h('div.grow.stack', { style: { gap: '8px' } }, h('p', 'Installeer de Kinoko-app op je telefoon of Android TV en vul dit adres in:'), h('div.codebox', h('span.grow', d.publicUrl || d.currentUrl), h('button.btn.sm', { onclick: () => copyText(d.publicUrl || d.currentUrl) }, icon('copy'))),
          h('p.muted', { style: { fontSize: '13px' } }, 'De APK\'s staan bij de releases van de Kinoko-repository op GitHub.')))));
    clearTimeout(timer);
    if (busy && main.isConnected) timer = setTimeout(draw, 2500);
  }
  draw();
}

function markersSection() {
  const box = h('div.section', { style: { marginTop: '30px' } });
  (async () => {
    let d; try { d = await api('/api/admin/markers'); } catch { return; }
    const n = (kind, src) => d.counts.filter((c) => c.kind === kind && (!src || c.source === src)).reduce((a, c) => a + c.n, 0);
    box.replaceChildren(h('h2', 'Intro\'s en aftiteling'), h('div.card-box.stack',
      h('p.muted', 'Kinoko herkent intro\'s door afleveringen van hetzelfde seizoen op geluid te vergelijken, en leest hoofdstukken uit het bestand. Daarmee werkt "Intro overslaan" en het automatisch doorgaan naar de volgende aflevering.'),
      h('div.row.wrap', h('span.badge', `${n('intro')} intro's gevonden`), h('span.badge', `${n('credits', 'audio') + n('credits', 'chapter')} aftitelingen herkend`), !d.chromaprint && h('span.badge.warn', 'ffmpeg mist chromaprint: alleen hoofdstukken'),
        d.state.running && h('span.badge.ok', `bezig ${d.state.done}/${d.state.total}`)),
      h('div.row', h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/markers/redetect', { method: 'POST' }); toast('Detectie opnieuw gestart'); }) }, icon('refresh'), 'Opnieuw detecteren'))));
  })();
  return box;
}

// Music: counts, and whether missing covers and artist pictures may be looked up online.
function musicSection() {
  const box = h('div.section');
  async function draw() {
    let d, x; try { d = await api('/api/admin/music'); x = await api('/api/admin/music/extras'); } catch { return; }
    if (!d.counts.tracks && !d.counts.albums) { box.replaceChildren(); return; }
    const lfKey = h('input.input', { placeholder: 'Last.fm API-sleutel', value: x.lastfmKey, autocomplete: 'off' }), lfSecret = h('input.input', { placeholder: x.lastfmSecret ? 'Geheim is ingesteld' : 'Last.fm gedeeld geheim', type: 'password', autocomplete: 'off' });
    const cache = h('input.input', { type: 'number', min: 100, max: 500000, value: d.cacheMb, style: { maxWidth: '130px' } });
    box.replaceChildren(h('h2', 'Muziek'), h('div.card-box.stack',
      h('div.row.wrap', h('span.chip', `${d.counts.artists} artiesten`), h('span.chip', `${d.counts.albums} albums`), h('span.chip', `${d.counts.tracks} nummers`), h('span.chip', `${d.counts.noCover} albums zonder hoes`)),
      h('p.muted', 'Titels, artiesten en hoezen komen uit de bestanden zelf. Ontbreekt een hoes of artiestfoto, dan kan Kinoko die opzoeken bij MusicBrainz, Cover Art Archive en Wikidata (gratis, zonder sleutel).'),
      h('label.row', h('span.switch', h('input', { type: 'checkbox', checked: d.online, onchange: (e) => act(null, async () => { await api('/api/admin/music', { method: 'PUT', body: { online: e.target.checked } }); toast('Opgeslagen'); }) }), h('i')), h('span', 'Ontbrekende hoezen en artiestinfo online opzoeken')),
      d.state.running && h('div.note', `Bezig met opzoeken: ${d.state.done}/${d.state.total}`),
      h('label.field', h('span', 'Ruimte voor omgezette nummers (MB). Wie een lagere kwaliteit kiest, krijgt een omgezette kopie; de oudste worden vanzelf opgeruimd.'), h('div.row', cache, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/music', { method: 'PUT', body: { cacheMb: Number(cache.value) } }); toast('Opgeslagen'); }) }, 'Opslaan'))),
      h('label.row', h('span.switch', h('input', { type: 'checkbox', checked: x.loudness, onchange: (e) => act(null, async () => { await api('/api/admin/music/extras', { method: 'PUT', body: { loudness: e.target.checked } }); toast('Opgeslagen'); }) }), h('i')), h('span', `Volume meten voor nummers zonder ReplayGain (op de achtergrond; nog ${x.unmeasured} te gaan)`)),
      x.loudnessState.running && h('div.note', `Volume meten: ${x.loudnessState.done}/${x.loudnessState.total}`),
      h('label.row', h('span.switch', h('input', { type: 'checkbox', checked: x.lyricsOnline, onchange: (e) => act(null, async () => { await api('/api/admin/music/extras', { method: 'PUT', body: { lyricsOnline: e.target.checked } }); toast('Opgeslagen'); }) }), h('i')), h('span', 'Songteksten online opzoeken bij LRCLIB (gratis, zonder sleutel)')),
      h('label.field', h('span', 'Last.fm (optioneel): voor scrobbelen door gebruikers en voor vergelijkbare artiesten bij radio. Sleutel en geheim maak je aan op last.fm/api.'),
        h('div.row.wrap', lfKey, lfSecret, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/music/extras', { method: 'PUT', body: { lastfmKey: lfKey.value, lastfmSecret: lfSecret.value } }); toast('Opgeslagen'); draw(); }) }, 'Opslaan'),
          x.lastfmKey && h('button.btn.danger', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/music/extras', { method: 'PUT', body: { clearLastfm: true } }); draw(); }) }, 'Wissen'))),
      d.counts.noCover > 0 && d.online && h('div.row', h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/music', { method: 'PUT', body: { retry: true } }); toast('Opnieuw zoeken gestart'); draw(); }) }, 'Ontbrekende hoezen opnieuw zoeken'))));
  }
  draw();
  return box;
}

// Age ratings: how many titles have one, and a way to set the missing ones by hand.
function ratingsSection() {
  const box = h('div.section');
  const AGES = [[0, 'AL'], [6, '6'], [9, '9'], [12, '12'], [14, '14'], [16, '16'], [18, '18']];
  async function draw() {
    let d; try { d = await api('/api/admin/ratings'); } catch { return; }
    const label = (a) => (a === null ? 'Onbekend' : a === 0 ? 'AL' : String(a));
    box.replaceChildren(h('h2', 'Leeftijdsclassificatie'), h('div.card-box.stack',
      h('p.muted', 'Kinoko haalt de classificatie op (TMDB als er een sleutel is, anders Wikidata of het .nfo-bestand) en zet die om naar Kijkwijzer: AL, 6, 9, 12, 14, 16 of 18. De kindermodus per gebruiker stel je in bij Gebruikers → Toegang.'),
      h('div.row.wrap', d.counts.map((c) => h('span.chip', `${label(c.age)}: ${c.n}`))),
      d.unrated.length ? h('details', h('summary', { style: { cursor: 'pointer' } }, `${d.unrated.length} titels zonder classificatie — zelf instellen`),
        h('div.list', { style: { marginTop: '10px' } }, d.unrated.map((t) => h('div.list-item', h('div.grow', h('b', t.title), h('small', [t.kind === 'show' ? 'Serie' : 'Film', t.year].filter(Boolean).join(' · '))),
          h('select.input', { 'aria-label': `Leeftijd voor ${t.title}`, style: { width: 'auto', height: '34px' }, onchange: (e) => act(null, async () => { await api(`/api/admin/titles/${t.id}/age`, { method: 'PUT', body: { age: e.target.value === '' ? null : Number(e.target.value) } }); toast('Opgeslagen'); }) },
            h('option', { value: '' }, 'Onbekend'), AGES.map(([v, l]) => h('option', { value: v }, l))))))) : h('p.muted', 'Alle titels hebben een classificatie.')));
  }
  draw();
  return box;
}

// Archiving channels and playlists with yt-dlp.
async function archivePage() {
  const lead = 'Bewaar kanalen en playlists (YouTube, podcasts) in je eigen bibliotheek. Kinoko haalt geregeld op wat nieuw is.';
  page('Archief', lead);
  let timer;
  async function draw() {
    const d = await api('/api/admin/archive');
    const name = h('input.input', { placeholder: 'Naam (bijv. Kookkanaal)', maxLength: 80 }), url = h('input.input', { placeholder: 'https://www.youtube.com/@kanaal' }), max = h('input.input', { type: 'number', min: 1, max: 200, value: 20, style: { maxWidth: '100px' }, title: 'Nieuwste aantal per keer' });
    const kind = h('select.input', { style: { width: 'auto' } }, h('option', { value: 'video' }, 'Video'), h('option', { value: 'audio' }, 'Alleen geluid (podcast, muziek)'));
    const hours = h('input.input', { type: 'number', min: 1, max: 720, value: d.hours, style: { maxWidth: '110px' } });
    main.replaceChildren(h('h1', 'Archief'), h('p.lead', lead),
      h('div.section', h('div.card-box.stack', d.installed ? h('p', `yt-dlp ${d.version || ''} is geïnstalleerd.`) : h('div.note.warn', 'yt-dlp is nog niet geïnstalleerd op de server.'),
        d.helper ? h('div.row', h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/archive/ytdlp', { method: 'POST', body: { update: d.installed } }); toast(`yt-dlp ${r.version}`); draw(); }) }, icon('download'), d.installed ? 'yt-dlp bijwerken' : 'yt-dlp installeren'))
          : h('p.muted', 'De beheerhulp ontbreekt op deze server; installeer yt-dlp dan zelf in /usr/local/bin.'),
        h('p.muted', { style: { fontSize: '13px' } }, 'Sites veranderen vaak; werkt ophalen niet meer, werk yt-dlp dan bij. Bewaar alleen wat je mag bewaren.'))),
      h('div.section', h('h2', 'Bronnen'), d.state.running && h('div.note', `Bezig: ${d.state.source} (${d.state.done}/${d.state.total})`),
        d.sources.length ? h('div.list', d.sources.map((s) => h('div.list-item', h('div.grow', h('b', s.name), h('small', `${s.kind === 'audio' ? 'Geluid' : 'Video'} · ${s.url}`), h('small', `${s.items} opgehaald${s.lastRun ? ` · laatst ${fmtDate(s.lastRun)}` : ' · nog niet opgehaald'}`),
          s.lastError && h('small', { style: { color: 'var(--bad)' } }, s.lastError)),
          h('button.btn.sm.danger', { 'aria-label': 'Verwijderen', onclick: async () => { if (await confirmDialog('Bron verwijderen?', 'Wat al is opgehaald blijft in de bibliotheek staan.', 'Verwijderen')) { await api(`/api/admin/archive/${s.id}`, { method: 'DELETE' }); draw(); } } }, icon('trash'))))) : h('p.muted', 'Nog geen bronnen.'),
        h('div.row', { style: { marginTop: '12px' } }, h('button.btn', { disabled: !d.installed || d.state.running || !d.sources.length, onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/archive/run', { method: 'POST' }); toast('Ophalen gestart'); draw(); }) }, icon('refresh'), 'Nu ophalen'))),
      h('div.section', h('h2', 'Bron toevoegen'), h('form.card-box.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => { await api('/api/admin/archive', { method: 'POST', body: { name: name.value, url: url.value, kind: kind.value, maxItems: Number(max.value) } }); toast('Toegevoegd'); draw(); }); } },
        h('label.field', h('span', 'Adres van het kanaal of de playlist'), url), h('div.row.wrap', name, kind, max), h('div.row', h('button.btn.primary', 'Toevoegen')))),
      h('div.section', h('h2', 'Hoe vaak'), h('div.card-box', h('label.field', h('span', `Elke zoveel uur ophalen. Bestanden komen in ${d.dir}.`), h('div.row', hours, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/archive', { method: 'PUT', body: { hours: Number(hours.value) } }); toast('Opgeslagen'); }) }, 'Opslaan'))))));
    clearTimeout(timer);
    if (d.state.running && main.isConnected) timer = setTimeout(() => draw().catch(() => {}), 5000);
  }
  draw().catch((e) => toast(e.message, 'bad'));
}

// Recording live tv: pick a channel, then a programme from its guide.
async function dvrPage() {
  const lead = 'Neem een programma van live tv op, één keer of elke aflevering. Opnames verschijnen in de bibliotheek "Opnames".';
  page('Opnames', lead);
  const STATUS = { scheduled: 'Ingepland', recording: 'Neemt nu op', done: 'Klaar', failed: 'Mislukt', cancelled: 'Geannuleerd' };
  let timer;
  async function draw() {
    const d = await api('/api/admin/dvr');
    const q = h('input.input', { type: 'search', placeholder: 'Zoek een zender…', style: { maxWidth: '320px' } }), found = h('div.list'), guideBox = h('div.list');
    let t;
    q.oninput = () => { clearTimeout(t); t = setTimeout(async () => {
      const r = await api(`/api/admin/dvr/channels?q=${encodeURIComponent(q.value.trim())}`);
      guideBox.replaceChildren();
      found.replaceChildren(...r.channels.map((c) => h('div.list-item', h('div.grow', h('b', c.name), h('small', c.category)), h('button.btn.sm', { onclick: () => showGuide(c) }, 'Gids bekijken'))));
    }, 300); };
    async function showGuide(c) {
      const g = await api(`/api/admin/dvr/guide/${c.id}`);
      found.replaceChildren();
      const manual = () => {
        const title = h('input.input', { placeholder: 'Titel', value: c.name }), start = h('input.input', { type: 'datetime-local' }), mins = h('input.input', { type: 'number', min: 1, max: 480, value: 60, style: { maxWidth: '110px' } });
        const m = openModal(h('form.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => { const s = Math.floor(new Date(start.value).getTime() / 1000); await api('/api/admin/dvr', { method: 'POST', body: { channelId: c.id, title: title.value, start: s, end: s + Number(mins.value) * 60 } }); toast('Ingepland'); m.close(); draw(); }); } },
          h('h2', `Opnemen van ${c.name}`), h('label.field', h('span', 'Titel'), title), h('label.field', h('span', 'Begint om'), start), h('label.field', h('span', 'Duur in minuten'), mins), h('button.btn.primary', 'Inplannen')), { small: true });
      };
      guideBox.replaceChildren(h('div.row.wrap', { style: { margin: '6px 0' } }, h('b', `Gids van ${c.name}`), h('button.btn.sm', { onclick: manual }, 'Zelf een tijd kiezen')),
        ...(g.programs.length ? g.programs.map((p) => h('div.list-item', h('div.grow', h('b', p.title), h('small', `${fmtDate(p.start)} – ${new Date(p.end * 1000).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}`)),
          h('button.btn.sm.primary', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/dvr', { method: 'POST', body: { channelId: c.id, title: p.title, start: p.start, end: p.end } }); toast('Ingepland'); draw(); }) }, 'Opnemen'),
          h('button.btn.sm', { title: 'Elke uitzending met deze titel op deze zender', onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/dvr/rules', { method: 'POST', body: { channelId: c.id, match: p.title } }); toast(`Serie-opname gemaakt (${r.scheduled} ingepland)`); draw(); }) }, 'Hele serie'))) : [h('p.muted', 'Deze zender heeft geen gids. Kies zelf een tijd.')]));
    }
    const limit = h('input.input', { type: 'number', min: 1, value: d.limitGb, style: { maxWidth: '110px' } }), keep = h('input.input', { type: 'number', min: 0, value: d.keepDays, style: { maxWidth: '110px' } }), dir = h('input.input', { value: d.dir });
    main.replaceChildren(h('h1', 'Opnames'), h('p.lead', lead),
      h('div.section', h('h2', 'Nieuwe opname'), h('div.card-box.stack', q, found, guideBox)),
      h('div.section', h('h2', 'Opnames'), d.recordings.length ? h('div.list', d.recordings.map((r) => h('div.list-item', h('div.grow', h('b', r.title, r.series && h('span.badge', { style: { marginLeft: '8px' } }, 'serie')),
        h('small', `${r.channel} · ${fmtDate(r.start)} · ${STATUS[r.status]}${r.size ? ` · ${fmtSize(r.size)}` : ''}${r.error ? ` · ${r.error}` : ''}`)),
        r.status !== 'cancelled' && h('button.btn.sm.danger', { onclick: async () => { if (r.status === 'done' && !(await confirmDialog('Opname verwijderen?', `"${r.title}" wordt van de schijf gewist.`, 'Verwijderen'))) return; await api(`/api/admin/dvr/${r.id}`, { method: 'DELETE' }); draw(); } }, r.status === 'recording' ? 'Stoppen' : r.status === 'scheduled' ? 'Annuleren' : 'Verwijderen')))) : h('p.muted', 'Nog geen opnames.')),
      d.rules.length ? h('div.section', h('h2', 'Serie-opnames'), h('div.list', d.rules.map((r) => h('div.list-item', h('div.grow', h('b', r.match), h('small', r.channel)), h('button.btn.sm.danger', { onclick: async () => { await api(`/api/admin/dvr/rules/${r.id}`, { method: 'DELETE' }); draw(); } }, 'Stoppen'))))) : null,
      h('div.section', h('h2', 'Opslag'), h('div.card-box.stack', h('p.muted', `In gebruik: ${fmtSize(d.used)} van ${d.limitGb} GB. Is de limiet bereikt, dan gaan de oudste opnames eerst weg.`),
        h('label.field', h('span', 'Limiet in GB'), limit), h('label.field', h('span', 'Opnames automatisch verwijderen na zoveel dagen (0 = nooit)'), keep), h('label.field', h('span', 'Map voor opnames'), dir),
        h('div.row', h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/dvr', { method: 'PUT', body: { limitGb: Number(limit.value), keepDays: Number(keep.value), dir: dir.value } }); toast('Opgeslagen'); draw(); }) }, 'Opslaan')))));
    clearTimeout(timer);
    if (d.recordings.some((r) => r.status === 'recording') && main.isConnected) timer = setTimeout(() => draw().catch(() => {}), 15000);
  }
  draw().catch((e) => toast(e.message, 'bad'));
}

// Live: who is watching what, and how busy the server is.
async function activityPage() {
  const lead = 'Wie er nu kijkt, hoe (direct of omgezet) en hoe druk de server het heeft. Ververst elke drie seconden.';
  page('Activiteit', lead);
  const box = h('div'); let timer;
  main.replaceChildren(h('h1', 'Activiteit'), h('p.lead', lead), box);
  async function draw() {
    if (!box.isConnected) return;
    let d; try { d = await api('/api/admin/activity'); } catch { timer = setTimeout(draw, 5000); return; }
    const s = d.system, gb = (b) => `${(b / 1e9).toFixed(1).replace('.', ',')} GB`;
    const meter = (label, pct, text) => h('div.stat', h('b', text), h('span', label), pct !== null && h('div.progress', { style: { marginTop: '8px' } }, h('i', { style: { width: `${Math.max(0, Math.min(100, pct))}%` } })));
    box.replaceChildren(
      h('div.stats', meter('processor', s.cpu, s.cpu === null ? '…' : `${s.cpu}%`), meter(`belasting (${s.cores} cores)`, null, String(s.load[0]).replace('.', ',')), meter('geheugen', (s.memUsed / s.memTotal) * 100, `${gb(s.memUsed)} / ${gb(s.memTotal)}`),
        meter('videokaart', s.gpu, s.gpu === null ? 'onbekend' : `${s.gpu}%`), meter('video-omzettingen', null, `${d.transcodes.filter((t) => t.running && t.kind === 'video').length} van ${d.limits.total}`)),
      h('div.section', h('h2', `Nu aan het kijken (${d.streams.length})`), d.streams.length ? h('div.list', d.streams.map((p) => h('div.list-item',
        h('div.grow', h('b', `${p.user} · ${p.title}${p.episode ? ` · ${p.episode}` : ''}`),
          h('small', [p.device || 'onbekend apparaat', p.mode === 'download' ? 'los afspeeladres of download' : p.transcoding ? `omgezet naar ${p.quality}p` : 'direct afgespeeld', p.remote ? 'via gekoppelde server' : null, p.paused ? 'gepauzeerd' : p.idleSeconds > 45 ? `geen teken sinds ${p.idleSeconds} s` : null].filter(Boolean).join(' · ')),
          p.duration > 0 && h('div.progress', { style: { marginTop: '8px' } }, h('i', { style: { width: `${Math.min(100, (p.position / p.duration) * 100)}%` } }))),
        h('button.btn.sm.danger', { onclick: async () => {
          const msg = prompt(`Stream van ${p.user} stoppen. Bericht voor de kijker (mag leeg):`, '');
          if (msg === null) return;
          await act(null, async () => { await api(`/api/admin/activity/${p.id}/stop`, { method: 'POST', body: { message: msg } }); toast('Stream gestopt'); }); draw();
        } }, 'Stoppen')))) : h('p.muted', 'Er kijkt nu niemand.')),
      d.transcodes.length ? h('div.section', h('h2', 'Omzettingen'), h('div.list', d.transcodes.map((t) => h('div.list-item', h('div.grow', h('b', t.file), h('small', [t.user, t.height ? `${t.height}p` : null, t.pipeline || 'start…', t.hdr ? 'HDR → SDR' : null, t.queued ? 'in de rij' : t.running ? (t.paused ? 'loopt vooruit, even gepauzeerd' : 'bezig') : 'wacht'].filter(Boolean).join(' · '))),
        h('button.btn.sm.danger', { onclick: (e) => act(e.currentTarget, async () => { await api(`/api/admin/activity/transcodes/${t.id}/stop`, { method: 'POST', body: {} }); toast('Omzetting gestopt'); draw(); }) }, 'Stoppen'))))) : null);
    clearTimeout(timer); timer = setTimeout(draw, 3000);
  }
  draw();
}

// Requests from users, and the link with Radarr/Sonarr.
async function requestsPage() {
  const lead = 'Gebruikers vragen films en series aan; jij keurt goed of af. Met Radarr en Sonarr gaat een goedgekeurd verzoek vanzelf door.';
  page('Verzoeken', lead);
  const STATUS = { pending: 'Wacht op jou', approved: 'Goedgekeurd', declined: 'Afgewezen', available: 'Beschikbaar' };
  async function draw() {
    const d = await api('/api/admin/requests');
    const decide = (r, status) => act(null, async () => { const note = status === 'declined' ? prompt('Reden (mag leeg):', '') : ''; if (note === null) return; const x = await api(`/api/admin/requests/${r.id}`, { method: 'PUT', body: { status, note } }); toast(x.forwardError ? `Goedgekeurd, maar doorsturen mislukte: ${x.forwardError}` : x.forwarded ? `Goedgekeurd en doorgestuurd naar ${x.forwarded === 'radarr' ? 'Radarr' : 'Sonarr'}` : 'Opgeslagen', x.forwardError ? 'bad' : ''); draw(); });
    const arrForm = (which, label, placeholder) => {
      const url = h('input.input', { placeholder, value: d[which].url }), key = h('input.input', { placeholder: 'API-sleutel', value: d[which].key, autocomplete: 'off' });
      return h('div.stack', { style: { gap: '8px' } }, h('b', label), h('div.row.wrap', url, key, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/requests/settings', { method: 'PUT', body: { [which]: { url: url.value, key: key.value } } }); toast('Opgeslagen'); draw(); }) }, 'Opslaan')));
    };
    const map = h('textarea.input', { rows: 2, placeholder: '/movies = /mnt/media/films', style: { height: 'auto', padding: '10px 12px' } }, d.pathMap);
    const hook = d.hookPath ? location.origin + d.hookPath : null;
    main.replaceChildren(h('h1', 'Verzoeken'), h('p.lead', lead),
      h('div.section', d.requests.length ? h('div.list', d.requests.map((r) => h('div.list-item', r.poster ? h('img', { src: r.poster, alt: '', style: { width: '42px', aspectRatio: '2/3', objectFit: 'cover', borderRadius: '6px' } }) : null,
        h('div.grow', h('b', `${r.title}${r.year ? ` (${r.year})` : ''}`), h('small', `${r.kind === 'show' ? 'Serie' : 'Film'} · aangevraagd door ${r.user} · ${fmtDate(r.created_at)} · ${STATUS[r.status]}${r.forwarded ? ` · doorgestuurd` : ''}${r.forwardError ? ` · doorsturen mislukt: ${r.forwardError}` : ''}${r.note ? ` · "${r.note}"` : ''}${r.onServer ? ' · staat al op deze server, maar de aanvrager heeft er geen toegang toe' : ''}`)),
        r.status !== 'available' && r.status !== 'approved' && h('button.btn.sm.primary', { onclick: () => decide(r, 'approved') }, 'Goedkeuren'),
        r.status === 'pending' && h('button.btn.sm', { onclick: () => decide(r, 'declined') }, 'Afwijzen'),
        h('button.btn.sm.danger', { 'aria-label': 'Verwijderen', onclick: async () => { await api(`/api/admin/requests/${r.id}`, { method: 'DELETE' }); draw(); } }, icon('trash'))))) : h('p.muted', 'Nog geen verzoeken.')),
      h('div.section', h('h2', 'Radarr en Sonarr (optioneel)'), h('div.card-box.stack', h('p.muted', 'Vul adres en API-sleutel in (Radarr/Sonarr → Settings → General). Kinoko gebruikt de eerste map en het eerste kwaliteitsprofiel dat daar is ingesteld.'),
        arrForm('radarr', 'Radarr (films)', 'http://192.168.1.10:7878'), arrForm('sonarr', 'Sonarr (series)', 'http://192.168.1.10:8989'))),
      h('div.section', h('h2', 'Webhook: meteen scannen na een import'), h('div.card-box.stack',
        h('p.muted', 'Voeg dit adres in Radarr/Sonarr toe onder Settings → Connect → Webhook ("On Import" en "On Upgrade"). Het adres bevat een geheime code; deel het niet.'),
        hook ? [h('div.codebox', h('span.grow', { style: { wordBreak: 'break-all' } }, hook), h('button.btn.sm', { onclick: () => copyText(hook, 'Adres gekopieerd') }, icon('copy'))),
          h('div.row.wrap', h('button.btn', { onclick: async () => { if (await confirmDialog('Nieuw adres maken?', 'Het oude adres werkt daarna niet meer; pas het aan in Radarr en Sonarr.', 'Nieuw adres')) { await api('/api/admin/requests/settings', { method: 'PUT', body: { newHook: true } }); draw(); } } }, 'Nieuw adres'),
            h('button.btn.danger', { onclick: async () => { await api('/api/admin/requests/settings', { method: 'PUT', body: { removeHook: true } }); draw(); } }, 'Uitzetten'))]
          : h('div.row', h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/requests/settings', { method: 'PUT', body: { newHook: true } }); draw(); }) }, 'Webhook aanzetten')),
        h('label.field', h('span', 'Ziet Radarr/Sonarr de mappen onder een ander pad? Eén regel per map: pad daar = pad hier'), map),
        h('div.row', h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/requests/settings', { method: 'PUT', body: { pathMap: map.value } }); toast('Opgeslagen'); }) }, 'Paden opslaan')))));
  }
  draw().catch((e) => toast(e.message, 'bad'));
}

// Which libraries one user may see.
function accessDialog(u, libraries, after) {
  const all = h('input', { type: 'checkbox', checked: u.allLibraries });
  const peers = h('input', { type: 'checkbox', checked: u.allowPeers });
  const boxes = libraries.map((l) => [l.id, h('input', { type: 'checkbox', checked: u.allLibraries || u.libraries.includes(l.id) })]);
  const list = h('div.stack', { style: { gap: '8px', paddingLeft: '4px' } }, libraries.map((l, i) => h('label.row', boxes[i][1], h('span', `${l.name} (${l.type === 'movies' ? 'films' : l.type === 'shows' ? 'series' : 'muziek'})`))));
  const age = h('select.input', { style: { width: 'auto' } }, h('option', { value: '', selected: u.maxAge === null || u.maxAge === undefined }, 'Geen leeftijdsgrens'),
    [[0, 'AL'], [6, '6'], [9, '9'], [12, '12'], [14, '14'], [16, '16'], [18, '18']].map(([v, l]) => h('option', { value: v, selected: u.maxAge === v }, v === 0 ? 'Alleen AL (alle leeftijden)' : `Tot en met ${l} jaar`)));
  const unrated = h('input', { type: 'checkbox', checked: u.hideUnrated !== false }), kidsHome = h('input', { type: 'checkbox', checked: !!u.kidsHome });
  const kidsBox = h('div.stack', { style: { gap: '8px', paddingLeft: '4px' } }, h('label.row', unrated, h('span', 'Titels zonder classificatie ook verbergen')), h('label.row', kidsHome, h('span', 'Eenvoudige home voor kinderen')));
  const syncAge = () => { kidsBox.style.display = age.value === '' ? 'none' : ''; }; age.onchange = syncAge; syncAge();
  const sync = () => { for (const [, b] of boxes) b.disabled = all.checked; list.style.opacity = all.checked ? '.5' : '1'; };
  all.onchange = sync; sync();
  const m = openModal(h('form.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => {
    await api(`/api/admin/users/${u.id}`, { method: 'PUT', body: { allLibraries: all.checked, allowPeers: peers.checked, libraries: boxes.filter(([, b]) => b.checked).map(([id]) => id), maxAge: age.value === '' ? null : Number(age.value), hideUnrated: unrated.checked, kidsHome: kidsHome.checked } });
    toast('Opgeslagen'); m.close(); after();
  }); } }, h('h2', `Toegang van ${u.name}`), h('p.muted', 'Wat niet is aangevinkt bestaat voor deze gebruiker niet: het komt niet voor in home, zoeken, collecties of samen kijken.'),
    h('label.row', all, h('b', 'Alle bibliotheken, ook nieuwe')), list, h('label.row', peers, h('span', 'Titels van gekoppelde servers')),
    h('h3', { style: { marginTop: '6px' } }, 'Kindermodus'), h('p.muted', { style: { fontSize: '13px' } }, 'Alles boven de leeftijdsgrens wordt overal verborgen. Live tv is dan ook uit.'), age, kidsBox,
    h('button.btn.primary', 'Opslaan')), { small: true });
}

async function auditPage() {
  const lead = 'Wie wat heeft gedaan op deze server: inlogpogingen, wijzigingen aan gebruikers en instellingen, koppelingen en updates.';
  page('Logboek', lead);
  let action = '', q = '', timer;
  const rows = h('div.list'), more = h('button.btn.hide', 'Meer laden');
  const search = h('input.input', { type: 'search', placeholder: 'Zoek op naam, IP-adres of omschrijving', style: { maxWidth: '340px' }, oninput: () => { clearTimeout(timer); timer = setTimeout(() => { q = search.value.trim(); load(true); }, 300); } });
  const filter = h('select.input', { style: { width: 'auto' }, onchange: () => { action = filter.value; load(true); } }, h('option', { value: '' }, 'Alles'));
  const days = h('input.input', { type: 'number', min: 1, max: 3650, style: { maxWidth: '110px' } });
  let last = 0, filled = false;
  async function load(reset) {
    if (reset) { last = 0; rows.replaceChildren(); }
    const d = await api(`/api/admin/audit?action=${encodeURIComponent(action)}&q=${encodeURIComponent(q)}${last ? `&before=${last}` : ''}`);
    if (!filled) { filled = true; filter.append(...d.actions.map((a) => h('option', { value: a.id }, a.label))); days.value = d.days; }
    rows.append(...d.entries.map((e) => h('div.list-item', h('div.grow', h('b', e.label, e.user && h('span.muted', { style: { fontWeight: 400 } }, ` · ${e.user}`)), h('small', [fmtDate(e.at), e.ip, e.detail].filter(Boolean).join(' · '))),
      e.action === 'login.fail' && h('span.badge.warn', 'mislukt'))));
    if (!rows.children.length) rows.append(h('p.muted', 'Niets gevonden.'));
    last = d.entries.length ? d.entries[d.entries.length - 1].id : last;
    more.classList.toggle('hide', d.entries.length < 100);
  }
  more.onclick = () => act(more, () => load(false));
  main.replaceChildren(h('h1', 'Logboek'), h('p.lead', lead), h('div.row.wrap', { style: { marginBottom: '16px' } }, search, filter),
    h('div.section', rows, h('div.row', { style: { marginTop: '12px' } }, more)),
    h('div.section', h('h2', 'Bewaartermijn'), h('div.card-box', h('label.field', h('span', 'Regels ouder dan zoveel dagen worden gewist'), h('div.row', days, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/audit', { method: 'PUT', body: { days: Number(days.value) } }); toast('Opgeslagen'); }) }, 'Opslaan'))))));
  load(true).catch((e) => toast(e.message, 'bad'));
}

async function backupsPage() {
  const lead = 'Elke dag maakt Kinoko een kopie van de database (accounts, voortgang, instellingen). Je mediabestanden zitten er niet in.';
  page('Back-ups', lead);
  async function draw() {
    const d = await api('/api/admin/backups');
    const keep = h('input.input', { type: 'number', min: 1, max: 365, value: d.keep, style: { maxWidth: '110px' } });
    const download = (name) => act(null, async () => {
      // The download needs the session header, so it is fetched and handed to the browser as a file.
      const r = await fetch(`/api/admin/backups/${name}`, { headers: { Authorization: `Bearer ${state.token}` } });
      if (!r.ok) throw new Error('Downloaden is mislukt.');
      const a = h('a', { href: URL.createObjectURL(await r.blob()), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
    main.replaceChildren(h('h1', 'Back-ups'), h('p.lead', lead),
      h('div.section', h('div.card-box.stack',
        h('label.row', h('input', { type: 'checkbox', checked: d.daily, onchange: (e) => act(null, async () => { await api('/api/admin/backups', { method: 'PUT', body: { daily: e.target.checked } }); toast('Opgeslagen'); }) }), h('span', 'Elke dag automatisch een back-up maken')),
        h('label.field', h('span', 'Aantal back-ups om te bewaren'), h('div.row', keep, h('button.btn', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/backups', { method: 'PUT', body: { keep: Number(keep.value) } }); toast('Opgeslagen'); }) }, 'Opslaan'))),
        h('div.row', h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/backups', { method: 'POST' }); toast('Back-up gemaakt'); await draw(); }) }, icon('download'), 'Nu een back-up maken')))),
      h('div.section', h('h2', 'Bewaarde back-ups'), d.backups.length ? h('div.list', d.backups.map((b) => h('div.list-item', h('div.grow', h('b', fmtDate(b.created_at)), h('small', `${b.name} · ${fmtSize(b.size)}`)),
        h('button.btn.sm', { onclick: () => download(b.name) }, icon('download'), 'Downloaden'),
        h('button.btn.sm.danger', { 'aria-label': 'Verwijderen', onclick: async () => { if (await confirmDialog('Back-up verwijderen?', `${b.name} wordt van de server gewist.`, 'Verwijderen')) { await api(`/api/admin/backups/${b.name}`, { method: 'DELETE' }); draw(); } } }, icon('trash'))))) : h('p.muted', 'Nog geen back-ups.')),
      h('p.muted', { style: { fontSize: '13px' } }, 'Een back-up bevat ook wachtwoord-hashes en de sleutels van gekoppelde servers en diensten (live tv, TMDB, Radarr). Inloggen met een back-up kan niet, behalve met kopieën van vóór deze versie; die verdwijnen vanzelf uit de lijst. Bewaar een gedownloade kopie op een veilige plek.'));
  }
  draw().catch((e) => toast(e.message, 'bad'));
}

async function webhooksPage() {
  const lead = 'Laat Kinoko een bericht sturen als er iets gebeurt, bijvoorbeeld naar een Discord-kanaal.';
  page('Meldingen', lead);
  async function draw() {
    const d = await api('/api/admin/webhooks');
    const form = (hook = null) => {
      const name = h('input.input', { placeholder: 'Naam (bijv. Discord #kinoko)', value: hook ? hook.name : '', maxLength: 40 });
      const url = h('input.input', { placeholder: hook ? `Adres ongewijzigd laten (${hook.url})` : 'https://discord.com/api/webhooks/…', autocomplete: 'off' });
      const format = h('select.input', { style: { width: 'auto' } }, h('option', { value: 'discord', selected: !hook || hook.format === 'discord' }, 'Discord'), h('option', { value: 'json', selected: hook && hook.format === 'json' }, 'Algemene JSON'));
      const boxes = d.events.map((e) => [e.id, h('input', { type: 'checkbox', checked: hook ? hook.events.includes(e.id) : e.id !== 'playback.started' })]);
      const m = openModal(h('form.stack', { onsubmit: (ev) => { ev.preventDefault(); act(ev.submitter, async () => {
        const body = { name: name.value, format: format.value, events: boxes.filter(([, b]) => b.checked).map(([id]) => id), ...(url.value.trim() && { url: url.value }) };
        await api(hook ? `/api/admin/webhooks/${hook.id}` : '/api/admin/webhooks', { method: hook ? 'PUT' : 'POST', body }); toast('Opgeslagen'); m.close(); draw();
      }); } }, h('h2', hook ? 'Webhook bewerken' : 'Webhook toevoegen'), h('label.field', h('span', 'Naam'), name), h('label.field', h('span', 'Adres'), url), h('label.field', h('span', 'Formaat'), format),
        h('div.stack', { style: { gap: '8px' } }, h('span.muted', 'Stuur een bericht bij:'), d.events.map((e, i) => h('label.row', boxes[i][1], h('span', e.label)))),
        h('button.btn.primary', 'Opslaan')), { small: true });
    };
    main.replaceChildren(h('h1', 'Meldingen'), h('p.lead', lead),
      h('div.section', d.webhooks.length ? h('div.list', d.webhooks.map((w) => h('div.list-item', h('div.grow', h('b', w.name), h('small', `${w.format === 'discord' ? 'Discord' : 'JSON'} · ${w.url} · ${w.events.length} gebeurtenis${w.events.length === 1 ? '' : 'sen'}`),
        w.last_error && h('small', { style: { color: 'var(--bad)' } }, `Laatste poging mislukt: ${w.last_error} (${fmtDate(w.last_at)})`)),
        h('button.btn.sm', { onclick: (e) => act(e.currentTarget, async () => { await api(`/api/admin/webhooks/${w.id}/test`, { method: 'POST' }); toast('Testbericht verstuurd'); draw(); }) }, 'Testen'),
        h('button.btn.sm', { onclick: () => form(w) }, 'Bewerken'),
        h('button.btn.sm.danger', { 'aria-label': 'Verwijderen', onclick: async () => { if (await confirmDialog('Webhook verwijderen?', `${w.name} krijgt geen berichten meer.`, 'Verwijderen')) { await api(`/api/admin/webhooks/${w.id}`, { method: 'DELETE' }); draw(); } } }, icon('trash'))))) : h('p.muted', 'Nog geen webhooks.')),
      h('div.row', h('button.btn.primary', { onclick: () => form() }, icon('plus'), 'Webhook toevoegen')));
  }
  draw().catch((e) => toast(e.message, 'bad'));
}

async function usersPage() {
  page('Gebruikers', 'Iedereen heeft een eigen account met eigen voortgang, lijst en aanbevelingen.');
  async function draw() {
    const d = await api('/api/admin/users');
    const inviteUrl = (c) => `${location.origin}/join/${c}`;
    main.replaceChildren(h('h1', 'Gebruikers'), h('p.lead', 'Iedereen heeft een eigen account met eigen voortgang, lijst en aanbevelingen.'),
      h('div.section', h('div.list', d.users.map((u) => h('div.list-item', h(`div.avatar.${u.avatar}`, u.name[0]), h('div.grow', h('b', u.name, u.twoFactor && h('span.badge', { style: { marginLeft: '8px' } }, '2FA')), h('small', `${u.role === 'admin' ? 'Beheerder' : 'Kijker'}${u.role !== 'admin' && u.maxAge !== null && u.maxAge !== undefined ? ` · kindermodus t/m ${u.maxAge === 0 ? 'AL' : u.maxAge}` : ''}${u.role !== 'admin' && !u.allLibraries ? ` · ${u.libraries.length} van ${d.libraries.length} bibliotheken` : ''}`)),
        u.role !== 'admin' && h('button.btn.sm', { onclick: () => accessDialog(u, d.libraries, draw) }, 'Toegang'),
        u.twoFactor && u.id !== state.user.id && h('button.btn.sm', { title: 'Als iemand zijn telefoon kwijt is', onclick: async () => { if (await confirmDialog('Tweestapsverificatie resetten?', `${u.name} logt daarna weer in met alleen het wachtwoord en kan het opnieuw instellen.`, 'Resetten')) { await api(`/api/admin/users/${u.id}`, { method: 'PUT', body: { reset2fa: true } }); toast('Gereset'); draw(); } } }, '2FA resetten'),
        h('select.input', { title: 'Maximale streamkwaliteit', 'aria-label': `Maximale kwaliteit voor ${u.name}`, style: { width: 'auto', height: '34px' }, onchange: (e) => act(null, async () => { await api(`/api/admin/users/${u.id}`, { method: 'PUT', body: { maxQuality: e.target.value } }); toast('Opgeslagen'); }) },
          [['', 'Geen limiet'], ['1080', 'Max. 1080p · 8 Mbps'], ['720', 'Max. 720p · 4 Mbps'], ['480', 'Max. 480p · 1,5 Mbps'], ['360', 'Max. 360p · 0,7 Mbps']].map(([v, l]) => h('option', { value: v, selected: (u.maxQuality || '') === v }, l))),
        u.id !== state.user.id && h('button.btn.sm.danger', { onclick: async () => { if (await confirmDialog('Gebruiker verwijderen?', `${u.name} kan niet meer inloggen en de kijkgeschiedenis wordt gewist.`, 'Verwijderen')) { await api(`/api/admin/users/${u.id}`, { method: 'DELETE' }); draw(); } } }, icon('trash')))))),
      h('div.section', h('h2', 'Uitnodigen'), h('div.card-box.stack', h('p.muted', 'Maak een uitnodigingslink. Wie hem opent kiest zelf een naam en wachtwoord. De link is 7 dagen geldig en werkt één keer.'),
        d.invites.map((i) => h('div.codebox', h('span.grow', inviteUrl(i.code)), h('button.btn.sm', { onclick: () => copyText(inviteUrl(i.code), 'Link gekopieerd') }, icon('copy')), h('button.btn.sm.danger', { onclick: async () => { await api(`/api/admin/users/invite/${i.code}`, { method: 'DELETE' }); draw(); } }, icon('x')))),
        h('div.row', h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/users/invite', { method: 'POST' }); await copyText(inviteUrl(r.code), 'Uitnodiging gekopieerd'); draw(); }) }, icon('link'), 'Nieuwe uitnodigingslink')))));
  }
  draw().catch((e) => toast(e.message, 'bad'));
}

async function peersPage() {
  async function draw() {
    const d = await api('/api/admin/peers');
    const link = h('input.input', { placeholder: 'https://…/link/…' });
    const mutual = h('input', { type: 'checkbox', checked: true });
    main.replaceChildren(h('h1', 'Gekoppelde servers'), h('p.lead', 'Koppel je Kinoko aan die van een vriend. Elkaars bibliotheken verschijnen dan als eigen titels; staat een film op beide servers, dan kiest Kinoko automatisch de versie met de hoogste bitrate.'),
      !d.publicUrl && h('div.note.warn', { style: { marginBottom: '18px' } }, 'Er is nog geen publiek adres ingesteld. Voor koppelen moet de andere server jou kunnen bereiken — stel dit in bij ', h('a', { href: '/beheer/toegang' }, 'Externe toegang'), '.'),
      h('div.section', d.peers.length ? h('div.list', d.peers.map((p) => h('div.list-item', h('div.option', { style: { width: 'auto', padding: 0, border: 0, background: 'none' } }, h('div.ico', icon('link'))),
        h('div.grow', h('b', p.name), h('small.mono', p.url), h('small', `${p.files} bestanden · laatste sync ${fmtDate(p.last_sync)}`), p.last_error && h('small', { style: { color: 'var(--bad)' } }, p.last_error)),
        p.receiving && h('span.badge.ok', 'jij ziet hun bibliotheek'), p.sharing && h('span.badge', 'zij zien de jouwe'),
        p.receiving && h('button.btn.sm', { onclick: (e) => act(e.currentTarget, async () => { const r = await api(`/api/admin/peers/${p.id}/sync`, { method: 'POST' }); toast(`${r.files} bestanden gesynchroniseerd`); draw(); }) }, icon('refresh')),
        h('button.btn.sm.danger', { onclick: async () => { if (await confirmDialog('Koppeling verbreken?', `Titels van ${p.name} verdwijnen uit je bibliotheek en zij verliezen toegang tot de jouwe.`, 'Verbreken')) { await api(`/api/admin/peers/${p.id}`, { method: 'DELETE' }); draw(); } } }, icon('trash')))))
        : h('p.muted', 'Nog geen koppelingen.')),
      h('div.section', h('h2', 'Iemand uitnodigen'), h('div.card-box.stack', h('p.muted', 'Maak een koppellink en stuur die naar de beheerder van de andere server. Die plakt hem hieronder in zijn eigen Kinoko.'),
        h('label.row', h('span.switch', mutual, h('i')), h('span', 'Wederzijds: ik wil hun bibliotheek ook zien')),
        d.invites.map((i) => h('div.codebox', h('span.grow', i.link), h('button.btn.sm', { onclick: () => copyText(i.link, 'Koppellink gekopieerd') }, icon('copy')), h('button.btn.sm.danger', { onclick: async () => { await api(`/api/admin/peers/invite/${i.token}`, { method: 'DELETE' }); draw(); } }, icon('x')))),
        h('div.row', h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/peers/invite', { method: 'POST', body: { mutual: mutual.checked } }); await copyText(r.link, 'Koppellink gekopieerd'); draw(); }) }, icon('link'), 'Koppellink maken')))),
      h('div.section', h('h2', 'Koppellink ontvangen?'), h('div.card-box.stack', h('label.field', h('span', 'Plak hier de link die je kreeg'), link),
        h('div.row', h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/peers/link', { method: 'POST', body: { link: link.value } }); toast(`Gekoppeld met ${r.name} — ${r.files} bestanden`); draw(); }) }, 'Koppelen')))));
  }
  draw().catch((e) => toast(e.message, 'bad'));
}

async function iptvPage() {
  async function sync(s, force = false) {
    try { const r = await api(`/api/admin/iptv/${s.id}/sync`, { method: 'POST', body: { force } }); toast(`${r.channels} zenders`); } catch (e) {
      // Far fewer channels than before: more often a fault at the provider than what they meant.
      if (e.status !== 409 || force) { draw(); throw e; }
      if (await confirmDialog('Veel minder zenders', `${e.message} Toch overnemen? Favorieten blijven bewaard.`, 'Overnemen')) return sync(s, true);
    }
    return draw();
  }
  function editGuide(s) {
    const url = h('input.input', { value: s.epg_url || '', placeholder: s.epg_found || 'https://voorbeeld.nl/gids.xml.gz' });
    const m = openModal(h('form.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => { const r = await api(`/api/admin/iptv/${s.id}`, { method: 'PUT', body: { epgUrl: url.value } }); m.close(); toast(`${r.programs} programma's gevonden`); draw(); }); } },
      h('h2', 'Programmagids'), h('p.muted', s.epg_found ? 'Leeg laten gebruikt de gids die de playlist zelf noemt.' : 'Het adres van een XMLTV-gids. Daarmee zie je wat er op is en kun je uit de gids opnemen.'), url, h('button.btn.primary', { type: 'submit' }, 'Opslaan en ophalen')), { small: true });
  }
  async function draw() {
    const d = await api('/api/admin/iptv');
    let kind = 'xtream';
    const name = h('input.input', { placeholder: 'Naam (bijv. Mijn IPTV)' }), url = h('input.input', { placeholder: 'http://provider.tv:8080' }), user = h('input.input', { placeholder: 'Gebruikersnaam', autocomplete: 'off' }), pass = h('input.input', { placeholder: 'Wachtwoord', type: 'password', autocomplete: 'new-password' });
    const proxy = h('input', { type: 'checkbox' });
    const kinds = h('div.row'), creds = h('div.row', user, pass);
    const drawKind = () => { kinds.replaceChildren(['xtream', 'm3u'].map((k) => h(`button.chip${k === kind ? '.on' : ''}`, { onclick: () => { kind = k; drawKind(); } }, k === 'xtream' ? 'Xtream Codes' : 'M3U-playlist'))); creds.classList.toggle('hide', kind !== 'xtream'); url.placeholder = kind === 'xtream' ? 'http://provider.tv:8080' : 'https://voorbeeld.nl/playlist.m3u'; };
    drawKind();
    main.replaceChildren(h('h1', 'Live tv'), h('p.lead', 'Voeg je IPTV-abonnement één keer toe; daarna staan de zenders op elk apparaat in Kinoko.'),
      h('div.section', d.sources.length ? h('div.list', d.sources.map((s) => h('div.list-item', h('div.grow', h('b', s.name), h('small', `${s.kind === 'xtream' ? 'Xtream' : 'M3U'} · ${s.channels} zenders · bijgewerkt ${fmtDate(s.last_sync)}`), s.programs > 0 && h('small', `${s.programs} programma's in de gids`), [s.last_error, s.epg_error].filter(Boolean).map((e) => h('small', { style: { color: 'var(--bad)' } }, e))),
        h('label.row', { title: 'Stream loopt via Kinoko; inloggegevens van de provider blijven op de server' }, h('span.switch', h('input', { type: 'checkbox', checked: s.proxy, onchange: (e) => api(`/api/admin/iptv/${s.id}`, { method: 'PUT', body: { proxy: e.target.checked } }) }), h('i')), h('small', 'via server')),
        h('button.btn.sm', { onclick: (e) => act(e.currentTarget, () => sync(s)) }, icon('refresh')),
        s.kind === 'm3u' && h('button.btn.sm', { onclick: () => editGuide(s) }, 'Gids'),
        h('button.btn.sm.danger', { onclick: async () => { if (await confirmDialog('Bron verwijderen?', `Alle zenders van "${s.name}" verdwijnen.`, 'Verwijderen')) { await api(`/api/admin/iptv/${s.id}`, { method: 'DELETE' }); draw(); } } }, icon('trash'))))) : h('p.muted', 'Nog geen bronnen.')),
      h('div.section', h('h2', 'Bron toevoegen'), h('div.card-box.stack', kinds, name, url, creds,
        h('label.row', h('span.switch', proxy, h('i')), h('span', 'Streams via deze server laten lopen (verbergt je inloggegevens voor kijkers)')),
        h('div.row', h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/admin/iptv', { method: 'POST', body: { name: name.value, kind, url: url.value, username: user.value, password: pass.value, proxy: proxy.checked } }); toast(`${r.channels} zenders toegevoegd`); draw(); }) }, 'Toevoegen en zenders ophalen')))));
  }
  draw().catch((e) => toast(e.message, 'bad'));
}

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------
export function setupView() {
  const STEPS = ['Welkom', 'Account', 'Bibliotheken', 'Metadata', 'Transcoderen', 'Toegang', 'Klaar'];
  // Reloading mid-way continues after the account step.
  let step = state.user ? 2 : 0;
  const card = h('div.auth-card.wide');
  setView(h('div.auth', card));

  const foot = (nextLabel, onNext, { back = true, skip = false } = {}) => h('div.wizard-foot', back && step > 2 ? h('button.btn', { type: 'button', onclick: () => show(step - 1) }, 'Terug') : null, h('span.spacer'),
    skip && h('button.btn', { type: 'button', onclick: () => show(step + 1) }, 'Sla over'), h('button.btn.primary', { onclick: onNext }, nextLabel));

  function show(n) {
    step = n;
    const head = [h('div.row', h('div.logo', h('span', 'Kinoko')), h('span.spacer'), h('span.faint', `${n + 1} / ${STEPS.length}`)), h('div.steps', { style: { marginTop: '18px' } }, STEPS.map((_, i) => h(`i${i <= n ? '.on' : ''}`)))];
    const body = h('div.step-body');
    if (n === 0) {
      body.append(h('div.welcome-art', h('div')), h('h1', { style: { textAlign: 'center', marginTop: 0 } }, 'Welkom bij Kinoko'), h('p.muted', { style: { textAlign: 'center', marginBottom: '20px' } }, 'Je eigen streamingdienst, op je eigen server. In een paar stappen staat alles klaar.'),
        h('div.feature-list', [['film', 'Films & series', 'Automatisch posters, cast en collecties'], ['users', 'Samen kijken', 'Nodig iemand uit met een link'], ['link', 'Bibliotheken delen', 'Koppel servers van vrienden'], ['tv', 'Live tv', 'Je IPTV-abonnement erbij'], ['bolt', 'Hardware-transcoding', 'Soepel op elk apparaat'], ['dice', 'Watch Night', 'Laat het seizoen kiezen']].map(([ic, a, b]) => h('div', icon(ic), h('div', h('b', a), h('span', b))))),
        h('div.wizard-foot', h('span.spacer'), h('button.btn.primary.lg', { onclick: () => show(1) }, 'Aan de slag')));
    } else if (n === 1) {
      const server = h('input.input', { value: 'Kinoko', maxLength: 40 }), name = h('input.input', { autocomplete: 'username', required: true, minLength: 2, autofocus: true }), pass = h('input.input', { type: 'password', autocomplete: 'new-password', required: true, minLength: 6 });
      body.append(h('h1', 'Maak je beheerdersaccount'), h('p.muted', { style: { marginBottom: '18px' } }, 'Hiermee beheer je de server en log je in op je apparaten.'),
        h('form.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => {
          const r = await api('/api/setup', { method: 'POST', body: { name: name.value, password: pass.value, serverName: server.value } });
          setToken(r.token); state.user = r.user; state.info.needsSetup = false; state.info.name = server.value || 'Kinoko'; show(2);
        }); } }, h('label.field', h('span', 'Naam van je server'), server, h('small', 'Zien anderen als je bibliotheken deelt, bijv. "Kinoko van Sam".')),
          h('label.field', h('span', 'Jouw naam'), name), h('label.field', h('span', 'Wachtwoord'), pass, h('small', 'Minstens 6 tekens.')),
          h('div.wizard-foot', h('span.spacer'), h('button.btn.primary', 'Account aanmaken'))));
    } else if (n === 2) {
      body.append(h('h1', 'Waar staan je films en series?'), h('p.muted', { style: { marginBottom: '18px' } }, 'Voeg één of meer mappen toe. Kinoko begint direct met scannen; je kunt ondertussen gewoon verder.'), librariesPanel(), foot('Verder', () => show(3), { skip: false }));
    } else if (n === 3) {
      body.append(h('h1', 'Posters, cast en genres'), h('p.muted', { style: { marginBottom: '18px' } }, 'Dit gaat vanzelf. Een TMDB-sleutel is alleen een extraatje.'), metadataPanel(true), foot('Verder', () => show(4)));
    } else if (n === 4) {
      body.append(h('h1', 'Hardware-versnelling'), h('p.muted', { style: { marginBottom: '18px' } }, 'Kinoko heeft getest wat deze server kan.'), transcodePanel(), foot('Verder', () => show(5)));
    } else if (n === 5) {
      body.append(h('h1', 'Hoe wil je erbij kunnen?'), h('p.muted', { style: { marginBottom: '18px' } }, 'Kies waar Kinoko bereikbaar is. Je kunt dit later altijd aanpassen in Beheer.'), remotePanel(true), foot('Verder', () => show(6)));
    } else {
      const url = h('span.grow', location.origin);
      api('/api/admin/settings').then((d) => { url.textContent = d.publicUrl || d.currentUrl; qr.replaceChildren(qrSvg(d.publicUrl || d.currentUrl)); }).catch(() => {});
      const qr = h('div');
      body.append(h('div.welcome-art', h('div')), h('h1', { style: { textAlign: 'center', marginTop: 0 } }, 'Je Kinoko staat klaar'), h('p.muted', { style: { textAlign: 'center', marginBottom: '20px' } }, 'Installeer de app op je telefoon of tv en vul dit adres in — of kijk direct hier in de browser.'),
        h('div.row.wrap', { style: { justifyContent: 'center', gap: '22px' } }, qr, h('div.stack', { style: { maxWidth: '300px' } }, h('div.codebox', url, h('button.btn.sm', { onclick: () => copyText(url.textContent) }, icon('copy'))), h('p.faint', { style: { fontSize: '13px' } }, 'Tip: nodig vrienden uit via Beheer → Gebruikers, of koppel hun server via Beheer → Gekoppelde servers.'))),
        h('div.wizard-foot', h('span.spacer'), h('button.btn.primary.lg', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/settings', { method: 'PUT', body: { onboarded: true } }); state.onboarded = true; go('/'); }) }, 'Open Kinoko'), h('span.spacer')));
    }
    card.replaceChildren(...head, body);
  }
  show(step);
}
