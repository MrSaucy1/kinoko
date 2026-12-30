// Voorkeuren: how watching, listening and this browser behave, and the account itself.
import { api, h, icon, state, openModal, toast, act, copyText, qrSvg, fmtDate, setting, toggle, select, habit, calm } from './core.js';
import { shell, hasMusic } from './shell.js';
import { head } from './views.js';

const LANGS = [['', 'Uit'], ['nl', 'Nederlands'], ['en', 'Engels'], ['de', 'Duits'], ['fr', 'Frans'], ['es', 'Spaans'], ['tr', 'Turks'], ['ar', 'Arabisch'], ['pl', 'Pools']];
export async function preferencesView() {
  const watch = h('div', h('div.skel', { style: { height: '240px' } })), music = h('section.section.hide', h('h2', 'Muziek'));
  const { off } = shell('prefs', { title: 'Voorkeuren' }, head('Voorkeuren'), h('div.wrapper', h('div', { style: { maxWidth: '768px' } },
    h('section', h('h2.sub-title', 'Afspelen'), watch), music,
    h('section.section', h('h2', 'Uiterlijk in deze browser'),
      setting('Titels onder posters', 'Zet dit uit voor een rustiger beeld. De titel verschijnt dan als je een poster aanwijst.', toggle(habit.get('titles') !== 'off', (e) => habit.set('titles', e.target.checked ? '' : 'off'))),
      setting('Minder beweging', calm() && habit.get('calm') !== '1' ? 'Je systeem vraagt al om minder beweging. Kinoko houdt zich daaraan.' : 'Niets schuift of vervaagt meer. Alles blijft werken.', toggle(habit.get('calm') === '1', (e) => habit.set('calm', e.target.checked ? '1' : '')))),
    h('section.section', h('h2', 'Account'),
      setting('Wachtwoord', 'Na het wijzigen worden je andere apparaten uitgelogd.', h('button.btn', { onclick: passwordDialog }, 'Wachtwoord wijzigen')),
      setting('Tweestapsverificatie', 'Naast je wachtwoord vraagt Kinoko dan om een code van je telefoon.', h('button.btn', { onclick: twoFactorDialog }, state.user.twoFactor ? 'Staat aan, bekijken' : 'Instellen')),
      setting('Apparaten', 'Zie waar je account is ingelogd, en log uit wat je niet herkent.', h('button.btn', { onclick: devicesDialog }, 'Apparaten bekijken'))))));
  hasMusic().then((on) => { if (!on) return; music.classList.remove('hide'); music.append(setting('Geluidskwaliteit', 'Lager kost minder gegevens. Geldt vanaf het volgende nummer, in deze browser.', select([['original', 'Origineel'], ['320', '320 kbps'], ['160', '160 kbps'], ['96', '96 kbps']], habit.get('music_q', 'original'), (e) => habit.set('music_q', e.target.value)))); });
  let p = {}; try { p = await api('/api/player/prefs'); } catch { /* the choices of this browser still work */ }
  const own = (key, value) => act(null, async () => { await api('/api/player/prefs', { method: 'PUT', body: { [key]: value } }); }), pick = (key, options) => select(options, p[key], (e) => own(key, e.target.value));
  watch.replaceChildren(
    setting('Ondertiteling', 'De taal waarmee een film begint. Bij een serie onthoudt Kinoko wat je daar koos.', select(LANGS, habit.get('sub'), (e) => habit.set('sub', e.target.value))),
    setting('Vertaal anderstalige stukken', 'Toont ondertitels bij losse zinnen in een andere taal, ook als ondertiteling uit staat.', toggle(p.forcedSubs !== false, (e) => own('forcedSubs', e.target.checked))),
    setting('Grootte van ondertitels', '', pick('subSize', [['small', 'Klein'], ['normal', 'Normaal'], ['large', 'Groot'], ['huge', 'Heel groot']])),
    setting('Achtergrond van ondertitels', '', pick('subBackground', [['box', 'Vlak'], ['shadow', 'Schaduw'], ['none', 'Geen']])),
    setting('Kwaliteit', 'Origineel is het mooist. Kies lager als het beeld vaak stilstaat; de server zet de film dan om.', select([['', 'Origineel'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p']], habit.get('quality'), (e) => habit.set('quality', e.target.value))),
    setting('Volgende aflevering vanzelf starten', 'Zodra de aftiteling begint, telt Kinoko acht seconden af.', toggle(p.autoNext !== false, (e) => own('autoNext', e.target.checked))),
    setting('Intro automatisch overslaan', 'Werkt bij series waarvan de intro is herkend.', toggle(habit.get('skip_intro') === '1', (e) => habit.set('skip_intro', e.target.checked ? '1' : ''))),
    setting('Trailers vanzelf laten beginnen', 'Speelt na een paar tellen de trailer, zonder geluid. De trailer komt van YouTube.', toggle(habit.get('trailers') === '1', (e) => habit.set('trailers', e.target.checked ? '1' : ''))));
  return off;
}

/** A password field that can show what was typed. */
export function passwordInput(props = {}) {
  const input = h('input.input', { type: 'password', ...props });
  const eye = h('button.icon-btn', { type: 'button', 'aria-label': 'Wachtwoord tonen', 'aria-pressed': 'false', onclick: () => { const on = input.type === 'password'; input.type = on ? 'text' : 'password'; eye.setAttribute('aria-pressed', String(on)); eye.classList.toggle('on', on); } }, icon('eye'));
  return { input, box: h('span.with-btn', input, eye) };
}
function passwordDialog() {
  const cur = passwordInput({ autocomplete: 'current-password', required: true, autofocus: true }), next = passwordInput({ autocomplete: 'new-password', required: true, minLength: 6 }), problem = h('small.err.hide', { role: 'alert' });
  const m = openModal(h('form.stack', { onsubmit: (e) => { e.preventDefault(); problem.classList.add('hide'); act(e.submitter, async () => {
    try { await api('/api/auth/password', { method: 'POST', body: { current: cur.input.value, next: next.input.value } }); } catch (err) { problem.textContent = err.message; problem.classList.remove('hide'); return; }
    toast('Wachtwoord gewijzigd'); m.close();
  }); } }, h('h2', 'Wachtwoord wijzigen'), h('label.field', h('span', 'Huidig wachtwoord'), cur.box), h('label.field', h('span', 'Nieuw wachtwoord'), next.box, h('small', 'Minstens 6 tekens. Andere apparaten worden uitgelogd.')), problem,
  h('div.foot', h('button.btn.primary', 'Wachtwoord bewaren'))), { small: true });
}
// Two-factor sign-in: scan the QR code, confirm with a code, keep the recovery codes.
function twoFactorDialog() {
  const body = h('div.stack', h('h2', 'Tweestapsverificatie')), m = openModal(body, { small: true }), code = () => h('input.input', { inputMode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456', autofocus: true });
  const put = (...x) => { body.replaceChildren(...x); const f = body.querySelector('input'); if (f) f.focus(); };
  const done = (codes) => put(h('h2', 'Tweestapsverificatie staat aan'), h('p.muted', 'Bewaar deze herstelcodes op een veilige plek. Elke code werkt één keer als je je telefoon kwijt bent. Ze worden niet opnieuw getoond.'),
    h('div.codebox', h('span.grow', codes.join('   ')), h('button.icon-btn', { 'aria-label': 'Herstelcodes kopiëren', onclick: () => copyText(codes.join('\n'), 'Herstelcodes gekopieerd') }, icon('copy'))), h('div.foot', h('button.btn.primary', { onclick: () => m.close() }, 'Ik heb ze bewaard')));
  if (state.user.twoFactor) {
    const pass = passwordInput({ autocomplete: 'current-password' }), c = code(); c.autofocus = false;
    put(h('h2', 'Tweestapsverificatie'), h('p.muted', 'Staat aan. Bij het inloggen vraagt Kinoko om een code uit je authenticator-app.'),
      h('form.stack', { onsubmit: (e) => { e.preventDefault(); act(e.submitter, async () => { await api('/api/auth/2fa/disable', { method: 'POST', body: { password: pass.input.value, code: c.value } }); state.user.twoFactor = false; toast('Tweestapsverificatie staat uit'); m.close(); }); } },
        h('label.field', h('span', 'Wachtwoord'), pass.box), h('label.field', h('span', 'Code uit de app, of een herstelcode'), c), h('div.foot', h('button.btn.danger', 'Uitzetten'))));
    return;
  }
  put(h('h2', 'Tweestapsverificatie'), h('p.muted', 'Kinoko vraagt dan bij het inloggen om een code uit een authenticator-app op je telefoon, naast je wachtwoord.'),
    h('div.foot', h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => {
      const s = await api('/api/auth/2fa/setup', { method: 'POST' }), c = code();
      put(h('h2', 'Scan de code'), h('div.row.wrap', { style: { gap: '16px' } }, qrSvg(s.url), h('div.grow.stack.tight', { style: { flexBasis: '180px' } }, h('p.muted', 'Scan dit met je authenticator-app, of typ de sleutel over:'), h('div.codebox', h('span.grow', s.secret), h('button.icon-btn', { type: 'button', 'aria-label': 'Sleutel kopiëren', onclick: () => copyText(s.secret) }, icon('copy'))))),
        h('form.stack', { onsubmit: (ev) => { ev.preventDefault(); act(ev.submitter, async () => { const r = await api('/api/auth/2fa/enable', { method: 'POST', body: { code: c.value } }); state.user.twoFactor = true; state.user.mustSetup2fa = false; done(r.recoveryCodes); }); } },
          h('label.field', h('span', 'Code die de app nu toont'), c), h('div.foot', h('button.btn.primary', 'Aanzetten'))));
    }) }, 'Instellen')));
}
// Every place this account is signed in, with a way to sign each one out.
function devicesDialog() {
  const list = h('ul.list', h('li', h('div.skel.grow', { style: { height: '40px' } }))), others = h('button.btn', 'Overal anders uitloggen'), note = h('p.muted.small');
  async function draw() {
    let d; try { d = await api('/api/auth/sessions'); } catch (e) { list.replaceChildren(h('li.err', e.message)); return; }
    note.textContent = `Een apparaat dat ${d.idleDays} dagen niet is gebruikt, wordt vanzelf uitgelogd.`; others.disabled = d.sessions.length < 2;
    list.replaceChildren(...d.sessions.map((s) => h('li', h('div.grow', h('b', s.device || 'Onbekend apparaat'), h('small', s.current ? 'Dit apparaat' : `Laatst gebruikt ${fmtDate(s.last_seen)}, ingelogd ${fmtDate(s.created_at)}`)),
      !s.current && h('div.acts', h('button.btn', { 'aria-label': `${s.device || 'Onbekend apparaat'} uitloggen`, onclick: (e) => act(e.currentTarget, async () => { await api(`/api/auth/sessions/${s.id}`, { method: 'DELETE' }); toast('Apparaat uitgelogd'); await draw(); }) }, 'Uitloggen')))));
  }
  // draw() runs after act() so the button stays disabled when nothing else is signed in.
  others.onclick = async () => { await act(others, async () => { await api('/api/auth/sessions/revoke-others', { method: 'POST' }); toast('Alle andere apparaten zijn uitgelogd'); }); draw(); };
  openModal(h('div.stack', h('h2', 'Apparaten'), h('p.muted', 'Hier is je account ingelogd. Herken je er een niet? Log het uit en wijzig je wachtwoord.'), list, note, h('div.foot', others)));
  draw();
}
