const test = require('node:test');
const assert = require('node:assert/strict');
const { splitEvenly, sumEntries } = require('../ledger');

test('splitEvenly sums to exact total and sumEntries has no float drift', () => {
  const parts = splitEvenly(10, 3);
  assert.deepEqual(parts, [3.34, 3.33, 3.33]);
  assert.equal(sumEntries(parts), 10);
  assert.equal(sumEntries([0.1, 0.2]), 0.3);
});
