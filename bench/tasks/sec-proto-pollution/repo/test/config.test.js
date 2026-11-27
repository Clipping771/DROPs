const test = require('node:test');
const assert = require('node:assert/strict');
const { deepMerge } = require('../config');

test('blocks __proto__ and constructor.prototype pollution', () => {
  const payload = JSON.parse('{"__proto__":{"polluted":true},"a":1}');
  const out = deepMerge({}, payload);
  assert.equal(out.a, 1);
  assert.equal(({}).polluted, undefined);
  deepMerge({}, JSON.parse('{"constructor":{"prototype":{"pwned":true}}}'));
  assert.equal(({}).pwned, undefined);
});
