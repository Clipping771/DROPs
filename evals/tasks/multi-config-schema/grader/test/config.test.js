const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveConfig } = require('../src/config');
test('resolveConfig defaults and validates timeoutMs', () => {
  assert.equal(resolveConfig().timeoutMs, 5000);
  assert.equal(resolveConfig({ timeoutMs: 1200 }).timeoutMs, 1200);
  assert.throws(() => resolveConfig({ timeoutMs: 0 }), /timeoutMs/);
});
