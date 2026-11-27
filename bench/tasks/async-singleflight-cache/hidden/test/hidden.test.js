const test = require('node:test');
const assert = require('node:assert/strict');
const { SingleflightCache } = require('../singleflight');

test('failed inflight load does not poison subsequent retry', async () => {
  const sf = new SingleflightCache();
  let n = 0;
  const flaky = async () => { n++; if (n === 1) throw new Error('temp'); return 'ok'; };
  await assert.rejects(() => Promise.all([sf.getOrLoad('x', flaky), sf.getOrLoad('x', flaky)]), /temp/);
  assert.equal(await sf.getOrLoad('x', flaky), 'ok');
  assert.equal(n, 2);
});
