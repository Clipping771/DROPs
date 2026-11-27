const test = require('node:test');
const assert = require('node:assert/strict');
const { AsyncBatcher } = require('../batcher');

test('close waits for inflight flush and clears timers', async () => {
  const batches = [];
  const b = new AsyncBatcher(async (items) => { await new Promise((r) => setTimeout(r, 20)); batches.push(items); }, { maxSize: 2, maxWaitMs: 30 });
  b.push(1); b.push(2); b.push(3);
  await b.close();
  await b.close();
  assert.deepEqual(batches.flat(), [1, 2, 3]);
  assert.throws(() => b.push(4), /closed/i);
});
