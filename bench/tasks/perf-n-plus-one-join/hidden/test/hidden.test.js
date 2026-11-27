const test = require('node:test');
const assert = require('node:assert/strict');
const { enrichOrders } = require('../catalog');

test('handles missing product gracefully', () => {
  const out = enrichOrders([{ id: 1, productId: 99, qty: 2 }], []);
  assert.deepEqual(out, [{ id: 1, productId: 99, qty: 2, productName: 'Unknown', total: 0 }]);
});
