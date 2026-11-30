// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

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

test('Proof Engine: Requirement-to-Test Mapper routes to appropriate test or contract probe', () => {
  const reqs = [
    { id: 'REQ-1', text: 'Validate user authentication flow', category: /** @type {const} */ ('functional') },
    { id: 'REQ-2', text: 'Never expose raw stack traces in responses', category: /** @type {const} */ ('security') },
  ];

  const mappings = mapRequirementsToTests(reqs, process.cwd(), ['tests/auth.test.js', 'tests/billing.test.js']);
  assert.equal(mappings.length, 2);
  assert.equal(mappings[0].kind, 'test');
  assert.equal(mappings[0].target, 'tests/auth.test.js');
  assert.equal(mappings[1].kind, 'contract');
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

  // 2. Passing test: mock requirement mapped to passing inline command
  const passReport = await runProof(tmpDir, {
    requirements: [{ id: 'REQ-2', text: 'Basic assertion check', category: 'functional' }],
    mappings: [{ reqId: 'REQ-2', kind: 'test', target: 'node -e "process.stdout.write(\'# pass 1\\n# fail 0\\n\')"' }],
  });
  assert.equal(passReport.overallStatus, 'PASS');
  assert.equal(passReport.overallVerified, true);
  assert.equal(passReport.requirements[0].status, 'PASS');
  assert.equal(passReport.requirements[0].runCount, 1);

  // 3. Failing test: mock requirement mapped to failing command
  const failReport = await runProof(tmpDir, {
    requirements: [{ id: 'REQ-3', text: 'Broken feature check', category: 'functional' }],
    mappings: [{ reqId: 'REQ-3', kind: 'test', target: 'node -e "process.stderr.write(\'AssertionError\'); process.exit(1)"' }],
  });
  assert.equal(failReport.overallStatus, 'FAIL');
  assert.equal(failReport.overallVerified, false);
  assert.equal(failReport.requirements[0].status, 'FAIL');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Proof Engine: False PASS Prevention (Skipped tests never count as passed)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-false-pass-test-'));

  // Test output reports 0 passed and 5 skipped
  const report = await runProof(tmpDir, {
    requirements: [{ id: 'REQ-SKIP', text: 'Skipped feature test', category: 'functional' }],
    mappings: [{ reqId: 'REQ-SKIP', kind: 'test', target: 'node -e "process.stdout.write(\'# pass 0\\n# fail 0\\n# skipped 5\\n\')"' }],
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
  const contract = await runProof(root, { requirements, mappings: mapRequirementsToTests(requirements, root) });
  assert.equal(contract.overallStatus, 'INCONCLUSIVE');

  const target = 'mapped check.test.js';
  const file = path.join(root, target);
  const mappings = [{ reqId: 'SEC-1', kind: /** @type {const} */ ('test'), target }];
  fs.writeFileSync(file, "require('node:test').skip('disabled check', () => {});");
  assert.equal((await runProof(root, { requirements, mappings })).overallStatus, 'INCONCLUSIVE');
  fs.writeFileSync(file, "require('node:test')('passing check', () => require('node:assert').strictEqual(1 + 1, 2));");
  assert.equal((await runProof(root, { requirements, mappings })).overallStatus, 'PASS');
});
