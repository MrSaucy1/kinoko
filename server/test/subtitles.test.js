// Subtitles next to the video: found whenever they appear, matched to the
// right film, with language and kind read from the name, in any encoding.
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, mkUser, call, tmp } from './helpers.js';

const { db } = await import('../src/db.js');
const { scanAll, scanState } = await import('../src/library.js');
const { default: subRoutes, readSubName, matchSub, assToVtt, microDvdToVtt } = await import('../src/subtitles.js');
const { issueTicket } = await import('../src/tickets.js');
const { shortLang, decodeText } = await import('../src/languages.js');
const { ffmpegAvailable, run } = await import('../src/ffmpeg.js');
const { config, dataPath } = await import('../src/config.js');
const app = await makeApp(subRoutes); const ann = mkUser();
test.after(() => app.close());
const SRT = '1\n00:00:01,000 --> 00:00:02,000\nHallo\n';
const scan = async (o) => { for (let i = 0; i < 400 && scanState.running; i++) await new Promise((r) => setTimeout(r, 25)); await scanAll(o); };
const labels = (name) => db.prepare('SELECT s.label FROM subtitles s JOIN files f ON f.id = s.file_id WHERE f.path LIKE ? ORDER BY s.label').all(`%${name}`).map((r) => r.label);

test('language, forced and SDH from the name', () => {
  const rows = [
    ['.nl', 'nl'], ['.dut', 'nl'], ['.nld', 'nl'], ['.eng', 'en'], ['.English', 'en'], ['.swe', 'sv'], ['.pol', 'pl'], ['_2_English', 'en'], ['.fr-CA', 'fr'], ['', 'und'], ['.default.de', 'de'],
    ['.nl.forced', 'nl', 'F'], ['.forced.nl', 'nl', 'F'], ['.en.sdh', 'en', 'S'], ['.en.hi', 'en', 'S'], ['.en.cc', 'en', 'S'], ['.hi', 'und', 'S'], ['.nl.forced.sdh', 'nl', 'FS'], ['.English (SDH)', 'en', 'S'],
  ];
  for (const [rest, lang, flags = ''] of rows) { const r = readSubName(rest); assert.deepEqual([r.lang, `${r.forced ? 'F' : ''}${r.sdh ? 'S' : ''}`], [lang, flags], rest); }
  assert.deepEqual([readSubName('.pt-BR').lang, readSubName('.pt-BR').region, readSubName('.en.Commentaar').title], ['pt', 'BR', 'Commentaar']);
  assert.deepEqual(['dut', 'en-US', 'swe', 'cze', '', 'xyz'].map(shortLang), ['nl', 'en', 'sv', 'cs', 'und', 'xyz']);
});

test('a subtitle goes to the film with the longest matching name, and never to another film', () => {
  const m = (b, ...stems) => matchSub(b, stems)?.stem ?? null;
  assert.equal(m('Film 2.nl', 'Film', 'Film 2'), 'Film 2');
  assert.equal(m('Film 2', 'Film'), null);
  assert.equal(m('Film.nl', 'Film', 'Film 2'), 'Film');
  assert.equal(m('Filmpje.nl', 'Film'), null);
  assert.equal(m('Show S01E010.nl', 'Show S01E01'), null);
  assert.equal(m('FILM.NL', 'Film'), 'Film');
});

test('subtitles that arrive later are found, deleted ones disappear, and Subs folders are read', async () => {
  const root = tmp('subs-'), at = (p, text = SRT) => { const f = path.join(root, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  at('Film (2001)/Film (2001).mkv', 'x'); at('Film (2001)/Film (2001).nl.srt');
  at('Pak (2002)/Pak.mkv', 'y'); at('Pak (2002)/Subs/2_English.srt'); at('Pak (2002)/nederlands.srt');
  db.prepare("INSERT INTO libraries (name, type, paths, created_at) VALUES ('F', 'movies', ?, 1)").run(JSON.stringify([root])); await scan();
  assert.deepEqual(labels('Film (2001).mkv'), ['Nederlands']);
  assert.deepEqual(labels('Pak.mkv'), ['Engels', 'Nederlands']);
  const en = at('Film (2001)/Film (2001).en.sdh.srt'); at('Film (2001)/Film (2001).nl.forced.ass', '[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:02.50,{\\i1}Hé, jij{\\i0}\\Ndaar'); await scan();
  assert.deepEqual(labels('Film (2001).mkv'), ['Engels (SDH)', 'Nederlands', 'Nederlands (geforceerd)']);
  const ass = db.prepare("SELECT id FROM subtitles WHERE path LIKE '%.ass'").get().id;
  const { file_id: fileId } = db.prepare('SELECT file_id FROM subtitles WHERE id = ?').get(ass);
  const { session } = db.prepare('SELECT token session FROM sessions WHERE user_id = ?').get(ann.id);
  const ticket = issueTicket({ type: 'session', session, userId: ann.id }, { kind: 'file', id: fileId });
  assert.match((await app.inject({ url: `/api/subs/${ass}/${ticket}.vtt` })).body, /00:00:01\.000 --> 00:00:02\.500\nHé, jij\ndaar/);
  fs.rmSync(en); await scan({ only: path.dirname(en) });
  assert.deepEqual(labels('Film (2001).mkv'), ['Nederlands', 'Nederlands (geforceerd)']);
  assert.ok(call && ann);
});

test('old encodings are recognised', () => {
  assert.equal(decodeText(Buffer.from([0x93, 0x80, 0x35, 0x94, 0xe9]), 'nl'), '“€5”é');
  assert.equal(decodeText(Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), 'ru'), 'Привет');
  assert.equal(decodeText(Buffer.from('Hallo daar allemaal', 'utf16le')), 'Hallo daar allemaal');
  assert.equal(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Привет', 'utf16le')])), 'Привет');
  assert.equal(decodeText(Buffer.from('Één'), 'ru'), 'Één');
});

test('ASS and MicroDVD become WebVTT', () => {
  const v = assToVtt('[V4+ Styles]\nFormat: Name\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:03.00,0:00:04.00,D,,0,0,0,,Twee, met komma\nDialogue: 0,0:00:01.00,0:00:02.00,D,,0,0,0,,{\\pos(1,2)}Een\nDialogue: 0,0:00:01.00,0:00:02.00,D,,0,0,0,,{\\p1}m 0 0 l 1 1{\\p0}');
  assert.deepEqual(v.split('\n').filter((l) => /^(Een|Twee|m )/.test(l)), ['Een', 'Twee, met komma']);
  assert.match(microDvdToVtt('{1}{1}25\n{25}{50}Hallo|daar', 0), /00:00:01\.000 --> 00:00:02\.000\nHallo\ndaar/);
});

test('embedded subtitles: a replaced file gets its own, not the old ones', { skip: !(await ffmpegAvailable()) && 'ffmpeg is niet geïnstalleerd' }, async () => {
  const root = tmp('emb-'), f = path.join(root, 'Embed (2003).mkv');
  const make = async (a, b, sec) => {
    const s = [a, b].map((t, i) => { const p = path.join(tmp('s-'), `${i}.srt`); fs.writeFileSync(p, SRT.replace('Hallo', t)); return p; });
    const r = await run(config.ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', `color=black:size=64x64:rate=5:duration=${sec}`, '-i', s[0], '-i', s[1], '-map', '0', '-map', '1', '-map', '2', '-c:v', 'mpeg4', '-c:s', 'srt', '-metadata:s:s:0', 'language=dut', '-metadata:s:s:1', 'language=eng', '-y', f]); assert.equal(r.code, 0, r.stderr);
  };
  const texts = () => db.prepare("SELECT s.path FROM subtitles s JOIN files f ON f.id = s.file_id WHERE f.path = ? AND s.source = 'embedded' ORDER BY s.lang").all(f).map((r) => fs.readFileSync(r.path, 'utf8').trim().split('\n').pop());
  await make('Old', 'Oud', 3);
  db.prepare("INSERT INTO libraries (name, type, paths, created_at) VALUES ('E', 'movies', ?, 1)").run(JSON.stringify([root])); await scan();
  assert.deepEqual(texts(), ['Oud', 'Old']);
  db.prepare("UPDATE files SET trickplay = 'none' WHERE path = ?").run(f);
  await make('New', 'Nieuw', 4); await scan();
  assert.deepEqual(texts(), ['Nieuw', 'New']);
  assert.ok(fs.readdirSync(dataPath('subs')).length >= 2);
});
