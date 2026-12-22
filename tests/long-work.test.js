// Long work without the user: going on after a background command, staying awake, and a schedule inside one chat.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-long-work-'));
const providers = require('../src/main/providers');
const { AgentSession } = require('../src/main/agent');
const longWork = require('../src/main/long-work');
const schedule = require('../src/main/schedule');

const opts = { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' };
const say = (text) => ({ content: [{ type: 'text', text }], model: 'fake', stop_reason: 'end_turn', usage: {} });
const call = (name, input) => ({ content: [{ type: 'tool_use', id: `t${Math.random()}`, name, input }], model: 'fake', stop_reason: 'tool_use', usage: {} });
const until = async (ok, what) => { for (let i = 0; i < 400; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 25)); } assert.fail(`never happened: ${what}`); };

function chat(t, replies, settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-long-')), events = [], seen = [], orig = providers.callModel;
  fs.writeFileSync(path.join(dir, 'slow.js'), "setTimeout(() => { console.log('42 tests failed'); process.exit(3); }, 2500);\n");
  const data = { id: 'long', title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  providers.callModel = async (o) => { seen.push(JSON.stringify(o.messages)); return replies.shift() || say('nothing left'); };
  const agent = new AgentSession(data, { send: (_i, type, p) => events.push({ type, ...p }), save: () => {}, getSettings: () => ({ autoVerify: false, completionAudit: false, evidenceCheck: false, ...settings }), getApiKey: () => 'x', getGeminiKey: () => 'x' });
  t.after(() => { agent.dispose({ save: false }); providers.callModel = orig; });
  return { agent, data, events, seen };
}
const start = { command: 'node slow.js', name: 'big tests', wait_seconds: 0, wake: true };

test('the agent goes on by itself, with the result, when its background command ends', async (t) => {
  const { agent, data, events, seen } = chat(t, [call('start_process', start), say('The tests are running.'), say('42 tests failed.')]);
  await agent.send('Run the big tests and tell me the result', opts);
  assert.equal(agent.busy, false, 'the turn ended while the command still runs');
  assert.equal(longWork.isWorking(agent), true, 'and the computer stays awake for it');
  await until(() => data.turns.length === 2 && !agent.busy, 'a second turn');
  assert.match(seen.at(-1), /exit code [1-9]/);
  assert.match(seen.at(-1), /42 tests failed/);
  assert.match(seen.at(-1), /The user's request is still: .{0,3}Run the big tests/);
  assert.equal(data.lastUserGoal.text, 'Run the big tests and tell me the result');
  assert.ok(events.some((e) => e.type === 'notice' && /"big tests" ended \(exit code [1-9]\)/.test(e.message)));
  assert.equal(longWork.isWorking(agent), false);
});

test('edits made before the wait are still checked after it', async (t) => {
  const { agent, data, seen } = chat(t, [call('write_file', { path: 'a.js', content: 'module.exports = 1;\n' }), call('start_process', start), say('Waiting.'), say('Done.')], { autoVerify: true });
  await agent.send('Write a.js', opts);
  assert.doesNotMatch(JSON.stringify(data.messages), /verification guard/, 'no send-back while the agent waits');
  await until(() => /verification guard/.test(JSON.stringify(data.messages)), 'the check after the wait');
  agent.stop();
  await until(() => !agent.busy, 'the end');
  assert.ok(seen.length >= 4);
});

test('Stop, stop_process and a command without wake do not start the agent again', async (t) => {
  const { agent, data } = chat(t, [call('start_process', { ...start, wake: false }), say('Started.')]);
  await agent.send('Start it', opts);
  assert.equal(longWork.waitingFor(agent).length, 0);
  for (const end of [(p) => agent.procs.stop(p.id), () => agent.stop()]) {
    const p = await agent.procs.start('node slow.js', 'x'); p.wake = true;
    end(p);
    await until(() => !p.running, 'the end of the command');
  }
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(data.turns.length, 1);
});

test('a result that arrives while the agent works is not a message of the user, and Stop does not put it in the input box', () => {
  const events = [], session = { busy: true, steerQueue: [], data: { id: 'x' }, deps: {}, emit: (type, p) => events.push({ type, ...p }) };
  assert.equal(longWork.onProcessEnd(session, { wake: true, id: 'p1', name: 'n', command: 'c', code: 0, output: 'ok', started: Date.now() }), true);
  assert.equal(session.steerQueue[0].own, true);
  const taken = AgentSession.prototype.takeSteering.call({ ...session, data: { todos: [], title: 'T' }, steeringInRequest: [], emit() {}, save() {} });
  assert.ok(taken[0].text.startsWith(longWork.MARK), 'no "[User steering]" in front');
});

test('DROPs goes on by itself only so many times without a word from the user', () => {
  const events = [], sent = [], session = { busy: false, steerQueue: [], data: { id: 'x' }, deps: { resend: async (...a) => { sent.push(a); } }, emit: (type, p) => events.push(p.message) };
  const ended = () => longWork.onProcessEnd(session, { wake: true, id: 'p1', command: 'c', code: 0, output: '', started: Date.now() });
  for (let i = 0; i < longWork.MAX_WAKES; i++) assert.equal(ended(), true);
  assert.equal(ended(), false);
  assert.match(events.at(-1), /waits now/);
});

test('the computer stays awake only while there is work, when allowed', () => {
  let work = true, allowed = true; const on = new Set(); let n = 0;
  const s = new longWork.StayAwake({ working: () => work, enabled: () => allowed, blocker: { start: (kind) => { assert.equal(kind, 'prevent-app-suspension'); on.add(++n); return n; }, stop: (id) => on.delete(id) } });
  s.start(); s.check(); assert.equal(on.size, 1, 'one hold, not one per check');
  work = false; s.check(); assert.equal(on.size, 0);
  work = true; s.check(); allowed = false; s.check(); assert.equal(on.size, 0);
  allowed = true; s.check(); s.stop(); assert.equal(on.size, 0);
  assert.equal(longWork.isWorking({ busy: true, pending: new Map([[1, 1]]) }), false, 'waiting for the user is not work');
});

test('a schedule can go on in one chat, with the limits of a scheduled run only for that run', async (t) => {
  const { agent, data } = chat(t, []);
  const s = schedule.normalize({ prompt: 'next step', projectDir: data.projectDir, repeat: 'hourly', sessionId: 'long', chat: 'this', mode: 'yolo' });
  assert.equal(s.sessionId, 'long'); assert.equal(s.mode, 'ask', 'never full auto by itself');
  assert.equal(schedule.normalize({ ...s, sessionId: '../x' }).sessionId, undefined);
  await agent.send('next step', { ...opts, mode: s.mode, scheduleId: s.id });
  assert.equal(data.scheduleId, s.id);
  await agent.send('thanks, now do this', opts);
  assert.equal(data.scheduleId, undefined);
});

test('process_output can wait for a text, and says when it never came', async (t) => {
  const tools = require('../src/main/tools');
  const { agent, data } = chat(t, []);
  fs.writeFileSync(path.join(data.projectDir, 'server.js'), "setTimeout(() => console.log('server is ready'), 700); setTimeout(() => {}, 60000);\n");
  const p = await agent.procs.start('node server.js', 'server');
  const ctx = { root: data.projectDir, procs: agent.procs, readFiles: new Map(), signal: new AbortController().signal };
  const read = async (input) => (await tools.prepare(ctx, 'process_output', { id: p.id, ...input })).run();
  assert.match(await read({ wait_for: 'is ready', wait_seconds: 20 }), /^\[found "is ready"\] \[running\][\s\S]*server is ready/);
  const from = Date.now();
  assert.match(await read({ wait_for: 'never', wait_seconds: 1 }), /^\[no "never" yet\] \[running\]/);
  assert.ok(Date.now() - from < 5000);
  agent.procs.stop(p.id);
  assert.match(await read({ wait_for: 'never', wait_seconds: 20 }), /^\[no "never" before it ended\] \[exited/);
});
