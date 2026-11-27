const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { verifyWebhook } = require('../webhook');

test('uses timingSafeEqual and handles bad lengths cleanly', () => {
  const src = require('fs').readFileSync(require.resolve('../webhook'), 'utf8');
  assert.match(src, /timingSafeEqual/);
  const sig = 'sha256=' + crypto.createHmac('sha256', 'sec').update('hi').digest('hex');
  assert.equal(verifyWebhook('hi', sig, 'sec'), true);
  assert.equal(verifyWebhook('hi', 'short', 'sec'), false);
});
