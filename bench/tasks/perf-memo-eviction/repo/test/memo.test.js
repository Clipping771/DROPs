const test = require('node:test');
const assert = require('node:assert/strict');
const { memoize } = require('../memo');

test('enforces maxSize LRU eviction and multi-arg key', () => {
  let calls = 0;
  const add = memoize((a, b) => { calls++; return a + b; }, { maxSize: 2, ttlMs: 5000 });
  assert.equal(add(1, 2), 3);
  assert.equal(add(1, 3), 4);
  assert.equal(add(1, 2), 3);
  assert.equal(calls, 2);
  add(5, 5);
  add(1, 3);
  assert.equal(calls, 4);

  let c2 = 0;
  const f1 = memoize((a, b) => { c2++; return `${a}:${b}`; }, { maxSize: 1, ttlMs: 5000 });
  assert.equal(f1(1, 2), '1:2');
  assert.equal(f1('1', '2'), '1:2');
  assert.equal(c2, 2);
  assert.equal(f1('1', '2'), '1:2');
  assert.equal(c2, 2);
});
