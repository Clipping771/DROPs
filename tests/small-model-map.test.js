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
