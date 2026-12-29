// Which web pages may open a WebSocket here. Browsers send the page's origin and
// do not stop other sites from connecting, so that check is ours. The apps send
// no origin and are not affected.
import { settings } from './db.js';

const hostOf = (v) => { try { return new URL(v).host.toLowerCase(); } catch { return ''; } };
const extra = () => (process.env.KINOKO_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => hostOf(/^https?:/.test(s) ? s : `https://${s}`));
const told = new Set();

export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = hostOf(origin);
  // `req.host` already takes X-Forwarded-Host into account when the proxy is trusted.
  if (host && [req.host, req.headers.host, hostOf(settings.get('public_url', '') || ''), ...extra()].some((h) => h && String(h).toLowerCase() === host)) return true;
  if (told.size < 20 && !told.has(host)) {
    told.add(host);
    console.warn(`[kinoko] WebSocket vanaf "${host.replace(/[^\w.:[\]-]/g, '')}" geweigerd: dat adres hoort niet bij deze server. Stel het in bij Beheer → Externe toegang, of zet het in KINOKO_ORIGINS.`);
  }
  return false;
}
