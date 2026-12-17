const test = require('node:test');
const assert = require('node:assert/strict');
const { MiniCache } = require('../src/cache');
test('MiniCache evicts least recently used entry', () => {
  const c = new MiniCache(2);
  c.set('a', 1); c.set('b', 2);
  assert.equal(c.get('a'), 1);
  c.set('c', 3);
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('a'), 1);
  assert.equal(c.get('c'), 3);
});
