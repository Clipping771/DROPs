const { test } = require('node:test');
const assert = require('node:assert/strict');
const providers = require('../src/main/providers');
const { compactSession } = require('../src/main/agent-compaction');

test('/compact focus: passes compactFocus into compaction summary prompt', async () => {
  const realComplete = providers.complete;
  const prompts = [];
  providers.complete = async (opts) => { prompts.push(opts.prompt); return 'Compacted summary'; };
  try {
    const session = {
      data: {
        id: 's-cf',
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'u1' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'a1' }] },
          { role: 'user', content: [{ type: 'text', text: 'u2' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'a2' }] },
          { role: 'user', content: [{ type: 'text', text: 'u3' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'a3' }] },
        ],
        archive: [],
        compactions: [],
        turns: [{ msgIndex: 0, text: 'u1' }, { msgIndex: 2, text: 'u2' }, { msgIndex: 4, text: 'u3' }],
        todos: [],
        usage: {},
      },
      deps: {},
      settings: () => ({}),
      emit: () => {},
      save: () => {},
      accountSubUsage: () => {},
      trackModelRequest: (_label, fn) => fn(() => {}),
    };
    const ok = await compactSession(session, { model: 'claude-sonnet-4-6', compactFocus: 'keep auth token expiry bug' }, new AbortController().signal, 'manual');
    assert.equal(ok, true);
    assert.match(prompts[0], /<user_focus>\nThe user asks to keep above all: keep auth token expiry bug\n<\/user_focus>/);
  } finally {
    providers.complete = realComplete;
  }
});
