const test = require('node:test');
const assert = require('node:assert/strict');
const { computeOrderTotal } = require('../src/pricing');
const { buildInvoice } = require('../src/invoice');
test('invoice computes total', () => {
  assert.equal(computeOrderTotal([{ price: 5, qty: 2 }]), 10);
  assert.deepEqual(buildInvoice([{ price: 5, qty: 2 }]), { total: 10, count: 1 });
});
