const test = require('node:test');
const assert = require('node:assert/strict');
const { KvStorage } = require('../storage');

test('callback receives error on missing key without unhandled rejection', async () => {
  const kv = new KvStorage();
  await new Promise((res) => kv.getItem('none', (e) => { assert.match(e.message, /Not found/); res(); }));
});
