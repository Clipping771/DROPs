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

// Found on 28 December 2026: add() threw at once, as the spec says, and the check asked with assert.rejects. Node does not
// look at an error thrown at once there, so right work was called wrong and the agent turned the throw into a promise.
test('a refusal counts whether it is thrown at once or comes as a rejected promise', async () => {
  const CHECK = [{ ...CHECKS[1], code: 'const s = (await load("./users.js")).createStore(); await s.add("ann", "x"); await assert.rejects(() => s.add("ann", "y"), { name: "Error", message: "name taken" });' }];
  const LATER = GOOD.replace('if (m.has(n)) throw new Error("name taken"); ', 'if (m.has(n)) return Promise.reject(new Error("name taken")); ');
  assert.notEqual(LATER, GOOD);
  for (const code of [GOOD, LATER]) {
    const dir = folder({ 'SPEC.md': SPEC, 'package.json': '{}', 'users.js': code });
    const q = qaSession(dir, [CHECK]);
    await writeQaChecks(q.session, SPEC, 'x');
    assert.match(await q.check('FR-2'), /FR-2 VERIFIED/);
    fs.writeFileSync(path.join(dir, 'users.js'), code.replace('name taken', 'no'));
    assert.match(await q.check('FR-2'), /FR-2 NOT verified/, 'another error is still a fault');
    fs.writeFileSync(path.join(dir, 'users.js'), code.replace(/if \(m\.has\(n\)\) (?:throw|return)[^;]*; /, ''));
    assert.match(await q.check('FR-2'), /FR-2 NOT verified/, 'and so is no refusal at all');
  }
});

test('a Python module is checked the same way', async (t) => {
  if (require('node:child_process').spawnSync('python', ['--version']).status !== 0) return t.skip('no Python here');
  const spec = '- FR-1: sales.py has total(rows)\n', dir = folder({ 'SPEC.md': spec, 'sales.py': 'def total(rows):\n    return sum(rows)\n' });
  const q = qaSession(dir, [[{ id: 'FR-1', kind: 'script', code: 'm = load("sales.py")\nassert m.total([1, 2]) == 3' }, { id: 'FR-2', kind: 'script', code: 'm = load("sales.py")\nassert m.total([]) == 1, "wrong"' }]]);
  await writeQaChecks(q.session, spec, 'x');
  assert.match(await q.check('FR-1'), /FR-1 VERIFIED/);
  assert.match(await q.check('FR-2'), /FR-2 NOT verified[\s\S]*AssertionError wrong/);
});

// Found with a small model on 27 December 2026: every check of a command line tool wanted to start without its data
// file, was refused as dangerous, and six good checks were thrown away.
test('a check starts without a data file, and never touches the files of the user', async (t) => {
  const spec = '- FR-1: `node tally.js add N` stores N in tally.json\n- FR-2: `node tally.js total` prints the sum\n- FR-3: x\n';
  const dir = folder({ 'SPEC.md': spec, 'package.json': '{}', 'keep/note.txt': 'mine', 'tally.json': '[100]', 'node_modules/one/index.js': 'module.exports = 1;',
    'tally.js': "const fs = require('fs'), one = require('one'); let l = []; try { l = JSON.parse(fs.readFileSync('tally.json', 'utf8')); } catch {}\nconst [c, n] = process.argv.slice(2);\nif (c === 'add') { l.push(+n * one); fs.writeFileSync('tally.json', JSON.stringify(l)); } else console.log(l.reduce((a, b) => a + b, 0));\n" });
  const q = qaSession(dir, [[
    { id: 'FR-1', kind: 'script', code: "const db = path.join(process.cwd(), 'tally.json'); if (fs.existsSync(db)) fs.rmSync(db, { force: true }); cli('tally.js', 'add', '5'); assert.deepEqual(JSON.parse(fs.readFileSync(db, 'utf8')), [5]);" },
    { id: 'FR-2', kind: 'script', code: "remove('tally.json'); cli('tally.js', 'add', '2'); cli('tally.js', 'add', '3'); assert.equal(cli('tally.js', 'total').stdout.trim(), '5');" },
  ]]);
  q.session.data.requirements.push({ id: 'FR-3', text: 'x', status: 'unverified' });
  await writeQaChecks(q.session, spec, 'x');
  assert.match(await q.check('FR-1'), /FR-1 VERIFIED/);
  assert.match(await q.check('FR-2'), /FR-2 VERIFIED/);
  assert.equal(fs.readFileSync(path.join(dir, 'tally.json'), 'utf8'), '[100]', 'the data of the user is as it was');
  assert.equal(fs.existsSync(path.join(dir, '.drops')), false, 'the copy is gone');

  const { prepare, NOT_RUN } = require('../src/main/qa-script'), { spawnSync } = require('node:child_process');
  const tries = [['js', "cli('x'); fs.rmSync('../../../keep', { recursive: true }); assert.ok(1)"], ['js', `cli('x'); fs.unlinkSync(${JSON.stringify(path.join(dir, 'tally.json'))}); assert.ok(1)`], ['js', "cli('x'); fs.rmSync('.', { recursive: true }); assert.ok(1)"]];
  if (spawnSync('python', ['--version']).status === 0) tries.push(['python', "os.remove('../../../keep/note.txt')"], ['python', 'shutil.rmtree(os.getcwd())']); else t.diagnostic('no Python here');
  for (const [how, code] of tries) {
    const made = prepare(dir, 'FR-1', code, how), [bin, file] = made.command.split(' ');
    const r = spawnSync(bin, [file], { cwd: dir, encoding: 'utf8' });
    made.remove();
    assert.match(r.stdout, new RegExp(NOT_RUN), code);
    assert.equal(fs.readFileSync(path.join(dir, 'keep/note.txt'), 'utf8'), 'mine', code);
    assert.equal(fs.readFileSync(path.join(dir, 'tally.json'), 'utf8'), '[100]', code);
  }
  assert.equal(fs.existsSync(path.join(dir, '.drops')), false);
});

test('prepare.remove falls back to fs.promises.rm when rmSync fails with EBUSY', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-qa-rm-'));
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
  const { prepare } = require('../src/main/qa-script');
  const made = prepare(dir, 'RM-1', 'assert.ok(1)', 'js');
  const origRmSync = fs.rmSync;
  fs.rmSync = (p, o) => {
    if (String(p).includes('RM-1') && o?.recursive) {
      const e = new Error('EBUSY');
      e.code = 'EBUSY';
      throw e;
    }
    return origRmSync.call(fs, p, o);
  };
  try {
    await made.remove();
  } finally {
    fs.rmSync = origRmSync;
  }
  assert.equal(fs.existsSync(path.join(dir, '.drops')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
