const test = require('node:test');
const assert = require('node:assert/strict');
const { AsyncBatcher } = require('../batcher');

test('rejects push after close', async () => {
  const b = new AsyncBatcher(async () => {});
  await b.close();
  assert.throws(() => b.push(1), /closed/i);
});
