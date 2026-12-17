const test = require('node:test');
const assert = require('node:assert/strict');
const { RateLimiter } = require('../src/limiter');
test('RateLimiter enforces sliding window', () => {
  const r = new RateLimiter(2, 1000);
  assert.equal(r.allow('u1', 100), true);
  assert.equal(r.allow('u1', 200), true);
  assert.equal(r.allow('u1', 300), false);
  assert.equal(r.allow('u1', 1101), true);
});
