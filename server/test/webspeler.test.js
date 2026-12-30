// The web player's choices after a failure, without a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const { afterFailure, reallyEnded, episodeAfter, untilBack, isAway } = await import(`data:text/javascript;base64,${fs.readFileSync(new URL('../../web/js/playback.js', import.meta.url)).toString('base64')}`);

test('what the browser cannot show goes one step down each time', () => {
  assert.deepEqual(afterFailure({ method: 'direct', mode: 'direct' }, 'media', 0, []), { action: 'avoid', step: 'direct' });
  assert.deepEqual(afterFailure({ method: 'remux', mode: 'hls' }, 'media', 0, ['direct']), { action: 'avoid', step: 'remux' });
  assert.deepEqual(afterFailure({ mode: 'direct' }, 'media', 0, []), { action: 'avoid', step: 'direct' }, 'a server that names no method');
  assert.equal(afterFailure({ method: 'transcode', mode: 'hls' }, 'media', 0, ['direct', 'remux']).action, 'again');
});

test('a broken connection is tried again in the same way, slower each time, and not for ever', () => {
  const waits = [0, 1, 2, 3].map((n) => afterFailure({ method: 'direct', mode: 'direct' }, 'network', n, []));
  assert.deepEqual(waits.map((w) => w.action), Array(4).fill('again')); assert.deepEqual(waits.map((w) => w.wait), [0, 1000, 2000, 4000]);
  assert.equal(afterFailure({ method: 'direct' }, 'network', 4, []).action, 'stop');
  assert.deepEqual(afterFailure({ method: 'transcode', mode: 'hls' }, 'busy', 0, []), { action: 'stop', busy: true }, 'a full server is said at once');
});

test('a stream that breaks off halfway is not a film that was watched', () => {
  assert.equal(reallyEnded(3599, 3600), true); assert.equal(reallyEnded(3575, 3600), true); assert.equal(reallyEnded(1800, 3600), false); assert.equal(reallyEnded(60, 62), true); assert.equal(reallyEnded(40, 62), false);
  assert.equal(reallyEnded(10, 0), true, 'length unknown');
});

test('the next episode is one that was not in the same file, and that is there', () => {
  const ep = (id, ...files) => ({ id, versions: files.map((fileId) => ({ fileId })) }), list = [ep(1, 10), ep(2, 10, 20), ep(3), ep(4, 40)];
  assert.equal(episodeAfter(list, 1, 10).id, 4); assert.equal(episodeAfter(list, 1, 11).id, 2); assert.equal(episodeAfter(list, 4, 40), null); assert.equal(episodeAfter(list, 9, 1), null);
});

test('a server that is away is asked again for minutes, ever less often; an answer about the film is final', () => {
  const waits = []; for (let n = 0; untilBack(n) !== null; n++) waits.push(untilBack(n));
  assert.deepEqual(waits.slice(0, 6), [1000, 2000, 4000, 8000, 10000, 10000]);
  const total = waits.reduce((x, y) => x + y, 0); assert.ok(total >= 240_000 && total <= 360_000, `${total}`);
  assert.equal(isAway(new TypeError('Failed to fetch')), true); assert.equal(isAway({ status: 502 }), true);
  for (const status of [400, 401, 403, 404, 500, 503]) assert.equal(isAway({ status }), false, `${status}`);
});
