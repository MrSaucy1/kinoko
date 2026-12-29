// Finding a title: by part of its name, by who is in it or made it, whatever
// the accents, and with a typo when nothing better turns up.
import { db } from './db.js';
import { derived } from './titleindex.js';

export const fold = (s) => String(s).toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/ß/g, 'ss');
const wordsOf = (s) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const length = (s) => [...s].length;
/** One literal piece of text for FTS5; everything between the quotes is just text. */
const phrase = (s) => `"${s.replace(/"/g, '""')}"`;
const match = (expr) => db.prepare('SELECT rowid id, title, people FROM titles_fts WHERE titles_fts MATCH ?').all(expr);

/** Number of typing errors between two words (wrong, missing, extra or swapped letters); more than `max` counts as max + 1. */
export function typos(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before = null, prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      let n = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) n = Math.min(n, before[j - 2] + 1);
      cur.push(n); if (n < low) low = n;
    }
    if (low > max) return max + 1;
    before = prev; prev = cur;
  }
  return Math.min(prev[b.length], max + 1);
}

/** Every word used in a title or name, and the titles without spaces and punctuation ("Spider-Man" is also "spiderman"). */
const vocabulary = derived((ix) => {
  const words = new Set();
  for (const t of ix.list) for (const w of wordsOf(t.title)) if (w.length > 2) words.add(w);
  for (const n of ix.names) for (const w of wordsOf(n)) if (w.length > 2) words.add(w);
  return { words: [...words], joined: ix.list.map((t) => ({ id: t.id, text: wordsOf(t.title).join('') })) };
});

/** Titles that look like what was typed: [id, score] with scores below those of a real match. */
function lookalikes(words) {
  const { words: known, joined } = vocabulary(''), out = new Map();
  const whole = words.join('');
  if (whole.length >= 5) for (const t of joined) if (t.text.includes(whole)) out.set(t.id, 9);
  // Per word that was typed: the known words it can stand for, with the number of errors.
  const options = words.map((w) => {
    const max = w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0, found = new Map([[w, 0]]);
    if (max) for (const k of known) { const n = typos(w, k, max); if (n <= max && !(found.get(k) <= n)) found.set(k, n); }
    return [...found].sort((a, b) => a[1] - b[1]).slice(0, 12);
  });
  const usable = options.filter((o) => length(o[0][0]) >= 3);
  if (!usable.length || !options.some((o) => o.length > 1)) return out;
  for (const r of match(usable.map((o) => `(${o.map(([w]) => phrase(w)).join(' OR ')})`).join(' AND '))) {
    const title = fold(r.title), all = `${title}\n${fold(r.people || '')}`;
    let errors = 0, inTitle = true;
    for (const o of options) {
      const hit = o.find(([w]) => title.includes(w)) || (inTitle = false, o.find(([w]) => all.includes(w)));
      if (!hit) { errors = Infinity; break; }
      errors += hit[1];
    }
    if (errors < Infinity) out.set(r.id, Math.max(out.get(r.id) || 0, (inTitle ? 8 : 4) - Math.min(errors, 3)));
  }
  return out;
}

/**
 * The entries of `list` that match `q`, best first: exact title > starts with > contains > all words >
 * cast > directors > genre; the higher rated first among equals. Typing errors are only
 * forgiven when there is hardly anything else to show.
 */
export function searchTitles(q, list, genresOf) {
  const needle = fold(String(q).slice(0, 100)).trim(), words = wordsOf(needle).slice(0, 8);
  if (!needle) return [];
  const byId = new Map(list.map((t) => [t.id, t])), score = new Map();
  const long = words.filter((w) => length(w) >= 3);
  let rows;
  if (length(needle) < 3) rows = db.prepare('SELECT rowid id, title, people FROM titles_fts').all();   // too short for the index
  else {
    rows = match(phrase(needle));
    if (words.length > 1 && long.length) { const have = new Set(rows.map((r) => r.id)); rows.push(...match(long.map(phrase).join(' AND ')).filter((r) => !have.has(r.id))); }
  }
  for (const r of rows) {
    if (!byId.has(r.id)) continue;
    const title = fold(r.title), [cast, directors = ''] = fold(r.people || '').split('\n\n');
    const s = title === needle ? 100 : title.startsWith(needle) ? 60 : title.includes(needle) ? 40
      : words.length > 1 && words.every((w) => title.includes(w)) ? 30
        : cast.includes(needle) ? 20 : directors.includes(needle) ? 15
          : words.length > 1 && words.every((w) => title.includes(w) || cast.includes(w) || directors.includes(w)) ? 12 : 0;
    if (s) score.set(r.id, s);
  }
  for (const t of list) if (!score.has(t.id) && genresOf(t).some((g) => fold(g) === needle)) score.set(t.id, 10);
  if (score.size < 5 && length(needle) >= 4) for (const [id, s] of lookalikes(words)) if (byId.has(id) && !score.has(id)) score.set(id, s);
  return [...score].sort((a, b) => b[1] - a[1] || (byId.get(b[0]).rating || 0) - (byId.get(a[0]).rating || 0) || a[0] - b[0]).map(([id]) => byId.get(id));
}
