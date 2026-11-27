const test = require('node:test');
const assert = require('node:assert/strict');
const { topoSort } = require('../topo');

test('detects self-loop and handles isolated nodes deterministically', () => {
  assert.throws(() => topoSort({ x: ['x'] }), /cycle/i);
  assert.deepEqual(topoSort({ z: [], m: [], a: [] }), ['a', 'm', 'z']);
});
