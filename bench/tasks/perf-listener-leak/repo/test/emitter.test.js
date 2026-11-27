const test = require('node:test');
const assert = require('node:assert/strict');
const { TopicStore } = require('../emitter');

test('unsubscribe removes listener and stays fast at 10k cycles', () => {
  const st = new TopicStore();
  const t0 = Date.now();
  for (let i = 0; i < 10000; i++) {
    const unsub = st.subscribe('ev', () => {});
    unsub();
  }
  assert.equal(st.listenerCount('ev'), 0);
  assert.ok(Date.now() - t0 < 150);
});
