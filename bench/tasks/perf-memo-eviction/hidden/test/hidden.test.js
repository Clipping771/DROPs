const test = require('node:test');
const assert = require('node:assert/strict');
const { memoize } = require('../memo');

test('expires entries after ttlMs', async () => {
  let calls = 0;
  const f = memoize((x) => (++calls) + x, { maxSize: 10, ttlMs: 30 });
  assert.equal(f(1), 2);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(f(1), 3);
});
