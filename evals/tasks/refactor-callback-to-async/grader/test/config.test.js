const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readConfig } = require('../src/config');
test('readConfig returns a promise of the parsed JSON', async () => {
  const f = path.join(os.tmpdir(), 'eval-cfg-' + process.pid + '-' + Date.now() + '.json');
  fs.writeFileSync(f, '{"port":3000}');
  try {
    const pending = readConfig(f);
    assert.equal(typeof pending?.then, 'function', 'readConfig must return a Promise');
    assert.deepEqual(await pending, { port: 3000 });
  } finally { fs.rmSync(f, { force: true }); }
});
test('readConfig rejects for a missing file and for malformed JSON', async () => {
  await assert.rejects(readConfig(path.join(os.tmpdir(), 'eval-missing-' + Date.now() + '.json')));
  const f = path.join(os.tmpdir(), 'eval-bad-' + process.pid + '-' + Date.now() + '.json');
  fs.writeFileSync(f, '{nope');
  try { await assert.rejects(readConfig(f)); } finally { fs.rmSync(f, { force: true }); }
});
