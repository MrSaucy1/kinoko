// install.sh run a second time must not take away anybody's port or other
// settings. Only the part that handles them runs here, on files of our own.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from './helpers.js';

const script = fs.readFileSync(fileURLToPath(new URL('../../install/install.sh', import.meta.url)), 'utf8');
const part = script.slice(script.indexOf('# --- settings'), script.indexOf('# --- end of settings'));
function prepare(dir, port = '') {
  const r = spawnSync('bash', ['-c', `set -euo pipefail; SETTINGS="$1/etc/kinoko.env" UNIT="$1/kinoko.service" DATA=/var/lib/kinoko PORT="$2"\n${part}\nprepare_settings; echo "$PORT|$DATA"`, 'x', dir, port], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return [r.stdout.trim(), fs.readFileSync(path.join(dir, 'etc/kinoko.env'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).sort()];
}

test('install.sh: own settings survive a second run', () => {
  assert.ok(part.length > 500);
  assert.equal(spawnSync('bash', ['-n'], { input: script }).status, 0);
  const fresh = tmp('inst-');
  assert.deepEqual(prepare(fresh), ['8096|/var/lib/kinoko', ['KINOKO_DATA="/var/lib/kinoko"', 'KINOKO_PORT="8096"', 'NODE_ENV="production"']]);
  assert.equal(prepare(fresh, '9000')[0], '9000|/var/lib/kinoko');
  assert.equal(prepare(fresh)[0], '9000|/var/lib/kinoko', 'the chosen port stays');

  // An installation from before the settings file: everything comes out of the unit.
  const old = tmp('inst-');
  fs.writeFileSync(path.join(old, 'kinoko.service'), '[Service]\nUser=kinoko\nEnvironment=KINOKO_DATA=/srv/kinoko\nEnvironment=KINOKO_PORT=8123\nEnvironment=NODE_ENV=production\nEnvironment="KINOKO_TRUST_PROXY=10.0.0.2,10.0.0.3" "TZ=Europe/Amsterdam"\nEnvironment="KINOKO_X=twee woorden"\nExecStart=node\n');
  const want = ['8123|/srv/kinoko', ['KINOKO_DATA="/srv/kinoko"', 'KINOKO_PORT="8123"', 'KINOKO_TRUST_PROXY="10.0.0.2,10.0.0.3"', 'KINOKO_X="twee woorden"', 'NODE_ENV="production"', 'TZ="Europe/Amsterdam"']];
  assert.deepEqual(prepare(old), want);
  fs.rmSync(path.join(old, 'kinoko.service'));
  assert.deepEqual(prepare(old), want, 'and stays in the file');
  // Written by hand, without quotes and with a comment.
  fs.appendFileSync(path.join(old, 'etc/kinoko.env'), '# eigen regel\nKINOKO_PORT=8200\n');
  assert.equal(prepare(old)[0], '8200|/srv/kinoko');
});
