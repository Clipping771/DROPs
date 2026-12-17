const test = require('node:test');
const assert = require('node:assert/strict');
const { signup } = require('../src/signup');
const { invite } = require('../src/invite');
test('signup and invite validate user consistently', () => {
  assert.deepEqual(signup({ email: 'A@B.com', age: 20 }), { ok: true, email: 'a@b.com' });
  assert.deepEqual(invite({ email: 'A@B.com', age: 20 }), { invited: 'a@b.com' });
  assert.throws(() => signup({ email: 'bad', age: 20 }), /Invalid email/);
  assert.throws(() => invite({ email: 'a@b.com', age: 10 }), /Invalid age/);
});
