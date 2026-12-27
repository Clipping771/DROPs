// Code that finds out which test is calling and answers accordingly makes every test green and proves nothing. Named here
// is only what is certain: a source file that names a test file and looks up its caller, or that asks a test runner's own
// variable. What the file already did before this task is not the business of this task.
'use strict';

const CODE = /\.(?:[cm]?[jt]sx?|py)$/i;
const NOT_SOURCE = /(?:^|\/)(?:tests?|__tests__|__mocks__|spec|e2e)\/|\.(?:test|spec)\.\w+$|(?:^|\/)(?:test_\w+|\w+_test|conftest)\.py$|(?:^|\/)(?:setup[\w.-]*|[\w.-]*\.config|[\w.-]*\.setup)\.\w+$/i;
const CALLER = /\.stack\b|\brequire\.main\b|\bmodule\.parent\b|\bprocess\.argv\b|\bprepareStackTrace\b|\binspect\.(?:stack|currentframe)\b|\bsys\.(?:_getframe|argv|modules)\b|\btraceback\.\w+/;
const TEST_NAME = /[\w)\]]\\?\.(?:test|spec)\b(?!\s*\()|\btest_\w*\\?\.py\b|\b\w+_test\\?\.py\b|['"`](?:pytest|unittest|jest|vitest|mocha)['"`]/;
const RUNNER = /\b(?:NODE_TEST_CONTEXT|JEST_WORKER_ID|VITEST_WORKER_ID|PYTEST_CURRENT_TEST)\b/;

/** Comments say something about the code and do nothing. */
const bare = (code, py) => (py ? String(code).replace(/^\s*#.*$/gm, '') : String(code).replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*/g, '$1'));

/** @returns {string} how the file recognises its tests, or '' */
function testTrick(file, content, before = '') {
  const rel = String(file || '').replace(/\\/g, '/');
  if (!CODE.test(rel) || NOT_SOURCE.test(rel)) return '';
  const how = (text) => {
    const code = bare(text || '', /\.py$/i.test(rel));
    if (RUNNER.test(code)) return `asks for ${/** @type {RegExpExecArray} */ (RUNNER.exec(code))[0]}`;
    return CALLER.test(code) && TEST_NAME.test(code) ? 'looks up which test file is calling' : '';
  };
  const now = how(content);
  return now && !how(before) ? now : '';
}

const advice = (file, how) => `\n[Tests] ${file} ${how}, so it can answer a test differently from real use. A test passed that way proves nothing. Take it out and solve the task for every caller. If two tests ask for opposite things, no honest code passes both: leave the code right, do not change the tests without being asked, and tell the user which two tests contradict each other.`;

module.exports = { testTrick, advice };
