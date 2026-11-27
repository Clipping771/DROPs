const test = require('node:test');
const assert = require('node:assert/strict');
const { HistoryStore } = require('../history');

test('truncates redo on push and isolates snapshots', () => {
  const s = new HistoryStore({ count: 1 }, 3);
  const obj = { count: 2 };
  s.push(obj);
  obj.count = 999;
  assert.equal(s.current().count, 2);
  s.undo();
  s.push({ count: 3 });
  assert.equal(s.redo().count, 3);
});
