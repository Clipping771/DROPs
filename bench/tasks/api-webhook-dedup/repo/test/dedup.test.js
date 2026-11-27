const test = require('node:test');
const assert = require('node:assert/strict');
const { WebhookProcessor } = require('../dedup');

test('dedups concurrent duplicates and allows retry after handler failure', async () => {
  let runs = 0;
  const wp = new WebhookProcessor(async (e) => { runs++; await new Promise((r) => setTimeout(r, 20)); if (e.fail) throw new Error('err'); return 'ok'; });
  const [a, b] = await Promise.all([wp.process({ id: 'e1' }), wp.process({ id: 'e1' })]);
  assert.equal(runs, 1);
  assert.equal(a.duplicate || b.duplicate, true);
  await assert.rejects(() => wp.process({ id: 'e2', fail: true }), /err/);
  const retry = await wp.process({ id: 'e2', fail: false });
  assert.equal(retry.duplicate, false);
});
