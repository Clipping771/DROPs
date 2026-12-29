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

test('the agent finds and reads earlier chats of its own project only, without secrets', async (t) => {
  const { agent, data, events } = chat(t, [call('other_chats', { action: 'search', query: 'login' }), call('other_chats', { action: 'read', id: 'old1' }), call('other_chats', { action: 'read', id: 'foreign' }), say('ok')]);
  const chats = {
    old1: { id: 'old1', title: 'Login bug', updated: Date.UTC(2026, 10, 2), projectDir: data.projectDir, messages: [{ role: 'user', content: 'Fix the login' }, { role: 'user', content: '[DROPs verification guard] internal' }, { role: 'assistant', content: [{ type: 'text', text: 'The cookie was missing. token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789' }] }] },
    foreign: { id: 'foreign', title: 'Login elsewhere', projectDir: os.tmpdir(), messages: [{ role: 'user', content: 'private login' }] },
  };
  agent.deps.chats = { search: async () => [{ id: 'foreign', snippet: 'private login' }, { id: 'old1', snippet: 'Fix the login' }], load: (id) => chats[id] };
  await agent.send('How did we fix the login?', opts);
  const out = events.filter((e) => e.type === 'tool-end').map((e) => String(e.output));
  assert.match(out[0], /old1 · 2026-11-02 · "Login bug"/); assert.doesNotMatch(out[0], /private|foreign/);
  assert.match(out[1], /USER: Fix the login[\s\S]*DROPS: The cookie was missing/); assert.doesNotMatch(out[1], /abcdefghijklmnop|internal/);
  assert.match(out[2], /No such chat in this project/);
});

test('a part given to another chat reports back, and that chat cannot start more', async (t) => {
  const prompt = 'In docs/ write one page for each command of cli.js, and check every example by running it.';
  const { agent, data, events, seen } = chat(t, [call('other_chats', { action: 'start', title: 'Write the docs', prompt }), say('The docs are being written.'), say('All done.')]);
  let end; const started = [];
  agent.deps.chats = { start: async (o) => { started.push(o); return { id: 'child', ended: new Promise((r) => { end = r; }) }; } };
  await agent.send('Build the tool and its docs', opts);
  assert.equal(started.length, 1, JSON.stringify(events.filter((e) => e.type === 'tool-end')));
  assert.equal(started[0].opts.mode, 'yolo'); assert.equal(started[0].parentId, 'long');
  assert.equal(longWork.isWorking(agent), true);
  end({ status: 'completed', data: { changes: { 'docs/add.md': {} }, messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Wrote 4 pages.' }] }] } });
  await until(() => data.turns.length === 2 && !agent.busy, 'the turn after the report');
  assert.match(seen.at(-1), /Files it changed: docs\/add\.md[\s\S]*Wrote 4 pages\./);
  assert.equal(longWork.isWorking(agent), false);
  // Any other mode asks first, and a "no" starts nothing.
  data.mode = 'ask'; let asked = 0; agent.askPermission = async () => { asked++; return { decision: 'deny' }; };
  const no = await require('../src/main/other-chats').run(agent, { id: 'y', input: { action: 'start', title: 't', prompt } }, (m) => ({ refused: m }));
  assert.match(no.refused, /did not start it/); assert.equal(asked, 1); assert.equal(started.length, 1);
  data.parentChat = 'someone';
  const refused = await require('../src/main/other-chats').run(agent, { id: 'x', input: { action: 'start', title: 't', prompt } }, (m) => ({ refused: m }));
  assert.match(refused.refused, /do the work here/);
  assert.ok(events.some((e) => e.type === 'notice' && /"Write the docs" has finished/.test(e.message)));
});

test('the agent reads the terminal of the user, and every new tool can be found', async (t) => {
  const { agent, events } = chat(t, [call('user_terminal', { lines: 2 }), say('ok')]);
  agent.deps.userTerminals = () => [{ title: 'Terminal 1', running: true, text: 'old line\n> npm start\nError: port 3000 is in use\n' }];
  await agent.send('What is this error in my terminal?', opts);
  const out = String(events.find((e) => e.type === 'tool-end').output);
  assert.match(out, /port 3000 is in use/); assert.doesNotMatch(out, /old line/);
  const names = agent.searchableBuiltinDefs().map((d) => d.name);
  for (const name of ['other_chats', 'user_terminal', 'ship_check', 'schedule']) assert.ok(names.includes(name), name);
});

test('a schedule can run every few minutes, but not more often than a slow model can follow', (t) => {
  const { data } = chat(t, []);
  const s = schedule.normalize({ prompt: 'p', projectDir: data.projectDir, repeat: 'minutes', every: 15 });
  assert.equal(schedule.describe(s), 'every 15 minutes');
  assert.equal(schedule.nextRun(s, 1000), 1000 + 15 * 60_000);
  assert.equal(schedule.normalize({ ...s, every: 1 }).every, 10);
  assert.equal(schedule.normalize({ ...s, repeat: 'daily' }).every, undefined);
});

test('more work goes back to a chat this one started, never to a chat of the user', async (t) => {
  const { agent, data } = chat(t, []);
  data.mode = 'yolo';
  const chats = { mine: { id: 'mine', title: 'Docs', projectDir: data.projectDir, parentChat: data.id }, users: { id: 'users', title: 'Private', projectDir: data.projectDir }, busy: { id: 'busy', title: 'B', projectDir: data.projectDir, parentChat: data.id } };
  const started = [];
  agent.deps.chats = { load: (id) => chats[id] || null, busy: (id) => id === 'busy', start: async (o) => { started.push(o); return { id: o.id || 'new', ended: new Promise(() => {}) }; } };
  const tell = (input) => require('../src/main/other-chats').run(agent, { id: 'x', input: { action: 'tell', ...input } }, (m) => ({ refused: m }));
  assert.match((await tell({ id: 'users', prompt: 'Go on' })).refused, /only go on in a chat that you started/);
  assert.match((await tell({ id: 'gone', prompt: 'Go on' })).refused, /only go on in a chat that you started/);
  assert.match((await tell({ id: 'busy', prompt: 'Go on' })).refused, /still working/);
  assert.match((await tell({ id: 'mine' })).refused, /Give a `prompt`/);
  assert.equal(started.length, 0);
  assert.match(await tell({ id: 'mine', prompt: 'Page 3 is missing.' }), /Told the chat "Docs" \(mine\)/);
  assert.deepEqual([started[0].id, started[0].prompt, started[0].opts.mode], ['mine', 'Page 3 is missing.', 'yolo']);
  assert.match((await tell({ id: 'mine', prompt: 'And more' })).refused, /still working/);
  data.mode = 'plan';
  assert.match((await tell({ id: 'mine', prompt: 'x' })).refused, /read-only mode/);
});

test('a scheduled task is changed or paused in place, after the user agrees', async (t) => {
  const { agent, data } = chat(t, []);
  data.mode = 'ask';
  let list = [schedule.normalize({ name: 'Tests', prompt: 'Run npm test', projectDir: data.projectDir, repeat: 'daily', time: '09:00', sessionId: 'long' })];
  const row = (s) => ({ ...s, when: schedule.describe(s) }), asked = [];
  let answer = 'allow';
  agent.deps.schedules = { list: () => list.map(row), remove: () => true, save: (i) => { const s = schedule.normalize(i, list.find((x) => x.id === i.id)); list = list.map((x) => (x.id === s.id ? s : x)); return row(s); } };
  agent.askPermission = async (_u, p) => { asked.push(p.summary); return { decision: answer }; };
  const { id } = list[0], change = (input) => agent.runSchedule({ id: 'x', name: 'schedule', input: { action: 'change', ...input } }, {}, {});
  assert.match((await change({ id, time: '18:30' })).content, /Changed "Tests": .*18:30/);
  assert.deepEqual([list.length, list[0].id, list[0].time, list[0].prompt, list[0].sessionId], [1, id, '18:30', 'Run npm test', 'long'], 'the rest stays');
  assert.match(asked[0], /Change the scheduled task "Tests" \(.*09:00.*\) to "Tests" .*18:30/);
  assert.match((await change({ id, enabled: false })).content, /paused/);
  assert.equal(list[0].enabled, false);
  answer = 'deny';
  assert.equal((await change({ id, prompt: 'Delete everything' })).is_error, true);
  assert.equal(list[0].prompt, 'Run npm test');
  const before = asked.length;
  for (const bad of [{ id }, { id: 'nope', time: '10:00' }, { id, repeat: 'once', at: '2001-01-01T10:00' }]) assert.equal((await change(bad)).is_error, true, JSON.stringify(bad));
  data.mode = 'plan';
  assert.match((await change({ id, time: '07:00' })).content, /read-only mode/);
  assert.equal(asked.length, before, 'the user is not asked about a change that cannot be made');
});
