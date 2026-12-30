// Scheduled tasks: when they run, the scheduler, and the agent's `schedule` tool.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { nextRun, normalize, describe, Scheduler } = require('../src/main/schedule');

const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();
// 2026-11-16 is a Monday.
const MON_8 = at(2026, 11, 16, 8, 0), MON_10 = at(2026, 11, 16, 10, 0), FRI_10 = at(2026, 11, 20, 10, 0);

test('scheduled QA refuses unapproved command and browser checks even with a saved full-auto mode', async () => {
  const { runOneCheck } = require('../src/main/agent-qa');
  const session = { data: { scheduleId: 'schedule', mode: 'yolo', projectDir: process.cwd() }, procs: {}, alwaysAllow: new Set() };
  const command = await runOneCheck(session, { kind: 'command', command: 'npm test', expect: 'pass' }, 'REQ-1', {}, {});
  const browser = await runOneCheck(session, { kind: 'browser', steps: [{ action: 'read' }], expect: 'Ready' }, 'REQ-2', {}, {});
  assert.match(command.refused, /Scheduled runs cannot execute unapproved project verification commands/);
  assert.match(browser.refused, /Scheduled runs cannot execute unapproved QA browser checks/);
});

test('schedule: next run for every repeat', () => {
  assert.equal(nextRun({ repeat: 'daily', time: '09:00' }, MON_8), at(2026, 11, 16, 9, 0));
  assert.equal(nextRun({ repeat: 'daily', time: '09:00' }, MON_10), at(2026, 11, 17, 9, 0));
  assert.equal(nextRun({ repeat: 'weekdays', time: '09:00' }, FRI_10), at(2026, 11, 23, 9, 0), 'skips the weekend');
  assert.equal(nextRun({ repeat: 'weekly', time: '18:30', weekday: 0 }, MON_10), at(2026, 11, 22, 18, 30));
  assert.equal(nextRun({ repeat: 'hourly', time: '00:15' }, MON_10), at(2026, 11, 16, 10, 15));
  assert.equal(nextRun({ repeat: 'once', at: MON_10 }, MON_8), MON_10);
  assert.equal(nextRun({ repeat: 'once', at: MON_8 }, MON_10), null);
  assert.equal(describe({ repeat: 'weekdays', time: '09:00' }), 'weekdays at 09:00');
});

test('schedule: a schedule needs a prompt and a project; a past one-off is refused', () => {
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-sched-norm-'));
  try {
    assert.throws(() => normalize({ projectDir: projDir }), /needs a prompt/);
    assert.throws(() => normalize({ prompt: 'p' }), /project folder/);
    assert.throws(() => normalize({ prompt: 'p', projectDir: 'nonexistent-folder-xyz' }), /does not exist/);
    const due = { prompt: 'p', projectDir: projDir, repeat: 'once', at: Date.now() - 1000 };
    assert.throws(() => normalize(due), /already passed/);
    assert.equal(normalize(due, due, { allowDue: true }).at, due.at);
    const s = normalize({ prompt: 'Run the tests and report', projectDir: projDir, repeat: 'bogus', time: '7am', mode: 'weird' });
    assert.equal(s.repeat, 'daily'); assert.equal(s.time, '09:00'); assert.equal(s.mode, 'ask'); assert.equal(s.name, 'Run the tests and report');
    assert.ok(s.nextRun > Date.now() && s.id);
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

test('scheduler: runs a due task once (a missed run is caught up once), moves it on, and switches a one-off off', async () => {
  let now = at(2026, 11, 18, 12, 0);
  const list = [
    { id: 'a', name: 'daily', prompt: 'p', repeat: 'daily', time: '09:00', enabled: true, nextRun: at(2026, 11, 16, 9, 0) }, // missed twice while closed
    { id: 'b', name: 'once', prompt: 'p', repeat: 'once', at: at(2026, 11, 18, 11, 0), enabled: true, nextRun: at(2026, 11, 18, 11, 0) },
    { id: 'c', name: 'later', prompt: 'p', repeat: 'daily', time: '20:00', enabled: true, nextRun: at(2026, 11, 18, 20, 0) },
    { id: 'd', name: 'paused', prompt: 'p', repeat: 'daily', time: '09:00', enabled: false, nextRun: at(2026, 11, 16, 9, 0) },
  ];
  const ran = []; let saved = null;
  const sch = new Scheduler({ list: () => list, save: (l) => { saved = l; }, run: async (s) => { ran.push(s.id); }, now: () => now });
  await sch.tick();
  assert.deepEqual(ran, ['a', 'b']);
  assert.equal(list[0].nextRun, at(2026, 11, 19, 9, 0));
  assert.equal(list[1].enabled, false);
  assert.ok(saved);
  await sch.tick();
  assert.deepEqual(ran, ['a', 'b'], 'nothing runs twice');
  now = at(2026, 11, 18, 20, 0);
  await sch.tick();
  assert.deepEqual(ran, ['a', 'b', 'c']);
});

test('schedule tool: creating requires approval and Full auto skips it without prompting', async () => {
  process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-sched-'));
  const providers = require('../src/main/providers');
  const { AgentSession } = require('../src/main/agent');
  const real = providers.callModel;
  const store = [];
  const schedules = { list: () => store.map((s) => ({ ...s, when: describe(s) })), save: (i) => { const s = normalize(i); store.push(s); return { ...s, when: describe(s) }; }, remove: () => true };
  const runWith = async (answer, mode = 'ask') => {
    let i = 0;
    const script = [{ tool: 'schedule', input: { action: 'create', name: 'Morning tests', prompt: 'Run npm test and report failures', repeat: 'weekdays', time: '09:00' } }, { tool: 'schedule', input: { action: 'list' } }, { text: 'ok' }];
    providers.callModel = async (o) => {
      if (!o.tools.length) return { content: [{ type: 'text', text: '[]' }], usage: {} };
      const st = script[i++] || { text: 'done' };
      return { content: st.tool ? [{ type: 'tool_use', id: 't' + i, name: st.tool, input: st.input }] : [{ type: 'text', text: st.text }], stop_reason: st.tool ? 'tool_use' : 'end_turn', usage: {} };
    };
    const perms = [];
    const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-sched-tool-'));
    const data = { id: 's', title: 'x', projectDir: projDir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: {} };
    const agent = new AgentSession(data, { schedules, send: (_id, type, p) => { if (type === 'permission') { perms.push(p); setImmediate(() => agent.respond(p.reqId, answer)); } }, save: () => {}, getSettings: () => ({ autoVerify: false, completionAudit: false }), getApiKey: () => 'x', getGeminiKey: () => '' });
    try { await agent.send('every weekday at 9 run the tests', { model: 'claude-opus-5-5', effort: 'low', mode }); } finally { await agent.dispose(); providers.callModel = real; fs.rmSync(projDir, { recursive: true, force: true }); }
    const r = data.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result').map((b) => String(b.content));
    return { perms, r };
  };
  const no = await runWith('deny');
  assert.equal(no.perms.length, 1);
  assert.equal(no.perms[0].kind, 'schedule');
  assert.match(no.perms[0].summary, /Schedule "Morning tests" weekdays at 09:00/);
  assert.match(no.r[0], /did not schedule it/);
  assert.equal(store.length, 0);
  const fullAuto = await runWith('allow', 'yolo');
  assert.equal(fullAuto.perms.length, 0);
  assert.match(fullAuto.r[0], /Full auto skipped this action/);
  assert.match(fullAuto.r[0], /Refused by Full auto policy:.*The user was not asked\..*Do not call it again/);
  assert.doesNotMatch(fullAuto.r[0], /Their words:/);
  assert.equal(store.length, 0);
  const yes = await runWith('allow');
  assert.match(yes.r[0], /Scheduled "Morning tests" \(weekdays at 09:00\)/);
  assert.match(yes.r[1], /Morning tests" weekdays at 09:00/);
  assert.equal(store.length, 1);
});

test('scheduler skips a due job deleted while another job is running', async () => {
  let jobs = ['first', 'second'].map((id) => ({ id, repeat: 'once', at: 100, nextRun: 100, enabled: true }));
  const started = [];
  const scheduler = new Scheduler({
    now: () => 200,
    list: () => structuredClone(jobs),
    save: (list) => { jobs = list; },
    run: async ({ id }) => {
      started.push(id);
      if (id === 'first') jobs = jobs.filter((job) => job.id !== 'second');
    },
  });
  await scheduler.tick();
  assert.deepEqual(started, ['first']);
  assert.equal(jobs[0].enabled, false);
});
