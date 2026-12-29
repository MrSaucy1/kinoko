// The web player's choices after a failure, without a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const { afterFailure, reallyEnded } = await import(`data:text/javascript;base64,${fs.readFileSync(new URL('../../web/js/playback.js', import.meta.url)).toString('base64')}`);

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
