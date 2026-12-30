// The tone behind a film or album page: always dark enough for the text on it, whatever the poster looks like.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const { toneOf, luminance, LIGHT } = await import(`data:text/javascript;base64,${fs.readFileSync(new URL('../../web/js/tint.js', import.meta.url)).toString('base64')}`);

const picture = (...colours) => Uint8ClampedArray.from(Array.from({ length: 1600 }, (_, i) => [...colours[i % colours.length], 255]).flat());
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

test('every poster gives a tone on which soft text keeps its contrast', () => {
  const posters = [[[255, 255, 255]], [[0, 0, 0]], [[128, 128, 128]], [[255, 0, 0]], [[0, 255, 0]], [[0, 0, 255]], [[255, 255, 0]], [[255, 240, 200], [20, 10, 40]], [[250, 120, 180], [250, 250, 250], [10, 10, 10]]];
  for (const p of posters) {
    const film = toneOf(picture(...p), LIGHT.film), album = toneOf(picture(...p), LIGHT.album), field = toneOf(picture(...p), LIGHT.field), what = JSON.stringify(p);
    assert.ok(contrast(hex('#bdb8c6'), film) >= 6, `film ${what}`); assert.ok(contrast(hex('#b89cff'), film) >= 4.5, `link ${what}`);
    assert.ok(contrast(hex('#d0ccd6'), album) >= 6, `album ${what}`); assert.ok(contrast([255, 255, 255], field) >= 7, `field ${what}`);
  }
});

test('the tone keeps the colour of the picture', () => {
  const [r, g, b] = toneOf(picture([30, 60, 200], [240, 240, 240]), LIGHT.film); assert.ok(b > r && b > g);
  const [x, y, z] = toneOf(picture([120, 120, 120]), LIGHT.film); assert.ok(Math.max(x, y, z) - Math.min(x, y, z) <= 2, 'grey stays grey');
});
