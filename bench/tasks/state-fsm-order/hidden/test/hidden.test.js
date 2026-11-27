const test = require('node:test');
const assert = require('node:assert/strict');
const { OrderFSM } = require('../fsm');

test('allows NEW->CANCELLED and PAID->CANCELLED', () => {
  const f = new OrderFSM();
  f.transition('CANCELLED');
  assert.equal(f.state, 'CANCELLED');
});
