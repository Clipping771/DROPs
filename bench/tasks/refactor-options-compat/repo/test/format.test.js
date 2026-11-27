const test = require('node:test');
const assert = require('node:assert/strict');
const { formatPrice } = require('../format');

test('supports both positional args and options object', () => {
  assert.equal(formatPrice(12.5, 'EUR', 2), 'EUR 12.50');
  assert.equal(formatPrice(12.5, { currency: 'GBP', decimals: 1, symbol: '£' }), '£12.5');
  assert.equal(formatPrice(5, { decimals: 0 }), 'USD 5');
});
