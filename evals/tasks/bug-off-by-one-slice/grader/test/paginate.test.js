const test = require('node:test');
const assert = require('node:assert/strict');
const { paginate } = require('../src/paginate');
test('paginate returns 1-indexed pages', () => {
  assert.deepEqual(paginate([1, 2, 3, 4, 5], 1, 2), [1, 2]);
  assert.deepEqual(paginate([1, 2, 3, 4, 5], 2, 2), [3, 4]);
  assert.deepEqual(paginate([1, 2, 3, 4, 5], 3, 2), [5]);
});
