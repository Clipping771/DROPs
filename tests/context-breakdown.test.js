const { test } = require('node:test');
const assert = require('node:assert/strict');
const { contextBreakdown } = require('../src/main/context-breakdown');

test('contextBreakdown: categorizes system, tools, user, assistant, toolCalls, toolResults, and summaries', () => {
  const mockSession = {
    data: {
      model: 'claude-sonnet-4-6',
      usage: { context: 1200 },
      messages: [
        { role: 'user', content: [{ type: 'text', text: 's'.repeat(400) }], _summary: true },
        { role: 'user', content: [{ type: 'text', text: 'u'.repeat(200) }] },
        { role: 'assistant', content: [{ type: 'text', text: 'a'.repeat(160) }, { type: 'tool_use', name: 'read_file', input: { path: 'a.js' } }] },
        { role: 'user', content: [{ type: 'tool_result', content: 'r'.repeat(800) }] },
      ],
    },
    settings: () => ({}),
    stableSystemPrompt: () => 'S'.repeat(800),
    dynamicPromptContext: () => 'D'.repeat(400),
    toolDefs: () => [{ name: 'read_file', description: 'Read a file' }],
  };

  const r = contextBreakdown(mockSession);
  assert.equal(r.categories.systemPrompt, 200);
  assert.equal(r.categories.projectContext, 100);
  assert.equal(r.categories.summaries, 100);
  assert.equal(r.categories.userMessages, 50);
  assert.equal(r.categories.assistantText, 40);
  assert.equal(r.categories.toolResults, 200);
  assert.ok(r.categories.tools > 0);
  assert.ok(r.categories.toolCalls > 0);
  assert.equal(r.reportedContext, 1200);
  assert.match(r.summaryText, /System prompt:\s+200 tok/);
  assert.match(r.summaryText, /Tool results:\s+200 tok/);
  assert.match(r.summaryText, /Compacted summaries:\s*100 tok/);
});

test('context: a picture inside a tool result is not counted as text', () => {
  const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(800_000) } };
  const r = require('../src/main/context-breakdown').contextBreakdown({ data: { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: [{ type: 'text', text: 'four' }, picture] }] }] } });
  assert.ok(r.categories.toolResults < 2000, String(r.categories.toolResults));
});
