const test = require('node:test');
const assert = require('node:assert/strict');
const { requestWithRetry } = require('../client');

test('aborts immediately when signal is aborted', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => requestWithRetry(async () => ({ status: 503 }), { signal: ac.signal, retries: 3 }), /abort/i);
});
