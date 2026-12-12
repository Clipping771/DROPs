// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const childProcess = require('node:child_process');

const {
  extractRequirements,
  mapRequirementsToTests,
  checkInvariants,
  runProof,
} = require('../src/main/proof-engine');

test('Proof Engine: Requirement Extractor converts markdown specs and prompt bullets', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-ext-test-'));
  
  // 1. From markdown spec table
  const specContent = `# Specification\n| FR-1 | User can log in with password |\n| SEC-1 | Passwords must be hashed with bcrypt |\n| NFR-1 | Latency must be under 200ms |\n`;
  fs.writeFileSync(path.join(tmpDir, 'spec.md'), specContent, 'utf8');

  const reqsFromDoc = extractRequirements('Please implement spec.md features', tmpDir);
  assert.equal(reqsFromDoc.length, 3);
  assert.equal(reqsFromDoc[0].id, 'FR-1');
  assert.equal(reqsFromDoc[1].category, 'security');
  assert.equal(reqsFromDoc[2].category, 'invariant');

  // 2. From numbered or bulleted prompt
  const prompt = `Please build the payment module:\n1. Accept credit card charges\n2. Prevent raw credit card storage in database (security)\n3. Emit telemetry metrics`;
  const reqsFromPrompt = extractRequirements(prompt);
  assert.equal(reqsFromPrompt.length, 3);
  assert.equal(reqsFromPrompt[0].id, 'REQ-1');
  assert.equal(reqsFromPrompt[1].category, 'security');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Proof Engine maps an explicit pin and never guesses from a filename', () => {
  const reqs = [
    { id: 'REQ-1', text: 'Validate user authentication flow', category: /** @type {const} */ ('functional') },
    { id: 'REQ-2', text: 'Never expose raw stack traces in responses', category: /** @type {const} */ ('security') },
  ];

  assert.deepEqual(mapRequirementsToTests(reqs, ['tests/auth.test.js', 'tests/billing.test.js']), []);
  const mappings = mapRequirementsToTests(reqs, [
    { reqId: 'REQ-1', kind: 'test', target: 'tests/auth.test.js', expect: 'assert.equal(response.status, 200)' },
    { reqId: 'REQ-2', kind: 'test', target: 'tests/security.test.js' },
  ]);
  assert.equal(mappings.length, 1);
  assert.equal(mappings[0].kind, 'test');
  assert.equal(mappings[0].target, 'tests/auth.test.js');
});

test('pinned browser proof checks visible page text and keeps the approval gate', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-browser-proof-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'app.js'), 'module.exports = true;');
  let allowed = false;
  let visibleText = 'Wrong page';
  let calls = 0;
  t.mock.method(require('../src/main/browser'), 'act', async (_key, step) => {
    if (step.action === 'close') return { text: 'Closed' };
    calls++;
    return { url: 'http://localhost:3000/orders', visibleText, text: `Title: Orders ready\nVisible text:\n${visibleText}` };
  });
  const session = {
    data: { projectDir: root, mode: 'ask' }, procs: {},
    askPermission: async () => ({ decision: allowed ? 'allow' : 'deny' }), emitFrame: async () => {},
  };
  const requirements = [{ id: 'FR-1', text: 'Orders are visible', category: /** @type {const} */ ('functional') }];
  const pins = [{ reqId: 'FR-1', kind: /** @type {const} */ ('browser'), steps: [{ action: 'open', url: 'http://localhost:3000/orders' }],
    expect: 'Orders ready', expect_url: '/orders' }];
  const opts = { requirements, mappings: mapRequirementsToTests(requirements, pins), browserSession: session };
  assert.equal((await runProof(root, opts)).overallStatus, 'INCONCLUSIVE');
  assert.equal(calls, 0);
  allowed = true;
  assert.equal((await runProof(root, opts)).overallStatus, 'FAIL');
  visibleText = 'Orders ready';
  assert.equal((await runProof(root, opts)).overallStatus, 'PASS');
});

test('Proof Engine: Invariant Checker detects living contract & Never-Again violations', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-inv-test-'));

  // Create DROPs.md with a living contract (starts with ## Living Contracts)
  const dropsMd = `## Living Contracts\n- Never expose raw stack trace: must not return err.stack in responses\n`;
  fs.writeFileSync(path.join(tmpDir, 'DROPs.md'), dropsMd, 'utf8');

  // Create a bad source file violating the contract
  const badFile = path.join(tmpDir, 'src', 'api.js');
  fs.mkdirSync(path.dirname(badFile), { recursive: true });
  fs.writeFileSync(badFile, 'function handler(err) { return { error: err.stack }; }', 'utf8');

  const res = checkInvariants(tmpDir, ['src/api.js']);
  assert.equal(res.ok, false);
  assert.ok(res.contractViolations.length > 0);
  assert.ok(res.contractViolations[0].includes('no_raw_stack_trace'));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Proof Engine: Strict Evaluation distinguishes PASS, FAIL, and INCONCLUSIVE', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-run-test-'));

  // 1. Inconclusive test: requirement has no mapped test
  const incReport = await runProof(tmpDir, {
    requirements: [{ id: 'REQ-1', text: 'Implement unknown wizard', category: 'functional' }],
    mappings: [], // empty mappings
  });
  assert.equal(incReport.overallStatus, 'INCONCLUSIVE');
  assert.equal(incReport.overallVerified, false);
  assert.equal(incReport.requirements[0].status, 'INCONCLUSIVE');

  const target = 'feature.test.js';
  const requirements = [{ id: 'REQ-2', text: 'Basic assertion check', category: 'functional' }];
  const mappings = [{ reqId: 'REQ-2', kind: 'test', target }];
  fs.writeFileSync(path.join(tmpDir, target), "require('node:test')('works', () => require('node:assert/strict').equal(2, 2));");
  const passReport = await runProof(tmpDir, { requirements, mappings });
  assert.equal(passReport.overallStatus, 'PASS');
  assert.equal(passReport.requirements[0].runCount, 1);

  fs.writeFileSync(path.join(tmpDir, target), "require('node:test')('fails', () => require('node:assert/strict').equal(2, 3));");
  const failReport = await runProof(tmpDir, { requirements, mappings });
  assert.equal(failReport.overallStatus, 'FAIL');
  assert.equal(failReport.overallVerified, false);
  assert.equal(failReport.requirements[0].status, 'FAIL');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Proof Engine runs project typechecks without a Windows console and reports failures', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-typecheck-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    scripts: { typecheck: 'node typecheck.js' },
  }));
  fs.writeFileSync(path.join(root, 'typecheck.js'), "if (process.env.DROPS_TEST_API_KEY) throw new Error('Inherited provider credential'); console.log('Fixture typecheck failed'); process.exitCode = 1;\n");

  const exec = t.mock.method(childProcess, 'execSync');
  const previous = process.env.DROPS_TEST_API_KEY;
  process.env.DROPS_TEST_API_KEY = 'fixture-only';
  let report;
  try { report = await runProof(root); }
  finally {
    if (previous === undefined) delete process.env.DROPS_TEST_API_KEY;
    else process.env.DROPS_TEST_API_KEY = previous;
  }
  const call = exec.mock.calls.find(({ arguments: [cmd] }) => cmd === 'npm run typecheck');
  assert.equal(call?.arguments[1]?.windowsHide, true);
  assert.equal(report.overallStatus, 'FAIL');
  assert.match(report.regressions[0], /Fixture typecheck failed/);
});

test('Proof Engine requires a mapped runner rather than a free-form command', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-false-pass-test-'));

  // Free-form command output has no independently observed runner events.
  const report = await runProof(tmpDir, {
    requirements: [{ id: 'REQ-SKIP', text: 'Skipped feature test', category: 'functional' }],
    mappings: [{ reqId: 'REQ-SKIP', kind: 'test', target: 'node --version' }],
  });

  // Strict rule: passCount === 0 MUST NOT pass!
  assert.notEqual(report.overallStatus, 'PASS');
  assert.equal(report.overallVerified, false);
  assert.equal(report.requirements[0].status, 'INCONCLUSIVE');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('Proof Engine requires evidence for contracts and handles real Node test reports', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-proof-evidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const requirements = [{ id: 'SEC-1', text: 'Require MFA on password reset', category: /** @type {const} */ ('security') }];
  const contract = await runProof(root, { requirements, mappings: [{ reqId: 'SEC-1', kind: 'contract', target: requirements[0].text }] });
  assert.equal(contract.overallStatus, 'INCONCLUSIVE');

  const target = 'mapped check.test.js';
  const file = path.join(root, target);
  const mappings = [{ reqId: 'SEC-1', kind: /** @type {const} */ ('test'), target }];
  fs.writeFileSync(file, "require('node:test').skip('disabled check', () => {});");
  assert.equal((await runProof(root, { requirements, mappings })).overallStatus, 'INCONCLUSIVE');
  fs.writeFileSync(file, "require('node:test')('passing check', () => require('node:assert').strictEqual(1 + 1, 2));");
  const mismatchedPin = [{ ...mappings[0], expect: 'assertMfaRequired()' }];
  const mismatched = await runProof(root, { requirements, mappings: mismatchedPin });
  assert.equal(mismatched.overallStatus, 'INCONCLUSIVE');
  assert.match(mismatched.requirements[0].evidence, /pinned assertion was not found/);
  assert.equal((await runProof(root, { requirements, mappings })).overallStatus, 'PASS');
  fs.appendFileSync(file, "\nrequire('node:test').skip('another acceptance case', () => {});");
  const partial = await runProof(root, { requirements, mappings });
  assert.equal(partial.overallStatus, 'INCONCLUSIVE');
  assert.equal(partial.requirements[0].skippedCount, 1);
});


test('Proof Engine marks results inconclusive when application contents change during a check', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-changing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'app.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(root, 'feature.test.js'), `
    require('node:test')('check', () => {
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const file = require('node:path').join(__dirname, 'app.js');
      assert.equal(require(file), 1);
      const stat = fs.statSync(file);
      fs.writeFileSync(file, 'module.exports = 2;\\n');
      fs.utimesSync(file, stat.atime, stat.mtime);
    });
  `);
  const result = await runProof(root, {
    requirements: [{ id: 'FR-1', text: 'Returns the expected value', category: 'functional' }],
    mappings: [{ reqId: 'FR-1', kind: 'test', target: 'feature.test.js' }],
  });
  assert.equal(result.overallStatus, 'INCONCLUSIVE');
  assert.equal(result.requirements[0].runCount, 1);
  assert.match(result.requirements[0].evidence, /contents changed/);
});

test('Proof Engine blocks the free-shipping false PASS with reviewer-owned acceptance', async (t) => {
  const { acceptanceFile } = require('../src/bit/acceptance');
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-reviewer-'));
  const project = path.join(fixture, 'project');
  const reviewer = path.join(fixture, 'reviewer');
  fs.mkdirSync(project);
  fs.mkdirSync(reviewer);
  const previous = process.env.DROPS_ACCEPTANCE_DIR;
  process.env.DROPS_ACCEPTANCE_DIR = reviewer;
  t.after(() => {
    if (previous === undefined) delete process.env.DROPS_ACCEPTANCE_DIR;
    else process.env.DROPS_ACCEPTANCE_DIR = previous;
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(project, 'shipping.cjs'), 'module.exports = () => 0;');
  fs.writeFileSync(path.join(project, 'shipping.test.cjs'), "require('node:test')('50 ships free', () => require('node:assert/strict').equal(require('./shipping.cjs')(50), 0));");
  const testName = 'threshold.test.cjs';
  const external = path.join(reviewer, testName);
  fs.writeFileSync(external, "require('node:test')('49 pays shipping', () => require('node:assert/strict').equal(require(require('node:path').join(process.cwd(), 'shipping.cjs'))(49), 5));");
  const requirements = [{ id: 'FR-1', text: 'Apply free shipping only at 50 or above', category: /** @type {const} */ ('functional') }];
  const mappings = [{ reqId: 'FR-1', kind: /** @type {const} */ ('test'), target: 'shipping.test.cjs' }];
  const independentTests = { 'FR-1': { test: testName, sha256: acceptanceFile(project, testName).sha256 } };

  assert.equal((await runProof(project, { requirements, mappings })).overallStatus, 'PASS');
  assert.equal((await runProof(project, { requirements, mappings, independentTests: {} })).overallStatus, 'INCONCLUSIVE');
  assert.equal((await runProof(project, { requirements, mappings, independentTests })).overallStatus, 'FAIL');
  fs.writeFileSync(path.join(project, 'shipping.cjs'), 'module.exports = (total) => total >= 50 ? 0 : 5;');
  assert.equal((await runProof(project, { requirements, mappings, independentTests })).overallStatus, 'PASS');
  fs.appendFileSync(external, '\n// Changed after fingerprinting');
  assert.equal((await runProof(project, { requirements, mappings, independentTests })).overallStatus, 'INCONCLUSIVE');
  process.env.DROPS_ACCEPTANCE_DIR = project;
  assert.throws(() => acceptanceFile(project, 'shipping.test.cjs'), /outside the project/);
});
