const test = require('node:test');
const assert = require('node:assert/strict');
const { SingleflightCache } = require('../singleflight');

test('coalesces concurrent calls for same key', async () => {
  const sf = new SingleflightCache();
  let runs = 0;
  const loader = async () => { runs++; await new Promise((r) => setTimeout(r, 25)); return 99; };
  const res = await Promise.all([sf.getOrLoad('k', loader), sf.getOrLoad('k', loader), sf.getOrLoad('k', loader)]);
  assert.deepEqual(res, [99, 99, 99]);
  assert.equal(runs, 1);
});
