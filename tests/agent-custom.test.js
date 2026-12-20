const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const customAgents = require('../src/main/custom-agents');
const providers = require('../src/main/providers');
const { AgentSession } = require('../src/main/agent');

test('custom agents (D5): load .md and .json agent files, project overrides global, and AgentSession applies model/tools/instructions', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-agents-'));
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-home-'));
  const origCallModel = providers.callModel;
  try {
    fs.mkdirSync(path.join(fakeHome, '.drops', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.drops', 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Global reviewer\nmodel: claude-haiku-4-5\ntools: read_file\n---\nGlobal instructions');

    fs.mkdirSync(path.join(root, '.drops', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(root, '.drops', 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Project security reviewer\nmodel: claude-sonnet-4-6\ntools: read_file, grep\n---\nAlways check auth boundaries.');
    fs.writeFileSync(path.join(root, '.drops', 'agents', 'mapper.json'), JSON.stringify({ name: 'mapper', description: 'Maps files', tools: ['glob'], instructions: 'List files only.' }));

    const list = customAgents.loadCustomAgents(root, fakeHome);
    assert.equal(list.length, 2);
    const rev = customAgents.getCustomAgent(root, 'reviewer', fakeHome);
    assert.equal(rev.model, 'claude-sonnet-4-6');
    assert.deepEqual(rev.tools, ['read_file', 'grep']);
    assert.match(rev.instructions, /Always check auth boundaries/);
    assert.match(customAgents.formatCustomAgentsPrompt(root, fakeHome), /reviewer: Project security reviewer/);

    // Verify AgentSession.runTask uses custom agent's model, tools, and instructions
    const seen = [];
    let step = 0;
    providers.callModel = async (opts) => {
      seen.push({ model: opts.model, system: opts.system, tools: (opts.tools || []).map((t) => t.name) });
      step++;
      if (step === 1) {
        return { content: [{ type: 'tool_use', id: 't1', name: 'task', input: { description: 'Review auth', prompt: 'Check login', agent: 'reviewer' } }], model: opts.model, stop_reason: 'tool_use', usage: {} };
      }
      if (step === 2) {
        return { content: [{ type: 'text', text: 'Auth looks solid.' }], model: opts.model, stop_reason: 'end_turn', usage: {} };
      }
      return { content: [{ type: 'text', text: 'Done.' }], model: opts.model, stop_reason: 'end_turn', usage: {} };
    };
    const data = {
      id: 'c-agent', title: 'Custom', projectDir: root, mode: 'ask',
      messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {},
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 },
    };
    const session = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false, completionAudit: false, evidenceCheck: false, uiCheck: false }), getApiKey: () => 'x', getGeminiKey: () => null });
    await session.send('run reviewer', { model: 'claude-opus-5-5', effort: 'low', mode: 'ask' });
    session.dispose();

    const subCall = seen.find((s) => s.model === 'claude-sonnet-4-6');
    assert.ok(subCall, 'sub-agent must use custom agent model');
    assert.deepEqual(subCall.tools.sort(), ['grep', 'read_file']);
    assert.match(subCall.system, /Always check auth boundaries/);
  } finally {
    providers.callModel = origCallModel;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});
