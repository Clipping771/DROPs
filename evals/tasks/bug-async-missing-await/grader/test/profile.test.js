const test = require('node:test');
const assert = require('node:assert/strict');
const { loadUserProfile } = require('../src/profile');
test('loadUserProfile resolves displayName', async () => {
  assert.deepEqual(await loadUserProfile(7), { id: 7, displayName: 'ADA' });
});
