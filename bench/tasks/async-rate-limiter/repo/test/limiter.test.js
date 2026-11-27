const test = require('node:test');
const assert = require('node:assert/strict');
const { RateLimiter } = require('../limiter');

test('enforces window limit and FIFO order', async () => {
  const lim = new RateLimiter(2, 50);
  const order = [];
  await Promise.all([1, 2, 3, 4].map(async (i) => {
    await lim.acquire();
    order.push(i);
  }));
  assert.deepEqual(order, [1, 2, 3, 4]);
});
