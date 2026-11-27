const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyWebhook } = require('../webhook');

test('rejects missing header, wrong prefix, or non-hex', () => {
  assert.equal(verifyWebhook('hi', '', 'sec'), false);
  assert.equal(verifyWebhook('hi', null, 'sec'), false);
  assert.equal(verifyWebhook('hi', 'md5=abcd', 'sec'), false);
});
