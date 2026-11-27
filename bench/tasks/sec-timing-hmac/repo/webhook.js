const crypto = require('crypto');
function verifyWebhook(payload, headerSig, secret) {
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return headerSig === expected;
}
module.exports = { verifyWebhook };
