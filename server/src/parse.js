// Turns a file path into "which movie / which episode(s) of which show".
//
// Pure functions: nothing here touches the disk or the database, so every
// naming habit we know of is a line in test/parse.test.js. When a change here
// alters what an existing file resolves to, raise PARSE_VERSION: the next scan
// then looks at every known file again and moves viewing progress along.
import path from 'node:path';

export const PARSE_VERSION = 2;

export const VIDEO_EXT = new Set(['.mkv', '.mp4', '.m4v', '.avi', '.mov', '.webm', '.ts', '.m2ts', '.wmv', '.flv', '.mpg', '.mpeg', '.ogm', '.ogv', '.divx', '.3gp', '.asf', '.mts']);

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------
// Words that only ever describe the file. Everything from the first one on is dropped.
const STRONG = String.raw`\d{3,4}[pi](?:\d{2})?|uhd|hdr10\+?|hdr|dovi|dolby[ -]?vision|bluray|blu-ray|bdrip|brrip|bdremux|bdmux|dvd-?rip|dvdscr|web-?dl|web-?rip|web-?mux|hdtv|pdtv|dsr(?:ip)?|tvrip|satrip|hdrip|hdcam|telesync|remux|x26[456]|h\.?[ ]?26[456]|hevc|avc|av1|xvid|divx|vp9|mpeg-?[24]|e?-?aac(?:2\.0)?|e?-?ac-?3|dts(?:-?(?:hd|x|es))?(?:[ -]?ma)?|truehd|atmos|dd[p+]?[ ]?[257][. ][01]|flac(?:2\.0)?|10-?bits?|8-?bits?|hi10p?|h-?sbs|half-?sbs|h-?ou|amzn|dsnp|hmax|atvp|nlsubs?|vostfr|nl[ ]?subbed`;
// Words that can also be (part of) a title: "Dual", "Multi", "Proper Binge", "Going Dutch".
// They count only when what follows is technical too, or as an upper-case tail ("Film NL").
const WEAK = String.raw`4k|8k|dv|web|dvd(?:5|9)?|bd|cam|ts|sdr|nf|hulu|max|proper|repack|rerip|real|internal|limited|dual[ -]?audio|multi[ -]?subs?|multi|dual|dubbed|subbed|dub|subs?|nl|dutch|english|eng|german|french|truefrench|spanish|italian|ita|jpn|japanese|flemish|audio|opus|mp3|complete|hybrid|open[ ]?matte|3d|sbs|hou|tv|hq|hd|sd|rip|extended|unrated|uncut|remastered|imax|theatrical|uncensored|festival|retail|[2571][. ][01]`;
const strongRe = new RegExp(`(?<![\\p{L}\\p{N}])(?:${STRONG})(?![\\p{L}\\p{N}])`, 'giu');
const weakRe = new RegExp(`^(?:${WEAK})(?![\\p{L}\\p{N}])`, 'iu');
const weakAnywhere = new RegExp(`(?<![\\p{L}\\p{N}])(?:${WEAK})(?![\\p{L}\\p{N}])`, 'giu');
const strongAt = (s) => s.search(strongRe);   // search() ignores lastIndex, unlike test()

const EDITIONS = [
  [/\bdirector['’]?s?[ .-]*cut\b/i, "Director's Cut"], [/\bfinal[ .-]*cut\b/i, 'Final Cut'], [/\bultimate[ .-]*(?:cut|edition)\b/i, 'Ultimate Edition'],
  [/\bspecial[ .-]*edition\b/i, 'Special Edition'], [/\bcollector['’]?s[ .-]*edition\b/i, "Collector's Edition"], [/\bextended(?:[ .-]*(?:cut|edition|version))?\b/i, 'Extended'], [/\btheatrical(?:[ .-]*(?:cut|edition|version))?\b/i, 'Theatrical'],
  [/\bunrated(?:[ .-]*(?:cut|edition|version))?\b/i, 'Unrated'], [/\buncut\b/i, 'Uncut'], [/\bredux\b/i, 'Redux'], [/\bcriterion\b/i, 'Criterion'], [/\bblack[ .-]*(?:and|&)[ .-]*(?:white|chrome)\b/i, 'Black & White'],
  [/\b(?:\d{1,3}(?:st|nd|rd|th)[ .-]*)?anniversary(?:[ .-]*edition)?\b/i, 'Anniversary Edition'], [/\bimax(?:[ .-]*edition)?\b/i, 'IMAX'], [/\b(?:4k[ .-]*)?remaster(?:ed)?\b/i, 'Remastered'],
];

// "Season" and "episode" in the languages people name folders in.
const SEASON_WORD = String.raw`season|seizoen|series|serie|staffel|saison|temporada|temporad[aă]|stagione|säsong|sasong|sesong|sæson|saeson|kausi|sezon(?:ul|a|as|s)?|sezonas|sezóna|sezona|evad|évad|seria|þáttaröð|mùa|musim|сезон|σεζόν|σεζον|κύκλος|עונה|الموسم|موسم|فصل|सीज़न|सीजन|ฤดูกาล|ซีซั่น|시즌|シーズン`.normalize('NFC');
const EPISODE_WORD = String.raw`episodes?|epis[oó]dio|[ée]pisode|eps?|e|aflevering|afl|folge|cap[ií]tulo|cap|avsnitt|avsn|afsnit|jakso|odcinek|odc|b[oö]l[uü]m|серия|серія|эпизод|епізод|d[ií]l|epizoda|epizod|rész|resz|tập|επεισόδιο|פרק|الحلقة|حلقة|एपिसोड|ตอนที่|ตอน|エピソード|에피소드`.normalize('NFC');
const NB = '(?<![\\p{L}\\p{N}])', NA = '(?![\\p{L}\\p{N}])', SEP = '[ ._-]*';
const SEASON_DIR = new RegExp(`^(?:(?:${SEASON_WORD}|s|t)${SEP}(\\d{1,4})|(\\d{1,2})(?:st|nd|rd|th|e|de|ste|er|[ºª.])?${SEP}(?:${SEASON_WORD})|第?${SEP}(\\d{1,2})${SEP}[季期]|(\\d{1,2})기)(?:${NA}.*)?$`, 'iu');
const SPECIALS_DIR = /^(?:specials?|speciale[ns]?|sp[ée]cia(?:l|ux)|especiales?|especiais|speciali|spezial(?:s|folgen)?|specialavsnitt|spesial(?:er)?|specialafsnit|erikoisjaksot|(?:odcinki )?specjalne|özel bölümler|спец(?:иальные)?(?: ?выпуски)?|特別編?|特典|番外編?|スペシャル|스페셜|ovas?|oad|ona)$/iu;
/** Is this folder a season-0 folder? In a series library its files are episodes, not bonus material. */
export const isSpecialsDir = (name) => SPECIALS_DIR.test(String(name).normalize('NFC').replace(/[._]/g, ' ').trim());
// "Show S02", "Show.S02.1080p-GRP", "Show Season 2", "Show (2019) Seizoen 1-3 compleet".
const SEASON_TAIL = new RegExp(`^(.*?[\\p{L}\\p{N})\\]!?.])[ ._-]+\\(?(?:s(\\d{1,2})|(?:${SEASON_WORD.replace('|serie|', '|')})${SEP}(\\d{1,2})|(\\d{1,2})(?:st|nd|rd|th) season)(${SEP}(?:[-–&+]|to|tm)${SEP}s?\\d{1,2})?${NA}`, 'iu');

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------
const plausible = (y) => y >= 1900 && y <= new Date().getFullYear() + 1;
const wordy = (s) => /[\p{L}\p{N}]/u.test(s);

/** Reads and removes ids: {tmdb-603}, [imdbid-tt0133093], [tvdbid=1234], {imdb-tt…}, [tt0133093]. */
export function takeIds(raw) {
  const ids = {};
  const text = String(raw).replace(/[[{(]\s*(imdb|tmdb|tvdb|anidb|anilist|tvmaze)(?:[ _-]?id)?\s*[-=:_ ]\s*(tt\d+|\d+)\s*[\]})]/gi, (_, src, v) => {
    const k = src.toLowerCase();
    if (k === 'imdb') { if (/^tt\d{6,}$/i.test(v)) ids.imdb_id = v.toLowerCase(); } else if (/^\d+$/.test(v) && (k === 'tmdb' || k === 'tvdb')) ids[`${k}_id`] = Number(v);
    return ' ';
  }).replace(/[[{(]\s*(tt\d{7,9})\s*[\]})]/gi, (_, v) => { ids.imdb_id ||= v.toLowerCase(); return ' '; });
  return { text, ids };
}

/** Plex' {edition-…} tag. */
function takeEdition(raw) {
  let edition = '';
  const text = String(raw).replace(/[{[]\s*edition[-= ]([^}\]]+)[}\]]/gi, (_, e) => { edition ||= e.trim(); return ' '; });
  return { text, edition };
}
/** A known edition name. Only call this on what comes after the title. */
function editionIn(tail) { const t = tail.replace(/[._]/g, ' '); for (const [re, name] of EDITIONS) if (re.test(t)) return name; return ''; }

/** Dots and underscores that stand for spaces become spaces; "Mr. Robot" and "S.H.I.E.L.D." keep theirs. */
function spaced(raw) {
  const keep = [];
  // Three or more single capitals in a row are an acronym.
  let s = String(raw).normalize('NFC').replace(/_/g, ' ').replace(/(?<![\p{L}\p{N}])(?:\p{Lu}\.){3,}/gu, (m) => { keep.push(m); return `\u0001${keep.length - 1}\u0001 `; });
  if (/\p{L}.* .*\p{L}/u.test(s)) s = s.replace(/(?<!\d)\.(?=[\p{L}\p{N}])|\.(?=\p{L})/gu, ' ');
  else s = s.replace(/\./g, ' ');
  return s.replace(/\u0001(\d+)\u0001/g, (_, i) => keep[Number(i)]).replace(/\s{2,}/g, ' ').trim();
}

/** Cuts `s` where the technical part starts. Without `allowEmpty` something always remains. */
function cutJunk(s, { allowEmpty = false } = {}) {
  let cut = s.length;
  const strong = [...s.matchAll(strongRe)].find((m) => allowEmpty || wordy(s.slice(0, m.index)));
  if (strong) cut = strong.index;
  // Walk back over weak words that lead straight into the technical part (or, in capitals, into the end).
  for (let moved = true; moved;) {
    moved = false;
    for (const m of s.slice(0, cut).matchAll(weakAnywhere)) {
      if (!allowEmpty && !wordy(s.slice(0, m.index))) continue;
      if (wordy(s.slice(m.index + m[0].length, cut))) continue;
      const bracketed = /[[(]\s*$/.test(s.slice(0, m.index));
      const shouted = m[0] === m[0].toUpperCase() && /^(?:NL|PROPER|REPACK|RERIP|MULTI|DUAL|DUBBED|SUBBED|SUBS?|INTERNAL|EXTENDED|UNRATED|UNCUT|REMASTERED|IMAX|HD|SD)$/.test(m[0]) && s !== s.toUpperCase();
      if (cut < s.length || bracketed || shouted) { cut = m.index; moved = true; break; }
    }
  }
  return s.slice(0, cut);
}
const trimEnds = (s) => s.replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, ' ').replace(/^[\s\-–—:,.|]+(?=.*[\p{L}\p{N}])/u, '').replace(/[\s\-–—,|[({]+$/g, '').replace(/\s{2,}/g, ' ').trim();

/** Release groups in front: "[SubsPlease] Title". "[REC]" on its own is a title. */
function dropGroups(raw) {
  let t = String(raw);
  for (let m; (m = t.match(/^\s*(?:\[[^\]]*\]|【[^】]*】)[\s._-]*/));) {
    const rest = t.slice(m[0].length);
    if (!/\p{L}{2}|\d{2}|\p{Lo}/u.test(rest.replace(/[[(].*$/, ''))) break;
    t = rest;
  }
  return t;
}

/** A name without technical words, groups and brackets. Never empty when `raw` holds a letter or digit. */
export function cleanTitle(raw) {
  const once = trimEnds(cutJunk(spaced(dropGroups(raw).replace(/\[[^\]]*\]/g, ' '))));
  if (/\p{L}|\d/u.test(once)) return once;
  const inner = trimEnds(spaced(String(raw).replace(/[[\]{}]/g, ' ')));
  return wordy(inner) ? inner : '';
}

/** What follows a year: does it look like the end of the title (nothing, brackets, technical words, an edition)? */
function endsTitle(rest) {
  const w = rest.replace(/[._]/g, ' ').trim();
  if (!w || /^[-–—[({,]/.test(w)) return true;
  return strongAt(w) === 0 || weakRe.test(w) || EDITIONS.some(([re]) => w.search(re) === 0);
}

/** Splits "Some Title (2019) …" / "Some.Title.2019.1080p" into title, year and what follows. `sure`: the year stood in brackets. */
export function splitName(raw) {
  const s = String(raw);
  // "(1995) Heat": year first.
  const lead = s.match(/^\s*[([]((?:19|20)\d{2})[)\]][\s._-]+(?=.*\p{L})(.+)$/u);
  if (lead && plausible(Number(lead[1]))) { const rest = splitName(lead[2]); return { title: rest.title, year: Number(lead[1]), sure: true, tail: rest.tail }; }
  for (const m of s.matchAll(/[\s._-]*[([]((?:19|20)\d{2})(?:-\d{2}-\d{2})?[)\]]/g)) {
    const title = m.index > 0 && plausible(Number(m[1])) ? cleanTitle(s.slice(0, m.index)) : '';
    if (title) return { title, year: Number(m[1]), sure: true, tail: s.slice(m.index + m[0].length) };
  }
  const years = [...s.matchAll(/(?<![\p{L}\p{N}([])((?:19|20)\d{2})(?![\p{L}\p{N})\]])/gu)]
    .filter((m) => plausible(Number(m[1])) && wordy(s.slice(0, m.index).replace(/\[[^\]]*\]/g, '')) && !/\d[-–]$/.test(s.slice(0, m.index)));
  // The first year followed by the end or by technical words; not "1984" in "Wonder Woman 1984 2020".
  const pick = years.find((m) => { const rest = s.slice(m.index + 4); return endsTitle(rest); });
  if (pick) { const title = cleanTitle(s.slice(0, pick.index)); if (title) return { title, year: Number(pick[1]), sure: false, tail: s.slice(pick.index + 4) }; }
  return { title: cleanTitle(s), year: null, sure: false, tail: null };
}
export function splitYear(raw) { const { title, year } = splitName(takeIds(raw).text); return { title, year }; }

// ---------------------------------------------------------------------------
// Movies
// ---------------------------------------------------------------------------
const PART = /[\s._-]*[([]?(?<![\p{L}\p{N}])(cd|dvd|disc|disk|pt|part|deel)[\s._-]*(\d|[a-d])[)\]]?$/iu;
const PART_DIR = /^(?:cd|dvd|disc|disk|part)[\s._-]*(\d)$/i;
// Names that say nothing: ripped discs and default file names.
const NAMELESS = /^(?:movie|film|video|main|feature|file|title[\s._-]*t?\d*|t\d{2}|\d{5}|vts[\s._-]*\d+.*|track[\s._-]*\d*|index|untitled)$/i;

function partOf(stem) {
  const m = stem.match(PART);
  if (!m || !wordy(stem.slice(0, m.index))) return { stem, part: 0 };
  const before = stem.slice(0, m.index);
  // "Dune Part 2" is a film of its own; "Film (2001) - part2" and "Film-part2" are halves.
  if (/^(?:part|deel|pt)$/i.test(m[1]) && !/(?:19|20)\d{2}[)\]]?/.test(before) && !/^-/.test(m[0])) return { stem, part: 0 };
  const n = m[2].toLowerCase();
  return { stem: before, part: /\d/.test(n) ? Number(n) : n.charCodeAt(0) - 96 };
}

/** Returns { title, year } plus, when present: imdb_id, tmdb_id, tvdb_id, edition, part. `root` is the library folder. */
export function parseMovie(filePath, root = null) {
  const stem = path.basename(filePath, path.extname(filePath));
  let dirPath = path.dirname(filePath), dirPart = 0;
  const atRoot = (d) => (root !== null && path.resolve(d) === path.resolve(root)) || path.dirname(d) === d;
  while (!atRoot(dirPath)) {
    const name = path.basename(dirPath), pd = name.match(PART_DIR);
    if (pd) dirPart = Number(pd[1]); else if (!/^(?:bdmv|stream|video_ts)$/i.test(name)) break;
    dirPath = path.dirname(dirPath);
  }
  const dir = atRoot(dirPath) ? '' : path.basename(dirPath);

  const d = takeEdition(dir), di = takeIds(d.text), f = takeEdition(stem), fi = takeIds(f.text);
  const p = partOf(fi.text.trim());
  const file = splitName(p.stem), folder = splitName(di.text);
  const same = !!file.title && normKey(file.title) === normKey(folder.title);
  const nameless = !file.title || NAMELESS.test(file.title);
  // A folder names the film when it carries a year in brackets, an id, or is a release name. "Films 2023" is just a folder.
  const folderNames = !!folder.title && (folder.sure || Object.keys(di.ids).length > 0 || (folder.year !== null && strongAt(folder.tail.replace(/[._]/g, ' ')) >= 0));
  // "Films (2023)/Barbie (2023).mkv", "Best of 2019 (2019)/Other (2003).mkv": the file is complete by itself.
  const fileKnows = !nameless && !same && file.year !== null && (file.sure || (folder.year !== null && Math.abs(file.year - folder.year) > 1)) && !Object.keys(di.ids).length;
  const useFolder = !!folder.title && ((folderNames && !fileKnows) || nameless);
  const use = useFolder ? folder : file;

  const out = { title: use.title, year: use.year ?? (same || useFolder ? file.year ?? folder.year : null) ?? null };
  Object.assign(out, useFolder || same ? di.ids : {}, fi.ids);
  // Without a year only a clearly technical name says where the title stops.
  const fileTail = file.tail ?? (file.title && strongAt(p.stem.replace(/[._]/g, ' ')) >= 0 ? p.stem.slice(file.title.length) : '');
  const edition = f.edition || d.edition || editionIn(fileTail) || (useFolder && folder.tail ? editionIn(folder.tail) : '');
  if (edition) out.edition = edition;
  if (p.part || dirPart) out.part = p.part || dirPart;
  return out;
}

// ---------------------------------------------------------------------------
// Episodes
// ---------------------------------------------------------------------------
const MORE = String.raw`((?:[ ._]*[-–+&,]?[ ._]*(?:s\d{1,4}[ ._-]*)?(?:ep?|x)[ ._]*\d{1,4}(?!\d|[pi]\b))*(?:[-–]\d{1,4}(?![\dpi]|[ ._-]?bit))*)`;
const SXXEYY = new RegExp(`(?<![\\p{Ll}\\p{N}])s(\\d{1,4})[ ._-]*(?:x[ ._-]*)?ep?[ ._-]*(\\d{1,4})(?!\\d)${MORE}`, 'iu');
const NXNN = /(?<![\p{L}\p{N}])(\d{1,2})x(\d{1,4})(?!\d)((?:[ ._]*[-–+&]?[ ._]*(?:\d{1,2})?x\d{2,3}(?!\d))*(?:-\d{2,3}(?![\dpi]))?)/iu;
const WORDS = new RegExp(`${NB}(?:${SEASON_WORD})[ ._-]*(\\d{1,4})[ ._,-]*(?:${EPISODE_WORD})[ ._-]*(\\d{1,4})(?!\\d)${MORE}`, 'iu');
const ORDINAL = new RegExp(`${NB}(\\d{1,2})[.ºªe]?[ ._-]*(?:${SEASON_WORD})[ ._,-]+(\\d{1,4})[.ºªe]?[ ._-]*(?:${EPISODE_WORD})${NA}`, 'iu');
const CJK = /第?\s*(\d{1,2})\s*(?:季|期|기|시즌)[\s._-]*第?\s*(\d{1,4})\s*(?:集|話|话|화|회)/u;
const CJK_EP = /第\s*(\d{1,4})\s*(?:集|話|话|回|화|회)|(?<!\d)(\d{1,4})\s*(?:話|话|集|화|회)(?!\p{L})/u;
const DATE_YMD = /(?<!\d)((?:19|20)\d{2})[-._ ](\d{2})[-._ ](\d{2})(?!\d)/, DATE_DMY = /(?<!\d)(\d{2})[-._ ](\d{2})[-._ ]((?:19|20)\d{2})(?!\d)/, DATE_FLAT = /(?<!\d)((?:19|20)\d{2})([01]\d)([0-3]\d)(?!\d)/;
const EP_ONLY = new RegExp(`(?:^|[ ._\\-[(#])(?:${EPISODE_WORD}|#)[ ._-]*(\\d{1,4})(?:v\\d)?(?!\\d|[pi]\\b)(?:[-–](?:ep?)?(\\d{1,4})(?![\\dpi]))?`, 'iu');
const PART_ONLY = /(?:^|[ ._-])(?:part|pt|deel|teil|partie|parte)[ ._-]*(\d{1,2})(?!\d)|(?<!\d)(\d{1,2})[ ._]*(?:of|van|von)[ ._]*(\d{1,2})(?!\d)/i;
const DASHED = /(?:^|\s)[-–]\s*(\d{1,4})(?:v\d)?(?:\s*[-–~]\s*(\d{1,4})(?!\d))?(?=\s*(?:$|[[(]|[-–]\s|\s))/;

const validDate = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return plausible(y) && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
function findDate(s) {
  const hit = (m, y, mo, d) => ({ y, m: mo, d, index: m.index, length: m[0].length });
  let m = s.match(DATE_YMD);
  if (m && validDate(+m[1], +m[2], +m[3])) return hit(m, +m[1], +m[2], +m[3]);
  m = s.match(DATE_DMY);   // day first; month first only when it cannot be anything else
  if (m && validDate(+m[3], +m[2], +m[1])) return hit(m, +m[3], +m[2], +m[1]);
  if (m && validDate(+m[3], +m[1], +m[2])) return hit(m, +m[3], +m[1], +m[2]);
  m = s.match(DATE_FLAT);
  return m && validDate(+m[1], +m[2], +m[3]) ? hit(m, +m[1], +m[2], +m[3]) : null;
}
/** "-E04", "E03E04", "-05" after episode `first` → the full list. A dash is a range, anything else a list. */
function moreEpisodes(first, text) {
  const eps = [first];
  for (const m of String(text || '').matchAll(/([-–])?[ ._]*(?:s\d{1,4}[ ._-]*|\d{1,2}(?=x))?(?:ep?|x)?[ ._]*(\d{1,4})/gi)) {
    const n = Number(m[2]), last = eps[eps.length - 1];
    if (n <= last || n - last > 60) continue;
    if (m[1]) for (let i = last + 1; i <= n; i++) eps.push(i); else eps.push(n);
  }
  return eps;
}

function pickName(s) { const n = splitName(s); return { title: n.title, year: n.year, yearSure: n.sure }; }
/** What a folder name says: title, year, season and ids — any of them may be missing. */
function readDir(name) {
  const { text, ids } = takeIds(name), t = text.normalize('NFC').trim(), plain = spaced(t);
  if (isSpecialsDir(plain)) return { season: 0, ids };
  const sd = plain.match(SEASON_DIR);
  if (sd) return { season: Number(sd[1] ?? sd[2] ?? sd[3] ?? sd[4]), ids };
  const ep = t.match(SXXEYY);
  if (ep && wordy(t.slice(0, ep.index))) return { ...pickName(t.slice(0, ep.index)), ids };
  const tail = t.match(SEASON_TAIL);
  if (tail && cleanTitle(tail[1])) return { ...pickName(tail[1]), season: tail[5] ? undefined : Number(tail[2] ?? tail[3] ?? tail[4]), ids };
  return { ...pickName(t), ids };
}

/** Finds season and episode numbers in a file name. `season`: what the folders say (undefined when they don't). */
function findNumbers(base, season, showTitle, inShowDir) {
  const hit = (m, s, episodes, extra) => ({ season: s, episodes, index: m.index, length: m[0].length, ...extra });
  let m = base.match(SXXEYY) || base.match(WORDS);
  if (m) return hit(m, +m[1], moreEpisodes(+m[2], m[3]));
  m = base.match(CJK) || base.match(ORDINAL);
  if (m) return hit(m, +m[1], [+m[2]]);
  m = base.match(NXNN);
  if (m && !/^(?:16x9|4x3|21x9)$/i.test(m[0].trim())) return hit(m, +m[1], moreEpisodes(+m[2], m[3]));
  const date = findDate(base);
  if (date) return { season: date.y, episodes: [date.m * 100 + date.d], airDate: `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}`, index: date.index, length: date.length };
  m = base.match(/(?<![\p{L}\p{N}])(?:sp|special|ova|oad)[ ._-]*(\d{1,3})(?!\d)/iu);   // "OVA 1", "SP01"
  if (m) return hit(m, 0, [+m[1]]);

  // From here on the number stands alone (anime, mini-series, "05 - Name" in a season folder). Brackets,
  // technical words and the show's own name ("86", "24", "Mob Psycho 100") are blanked, keeping positions.
  const blank = (x) => ' '.repeat(x.length);
  let s = base.replace(/\[[^\]]*\]|【[^】]*】/g, (x) => (/^\[\s*(?:e|ep)?\s*\d{1,3}(?:v\d)?\s*\]$/i.test(x) ? ` ${x.slice(1, -1)} ` : blank(x)))
    .replace(/\((?:19|20)\d{2}\)/g, blank).replace(/_/g, ' ').replace(strongRe, blank).replace(/(?<![\d.])[257]\.[01](?![\d.])/g, blank);
  const group = /^\s*\[/.test(base);
  if (showTitle) {
    const words = showTitle.normalize('NFC').split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
    const own = words.length && s.match(new RegExp(`^[^\\p{L}\\p{N}]*${words.join('[^\\p{L}\\p{N}]*')}(?![\\p{L}\\p{N}])`, 'iu'));
    if (own && /\d/.test(s.slice(own[0].length))) s = blank(own[0]) + s.slice(own[0].length);
  }
  let seasonHere = season;   // "[Group] Title S2 - 05"
  const st = s.match(/(?<![\p{L}\p{N}])s(\d{1,2})(?![\p{L}\p{N}])|(?<!\d)(\d)(?:st|nd|rd|th) season/iu);
  if (st) { seasonHere = +(st[1] ?? st[2]); s = s.slice(0, st.index) + blank(st[0]) + s.slice(st.index + st[0].length); }
  const at = (mm, n, last) => {
    const index = st ? Math.min(st.index, mm.index) : mm.index;
    return { season: seasonHere ?? 1, episodes: last ? moreEpisodes(+n, `-${last}`) : [+n], index, length: mm.index + mm[0].length - index };
  };
  const okNum = (n) => !(n.length === 4 && plausible(+n) && !group);
  m = s.match(CJK_EP); if (m) return at(m, m[1] ?? m[2]);
  m = s.match(EP_ONLY); if (m && okNum(m[1])) return at(m, m[1], m[2]);
  m = s.match(DASHED); if (m && okNum(m[1])) return at(m, m[1], m[2]);
  m = s.match(PART_ONLY); if (m) return at(m, m[1] ?? m[2]);
  if (inShowDir) { m = s.match(/^\s*(\d{1,4})(?:v\d)?(?=[ ._-]|$)/); if (m && okNum(m[1])) return at(m, m[1]); }
  // A last number at the end: "Show Name 05", "Show.Name.05.720p".
  m = s.replace(/[\s._-]+$/, '').match(/[ ._-](\d{1,4})(?:v\d)?$/); if (m && okNum(m[1])) return at(m, m[1]);
  m = s.match(/[ ._-](\d{2,3})(?=[ ._-])/); return m ? at(m, m[1]) : null;
}

/**
 * Returns { title, year, season, episode, name } plus, when present: episodes
 * (more than one in this file), airDate, yearSure and the show's imdb_id,
 * tmdb_id, tvdb_id. Null when no episode number can be found.
 * Episodes named by date get the year as season and MMDD as number.
 */
export function parseEpisode(filePath, libraryRoot) {
  const base = takeIds(path.basename(filePath, path.extname(filePath))).text.normalize('NFC').trim();
  const dirs = path.relative(libraryRoot, filePath).split(path.sep).slice(0, -1).map(readDir);

  // Season: the folder closest to the file that names one.
  let season; for (let i = dirs.length - 1; i >= 0 && season === undefined; i--) season = dirs[i].season;
  const firstSeason = dirs.findIndex((d) => d.season !== undefined && !d.title);

  // The show's folder: right above the season folder; otherwise the one the file name starts with; otherwise the top one.
  let show = null;
  if (firstSeason > 0) show = dirs[firstSeason - 1];
  else if (firstSeason < 0 && dirs.length) {
    const own = normKey(cleanTitle(base)), named = dirs.filter((d) => d.title);
    show = (named.length > 1 && [...named].reverse().find((d) => { const k = normKey(d.title); return own === k || own.startsWith(`${k} `); })) || named[0] || null;
  }
  const nums = findNumbers(base, season, show && show.title, dirs.length > 0);
  if (!nums) return null;
  if (!show || !show.title) {
    // No folder to go by: what stands before the number, else the library folder itself ("/tv/Dark" as a library).
    const prefix = readDir(base.slice(0, nums.index).trim() || ' ');
    show = prefix.title ? { ...prefix, ids: {} } : firstSeason === 0 ? readDir(path.basename(libraryRoot)) : null;
    if (!show || !show.title) return null;
  }
  const rest = base.slice(nums.index + nums.length).replace(/^v\d(?!\w)/i, '').replace(/\[[^\]]*\]/g, ' ').replace(/^[\s._\-–—\])]+/, '');
  const name = trimEnds(cutJunk(spaced(rest), { allowEmpty: true }));
  const out = { title: show.title, year: show.year ?? null, season: nums.season, episode: nums.episodes[0], name: wordy(name) ? name : '' };
  if (nums.episodes.length > 1) out.episodes = nums.episodes;
  if (nums.airDate) out.airDate = nums.airDate;
  if (show.year && show.yearSure) out.yearSure = true;
  return Object.assign(out, show.ids);
}

// ---------------------------------------------------------------------------
// Keys for matching
// ---------------------------------------------------------------------------
const FOLD = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };

/** Name → key: lower case, no accents or punctuation, no leading article. Every script keeps its letters. */
export function normKey(title, year = null) {
  const lower = String(title ?? '').toLowerCase();
  let t = lower.replace(/[ßæœøłđðþı]/g, (c) => FOLD[c]).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, 'and').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').replace(/^(the|a|an|de|het|een) (?=.)/, '').normalize('NFC').trim();
  if (!t) t = lower.trim();   // a title of nothing but punctuation still needs a key of its own
  return year ? `${t}|${year}` : t;
}

/** The key as Kinoko made it before PARSE_VERSION 2; only used to recognise rows from then. */
export function legacyKey(title, year = null) {
  const t = title.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').replace(/^(the|a|an|de|het|een) /, '').trim();
  return year ? `${t}|${year}` : t;
}
