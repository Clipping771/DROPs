const test = require('node:test');
const assert = require('node:assert/strict');
const { KeyedMutex } = require('../lock');

test('handles duplicate keys and >2 keys in lockMany', async () => {
  const m = new KeyedMutex();
  const v = await m.lockMany(['c', 'a', 'b', 'a'], async () => 7);
  assert.equal(v, 7);
});
