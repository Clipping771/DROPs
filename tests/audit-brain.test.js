// The findings 64 to 79 of docs/audit.md: skills, proof, requirements, long requests and Bangla memory.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-brain-audit-'));
process.env.APPDATA = home; process.env.XDG_CONFIG_HOME = home;
test.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const { parseSkill, listSkills } = require('../src/main/commands');
const { AgentSession } = require('../src/main/agent');
const { stepProof, noteCommand } = require('../src/main/step-proof');
const { turnResult } = require('../src/main/turn-result');
const { unprovenClaimNote, specRequirements, specPlanNote } = require('../src/main/agent-evidence');
const { readSpec } = require('../src/main/spec-file');
const goal = require('../src/main/user-goal');

const folder = (files) => {
  const dir = fs.mkdtempSync(path.join(home, 'p-'));
  for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); }
  return dir;
};
const skill = (name, body = 'Do it.', about = `About ${name}`) => `---\nname: ${name}\ndescription: ${about}\n---\n${body}`;

test('the end of a long skill is kept, and read in parts', () => {
  assert.match(parseSkill(skill('long', `${'x'.repeat(42_000)} RUN THE CHECK`), 'long').body, /RUN THE CHECK$/);
});

test('trust covers the whole folder of a skill: a changed, new or removed file ends it', () => {
  const dir = folder({ '.drops/skills/rep/SKILL.md': skill('rep'), '.drops/skills/rep/scripts/make.py': 'print(1)', '.drops/skills/plain/SKILL.md': skill('plain') });
  const file = (n) => path.join(dir, '.drops/skills', n);
  const find = (name, trust) => listSkills(dir, null, trust).find((k) => k.name === name);
  const trust = Object.fromEntries(['rep', 'plain'].map((n) => [path.resolve(find(n, {}).file), find(n, {}).sha256]));
  assert.equal(find('rep', trust).integrity, 'trusted');
  assert.equal(trust[path.resolve(file('plain/SKILL.md'))], require('node:crypto').createHash('sha256').update(skill('plain')).digest('hex'), 'a skill of one file stays trusted after an update');
  fs.writeFileSync(file('rep/scripts/make.py'), 'print(2)');
  assert.equal(find('rep', trust).integrity, 'modified');
  fs.writeFileSync(file('rep/scripts/make.py'), 'print(1)');
  assert.equal(find('rep', trust).integrity, 'trusted');
  fs.writeFileSync(file('rep/extra.md'), 'new');
  assert.equal(find('rep', trust).integrity, 'modified');
  fs.rmSync(file('rep/extra.md')); fs.rmSync(file('rep/scripts/make.py'));
  assert.equal(find('rep', trust).integrity, 'modified');
});

test('a project skill nobody trusts does not hide the one of the user; a trusted one does', () => {
  const dir = folder({ '.drops/skills/rep/SKILL.md': skill('rep', 'project') }), user = folder({ 'rep/SKILL.md': skill('rep', 'mine') });
  assert.equal(listSkills(dir, user, {})[0].body, 'mine');
  const own = listSkills(dir, null, {})[0];
  assert.equal(listSkills(dir, user, { [path.resolve(own.file)]: own.sha256 })[0].body, 'project');
});

test('of many skills every one is found, and the one that fits is named beside the request', () => {
  const files = Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`s${String(i).padStart(3, '0')}/SKILL.md`, skill(`s${String(i).padStart(3, '0')}`)]));
  const user = folder({ ...files, 'zz-invoice/SKILL.md': skill('zz-invoice', 'Do it.', 'Write an invoice as a PDF file') });
  assert.equal(listSkills(null, user, {}).length, 206);
  const session = new AgentSession({ messages: [], toolMeta: {}, turns: [] }, { getSettings: () => ({ trustedSkillHashes: {}, skillSearch: false }) });
  session.skillsDir = () => user;
  assert.match(session.skillsSection(), /and 146 more/);
  assert.match(session.skillHint('Make an invoice for my client'), /^\[DROPs\].*\n- zz-invoice: Write an invoice/);
  assert.equal(session.skillHint('Fix the login page'), '');
});

test('the test of another part does not prove a step; a run of everything does', () => {
  const step = { acceptance: 'npm test -- auth.test.js' };
  const after = (...lines) => { const run = {}; for (const [command, ok] of lines) noteCommand(run, command, ok); let at = 0; for (const r of run.commandResults.values()) r.at = ++at; return stepProof(step, run); };
  assert.equal(after(['npm test -- auth.test.js', false], ['npm test -- billing.test.js', true]), 'failed');
  for (const other of ['npm test -- billing.test.js', 'npm run test:billing', 'cd billing && npm test', 'npx vitest run -t billing', 'npx jest --testPathPattern=billing', 'pytest tests/test_billing.py', 'npm test --workspace=billing']) assert.equal(after([other, true]), 'never', other);
  for (const whole of ['npm test', 'npm run lint && npm test', 'npm test -- --silent', 'npx vitest run', 'pytest -q', 'npm run test 2>&1']) assert.equal(after(['npm test -- auth.test.js', false], [whole, true]), 'passed', whole);
});

test('a build or type check alone gives no verified card; a test, or a look at the page, does', () => {
  const card = (display, run = {}) => turnResult({ turn: { at: 1, files: { 'a.js': 1 } }, run: { edited: true, verifiedAfterEdit: true, ...run }, checks: [{ display, checkedAt: 2 }] }).state;
  assert.deepEqual(['npm run build', 'npx tsc --noEmit', 'npm run lint', 'npm test'].map((c) => card(c)), ['untested', 'untested', 'untested', 'verified']);
  assert.equal(card('npm run build', { ranBehaviorCheck: true, lookedInBrowser: true }), 'verified');
});

test('"all requirements are verified" is corrected as soon as one is not', () => {
  const note = (text, ok) => unprovenClaimNote([{ role: 'assistant', content: [{ type: 'text', text }] }], ok, 10, ['FR-9']);
  for (const text of ['All requirements are verified.', 'Every feature has been tested.', 'Everything is fully verified.', 'সব যাচাই করা হয়েছে।']) {
    assert.match(note(text, 9) || '', /only 9 of 10/, text);
    assert.equal(note(text, 10), null, text);
  }
  assert.equal(note('I built the login page and the tests pass.', 9), null);
});

test('one numbered requirement counts, and several documents are read as one', () => {
  const dir = folder({ 'SPEC.md': '# Requirements\n\n| FR-1 | Encrypt every saved token. |\n', 'FEATURES.md': '# Features\n- FR-1: Log in\n- FR-2: Log out\n',
    'SECURITY.md': '# Requirements\n- SEC-1: Hash passwords\n- SEC-2: Limit tries\n- FR-1: Show the last login\n', 'IDEAS.md': '# Features\n- Dark mode\n- Export to PDF\n', 'notes.md': 'Some notes.' });
  assert.deepEqual(readSpec(dir, 'Build SPEC.md').requirements.map((r) => r.text), ['Encrypt every saved token.']);
  const both = specRequirements(dir, 'Build what FEATURES.md and SECURITY.md describe, see notes.md');
  assert.deepEqual(both.map((r) => `${r.id} ${r.text}`), ['FR-1 Log in', 'FR-2 Log out', 'SEC-1 Hash passwords', 'SEC-2 Limit tries', 'FR-3 Show the last login (FR-1 in SECURITY.md)']);
  assert.deepEqual(specRequirements(dir, `Follow ${/** @type {any} */ (both).docName}`).map((r) => r.id), both.map((r) => r.id), 'the check finds the same list by the kept name');
  const mixed = readSpec(dir, 'Build FEATURES.md and IDEAS.md');
  assert.deepEqual([mixed.requirements.length, mixed.points], [2, ['Dark mode', 'Export to PDF']]);
  assert.match(specPlanNote(dir, 'Build FEATURES.md and IDEAS.md'), /FR-1/);
});

test('a limit in the middle of a long request, or late in a later message, stays', () => {
  const fill = 'Some background words about the project go here. '.repeat(120);
  assert.match(goal.fullRequest(`${fill}\nDo not change the public API.\n${fill}`), /Do not change the public API/);
  const data = {};
  goal.noteLater(data, `${'Make it blue. '.repeat(90)}Keep the existing API as it is.`);
  assert.match(goal.requestForHelper(data), /Keep the existing API/);
});

test('the search index follows changed and removed files, and words in Bangla count', () => {
  const { getOrBuildIndex, tokenize } = require('../src/main/memory-hybrid');
  const dir = folder({ 'a.js': 'const zebra = 1', 'b.md': 'ব্যবহারকারীর তথ্য নিরাপদ রাখো।' });
  const hits = (q) => getOrBuildIndex(dir).search(q, 5).map((r) => r.path);
  assert.deepEqual([hits('zebra'), hits('তথ্য')], [['a.js'], ['b.md']]);
  fs.writeFileSync(path.join(dir, 'a.js'), 'const giraffe = 100');
  fs.rmSync(path.join(dir, 'b.md'));
  assert.deepEqual([hits('zebra'), hits('giraffe'), hits('তথ্য')], [[], ['a.js'], []]);
  assert.deepEqual(tokenize('তথ্য রাখো।'), ['তথ্য', 'রাখো']);
});

test('a lesson in Bangla is ranked by the words of the request', () => {
  const lessons = require('../src/main/lessons');
  lessons.add('ইনভয়েস সবসময় বাংলায় লিখবে', 'user', '');
  const picked = lessons.selectForPrompt({ query: 'একটা ইনভয়েস বানাও' });
  assert.match(JSON.stringify(picked), /query match/);
});

test('forbidden text far down a large answer is seen', async (t) => {
  const { runOneCheck } = require('../src/main/agent-qa');
  let body = '';
  const server = require('node:http').createServer((_req, res) => res.end(body));
  await new Promise((ready) => { server.listen(0, '127.0.0.1', () => ready(undefined)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const session = { data: { mode: 'yolo' }, procs: {} }, ctx = { signal: new AbortController().signal };
  const ask = (text) => { body = text; return runOneCheck(session, { kind: 'http', url: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/`, expect: 'hello', forbid: 'password_hash' }, 'FR-1', ctx, {}); };
  assert.equal((await ask(`hello ${'x'.repeat(600_000)}`)).passed, true);
  assert.equal((await ask(`hello ${'x'.repeat(600_000)} password_hash`)).passed, false);
});
