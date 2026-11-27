const test = require('node:test');
const assert = require('node:assert/strict');
const { OptimisticStore } = require('../optimistic');

test('later committed value on same key is not overwritten by earlier failure', async () => {
  const s = new OptimisticStore({ a: 0 });
  const p1 = s.mutate({ a: 1 }, async () => { await new Promise((r) => setTimeout(r, 30)); throw new Error('fail'); });
  const p2 = s.mutate({ a: 2 }, async () => { await new Promise((r) => setTimeout(r, 10)); });
  await p2;
  await assert.rejects(() => p1);
  assert.equal(s.state.a, 2);
});
