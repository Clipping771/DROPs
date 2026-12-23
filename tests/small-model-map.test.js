'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ctxEngine = require('../src/main/context');
const providers = require('../src/main/providers');
const { dynamicPromptContext } = require('../src/main/agent-prompt');

test('a small model sees as much of the project as its context window allows', (t) => {
  const limits = [];
  t.mock.method(ctxEngine, 'repoMap', (_root, limit) => { limits.push(limit); return ''; });
  let size = 0;
  t.mock.method(providers, 'contextWindow', () => size);
  const session = { data: { id: 'x', projectDir: __dirname, todos: [], messages: [] }, settings: () => ({ lessons: false }) };
  for (const [model, window] of [['ollama:gemma4:4b', 8192], ['ollama:gemma4:4b', 32768], ['ollama:gemma4:4b', 131072], ['claude-opus-5-5', 1_000_000]]) {
    size = window;
    dynamicPromptContext(session, model, 'fix it');
  }
  assert.deepEqual(limits, [3000, 8192, 12000, 12000]);
});

test('the short rules for a small context leave out words, not rules', () => {
  const { stableSystemPrompt } = require('../src/main/agent-prompt');
  const dir = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'drops-t-'));
  try {
    const set = { customProviders: [{ id: 'cp_r', label: 'R', baseURL: 'http://127.0.0.1:9/v1', models: [], context: 32768 }] };
    const text = stableSystemPrompt({ settings: () => set, data: { projectDir: dir, messages: [], mode: 'yolo' }, procs: {}, deps: {}, skillsSection: () => '', isSpecLocked: () => false }, 'cp_r:muse:30b');
    const rules = text.slice(text.indexOf('# Operating procedure'), text.indexOf('# Conversation'));
    for (const rule of [/every requested/i, /placeholder/i, /edge cases/i, /null|empty/i, /in its test folder/i, /both ways|a wrong input/i, /destructive/i, /in parallel/i, /unless you ran them/i]) assert.match(rules, rule);
    assert.ok(rules.length < 2000, `${rules.length} characters`);
    assert.doesNotMatch(rules, /`(?:impact|task|multi_edit|apply_patch)`/, 'names no tool that a small context does not get');
  } finally { require('node:fs').rmSync(dir, { recursive: true, force: true }); }
});
