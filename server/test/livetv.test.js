// Live tv: a provider that misbehaves must never cost anyone their favourites or recordings.
import http from 'node:http';
import test from 'node:test';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { makeApp, mkUser, call } from './helpers.js';

const { db, now } = await import('../src/db.js');
const { default: iptvRoutes, parseM3u, playlistGuides, guide, syncSource, syncGuide, syncAllSources, inputArgs } = await import('../src/iptv.js');
const { default: dvrRoutes, applyRules } = await import('../src/dvr.js');
const { xmltvTime, zonedTime, xmltvElements } = await import('../src/xmltv.js');

const app = await makeApp(iptvRoutes, dvrRoutes);
const pages = new Map();   // path → [status, body]
const provider = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'), [status, body] = pages.get(u.searchParams.get('action') ? `${u.pathname}:${u.searchParams.get('action')}` : u.pathname) || [404, '']; res.statusCode = status; res.end(body); });
await new Promise((r) => provider.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${provider.address().port}`;
test.after(() => { provider.closeAllConnections(); provider.close(); return app.close(); });
const admin = mkUser('admin'), ann = mkUser();

const m3u = (list, head = '#EXTM3U') => `${head}\n${list.map(([name, id, url, group = 'NL | Algemeen']) => `#EXTINF:-1 tvg-id="${id}" group-title="${group}",${name}\n${url}`).join('\n')}\n`;
let nr = 0;
const source = (list) => { const p = `/lijst${++nr}.m3u`; pages.set(p, [200, m3u(list)]); const id = Number(db.prepare("INSERT INTO iptv_sources (name, kind, url) VALUES ('P', 'm3u', ?)").run(base + p).lastInsertRowid); return { row: () => db.prepare('SELECT * FROM iptv_sources WHERE id = ?').get(id), id, set: (l, head) => pages.set(p, [200, typeof l === 'string' ? l : m3u(l, head)]), names: () => db.prepare('SELECT name FROM iptv_channels WHERE source_id = ? AND gone_at IS NULL ORDER BY ord').all(id).map((r) => r.name), idOf: (name) => db.prepare('SELECT id FROM iptv_channels WHERE source_id = ? AND name = ?').get(id, name)?.id }; };
const fav = (u, id) => call(app, u, 'PUT', `/api/iptv/fav/${id}`);
const favs = async (u) => (await call(app, u, 'GET', '/api/iptv?fav=1')).json().channels.map((c) => c.name);

test('playlist: commas in names, shared tvg-ids and groups on their own line', () => {
  const l = parseM3u('\uFEFF#EXTM3U\n#EXTINF:-1 tvg-id="abc" group-title="US, Nieuws",ABC News, Weather\nhttp://p/1\n#EXTINF:-1,Los\n#EXTGRP:Sport\nhttp://p/2\n#EXTINF:-1 tvg-id="npo1",NPO 1 HD\nhttp://p/3\n#EXTINF:-1 tvg-id="npo1",NPO 1 FHD\nhttp://p/4\n#EXTINF:-1 tvg-id="npo1",NPO 1 HD\nhttp://p/5\n#EXTINF:-1 tvg-id="npo1",NPO 1 HD\nhttp://p/5\n');
  assert.deepEqual(l.map((c) => [c.name, c.category]), [['ABC News, Weather', 'US, Nieuws'], ['Los', 'Sport'], ['NPO 1 HD', 'Overig'], ['NPO 1 FHD', 'Overig'], ['NPO 1 HD', 'Overig']]);
  assert.equal(new Set(l.map((c) => c.ext_id)).size, 5); assert.equal(l[0].ext_id, 'abc', 'an id of its own stays as it was');
  assert.equal(playlistGuides('#EXTM3U x-tvg-url="http://a/g.xml.gz, http://b/g.xml"\n'), 'http://a/g.xml.gz,http://b/g.xml');
  assert.equal(playlistGuides('#EXTM3U url-tvg="file:///etc/passwd"\n'), '');
  assert.deepEqual(inputArgs('udp://@239.0.0.1:1234'), ['-i', 'udp://@239.0.0.1:1234']); assert.ok(inputArgs('http://x').includes('-user_agent'));
});

test('refresh: favourites and series recordings survive new addresses, ids, names and duplicates', async () => {
  const s = source([['NPO 1', 'npo1', 'http://p/tok1/1.ts'], ['NPO 2', 'npo2', 'http://p/tok1/2.ts'], ['RTL 4', '', 'http://p/tok1/3.ts'], ['SBS', 'sbs', 'http://p/tok1/4.ts'], ['Oud', 'oud', 'http://p/tok1/5.ts']]);
  await syncSource(s.row());
  const ids = Object.fromEntries(['NPO 1', 'NPO 2', 'RTL 4', 'SBS', 'Oud'].map((n) => [n, s.idOf(n)]));
  for (const id of Object.values(ids)) await fav(ann, id);
  const rule = db.prepare('INSERT INTO record_rules (channel_id, match, created_at) VALUES (?,?,1)').run(ids['RTL 4'], 'nieuws').lastInsertRowid;
  // Another token in every address, new ids for one, a new name for another, and HD/FHD versions that share an id.
  s.set([['SBS 6', 'sbs', 'http://p/tok2/4.ts'], ['NPO 1', 'npo1', 'http://p/tok2/1.ts'], ['NPO 1 HD', 'npo1', 'http://p/tok2/11.ts'], ['NPO 2', 'nieuw.npo2', 'http://p/tok2/2.ts'], ['RTL 4', '', 'http://p/tok2/3.ts']]);
  assert.equal(await syncSource(s.row()), 5);
  assert.deepEqual(s.names(), ['SBS 6', 'NPO 1', 'NPO 1 HD', 'NPO 2', 'RTL 4']);
  assert.deepEqual([s.idOf('SBS 6'), s.idOf('NPO 1'), s.idOf('NPO 2'), s.idOf('RTL 4')], [ids.SBS, ids['NPO 1'], ids['NPO 2'], ids['RTL 4']]);
  assert.deepEqual(await favs(ann), ['NPO 1', 'NPO 2', 'RTL 4', 'SBS 6']);
  assert.ok(db.prepare('SELECT 1 FROM record_rules WHERE id = ?').get(rule));
  // The missing favourite is hidden everywhere, and back when the provider lists it again.
  assert.equal((await call(app, ann, 'GET', '/api/iptv')).json().favorites, 4);
  assert.deepEqual((await call(app, ann, 'GET', '/api/iptv?q=oud')).json().channels, []);
  s.set([['Oud', 'oud', 'http://p/tok3/5.ts'], ['NPO 1', 'npo1', 'http://p/tok3/1.ts'], ['NPO 2', 'nieuw.npo2', 'http://p/tok3/2.ts']]);
  await syncSource(s.row());
  assert.equal(s.idOf('Oud'), ids.Oud); assert.deepEqual(await favs(ann), ['NPO 1', 'NPO 2', 'Oud']);
  // Ids that changed places do not clash; an unused channel really goes.
  s.set([['NPO 1', 'nieuw.npo2', 'http://p/tok3/1.ts'], ['NPO 2', 'npo1', 'http://p/tok3/2.ts']]);
  await syncSource(s.row());
  assert.deepEqual([s.idOf('NPO 1'), s.idOf('NPO 2')], [ids['NPO 1'], ids['NPO 2']]);
  assert.equal(s.idOf('NPO 1 HD'), undefined);
  assert.equal((await fav(ann, 999999)).statusCode, 404);
});

test('refresh: an error page with status 200, or a list that suddenly shrinks, changes nothing', async () => {
  const many = Array.from({ length: 40 }, (_, i) => [`Zender ${i}`, `z${i}`, `http://p/${i}.ts`]), s = source(many);
  await syncSource(s.row()); await fav(ann, s.idOf('Zender 3'));
  for (const bad of ['<html><body>Te veel verbindingen</body></html>', '', '#EXTM3U\n']) {
    s.set(bad);
    const r = await call(app, admin, 'POST', `/api/admin/iptv/${s.id}/sync`);
    assert.equal(r.statusCode, 502); assert.match(r.json().error, /geen zenderlijst/); assert.equal(s.names().length, 40);
    assert.ok(s.row().last_error);
  }
  s.set(many.slice(0, 5));
  assert.equal((await call(app, admin, 'POST', `/api/admin/iptv/${s.id}/sync`)).statusCode, 409); assert.equal(s.names().length, 40);
  await syncAllSources();   // the timer never throws
  assert.equal(s.names().length, 40);
  assert.equal((await call(app, admin, 'POST', `/api/admin/iptv/${s.id}/sync`, { force: true })).json().channels, 5);
  assert.equal(s.row().last_error, null); assert.ok((await favs(ann)).includes('Zender 3'));
});

test('time zones: XMLTV offsets and a provider that only gives its own clock', () => {
  const at = (s) => Date.parse(s) / 1000;
  assert.equal(xmltvTime('20261229203000 +0100'), at('2026-12-29T19:30:00Z')); assert.equal(xmltvTime('20261229203000 -0330'), at('2026-12-30T00:00:00Z'));
  assert.equal(xmltvTime('202612292030'), at('2026-12-29T20:30:00Z')); assert.equal(xmltvTime('20261229203000 Z'), at('2026-12-29T20:30:00Z')); assert.equal(xmltvTime('morgen'), 0);
  assert.equal(zonedTime('2026-12-29 20:30:00', 'Europe/Amsterdam'), at('2026-12-29T19:30:00Z')); assert.equal(zonedTime('2026-07-01 20:30:00', 'Europe/Amsterdam'), at('2026-07-01T18:30:00Z'));
  assert.equal(zonedTime('2026-03-29 03:30:00', 'Europe/Amsterdam'), at('2026-03-29T01:30:00Z')); assert.equal(zonedTime('2026-12-29 00:10:00', 'America/New_York'), at('2026-12-29T05:10:00Z'));
  assert.equal(zonedTime('2026-12-29 20:30:00', 'Geen/Zone'), at('2026-12-29T20:30:00Z')); assert.equal(zonedTime(undefined), 0);
});

test('guide: Xtream times, with and without timestamps', async () => {
  const id = Number(db.prepare("INSERT INTO iptv_sources (name, kind, url, username, password) VALUES ('X', 'xtream', ?, 'u', 'p')").run(base).lastInsertRowid);
  pages.set('/player_api.php:get_live_categories', [200, '[{"category_id":"1","category_name":"NL | Sport"}]']);
  pages.set('/player_api.php:get_live_streams', [200, JSON.stringify([{ stream_id: 7, name: 'Sport 1', category_id: '1' }, { stream_id: 7, name: 'Sport 1', category_id: '1' }, null])]);
  pages.set('/player_api.php', [200, '{"server_info":{"timezone":"Europe/Amsterdam"}}']);
  const b = (s) => Buffer.from(s).toString('base64');
  pages.set('/player_api.php:get_short_epg', [200, JSON.stringify({ epg_listings: [{ title: b('Café'), start_timestamp: '1800000000', stop_timestamp: '1800003600' }, { title: b('Zonder'), start: '2026-12-29 20:30:00', end: '2026-12-29 21:30:00' }, { title: b('Kapot'), start: 'x', end: 'y' }] })]);
  assert.equal(await syncSource(db.prepare('SELECT * FROM iptv_sources WHERE id = ?').get(id)), 1);
  const ch = db.prepare('SELECT id FROM iptv_channels WHERE source_id = ?').get(id).id;
  assert.deepEqual((await guide(ch)).map((p) => [p.title, p.start, p.end]), [['Café', 1800000000, 1800003600], ['Zonder', Date.parse('2026-12-29T19:30:00Z') / 1000, Date.parse('2026-12-29T20:30:00Z') / 1000]]);
});

test('guide: XMLTV for playlists, packed, in pieces, and usable for series recordings', async () => {
  const s = source([['NPO 1', 'NPO1.nl', 'http://p/g1.ts'], ['NPO 1 HD', 'NPO1.nl', 'http://p/g2.ts'], ['Zonder Id', '', 'http://p/g3.ts']]);
  s.set([['NPO 1', 'NPO1.nl', 'http://p/g1.ts'], ['NPO 1 HD', 'NPO1.nl', 'http://p/g2.ts'], ['Zonder Id', '', 'http://p/g3.ts']], `#EXTM3U x-tvg-url="${base}/gids.xml.gz"`);
  const t = now(), stamp = (x) => new Date(x * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
  const prog = (ch, a, z, title, desc = '') => `<programme start="${stamp(a)}"${z ? ` stop="${stamp(z)}"` : ''} channel="${ch}"><title lang="nl">${title}</title>${desc && `<desc>${desc}</desc>`}</programme>`;
  const xml = (items) => `<?xml version="1.0"?><!DOCTYPE tv SYSTEM "xmltv.dtd"><tv><channel id="npo1.NL"><display-name>NPO 1</display-name></channel><channel id="77"><display-name>Zonder id</display-name></channel><channel id="weg"/>${items.join('\n')}</tv>`;
  pages.set('/gids.xml.gz', [200, zlib.gzipSync(xml([prog('npo1.NL', t - 600, t + 600, 'Nu &amp; straks', 'Met <![CDATA[<b>tekst</b> & meer]]>'), prog('npo1.NL', t + 600, 0, 'Journaal &#233;&#x26;'), prog('npo1.NL', t + 1800, t + 2400, 'Weer'), prog('77', t + 100, t + 200, 'Op naam'), prog('onbekend', t, t + 100, 'Niet van ons'), prog('npo1.NL', t - 9000, t - 5000, 'Voorbij'), prog('npo1.NL', t + 30 * 86400, t + 30 * 86400 + 60, 'Ver weg')]))]);
  await syncSource(s.row());
  assert.equal(await syncGuide(s.id), 4); assert.equal(s.row().epg_error, null);
  const g = await guide(s.idOf('NPO 1 HD'), 10);
  assert.deepEqual(g.map((p) => [p.title, p.start - t, p.end - t]), [['Nu & straks', -600, 600], ['Journaal é&', 600, 1800], ['Weer', 1800, 2400]]);
  assert.equal(g[0].description, 'Met <b>tekst</b> & meer');
  assert.deepEqual((await guide(s.idOf('Zonder Id'))).map((p) => p.title), ['Op naam']);
  assert.deepEqual((await call(app, ann, 'GET', `/api/iptv/${s.idOf('NPO 1')}/epg`)).json().programs.length, 3);
  db.prepare('INSERT INTO record_rules (channel_id, match, created_at) VALUES (?,?,1)').run(s.idOf('NPO 1'), 'weer');
  await applyRules();
  assert.equal(db.prepare("SELECT start_at FROM recordings WHERE title = 'Weer'").get().start_at, t + 1800);
  // A broken or empty guide leaves the old one standing.
  for (const bad of [[500, ''], [200, '<html>fout</html>'], [200, zlib.gzipSync(xml([]).repeat(50)).subarray(0, 60)]]) { pages.set('/gids.xml.gz', bad); await syncGuide(s.id); assert.ok(s.row().epg_error); assert.equal((await guide(s.idOf('NPO 1'), 10)).length, 3); }
  // A new one replaces it, from the address the admin fills in.
  pages.set('/eigen.xml', [200, xml([prog('npo1.NL', t + 50, t + 90, 'Alleen dit')])]);
  assert.equal((await call(app, admin, 'PUT', `/api/admin/iptv/${s.id}`, { epgUrl: 'ftp://x' })).statusCode, 400);
  assert.equal((await call(app, admin, 'PUT', `/api/admin/iptv/${s.id}`, { epgUrl: `${base}/eigen.xml` })).json().programs, 1);
  assert.deepEqual((await guide(s.idOf('NPO 1'), 10)).map((p) => p.title), ['Alleen dit']);
  assert.equal(s.row().proxy, 0);
  // A provider cannot send this server to an address at home; the admin can.
  const elsewhere = `${base.replace('127.0.0.1', 'localhost')}/eigen.xml`;
  s.set([['NPO 1', 'NPO1.nl', 'http://p/g1.ts']], `#EXTM3U x-tvg-url="${elsewhere}"`); await call(app, admin, 'PUT', `/api/admin/iptv/${s.id}`, { epgUrl: '' });
  await syncSource(s.row(), { force: true }); assert.equal(s.row().epg_found, elsewhere);
  assert.equal(await syncGuide(s.id), 0); assert.match(s.row().epg_error, /thuisnetwerk/);
  assert.equal((await call(app, admin, 'PUT', `/api/admin/iptv/${s.id}`, { epgUrl: elsewhere })).json().programs, 1);
  // Cut anywhere, also in the middle of a letter.
  const whole = Buffer.from(xml([prog('a', t, t + 1, 'Één'), prog('b', t, t + 1, 'Twee')])), found = [];
  for await (const e of xmltvElements((async function* () { for (const x of whole) yield Buffer.from([x]); })())) found.push(e[2]);
  assert.equal(found.length, 4); assert.match(found[2], /Één/);
});
