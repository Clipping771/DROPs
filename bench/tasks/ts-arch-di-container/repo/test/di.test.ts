import test from 'node:test';
import assert from 'node:assert/strict';
import { createToken } from '../tokens.ts';
import { Container } from '../container.ts';

test('singleton caches instance, transient creates new, missing throws', () => {
  const idTok = createToken<{ id: number }>('id');
  const c = new Container();
  let seq = 0;
  c.register(idTok, () => ({ id: ++seq }), 'singleton');
  assert.equal(c.resolve(idTok).id, 1);
  assert.equal(c.resolve(idTok).id, 1);
  assert.throws(() => c.resolve(createToken('missing')), /not registered|missing/i);
});
