const test = require('node:test');
const assert = require('node:assert/strict');
const { OrderFSM } = require('../fsm');

test('enforces valid transitions and payment guard', () => {
  const f = new OrderFSM();
  const log = [];
  f.onTransition((a, b) => log.push(a + '->' + b));
  assert.throws(() => f.transition('SHIPPED'), /illegal|invalid/i);
  assert.throws(() => f.transition('PAID', { paid: false }), /guard|paid/i);
  assert.equal(log.length, 0);
  f.transition('PAID', { paid: true });
  f.transition('SHIPPED');
  assert.throws(() => f.transition('CANCELLED'), /illegal|invalid/i);
  assert.deepEqual(log, ['NEW->PAID', 'PAID->SHIPPED']);
});
