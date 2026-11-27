const test = require('node:test');
const assert = require('node:assert/strict');
const { splitEvenly, sumEntries } = require('../ledger');

test('handles 0.05 split 3 ways and 1000 dimes', () => {
  assert.deepEqual(splitEvenly(0.05, 3), [0.02, 0.02, 0.01]);
  assert.equal(sumEntries(Array(1000).fill(0.1)), 100);
});
