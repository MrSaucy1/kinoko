// Metadata: .nfo files in the shapes other programs write, matching by hand,
// locked fields, and asking the sources neither too rarely nor too often.
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, mkUser, call, tmp } from './helpers.js';

const { db, now, settings } = await import('../src/db.js');
const { scanAll, scanState } = await import('../src/library.js');
const { default: metaRoutes, enrichTitle, enrichPending } = await import('../src/metadata.js');
const { default: catalogRoutes, titleDetail } = await import('../src/catalog.js');
const { parseNfo, parseEpisodeNfo } = await import('../src/nfo.js');
const app = await makeApp(metaRoutes, catalogRoutes);
const admin = mkUser('admin'), ann = mkUser();

// A film database that answers what a test tells it to.
let source = {}, asked = []; const real = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = decodeURIComponent(String(url)); if (!/strem\.io|wikidata/.test(u)) return real(url, opts);
  asked.push(u);
  if (source === null) throw new Error('weg');
  if (/wikidata/.test(u)) return new Response(JSON.stringify({ results: { bindings: [] } }));
  const m = u.match(/meta\/\w+\/(tt\d+)/);
  if (m) return new Response(JSON.stringify({ meta: source[m[1]] ? { id: m[1], imdb_id: m[1], ...source[m[1]] } : null }));
  const term = u.match(/search=(.*)\.json/)[1].toLowerCase();
  return new Response(JSON.stringify({ metas: Object.entries(source).filter(([, v]) => v.name.toLowerCase().includes(term)).map(([id, v]) => ({ id, name: v.name, releaseInfo: String(v.year || '') })) }));
};
test.after(() => { globalThis.fetch = real; return app.close(); });
const scan = async () => { for (let i = 0; i < 400 && scanState.running; i++) await new Promise((r) => setTimeout(r, 25)); await scanAll(); };
const put = (root, rel, text = `${rel}`) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const lib = (type, root) => db.prepare('INSERT INTO libraries (name, type, paths, created_at) VALUES (?,?,?,1)').run(type, type, JSON.stringify([root]));
const title = (name) => db.prepare('SELECT * FROM titles WHERE title = ?').get(name);
const clear = () => { db.prepare('DELETE FROM libraries').run(); db.prepare('DELETE FROM titles').run(); source = {}; asked = []; };

test('nfo: Kodi, Jellyfin and Radarr shapes', () => {
  const k = parseNfo(`<?xml version="1.0"?><movie><title>Amélie &#38; &quot;co&quot;</title><originaltitle>Le Fabuleux Destin</originaltitle><sorttitle>Amelie</sorttitle>
    <ratings><rating name="metacritic" max="100"><value>70</value></rating><rating default="true" max="10" name="imdb"><value>8.3</value><votes>12</votes></rating></ratings>
    <plot><![CDATA[Tekst met <b> & zo]]></plot><runtime>122</runtime><mpaa>NL:12</mpaa><uniqueid default="true" type="tmdb">194</uniqueid><uniqueid type='imdb'>tt0211915</uniqueid>
    <genre>Comedy / Romance</genre><tag>Parijs</tag><set><name>Reeks</name><overview>x</overview></set><premiered>2001-04-25</premiered><studio>Studio A</studio>
    <trailer>plugin://plugin.video.youtube/?action=play_video&amp;videoid=HUECWi5pX7o</trailer><actor><name>Iemand</name><role>Rol</role><thumb>/lokaal/x.jpg</thumb></actor></movie>`);
  assert.deepEqual(k, { imdb_id: 'tt0211915', tmdb_id: 194, title: 'Amélie & "co"', original_title: 'Le Fabuleux Destin', sort_title: 'Amelie', overview: 'Tekst met <b> & zo', studio: 'Studio A', premiered: '2001-04-25', year: 2001,
    genres: ['Comedy', 'Romance'], tags: ['Parijs'], cast: [{ name: 'Iemand', role: 'Rol', photo: null }], rating: 8.3, runtime: 122, set: 'Reeks', trailer: 'HUECWi5pX7o', age: 12 });
  assert.deepEqual(parseNfo('https://www.themoviedb.org/movie/603-the-matrix'), { tmdb_id: 603 });
  assert.deepEqual(parseNfo('Scene info\nhttps://www.imdb.com/title/tt0133093/\n'), { imdb_id: 'tt0133093' });
  assert.equal(parseNfo('<movie><set>Oude vorm</set><rating>7,5</rating></movie>').set, 'Oude vorm');
  assert.equal(parseNfo('<movie><actor><name>A</name></actor><set><name>Reeks</name></set></movie>').title, undefined);
  assert.deepEqual(parseEpisodeNfo('<episodedetails><title>Een</title><season>1</season><episode>1</episode><aired>2020-01-02</aired></episodedetails>\n<episodedetails><title>Twee</title><season>1</season><episode>2</episode><plot>P</plot></episodedetails>'),
    [{ season: 1, episode: 1, name: 'Een', air_date: '2020-01-02' }, { season: 1, episode: 2, name: 'Twee', overview: 'P' }]);
});

test('nfo files and pictures of episodes are used, also when they arrive later', async () => {
  const root = tmp('nfo-'); put(root, 'Show/Season 1/Show S01E01-E02.mkv'); put(root, 'Show/tvshow.nfo', '<tvshow><title>De Show</title><plot>Over de show</plot></tvshow>');
  put(root, 'Show/Season 1/Show S01E01-E02-thumb.jpg'); lib('shows', root); await scan();
  let t = title('De Show'); assert.equal(t.overview, 'Over de show');
  put(root, 'Show/Season 1/Show S01E01-E02.nfo', '<episodedetails><title>Begin</title><season>1</season><episode>1</episode></episodedetails><episodedetails><title>Vervolg</title><season>1</season><episode>2</episode></episodedetails>');
  fs.writeFileSync(path.join(root, 'Show/tvshow.nfo'), '<tvshow><title>De Show</title><plot>Bijgewerkt</plot></tvshow>'); await scan();
  t = titleDetail(t.id, ann.id);
  assert.equal(t.overview, 'Bijgewerkt');
  assert.deepEqual(t.seasons[0].episodes.map((e) => [e.name, !!e.still]), [['Begin', true], ['Vervolg', false]]);
  clear();
});

test('pictures and movie.nfo in a folder full of films are not given to all of them', async () => {
  const root = tmp('plat-'); put(root, 'map/A (2001).mkv'); put(root, 'map/B (2002).mkv'); put(root, 'map/poster.jpg'); put(root, 'map/A (2001)-poster.jpg'); put(root, 'map/movie.nfo', '<movie><title>Fout</title></movie>');
  lib('movies', root); await scan();
  assert.match(title('A').poster, /A \(2001\)-poster\.jpg$/); assert.equal(title('B').poster, null);
  clear();
});

test('new episodes of a known series get their name and text', async () => {
  const videos = [1, 2].map((n) => ({ season: 1, episode: n, name: `Deel ${n}`, overview: `Tekst ${n}`, released: '2020-01-01T00:00:00Z' }));
  source = { tt1000001: { name: 'Reeks', year: 2020, videos: videos.slice(0, 1) } };
  const root = tmp('nieuw-'); put(root, 'Reeks/S01E01.mkv'); lib('shows', root); await scan();
  await new Promise((r) => setTimeout(r, 1100));   // times count in seconds
  source.tt1000001.videos = videos; put(root, 'Reeks/S01E02.mkv'); await scan();
  assert.deepEqual(titleDetail(title('Reeks').id, ann.id).seasons[0].episodes.map((e) => [e.name, e.overview]), [['Deel 1', 'Tekst 1'], ['Deel 2', 'Tekst 2']]);
  // Nothing new: nothing is asked.
  asked = []; await scan(); assert.deepEqual(asked, []);
  // An episode the source does not know yet is asked for once a day, not at every scan.
  put(root, 'Reeks/S01E03.mkv'); await scan(); asked = []; await scan(); assert.deepEqual(asked, []);
  db.prepare('UPDATE titles SET meta_at = meta_at - 90000').run(); await scan(); assert.ok(asked.length > 0);
  clear();
});

test('an unreachable source is tried again later and wipes nothing', async () => {
  const root = tmp('weg-'); put(root, 'Up (2009)/Up (2009).mkv'); put(root, 'Up (2009)/poster.jpg'); source = null;
  lib('movies', root); await scan();
  let t = title('Up'); assert.equal(t.meta_at, null); assert.match(t.poster, /poster\.jpg$/);
  asked = []; await scan(); assert.deepEqual(asked, [], 'not at every scan');
  source = { tt1049413: { name: 'Up', year: 2009, description: 'Ballonnen' } };
  db.prepare('UPDATE titles SET meta_try_at = meta_try_at - 90000').run(); await scan();
  t = title('Up'); assert.deepEqual([t.overview, t.imdb_id], ['Ballonnen', 'tt1049413']);
  source = null; await enrichTitle(t);
  assert.equal(title('Up').overview, 'Ballonnen');
  clear();
});

test('matching by hand: beats the nfo, survives a silent source, and new files follow', async () => {
  const root = tmp('hand-'); put(root, 'Vreemde Naam/Season 1/Vreemde Naam S01E01.mkv'); put(root, 'Vreemde Naam/tvshow.nfo', '<tvshow><title>Verkeerd</title><imdbid>tt9999999</imdbid></tvshow>'); lib('shows', root); await scan();
  const id = title('Verkeerd').id;
  source = { tt2000002: { name: 'Echte Serie', year: 2015, description: 'Goed' } };
  assert.equal((await call(app, ann, 'GET', `/api/admin/titles/${id}/candidates`)).statusCode, 403);
  const c = (await call(app, admin, 'GET', `/api/admin/titles/${id}/candidates?q=echte`)).json().results;
  assert.deepEqual([c[0].imdbId, c[0].year], ['tt2000002', 2015]);
  assert.equal((await call(app, admin, 'POST', `/api/admin/titles/${id}/match`, { imdb: 'onzin' })).statusCode, 400);
  source = null;
  const r = (await call(app, admin, 'POST', `/api/admin/titles/${id}/match`, { imdb: 'https://www.imdb.com/title/tt2000002/' })).json();
  assert.deepEqual([r.ok, r.pending, r.titleId], [true, true, id]); assert.match(r.message, /later/);
  source = { tt2000002: { name: 'Echte Serie', year: 2015, description: 'Goed' } };
  await scan(); assert.equal(title('Echte Serie').id, id);
  put(root, 'Vreemde Naam/Season 1/Vreemde Naam S01E02.mkv'); await scan();
  assert.equal(titleDetail(id, ann.id).seasons[0].episodes.length, 2);
  await enrichPending({ all: true }); assert.equal(title('Echte Serie').id, id, 'the nfo does not get to overrule it');
  // The same series under a second folder name: join them, and keep them joined.
  put(root, 'Andere Naam/S02E01.mkv'); await scan();
  const two = title('Andere Naam').id; assert.equal((await call(app, admin, 'POST', `/api/admin/titles/${two}/match`, { titleId: id })).json().titleId, id);
  put(root, 'Andere Naam/S02E02.mkv'); await scan();
  assert.deepEqual(titleDetail(id, ann.id).seasons.map((s) => s.episodes.length), [2, 2]);
  clear();
});

test('edited fields are locked against the next lookup', async () => {
  source = { tt3000003: { name: 'Film', year: 2001, description: 'Van de bron', genre: ['Drama'] } };
  const root = tmp('slot-'); put(root, 'Film (2001).mkv'); lib('movies', root); await scan();
  const id = title('Film').id, url = `/api/admin/titles/${id}/metadata`;
  assert.equal((await call(app, ann, 'PUT', url, { title: 'x' })).statusCode, 403);
  for (const bad of [{ title: '' }, { year: 'x' }, { genres: 'Drama' }, { locked: ['pass'] }]) assert.equal((await call(app, admin, 'PUT', url, bad)).statusCode, 400);
  assert.deepEqual((await call(app, admin, 'PUT', url, { title: 'Mijn Film', genres: ['Familie'] })).json().locked, ['title', 'genres']);
  source.tt3000003.description = 'Nieuwe tekst'; await enrichPending({ all: true });
  let d = (await call(app, admin, 'GET', url)).json();
  assert.deepEqual([d.title, d.genres, d.overview, d.locked], ['Mijn Film', ['Familie'], 'Nieuwe tekst', ['title', 'genres']]);
  await call(app, admin, 'PUT', url, { locked: [] }); await enrichPending({ all: true });
  d = (await call(app, admin, 'GET', url)).json(); assert.deepEqual([d.title, d.genres], ['Film', ['Drama']]);
  const about = (await call(app, ann, 'GET', '/api/about')).json(); assert.match(about.sources[0].text, /not endorsed or certified by TMDB/);
  assert.ok(now() && settings); clear();
});
