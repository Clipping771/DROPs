import test from 'node:test';
import assert from 'node:assert/strict';
import { createToken } from '../tokens.ts';
import { Container } from '../container.ts';

test('child scope overrides without mutating parent', () => {
  const envTok = createToken<string>('env');
  const parent = new Container();
  parent.register(envTok, () => 'prod', 'singleton');
  const child = parent.createScope();
  child.register(envTok, () => 'test', 'singleton');
  assert.equal(child.resolve(envTok), 'test');
  assert.equal(parent.resolve(envTok), 'prod');
});
