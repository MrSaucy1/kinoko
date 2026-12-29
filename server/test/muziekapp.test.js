// What the music apps lean on: a queue that stays on the right track when others drop out,
// plays that are sent later, and jumping to a letter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, mkUser, call } from './helpers.js';

const { db, now } = await import('../src/db.js');
const { default: musicRoutes, playableQueue } = await import('../src/musicapi.js');
const { default: extraRoutes, musicWrapped } = await import('../src/musicextra.js');
const { register } = await import('../src/events.js');
const { norm, artistId, albumId } = await import('../src/music.js');

const app = await makeApp(musicRoutes, extraRoutes), ann = mkUser('user', 'Ann'), kid = mkUser('user', 'Kind'), bob = mkUser('user', 'Bob');
test.after(() => app.close());
db.prepare('UPDATE users SET max_age = 9 WHERE id = ?').run(kid.id);
const lib = Number(db.prepare("INSERT INTO libraries (name, type, paths, created_at) VALUES ('Muziek', 'music', '[]', 1)").run().lastInsertRowid);
let no = 0;
const track = (artist, album, title, { explicit = 0, year = 2000 } = {}) => {
  const ar = artistId(artist);
  return Number(db.prepare('INSERT INTO tracks (library_id, album_id, artist_id, title, norm, path, duration, explicit, added_at) VALUES (?,?,?,?,?,?,200,?,1)').run(lib, albumId(album, ar, { year }), ar, title, norm(title), `/m/${++no}`, explicit).lastInsertRowid);
};
const get = async (user, url) => (await call(app, user, 'GET', url)).json();
const T = ['Een', 'Twee', 'Drie', 'Vier', 'Vijf'].map((n) => track('Rij', 'Rijplaat', n));

test('queue: the index stays on the same track when tracks before it are gone', async () => {
  const save = (trackIds, index, position = 30) => call(app, ann, 'PUT', '/api/music/queue', { trackIds, index, position });
  const at = async () => { const q = await get(ann, '/api/music/queue'); return [q.items.length, q.items[q.index]?.title, q.position]; };
  await save([999998, T[0], 999999, T[1], T[2]], 3); assert.deepEqual(await at(), [3, 'Twee', 30]);
  await save(['x', null, 1.5, T[1], T[2]], 4); assert.deepEqual(await at(), [2, 'Drie', 30], 'what is not a number does not count either');
  // The track itself is gone: the next one, from its start. Nothing after it: the last one there is.
  await save([T[0], 999999, T[2]], 1); assert.deepEqual(await at(), [2, 'Drie', 0]);
  await save([T[0], T[1], 999999], 2); assert.deepEqual(await at(), [2, 'Twee', 0]);
  // The same track twice: the place in the row counts, not the first with that number.
  await save([T[0], 999999, T[1], T[0], T[2]], 3); assert.deepEqual([(await get(ann, '/api/music/queue')).index, ...await at()], [2, 4, 'Een', 30]);
  // Removed after the queue was saved.
  const gone = track('Rij', 'Rijplaat', 'Straks weg');
  await save([gone, T[0], T[1]], 1); db.prepare('DELETE FROM tracks WHERE id = ?').run(gone); assert.deepEqual(await at(), [2, 'Een', 30]);
  // Longer than is kept: the part around what is playing.
  await save([...Array(2500).fill(T[0]), T[3], T[4]], 2500); assert.deepEqual(await at(), [2000, 'Vier', 30]);
  for (const index of [-4, 'x', undefined]) { await save([T[0], T[1]], index); assert.equal((await at())[1], 'Een'); }
  await save([T[0], T[1]], 99); assert.equal((await at())[1], 'Twee');
  await save([999999], 0); assert.deepEqual(await get(ann, '/api/music/queue').then((q) => [q.items, q.index, q.position]), [[], 0, 0]);
  assert.deepEqual(playableQueue(null, 0, 0, { all: true }), { items: [], index: 0, position: 0 });
});

test('Connect load: the other device starts the track that was meant', async () => {
  const got = []; register(ann.id, { id: 'tv', player: true, device: 'Tv', socket: { readyState: 1, send: (m) => got.push(JSON.parse(m)) } });
  const load = async (body) => { assert.equal((await call(app, ann, 'POST', '/api/music/devices/tv/command', { cmd: 'load', ...body })).statusCode, 200); const m = got.at(-1); return [m.items[m.index].title, m.position, m.play]; };
  assert.deepEqual(await load({ trackIds: [999999, T[0], T[1], T[2]], index: 2, position: 12 }), ['Twee', 12, true]);
  assert.deepEqual(await load({ trackIds: [T[0], 999999, T[2]], index: 1, position: 12, play: false }), ['Drie', 0, false]);
  assert.equal((await call(app, ann, 'POST', '/api/music/devices/tv/command', { cmd: 'load', trackIds: [999999], index: 0 })).statusCode, 404);
});

test('plays: sent later with the time they happened, and counted once', async () => {
  const t = track('Onderweg', 'Offline', 'Trein'), heard = [], real = globalThis.fetch, post = async (user, body) => { const r = await call(app, user, 'POST', '/api/music/plays', { trackId: t, seconds: 150, ...body }); return [r.statusCode, r.json().counted, !!r.json().duplicate]; };
  db.prepare("UPDATE users SET lb_token = 'x' WHERE id = ?").run(ann.id);
  globalThis.fetch = async (url, o) => { heard.push(JSON.parse(o.body).payload[0].listened_at); return new Response('{}'); };
  try {
    const at = now() - 5 * 86400;
    assert.deepEqual(await post(ann, { at }), [200, true, false]);
    assert.deepEqual(await post(ann, { at }), [200, false, true], 'the answer got lost and the app tries again');
    assert.deepEqual(await post(ann, { at: at + 200 }), [200, true, false], 'played again right after');
    assert.deepEqual(await post(bob, { at }), [200, true, false], 'somebody else at the same moment');
    assert.deepEqual(heard, [at - 150, at + 50], 'scrobbled once each, with the moment it started');
    assert.deepEqual((await get(ann, '/api/music/history')).items.map((x) => x.playedAt), [at + 200, at]);
    for (const wrong of [now() + 3600, now() - 91 * 86400, 'gisteren', Date.now(), -1]) assert.equal((await post(ann, { at: wrong }))[0], 400, String(wrong));
    assert.equal((await post(ann, { at: now() + 60 }))[0], 200, 'a clock that is a minute ahead');
    // As before without a time: now, and every one counts.
    const before = now(); assert.deepEqual([await post(bob, {}), await post(bob, { at: null })], [[200, true, false], [200, true, false]]);
    assert.ok(db.prepare('SELECT MIN(at) a FROM (SELECT at FROM music_plays WHERE user_id = ? ORDER BY id DESC LIMIT 2)').get(bob.id).a >= before);
  } finally { globalThis.fetch = real; }
});

test('plays: a late play lands in the Wrapped of the year it was heard', async () => {
  // Written straight to the table, because the route refuses what is older than ninety days.
  const eve = Math.floor(new Date(2020, 11, 31, 23, 0).getTime() / 1000), u = mkUser('user', 'Jaar'), real = Date.now;
  Date.now = () => (eve + 7200) * 1000;
  try { assert.equal((await call(app, u, 'POST', '/api/music/plays', { trackId: T[0], seconds: 100, at: eve })).json().counted, true); } finally { Date.now = real; }
  assert.equal(musicWrapped(u.id, 2020).music.seconds, 100); assert.equal(musicWrapped(u.id, 2021).music.empty, true);
});

test('letters: count and place per letter match the list, for albums and artists', async () => {
  for (const [a, b] of [['Élan', 'Ørsted'], ['50 Cent', '(What Else)'], ['earth', 'Zomer'], ['Zuid', '1984'], ['Æther', 'Überschall'], ['Кино', 'Энергия'], ['…And Then', 'Ander']]) track(a, b, 'Lied');
  track('Kwaad', 'Expliciet', 'Boos', { explicit: 1 });
  const all = async (user, url) => { const out = [], q = url.includes('?') ? '&' : '?'; for (;;) { const d = await get(user, `${url}${q}limit=3&offset=${out.length}`); out.push(...d.items); if (out.length >= d.total || !d.items.length) return out; } };
  for (const user of [ann, kid]) for (const [path, name] of [['artists', (x) => x.name], ['albums', (x) => x.title], ['albums?sort=artist', (x) => x.artist]]) {
    const [base, sort = ''] = path.split('?'), list = await all(user, `/api/music/${path}`), ix = await get(user, `/api/music/${base}/letters?${sort}`);
    assert.equal(ix.total, list.length); assert.equal(ix.letters.reduce((n, l) => n + l.count, 0), list.length);
    assert.deepEqual(ix.letters.map((l) => l.letter), ix.letters.map((l) => l.letter).sort(), '# first, then A to Z, each once');
    for (const l of ix.letters) {
      const part = await all(user, `/api/music/${base}?letter=${encodeURIComponent(l.letter)}&${sort}`);
      assert.deepEqual(part.map((x) => x.id), list.slice(l.offset, l.offset + l.count).map((x) => x.id), `${path} ${l.letter}`);
      for (const x of part) { const first = norm(name(x))[0]; assert.equal({ æ: 'A', ø: 'O' }[first] || (/[a-z]/.test(first) ? first.toUpperCase() : '#'), l.letter); }
    }
  }
  const letters = async (url) => (await get(ann, url)).letters.map((l) => `${l.letter}${l.count}`).join(' ');
  assert.equal(await letters('/api/music/artists/letters'), '#2 A2 E2 K1 O1 R1 Z1');
  assert.ok(!(await get(kid, '/api/music/artists/letters')).letters.some((l) => l.letter === 'K'), 'nothing about what the account may not see');
  for (const bad of ['AB', "'", 'é', '1']) assert.equal((await call(app, ann, 'GET', `/api/music/artists?letter=${encodeURIComponent(bad)}`)).statusCode, 400);
  assert.equal((await call(app, null, 'GET', '/api/music/albums/letters')).statusCode, 401);
});
