import test from 'node:test';
import assert from 'node:assert/strict';
import { Pipeline } from '../pipeline.ts';

test('executes middleware in onion order and guards double next()', async () => {
  const p = new Pipeline();
  p.use(async (ctx, next) => { ctx.trace.push('a1'); await next(); ctx.trace.push('a2'); });
  p.use(async (ctx, next) => { ctx.trace.push('b1'); await next(); ctx.trace.push('b2'); });
  const out = await p.run({ input: 'hi', trace: [] });
  assert.deepEqual(out.trace, ['a1', 'b1', 'b2', 'a2']);

  const bad = new Pipeline().use(async (_c, next) => { await next(); await next(); });
  await assert.rejects(() => bad.run({ input: 'x', trace: [] }), /multiple times|already called/i);
});
