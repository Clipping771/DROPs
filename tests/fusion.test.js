const test = require('node:test');
const assert = require('node:assert/strict');

const providers = require('../src/main/providers');
const { parseArgs } = require('../src/cli');

test('Fusion pool combines multiple model families and ranks cost accurately', () => {
  const settings = {
    hasAnthropic: true,
    hasGemini: true,
    providers: { openai: { enabled: true } },
    fusionModels: ['custom:hy4-flash:free'],
  };
  const pool = providers.fusionPool(settings);
  const families = new Set(pool.map((c) => c.family));
  assert.ok(families.has('anthropic'));
  assert.ok(families.has('gemini'));
  assert.ok(families.has('openai'));
  assert.ok(families.has('hunyuan'));

  assert.equal(providers.familyOf('custom:claude-haiku-5.5'), 'anthropic');
  assert.equal(providers.familyOf('custom:gpt-6-luna'), 'openai');
  assert.equal(providers.familyOf('custom:deepseek-v4.1-flash'), 'deepseek');

  const freeItem = pool.find((c) => c.model === 'custom:hy4-flash:free');
  assert.equal(freeItem.cost, 0);
});

test('callModel automatically falls back across fusionPool when a model hits 402/503 capacity error', async () => {
  providers.exhaustedUntil.clear();
  const calls = [];
  const requests = [];
  const res = await providers.callModel({
    model: 'custom:model-a',
    retryDelays: [],
    onModel: (event) => requests.push(event),
    deps: {
      getSettings: () => ({
        fusionRouting: true,
        fusionModels: ['custom:model-a', 'custom:model-b'],
      }),
    },
    _callOne: async ({ model }) => {
      calls.push(model);
      if (model === 'custom:model-a') {
        throw Object.assign(new Error('out of credits (402)'), { status: 402 });
      }
      return { content: [{ type: 'text', text: 'ok' }], model, stop_reason: 'end_turn', usage: {} };
    },
  });
  assert.deepEqual(calls, ['custom:model-a', 'custom:model-b']);
  assert.equal(res.model, 'custom:model-b');
  assert.deepEqual(requests.map(({ phase, model }) => [phase, model]), [
    ['requesting', 'custom:model-a'], ['requesting', 'custom:model-b'],
  ]);
  providers.exhaustedUntil.clear();
});

test('Fusion phase routing picks low-cost scout for explore, workhorse for work, and cross-family model on escalate', () => {
  const settings = {
    hasAnthropic: true,
    hasGemini: true,
    providers: { openai: { enabled: true } },
    fusionRouting: true,
  };

  // 1. Explore phase selects lowest-cost scout (gemini-3.5-flash-lite is cheaper than haiku/gpt-4.1-mini)
  const scout = providers.selectFusionModel({ phase: 'explore', tier: 0, settings });
  assert.equal(scout, 'gemini-3.5-flash-lite');

  // 2. Work phase with historical stats prefers cheapest model with >= 80% verified pass rate across ANY family
  const stats = {
    'openai:gpt-4.1::bugfix': { total: 5, passed: 5, totalCost: 0.04 },
    'claude-sonnet-5-5::bugfix': { total: 5, passed: 5, totalCost: 0.15 },
  };
  const workhorse = providers.selectFusionModel({ phase: 'work', tier: 1, category: 'bugfix', settings, stats });
  assert.equal(workhorse, 'openai:gpt-4.1');

  // 3. Blind-spot breaking: when Anthropic fails verification / loops, escalate switches to a DIFFERENT family!
  const tried = new Set(['claude-sonnet-5-5', 'claude-opus-5-5']);
  const switched1 = providers.selectFusionModel({
    phase: 'escalate',
    tier: 2,
    currentModel: 'claude-opus-5-5',
    triedModels: tried,
    settings,
  });
  assert.notEqual(providers.familyOf(switched1), 'anthropic', 'Must switch away from Anthropic to break blind spot');
  assert.ok(['gemini-4-hydrogen', 'openai:gpt-5'].includes(switched1));

  // 4. Subsequent escalation switches to the remaining untried family
  tried.add(switched1);
  const switched2 = providers.selectFusionModel({
    phase: 'escalate',
    tier: 2,
    currentModel: switched1,
    triedModels: tried,
    settings,
  });
  assert.notEqual(providers.familyOf(switched2), providers.familyOf(switched1));
  assert.ok(['gemini-4-hydrogen', 'openai:gpt-5'].includes(switched2));
});

test('resolveConcreteModel and CLI --fusion wire cleanly', () => {
  const settings = { hasAnthropic: true, hasGemini: true };
  const resolved = providers.resolveConcreteModel('fusion', settings);
  assert.ok(resolved && resolved !== 'fusion');

  const a = parseArgs(['--fusion', 'fix flaky test']);
  assert.equal(a.fusion, true);
  assert.equal(a.model, 'fusion');
  assert.equal(a.task, 'fix flaky test');

  const b = parseArgs(['--fusion', 'custom:hy4-flash:free,claude-sonnet-5-5', 'build feature']);
  assert.equal(b.fusion, true);
  assert.deepEqual(b.fusionModels, ['custom:hy4-flash:free', 'claude-sonnet-5-5']);
  assert.equal(b.task, 'build feature');
});
