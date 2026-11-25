const test = require('node:test');
const assert = require('node:assert/strict');
const { computeTotal } = require('../invoice');

test('applies discount before tax and clamps invalid discount', () => {
  assert.equal(computeTotal([{ price: 100, qty: 1 }], { discountPercent: 20, taxRate: 0.1 }), 88);
  assert.equal(computeTotal([{ price: 50, qty: 2 }], { discountPercent: -10, taxRate: 0.1 }), 110);
});
