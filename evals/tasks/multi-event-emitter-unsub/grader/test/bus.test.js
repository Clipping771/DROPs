const test = require('node:test');
const assert = require('node:assert/strict');
const { EventBus } = require('../src/bus');
const { attachWorker } = require('../src/worker');
test('worker stops receiving events after stop()', () => {
  const bus = new EventBus(); const out = [];
  const w = attachWorker(bus, out);
  bus.emit('job', 1); w.stop(); bus.emit('job', 2);
  assert.deepEqual(out, [1]);
});
