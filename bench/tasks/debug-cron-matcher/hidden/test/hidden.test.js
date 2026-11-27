const test = require('node:test');
const assert = require('node:assert/strict');
const { matchesCron } = require('../cron');

test('supports range+step 10-30/10 and rejects invalid field count', () => {
  const d = new Date('2026-11-23T09:20:00Z');
  assert.equal(matchesCron('10-30/10 9 23 11 1', d), true);
  assert.throws(() => matchesCron('* * *', d), /invalid/i);
});
