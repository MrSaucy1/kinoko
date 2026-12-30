// Which web pages may open a WebSocket here. Browsers send the page's origin and
// do not stop other sites from connecting, so that check is ours. The apps send
// no origin and are not affected.
import { settings, now } from './db.js';
import { sessionUser, sessionHash, tokenFromRequest } from './auth.js';

const hostOf = (v) => { try { return new URL(v).host.toLowerCase(); } catch { return ''; } };
const extra = () => (process.env.KINOKO_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => hostOf(/^https?:/.test(s) ? s : `https://${s}`));
const told = new Set();
/** The last page of a signed-in user that was refused only because of its port: { origin, host, at }. Shown to the admin. */
let portTrouble = null;
export const refusedPort = () => portTrouble;
const signedIn = (req) => !!sessionUser(sessionHash(tokenFromRequest(req) || req.query?.token));
/** "name:8443" when the proxy leaves the port out of Host but names it apart. A web page cannot send this header. */
const forwardedPort = (req) => { const port = String(req.headers['x-forwarded-port'] || '').split(',')[0].trim(), h = String(req.host || ''); return /^\d{1,5}$/.test(port) && h && !/:\d+$/.test(h) ? `${h}:${port}` : ''; };

export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = hostOf(origin), mine = String(req.host || '').toLowerCase();
  // `req.host` already takes X-Forwarded-Host into account when the proxy is trusted.
  if (host && [mine, req.headers.host, forwardedPort(req), hostOf(settings.get('public_url', '') || ''), ...extra()].some((h) => h && String(h).toLowerCase() === host)) { if (portTrouble?.origin === origin) portTrouble = null; return true; }
  // Same name, other port, and the proxy does not say which port it listens on. That may just as well be another
  // service on that machine, so it stays shut. Only for somebody who is signed in: nobody else puts text in the admin pages.
  if (host && !/:\d+$/.test(mine) && host.replace(/:\d+$/, '') === mine && signedIn(req)) portTrouble = { origin: new URL(origin).origin, host: mine, at: now() };
  if (told.size < 20 && !told.has(host)) {
    told.add(host);
    console.warn(`[kinoko] WebSocket vanaf "${host.replace(/[^\w.:[\]-]/g, '')}" geweigerd: dat adres hoort niet bij deze server. Stel het in bij Beheer → Toegang van buiten, of zet het in KINOKO_ORIGINS.`);
  }
  return false;
}
