const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchAllPages } = require('../paginate');

test('collects last page, detects repeated cursor, and respects maxItems', async () => {
  const pages = { null: { items: [1, 2], nextCursor: 'c2' }, c2: { items: [3], nextCursor: null } };
  assert.deepEqual(await fetchAllPages(async (c) => pages[String(c)]), [1, 2, 3]);
  await assert.rejects(() => fetchAllPages(async () => ({ items: [1], nextCursor: 'same' })), /cursor|loop/i);
  assert.deepEqual(await fetchAllPages(async (c) => pages[String(c)], { maxItems: 2 }), [1, 2]);
});
