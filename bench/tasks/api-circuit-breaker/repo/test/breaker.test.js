const test = require('node:test');
const assert = require('node:assert/strict');
const { CircuitBreaker } = require('../breaker');

test('transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED', async () => {
  const cb = new CircuitBreaker({ failureThreshold: 2, cooldownMs: 30 });
  await assert.rejects(() => cb.exec(async () => { throw new Error('1'); }));
  await assert.rejects(() => cb.exec(async () => { throw new Error('2'); }));
  assert.equal(cb.state, 'OPEN');
  await assert.rejects(() => cb.exec(async () => 'x'), /OPEN/);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(await cb.exec(async () => 'recovered'), 'recovered');
  assert.equal(cb.state, 'CLOSED');
});
