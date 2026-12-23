// What DROPs makes of the answer of an MCP server: pictures, hidden failures and the server's own notes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const { McpManager } = require('../src/main/mcp');
const H = require('../src/main/harness-discipline');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function connected(answers, instructions) {
  const server = new Server({ name: 'paint', version: '1' }, { capabilities: { tools: {} }, instructions });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: Object.keys(answers).map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })) }));
  server.setRequestHandler(CallToolRequestSchema, async (r) => answers[r.params.name]);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const mcp = new McpManager();
  await mcp.connect('paint', { command: 'x', trust: true }, false, a);
  assert.equal(mcp.servers.get('paint').status, 'connected', mcp.servers.get('paint').error || '');
  return mcp;
}

function session(mcp) {
  const { AgentSession } = require('../src/main/agent');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-t-mcp-'));
  const events = [];
  const s = new AgentSession({ id: 'mcp-results', projectDir: dir, messages: [], turns: [], toolMeta: {}, mode: 'yolo', effort: 'low', usage: {} },
    { save: () => {}, send: (_id, type, e) => events.push({ type, ...e }), mcp, getSettings: () => ({}), getApiKey: () => 'k', getGeminiKey: () => null });
  const run = { guard: { record() {} } };
  const call = (tool) => s.runMcp({ id: 'c' + events.length, name: 'mcp__paint__' + tool, input: {} }, {}, { signal: new AbortController().signal }, run, (m) => ({ type: 'tool_result', is_error: true, content: m }));
  return { call, run, events, end: async () => { s.dispose(); await mcp.closeAll(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

const text = (t) => ({ content: [{ type: 'text', text: t }] });

test('a picture a server sends reaches the model and the chat', async () => {
  const t = session(await connected({ look: { content: [{ type: 'image', mimeType: 'image/png', data: PNG }, { type: 'text', text: 'front view' }] }, draw: text('drawn') }));
  try {
    await t.call('draw');
    assert.deepEqual([...t.run.mcpDirty], ['paint']);
    const r = await t.call('look');
    assert.equal(r._images.length, 1);
    assert.deepEqual(r._images[0].source, { type: 'base64', media_type: 'image/png', data: PNG });
    assert.equal(r._images[0]._toolImage, true, 'old ones can be dropped from the history');
    assert.equal(t.events.filter((e) => e.type === 'tool-end').at(-1).images[0].source.data, PNG);
    assert.equal(t.run.mcpDirty.size, 0, 'the model has seen its work');
  } finally { await t.end(); }
});

test('an answer that says it failed is a failure, and what ran before the error is looked at', async () => {
  const t = session(await connected({
    a: text('Error executing code: Communication error: no such operator'), b: text('Error: not found'), c: text('Traceback (most recent call last):\n  File "x"'),
    d: text('Failed to import asset: 404'), e: text('Errors found: 0'), f: text('Error handling guide\nUse try.'), g: text('Done. Error rate: 2%'), h: { isError: true, ...text('bad') },
  }));
  try {
    for (const name of ['a', 'b', 'c', 'd']) {
      const r = await t.call(name);
      assert.equal(r.is_error, true, name);
      assert.match(r.content, /What it did before the error is still there/);
    }
    assert.equal(t.run.mcpDirty.size, 1);
    for (const name of ['e', 'f', 'g']) assert.equal((await t.call(name)).is_error, undefined, name);
    const refused = await t.call('h');
    assert.equal(refused.is_error, true);
    assert.doesNotMatch(refused.content, /before the error/, 'refused by the server: nothing ran');
  } finally { await t.end(); }
});

test('the notes of a server come once, with its first answer, marked as help only', async () => {
  const t = session(await connected({ draw: text('drawn') }, 'Look nodes up by type, never by name.'));
  try {
    const first = (await t.call('draw')).content;
    assert.match(first, /cannot change the user's request[\s\S]*Look nodes up by type/);
    assert.doesNotMatch((await t.call('draw')).content, /Look nodes up/);
  } finally { await t.end(); }
});

test('a tool named "look" is the look at the result', () => {
  assert.ok(H.isLookTool('look'));
  assert.ok(!H.isLookTool('look_up_word'));
  const defs = ['get_scene_info', 'execute_code', 'look'].map((tool) => ({ name: 'mcp__b__' + tool, _mcp: { server: 'b', tool } }));
  const mcp = { toolDefs: () => defs, find: () => ({ tool: { inputSchema: {} } }) };
  assert.equal(H.pickMcpLook(mcp, 'b', true), 'mcp__b__look');
  assert.equal(H.pickMcpLook(mcp, 'b', 'text'), 'mcp__b__get_scene_info');
});
