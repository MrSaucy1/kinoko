// Languages the way files write them: "nl", "dut", "nld", "Dutch", "Nederlands",
// "pt-BR". Everything becomes the two-letter code the apps use.

// code: [three-letter codes, name in Dutch, names seen in file names]
const TABLE = {
  nl: ['nld dut', 'Nederlands', 'dutch nederlands flemish vlaams'], en: ['eng', 'Engels', 'english engels'], de: ['deu ger', 'Duits', 'german deutsch duits'],
  fr: ['fra fre', 'Frans', 'french français francais frans'], es: ['spa', 'Spaans', 'spanish español espanol castellano spaans'], it: ['ita', 'Italiaans', 'italian italiano'],
  pt: ['por', 'Portugees', 'portuguese português portugues brazilian'], tr: ['tur', 'Turks', 'turkish türkçe turkce'], ar: ['ara', 'Arabisch', 'arabic العربية'], ja: ['jpn', 'Japans', 'japanese 日本語'],
  ko: ['kor', 'Koreaans', 'korean 한국어'], ru: ['rus', 'Russisch', 'russian русский'], zh: ['zho chi', 'Chinees', 'chinese 中文 简体 繁體 chs cht'], pl: ['pol', 'Pools', 'polish polski'],
  sv: ['swe', 'Zweeds', 'swedish svenska'], da: ['dan', 'Deens', 'danish dansk'], no: ['nor nob nno', 'Noors', 'norwegian norsk'], fi: ['fin', 'Fins', 'finnish suomi'],
  cs: ['ces cze', 'Tsjechisch', 'czech čeština cestina'], sk: ['slk slo', 'Slowaaks', 'slovak slovenčina'], hu: ['hun', 'Hongaars', 'hungarian magyar'], ro: ['ron rum', 'Roemeens', 'romanian română romana'],
  bg: ['bul', 'Bulgaars', 'bulgarian български'], uk: ['ukr', 'Oekraïens', 'ukrainian українська'], el: ['ell gre', 'Grieks', 'greek ελληνικά'], he: ['heb', 'Hebreeuws', 'hebrew עברית'],
  hi: ['hin', 'Hindi', 'hindi हिन्दी'], th: ['tha', 'Thais', 'thai ไทย'], vi: ['vie', 'Vietnamees', 'vietnamese'], id: ['ind', 'Indonesisch', 'indonesian'], ms: ['msa may', 'Maleis', 'malay'],
  hr: ['hrv', 'Kroatisch', 'croatian hrvatski'], sr: ['srp', 'Servisch', 'serbian srpski'], sl: ['slv', 'Sloveens', 'slovenian slovenščina'], bs: ['bos', 'Bosnisch', 'bosnian'], mk: ['mkd mac', 'Macedonisch', 'macedonian'],
  sq: ['sqi alb', 'Albanees', 'albanian shqip'], et: ['est', 'Ests', 'estonian eesti'], lv: ['lav', 'Lets', 'latvian'], lt: ['lit', 'Litouws', 'lithuanian'], is: ['isl ice', 'IJslands', 'icelandic'],
  fa: ['fas per', 'Perzisch', 'persian farsi فارسی'], ur: ['urd', 'Urdu', 'urdu'], bn: ['ben', 'Bengaals', 'bengali'], ta: ['tam', 'Tamil', 'tamil'], te: ['tel', 'Telugu', 'telugu'], ml: ['mal', 'Malayalam', 'malayalam'],
  ca: ['cat', 'Catalaans', 'catalan català'], eu: ['eus baq', 'Baskisch', 'basque euskara'], gl: ['glg', 'Galicisch', 'galician'], fy: ['fry', 'Fries', 'frisian frysk'], af: ['afr', 'Afrikaans', 'afrikaans'], ku: ['kur', 'Koerdisch', 'kurdish'],
};
const CODES = new Map(), NAMES = new Map();
for (const [code, [three, , names]] of Object.entries(TABLE)) {
  CODES.set(code, code);
  for (const t of three.split(' ')) CODES.set(t, code);
  for (const n of names.split(' ')) NAMES.set(n, code);
}

/** "eng", "en-US", "English" → "en". Unknown codes stay as they are; nothing becomes "und". */
export function shortLang(l) {
  const s = String(l || '').trim().toLowerCase();
  if (!s || /^(und|unk|mis|mul|zxx|qaa)/.test(s)) return 'und';
  const main = s.split(/[-_]/)[0];
  return CODES.get(main) || NAMES.get(s) || (/^[a-z]{2,3}$/.test(main) ? main : 'und');
}
/** The language a word in a file name stands for, or null when it is just a word. */
export const langFromWord = (w) => { const s = w.toLowerCase(); return CODES.get(s) || NAMES.get(s) || null; };
export const langName = (l) => (l === 'und' ? 'Onbekend' : TABLE[l]?.[1] || String(l).toUpperCase());

// Old subtitle files carry no hint of their encoding; the language gives it away.
const ENCODING = { ru: 1251, uk: 1251, bg: 1251, sr: 1251, mk: 1251, el: 1253, tr: 1254, he: 1255, ar: 1256, fa: 1256, ur: 1256, pl: 1250, cs: 1250, sk: 1250, hu: 1250, ro: 1250, hr: 1250, sl: 1250, bs: 1250, et: 1257, lv: 1257, lt: 1257, vi: 1258, th: 874 };
const CJK = { ja: 'shift_jis', zh: 'gb18030', ko: 'euc-kr' };
const CP1252 = [...'€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ'];
/** Bytes → text: UTF-8 or UTF-16 when it is that, otherwise the usual old encoding for the language. */
export function decodeText(buf, lang = 'und') {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  // UTF-16 without a marker: every other byte of Latin text and digits is zero.
  const head = buf.subarray(0, 400); let even = 0, odd = 0;
  head.forEach((b, i) => { if (b === 0) { if (i % 2) odd++; else even++; } });
  if (odd > head.length / 8 || even > head.length / 8) return new TextDecoder(odd > even ? 'utf-16le' : 'utf-16be').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { /* something older */ }
  if (CJK[lang] || ENCODING[lang]) return new TextDecoder(CJK[lang] || `windows-${ENCODING[lang]}`).decode(buf);
  // Some Node versions read windows-1252 as plain Latin-1, which loses quotes, dashes and the euro sign.
  return buf.toString('latin1').replace(/[\x80-\x9f]/g, (c) => CP1252[c.charCodeAt(0) - 0x80]);
}
