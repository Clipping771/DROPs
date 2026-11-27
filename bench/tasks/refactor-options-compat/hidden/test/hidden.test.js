const test = require('node:test');
const assert = require('node:assert/strict');
const { formatPrice } = require('../format');

test('handles null options and default positional call', () => {
  assert.equal(formatPrice(7), 'USD 7.00');
  assert.equal(formatPrice(7, undefined), 'USD 7.00');
});
