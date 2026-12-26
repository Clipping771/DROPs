// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { git } = require('../../src/bit/rollback');
const { loadProposals, saveProposal } = require('../../src/bit/planner');
const { listIncidents, saveIncident } = require('../../src/bit/incident-maintenance');

const EVIDENCE = "TypeError: Cannot read properties of undefined (reading 'name')\n    at greet (app.cjs:1:40)";

/** A project in which Bit saw one error, and the commands of the app without its window. */
function setup(t, { commit = true, testCommand = 'node check.cjs', fix = 'good' } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bit-app-repair-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../bit.config.json'), 'utf8'));
  cfg.host.testCommand = testCommand;
  delete cfg.maintenance;
  const write = (/** @type {string} */ name, /** @type {string} */ text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
  write('.gitignore', '.bit/\n');
  write('.gitattributes', '* text eol=lf\n');
  write('bit.config.json', JSON.stringify(cfg));
  write('src/bit/index.js', '');
  write('app.cjs', 'module.exports = (user) => user.name;\n');
  write('check.cjs', "require('node:assert/strict').equal(require('./app.cjs')(undefined), undefined);\n");
  if (commit) {
    git(root, ['init']); git(root, ['add', '.']);
    git(root, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Fixture']);
  }
  const id = 'c'.repeat(64), seen = new Date(Date.now() - 60_000).toISOString();
  const finding = { id: 'f1', fingerprint: `sha256:${id}`, kind: 'null-guard', severity: 'medium', confidence: 0.8, summary: 'Cannot read properties of undefined', evidence: [EVIDENCE], detectedAt: seen };
  saveIncident(root, { id, status: 'awaiting-approval', attempts: 0, occurrences: 1, firstSeenAt: seen, lastSeenAt: seen, finding });

  /** @type {Map<string, Function>} */
  const handlers = new Map();
  /** @type {any[]} */
  const prompts = [];
  /** @type {(event: any) => void} */
  let finish = () => {};
  class FixtureAgent {
    constructor(/** @type {any} */ data) { this.data = data; }
    async send(/** @type {string} */ prompt) {
      prompts.push(prompt);
      if (fix === 'throws') throw new Error('The model did not answer.');
      if (fix !== 'none') fs.writeFileSync(path.join(this.data.projectDir, 'app.cjs'), fix === 'good' ? 'module.exports = (user) => user?.name;\n' : 'module.exports = () => 1;\n');
      Object.assign(this.data.usage, { requestsStarted: 1, requests: 1, input: 500, output: 500, cost: 0.01 });
      this.data.turns.push({ text: prompt }); // as in a real session: the request, not the answer
      this.data.messages = [{ role: 'user', content: [{ type: 'text', text: prompt }] }, { role: 'assistant', content: [{ type: 'text', text: 'Guards a missing user' }] }];
    }
    async dispose() {}
  }
  require('../../src/main/ipc-bit').createBitController({
    handle: (/** @type {string} */ name, /** @type {Function} */ fn) => handlers.set(name, fn), projectRoot: () => root, getCurrentProject: () => root,
    getWin: () => ({ isDestroyed: () => false, webContents: { send: (/** @type {string} */ _topic, /** @type {any} */ event) => {
      if (event.kind === 'fix-failed' || (event.kind === 'state' && event.state === 'WAITING_APPROVAL')) finish(event);
    } } }),
    store: { newSession: (/** @type {string} */ projectDir) => ({ projectDir, usage: {}, turns: [] }) },
    agents: new Map(), AgentSession: FixtureAgent, deps: { getSettings: () => ({}) },
    resolveUtilityModel: async () => 'fixture-model', notify: () => {},
  });
  const call = (/** @type {string} */ name, /** @type {any[]} */ ...args) => /** @type {Function} */ (handlers.get(name))(root, ...args);
  /** Says yes and waits until Bit is done. */
  const repair = async (target = id) => {
    const done = new Promise((resolve) => { finish = resolve; });
    const answer = await call('bit:repair', target);
    if (!answer.ok) return { answer, event: null };
    const event = /** @type {any} */ (await done);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    return { answer, event };
  };
  const proposalsDir = path.join(root, '.bit', 'proposals');
  return { root, id, finding, prompts, call, repair, proposalsDir, app: () => fs.readFileSync(path.join(root, 'app.cjs'), 'utf8') };
}
const BEFORE = 'module.exports = (user) => user.name;\n';

test('a problem Bit saw is repaired from the app: one yes writes and tests a fix in a copy, a second puts it in', { timeout: 30_000 }, async (t) => {
  const s = setup(t);
  assert.deepEqual((await s.call('bit:details')).repairNeeds, []);
  const { answer, event } = await s.repair();
  assert.equal(answer.status, 'fixing', JSON.stringify(answer));
  assert.equal(event.kind, 'state', JSON.stringify(event));
  assert.match(s.prompts[0], /app\.cjs:1:40/, 'the model gets the evidence');
  assert.equal(s.app(), BEFORE, 'nothing in the project changes before the second yes');

  const waiting = await s.call('bit:details');
  assert.equal(waiting.incidents.length, 0, 'the problem is not shown twice');
  assert.equal(waiting.proposals[0].usable, true);
  assert.equal(waiting.proposals[0].diffSummary, 'Guards a missing user');
  assert.match(waiting.proposals[0].patch, /user\?\.name/);

  assert.equal((await s.call('bit:decide', { proposalId: answer.proposalId, decision: 'approve' })).status, 'applied');
  assert.match(s.app(), /user\?\.name/);
  assert.equal((await s.call('bit:details')).incidents.length, 0, 'a fixed problem is gone');

  const [incident] = listIncidents(s.root);
  saveIncident(s.root, { ...incident, occurrences: 2, lastSeenAt: new Date(Date.now() + 1000).toISOString() });
  assert.equal((await s.call('bit:details')).incidents.length, 1, 'it comes back when it happens again');
});

test('a repair that did not work leaves the project alone, says why and can be tried again', { timeout: 60_000 }, async (t) => {
  for (const [fix, reason] of [['wrong', /did not pass the tests/], ['none', /changed nothing/]]) {
    const s = setup(t, { fix: String(fix) });
    const { event } = await s.repair();
    assert.equal(event.kind, 'fix-failed');
    const { incidents } = await s.call('bit:details');
    assert.equal(incidents.length, 1);
    assert.match(incidents[0].failedRepair, /** @type {RegExp} */ (reason));
    assert.equal(s.app(), BEFORE);
    assert.equal((await s.repair()).answer.ok, true, 'a second try is allowed');
  }
  const s = setup(t, { fix: 'throws' });
  await s.repair();
  const [proposal] = loadProposals(s.proposalsDir);
  assert.equal(proposal.status, 'pending');
  assert.match(/** @type {any} */ (proposal).pendingReason, /did not answer/);
});

test('a rejected problem stays away until it happens again', async (t) => {
  const s = setup(t);
  const { answer } = await s.repair();
  assert.equal((await s.call('bit:decide', { proposalId: answer.proposalId, decision: 'reject' })).ok, true);
  assert.equal((await s.call('bit:details')).incidents.length, 0);
  assert.equal(s.app(), BEFORE);
});

test('Bit says what a project lacks for a repair, and refuses one without it', async (t) => {
  const bare = setup(t, { commit: false, testCommand: 'TODO-CONFIRM' });
  assert.deepEqual((await bare.call('bit:details')).repairNeeds, ['Git with a first commit', 'a test command in bit.config.json']);
  assert.match((await bare.repair()).answer.error, /needs Git with a first commit and a test command/);
  assert.deepEqual(loadProposals(bare.proposalsDir), []);

  const asleep = setup(t);
  fs.writeFileSync(path.join(asleep.root, '.bit', 'KILL'), '');
  assert.equal((await asleep.repair()).answer.ok, false);
  assert.equal((await asleep.repair('d'.repeat(64))).answer.ok, false);
  assert.equal(asleep.prompts.length, 0);
});

test('a ready-made repair that does not fit goes back to pending with its reason, and Bit can write one instead', { timeout: 30_000 }, async (t) => {
  const s = setup(t);
  const finding = { ...s.finding, evidence: ["TypeError: Cannot read properties of undefined (reading 'name')"] }; // no file and line
  saveProposal(s.proposalsDir, /** @type {any} */ ({ proposalId: 'bit-ready-made', findingFingerprint: finding.fingerprint, finding, source: 'template', templateId: 'fix-null-guard', action: 'apply-template-fix', policyClass: 'REVIEW', filesChanged: [], diffSummary: finding.summary, tests: { ran: false, passed: 0, failed: 0 }, status: 'pending', actor: null, createdAt: new Date().toISOString() }));
  const first = await s.call('bit:decide', { proposalId: 'bit-ready-made', decision: 'approve' });
  assert.equal(first.ok, false);
  assert.match(first.error, /ready-made repair does not fit/);
  const [proposal] = loadProposals(s.proposalsDir);
  assert.equal(proposal.status, 'pending', 'it is not stuck on "approved"');
  assert.equal(proposal.source, 'report-only');
  assert.equal(s.app(), BEFORE);
  const { event } = await s.repair('bit-ready-made');
  assert.equal(event.kind, 'state', JSON.stringify(event));
});
