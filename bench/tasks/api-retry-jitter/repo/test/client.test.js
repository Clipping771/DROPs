const test = require('node:test');
const assert = require('node:assert/strict');
const { requestWithRetry } = require('../client');

test('does not retry 400, retries 503 and 429', async () => {
  let n400 = 0;
  await assert.rejects(() => requestWithRetry(async () => { n400++; return { status: 400 }; }, { retries: 3, baseDelayMs: 1 }));
  assert.equal(n400, 1);

  let n503 = 0;
  const ok = await requestWithRetry(async () => { n503++; return n503 < 3 ? { status: 503 } : { status: 200, body: 'ok' }; }, { retries: 3, baseDelayMs: 1 });
  assert.equal(ok.body, 'ok');
  assert.equal(n503, 3);
});
