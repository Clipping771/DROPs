const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchAllPages } = require('../paginate');

test('handles empty first page', async () => {
  assert.deepEqual(await fetchAllPages(async () => ({ items: [], nextCursor: null })), []);
});
