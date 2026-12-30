// Setting up a new server in four steps: account, folders, access, done. Posters and conversion take care of themselves.
import { api, h, icon, state, go, setView, act, copyText, qrSvg, setToken, deviceName, logo, pageTitle } from './core.js';
import { pageTools } from './admin.js';
import { libraryList } from './library.js';
import { remote } from './adminpages.js';
import { passwordInput } from './account.js';

const STEPS = ['Account', 'Mappen', 'Toegang', 'Klaar'];
export function setupView() {
  // Reloading half-way goes on after the account.
  const box = h('div.auth-in.broad.setup'); let ui = null;
  setView(h('main.auth', box));
  const foot = (step, label = 'Verder') => h('div.wizard-foot', step > 1 && h('button.btn', { type: 'button', onclick: () => show(step - 1) }, 'Terug'), h('button.btn.primary', { type: 'button', onclick: () => show(step + 1) }, label));
  function show(step) {
    if (ui) ui.stop(); ui = null; pageTitle('Kinoko instellen'); window.scrollTo(0, 0);
    const steps = h('ol.steps', { 'aria-label': `Stap ${step + 1} van ${STEPS.length}` }, STEPS.map((s, i) => h(`li${i < step ? '.past' : ''}`, { ...(i === step && { 'aria-current': 'step' }) }, s))), put = (title, lead, ...x) => { const top = h('h1', { tabIndex: -1 }, title); box.replaceChildren(logo(), steps, top, h('p', lead), ...x); top.focus({ preventScroll: true }); };
    const panel = (id, fill) => { const host = h('div.setup-panel'); ui = pageTools(host, id); return [host, () => fill(ui)]; };
    if (step === 0) {
      const server = h('input.input', { value: 'Kinoko', maxLength: 40 }), name = h('input.input', { autocomplete: 'username', autocapitalize: 'none', required: true, minLength: 2 }), pass = passwordInput({ autocomplete: 'new-password', required: true, minLength: 6 }), problem = h('p.err.hide', { role: 'alert' });
      put('Welkom bij Kinoko', 'Maak eerst je beheerdersaccount. Daarmee beheer je de server en log je in op je apparaten.', h('form.stack', { style: { maxWidth: '400px' }, onsubmit: (e) => { e.preventDefault(); problem.classList.add('hide'); act(e.submitter, async () => {
        let r; try { r = await api('/api/setup', { method: 'POST', body: { name: name.value, password: pass.input.value, serverName: server.value, device: deviceName() } }); } catch (err) { problem.textContent = err.message; problem.classList.remove('hide'); return; }
        setToken(r.token); state.user = r.user; state.info.needsSetup = false; state.info.name = server.value || 'Kinoko'; show(1);
      }); } }, h('label.field', h('span', 'Jouw naam'), name), h('label.field', h('span', 'Wachtwoord'), pass.box, h('small', 'Minstens 6 tekens.')), h('label.field', h('span', 'Naam van je server'), server, h('small', 'Dit zien anderen als je bibliotheken deelt, bijvoorbeeld “Kinoko van Sam”.')), problem, h('button.btn.primary.lg', 'Account maken')));
      name.focus();
    } else if (step === 1) { const [host, fill] = panel('mappen', libraryList); put('Waar staan je films, series en muziek?', 'Voeg één of meer mappen toe. Kinoko begint meteen met scannen en zoekt de posters erbij; jij kunt gewoon verder.', host, foot(1)); fill(); }
    else if (step === 2) { const [host, fill] = panel('toegang', (x) => remote(x, true)); put('Waar wil je kijken?', 'Thuis werkt altijd. Wil je ook onderweg kijken of delen met vrienden, kies dan een van de andere. Later aanpassen kan ook.', host, foot(2)); fill(); }
    else {
      const url = h('span.grow', location.origin), qr = h('div'), hw = h('p.muted');
      put('Je Kinoko staat klaar', 'Installeer de app op je telefoon of tv en vul dit adres in, of kijk meteen hier in de browser.', h('div.row.wrap', { style: { gap: '24px', alignItems: 'flex-start' } }, qr, h('div.grow.stack', { style: { flexBasis: '260px' } }, h('div.codebox', url, h('button.icon-btn', { 'aria-label': 'Adres kopiëren', onclick: () => copyText(url.textContent, 'Adres gekopieerd') }, icon('copy'))), h('p.muted', 'Vrienden of huisgenoten nodig je uit bij Beheer, Gebruikers.'), hw)),
        h('div.wizard-foot', h('button.btn', { type: 'button', onclick: () => show(2) }, 'Terug'), h('button.btn.primary', { onclick: (e) => act(e.currentTarget, async () => { await api('/api/admin/settings', { method: 'PUT', body: { onboarded: true } }); state.onboarded = true; go('/'); }) }, 'Kinoko openen')));
      api('/api/admin/settings').then((d) => { const here = /^https?:\/\/(localhost|127\.|\[::1\])/.test(d.currentUrl);   // of no use to a phone
        url.textContent = d.publicUrl || (here && d.lan[0]) || d.currentUrl; qr.replaceChildren(qrSvg(url.textContent)); }).catch(() => {});
      api('/api/admin/transcoding').then((d) => hw.replaceChildren(...(!d.hardware.ffmpeg ? ['ffmpeg ontbreekt op de server. Installeer het, anders kan Kinoko niet scannen of omzetten.'] : d.active === 'none' ? ['Geen videokaart gevonden; Kinoko gebruikt de processor om films om te zetten.'] : [`Films omzetten gebeurt op de videokaart (${d.hardware.backends[d.active].label}).`]))).catch(() => {});
    }
  }
  show(state.user ? 1 : 0);
  return () => { if (ui) ui.stop(); };
}
