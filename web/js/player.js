// The web player: subtitles (incl. online search), sound, versions and quality, chapters, episodes, skip intro,
// next-episode countdown, sleep timer, statistics, Watch Together. Getting the film into the <video> element and
// recovering from failures is in playback.js; looks are in css/player.css.
import { api, h, svg, parseData, icon, state, go, toast, act, mountLayer, openModal, fmtTime, fmtBitrate, move, calm, habit, logo, refresh } from './core.js';
import { inviteDialog } from './views.js';
import { subtitleLayer } from './subtitles.js';
import { browserCaps, openMedia, afterFailure, reallyEnded, episodeAfter, untilBack, isAway } from './playback.js';

const Q_LABEL = { original: 'Origineel', 1080: '1080p', 720: '720p', 480: '480p', 360: '360p' };
const METHOD = { direct: 'Origineel bestand', remux: 'Origineel beeld, andere verpakking', transcode: 'Omgezet door de server' };
const RANGE = { sdr: 'SDR', hdr10: 'HDR10', hlg: 'HLG', dv: 'Dolby Vision' };
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const KEYS = [['Spatie of K', 'Afspelen of pauzeren'], ['← → of J L', '10 seconden terug of vooruit'], ['↑ ↓', 'Geluid harder of zachter'], ['M', 'Geluid uit of aan'], ['0 – 9', 'Naar 0% – 90% van de film'], ['PgUp PgDn', 'Vorig of volgend hoofdstuk'], ['< >', 'Langzamer of sneller'],
  ['C', 'Ondertitels uit of aan'], ['A', 'Afleveringen'], ['N', 'Volgende aflevering'], ['S', 'Intro overslaan'], ['F', 'Volledig scherm'], ['I', 'Statistieken'], ['?', 'Dit overzicht'], ['Esc', 'Sluiten']];
/** Subtitle looks and other habits; kept with the account, or in this browser for a guest. */
const PREFS = { subSize: 'normal', subBackground: 'box', subColor: 'white', subPosition: 'low', forcedSubs: true, autoNext: true, stats: false };
const LOOKS = [['subSize', 'Grootte', { small: 'Klein', normal: 'Normaal', large: 'Groot', huge: 'Heel groot' }], ['subBackground', 'Achtergrond', { box: 'Vlak', shadow: 'Schaduw', none: 'Geen' }], ['subColor', 'Kleur', { white: 'Wit', yellow: 'Geel' }], ['subPosition', 'Plaats', { low: 'Onderaan', high: 'Hoger' }]];
const langLabel = (l) => { if (!l || l === 'und') return 'Onbekend'; try { const n = new Intl.DisplayNames('nl', { type: 'language' }).of(l); return n[0].toUpperCase() + n.slice(1); } catch { return l.toUpperCase(); } };
const localPrefs = () => { try { return JSON.parse(localStorage.getItem('kinoko_player') || '{}') || {}; } catch { return {}; } };

/**
 * opts: { titleId, episodeId?, fileId?, quality?, resume?, room?: { code, guest? } }
 */
export async function startPlayback(opts) {
  const room = opts.room || null;
  const isGuest = !!(room && room.guest);
  let detail = null, episodes = [], episode = null, versions = [];
  let fileId = opts.fileId || null, quality = opts.quality || 'original', audio = 0;
  let play = null, media = null, ws = null, closed = false, loads = 0;
  let avoid = [], tries = 0, away = 0, retryTimer = null, goal = 0, wanted = true;   // recovering from failures: where, and whether it should play
  let burnSub, burnLang = null, lastSub = '';                                 // picture subtitles; undefined = the server decides
  let speed = 1, sleepAt = 0, sleepAtEnd = false, sleepTimer = null, statsTimer = null, chapterTicks = [];
  let subOffset = 0, offsetTimer = null, audioChosen = false, voting = null, voteEl = null, voteTick = null, myVote = null;
  let suppress = false, upnextShown = false, upnextDismissed = false, countdown = null, idleTimer = null, progressTimer = null, waitTimer = null, slowTimer = null;
  const prefs = { ...PREFS, ...localPrefs() };
  const prefsReady = isGuest ? Promise.resolve() : api('/api/player/prefs').then((p) => { for (const k of Object.keys(PREFS)) if (p[k] !== undefined) prefs[k] = p[k]; drawPrefs(); }).catch(() => {});

  const video = h('video', { playsInline: true, preload: 'auto', crossOrigin: 'anonymous' });
  const title = h('h2'), sub = h('small');
  const fill = h('div.fill'), buf = h('div.buf'), knob = h('div.knob', h('i')), rail = h('div.rail', buf, fill);
  const thumbPic = h('i'), thumbTime = h('span');
  const thumb = h('div.p-thumb', h('div', thumbPic, thumbTime));
  const seek = h('div.p-seek', { role: 'slider', tabIndex: 0, 'aria-label': 'Plek in de film', 'aria-valuemin': '0' }, rail, knob, thumb);
  // Hovering the seek bar shows the time, the chapter, and a preview picture when the server has made them.
  function showThumb(clientX) {
    const r = rail.getBoundingClientRect(), d = duration();
    if (!d || !r.width) return;
    const f = Math.max(0, Math.min(1, (clientX - r.left) / r.width)), t = f * d;
    const tp = play && play.trickplay, ch = chapterAt(t);
    thumbTime.textContent = fmtTime(t) + (ch ? ` · ${ch.title}` : '');
    if (tp) {
      const per = tp.cols * tp.rows, idx = Math.min(tp.count - 1, Math.floor(t / tp.interval)), pos = idx % per;
      Object.assign(thumbPic.style, { display: 'block', width: `${tp.width}px`, height: `${tp.height}px`, backgroundImage: `url(${tp.base}${Math.floor(idx / per) + 1}.jpg)`, backgroundPosition: `-${(pos % tp.cols) * tp.width}px -${Math.floor(pos / tp.cols) * tp.height}px` });
    } else thumbPic.style.display = 'none';
    thumb.classList.add('on');
    const half = Math.max(tp ? tp.width : 60, thumb.offsetWidth) / 2 + 6;
    thumb.style.transform = `translateX(${Math.max(half, Math.min(r.width - half, f * r.width))}px)`;
  }
  seek.addEventListener('mousemove', (e) => showThumb(e.clientX));
  seek.addEventListener('mouseleave', () => thumb.classList.remove('on'));
  const time = h('span.time.num', '0:00'), timeLeft = h('span.time.num');
  const playBtn = h('button.big', { 'aria-label': 'Afspelen', onclick: () => toggle() }, icon('play')), midBtn = h('button.big', { 'aria-label': 'Afspelen', onclick: () => toggle() }, icon('play'));
  const showPlaying = (on) => { for (const b of [playBtn, midBtn]) { b.replaceChildren(icon(on ? 'pause' : 'play')); b.setAttribute('aria-label', on ? 'Pauzeren' : 'Afspelen'); } };
  const skipBtn = (d) => { const b = h('button', { 'aria-label': d < 0 ? '10 seconden terug' : '10 seconden vooruit', onclick: () => { jump(d); turn(b, d); } }, icon(d < 0 ? 'back10' : 'fwd10')); return b; };
  const turn = (b, d) => move(b.firstElementChild, [{ transform: 'none' }, { transform: `rotate(${Math.sign(d) * 40}deg)`, offset: 0.35 }, { transform: 'none' }], 250, 'ease');
  const word = (text) => h('span.word', text);
  const nextBtn = h('button.hide', { 'aria-label': 'Volgende aflevering', title: 'Volgende aflevering', onclick: () => goNext() }, icon('next'));
  const epsBtn = h('button.hide', { 'aria-label': 'Afleveringen', title: 'Afleveringen', onclick: () => panel('episodes') }, icon('list'), word('Afleveringen'));
  const center = h('div.p-center');
  const setVol = (v) => { video.volume = Math.max(0, Math.min(1, v)); video.muted = false; vol.value = String(video.volume); localStorage.setItem('kinoko_vol', vol.value); drawVol(); };
  const vol = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: Number(localStorage.getItem('kinoko_vol') || 1), 'aria-label': 'Volume', oninput: () => setVol(Number(vol.value)) });
  const muteBtn = h('button', { 'aria-label': 'Geluid', onclick: () => { video.muted = !video.muted; drawVol(); } }, icon('vol'));
  const drawVol = () => muteBtn.replaceChildren(icon(video.muted || video.volume === 0 ? 'mute' : 'vol'));
  const overlay = h('div'); // skip / upnext / panels / toasts live here
  const statsBox = h('pre.p-stats.hide');
  const subs = subtitleLayer(video);
  const stage = h('div.stage', video, h('div.p-shade'), subs.el,
    h('div.p-ui',
      h('div.p-top', h('button.icon-btn', { 'aria-label': 'Terug', onclick: () => close() }, icon('back')), h('div.grow', title, sub),
        !isGuest && h('button', { 'aria-label': room ? 'Uitnodigen' : 'Samen kijken', onclick: () => startRoom() }, icon('users'), word(room ? 'Uitnodigen' : 'Samen kijken')),
        !room && h('button', { 'aria-label': 'Afspelen op een ander apparaat', onclick: () => castDialog() }, icon('screen'), word('Afspelen op'))),
      h('div.p-mid', skipBtn(-10), midBtn, skipBtn(10)),
      h('div.p-bottom', h('div.p-line', time, seek, timeLeft), h('div.p-controls', h('div.p-main', playBtn, skipBtn(-10), skipBtn(10)),
        nextBtn, h('div.p-vol', muteBtn, vol), h('span.spacer'), epsBtn,
        h('button', { 'aria-label': 'Ondertiteling en geluid', 'data-panel': 'subs', onclick: () => panel('subs') }, icon('subs'), word('Ondertiteling en geluid')),
        h('button', { 'aria-label': 'Kwaliteit, snelheid en meer', 'data-panel': 'quality', onclick: () => panel('quality') }, icon('sliders'), word('Kwaliteit')),
        h('button', { 'aria-label': 'Volledig scherm', onclick: () => fullscreen() }, icon('full'))))),
    center, statsBox, overlay);
  const el = h('div.player', { role: 'dialog', 'aria-label': 'Videospeler', tabIndex: -1 }, stage);
  const unmount = mountLayer(el);
  subs.start(el);
  el.focus({ preventScroll: true }); video.volume = Number(vol.value);

  // ---- helpers -------------------------------------------------------------
  const duration = () => (play && play.duration) || video.duration || 0;
  /** Waiting shows after half a second; a long wait says what for. */
  function spinner(on) {
    clearTimeout(waitTimer); clearTimeout(slowTimer);
    if (!on) { if (center.querySelector('.spin')) center.replaceChildren(); return; }
    waitTimer = setTimeout(() => center.replaceChildren(h('div.p-wait', h('div.spin'))), 500);
    slowTimer = setTimeout(() => { const w = center.querySelector('.p-wait'); if (w) w.append(h('p', play && play.method === 'transcode' ? 'De server zet de film om, dit duurt even.' : 'Even wachten op de server…')); }, 4000);
  }
  const flash = (name) => { const f = h('div.p-flash', icon(name)); center.replaceChildren(f); move(f, [{ opacity: 1, transform: 'scale(.8)' }, { opacity: 0, transform: 'scale(1.35)' }], 360, 'ease', { fill: 'forwards' }); setTimeout(() => { if (f.isConnected) f.remove(); }, calm() ? 250 : 340); };
  const note = (text) => { const t = h('div.p-toast', { role: 'status' }, text); for (const o of overlay.querySelectorAll('.p-toast')) o.remove(); overlay.append(t); setTimeout(() => t.remove(), 2600); };
  function wake() { el.classList.remove('idle'); clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (!video.paused && !overlay.querySelector('.p-panel') && !el.querySelector('.p-ui :focus-visible')) el.classList.add('idle'); }, 3000); }
  el.addEventListener('mousemove', (e) => { if (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents) return; wake(); }); el.addEventListener('focusin', wake);
  touchControls();
  /** Fingers: a tap shows or hides the controls, two taps left or right wind, pinching fills the screen. */
  function touchControls() {
    let last = 0, spread = 0;
    const apart = (e) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    video.addEventListener('touchstart', (e) => { spread = e.touches.length === 2 ? apart(e) : 0; }, { passive: true });
    video.addEventListener('touchmove', (e) => { if (!spread || e.touches.length !== 2) return; const f = apart(e) / spread; if (f > 1.25 || f < 0.8) { el.classList.toggle('fill', f > 1); note(f > 1 ? 'Vult het scherm' : 'Hele beeld'); spread = 0; } }, { passive: true });
    video.addEventListener('touchend', (e) => {
      e.preventDefault(); if (e.touches.length || spread) return;
      if (closePanel()) return;
      const x = e.changedTouches[0].clientX / innerWidth, twice = Date.now() - last < 300; last = Date.now();
      if (twice && (x < 0.4 || x > 0.6)) { jump(x < 0.4 ? -10 : 10); flash(x < 0.4 ? 'back10' : 'fwd10'); return; }
      if (el.classList.contains('idle')) wake(); else if (!video.paused) { clearTimeout(idleTimer); el.classList.add('idle'); }
    });
  }
  const fullscreen = () => {
    // iPhones only know a full screen of the film itself, with the controls of the phone.
    if (!el.requestFullscreen) { if (video.webkitEnterFullscreen) video.webkitEnterFullscreen(); return; }
    (document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen()).catch(() => {});
  };

  function toggle() { if (video.paused) video.play().catch(() => {}); else video.pause(); }
  function jump(d) { video.currentTime = Math.max(0, Math.min(duration() - 1, video.currentTime + d)); wake(); }
  function setSpeed(v) {
    if (room) { note('Samen kijken gaat voor iedereen op gewone snelheid.'); return; }
    speed = v; video.defaultPlaybackRate = v; video.playbackRate = v; note(v === 1 ? 'Gewone snelheid' : `Snelheid ${String(v).replace('.', ',')}×`);
  }
  video.addEventListener('click', () => { if (overlay.querySelector('.p-panel')) closePanel(); else toggle(); });
  video.addEventListener('play', () => { wanted = true; showPlaying(true); flash('play'); wake(); send('play'); });
  video.addEventListener('pause', () => { if (media && !video.ended) wanted = false; showPlaying(false); if (!video.ended) flash('pause'); el.classList.remove('idle'); send('pause'); report(false, !video.ended && !video.seeking); });
  video.addEventListener('seeking', () => { if (media) goal = video.currentTime; });
  video.addEventListener('seeked', () => { send('seek'); upnextCheckReset(); });
  video.addEventListener('waiting', () => spinner(true));
  video.addEventListener('playing', () => { spinner(false); if (room) video.playbackRate = 1; });
  video.addEventListener('canplay', () => spinner(false));
  video.addEventListener('ended', () => {
    // A connection that breaks off looks like the end too; then go on where we were.
    if (!reallyEnded(video.currentTime, duration())) { failed('network'); return; }
    report(true);
    if (sleepAtEnd) { setSleep(0); note('De slaaptimer heeft het afspelen gestopt.'); return; }
    if (nextEpisode()) { if (prefs.autoNext || upnextShown) goNext(); else showUpNext(nextEpisode()); } else close();
  });

  // seek bar
  function seekTo(clientX) { const r = rail.getBoundingClientRect(); const f = Math.max(0, Math.min(1, (clientX - r.left) / r.width)); video.currentTime = f * duration(); draw(); }
  seek.addEventListener('pointerdown', (e) => { seek.setPointerCapture(e.pointerId); seekTo(e.clientX); const mv = (ev) => { seekTo(ev.clientX); showThumb(ev.clientX); }; seek.addEventListener('pointermove', mv); seek.addEventListener('pointerup', (ev) => { seek.removeEventListener('pointermove', mv); if (ev.pointerType !== 'mouse') thumb.classList.remove('on'); }, { once: true }); });

  function draw() {
    const d = duration(), t = video.currentTime;
    const pct = d ? (t / d) * 100 : 0;
    fill.style.transform = `scaleX(${pct / 100})`; knob.style.transform = `translateX(${pct}%)`;
    let ahead = 0; for (let i = 0; i < video.buffered.length; i++) if (video.buffered.start(i) <= t + 0.5) ahead = video.buffered.end(i);
    if (d) buf.style.transform = `scaleX(${Math.min(1, ahead / d)})`;
    time.textContent = fmtTime(t); timeLeft.textContent = d ? `nog ${fmtTime(d - t)}` : '';
    seek.setAttribute('aria-valuemax', String(Math.round(d))); seek.setAttribute('aria-valuenow', String(Math.round(t))); seek.setAttribute('aria-valuetext', `${fmtTime(t)} van ${fmtTime(d)}`);
    markers(t, d);
  }
  video.addEventListener('timeupdate', () => { if (video.readyState >= 2 && !video.seeking && media) { goal = video.currentTime; if (!video.paused) tries = 0; } draw(); });
  video.addEventListener('progress', draw);

  // ---- chapters ---------------------------------------------------------------
  const chapters = () => (play && play.chapters && play.chapters.length > 1 ? play.chapters : []);
  const chapterAt = (t) => chapters().find((c) => t >= c.start && t < c.end) || null;
  function goChapter(step) {
    const list = chapters(); if (!list.length) return;
    const t = video.currentTime, i = list.findLastIndex((c) => c.start <= t + 0.5);
    // Back goes to the beginning of this chapter first, unless we have only just entered it.
    const to = step > 0 ? list[i + 1] : list[t - (list[i]?.start || 0) > 4 ? i : i - 1] || list[0];
    if (to) { video.currentTime = to.start; note(to.title); }
  }

  // ---- intro skip + next episode -------------------------------------------
  let skipEl = null, skippedIn = null;
  function markers(t, d) {
    const m = (play && play.markers) || {};
    const inIntro = m.intro && t >= m.intro.start && t < m.intro.end - 1;
    if (inIntro && !room && habit.get('skip_intro') === '1' && skippedIn !== fileId) { skippedIn = fileId; video.currentTime = m.intro.end; note('Intro overgeslagen'); return; }
    if (inIntro && !skipEl) {
      skipEl = h('div.p-skip', h('button.btn.lg', { onclick: () => { video.currentTime = m.intro.end; note('Intro overgeslagen'); } }, icon('skip'), 'Intro overslaan'));
      overlay.append(skipEl);
    } else if (!inIntro && skipEl) { skipEl.remove(); skipEl = null; }
    const next = nextEpisode();
    const creditsAt = m.credits ? m.credits.start : d - 20;
    if (next && d > 60 && t >= creditsAt && !upnextShown && !upnextDismissed && !video.paused && !sleepAtEnd) showUpNext(next);
  }
  function upnextCheckReset() {
    const m = (play && play.markers) || {};
    const creditsAt = m.credits ? m.credits.start : duration() - 20;
    if (video.currentTime < creditsAt - 2) { hideUpNext(); upnextDismissed = false; }
  }
  function hideUpNext() { clearInterval(countdown); const u = overlay.querySelector('.upnext'); if (u) u.remove(); upnextShown = false; }
  function showUpNext(next) {
    hideUpNext(); upnextShown = true;
    let left = 8;
    const C = 2 * Math.PI * 23;
    const fg = svg('circle', { class: 'fg', cx: 26, cy: 26, r: 23, 'stroke-dasharray': C, 'stroke-dashoffset': C });
    const num = h('span', String(left));
    const card = h('section.upnext', { 'aria-label': 'Volgende aflevering' },
      h('div.thumb', next.still && h('img', { src: next.still, alt: '' }), prefs.autoNext && h('div.ring', svg('svg', { viewBox: '0 0 52 52', 'aria-hidden': 'true' }, fg), num)),
      h('div', h('small', 'Straks'), h('b', `${next.season !== (episode && episode.season) ? `S${next.season} ` : ''}${next.episode}. ${next.name}`)),
      h('div.acts', h('button.btn.primary', { onclick: () => goNext() }, 'Nu kijken'), h('button.btn', { onclick: () => { upnextDismissed = true; hideUpNext(); } }, 'Aftiteling kijken')));
    overlay.append(card);
    if (!prefs.autoNext) return;
    requestAnimationFrame(() => fg.setAttribute('stroke-dashoffset', String(C * 7 / 8)));
    countdown = setInterval(() => {
      if (video.paused && !video.ended) return;
      left--; num.textContent = String(Math.max(0, left));
      fg.setAttribute('stroke-dashoffset', String(C * Math.max(0, left - 1) / 8));
      if (left <= 0) { clearInterval(countdown); goNext(); }
    }, 1000);
  }
  const nextEpisode = () => (episode ? episodeAfter(episodes, episode.id, fileId) : null);
  function goNext() { const next = nextEpisode(); if (next) { report(true); playEpisode(next); } }
  async function playEpisode(next, position = 0) {
    if (ws && ws.readyState !== 1) { note('De verbinding met de anderen is even weg.'); return; }
    hideUpNext(); upnextDismissed = false;
    episode = next; versions = next.versions; fileId = versions[0].fileId; audio = 0; audioChosen = false; burnSub = undefined; avoid = [];
    if (quality !== 'original' && !versions[0].qualities.includes(quality)) quality = 'original';
    if (ws) { goOn = video.ended || !video.paused; ws.send(JSON.stringify({ t: 'load', fileId })); } // room follows through the 'load' broadcast
    else await load(position);
  }

  // ---- loading a file --------------------------------------------------------
  function describe() {
    title.textContent = detail ? detail.title : '';
    sub.textContent = episode ? `Seizoen ${episode.season}, aflevering ${episode.episode}: ${episode.name}` : (detail && detail.year ? String(detail.year) : '');
    nextBtn.classList.toggle('hide', !nextEpisode()); epsBtn.classList.toggle('hide', isGuest || episodes.length < 2);
    // A panel that is open shows the new state.
    const open = overlay.querySelector('.p-panel'); if (open && open.dataset.kind !== 'keys') panel(open.dataset.kind, true);
  }

  /** The current film can go no further like this: try the next way of playing it, at the same place. */
  function failed(kind) {
    if (closed) return;
    if (media) { media.close(); media = null; }
    const next = afterFailure(play, kind, tries++, avoid);
    if (next.action === 'avoid') { avoid.push(next.step); tries = 0; load(goal, wanted); return; }
    clearTimeout(retryTimer);
    if (next.action === 'again') { spinner(true); retryTimer = setTimeout(() => load(goal, wanted), next.wait); return; }
    trouble(next.busy ? 'De server is nu te druk met andere films om deze om te zetten. Je plek in de film is bewaard; probeer het over een paar minuten opnieuw.' : 'Deze film kan hier nu niet worden afgespeeld.');
  }
  /** The server is gone for a moment. The place in the film is kept, and it goes on by itself as soon as there is an answer. */
  function waitForServer() {
    const wait = untilBack(away++);
    if (wait === null) { away = 0; trouble('De server is niet bereikbaar. Je plek in de film is bewaard.'); return; }
    if (!overlay.querySelector('.p-away')) {
      clearTrouble(); spinner(false); el.classList.remove('idle');
      overlay.append(h('div.p-trouble.p-away', { role: 'status' }, h('div.spin'), h('p', 'De server is even niet bereikbaar. Zodra hij terug is, gaat de film vanzelf verder op dezelfde plek.'),
        h('div.row', h('button.btn', { onclick: tryNow }, icon('refresh'), 'Nu proberen'), h('button.btn', { onclick: () => close() }, 'Terug'))));
    }
    clearTimeout(retryTimer); retryTimer = setTimeout(() => load(goal, wanted), wait);
  }
  const clearTrouble = (all = true) => { for (const x of overlay.querySelectorAll(all ? '.p-trouble' : '.p-trouble:not(.p-away)')) x.remove(); };
  const tryNow = () => { if (away && !closed) load(goal, wanted); };
  window.addEventListener('online', tryNow);
  function trouble(text) {
    spinner(false); clearTrouble();
    const box = h('div.p-trouble', { role: 'alert' }, h('p', text), h('div.row', h('button.btn.primary', { onclick: () => { box.remove(); tries = 0; avoid = []; load(goal); } }, icon('refresh'), 'Opnieuw proberen'), h('button.btn', { onclick: () => close() }, 'Terug')));
    overlay.append(box); el.classList.remove('idle');
  }
  const endSession = () => { if (play && play.sessionId) fetch(`/api/hls/${play.sessionId}`, { method: 'DELETE', keepalive: true }).catch(() => {}); };

  async function load(position = 0, autoplay = true) {
    const mine = ++loads;   // a newer choice overtakes this one
    clearTimeout(retryTimer); goal = position; wanted = autoplay;
    if (!away) spinner(true); hideUpNext(); if (skipEl) { skipEl.remove(); skipEl = null; }
    clearTrouble(false);
    if (media) { media.close(); media = null; }
    endSession();
    // A series remembers the audio language somebody picked.
    const pref = detail && detail.prefs, ver = versions.find((v) => v.fileId === fileId);
    if (!audioChosen && pref && pref.audioLang && ver && ver.audio.length > 1) {
      const a = ver.audio.find((x) => x.lang === pref.audioLang);
      if (a) audio = a.index;
    }
    const ask = () => {
      const body = { fileId, quality, audio, caps: browserCaps(), avoid, burnSub, position };
      return room ? api(`/api/watch/${room.code}/play`, { method: 'POST', body, headers: room.guest ? { 'x-guest': room.guest } : {} }) : api('/api/play', { method: 'POST', body });
    };
    let got;
    try {
      got = await ask();
      // A linked server of an older version leaves another sound track to us; a conversion gets it there.
      if (got.mode === 'direct' && !got.method && audio > 0 && quality === 'original' && ver && ver.qualities[1]) { quality = ver.qualities[1]; got = await ask(); }
      // The picture subtitles somebody chose, in the next episode too.
      const again = burnLang && burnSub === undefined && (got.burnSubs || []).find((s) => s.lang === burnLang);
      if (again && got.burnSub !== again.index) { burnSub = again.index; got = await ask(); }
      await prefsReady;
    } catch (e) { if (mine === loads && !closed) { play = null; if (isAway(e)) waitForServer(); else { away = 0; trouble(e.message); } } return; }
    away = 0; clearTrouble();
    if (mine !== loads || closed) { if (got.sessionId) fetch(`/api/hls/${got.sessionId}`, { method: 'DELETE' }).catch(() => {}); return; }
    play = got; fileId = play.fileId;
    // In a room the others may be further on already.
    if (room && play.state && play.state.position > 1 && !position) goal = position = play.state.position;
    for (const t of [...video.querySelectorAll('track')]) t.remove();
    subOffset = Number(play.subOffsetMs) || 0;
    for (const s of play.subtitles) addTrack(s);
    pickTrack();
    drawMarks();
    media = openMedia(video, play, { position, autoplay, onFail: failed, onBlocked: () => { spinner(false); showPlaying(false); } });
    video.defaultPlaybackRate = speed; video.playbackRate = speed;
    describe();
  }
  /** Intro, credits and chapters on the seek bar. */
  function drawMarks() {
    for (const m of [...rail.querySelectorAll('.mark'), ...chapterTicks]) m.remove();
    const d = play.duration; chapterTicks = []; if (!d) return;
    for (const k of ['intro', 'credits']) { const m = play.markers[k]; if (m) rail.append(h('div.mark', { style: { left: `${(m.start / d) * 100}%`, width: `${((Math.min(m.end, d) - m.start) / d) * 100}%` } })); }
    chapterTicks = chapters().slice(1).map((c) => h('div.tick', { style: { left: `${(c.start / d) * 100}%` } })); rail.append(chapterTicks);
  }

  // ---- subtitles ---------------------------------------------------------------
  const tracks = () => [...video.querySelectorAll('track')];
  const infoOf = (t) => (play.subtitles.find((s) => String(s.id) === t.dataset.id) || {});
  const show = (t) => { subs.show(t); setTimeout(syncCues, 300); };
  /** The language that is wanted, whole subtitles first. Off, or not there: only the lines for foreign parts. */
  function pickTrack() {
    const pref = detail && detail.prefs, want = pref && pref.subLang ? (pref.subLang === 'off' ? '' : pref.subLang) : (localStorage.getItem('kinoko_sub') || '');
    const mine = tracks().filter((t) => infoOf(t).lang === want), forced = prefs.forcedSubs && play.forcedSub ? tracks().find((t) => t.dataset.id === String(play.forcedSub)) : null;
    show(play.burnSub != null && burnLang ? null : mine.find((t) => !infoOf(t).forced) || forced || null);
  }
  function chooseSub(t, lang) {
    burnLang = null; if (lang) lastSub = lang; localStorage.setItem('kinoko_sub', lang); savePref({ subLang: lang || 'off' });
    if (play.burnSub != null) { burnSub = null; load(video.currentTime, !video.paused); return; }   // the picture without them
    if (t) show(t); else pickTrack();
  }
  function chooseBurn(s) { burnSub = s.index; burnLang = s.lang; localStorage.setItem('kinoko_sub', ''); load(video.currentTime, !video.paused); }
  function toggleSubs() {
    const on = tracks().find((t) => t === subs.shown && !infoOf(t).forced);
    if (on || (play.burnSub != null && burnLang)) { chooseSub(null, ''); note('Ondertitels uit'); return; }
    const last = tracks().find((t) => !infoOf(t).forced && t.srclang === (lastSub || (navigator.language || 'nl').slice(0, 2))) || tracks().find((t) => !infoOf(t).forced);
    if (last) { chooseSub(last, last.srclang); note(last.label); } else note('Deze versie heeft geen ondertitels.');
  }
  function addTrack(s) {
    const t = h('track', { kind: 'subtitles', label: s.label, srclang: s.lang, src: s.url });
    t.dataset.id = s.id;
    video.append(t);
    t.track.mode = 'disabled';
    t.addEventListener('load', syncCues);
    return t;
  }
  // Timing: cues are changed in place; each track remembers how far it was already moved.
  function syncCues() {
    for (const el of tracks()) {
      const tr = el.track, diff = (subOffset - (el._moved || 0)) / 1000;
      if (!tr.cues || !tr.cues.length) continue;
      if (!diff) continue;
      for (const c of [...tr.cues]) { c.startTime = Math.max(0, c.startTime + diff); c.endTime = Math.max(0.01, c.endTime + diff); }
      el._moved = subOffset;
    }
  }
  function shiftSubs(ms) {
    subOffset = ms === 0 ? 0 : Math.max(-600000, Math.min(600000, subOffset + ms));
    syncCues();
    clearTimeout(offsetTimer);
    if (!isGuest) offsetTimer = setTimeout(() => api(`/api/files/${fileId}/sub-offset`, { method: 'PUT', body: { offsetMs: subOffset } }).catch(() => {}), 800);
  }
  const savePref = (body) => { if (!isGuest && detail && detail.kind === 'show') { detail.prefs = { ...(detail.prefs || {}), ...body }; api(`/api/titles/${detail.id}/prefs`, { method: 'PUT', body }).catch(() => {}); } };
  /** Habits are visible as data-attributes; css/player.css does the rest. */
  function drawPrefs() { for (const [k] of LOOKS) el.dataset[k] = prefs[k]; subs.place(); drawStats(); }
  function setPref(k, v) {
    prefs[k] = v; drawPrefs();
    if (isGuest) localStorage.setItem('kinoko_player', JSON.stringify(prefs)); else api('/api/player/prefs', { method: 'PUT', body: { [k]: v } }).catch((e) => toast(e.message, 'bad'));
  }
  drawPrefs();

  // ---- sleep timer ---------------------------------------------------------------
  function setSleep(minutes) {
    clearTimeout(sleepTimer); sleepAt = 0; sleepAtEnd = minutes === 'end';
    if (sleepAtEnd) { hideUpNext(); note(episode ? 'Stopt na deze aflevering' : 'Stopt na deze film'); return; }
    if (!minutes) return;
    sleepAt = Date.now() + minutes * 60_000; note(`Stopt over ${minutes} minuten`);
    sleepTimer = setTimeout(() => {
      sleepAt = 0; if (video.paused) return;
      // Fade out instead of falling silent all at once.
      const was = video.volume; let n = 20;
      const fade = setInterval(() => { video.volume = Math.max(0, was * (--n / 20)); if (n > 0 && !closed) return; clearInterval(fade); video.pause(); video.volume = was; note('De slaaptimer heeft het afspelen gestopt.'); }, 150);
    }, minutes * 60_000);
  }

  // ---- statistics ------------------------------------------------------------------
  function statsText() {
    if (!play) return '';
    const v = play.video || {}, q = video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null, track = (play.audio || [])[play.audioIndex || 0], hls = media && media.hls;
    let ahead = 0; for (let i = 0; i < video.buffered.length; i++) if (video.buffered.start(i) <= video.currentTime + 0.5) ahead = Math.max(0, video.buffered.end(i) - video.currentTime);
    const rows = [['Afspelen', METHOD[play.method] || (play.mode === 'hls' ? METHOD.transcode : METHOD.direct)], ['Reden', play.reason],
      ['Bron', [v.codec && v.codec.toUpperCase(), v.bits && `${v.bits}-bits`, RANGE[v.range], v.height && `${v.height}p`, v.bitrate && fmtBitrate(v.bitrate), v.container && v.container.toUpperCase()].filter(Boolean).join(' · ')],
      ['Geluid', track ? `${track.codec.toUpperCase()} ${track.channels} kan.${play.audioOut && play.audioOut !== track.codec ? ` → ${play.audioOut.toUpperCase()}` : ''}` : ''],
      ['Beeld', video.videoWidth ? `${video.videoWidth}×${video.videoHeight}` : ''], ['Buffer', `${ahead.toFixed(0)} s`], ['Beelden gemist', q ? `${q.droppedVideoFrames} van ${q.totalVideoFrames}` : ''],
      ['Verbinding', hls && hls.bandwidthEstimate ? `± ${fmtBitrate(hls.bandwidthEstimate)}` : ''], ['Server', play.via || '']];
    return rows.filter(([, x]) => x).map(([k, x]) => `${k.padEnd(15)}${x}`).join('\n');
  }
  function drawStats() {
    clearInterval(statsTimer); statsBox.classList.toggle('hide', !prefs.stats);
    if (!prefs.stats) return;
    statsBox.textContent = statsText(); statsTimer = setInterval(() => { statsBox.textContent = statsText(); }, 1000);
  }

  // ---- panels ----------------------------------------------------------------
  let opener = null;
  const closePanel = () => { const p = overlay.querySelector('.p-panel'); if (!p) return false; p.classList.remove('p-panel'); p.classList.add('p-gone'); p.inert = true; setTimeout(() => p.remove(), calm() ? 0 : 160); if (opener && opener.isConnected) opener.focus({ preventScroll: true }); for (const b of el.querySelectorAll('.p-controls [aria-expanded]')) b.setAttribute('aria-expanded', 'false'); opener = null; wake(); return true; };
  const stops = (p) => [...p.querySelectorAll('button:not(:disabled), input, select')];
  const NAMES = { subs: 'Ondertiteling en geluid', quality: 'Kwaliteit en meer', episodes: 'Afleveringen', keys: 'Sneltoetsen' };
  function panel(kind, again = false) {
    const open = overlay.querySelector('.p-panel');
    if (open && open.dataset.kind === kind && !again) { closePanel(); return; }
    if (!play && kind !== 'keys') return;
    const at = open && again ? stops(open).indexOf(document.activeElement) : -1, top = open && again ? open.scrollTop : 0;
    if (!open) opener = el.contains(document.activeElement) ? document.activeElement : null;
    const p = h(`div.p-panel${kind === 'subs' || kind === 'quality' ? '.broad' : ''}${open ? '.still' : ''}`, { 'data-kind': kind, role: 'dialog', 'aria-label': NAMES[kind] });
    // A choice works at once and the panel stays, drawn again so that it shows what is on now.
    const opt = (label, on, fn, small, stay = true) => h(`button.opt${on ? '.on' : ''}`, { 'aria-pressed': on ? 'true' : 'false', onclick: () => { fn(); if (stay) panel(kind, true); else closePanel(); } }, icon('check'), h('span.grow', label), small && h('small', small));
    const chips = (label, options, now, fn) => h('div.p-chips', label && h('span', label), h('div', options.map(([v, name]) => h(`button${now === v ? '.on' : ''}`, { 'aria-pressed': now === v ? 'true' : 'false', onclick: () => { fn(v); panel(kind, true); } }, name))));
    const check = (label, on, fn) => h('label.p-check', h('span', label), h('span.switch', h('input', { type: 'checkbox', role: 'switch', checked: on, onchange: (e) => fn(e.currentTarget.checked) }), h('i')));
    const cur = versions.find((v) => v.fileId === fileId) || versions[0];
    if (kind === 'subs') drawSubs(p, opt, chips, check, cur); else if (kind === 'quality') drawQuality(p, opt, chips, check, cur); else if (kind === 'episodes') drawEpisodes(p); else drawKeys(p);
    p.append(h('button.icon-btn.p-x', { 'aria-label': 'Paneel sluiten', onclick: () => closePanel() }, icon('x')));
    if (open) open.remove();
    overlay.append(p); wake(); p.scrollTop = top;
    for (const b of el.querySelectorAll('.p-controls [data-panel]')) b.setAttribute('aria-expanded', String(b.dataset.panel === kind));
    const on = p.querySelector('.ep.on'); if (on && !again) on.scrollIntoView({ block: 'center' });
    const focus = at >= 0 ? stops(p)[at] : !again && opener && opener.matches(':focus-visible') ? on || p.querySelector('.opt.on') || stops(p)[0] : null; if (focus) focus.focus({ preventScroll: true });
  }

  function drawSubs(p, opt, chips, check, cur) {
    const list = tracks(), active = list.find((t) => t === subs.shown && !(infoOf(t).forced && t.dataset.id === String(play.forcedSub))), pictures = play.burnSubs || [];
    const burning = burnLang ? (burnSub !== undefined ? burnSub : play.burnSub) : null, sound = audioChosen ? audio : play.audioIndex ?? audio;
    const left = h('div', h('h3', 'Ondertiteling'), opt('Uit', !active && burning == null, () => chooseSub(null, '')),
      list.map((t) => opt(t.label, t === active && burning == null, () => chooseSub(t, t.srclang))),
      pictures.map((s) => opt(`${langLabel(s.lang)}${s.forced ? ' (geforceerd)' : ''}${s.title ? `, ${s.title}` : ''}`, burning === s.index, () => chooseBurn(s), 'server zet om')));
    const right = h('div', h('h3', 'Geluid'), (play.audio || []).length ? play.audio.map((a) => opt(`${langLabel(a.lang)}${a.title ? `, ${a.title}` : ''}`, a.index === sound, () => {
      if (a.index === sound) return;
      audio = a.index; audioChosen = true; savePref({ audioLang: a.lang && a.lang !== 'und' ? a.lang : '' }); load(video.currentTime, !video.paused);
    }, `${a.codec.toUpperCase()}${a.channels > 2 ? ` ${a.channels - 1}.1` : ''}`)) : h('p.p-hint', 'Er is één geluidsspoor.'));
    p.append(h('div.p-cols', left, right));
    const offLabel = h('b', { 'aria-live': 'polite' });
    const drawOff = () => { offLabel.textContent = subOffset ? `${(Math.abs(subOffset) / 1000).toFixed(1).replace('.', ',')} seconde ${subOffset > 0 ? 'later' : 'eerder'}` : 'Loopt gelijk'; };
    const step = (ms) => h('button.btn', { 'aria-label': ms < 0 ? 'Ondertitels eerder' : 'Ondertitels later', onclick: () => { shiftSubs(ms); drawOff(); } }, ms < 0 ? '−0,1 s' : '+0,1 s');
    drawOff();
    if (list.length) p.append(h('h3', 'Gelijk lopen met het beeld'), h('div.p-timing', step(-100), offLabel, step(100), h('button.btn.quiet', { onclick: () => { shiftSubs(0); drawOff(); } }, 'Herstellen')),
      h('h3', 'Uiterlijk'), LOOKS.map(([k, label, names]) => chips(label, Object.entries(names), prefs[k], (v) => setPref(k, v))));
    p.append(check('Vertaal anderstalige stukken, ook als ondertiteling uit staat', prefs.forcedSubs, (v) => { setPref('forcedSubs', v); if (!active) pickTrack(); }));
    if (isGuest) return;
    const results = h('div');
    p.append(h('h3', 'Staat de goede er niet bij?'), h('button.btn', { onclick: async (e) => {
      results.replaceChildren(h('p.p-hint', 'Zoeken…'));
      try {
        const r = await api(`/api/files/${fileId}/subtitles/search?langs=nl,en`);
        results.replaceChildren(r.results.length ? r.results.map((s) => h('button.opt', { onclick: async () => {
          try { const d = await api(`/api/files/${fileId}/subtitles/download`, { method: 'POST', body: { url: s.url, lang: s.lang } }); play.subtitles.push(d.subtitle); const t = addTrack(d.subtitle); chooseSub(t, s.lang); note('Ondertiteling toegevoegd'); panel('subs', true); }
          catch (err) { toast(err.message, 'bad'); }
        } }, icon('download'), s.label)) : h('p.p-hint', 'Niets gevonden voor deze titel.'));
      } catch (err) { results.replaceChildren(h('p.p-hint', err.message)); }
    } }, icon('search'), 'Online zoeken, Nederlands en Engels'), results);
  }

  function drawQuality(p, opt, chips, check, cur) {
    const left = h('div'), right = h('div');
    if (cur) {
      const now = quality === 'original' && !play.limited ? 'original' : String(quality !== 'original' ? quality : play.quality);
      left.append(h('h3', 'Kwaliteit'), cur.qualities.map((q) => opt(Q_LABEL[q] || q, String(q) === now, () => { if (String(q) === now) return; quality = q; avoid = []; load(video.currentTime, !video.paused); }, q === 'original' ? fmtBitrate(cur.bitrate) : 'server zet om')));
      if (versions.length > 1 && !isGuest) left.append(h('h3', 'Versie'), versions.map((v) => opt(`${v.resolution}, ${fmtBitrate(v.bitrate)}`, v.fileId === fileId, () => {
        if (v.fileId === fileId) return;
        fileId = v.fileId; quality = 'original'; avoid = []; audio = 0; audioChosen = false; burnSub = undefined;
        if (ws) ws.send(JSON.stringify({ t: 'load', fileId })); else load(video.currentTime, !video.paused);
      }, v.best ? 'beste kwaliteit' : v.server.name)));
    }
    if (chapters().length) right.append(h('h3', 'Hoofdstukken'), chapters().map((c) => opt(c.title, c === chapterAt(video.currentTime), () => { video.currentTime = c.start; }, fmtTime(c.start), false)));
    p.append(h('div.p-cols', left, right.children.length > 0 && right));
    if (cur) p.append(h('p.p-hint', `${play.reason || (play.mode === 'hls' ? 'De server zet de film om.' : 'Het bestand wordt ongewijzigd afgespeeld.')} Bron: ${cur.server.name}.`));
    if (!room) p.append(h('h3', 'Snelheid'), chips('', SPEEDS.map((s) => [s, s === 1 ? 'Gewoon' : `${String(s).replace('.', ',')}×`]), speed, setSpeed));
    const left2 = sleepAt ? `, nog ${Math.max(1, Math.round((sleepAt - Date.now()) / 60_000))} min` : '';
    p.append(h('h3', `Slaaptimer${left2}`), chips('', [[0, 'Uit'], ...[15, 30, 45, 60].map((m) => [m, `${m} min`]), ['end', episode ? 'Na deze aflevering' : 'Na deze film']], sleepAtEnd ? 'end' : sleepAt ? null : 0, setSleep));
    if (episodes.length > 1) p.append(check('Volgende aflevering vanzelf starten', prefs.autoNext, (v) => setPref('autoNext', v)));
    p.append(check('Statistieken in beeld', prefs.stats, (v) => setPref('stats', v)), h('button.btn.quiet', { onclick: () => panel('keys', true) }, 'Sneltoetsen bekijken'));
  }

  function drawEpisodes(p) {
    const seasons = [...new Set(episodes.map((e) => e.season))]; let shown = episode ? episode.season : seasons[0];
    const list = h('div'), pickSeason = h('select.input', { 'aria-label': 'Seizoen', onchange: () => { shown = Number(pickSeason.value); draw(); } }, seasons.map((s) => h('option', { value: String(s), selected: s === shown }, s === 0 ? 'Specials' : `Seizoen ${s}`)));
    function draw() {
      list.replaceChildren(episodes.filter((e) => e.season === shown).map((e) => {
        const pr = e.progress, seen = pr && pr.watched, part = pr && !seen && pr.duration ? Math.min(100, (pr.position / pr.duration) * 100) : 0;
        return h(`button.ep${episode && e.id === episode.id ? '.on' : ''}`, { disabled: !e.versions.length, onclick: () => { closePanel(); if (episode && e.id === episode.id) return; report(); playEpisode(e, part ? pr.position : 0); } },
          h('i', { style: e.still ? { backgroundImage: `url(${e.still})` } : {} }, part > 0 && h('span', { style: { width: `${part}%` } })), h('div.grow', h('b', `${e.episode}. ${e.name}`), h('small', e.versions.length ? [`${Math.round(e.duration / 60)} min`, seen && 'gezien', part > 0 && 'begonnen'].filter(Boolean).join(', ') : 'niet beschikbaar')));
      }));
    }
    p.append(h('div.p-seasons', h('h3', 'Afleveringen'), seasons.length > 1 && pickSeason), list); draw();
  }
  const drawKeys = (p) => p.append(h('h3', 'Sneltoetsen'), h('dl.p-keys', KEYS.map(([k, what]) => [h('dt', k), h('dd', what)])));

  // ---- progress --------------------------------------------------------------
  function report(finished = false, paused = false) {
    if (isGuest || !detail || !play || !video.currentTime) return;
    api('/api/progress', { method: 'POST', body: { titleId: detail.id, episodeId: episode ? episode.id : 0, fileId, position: video.currentTime, duration: duration(), ...(finished ? { watched: true } : {}), ...(paused && !room ? { paused: true } : {}) } }).catch(() => {});
  }
  progressTimer = setInterval(() => { if (!video.paused) report(); }, 10_000);

  // ---- Watch Together ----------------------------------------------------------
  let log = null, memberBox = null, guestRow = null, goOn = false;   // goOn: we asked for the next episode while this one was playing
  // The host decides whether people without an account may join.
  function drawGuests(info) {
    if (!guestRow || !state.user || isGuest || (info.host !== state.user.name && state.user.role !== 'admin')) return;
    const box = h('input', { type: 'checkbox', checked: info.guests, onchange: () => act(null, async () => {
      try { const r = await api(`/api/watch/${room.code}`, { method: 'PUT', body: { guests: box.checked } }); box.checked = r.guests; toast(r.guests ? 'Gasten met de link mogen meekijken' : 'Alleen mensen met een account kunnen meekijken'); }
      catch (e) { box.checked = !box.checked; throw e; }
    }) });
    guestRow.replaceChildren(h('label.p-check', { title: 'Een gast ziet wat jij mag zien, maar kan niets downloaden. Staat dit vanzelf uit, dan mag iemand met een account op deze server deze titel niet zien.' }, h('span', 'Gasten zonder account toelaten'), h('span.switch', box, h('i'))));
  }
  function send(type) { if (ws && ws.readyState === 1 && !suppress) ws.send(JSON.stringify({ t: type, position: video.currentTime })); }
  function applyState(st) {
    suppress = true;
    if (Math.abs(video.currentTime - st.position) > 1.2) video.currentTime = st.position;
    if (st.playing && video.paused) video.play().catch(() => {}); else if (!st.playing && !video.paused) video.pause();
    setTimeout(() => { suppress = false; }, 500);
  }
  const sys = (text) => { if (log) { log.append(h('div.sys', text)); log.scrollTop = log.scrollHeight; } };

  function connectRoom() {
    log = h('div.wt-log'); memberBox = h('div.wt-members');
    const input = h('input.input', { placeholder: 'Bericht…', maxLength: 300, 'aria-label': 'Bericht' });
    const side = h('aside.wt',
      h('div.wt-head', h('div.row', h('h3.grow', 'Samen kijken'), h('span.badge.num', { title: 'Code van deze kijksessie' }, room.code), !isGuest && h('button.icon-btn', { 'aria-label': 'Mensen uitnodigen', onclick: () => inviteDialog(room.code) }, icon('link'))), memberBox, guestRow = h('div')),
      log,
      h('div.wt-react', ['😂', '😱', '😍', '👏', '🔥', '😢'].map((e) => h('button', { 'aria-label': `Reactie ${e}`, onclick: () => ws && ws.send(JSON.stringify({ t: 'react', emoji: e })) }, e))),
      h('form.wt-form', { onsubmit: (e) => { e.preventDefault(); if (input.value.trim() && ws) { ws.send(JSON.stringify({ t: 'chat', text: input.value })); input.value = ''; } } }, input, h('button.btn.square', { 'aria-label': 'Versturen' }, icon('chat'))));
    el.append(side);
    const q = room.guest ? `guest=${encodeURIComponent(room.guest)}` : `token=${encodeURIComponent(state.token)}`;
    let me = null, lost = 0;
    const open = () => { ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/watch/${room.code}/ws?${q}`); ws.onmessage = heard; ws.onclose = dropped; };
    async function heard(ev) {
      const m = parseData(ev.data);
      if (m.t === 'hello') { lost = 0; log.replaceChildren(); me = m.you; if (!voting && m.room.fileId && m.room.fileId !== fileId) { fileId = m.room.fileId; if (m.room.title) detail = { ...(detail || {}), ...(detail && detail.id === m.room.title.id ? {} : m.room.title) }; episode = m.room.episode && (episodes.find((e) => e.id === m.room.episode.id) || m.room.episode); await load(0, false); } drawMembers(m.room.members); drawGuests(m.room); if (!voting) applyState(m.state); for (const c of m.chat || []) log.append(h('div.msg', h('b', c.from), c.text)); sys(voting ? 'Stem op een film; chatten kan alvast.' : 'Je kijkt nu samen. Iedereen kan pauzeren en spoelen.'); }
      else if (m.t === 'vote') { if (voting) drawVote(m.vote); }
      else if (m.t === 'slow') note('Rustig aan, je stuurt te snel achter elkaar.');
      else if (m.t === 'members') { drawMembers(m.members); if (m.joined) sys(`${m.joined} kijkt mee`); if (m.left) sys(`${m.left} is weg`); }
      else if (m.t === 'state') {
        if (m.byId !== me) { applyState(m.state); note(`${m.by} ${m.action === 'play' ? 'speelt af' : m.action === 'pause' ? 'pauzeert' : 'spoelt naar ' + fmtTime(m.state.position)}`); }
      } else if (m.t === 'load') {
        drawGuests(m.room);
        fileId = m.room.fileId; quality = 'original'; avoid = []; audio = 0; audioChosen = false; burnSub = undefined;
        if (voting) { endVote(); note(`Gekozen: ${m.winner || m.room.title?.title || ''}`); if (!isGuest && m.room.title) { try { await loadDetail(m.room.title.id); } catch { /* room info is enough */ } } }
        if (m.room.title) { detail = { ...(detail || {}), id: m.room.title.id, title: m.room.title.title, year: m.room.title.year }; }
        if (m.room.episode) { episode = episodes.find((e) => e.id === m.room.episode.id) || m.room.episode; if (episode.versions) versions = episode.versions; }
        sys(`${m.by} start ${m.room.episode ? `S${m.room.episode.season} A${m.room.episode.episode}` : 'een andere versie'}`);
        const at = Date.now();
        await load(0, false);
        // An episode that ran into this one: whoever asked for it starts it, and the others follow.
        const mine = goOn && m.byId === me; goOn = false;
        if (mine && play && play.fileId === m.room.fileId && !m.state.playing) video.play().catch(() => {});
        // The others were already watching this: fall in with them.
        if (m.state.playing && play) applyState({ playing: true, position: m.state.position + (Date.now() - at) / 1000 });
      } else if (m.t === 'chat') { log.append(h('div.msg', h('b', m.from), m.text)); log.scrollTop = log.scrollHeight; }
      else if (m.t === 'react') { const f = h('div.float-emoji', { style: { left: `${20 + Math.random() * 60}%` } }, m.emoji); stage.append(f); setTimeout(() => f.remove(), 2700); }
    }
    // Sent away, or the room is gone: say so. A connection that merely fell away comes back by itself.
    function dropped(e) {
      if (closed) return;
      const why = e.code === 4003 ? (isGuest ? 'Er mogen geen gasten meer meekijken bij deze kijksessie.' : 'Je account heeft geen toegang tot wat hier nu wordt gekeken.') : e.code === 4001 || e.code === 4004 ? 'Deze kijksessie is afgelopen.' : lost >= 20 ? 'De verbinding met de anderen is weg.' : null;
      if (why) { sys(why); if (media) { media.close(); media = null; } video.pause(); clearTrouble(); spinner(false); el.classList.remove('idle'); overlay.append(h('div.p-trouble', { role: 'alert' }, h('p', why), h('div.row', h('button.btn', { onclick: () => close() }, 'Terug')))); return; }
      if (!lost++) sys('De verbinding met de anderen viel weg. Kinoko probeert het opnieuw.');
      setTimeout(() => { if (!closed) open(); }, Math.min(5000, 500 * 2 ** lost));
    }
    open();
    function drawMembers(list) { memberBox.replaceChildren(list.map((u) => h(`div.avatar.${u.avatar}`, { title: u.name + (u.guest ? ' (gast)' : '') }, u.name[0]))); }
  }

  // Watch Night vote: three picks, everyone in the room chooses, the winner starts for all.
  function drawVote(v) {
    voting = v;
    clearInterval(voteTick);
    if (voteEl) voteEl.remove();
    const left = h('b');
    const tick = () => { const s = Math.max(0, Math.round((v.endsAt - Date.now()) / 1000)); left.textContent = s > 0 ? `nog ${s} s` : 'de stemmen worden geteld…'; };
    tick(); voteTick = setInterval(tick, 1000);
    voteEl = h('div.vote', h('div.vote-in', h('h2.title', 'Welke film wordt het?'), h('p.muted', 'Iedereen in de kamer stemt. Bij een meerderheid of als de tijd om is start de winnaar voor iedereen · ', left),
      h('div.vote-opts', v.options.map((o) => h(`button.vote-opt${myVote === o.id ? '.on' : ''}`, { onclick: () => { myVote = o.id; if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'vote', titleId: o.id })); drawVote(voting); } },
        o.poster ? h('img', { src: o.poster, alt: '' }) : h('div.fallback.title', o.title), h('b', o.title), h('small', `${v.counts[o.id] || 0} ${(v.counts[o.id] || 0) === 1 ? 'stem' : 'stemmen'}`)))),
      !isGuest && h('div.row', { style: { justifyContent: 'center', marginTop: '18px' } }, h('button.btn', { onclick: () => inviteDialog(room.code) }, icon('link'), 'Mensen uitnodigen'))));
    stage.append(voteEl);
  }
  function endVote() { clearInterval(voteTick); if (voteEl) { voteEl.remove(); voteEl = null; } voting = null; }

  // Casting: the server tells a Chromecast or DLNA device in the house to play this file.
  async function castDialog() {
    const list = h('div.stack.tight', { role: 'status' }, h('p.muted', 'Apparaten zoeken…'));
    const m = openModal(h('div.stack', h('h2', 'Waarop wil je kijken?'), h('p.muted', 'Chromecasts en tv\'s of versterkers (DLNA) in hetzelfde netwerk als de server.'), list), { small: true });
    let d; try { d = await api('/api/cast/devices'); } catch (e) { list.replaceChildren(h('p.muted', e.message)); return; }
    list.replaceChildren(...(d.devices.length ? d.devices.map((dev) => h('button.pick', { onclick: (e) => act(e.currentTarget, async () => {
      const r = await api(`/api/cast/${dev.id}/play`, { method: 'POST', body: { fileId, quality, position: video.currentTime } });
      // The remote is a bar at the bottom of the page, so the player makes way for it.
      video.pause(); m.close(); close();
      for (const old of document.querySelectorAll('.offer')) old.remove();
      const ctl = (cmd) => api(`/api/cast/${dev.id}/control`, { method: 'POST', body: { cmd } }).catch((err) => toast(err.message, 'bad'));
      let paused = false;
      const bar = h('div.offer', h('div.grow', h('small', `Speelt op ${r.device}`), h('b', r.title)),
        h('button.btn', { onclick: (ev) => { paused = !paused; ctl(paused ? 'pause' : 'play'); ev.currentTarget.textContent = paused ? 'Verder' : 'Pauze'; } }, 'Pauze'),
        h('button.btn', { onclick: () => { ctl('stop'); bar.remove(); } }, 'Stoppen'));
      document.body.append(bar);
    }) }, h('span.grow', h('b', dev.name), h('small', `${dev.kind === 'chromecast' ? 'Chromecast' : 'Tv of versterker (DLNA)'}${dev.busy ? ', in gebruik' : ''}`)))) : [h('p.muted', 'Geen apparaten gevonden. Staat het apparaat aan en zit de server in hetzelfde netwerk?')]));
  }

  async function startRoom() {
    if (room) return inviteDialog(room.code);
    try {
      const r = await api('/api/watch', { method: 'POST', body: { fileId, position: video.currentTime } });
      report(); closed = true; cleanup(); go(`/w/${r.code}`);
    } catch (e) { toast(e.message, 'bad'); }
  }

  // ---- keyboard / close --------------------------------------------------------
  const ACTIONS = {
    k: toggle, j: () => jump(-10), l: () => jump(10), ArrowLeft: () => jump(-10), ArrowRight: () => jump(10), ArrowUp: () => setVol(video.volume + 0.05), ArrowDown: () => setVol(video.volume - 0.05),
    f: fullscreen, m: () => { video.muted = !video.muted; drawVol(); }, c: toggleSubs, n: () => goNext(), a: () => { if (!epsBtn.classList.contains('hide')) panel('episodes'); }, s: () => { if (skipEl) skipEl.querySelector('button').click(); },
    i: () => setPref('stats', !prefs.stats), '?': () => panel('keys'), PageUp: () => goChapter(-1), PageDown: () => goChapter(1),
    '<': () => setSpeed(SPEEDS[Math.max(0, SPEEDS.indexOf(speed) - 1)]), '>': () => setSpeed(SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(speed) + 1)]),
    Escape: () => { if (!closePanel() && !document.fullscreenElement) close(); },
  };
  function onKey(e) {
    // Shortcuts of the browser stay the browser's; typing, and pressing the button that has the focus, too.
    if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.key !== 'Escape') return;
    if ((e.key === ' ' || e.key === 'Enter') && e.target.tagName === 'BUTTON') { wake(); return; }
    const key = e.key === ' ' ? 'k' : e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (/^[0-9]$/.test(key)) { if (duration()) video.currentTime = duration() * Number(key) / 10; }
    else if (Object.hasOwn(ACTIONS, key)) ACTIONS[key](); else return;
    e.preventDefault(); wake();
  }
  // Closing the tab: the place in the film is kept, and the server need not go on converting.
  function onLeave() {
    if (!isGuest && detail && play && video.currentTime) fetch('/api/progress', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` }, body: JSON.stringify({ titleId: detail.id, episodeId: episode ? episode.id : 0, fileId, position: video.currentTime, duration: duration() }) }).catch(() => {});
    endSession();
  }
  window.addEventListener('pagehide', onLeave);
  document.addEventListener('keydown', onKey);
  // The admin ended this stream: say so and leave the player.
  const onServer = (e) => { if (e.detail && e.detail.t === 'stopped') { toast(e.detail.message || 'De beheerder heeft deze stream gestopt.', 'bad'); closed = true; cleanup(); if (room) go('/'); } };
  window.addEventListener('kinoko:event', onServer);
  function cleanup() {
    window.removeEventListener('kinoko:event', onServer); window.removeEventListener('pagehide', onLeave); window.removeEventListener('online', tryNow);
    clearInterval(progressTimer); clearInterval(countdown); clearInterval(voteTick); clearTimeout(idleTimer); clearTimeout(offsetTimer);
    clearTimeout(retryTimer); clearTimeout(waitTimer); clearTimeout(slowTimer); clearTimeout(sleepTimer); clearInterval(statsTimer);
    document.removeEventListener('keydown', onKey);
    if (ws) { ws.onclose = null; ws.close(); }
    if (media) { media.close(); media = null; }
    subs.stop();
    video.removeAttribute('src'); video.load();
    endSession();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    unmount();
  }
  function close() {
    if (closed) return; closed = true;
    report(); cleanup();
    if (room) go(state.user ? '/' : '/login'); else if (/^\/(?:titel\/|$)/.test(location.pathname)) refresh();   // how far you got is on this page
  }

  // ---- boot ------------------------------------------------------------------------
  spinner(true);
  try {
    let position = opts.resume || 0, autoplay = true;
    if (room) {
      // The room decides what plays; account holders also get the full detail for versions/next episode.
      const info = await api(`/api/watch/${room.code}`);
      fileId = info.fileId; detail = info.title; episode = info.episode;
      if (!fileId && info.vote) voting = info.vote;
      if (!isGuest && info.title) { try { await loadDetail(info.title.id, info.episode && info.episode.id); } catch { /* guest-level info is enough */ } }
      autoplay = false;
    } else {
      await loadDetail(opts.titleId, opts.episodeId);
      if (!fileId) fileId = versions[0] && versions[0].fileId;
      if (!position && !opts.episodeId && detail.kind === 'movie' && opts.resume === undefined && detail.progress && !detail.progress.watched) position = detail.progress.position;
    }
    if (!fileId && !voting) throw new Error('Er is geen afspeelbare versie van deze titel.');
    if (voting) { spinner(false); title.textContent = 'Watch Night'; sub.textContent = 'Stem samen op de film'; connectRoom(); drawVote(voting); }
    else { await load(position, autoplay); if (room) connectRoom(); }
  } catch (e) { toast(e.message, 'bad'); closed = true; cleanup(); if (room) go('/'); }

  async function loadDetail(titleId, episodeId) {
    detail = await api(`/api/titles/${titleId}`);
    if (detail.kind === 'show') {
      episodes = detail.seasons.flatMap((s) => s.episodes);
      episode = episodes.find((e) => e.id === (episodeId || (detail.nextUp && detail.nextUp.episodeId))) || episodes[0];
      versions = episode ? episode.versions : [];
      if (!opts.resume && episode && episode.progress && !episode.progress.watched && !room) opts.resume = episode.progress.position;
    } else versions = detail.versions;
    // The quality somebody chose in Voorkeuren, when this version has it.
    const wish = habit.get('quality'), first = versions.find((v) => v.fileId === fileId) || versions[0];
    if (!opts.quality && !room && wish && first && first.qualities.map(String).includes(wish)) quality = wish;
  }
}

// ---------------------------------------------------------------------------
// Joining a room through an invite link
// ---------------------------------------------------------------------------
export async function joinRoomView({ code }) {
  code = code.toUpperCase();
  const { setView } = await import('./core.js');
  let info;
  try { info = await api(`/api/watch/${code}`); }
  catch (e) { setView(h('main.auth', h('div.auth-in', logo(), h('h1', 'Kijksessie niet gevonden'), h('p', e.message), h('a.btn.primary', { href: '/' }, 'Naar Kinoko')))); return; }
  const begin = (guest) => { setView(h('div')); startPlayback({ room: { code, guest } }); };
  if (!state.user && info.guests === false) {
    setView(h('main.auth', h('div.auth-in', logo(), h('h1', `${info.host} nodigt je uit`), h('p', info.message || 'Gasten staan uit voor deze kijksessie.'),
      h('a.btn.primary', { href: `/login?next=/w/${code}` }, 'Inloggen'))));
    return;
  }
  if (state.user) {
    // Signed-in users go straight in; show the invite once to the person who just created the room.
    begin(null);
    if (info.host === state.user.name && !info.members.length) setTimeout(() => inviteDialog(code), 600);
    return;
  }
  const name = h('input.input', { placeholder: 'Je naam', maxLength: 24, autofocus: true, value: localStorage.getItem('kinoko_guest_name') || '' });
  setView(h('main.auth', h('form.auth-in', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => {
    const r = await api(`/api/watch/${code}/guest`, { method: 'POST', body: { name: name.value } });
    localStorage.setItem('kinoko_guest_name', r.name); begin(r.guest);
  }); } },
    logo(),
    info.title && info.title.backdrop && h('img.shot', { src: info.title.backdrop, alt: '' }),
    h('h1', `${info.host} nodigt je uit`),
    h('p', `Kijk samen naar ${info.title ? info.title.title : 'een film'}${info.episode ? `, S${info.episode.season} A${info.episode.episode}` : ''}. Pauzeren en spoelen gaat voor iedereen tegelijk.`),
    h('div.stack', h('label.field', h('span', 'Hoe heet je?'), name),
    h('button.btn.primary.lg', icon('play'), 'Meekijken'),
    h('p.muted', 'Heb je een account op deze server? ', h('a', { href: `/login?next=/w/${code}` }, 'Log in'),
      ', of ', h('a', { href: `kinoko://w/${code}`, target: '_self' }, 'open de Kinoko-app'), '.')))));
}

// ---------------------------------------------------------------------------
// Bonus material (trailers, featurettes): a plain player, no progress kept
// ---------------------------------------------------------------------------
export function playExtra(x) {
  const video = h('video', { autoplay: true, controls: true, playsInline: true });
  let media = null, session = null, closed = false, tries = 0, away = 0; const avoid = [];
  const el = h('div.player', h('div.stage', video, h('div.p-top.over',
    h('button.icon-btn', { 'aria-label': 'Terug', onclick: () => close() }, icon('back')), h('div.grow', h('h2', x.name), h('small', x.label)))));
  const unmount = mountLayer(el);
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  const drop = () => { if (media) media.close(); media = null; if (session) api(`/api/hls/${session}`, { method: 'DELETE' }).catch(() => {}); session = null; };
  function close() { if (closed) return; closed = true; drop(); video.removeAttribute('src'); video.load(); document.removeEventListener('keydown', onKey); unmount(); }
  video.addEventListener('ended', close);
  function load(position) {
    drop();
    api(`/api/extras/${x.id}/play`, { method: 'POST', body: { caps: browserCaps(), avoid, position } }).then((r) => {
      away = 0; session = r.sessionId || null; if (closed) { drop(); return; }
      media = openMedia(video, r, { position, onFail: (kind) => {
        const next = afterFailure(r, kind, tries++, avoid), at = video.currentTime || position;
        if (next.action === 'avoid') avoid.push(next.step); else if (next.action === 'stop') { toast(next.busy ? 'De server is nu te druk om deze video om te zetten. Probeer het over een paar minuten opnieuw.' : 'Deze video kan hier niet worden afgespeeld.', 'bad'); close(); return; }
        setTimeout(() => { if (!closed) load(at); }, next.wait || 0);
      } });
    }).catch((e) => {
      const wait = isAway(e) ? untilBack(away++) : null;
      if (wait === null || closed) { toast(isAway(e) ? 'De server is niet bereikbaar.' : e.message, 'bad'); close(); return; }
      if (away === 1) toast('De server is even niet bereikbaar. De video gaat vanzelf verder.', 'bad');
      setTimeout(() => { if (!closed) load(position); }, wait);
    });
  }
  load(0);
}

// ---------------------------------------------------------------------------
// Live TV (minimal player)
// ---------------------------------------------------------------------------
export function playChannel(c) {
  const video = h('video', { autoplay: true, controls: true, playsInline: true });
  let hls = null;
  const epg = h('small');
  const el = h('div.player', h('div.stage', video, h('div.p-top.over',
    h('button.icon-btn', { 'aria-label': 'Terug', onclick: () => close() }, icon('back')), h('div.grow', h('h2', c.name), epg))));
  const unmount = mountLayer(el);
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  function close() { closed = true; if (hls) hls.destroy(); video.removeAttribute('src'); video.load(); document.removeEventListener('keydown', onKey); unmount(); }
  let closed = false;
  const busy = h('div.p-center', h('div.spin'));
  el.querySelector('.stage').append(busy);
  video.addEventListener('playing', () => busy.remove());
  const fail = (msg) => { if (closed) return; busy.remove(); toast(msg || 'Deze zender geeft op dit moment geen beeld.', 'bad'); };
  // The server repackages the channel as HLS, so it plays in any browser and
  // the provider is never contacted from here.
  api(`/api/iptv/${c.id}/live`, { method: 'POST' }).then((r) => {
    if (closed) return;
    if (window.Hls && window.Hls.isSupported()) {
      let retries = 0;
      hls = new window.Hls({ liveSyncDurationCount: 3, manifestLoadingMaxRetry: 4 });
      hls.loadSource(r.url); hls.attachMedia(video);
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));
      hls.on(window.Hls.Events.ERROR, (_, d) => {
        if (!d.fatal) return;
        if (d.type === window.Hls.ErrorTypes.MEDIA_ERROR && retries++ < 3) return hls.recoverMediaError();
        fail(d.type === window.Hls.ErrorTypes.MEDIA_ERROR ? 'Je browser kan het videoformaat van deze zender niet afspelen. In de Kinoko-app werkt hij wel.' : null);
      });
    } else { video.src = r.url; video.addEventListener('error', () => fail(), { once: true }); }
  }).catch((e) => fail(e.message));
  api(`/api/iptv/${c.id}/epg`).then((r) => { if (r.programs[0]) epg.textContent = `Nu: ${r.programs[0].title}${r.programs[1] ? `. Straks: ${r.programs[1].title}` : ''}`; }).catch(() => {});
}
