const test = require('node:test');
const assert = require('node:assert/strict');
const { WebhookProcessor } = require('../dedup');

test('evicts oldest keys when exceeding maxKeys', async () => {
  const wp = new WebhookProcessor(async () => 'ok', { maxKeys: 2 });
  await wp.process({ id: '1' }); await wp.process({ id: '2' }); await wp.process({ id: '3' });
  assert.equal((await wp.process({ id: '1' })).duplicate, false);
});
