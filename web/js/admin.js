// The admin pages: the menu with its search field, the register of settings, the bar that saves, and the overview.
// The other pages are in adminpages.js, those about files and titles in library.js.
import { api, h, icon, state, go, app, nav, toast, act, copyText, confirmDialog, failure, fmtDate, fmtSize, qrSvg, setting, leaveGuard, pageTitle, homeAddress } from './core.js';
import { PAGES } from './adminpages.js';

// ---------------------------------------------------------------------------
// The menu. Old addresses keep working: apps and manuals point to them.
// ---------------------------------------------------------------------------
const GROUPS = [
  ['', [['overzicht', 'Overzicht', 'Vraagt iets aandacht, en hoe druk is de server'], ['activiteit', 'Activiteit', 'Wie er nu kijkt en wat de server omzet']]],
  ['Bibliotheek', [['mappen', 'Mappen', 'Waar je films, series en muziek staan'], ['nakijken', 'Nakijken', 'Wat niet is herkend of niet meer te vinden is'], ['gegevens', 'Posters en gegevens', 'Taal, bron, leeftijden en hoezen'], ['verzoeken', 'Verzoeken', 'Wat gebruikers graag willen zien'], ['archief', 'Archief', 'Kanalen en podcasts zelf bewaren']]],
  ['Mensen', [['gebruikers', 'Gebruikers', 'Accounts, toegang en uitnodigen']]],
  ['Afspelen', [['omzetten', 'Omzetten', 'Een lichtere versie maken tijdens het kijken'], ['intros', "Intro's en previews", "Intro overslaan en plaatjes bij het spoelen"]]],
  ['Live tv', [['zenders', 'Zenders', 'Je IPTV-abonnement of M3U-lijst'], ['opnames', 'Opnames', 'Programma’s opnemen en bewaren']]],
  ['Verbindingen', [['toegang', 'Toegang van buiten', 'Kinoko bereiken buiten je huis'], ['servers', 'Gekoppelde servers', 'Bibliotheken delen met een andere Kinoko'], ['radarr-sonarr', 'Radarr en Sonarr', 'Goedgekeurde verzoeken doorsturen'], ['meldingen', 'Meldingen', 'Berichten naar Discord of een webhook']]],
  ['Server', [['algemeen', 'Algemeen', 'Naam, inloggen en bijwerken'], ['back-ups', 'Back-ups', 'Bewaren en terugzetten'], ['logboek', 'Logboek', 'Wie wat heeft gedaan']]],
];
const OLD = { '': 'overzicht', bibliotheken: 'mappen', metadata: 'gegevens', transcoderen: 'omzetten', 'live-tv': 'zenders' };
const INFO = new Map(GROUPS.flatMap(([, list]) => list).map(([id, name, lead]) => [id, { name, lead }]));

/**
 * Every setting once: the page it is on, its name, what it does, and the words people look for. Pages build their
 * rows from this list (ui.row), so the search field always knows what is there.
 */
export const REG = {
  serverName: ['algemeen', 'Naam van deze server', 'Staat bovenaan in de apps en bij versies die je met anderen deelt.', 'servernaam'],
  sessionIdleDays: ['algemeen', 'Automatisch uitloggen', 'Een apparaat dat zo lang niet is gebruikt, moet opnieuw inloggen. Standaard 90 dagen.', 'sessie verlopen apparaten'],
  require2fa: ['algemeen', 'Tweestapsverificatie verplicht voor beheerders', 'Beheerders vullen dan bij het inloggen ook een code van hun telefoon in. Stel het eerst voor jezelf in.', '2fa totp beveiliging'],
  watchGuests: ['algemeen', 'Gasten bij Samen kijken', 'Iemand met de link kan meekijken zonder account. Een gast ziet nooit meer dan wie de kijksessie begon en kan niets downloaden.', 'gast watch together'],
  update: ['algemeen', 'Kinoko bijwerken', 'Haalt de nieuwste versie op en herstart. Lopende films worden kort onderbroken.', 'update versie upgrade'],
  tmdbKey: ['gegevens', 'TMDB-sleutel', 'Niet nodig. Met een gratis sleutel krijg je Nederlandse teksten en foto’s van acteurs. Aan te maken op themoviedb.org bij Instellingen, API.', 'tmdb api key metadata'],
  lang: ['gegevens', 'Taal van titels en teksten', 'Werkt alleen met een TMDB-sleutel.', 'language metadata nederlands'],
  refreshMeta: ['gegevens', 'Alles opnieuw ophalen', 'Haalt posters en teksten van alle titels nog eens op. Wat je zelf hebt vastgezet, blijft staan.', 'metadata refresh posters'],
  musicOnline: ['gegevens', 'Ontbrekende hoezen opzoeken', 'Hoezen en artiestinfo komen uit je bestanden. Wat ontbreekt zoekt Kinoko op bij MusicBrainz, Cover Art Archive en Wikidata.', 'muziek album art covers artiest'],
  lyricsOnline: ['gegevens', 'Songteksten opzoeken', 'Bij LRCLIB, gratis en zonder sleutel. Teksten naast je bestanden gaan altijd voor.', 'lyrics muziek lrc'],
  hwaccel: ['omzetten', 'Omzetten met', 'Past een video niet bij het apparaat of de verbinding, dan maakt de server er een lichtere versie van. Op een videokaart kost dat veel minder rekenkracht.', 'gpu transcoding transcoderen hardware nvidia nvenc intel quick sync qsv vaapi videokaart'],
  redetect: ['omzetten', 'Videokaart zoeken', 'Kinoko zoekt naar NVIDIA, Intel Quick Sync, VA-API en V4L2. Zoek opnieuw als je er een hebt toegevoegd.', 'gpu detecteren'],
  maxTranscodes: ['omzetten', 'Tegelijk omzetten', 'Wie daarboven komt, krijgt de melding dat de server vol zit en kan het origineel kiezen. Leeg laten is meestal goed: Kinoko kiest dan zelf.', 'limiet transcodes streams maximum'],
  maxPerUser: ['omzetten', 'Tegelijk omzetten per gebruiker', 'Geldt ook per gekoppelde server.', 'limiet transcodes', 1],
  maxMusic: ['omzetten', 'Nummers tegelijk omzetten', 'Muziek wacht in een rij op zijn beurt.', 'limiet muziek', 1],
  cacheMb: ['omzetten', 'Ruimte voor omgezette nummers', 'Wie een lagere kwaliteit kiest, krijgt een omgezette kopie. De oudste kopieën verdwijnen vanzelf.', 'cache muziek mb opslag', 1],
  loudness: ['omzetten', 'Volume van nummers gelijk trekken', 'Meet op de achtergrond hoe hard nummers zijn die dat zelf niet aangeven.', 'replaygain loudness muziek', 1],
  previews: ['intros', 'Plaatjes bij het spoelen', 'Laat kleine beelden zien als je door een film spoelt. Het maken kost eenmalig rekentijd per bestand.', 'trickplay thumbnails spoel previews'],
  redetectIntros: ['intros', "Intro's opnieuw zoeken", 'Kinoko vergelijkt het geluid van afleveringen uit hetzelfde seizoen en leest de hoofdstukken in het bestand.', 'markers intro aftiteling credits chromaprint'],
  missingDays: ['nakijken', 'Ontbrekende bestanden zelf opruimen', 'Na zoveel dagen vergeet Kinoko een bestand dat weg is. Met 0 gebeurt dat nooit.', 'missing cleanup opruimen'],
  dvrLimit: ['opnames', 'Ruimte voor opnames', 'Is de ruimte op, dan gaan de oudste opnames eerst weg.', 'dvr opslag gb limiet'],
  dvrKeep: ['opnames', 'Opnames bewaren', 'Daarna worden ze gewist. Met 0 blijven ze staan.', 'dvr dagen'],
  dvrDir: ['opnames', 'Map voor opnames', 'Een map op de server waar Kinoko mag schrijven.', 'dvr pad opslag', 1],
  archiveHours: ['archief', 'Hoe vaak ophalen', 'Zo vaak kijkt Kinoko of er iets nieuws is.', 'yt-dlp youtube uur'],
  ytdlp: ['archief', 'yt-dlp', 'Het programma dat ophaalt. Sites veranderen vaak: werkt ophalen niet meer, werk het dan bij.', 'youtube downloader installeren'],
  backupDaily: ['back-ups', 'Elke dag een back-up', 'Accounts, voortgang, lijsten en instellingen. Je films en muziek zitten er niet in.', 'backup automatisch'],
  backupKeep: ['back-ups', 'Aantal bewaren', 'De oudste verdwijnt als er een nieuwe bij komt.', 'backup aantal'],
  auditDays: ['logboek', 'Logboek bewaren', 'Oudere regels worden gewist.', 'audit log dagen'],
  publicUrl: ['toegang', 'Publiek adres', 'Staat in uitnodigingen en koppellinks. Bij Tailscale en Cloudflare vult Kinoko het zelf in.', 'domein url https reverse proxy ddns'],
  radarr: ['radarr-sonarr', 'Radarr', 'Voor films. Het adres en de API-sleutel staan in Radarr bij Settings, General.', 'api key films'],
  sonarr: ['radarr-sonarr', 'Sonarr', 'Voor series. Het adres en de API-sleutel staan in Sonarr bij Settings, General.', 'api key series'],
  arrHook: ['radarr-sonarr', 'Meteen scannen na een import', 'Zet dit adres in Radarr en Sonarr onder Settings, Connect, Webhook, bij On Import en On Upgrade. Het adres bevat een geheime code: deel het niet.', 'webhook'],
  pathMap: ['radarr-sonarr', 'Andere paden', 'Alleen nodig als Radarr of Sonarr dezelfde map onder een andere naam kent. Eén per regel: pad daar = pad hier.', 'path mapping docker', 1],
  lastfm: ['meldingen', 'Last.fm', 'Gebruikers kunnen dan bijhouden wat ze luisteren, en radio kiest beter. Sleutel en geheim maak je aan op last.fm/api.', 'scrobble scrobbelen muziek api'],
};

// ---------------------------------------------------------------------------
// Saving: switches at once, text and numbers together through one bar
// ---------------------------------------------------------------------------
function saveBar(after) {
  const fields = [], text = h('span', 'Niet bewaarde wijzigingen'), save = h('button.btn.primary', { type: 'button', onclick: () => store() }, 'Wijzigingen bewaren');
  const el = h('div.savebar', { role: 'region', 'aria-label': 'Wijzigingen bewaren', inert: true }, text, h('button.btn', { type: 'button', onclick: () => undo() }, 'Ongedaan maken'), save);
  const read = (i) => (i.type === 'number' ? (i.value === '' ? null : Number(i.value)) : i.value);
  const look = () => { fields.splice(0, fields.length, ...fields.filter((f) => f.input.isConnected || !f.seen)); for (const f of fields) if (f.input.isConnected) f.seen = true; const dirty = fields.some((f) => read(f.input) !== f.was); el.classList.toggle('on', dirty); el.inert = !dirty; leaveGuard.path = location.pathname + location.search; leaveGuard.ask = dirty ? ask : null; return dirty; };
  const ask = () => confirmDialog('Weggaan zonder te bewaren?', 'Je wijzigingen op deze pagina gaan dan verloren.', 'Weggooien');
  const undo = () => { for (const f of fields) { f.input.value = f.was ?? ''; f.input.removeAttribute('aria-invalid'); } look(); };
  /** Fields with the same `put` are sent together: put({ key: value, … }). */
  async function store() {
    const bad = fields.find((f) => !f.input.checkValidity()); if (bad) { bad.input.setAttribute('aria-invalid', 'true'); bad.input.closest('details')?.setAttribute('open', ''); bad.input.reportValidity(); return; }
    await act(save, async () => {
      const sets = new Map(); for (const f of fields) if (read(f.input) !== f.was) { if (!sets.has(f.put)) sets.set(f.put, []); sets.get(f.put).push(f); }
      for (const [put, list] of sets) { await put(Object.fromEntries(list.map((f) => [f.key, read(f.input)]))); for (const f of list) f.was = read(f.input); }
      look(); toast('Bewaard'); after();
    });
  }
  return { el, dirty: () => look(), field(key, input, put) { fields.push({ key, input, put, was: read(input), seen: false }); input.addEventListener('input', look); input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && input.tagName !== 'TEXTAREA') { e.preventDefault(); if (look()) store(); } }); return input; } };
}
window.addEventListener('beforeunload', (e) => { if (leaveGuard.ask) e.preventDefault(); });

// ---------------------------------------------------------------------------
// The frame
// ---------------------------------------------------------------------------
let frame = null;
function build() {
  const list = h('div.a-list'), find = h('input', { type: 'search', placeholder: 'Zoek een instelling', 'aria-label': 'Zoek een instelling', autocomplete: 'off', oninput: () => draw() });
  const menu = h('nav.a-nav', { 'aria-label': 'Beheer' }, h('a.a-back', { href: '/' }, icon('back'), 'Terug naar Kinoko'), h('h1.page-title.a-title', 'Beheer'), h('label.search', icon('search'), find), list), root = h('div.admin', menu);
  const counts = {}; let current = '';
  function draw() {
    const q = find.value.trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean);
    if (q.length < 2) {
      list.replaceChildren(GROUPS.map(([name, pages]) => h('section', name && h('h2', name), h('ul', pages.map(([id, label, lead]) => h('li', h('a', { href: `/beheer/${id}`, ...(id === current && { 'aria-current': 'page' }) }, h('span.grow', label, h('small', lead)), counts[id] > 0 && h('span.count', { 'aria-label': `${counts[id]} wachtend` }, String(counts[id])), icon('right'))))))));
      return;
    }
    const hits = [...Object.entries(REG).map(([id, [page, label, help, more]]) => ({ href: `/beheer/${page}?instelling=${id}`, label, sub: INFO.get(page).name, all: `${label} ${more}`, soft: help })), ...[...INFO].map(([id, p]) => ({ href: `/beheer/${id}`, label: p.name, sub: p.lead, all: p.name, soft: p.lead }))]
      .map((x) => ({ ...x, s: words.reduce((n, w) => { const a = x.all.toLowerCase(), b = x.soft.toLowerCase(); return n < 0 ? n : a.includes(w) ? n + 3 : b.includes(w) ? n + 1 : -1; }, 0) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 12);
    list.replaceChildren(h('p.sr', { role: 'status' }, `${hits.length} gevonden`), hits.length ? h('ul', hits.map((x) => h('li', h('a', { href: x.href, onclick: () => { find.value = ''; } }, h('span.grow', x.label, h('small.always', x.sub)))))) : h('p.muted', { style: { padding: '8px' } }, 'Niets gevonden. Probeer een ander woord.'));
  }
  // How many wait for the admin; looked up now and then, never in the way.
  const count = () => { api('/api/admin/requests').then((d) => { counts.verzoeken = d.requests.filter((r) => r.status === 'pending').length; draw(); }).catch(() => {}); api('/api/admin/activity').then((d) => { counts.activiteit = d.streams.length; draw(); }).catch(() => {}); };
  return { root, draw, count, at: (id) => { current = id; draw(); } };
}

/** What a page gets: ways to show itself, rows from the register, and the bar that saves. */
export function pageTools(main, id, sub) {
  const live = () => main.isConnected, body = h('div'), info = INFO.get(id), timers = new Set(); let again = () => {};
  const bar = saveBar(() => again());
  const heading = h('h1.page-title', { tabIndex: -1 }, info.name), acts = h('div.row.wrap');
  const lead = h('p.lead', info.lead + '.');
  main.replaceChildren(h('a.a-up', { href: '/beheer' }, icon('back'), 'Beheer'), h('div.a-head', h('div', heading, lead), acts), body, bar.el);
  return {
    main, sub, live, bar, field: bar.field,
    title(text, about = null, ...buttons) { heading.textContent = text; lead.textContent = about ?? lead.textContent; acts.replaceChildren(...buttons); pageTitle(text); },
    show(...x) { body.replaceChildren(...x); },
    row(key, control, extra = {}) { const [, label, help] = REG[key], el = setting(label, extra.help || help, control, extra); el.dataset.setting = key; return el; },
    /** Rarely needed settings, closed, with their number. */
    advanced(...rows) { const list = rows.flat().filter(Boolean); return list.length ? h('details.adv', h('summary', icon('right'), `Gevorderd, ${list.length} ${list.length === 1 ? 'instelling' : 'instellingen'}`), h('div', list)) : null; },
    section: (title, ...x) => h('section.section', title && h('h2', title), ...x),
    /** Loads, draws, and shows a failure with a way to try again. `every`: draw again after so many ms while it returns true. */
    async load(draw, every = 0) {
      const mine = again = async (quiet = false) => {
        if (!live() || again !== mine) return;
        let more = false; try { more = await draw(); } catch (e) { if (!quiet) body.replaceChildren(failure('Deze pagina kon niet worden geladen', e, () => again())); more = true; }
        for (const t of timers) clearTimeout(t); timers.clear();
        if (every && more && live()) timers.add(setTimeout(function next() { if (!live()) return; if (bar.dirty() || document.hidden || main.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) || document.querySelector('.menu, dialog[open]')) timers.add(setTimeout(next, every)); else again(true); }, every));
      };
      body.replaceChildren(h('div.stack', Array.from({ length: 4 }, () => h('div.skel', { style: { height: '64px' } })))); await again();
    },
    redraw: () => again(), stop() { for (const t of timers) clearTimeout(t); again = () => {}; },
  };
}

export function adminView({ section = '', id = '' } = {}) {
  if (state.user.role !== 'admin') { go('/', { replace: true }); return undefined; }
  const root = !section, page = OLD[section] || (INFO.has(section) ? section : 'overzicht');
  if (!frame || !frame.root.isConnected) { frame = build(); app().replaceChildren(frame.root); document.body.classList.remove('has-tabs'); }
  const main = h('main.a-main', { 'data-page': page }); frame.root.querySelector(':scope > main')?.remove(); frame.root.append(main); frame.root.classList.toggle('at-root', root); frame.at(page); frame.count();
  pageTitle(INFO.get(page).name); document.body.classList.add('in-admin');
  const ui = pageTools(main, page, id), want = new URLSearchParams(location.search).get('instelling'), how = nav.how;
  Promise.resolve((page === 'overzicht' ? overview : PAGES[page])(ui)).then(() => { if (want && ui.live()) pointOut(main, want); else if (how === 'push' && ui.live() && !root) main.querySelector('h1').focus({ preventScroll: true }); });
  return () => { ui.stop(); leaveGuard.ask = null; if (!location.pathname.startsWith('/beheer')) { document.body.classList.remove('in-admin'); frame = null; } };
}
/** Coming from the search field: opens what is closed, colours the row and goes there. */
function pointOut(main, key) {
  const row = main.querySelector(`[data-setting="${CSS.escape(key)}"]`); if (!row) return;
  const box = row.closest('details'); if (box) box.open = true; row.classList.add('hit'); row.scrollIntoView({ block: 'center' });
  const c = row.querySelector('input, select, textarea, button'); if (c) c.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------
// Overview: does something need attention, who is watching, is the server busy
// ---------------------------------------------------------------------------
/** A proxy on another port that does not pass that port on: watching together and notifications do not work there. */
export const portNote = (r, publicUrl, fix) => r && h('div.note.warn', h('b', 'Samen kijken en meldingen werken niet op '), h('span.mono', r.origin), '. ',
  `Je reverse proxy geeft de poort niet door: Kinoko ziet alleen “${r.host}”. Geef in de proxy de hele Host door (nginx: `, h('span.mono', 'proxy_set_header Host $http_host;'), ')', publicUrl ? [', of zet dit adres in ', h('span.mono', 'KINOKO_ORIGINS'), '.'] : ', of stel dit adres in als publiek adres.', fix);
export const meters = (d) => {
  const s = d.system, gb = (b) => (b / 1e9).toFixed(1).replace('.', ','), one = (label, text, pct) => h('div', h('dt', label), h('dd.num', text), pct !== null && h('div.progress', h('i', { style: { transform: `scaleX(${Math.max(0, Math.min(100, pct)) / 100})` } })));
  return h('dl.meters', one('Processor', s.cpu === null ? 'meten' : `${s.cpu}%`, s.cpu ?? 0), one('Geheugen', `${gb(s.memUsed)} van ${gb(s.memTotal)} GB`, (s.memUsed / s.memTotal) * 100), one('Videokaart', s.gpu === null ? 'geen meting' : `${s.gpu}%`, s.gpu), one('Omzetten', `${d.transcodes.filter((t) => t.running && t.kind === 'video').length} van ${d.limits.total}`, (d.transcodes.filter((t) => t.running && t.kind === 'video').length / Math.max(1, d.limits.total)) * 100));
};
export const streamLine = (p) => [p.device || 'Onbekend apparaat', p.mode === 'download' ? 'los afspeeladres of download' : p.transcoding ? `omgezet naar ${p.quality}p` : 'zonder omzetten', p.remote && 'via gekoppelde server', p.paused ? 'gepauzeerd' : p.idleSeconds > 45 && `geen teken sinds ${p.idleSeconds} seconden`].filter(Boolean).join(', ');

async function overview(ui) {
  await ui.load(async () => {
    const [set, act1, lib, req, dvr, bak, peers, tv, hooks] = (await Promise.allSettled(['settings', 'activity', 'libraries', 'requests', 'dvr', 'backups', 'peers', 'iptv', 'webhooks'].map((x) => api(`/api/admin/${x}`)))).map((r) => (r.status === 'fulfilled' ? r.value : null));
    if (!set) throw new Error('De server gaf geen antwoord.');
    const points = [], add = (title, text, href, label, kind = 'warn') => points.push(h('li', h(`span.dot-status.${kind}`), h('div.grow', h('b', title), text && h('small', text)), href && h('div.acts', h('a.btn', { href }, label))));
    if (!set.ffmpeg) add('ffmpeg ontbreekt', 'Zonder ffmpeg kan Kinoko niet scannen of omzetten. Installeer het op de server (apt install ffmpeg) en herstart Kinoko.', null, '', 'bad');
    for (const g of (lib && lib.guards) || []) add(`${g.library}: bestanden niet gevonden`, g.message, '/beheer/mappen', 'Bekijken');
    if (lib && !lib.libraries.length) add('Nog geen mappen', 'Voeg een map met films, series of muziek toe.', '/beheer/mappen', 'Map toevoegen');
    if (lib && lib.issues) add(`${lib.issues} ${lib.issues === 1 ? 'bestand' : 'bestanden'} niet herkend`, 'Kies zelf wat het is.', '/beheer/nakijken', 'Nakijken');
    const wait = req ? req.requests.filter((r) => r.status === 'pending') : []; if (wait.length) add(`${wait.length} ${wait.length === 1 ? 'verzoek wacht' : 'verzoeken wachten'} op jou`, wait.slice(0, 3).map((r) => r.title).join(', '), '/beheer/verzoeken', 'Bekijken', 'info');
    const failed = dvr ? dvr.recordings.filter((r) => r.status === 'failed') : []; if (failed.length) add(`${failed.length} ${failed.length === 1 ? 'opname is mislukt' : 'opnames zijn mislukt'}`, failed[0].title, '/beheer/opnames', 'Bekijken');
    if (bak) { const last = bak.backups[0]; if (bak.pending) add('Er staat een back-up klaar om terug te zetten', bak.pending.message, '/beheer/back-ups', 'Bekijken'); else if (!last) add('Er is nog geen back-up', bak.daily ? 'De eerste wordt vanzelf gemaakt.' : 'Automatische back-ups staan uit.', '/beheer/back-ups', 'Naar Back-ups', bak.daily ? 'info' : 'warn'); else if (Date.now() / 1000 - last.created_at > 4 * 86400) add('De laatste back-up is oud', `Gemaakt op ${fmtDate(last.created_at)}.`, '/beheer/back-ups', 'Naar Back-ups'); }
    for (const p of (peers && peers.peers) || []) if (p.last_error) add(`${p.name} is niet bereikbaar`, p.last_error, '/beheer/servers', 'Bekijken');
    for (const s of (tv && tv.sources) || []) if (s.last_error || s.epg_error) add(`Zenders van ${s.name}`, s.last_error || s.epg_error, '/beheer/zenders', 'Bekijken');
    for (const w of (hooks && hooks.webhooks) || []) if (w.last_error) add(`Melding naar ${w.name} mislukt`, w.last_error, '/beheer/meldingen', 'Bekijken');
    const t = set.tasks, busy = [t.scan.running && `mappen scannen${t.scan.total ? ` (${t.scan.done} van ${t.scan.total})` : ''}`, t.metadata.running && `gegevens ophalen (${t.metadata.done} van ${t.metadata.total})`, t.markers.running && `intro's zoeken (${t.markers.done} van ${t.markers.total})`, t.trickplay && t.trickplay.running && 'previews maken'].filter(Boolean), c = set.counts, url = homeAddress(set), streams = act1 ? act1.streams : [];
    ui.title(set.serverName, `Kinoko ${set.version}, ${url}`, h('button.btn', { disabled: t.scan.running, onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/scan', { method: 'POST' }); toast('Het scannen is begonnen'); await ui.redraw(); }) }, icon('refresh'), 'Mappen scannen'));
    ui.show(portNote(set.refusedPort, set.publicUrl, h('div', { style: { marginTop: '10px' } }, h('a.btn', { href: '/beheer/toegang' }, 'Naar Toegang van buiten'))),
      ui.section(points.length ? 'Vraagt aandacht' : '', points.length ? h('ul.list', points) : h('p.all-good', h('span.dot-status.ok'), 'Alles loopt.')),
      busy.length > 0 && h('p.muted', { style: { marginTop: '16px' } }, `Bezig op de achtergrond: ${busy.join(', ')}.`),
      ui.section('Nu aan het kijken', streams.length ? h('ul.list', streams.map((p) => h('li', h('div.grow', h('b', `${p.user}: ${p.title}${p.episode ? `, ${p.episode}` : ''}`), h('small', streamLine(p)))))) : h('p.muted', 'Er kijkt niemand.'), streams.length > 0 && h('a.link', { href: '/beheer/activiteit' }, 'Naar Activiteit')),
      act1 && ui.section('Drukte', meters(act1)),
      ui.section('In de bibliotheek', h('p', `${c.movies} ${c.movies === 1 ? 'film' : 'films'}, ${c.shows} ${c.shows === 1 ? 'serie' : 'series'} met ${c.episodes} ${c.episodes === 1 ? 'aflevering' : 'afleveringen'}${c.collections ? `, ${c.collections} collecties` : ''}. Samen ${fmtSize(c.size)}${c.remoteFiles ? `, plus ${c.remoteFiles} bestanden via gekoppelde servers` : ''}${c.channels ? `. ${c.channels} zenders` : ''}. ${c.users} ${c.users === 1 ? 'gebruiker' : 'gebruikers'}.`)),
      ui.section('Kinoko op je telefoon of tv', h('div.row.wrap', { style: { gap: '24px', alignItems: 'flex-start' } }, qrSvg(url), h('div.grow.stack', { style: { flexBasis: '240px' } }, h('p.muted', 'Installeer de Kinoko-app en vul dit adres in. De apps staan bij de releases van de Kinoko-repository op GitHub.'), h('div.codebox', h('span.grow', url), h('button.icon-btn', { 'aria-label': 'Adres kopiëren', onclick: () => copyText(url, 'Adres gekopieerd') }, icon('copy')))))));
    return true;
  }, 8000);
}
export { setupView } from './setup.js';
