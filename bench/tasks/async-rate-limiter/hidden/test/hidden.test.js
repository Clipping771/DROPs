const test = require('node:test');
const assert = require('node:assert/strict');
const { RateLimiter } = require('../limiter');

test('does not allow > limit within single window', async () => {
  const lim = new RateLimiter(2, 60);
  const t0 = Date.now();
  await lim.acquire(); await lim.acquire(); await lim.acquire();
  assert.ok(Date.now() - t0 >= 45, '3rd acquire must wait for next window');
});
