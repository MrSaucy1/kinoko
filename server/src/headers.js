// Security headers for everything this server sends. The web GUI runs only its
// own scripts, so text that slips into a page can never become code; answers
// of the API are data and may not run or load anything at all.
const HOST = /^[a-z0-9.-]+(?::\d{1,5})?$|^\[[0-9a-f:]+\](?::\d{1,5})?$/i;

/** The page itself. Pictures may come from anywhere (channel logos, posters in requests); code and data only from here. */
export function pagePolicy(host = '') {
  // 'self' covers WebSockets in current browsers; older ones want them named.
  const ws = HOST.test(host) ? ` ws://${host} wss://${host}` : '';
  return ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: http: https:", "font-src 'self' data:", "media-src 'self' blob:",
    `connect-src 'self'${ws}`, "worker-src 'self' blob:", "frame-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"].join('; ');
}
/** trailer.html sits in a frame of our own page (or in the app) and holds the YouTube player. */
export const TRAILER_POLICY = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-src https://www.youtube-nocookie.com; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
export const API_POLICY = "default-src 'none'; frame-ancestors 'none'; sandbox";

export function securityHeaders(app) {
  app.addHook('onSend', async (req, reply, payload) => {
    const path = req.url.split('?')[0], trailer = path === '/trailer.html', api = path.startsWith('/api/');
    const set = (k, v) => { if (!reply.hasHeader(k)) reply.header(k, v); };
    set('X-Content-Type-Options', 'nosniff');
    set('Content-Security-Policy', api ? API_POLICY : trailer ? TRAILER_POLICY : pagePolicy(req.headers.host));
    set('X-Frame-Options', trailer ? 'SAMEORIGIN' : 'DENY');
    // YouTube refuses to play without knowing which site embeds it; nobody else learns more than nothing.
    set('Referrer-Policy', trailer ? 'strict-origin-when-cross-origin' : 'same-origin');
    set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    return payload;
  });
}

/** Addresses can hold a session, guest or media ticket; those stay out of the log. */
export const redactUrl = (url) => String(url).replace(/([?&](?:token|guest)=)[^&]*/gi, '$1…').replace(/(\/api\/(?:stream|hls|trickplay|music\/stream|hooks\/arr|federation\/invite|auth\/invite|wrapped\/shared)\/)[^/?]+/gi, '$1…')
  .replace(/(\/api\/(?:subs|peer|iptv\/live|iptv\/stream)\/\d+\/)[^?]+/gi, '$1…').replace(/^(\/(?:link|join|wrapped)\/)[^/?]+/i, '$1…');
