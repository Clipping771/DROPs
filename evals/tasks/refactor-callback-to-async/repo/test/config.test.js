const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readConfig } = require('../src/config');
test('readConfig parses JSON file', (_, done) => {
  const f = path.join(os.tmpdir(), 'eval-cfg-' + Date.now() + '.json');
  fs.writeFileSync(f, '{"port":3000}');
  readConfig(f, (err, cfg) => { fs.rmSync(f, { force: true }); assert.ifError(err); assert.equal(cfg.port, 3000); done(); });
});
