const test = require('node:test');
const assert = require('node:assert/strict');
const { isValidTag, escapeAttr, safeUrl } = require('../sanitize');

test('isValidTag runs in linear time on adversarial input and safeUrl blocks javascript:', () => {
  const t0 = Date.now();
  assert.equal(isValidTag('a'.repeat(24) + '!'), false);
  assert.ok(Date.now() - t0 < 50, 'must not suffer ReDoS');
  assert.equal(safeUrl('  JaVaScRiPt:alert(1)'), '');
  assert.match(escapeAttr("' onclick='alert(1)"), /&#39;|&#x27;/);
});
