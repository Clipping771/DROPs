import test from 'node:test';
import assert from 'node:assert/strict';
import { PluginRegistry } from '../registry.ts';
import { bootPlugins } from '../loader.ts';

test('boots dependencies before dependents and detects cycles', () => {
  const reg = new PluginRegistry();
  const booted: string[] = [];
  reg.register({ name: 'api', deps: ['db'], init: () => booted.push('api') });
  reg.register({ name: 'db', deps: [], init: () => booted.push('db') });
  assert.deepEqual(bootPlugins(reg, {}), ['db', 'api']);
  assert.deepEqual(booted, ['db', 'api']);
  reg.register({ name: 'a', deps: ['b'], init: () => {} });
  reg.register({ name: 'b', deps: ['a'], init: () => {} });
  assert.throws(() => reg.resolveOrder(), /cycle/i);
});
