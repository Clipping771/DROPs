import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../bus.ts';

test('once fires only once and wildcard matches prefix', () => {
  const bus = new EventBus();
  let n = 0;
  bus.once('user:login', () => n++);
  const seen: string[] = [];
  bus.on('user:*', (_p, ev) => seen.push(ev));
  bus.emit('user:login', {});
  bus.emit('user:login', {});
  assert.equal(n, 1);
  assert.deepEqual(seen, ['user:login', 'user:login']);
});
