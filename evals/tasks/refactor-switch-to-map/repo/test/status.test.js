const test = require('node:test');
const assert = require('node:assert/strict');
const { statusLabel } = require('../src/status');
test('statusLabel maps all states', () => {
  assert.equal(statusLabel('pending'), 'Waiting');
  assert.equal(statusLabel('running'), 'In Progress');
  assert.equal(statusLabel('done'), 'Completed');
  assert.equal(statusLabel('failed'), 'Failed');
  assert.equal(statusLabel('other'), 'Unknown');
});
