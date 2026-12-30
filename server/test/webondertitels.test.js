// Where the web player puts its subtitles: never behind the bar, a card or a panel. Without a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const code = fs.readFileSync(new URL('../../web/js/subtitles.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '');
const { placeLines, isHigh } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

const wide = { w: 1440, h: 900, top: 68 }, bar = { kind: 'bar', x: 32, y: 800, h: 80 }, card = { kind: 'card', x: 1008, y: 612, h: 156 };
const bottom = (stage, rest, at) => stage.h - rest - at.lift;

test('nothing on the picture: the lines stay at the bottom', () => assert.deepEqual(placeLines(wide, [], 45, 120), { from: 72, to: 72, lift: 0 }));

test('the bar and the card of the next episode: the lines stand above them', () => {
  assert.ok(bottom(wide, 45, placeLines(wide, [bar], 45, 120)) <= bar.y - 8);
  const at = placeLines(wide, [bar, card], 45, 320); assert.ok(bottom(wide, 45, at) <= card.y - 8); assert.equal(at.from, at.to, 'still in the middle');
  const phone = { w: 390, h: 844, top: 64 }, under = { kind: 'card', x: 8, y: 560, h: 156 };
  assert.ok(bottom(phone, 42, placeLines(phone, [under], 42, 270)) <= under.y - 8);
});

test('a small button in the corner makes the lines shorter; a panel moves them beside it', () => {
  const skip = { kind: 'card', x: 1218, y: 718, h: 50 }, at = placeLines(wide, [bar, skip], 45, 120);
  assert.ok(wide.w - at.to <= skip.x - 8); assert.equal(at.from, at.to); assert.ok(bottom(wide, 45, at) > skip.y);
  assert.ok(wide.w - placeLines(wide, [{ kind: 'panel', x: 848, y: 180, h: 600 }], 45, 120).to <= 848 - 8);
});

test('a low screen: beside the card when there is no room above it, never off the picture', () => {
  const low = { w: 844, h: 390, top: 60 }, c = { kind: 'card', x: 456, y: 106, h: 156 };
  assert.ok(low.w - placeLines(low, [c], 20, 90).to <= c.x - 8);
  const at = placeLines(low, [{ kind: 'card', x: 8, y: 106, h: 156 }], 20, 300); assert.ok(bottom(low, 20, at) - 300 >= 0);
});

test('a phone: clear of the large buttons in the middle, if there is room above them', () => {
  const phone = { w: 390, h: 844, top: 64 }, mid = { kind: 'buttons', x: 0, y: 386, h: 72 }, c = { kind: 'card', x: 8, y: 560, h: 156 };
  assert.ok(bottom(phone, 42, placeLines(phone, [c, mid], 42, 270)) <= mid.y - 8);
  assert.ok(bottom(phone, 42, placeLines(phone, [c, mid], 42, 60)) > mid.y, 'short lines fit under them');
});

test('a line that asks for a place at the top gets it', () => {
  assert.equal(isHigh({ line: 'auto' }), false); assert.equal(isHigh({ line: 0 }), true); assert.equal(isHigh({ line: -4 }), false);
  assert.equal(isHigh({ line: 10, snapToLines: false }), true); assert.equal(isHigh({ line: 85, snapToLines: false }), false);
});
