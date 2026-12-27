// Found with a small model on 27 December 2026: "Build what docs/FEATURES.md and docs/SECURITY.md describe" asked for one
// module. QA wrote browser checks for a page that was never asked for, the agent built a server with a form to please
// them, and 15 minutes later nothing was proven.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { howToCheck, usable } = require('../src/main/qa-script');
const { writeQaChecks, runCheckRequirement } = require('../src/main/agent-qa');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-qa-script-'));
test.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const folder = (files) => {
  const dir = fs.mkdtempSync(path.join(home, 'p-'));
  for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); }
  return dir;
};
const SPEC = '# Rules\n- FR-1: users.js exports createStore() with add(name, password) and find(name)\n- FR-2: names are unique; add throws Error("name taken")\n';

test('a spec of a module is checked with code, a spec of an app with a browser', () => {
  const lib = folder({ 'package.json': '{"scripts":{"test":"node --test","start":"node cli.js"}}', 'users.js': '' });
  assert.equal(howToCheck(SPEC, lib), 'js');
  assert.equal(howToCheck('- FR-1: sales.py sums a CSV in the form of rows', folder({ 'sales.py': '' })), 'python');
  assert.equal(howToCheck(SPEC, folder({ 'main.go': '' })), 'none');
  for (const text of ['- FR-1: the login page shows an error', '- FR-1: POST /notes adds a note', '- FR-1: a visitor clicks Save', 'The app runs at http://localhost:3000', '- FR-1: the form is on its own page']) {
    assert.equal(howToCheck(text, lib), 'app', text);
  }
  assert.equal(howToCheck(SPEC, folder({ 'index.html': '', 'a.js': '' })), 'app');
  assert.equal(howToCheck(SPEC, folder({})), 'app', 'an empty project: as before');
  assert.equal(howToCheck('| FR-1 | Deals list |', lib), 'app', 'a spec that names no code says nothing about a library');
});

test('a check that calls nothing or judges nothing is not taken', () => {
  assert.equal(usable({ kind: 'script', code: 'assert.equal(1, 1)' }), false);
  assert.equal(usable({ kind: 'script', code: 'await load("./users.js")' }), false);
  assert.equal(usable({ kind: 'script', code: 'const u = await load("./users.js"); assert.ok(u)' }), true);
});

/** A session whose QA model gives the answers in this order. */
function qaSession(dir, replies, spec = 'SPEC.md') {
  const asked = [], notices = [];
  const session = {
    data: { projectDir: dir, mode: 'yolo', qaSpecFile: spec, requirements: [{ id: 'FR-1', text: 'users.js exports createStore()', status: 'unverified' }, { id: 'FR-2', text: 'names are unique', status: 'unverified' }] },
    procs: {}, deps: {}, save() {}, emit: (type, e) => { if (type === 'notice') notices.push(e.message); },
    requestModel: async (_role, o) => { asked.push(o); return { content: [{ type: 'text', text: JSON.stringify(replies.shift()) }] }; },
  };
  const run = { model: 'x', editedFiles: new Set(['users.js']), verify: null };
  const check = async (id) => (await runCheckRequirement(session, { id: 'u', input: { id, use_qa: true } }, {}, { signal: new AbortController().signal }, run)).content;
  return { session, asked, notices, check, req: (id) => session.data.requirements.find((r) => r.id === id) };
}
const GOOD = 'module.exports.createStore = () => { const m = new Map(); return { add(n, p) { if (m.has(n)) throw new Error("name taken"); m.set(n, p); }, find: (n) => (m.has(n) ? { name: n } : null) }; };';
const CHECKS = [
  { id: 'FR-1', kind: 'script', code: 'const s = (await load("./users.js")).createStore(); s.add("ann", "x"); assert.equal(s.find("ann").name, "ann");' },
  { id: 'FR-2', kind: 'script', code: 'const s = (await load("users")).createStore(); s.add("ann", "x"); assert.throws(() => s.add("ann", "y"), /name taken/);' },
  { id: 'FR-9', kind: 'browser', steps: [{ action: 'open' }], expect: 'x' },
];

test('QA proves a module by calling it, and sees when a rule is broken', async () => {
  for (const [type, code] of [['commonjs', GOOD], ['module', GOOD.replace('module.exports.createStore =', 'export const createStore =')]]) {
    const dir = folder({ 'SPEC.md': SPEC, 'package.json': JSON.stringify({ type }), 'users.js': code });
    const q = qaSession(dir, [CHECKS]);
    await writeQaChecks(q.session, SPEC, 'x');
    assert.equal(q.asked.length, 1, 'one request, no second round of attacks');
    assert.match(q.asked[0].system, /library or a command line tool/);
    assert.match(q.asked[0].messages[0].content[0].text, /Files of the project: .*users\.js/);
    assert.match(await q.check('FR-1'), /FR-1 VERIFIED/);
    assert.match(await q.check('FR-2'), /FR-2 VERIFIED/);
    fs.writeFileSync(path.join(dir, 'users.js'), code.replace('if (m.has(n)) throw new Error("name taken"); ', ''));
    assert.match(await q.check('FR-2'), /FR-2 NOT verified[\s\S]*Missing expected exception/);
    assert.equal(q.req('FR-2').status, 'failed');
    assert.equal(fs.existsSync(path.join(dir, '.drops')), false, 'nothing is left in the project');
  }
});

test('a check that cannot run is looked at once more, then taken back; the work is not blamed', async () => {
  const dir = folder({ 'SPEC.md': SPEC, 'package.json': '{}', 'users.js': GOOD });
  const lost = [{ ...CHECKS[0], code: 'const s = (await load("./store.js")).createStore(); assert.ok(s);' }, CHECKS[1]];
  const mended = qaSession(dir, [lost, { decision: 'revise', reason: 'the file is users.js', check: CHECKS[0] }]);
  await writeQaChecks(mended.session, SPEC, 'x');
  assert.match(await mended.check('FR-1'), /FR-1 VERIFIED/);
  assert.match(mended.asked[1].messages[0].content[0].text, /there is no file \.\/store\.js/);

  const broken = qaSession(dir, [lost, { decision: 'keep', reason: 'no', check: {} }]);
  await writeQaChecks(broken.session, SPEC, 'x');
  assert.match(await broken.check('FR-1'), /fault of the check, not of your work/);
  assert.deepEqual([broken.req('FR-1').status, broken.req('FR-1').qa], ['unverified', undefined]);
  await writeQaChecks(broken.session, SPEC, 'x');
  assert.equal(broken.asked.length, 2, 'it is not written again');
});

test('a Python module is checked the same way', async (t) => {
  if (require('node:child_process').spawnSync('python', ['--version']).status !== 0) return t.skip('no Python here');
  const spec = '- FR-1: sales.py has total(rows)\n', dir = folder({ 'SPEC.md': spec, 'sales.py': 'def total(rows):\n    return sum(rows)\n' });
  const q = qaSession(dir, [[{ id: 'FR-1', kind: 'script', code: 'm = load("sales.py")\nassert m.total([1, 2]) == 3' }, { id: 'FR-2', kind: 'script', code: 'm = load("sales.py")\nassert m.total([]) == 1, "wrong"' }]]);
  await writeQaChecks(q.session, spec, 'x');
  assert.match(await q.check('FR-1'), /FR-1 VERIFIED/);
  assert.match(await q.check('FR-2'), /FR-2 NOT verified[\s\S]*AssertionError wrong/);
});
