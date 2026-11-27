import test from 'node:test';
import assert from 'node:assert/strict';
import { Pipeline } from '../pipeline.ts';

test('downstream rejection propagates through outer catch', async () => {
  let caught = '';
  const p = new Pipeline();
  p.use(async (_c, next) => { try { await next(); } catch (e: any) { caught = e.message; } });
  p.use(async () => { throw new Error('boom'); });
  await p.run({ input: 'x', trace: [] });
  assert.equal(caught, 'boom');
});
