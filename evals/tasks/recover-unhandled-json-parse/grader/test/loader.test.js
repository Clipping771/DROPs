const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadManifest } = require('../src/loader');
test('loadManifest handles valid and invalid JSON safely', () => {
  const f = path.join(os.tmpdir(), 'eval-json-' + Date.now() + '.json');
  fs.writeFileSync(f, '{bad json');
  const bad = loadManifest(f);
  assert.equal(bad.ok, false);
  assert.ok(bad.error);
  fs.writeFileSync(f, '{"name":"drops"}');
  assert.deepEqual(loadManifest(f), { ok: true, data: { name: 'drops' } });
  fs.rmSync(f, { force: true });
});
