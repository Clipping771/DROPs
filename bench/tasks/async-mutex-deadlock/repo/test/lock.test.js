const test = require('node:test');
const assert = require('node:assert/strict');
const { KeyedMutex } = require('../lock');

test('releases lock on throw and avoids AB/BA deadlock', async () => {
  const m = new KeyedMutex();
  await assert.rejects(() => m.withLock('a', async () => { throw new Error('fail'); }), /fail/);
  assert.equal(await m.withLock('a', async () => 'ok'), 'ok');
  const [r1, r2] = await Promise.all([
    m.lockMany(['x', 'y'], async () => { await new Promise((r) => setTimeout(r, 15)); return 1; }),
    m.lockMany(['y', 'x'], async () => 2),
  ]);
  assert.deepEqual([r1, r2], [1, 2]);
});
