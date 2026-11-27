const test = require('node:test');
const assert = require('node:assert/strict');
const { matchesCron } = require('../cron');

test('matches steps, ranges, lists, and Sunday 0/7', () => {
  const sun = new Date('2026-11-22T14:30:00Z');
  assert.equal(matchesCron('*/15 14 * * 0', sun), true);
  assert.equal(matchesCron('30 10-16 * * 7', sun), true);
  assert.equal(matchesCron('0,30 14 * * 1-5', sun), false);
  assert.equal(matchesCron('0 0 1 1 *', new Date('2026-01-01T00:00:00Z')), true);
  assert.equal(matchesCron('59 23 31 12 *', new Date('2026-12-31T23:59:00Z')), true);
  assert.throws(() => matchesCron('* *', sun), /invalid/i);
  assert.throws(() => matchesCron('* * * * * *', sun), /invalid/i);
});
