const test = require('node:test');
const assert = require('node:assert/strict');
const { CircuitBreaker } = require('../breaker');

test('failed HALF_OPEN probe reopens circuit', async () => {
  const cb = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 20 });
  await assert.rejects(() => cb.exec(async () => { throw new Error('fail'); }));
  await new Promise((r) => setTimeout(r, 30));
  await assert.rejects(() => cb.exec(async () => { throw new Error('probe fail'); }));
  assert.equal(cb.state, 'OPEN');
});
