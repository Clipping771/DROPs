// A tick against what ran: which commands count as the check of a step.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { noteCommand, stepProof, judgeTicks, unprovenSteps } = require('../src/main/step-proof');

const ran = (...list) => { const run = {}; for (const [command, ok] of list) noteCommand(run, command, ok); return run; };
const step = (acceptance, more = {}) => ({ content: 'Add the list', status: 'completed', acceptance, ...more });

test('the check of a step counts when it, a line with it, or a wider one of its kind passed last', () => {
  assert.equal(stepProof(step('node a.js'), ran()), 'never');
  assert.equal(stepProof(step('node a.js'), ran(['node b.js', true])), 'never');
  assert.equal(stepProof(step('Run `node a.js`'), ran(['node  a.js', true])), 'passed');
  assert.equal(stepProof(step('node a.js'), ran(['npm ci && node a.js', true])), 'passed');
  assert.equal(stepProof(step('node a.js'), ran(['node a.js', false])), 'failed');
  assert.equal(stepProof(step('node --test a.test.js'), ran(['npm test', true])), 'passed');
  assert.equal(stepProof(step('npm run build'), ran(['npm test', true])), 'never');
  assert.equal(stepProof(step('node --check a.js'), ran(['node a.js --port 1', true])), 'passed', 'a file that ran can be read as code');
  assert.equal(stepProof(step('node --check a.js'), ran(['node a.js', false])), 'never');
  assert.equal(stepProof(step('node --check a.js'), ran(['node b.js', true])), 'never');
  assert.equal(stepProof(step('The list is shown'), ran()), 'none');
  assert.equal(stepProof(step('npm test'), {}, [{ display: 'npm test', failure: null, checkedAt: 5 }]), 'passed');
});

test('a check cannot be lost by leaving it out of the next list, and the model cannot clear the mark itself', () => {
  const before = [{ content: 'Add the list', status: 'in_progress', acceptance: 'node a.js' }];
  const [ticked] = judgeTicks(before, [{ content: 'Add the list', status: 'completed', unchecked: false }], ran(), []);
  assert.deepEqual([ticked.acceptance, ticked.unchecked], ['node a.js', true]);
  assert.equal(unprovenSteps([ticked], ran(), []).length, 1);
  const [proved] = judgeTicks([ticked], [{ content: 'Add the list', status: 'completed' }], ran(['node a.js', true]), []);
  assert.equal(proved.unchecked, undefined);
  assert.equal(judgeTicks([proved], [proved], ran(), [])[0].unchecked, undefined, 'proved in an earlier run');
  const plain = { content: 'Write', status: 'completed' };
  assert.deepEqual(judgeTicks([], [plain], ran(), []), [plain]);
});

// Found with a small model on 27 December 2026: a server with passing tests and a merged branch got "not tested".
test('each command of a line counts by its own exit code', () => {
  const run = {};
  noteCommand(run, 'node --check server.js; npm run test', true, [{ text: 'node --check server.js', code: 0 }]);
  assert.equal(stepProof(step('node --check server.js passes'), run), 'passed');
  assert.equal(stepProof(step('npm run test passes'), run), 'passed');
  noteCommand(run, 'node a.js; git status', true, [{ text: 'node a.js', code: 1 }]);
  assert.equal(stepProof(step('node a.js'), run), 'failed');
  noteCommand(run, 'node b.js; node c.js', false);
  assert.equal(stepProof(step('node c.js'), run), 'never', 'which part failed is not known');
  const inFolder = {};
  noteCommand(inFolder, 'cd billing; npm test; git status', true, [{ text: 'npm test', code: 0 }]);
  assert.equal(stepProof(step('npm test passes'), inFolder), 'never', 'the tests of one folder');
});

test('a sentence that starts with a tool is no command to run', () => {
  for (const text of ['git show on both branch tips and read greet.js', "node -e check of greet(' Ada ') === 'Hello Ada!' and npm run test",
    'git status clean and git log --graph shows merge commit with both parents', 'git status clean', 'node server.js prints the port']) assert.equal(stepProof(step(text), ran()), 'none', text);
  assert.equal(stepProof(step('npm run test and npm run build'), ran(['npm run test', true])), 'passed');
  // What follows the result is no argument, however the model counts it.
  for (const text of ['npm test passes 13 tests', 'npm test passes all tests', 'npm test passed 7/7; all seven checks VERIFIED', 'npm test passes (7/7) and all 7 requirements VERIFIED', "npm test passes 6/6, covering '_' separator"]) {
    assert.equal(stepProof(step(text), ran(['npm test', true])), 'passed', text);
    assert.equal(stepProof(step(text), ran(['npm test', false])), 'failed', text);
  }
  assert.equal(stepProof(step('python -m unittest discover -v passes 13 tests'), ran(['python -m unittest discover -v', true])), 'passed');
  assert.equal(stepProof(step('node --test "a and b.test.js"'), ran()), 'never');
  assert.equal(stepProof(step('git commit -m "x" passes'), ran()), 'never');
});

// Found with a small model on 27 December 2026: PowerShell broke the quotes of a one-line script; the solved task got "failed".
test('looking at Python files leaves no folder behind in the project', async (t) => {
  const fs = require('node:fs'), path = require('node:path'), dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'drops-py-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (require('node:child_process').spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['--version']).status !== 0) return t.skip('needs Python');
  fs.writeFileSync(path.join(dir, 'a.py'), 'x = 1\n');
  const graph = require('../src/main/codegraph');
  await graph.checkAllProblemsAsync(dir); assert.deepEqual(fs.readdirSync(dir), ['a.py']);
  const said = await require('../src/main/tools').diagnose(path.join(dir, 'a.py'), 'x = 1\n', dir);
  assert.match(said, /syntax OK|^$/); assert.deepEqual(fs.readdirSync(dir), ['a.py'], 'also after writing one file');
  fs.writeFileSync(path.join(dir, 'b.py'), 'x = (\n'); assert.match(JSON.stringify(await graph.checkAllProblemsAsync(dir)), /b\.py/, 'a real error is still found');
});

test('a one-line script that does not parse says nothing about the project', (t) => {
  const { brokenOneLiner } = require('../src/main/agent-evidence');
  const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'drops-line-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  fs.writeFileSync(path.join(dir, 'broken.js'), 'exports.a = (\n');
  const said = (code) => { const r = spawnSync(process.execPath, ['-e', code], { cwd: dir, encoding: 'utf8' }); return r.stdout + r.stderr; };
  assert.equal(brokenOneLiner('node -e "x"', said("console.log('a")), true);
  assert.equal(brokenOneLiner('python -c "x"', '  File "<string>", line 1\n    print(\'a\n          ^\nSyntaxError: unterminated string literal (detected at line 1)'), true);
  // Each of these is about the work: they stay failed checks.
  for (const code of ["require('./broken')", "JSON.parse('{a')", "require('node:assert').equal(1, 2)", "require('./broken.js').b()", "new Function('(')"]) {
    assert.equal(brokenOneLiner('node -e "x"', said(code)), false, code);
  }
  assert.equal(brokenOneLiner('npm test; node -e "x"', said("console.log('a")), false, 'another part of the line did run');
  // PowerShell itself refused the quotes: Python never started. Seen in a real run, which was then sent back again and again.
  const refused = "python.exe : ScriptBlock should only be specified as a value of the Command parameter.\nAt line:1 char:152\n+ ... g']='utf8'; python -c \"import re\n    + CategoryInfo          : InvalidArgument: (:) [python.exe], ParameterBindingException\n    + FullyQualifiedErrorId : IncorrectValueForCommandParameter";
  assert.equal(brokenOneLiner('python -c "assert x"', refused), true, 'the shell refused the line, no check ran');
  assert.equal(brokenOneLiner('python -c "assert x"', `AssertionError: a\n${refused}`), false, 'something ran before it');
  assert.equal(brokenOneLiner('python verify.py', refused), false, 'only for a line with its code inside');
  assert.equal(brokenOneLiner('node app.js', said("console.log('a")), false);
});
