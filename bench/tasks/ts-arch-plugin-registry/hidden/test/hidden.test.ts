import test from 'node:test';
import assert from 'node:assert/strict';
import { PluginRegistry } from '../registry.ts';

test('rejects missing dependency and handles diamond graph', () => {
  const reg = new PluginRegistry();
  reg.register({ name: 'd', deps: ['b', 'c'], init: () => {} });
  reg.register({ name: 'b', deps: ['a'], init: () => {} });
  reg.register({ name: 'c', deps: ['a'], init: () => {} });
  reg.register({ name: 'a', deps: [], init: () => {} });
  const order = reg.resolveOrder();
  assert.equal(order[0], 'a');
  assert.equal(order[3], 'd');
  reg.register({ name: 'broken', deps: ['nope'], init: () => {} });
  assert.throws(() => reg.resolveOrder(), /missing|unknown/i);
});
