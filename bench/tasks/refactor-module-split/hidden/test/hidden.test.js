const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../userService');

test('createUser validates and hashes', () => {
  assert.throws(() => svc.createUser('bad@host', '123'), /Invalid email/);
  const u = svc.createUser('u@example.com', 'secret');
  assert.equal(u.hash.length, 64);
});
