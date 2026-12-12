// Run: node --import ./tests/setup.js --test tests/approval-flow.test.js
// Approval prompts and mid-run messages: no repeated prompts for an already-allowed command, a message
// typed while a prompt waits answers it, stale prompts are cleared, and scratch-file cleanup does not
// send the agent into a "verify → clean up → verify again" loop.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

function scripted(script, settings = {}, onEvent = () => {}) {
  const providers = require('../src/main/providers');
  const { AgentSession } = require('../src/main/agent');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-approval-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  let i = 0;
  const orig = providers.callModel;
  providers.callModel = async () => {
    const s = script[i++];
    const content = s ? [{ type: 'tool_use', id: 't' + i, name: s.tool, input: s.input }] : [{ type: 'text', text: 'done' }];
    return { content, model: 'fake', stop_reason: s ? 'tool_use' : 'end_turn', usage: {} };
  };
  const data = { id: 'c', title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const events = [];
  let agent;
  agent = new AgentSession(data, {
    send: (_id, type, p) => { events.push({ type, ...p }); onEvent(agent, type, p); },
    save: () => {}, getSettings: () => ({ autoVerify: false, ...settings }), getApiKey: () => 'x', getGeminiKey: () => null,
  });
  const results = () => data.messages.filter((m) => m.role === 'user' && Array.isArray(m.content)).flatMap((m) => m.content).filter((b) => b.type === 'tool_result');
  const userTexts = () => data.messages.filter((m) => m.role === 'user').flatMap((m) => Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content) }]).filter((b) => b.type === 'text').map((b) => b.text);
  const done = () => { providers.callModel = orig; agent.dispose(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { agent, data, dir, events, results, userTexts, done };
}

// Dynamic invocation is classified as dangerous.
const DYNAMIC = "$n = 'node'; & $n -e \"process.stdout.write('RAN')\"";

test('approval: identical non-risky commands reuse explicit session approval', async () => {
  const command = `node -e "console.log('fixture')"`;
  const perms = [];
  const t = scripted([command, command, command + ' '].map((value) => ({
    tool: 'shell', input: { command: value },
  })), {}, (agent, type, p) => { if (type === 'permission') { perms.push(p); setImmediate(() => agent.respond(p.reqId, 'allow')); } });
  try {
    await t.agent.send('run it', { model: 'claude-opus-5-5', effort: 'low', mode: 'ask' });
    assert.strictEqual(perms.length, 1, 'the identical non-risky command asks only once');
    assert.strictEqual(perms[0].dangerous, false);
  } finally { t.done(); }
});

test('approval: identical risky commands still require approval each time', async () => {
  const perms = [];
  const t = scripted([DYNAMIC, DYNAMIC, DYNAMIC + ' '].map((command) => ({
    tool: 'shell', input: { command },
  })), {}, (agent, type, p) => { if (type === 'permission') { perms.push(p); setImmediate(() => agent.respond(p.reqId, 'allow')); } });
  try {
    await t.agent.send('run it', { model: 'claude-opus-5-5', effort: 'low', mode: 'ask' });
    assert.strictEqual(perms.length, 3, 'each risky invocation asks for a fresh decision');
    assert.ok(perms.every((p) => p.dangerous));
  } finally { t.done(); }
});

test('approval: a denied command is not remembered as allowed', async () => {
  const perms = [];
  const t = scripted([
    { tool: 'shell', input: { command: DYNAMIC } },
    { tool: 'shell', input: { command: DYNAMIC } },
  ], {}, (agent, type, p) => { if (type === 'permission') { perms.push(p); setImmediate(() => agent.respond(p.reqId, 'deny')); } });
  try {
    await t.agent.send('run it', { model: 'claude-opus-5-5', effort: 'low', mode: 'ask' });
    assert.strictEqual(perms.length, 2);
  } finally { t.done(); }
});

test('approval metadata is saved before asking and a restart cannot authorise the pending action', async () => {
  let saved;
  const command = 'node -e "console.log(1)"';
  const t = scripted([{ tool: 'shell', input: { command } }], {}, (agent, type, payload) => {
    if (type !== 'permission') return;
    assert.ok(saved?.approvals[payload.reqId]);
    assert.equal(saved.approvals[payload.reqId].title, payload.approval.title);
    const restored = new agent.constructor({ ...structuredClone(agent.data), activeRun: saved }, { ...agent.deps, save: () => {} });
    assert.equal(restored.pending.has(payload.reqId), false);
    void restored.dispose();
    setImmediate(() => agent.respond(payload.reqId, 'deny'));
  });
  t.agent.deps.save = (data) => {
    saved = structuredClone(data.activeRun);
  };
  try {
    await t.agent.send('Run this command', { model: 'claude-opus-5-5', effort: 'low', mode: 'ask' });
    assert.match(String(t.results()[0].content), /user denied/);
  } finally { t.done(); }
});

test('approval: a message typed while a prompt waits answers it instead of sitting in the queue', async () => {
  const t = scripted([{ tool: 'shell', input: { command: DYNAMIC } }], {},
    (agent, type) => { if (type === 'permission') setImmediate(() => assert.strictEqual(agent.steer('use npm test instead'), true)); });
  try {
    await t.agent.send('run it', { model: 'claude-opus-5-5', effort: 'low', mode: 'ask' });
    assert.match(String(t.results()[0].content), /denied this command\. Their instructions: use npm test instead/);
    const perm = t.events.find((e) => e.type === 'permission');
    const expired = t.events.find((e) => e.type === 'permission-expired');
    assert.ok(expired, 'the stale approval card is told to go away');
    assert.strictEqual(expired.reqId, perm.reqId);
    assert.strictEqual(expired.toolId, perm.toolId);
    assert.ok(t.events.some((e) => e.type === 'steer-delivered'));
    assert.strictEqual(t.agent.steerQueue.length, 0, 'nothing left undelivered');
  } finally { t.done(); }
});

test('approval: switching to Full auto dismisses a pending approval without running the action', async () => {
  const t = scripted([{ tool: 'shell', input: { command: DYNAMIC } }], {}, (agent, type) => {
    if (type !== 'permission') return;
    agent.data.mode = 'yolo';
    agent.skipPendingApprovals();
  });
  try {
    await t.agent.send('run it', { model: 'claude-opus-5-5', effort: 'low', mode: 'ask' });
    assert.ok(t.events.some((e) => e.type === 'permission-expired'));
    assert.match(t.results()[0].content, /Full auto skipped this action/);
    assert.equal(t.agent.pending.size, 0);
  } finally { t.done(); }
});

test('approval: a message typed while a question waits is the answer', async () => {
  const t = scripted([{ tool: 'ask_user', input: { question: 'Which database?' } }], {},
    (agent, type) => { if (type === 'question') setImmediate(() => agent.steer('SQLite')); });
  try {
    await t.agent.send('set up', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.match(String(t.results()[0].content), /The user answered: SQLite/);
  } finally { t.done(); }
});

test('approval: respond reports whether the prompt was still waiting', () => {
  const t = scripted([]);
  try {
    let got = null;
    t.agent.pending.set('x:perm', (r) => { got = r; });
    assert.strictEqual(t.agent.respond('x:perm', 'allow'), true);
    assert.deepStrictEqual(got, { decision: 'allow', feedback: undefined });
    assert.strictEqual(t.agent.respond('x:perm', 'allow'), false, 'a second click on a stale card is reported');
    assert.strictEqual(t.agent.respond('nope', 'allow'), false);
  } finally { t.done(); }
});

test('verification guard: deleting a scratch file the run created does not demand re-verification', async () => {
  const t = scripted([
    { tool: 'write_file', input: { path: 'qa-tmp.js', content: 'console.log(1)\n' } },
    { tool: 'delete_file', input: { path: 'qa-tmp.js' } },
  ], { autoVerify: true, evidenceCheck: false, completionAudit: false });
  try {
    await t.agent.send('check and clean up', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.ok(!fs.existsSync(path.join(t.dir, 'qa-tmp.js')));
    const nudges = t.userTexts().filter((x) => /\[DROPs verification guard\]/.test(x));
    assert.deepStrictEqual(nudges, [], 'scratch create + delete nets to no change');
  } finally { t.done(); }
});

test('verification guard: a real edit still needs verification after scratch cleanup, and scratch files are not listed', async () => {
  const t = scripted([
    { tool: 'read_file', input: { path: 'a.txt' } },
    { tool: 'edit_file', input: { path: 'a.txt', old_string: 'one', new_string: 'two' } },
    { tool: 'write_file', input: { path: 'qa-tmp.js', content: 'console.log(1)\n' } },
    { tool: 'delete_file', input: { path: 'qa-tmp.js' } },
  ], { autoVerify: true, evidenceCheck: false, completionAudit: false });
  try {
    await t.agent.send('edit', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    const nudge = t.userTexts().find((x) => /\[DROPs verification guard\]/.test(x));
    assert.ok(nudge, 'the real edit is still unverified');
    assert.match(nudge, /a\.txt/);
    assert.doesNotMatch(nudge, /qa-tmp\.js/);
  } finally { t.done(); }
});

test('approval copy explains the purpose and separates command syntax from the visible question', () => {
  const { approvalCopy } = require('../src/main/approval-copy');
  const testCopy = approvalCopy({ kind: 'shell', name: 'shell', command: 'npm test -- --runInBand' });
  assert.equal(testCopy.title, 'Run the project tests?');
  assert.equal(testCopy.target, '');
  assert.doesNotMatch(testCopy.description, /--runInBand/);
  const chain = approvalCopy({ kind: 'shell', name: 'shell', command: 'npm test && npm run build' });
  assert.equal(chain.title, 'Run a command?');
  const outside = approvalCopy({ kind: 'shell', dangerous: true, reason: 'This command writes or deletes files outside the project folder.', language: 'bn' });
  assert.match(outside.caution, /প্রজেক্টের বাইরের ফাইল/);
  assert.equal(outside.allow, 'অনুমতি দিন');
});
