// What DROPs sends to the current Claude models. A stand-in client records the request; nothing leaves the computer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const providers = require('../src/main/providers');

/** The requests one turn sends. `refuse` lets the first one fail the way the API reports an option it does not know. */
async function sentBy(model, refuse = '') {
  const sent = [], { BadRequestError } = require('@anthropic-ai/sdk');
  await providers.anthropicTurn({ model, system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [], effort: 'low', emit() {}, deps: { getSettings: () => ({}) }, state: {},
    _client: { beta: { messages: { stream(p) {
      sent.push(p);
      if (refuse && sent.length === 1) throw new BadRequestError(400, { error: { message: refuse } }, refuse, new Headers());
      return { async *[Symbol.asyncIterator]() { yield { type: 'message_start', message: { model } }; }, finalMessage: async () => ({ content: [{ type: 'text', text: 'ok' }], model, stop_reason: 'end_turn', usage: {} }) };
    } } } } });
  return sent;
}

test('the 5.6 models are known: window and price', () => {
  for (const [model, price] of [['claude-opus-5-6', 24], ['claude-sonnet-5-6', 12]]) {
    assert.equal(providers.contextWindow(model, {}), 1_000_000, model);
    assert.equal(providers.costOf(model, { input_tokens: 1e6, output_tokens: 1e6 }), price, model);
  }
});

test('the cost of a long session is counted as it is billed: cached text, and the higher price of a long Haiku prompt', () => {
  const near = (model, usage, usd) => assert.ok(Math.abs(providers.costOf(model, usage) - usd) < 1e-9, `${model}: ${providers.costOf(model, usage)}, expected ${usd}`);
  for (const [model, usd] of [['claude-opus-5-6', 0.2], ['claude-opus-5-5', 0.2], ['claude-sonnet-5-6', 0.1], ['claude-sonnet-5-5', 0.1], ['claude-fable-5-2', 0.2]]) near(model, { cache_read_input_tokens: 1e6 }, usd);
  near('claude-opus-5-6', { cache_creation_input_tokens: 1e6 }, 5);
  near('claude-haiku-5-5', { input_tokens: 100_000, output_tokens: 1000 }, 0.0105);
  near('claude-haiku-5-5', { input_tokens: 100_001, output_tokens: 1000 }, 0.0525005);
  // The whole prompt counts, also the part that came from the cache.
  near('claude-haiku-5-5', { input_tokens: 1000, cache_read_input_tokens: 150_000 }, 0.0005 + 0.0075);
});

test('a packed conversation is no error for a model that ties its thinking to it', async () => {
  for (const model of ['claude-opus-5-6', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']) {
    const [p] = await sentBy(model);
    assert.deepEqual(p.thinking.block_binding, { prefix_mismatch_behavior: 'drop_block' }, model);
    assert.ok(p.betas.includes('thinking-binding-controls-2026-08-01'), model);
  }
  const [old] = await sentBy('claude-opus-5');
  assert.equal(old.thinking.block_binding, undefined);
  assert.equal(old.betas, undefined);
});

test('an endpoint that does not know the option gets the request without it', async () => {
  const [, again] = await sentBy('claude-opus-5-6', 'thinking.block_binding: Extra inputs are not permitted');
  assert.equal(again.thinking.block_binding, undefined);
  assert.equal(again.betas, undefined);
});
