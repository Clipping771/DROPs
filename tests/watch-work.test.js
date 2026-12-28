// DROPs looks after the work of another agent: it notices standing still and being done without using the model.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-watch-'));
const providers = require('../src/main/providers');
const { AgentSession } = require('../src/main/agent');
const longWork = require('../src/main/long-work');
const watch = require('../src/main/watch-work');
Object.assign(watch.timing, { every: 25, minute: 250 }); // a "minute" is a quarter of a second here

const say = (text) => ({ content: [{ type: 'text', text }], model: 'fake', stop_reason: 'end_turn', usage: {} });
const call = (name, input) => ({ content: [{ type: 'tool_use', id: `t${Math.random()}`, name, input }], model: 'fake', stop_reason: 'tool_use', usage: {} });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, what) => { for (let i = 0; i < 400; i++) { if (ok()) return; await pause(25); } assert.fail(`never happened: ${what}`); };
const opts = { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' };
const ASK = 'Antigravity is working on the game. Keep an eye on it and tell me when it is done.';

function chat(t, replies) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-watch-')), away = fs.mkdtempSync(path.join(os.tmpdir(), 'other-agent-')), events = [], asked = [], orig = providers.callModel;
  const log = path.join(away, 'agent.log');
  fs.writeFileSync(log, 'begin\nALL DONE with an older job\n');
  const data = { id: 'watch', title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0 } };
  providers.callModel = async (o) => { asked.push({ text: JSON.stringify(o.messages), tools: o.tools.map((x) => x.name) }); return replies.shift()?.(log) || say('nothing left'); };
  const agent = new AgentSession(data, { send: (_i, type, p) => events.push({ type, ...p }), save: () => {}, getSettings: () => ({ autoVerify: false, completionAudit: false, evidenceCheck: false }), getApiKey: () => 'k', getProviderKey: () => 'k' });
  t.after(() => { agent.dispose({ save: false }); providers.callModel = orig; });
  return { agent, data, events, asked, log, away };
}

test('the tool is at hand when the user asks to look after another agent, and only then', async (t) => {
  const { agent, asked } = chat(t, []);
  await agent.send('What does this project do?', opts);
  assert.equal(asked.at(-1).tools.includes('watch_work'), false);
  await agent.send(ASK, opts);
  assert.equal(asked.at(-1).tools.includes('watch_work'), true);
  for (const text of ['Antigravity er kaj ta todaroki koro', 'please monitor the other agent', 'arekta agent ke pahara dao']) assert.equal(watch.asksToWatch(text), true, text);
  for (const text of ['Fix the cursor in the text field', 'Add a monitor to the desk', 'watch the video page']) assert.equal(watch.asksToWatch(text), false, text);
});

test('work that stands still starts the agent again, with the end of the log and the order to check', async (t) => {
  const { agent, data, asked, log } = chat(t, [(file) => call('watch_work', { path: file, name: 'Antigravity', quiet_minutes: 2 }), () => say('I watch it.'), () => say('It stopped at a question.')]);
  await agent.send(ASK, opts);
  assert.equal(agent.busy, false, 'the model is not used while the other one works');
  assert.equal(longWork.isWorking(agent), true, 'and the computer stays awake');
  for (let i = 0; i < 8; i++) { fs.appendFileSync(log, `step ${i}\n`); await pause(100); }
  assert.equal(data.turns.length, 1, 'a log that grows is work that goes on');
  fs.appendFileSync(log, 'May I push this to main?\n');
  await until(() => data.turns.length === 2 && !agent.busy, 'the wake-up');
  const said = asked.at(-1).text;
  assert.match(said, /stands still: nothing new for \d+ minutes/);
  assert.match(said, /May I push this to main\?/);
  assert.match(said, /is a claim/); assert.match(said, /Never answer for the user/);
  assert.equal(data.lastUserGoal.text, ASK, 'the request is still the one of the user');
  assert.equal(longWork.isWorking(agent), false);
});

test('the words for "done" count only when they are new; in a folder a new file name does it', async (t) => {
  const { agent, data, asked, log, away } = chat(t, [(file) => call('watch_work', { path: file, done_when: 'all done', quiet_minutes: 200 }), () => say('ok'), () => say('checked'),
    (file) => call('watch_work', { path: path.dirname(file), done_when: 'result.', quiet_minutes: 200 }), () => say('ok'), () => say('checked')]);
  await agent.send(ASK, opts);
  await pause(300);
  assert.equal(data.turns.length, 1, 'the older "ALL DONE" does not count');
  fs.appendFileSync(log, 'ALL D'); await pause(80); fs.appendFileSync(log, 'ONE\n');
  await until(() => data.turns.length === 2 && !agent.busy, 'done in the log');
  assert.match(asked.at(-1).text, /shows ..?"all done/);
  await agent.send(ASK, opts);
  fs.mkdirSync(path.join(away, 'out')); fs.writeFileSync(path.join(away, 'out', 'other.txt'), 'x'); await pause(200);
  assert.equal(data.turns.length, 3);
  fs.writeFileSync(path.join(away, 'out', 'result.json'), '{}');
  await until(() => data.turns.length === 4 && !agent.busy, 'the file that shows the end');
  assert.match(asked.at(-1).text, /out\/other\.txt/); assert.match(asked.at(-1).text, /out\/result\.json/);
});

test('Stop ends the watching; secrets, too many works and a path that is not there are refused', async (t) => {
  const { agent, data, log, away } = chat(t, []);
  const run = (input) => watch.run(agent, { id: 'u', input }, (m) => ({ refused: m }), {});
  data.mode = 'yolo';
  fs.writeFileSync(path.join(away, '.env'), 'KEY=1');
  assert.match((await run({ path: path.join(away, '.env') })).refused, /Protected credential file/);
  assert.match((await run({ path: path.join(away, 'nothing.log') })).refused, /There is no file/);
  for (const n of ['a', 'b', 'c', 'd']) fs.writeFileSync(path.join(away, n), n);
  for (const n of ['a', 'b', 'c', 'c']) assert.match(await run({ path: path.join(away, n) }), /DROPs watches/);
  assert.match((await run({ path: path.join(away, 'd') })).refused, /3 works/);
  assert.match(await run({ path: path.join(away, 'a'), stop: true }), /No longer watched: a/);
  assert.match(await run({ path: log, quiet_minutes: 1 }), /DROPs watches/);
  agent.stop();
  await pause(500);
  assert.equal(longWork.waitingFor(agent).length, 0);
  assert.equal(data.turns.length, 0, 'nothing starts the agent after Stop');
});

test('watching since an earlier turn does not hold back the checks of new work', () => {
  const w = { turn: 'then' }, session = { _watches: new Set([w]) };
  assert.equal(longWork.checksWaitFor(session, 'now').length, 0);
  assert.equal(longWork.checksWaitFor(session, 'then').length, 1);
});
