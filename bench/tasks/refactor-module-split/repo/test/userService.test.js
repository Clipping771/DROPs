const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../userService');
const val = require('../validators');

test('extracts validators.js and preserves userService.js exports', () => {
  assert.equal(typeof val.validateEmail, 'function');
  assert.equal(typeof val.hashPassword, 'function');
  assert.equal(svc.validateEmail, val.validateEmail);
  assert.equal(svc.validateEmail('a@b'), false);
  assert.equal(svc.validateEmail('a b@c.com'), false);
  assert.equal(svc.validateEmail('a@b.com'), true);
});
