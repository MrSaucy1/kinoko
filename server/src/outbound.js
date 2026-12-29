// Fetching pictures from addresses that came from somewhere else. Film databases
// live on the public internet, so an address that leads to this machine or the
// home network is refused, at every step of a redirect.
import net from 'node:net';
import dns from 'node:dns/promises';

const blocked = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) blocked.addSubnet(a, n, 'ipv6');
const here = new net.BlockList();   // this machine itself, or link-local
for (const [a, n] of [['0.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16]]) here.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 128], ['::1', 128], ['fe80::', 10]]) here.addSubnet(a, n, 'ipv6');

const inList = (list, ip) => list.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');
export const isPrivateIp = (ip) => inList(blocked, ip);
async function addresses(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return [host];
  try { return (await dns.lookup(host, { all: true })).map((r) => r.address); } catch { return []; }
}
/** Does this address only make sense on the machine that uses it (localhost and the like)? */
export async function isLoopbackUrl(url) {
  const u = new URL(url);
  if (/(^|\.)localhost\.?$/i.test(u.hostname)) return true;
  return (await addresses(u.hostname)).some((ip) => inList(here, ip));
}
/** A plain http(s) address without credentials, normalised without a trailing slash; null for anything else. */
export function httpUrl(v, max = 300) {
  if (typeof v !== 'string' || v.length > max || !/^https?:\/\//i.test(v.trim())) return null;
  let u; try { u = new URL(v.trim()); } catch { return null; }
  if (u.username || u.password || u.search || u.hash) return null;
  return (u.origin + u.pathname).replace(/\/+$/, '');
}
/** GET from the public internet only. Returns the response, or null when the address leads elsewhere. */
export async function fetchPublic(url, opts = {}) {
  for (let hop = 0, at = url; hop < 5; hop++) {
    let u; try { u = new URL(at); } catch { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    const ips = await addresses(u.hostname);
    if (!ips.length || ips.some(isPrivateIp)) return null;
    const r = await fetch(u.href, { ...opts, redirect: 'manual' });
    if (r.status < 300 || r.status > 399) return r;
    await r.body?.cancel().catch(() => {});
    const to = r.headers.get('location');
    if (!to) return null;
    at = new URL(to, u).href;
  }
  return null;
}
