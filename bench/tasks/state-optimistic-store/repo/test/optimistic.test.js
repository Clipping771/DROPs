const test = require('node:test');
const assert = require('node:assert/strict');
const { OptimisticStore } = require('../optimistic');

test('rolling back mutation 1 preserves committed mutation 2', async () => {
  const s = new OptimisticStore({ a: 0, b: 0 });
  const p1 = s.mutate({ a: 1 }, async () => { await new Promise((r) => setTimeout(r, 30)); throw new Error('fail1'); });
  const p2 = s.mutate({ b: 2 }, async () => { await new Promise((r) => setTimeout(r, 10)); });
  await p2;
  await assert.rejects(() => p1, /fail1/);
  assert.deepEqual(s.state, { a: 0, b: 2 });
});
