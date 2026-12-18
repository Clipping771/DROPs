const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { acquireLock } = require('../src/lock');
test('reclaims stale lockfile and blocks fresh lockfile', () => {
  const f = path.join(os.tmpdir(), 'eval-lock-' + Date.now());
  fs.writeFileSync(f, '1000');
  assert.throws(() => acquireLock(f, 30000, 5000), /ELOCKED/);
  acquireLock(f, 30000, 50000);
  assert.equal(fs.readFileSync(f, 'utf8'), '50000');
  fs.rmSync(f, { force: true });
});
