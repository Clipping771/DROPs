const test = require('node:test');
const assert = require('node:assert/strict');
const { topoSort } = require('../topo');

test('sorts dependencies first with lexicographic tie-breaking and detects cycles', () => {
  assert.deepEqual(topoSort({ b: ['a'], c: [], a: [] }), ['a', 'b', 'c']);
  assert.throws(() => topoSort({ a: ['b'], b: ['a'] }), /cycle/i);
});
