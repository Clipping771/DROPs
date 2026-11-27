import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../bus.ts';

test('unsubscribing inside emit does not skip next listener', () => {
  const bus = new EventBus();
  const calls: string[] = [];
  let sub1: { unsubscribe(): void };
  sub1 = bus.on('tick', () => { calls.push('1'); sub1.unsubscribe(); });
  bus.on('tick', () => calls.push('2'));
  bus.emit('tick', null);
  bus.emit('tick', null);
  assert.deepEqual(calls, ['1', '2', '2']);
});
