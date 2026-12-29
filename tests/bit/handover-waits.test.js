// "Verify and accept" while Bit is just looking through the project itself.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { git } = require('../../src/bit/rollback');
const { acceptHandover, writeHandover, handoverStatus, policyDigest } = require('../../src/bit/handover');
const { loadConfig } = require('../../src/bit/config');
const { acquireLock, releaseLock } = require('../../src/bit/waker');

test('accepting a handover waits for the look Bit is just taking, and says it when Bit stays busy', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'drops-bit-waits-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../../bit.config.json'), 'utf8'));
  config.host.testCommand = 'node --test health.test.js';
  config.maintenance = { requireHandover: true, reproCommand: config.host.testCommand, smokeCommand: config.host.testCommand };
  fs.writeFileSync(path.join(root, 'bit.config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(root, '.gitignore'), '.bit/\n');
  fs.writeFileSync(path.join(root, 'health.test.js'), "require('node:test')('health', () => {});\n");
  git(root, ['init']); git(root, ['add', '.']);
  git(root, ['-c', 'user.name=Bit Fixture', '-c', 'user.email=bit@example.test', 'commit', '-m', 'app']);
  const loaded = loadConfig(root);
  assert.deepEqual(loaded.errors, []);
  fs.mkdirSync(path.join(root, '.bit'));
  writeHandover(root, { version: 1, revision: git(root, ['rev-parse', 'HEAD']), policyDigest: policyDigest(loaded.config),
    requirements: [{ id: 'health', text: 'It answers', test: 'health.test.js', status: 'PASS', runCount: 1 }] });

  const lock = path.join(root, '.bit', 'bit.lock');
  assert.equal(acquireLock(lock).acquired, true);
  await assert.rejects(acceptHandover(root, { waitMs: 300 }), /Bit is busy/);
  assert.equal(handoverStatus(root, loaded.config).accepted, false);
  assert.ok(fs.existsSync(lock), 'the lock of the other one is left alone');

  setTimeout(() => releaseLock(lock), 500);
  assert.equal((await acceptHandover(root)).accepted, true);
  assert.equal(handoverStatus(root, loaded.config).accepted, true);
  assert.equal(fs.existsSync(lock), false);
});
