const test = require('node:test');
const assert = require('node:assert/strict');
const { enrichOrders } = require('../catalog');

test('joins 5000 orders and products in under 100ms', () => {
  const products = Array.from({ length: 5000 }, (_, i) => ({ id: i, name: 'P' + i, price: 2 }));
  const orders = Array.from({ length: 5000 }, (_, i) => ({ id: i, productId: 4999 - i, qty: 3 }));
  const t0 = Date.now();
  const out = enrichOrders(orders, products);
  assert.ok(Date.now() - t0 < 100, 'must be O(N+M)');
  assert.equal(out[0].productName, 'P4999');
  assert.equal(out[0].total, 6);
});
