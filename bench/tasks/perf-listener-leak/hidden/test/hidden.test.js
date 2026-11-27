const test = require('node:test');
const assert = require('node:assert/strict');
const { TopicStore } = require('../emitter');

test('idempotent unsubscribe does not remove other listeners', () => {
  const st = new TopicStore();
  const u1 = st.subscribe('a', () => {});
  st.subscribe('a', () => {});
  u1(); u1();
  assert.equal(st.listenerCount('a'), 1);
});
