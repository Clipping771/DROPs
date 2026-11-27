const test = require('node:test');
const assert = require('node:assert/strict');
const { HistoryStore } = require('../history');

test('enforces maxHistory', () => {
  const s = new HistoryStore({ n: 0 }, 2);
  s.push({ n: 1 }); s.push({ n: 2 }); s.push({ n: 3 });
  assert.equal(s.undo().n, 2);
  assert.equal(s.undo().n, 2);
});
