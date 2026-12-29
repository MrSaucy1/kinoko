// Reading .nfo files as Kodi, Jellyfin, Emby, Radarr, Sonarr and tinyMediaManager
// write them, and the pictures that lie next to a film or series. No XML parser:
// real-world .nfo files are too often not quite XML.
import fs from 'node:fs';
import path from 'node:path';
import { normalizeAge } from './ratings.js';
import { decodeText } from './languages.js';

const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => {
  const cdata = [];
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, t) => { cdata.push(t); return `\u0001${cdata.length - 1}\u0001`; })
    .replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (m, hex, dec, name) => { const n = hex ? parseInt(hex, 16) : Number(dec); return name ? ENTITY[name.toLowerCase()] ?? m : (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''); })
    .replace(/\u0001(\d+)\u0001/g, (_, i) => cdata[Number(i)]).trim();
};
const blocks = (xml, name) => [...xml.matchAll(new RegExp(`<${name}(\\s[^>]*)?>([\\s\\S]*?)</${name}\\s*>`, 'gi'))].map((m) => ({ attrs: m[1] || '', body: m[2] }));
const tags = (xml, name) => blocks(xml, name).map((b) => decode(b.body)).filter(Boolean);
const tag = (xml, name) => tags(xml, name)[0] || '';
const attr = (attrs, name) => (attrs.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i')) || [])[1] || '';
const isDate = (s) => (/^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '');

function readIds(xml, flat, url) {
  const out = {};
  const uids = blocks(xml, 'uniqueid').map((b) => [attr(b.attrs, 'type').toLowerCase(), decode(b.body)]);
  const uid = (type, re) => (uids.find(([t, v]) => t === type && re.test(v)) || [])[1];
  const imdb = uid('imdb', /^tt\d{6,}$/) || [tag(flat, 'imdbid'), tag(flat, 'imdb_id'), tag(flat, 'imdb'), tag(flat, 'id')].find((v) => /^tt\d{6,}$/.test(v)) || (url.match(/imdb\.com\/title\/(tt\d{6,})/i) || [])[1];
  if (imdb) out.imdb_id = imdb;
  const tmdb = uid('tmdb', /^\d+$/) || [tag(flat, 'tmdbid'), tag(flat, 'tmdb')].find((v) => /^\d+$/.test(v)) || (url.match(/themoviedb\.org\/(?:movie|tv)\/(\d+)/i) || [])[1];
  if (tmdb && Number(tmdb)) out.tmdb_id = Number(tmdb);
  return out;
}
function readRating(xml, flat) {
  const list = blocks(xml, 'rating').map((b) => ({ v: Number(tag(b.body, 'value') || decode(b.body.replace(/<[\s\S]*$/, ''))), max: Number(attr(b.attrs, 'max')) || 10, def: /^true$/i.test(attr(b.attrs, 'default')), imdb: /imdb|themoviedb|tmdb/i.test(attr(b.attrs, 'name')) }))
    .filter((r) => r.v > 0).map((r) => ({ ...r, v: (r.v * 10) / r.max })).filter((r) => r.v <= 10);
  const best = list.find((r) => r.def) || list.find((r) => r.imdb) || list[0];
  const v = best ? best.v : Number(tag(flat, 'rating').replace(',', '.'));
  return v > 0 && v <= 10 ? Math.round(v * 10) / 10 : null;
}

/** One film, series or episode. Fields that are not in the file are left out. */
export function parseNfo(source) {
  const xml = String(source).replace(/<!--[\s\S]*?-->/g, '');
  // Names and years inside these belong to somebody or something else.
  const flat = xml.replace(/<(actor|set|fileinfo|ratings|art|episodeguide|seasons|producer|resume)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi, '').replace(/<(?:thumb|fanart)[\s\S]*?<\/(?:thumb|fanart)\s*>/gi, '');
  const out = readIds(xml, flat, xml);
  const text = (key, ...names) => { for (const n of names) { const v = tag(flat, n); if (v) { out[key] = v; return; } } };
  text('title', 'title', 'localtitle'); text('original_title', 'originaltitle'); text('sort_title', 'sorttitle');
  text('overview', 'plot', 'outline'); text('tagline', 'tagline'); text('studio', 'studio', 'network');
  const premiered = isDate(tag(flat, 'premiered')) || isDate(tag(flat, 'releasedate')) || isDate(tag(flat, 'aired')); if (premiered) out.premiered = premiered;
  const year = Number(tag(flat, 'year')) || Number((premiered || '').slice(0, 4)); if (year >= 1880 && year < 2200) out.year = year;
  // "Drama / Thriller" in one tag is as common as one tag each.
  const list = (name) => [...new Set(tags(flat, name).flatMap((g) => g.split(/\s*[/|]\s*/)).filter(Boolean))];
  const genres = list('genre'); if (genres.length) out.genres = genres;
  const labels = list('tag'); if (labels.length) out.tags = labels.slice(0, 50);
  const cast = blocks(xml, 'actor').map((a) => ({ name: tag(a.body, 'name'), role: tag(a.body, 'role'), photo: tag(a.body, 'thumb') || null })).filter((c) => c.name);
  if (cast.length) out.cast = cast.map((c) => ({ ...c, photo: /^https?:\/\//.test(c.photo || '') ? c.photo : null }));
  const directors = tags(flat, 'director'); if (directors.length) out.directors = [...new Set(directors)];
  const rating = readRating(xml, flat); if (rating) out.rating = rating;
  const runtime = parseInt(tag(flat, 'runtime'), 10); if (runtime > 0 && runtime < 1500) out.runtime = runtime;
  const set = blocks(xml, 'set')[0]; if (set) { const name = tag(set.body, 'name') || (/</.test(set.body) ? '' : decode(set.body)); if (name) out.set = name; }
  const trailer = tag(flat, 'trailer').match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/)|youtu\.be\/|video_?id=)([\w-]{11})/i); if (trailer) out.trailer = trailer[1];
  // Written by Kinoko's own archiver: this is not a film to look up in a film database.
  if (/<kinoko>\s*local\s*<\/kinoko>/i.test(xml)) out.localOnly = true;
  // <lockdata>: Jellyfin's "do not touch".
  if (/^true$/i.test(tag(flat, 'lockdata'))) out.locked = true;
  // <mpaa> is free text in practice: "Rated PG-13", "NL:12", "FSK 16" or several joined with " / ".
  for (const cert of [tag(flat, 'mpaa'), tag(flat, 'certification')].join(' / ').split(/\s*[/,;|]\s*/)) { const age = normalizeAge(cert); if (age !== null) { out.age = age; break; } }
  return out;
}

/** The <episodedetails> of a file: one for each episode it describes. */
export function parseEpisodeNfo(source) {
  const list = blocks(String(source), 'episodedetails');
  return list.map(({ body }) => {
    const p = parseNfo(body), out = {};
    for (const [k, tagName] of [['season', 'season'], ['episode', 'episode']]) { const v = tag(body, tagName); if (/^\d+$/.test(v)) out[k] = Number(v); }
    if (p.title) out.name = p.title;
    if (p.overview) out.overview = p.overview;
    if (p.premiered) out.air_date = p.premiered;
    return out;
  });
}

/** Reads and parses an .nfo; null when there is none (or it is a scene info file with nothing to read). */
export async function readNfo(file, parse = parseNfo) {
  let buf; try { if ((await fs.promises.stat(file)).size > 2_000_000) return null; buf = await fs.promises.readFile(file); } catch { return null; }
  const out = parse(decodeText(buf));
  return Object.keys(out).length ? out : null;
}

const PIC = ['.jpg', '.jpeg', '.png', '.webp'];
/** The first of these names (without extension) that exists as a picture. `names` is the folder's listing. */
export function pictureIn(dir, names, wanted) {
  const have = new Map(names.map((n) => [n.toLowerCase(), n]));
  for (const w of wanted) for (const ext of PIC) { const n = have.get((w + ext).toLowerCase()); if (n) return `file:${path.join(dir, n)}`; }
  return null;
}
