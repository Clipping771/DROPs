const test = require('node:test');
const assert = require('node:assert/strict');
const { KvStorage } = require('../storage');

test('supports both async/await and legacy callbacks', async () => {
  const kv = new KvStorage();
  await kv.setItem('a', 123);
  assert.equal(await kv.getItem('a'), 123);
  await assert.rejects(() => kv.getItem('missing'), /Not found/);
  await new Promise((res, rej) => kv.getItem('a', (e, v) => (e ? rej(e) : (assert.equal(v, 123), res()))));
});
