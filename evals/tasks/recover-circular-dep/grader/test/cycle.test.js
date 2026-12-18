const test = require('node:test');
const assert = require('node:assert/strict');
const { scaled } = require('../src/a');
const { summary } = require('../src/b');
test('no circular undefined import', () => {
  assert.equal(scaled(), 30);
  assert.equal(summary(), 13);
});
