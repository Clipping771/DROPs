const test = require('node:test');
const assert = require('node:assert/strict');
const { formatReceipt } = require('../src/receipt');
test('formatReceipt supports default USD and custom currency', () => {
  assert.equal(formatReceipt(1250), 'Total: USD 12.50');
  assert.equal(formatReceipt(1250, 'EUR'), 'Total: EUR 12.50');
});
