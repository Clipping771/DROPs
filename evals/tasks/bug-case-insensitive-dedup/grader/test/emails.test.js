const test = require('node:test');
const assert = require('node:assert/strict');
const { dedupeEmails } = require('../src/emails');
test('dedupeEmails ignores case and preserves first seen', () => {
  assert.deepEqual(dedupeEmails(['Alice@Example.com', 'bob@example.com', 'alice@example.com']), ['Alice@Example.com', 'bob@example.com']);
});
