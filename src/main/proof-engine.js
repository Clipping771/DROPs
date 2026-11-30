// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { execSync, execFileSync } = require('child_process');
const contracts = require('./contracts');
const codegraph = require('./codegraph');
const neverAgain = require('./never-again');
const { detectVerifyProfile } = require('../bit/verifier');

/**
 * @typedef {Object} Requirement
 * @property {string} id Unique identifier, e.g. "REQ-1"
 * @property {string} text Requirement statement
 * @property {'functional'|'invariant'|'security'|'performance'} category
 * @property {string} [suggestedValidation] Optional hint for validation
 */

/**
 * @typedef {Object} RequirementMapping
 * @property {string} reqId
 * @property {'test'|'typecheck'|'contract'|'command'|'manual'} kind
 * @property {string} [target] Test file, command, or contract rule
 * @property {string} [expect] Expected output or outcome
 */

/**
 * @typedef {Object} RequirementEvidence
 * @property {string} reqId
 * @property {string} text
 * @property {'PASS'|'FAIL'|'INCONCLUSIVE'} status
 * @property {string} evidence Command output, contract log, or failure reason
 * @property {string} [command] Command executed
 * @property {number} [exitCode] Process exit code
 * @property {number} [runCount] Number of tests passed
 * @property {number} [skippedCount] Number of tests skipped
 */

/**
 * @typedef {Object} ProofReport
 * @property {boolean} overallVerified True ONLY if all requirements PASS and zero regressions
 * @property {'PASS'|'FAIL'|'INCONCLUSIVE'} overallStatus
 * @property {RequirementEvidence[]} requirements
 * @property {string[]} regressions
 * @property {string[]} contractViolations
 * @property {string[]} impactWarnings
 * @property {number} durationMs
 * @property {string} summary
 */

// 1. REQUIREMENT EXTRACTOR
/**
 * Convert user request, task prompt, or markdown spec into explicit verifiable requirements.
 * Reuses markdown table parser from specRequirements when available.
 * 
 * @param {string} text User request or task string
 * @param {string} [rootDir] Optional project root to look for markdown spec files
 * @returns {Requirement[]}
 */
function extractRequirements(text, rootDir) {
  const reqs = [];
  const content = String(text || '').trim();

  // 1. Check if user referenced a markdown spec in workspace (e.g. spec.md)
  if (rootDir) {
    const fileMatches = content.match(/[\w./-]+\.(?:md|txt)\b/gi) || [];
    for (const file of fileMatches) {
      try {
        const abs = path.resolve(rootDir, file);
        if (fs.existsSync(abs)) {
          const doc = fs.readFileSync(abs, 'utf8');
          // Match markdown table: | FR-1 | Description |
          for (const m of doc.matchAll(/^\|\s*((?:FR|NFR|SEC|REQ)-\d+)\s*\|\s*([^|\r\n]+)/gm)) {
            const id = m[1].trim();
            const desc = m[2].trim();
            const cat = id.startsWith('SEC') ? 'security' : (id.startsWith('NFR') ? 'invariant' : 'functional');
            reqs.push({ id, text: desc, category: cat });
          }
        }
      } catch { /* skip unreadable */ }
    }
  }

  // 2. Parse bullet points or numbered lists in prompt
  if (reqs.length === 0) {
    const lines = content.split(/\r?\n/);
    let count = 1;
    for (const line of lines) {
      const bulletMatch = line.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/);
      if (bulletMatch) {
        const itemText = bulletMatch[1].trim();
        // Ignore tiny filler bullets
        if (itemText.length >= 8 && !/^(ok|thanks|hello|hi|please)\b/i.test(itemText)) {
          const isSec = /\b(security|auth|token|secret|xss|sql|sanitize)\b/i.test(itemText);
          const isInv = /\b(never|always|invariant|must not|performance|speed|memory)\b/i.test(itemText);
          reqs.push({
            id: `REQ-${count++}`,
            text: itemText,
            category: isSec ? 'security' : (isInv ? 'invariant' : 'functional'),
          });
        }
      }
    }
  }

  // 3. Fallback: single requirement from whole prompt
  if (reqs.length === 0 && content.length >= 6) {
    reqs.push({
      id: 'REQ-1',
      text: content.replace(/\r?\n/g, ' ').slice(0, 300),
      category: 'functional',
    });
  }

  return reqs;
}

// 2. REQUIREMENT-TO-TEST MAPPER
/**
 * Maps each requirement to an appropriate verification target or test.
 * 
 * @param {Requirement[]} requirements
 * @param {string} rootDir
 * @param {string[]} [existingTestFiles]
 * @returns {RequirementMapping[]}
 */
function mapRequirementsToTests(requirements, rootDir, existingTestFiles) {
  const tests = existingTestFiles || findWorkspaceTests(rootDir);
  const mappings = [];

  for (const req of requirements) {
    const tLower = req.text.toLowerCase();
    
    // Check if directly matches a contract rule
    if (req.category === 'security' || req.category === 'invariant') {
      mappings.push({
        reqId: req.id,
        kind: 'contract',
        target: req.text,
      });
      continue;
    }

    // Try to find matching test file by keywords or sub-tokens
    const words = tLower.split(/\W+/).filter((w) => w.length >= 3);
    let matchedTest = null;
    for (const testFile of tests) {
      const base = path.basename(testFile).toLowerCase();
      if (words.some((w) => base.includes(w) || w.includes(base.replace(/\.test\..*$/, '')))) {
        matchedTest = testFile;
        break;
      }
    }

    if (matchedTest) {
      mappings.push({
        reqId: req.id,
        kind: 'test',
        target: matchedTest,
      });
    }
  }

  return mappings;
}

/**
 * Scan workspace test files.
 * @param {string} rootDir
 * @returns {string[]}
 */
function findWorkspaceTests(rootDir) {
  const tests = [];
  const testDir = path.join(rootDir, 'tests');
  if (fs.existsSync(testDir)) {
    try {
      const entries = fs.readdirSync(testDir);
      for (const e of entries) {
        if (/\.(test|spec)\.[cm]?[jt]sx?$/i.test(e)) {
          tests.push(path.join('tests', e));
        }
      }
    } catch { /* ignore */ }
  }
  return tests;
}

// 3. INVARIANT CHECKER
/**
 * Run invariant probes: Living Contracts, Never-Again patterns, and AST impact.
 * 
 * @param {string} rootDir
 * @param {string[]} [changedFiles]
 * @returns {{ ok: boolean, contractViolations: string[], neverAgainViolations: string[], impactWarnings: string[] }}
 */
function checkInvariants(rootDir, changedFiles = []) {
  const contractViolations = [];
  const neverAgainViolations = [];
  const impactWarnings = [];

  // 1. Check Living Contracts
  if (changedFiles.length > 0) {
    try {
      const cRes = contracts.verifyFiles(rootDir, changedFiles);
      const violations = cRes?.violations || (Array.isArray(cRes) ? cRes : []);
      if (violations.length > 0) {
        for (const v of violations) {
          const fileLoc = v.file || v.relFile || '';
          contractViolations.push(`${fileLoc}:${v.line || 1} - [${v.kind || v.contractId || 'contract'}] ${v.reason || ''}`);
        }
      }
    } catch { /* ignore contract probe errors */ }

    // 2. Check Never-Again forbidden patterns
    for (const f of changedFiles) {
      try {
        const full = path.join(rootDir, f);
        if (fs.existsSync(full)) {
          const content = fs.readFileSync(full, 'utf8');
          const check = neverAgain.checkContentViolations(rootDir, f, content);
          if (!check.ok && check.violation) {
            neverAgainViolations.push(`${f} violates Never-Again rule [${check.violation.id}]: ${check.violation.reason}`);
          }
        }
      } catch { /* skip unreadable */ }
    }

    // 3. Check AST Impact
    try {
      for (const f of changedFiles) {
        const rep = codegraph.impactReport(rootDir, f);
        if (typeof rep === 'string' && rep.includes('depend on it')) {
          impactWarnings.push(rep.split('\n')[0]);
        }
      }
    } catch { /* skip graph error */ }
  }

  const ok = contractViolations.length === 0 && neverAgainViolations.length === 0;
  return { ok, contractViolations, neverAgainViolations, impactWarnings };
}

// 4. VERIFICATION RUNNER & EVIDENCE REPORT
/**
 * Run verification suite and compile rigorous evidence report.
 * 
 * @param {string} rootDir
 * @param {{
 *   requirements?: Requirement[],
 *   mappings?: RequirementMapping[],
 *   changedFiles?: string[],
 *   timeoutMs?: number
 * }} [opts]
 * @returns {Promise<ProofReport>}
 */
async function runProof(rootDir, opts = {}) {
  const startTime = Date.now();
  const requirements = opts.requirements || [];
  const mappings = opts.mappings || [];
  const changedFiles = opts.changedFiles || [];
  const timeoutMs = opts.timeoutMs || 45000;

  const evidences = [];
  const regressions = [];

  // Check Invariants First (Living Contracts & Never-Again)
  const inv = checkInvariants(rootDir, changedFiles);

  // Auto-detect project verification scripts (Layer 1 & 2)
  const profile = detectVerifyProfile(rootDir);
  const profileSteps = Array.isArray(profile?.steps) ? profile.steps : [];
  const hasTypecheck = profileSteps.some((s) => s.name === 'typecheck');

  if (hasTypecheck) {
    try {
      const cmd = profileSteps.find((s) => s.name === 'typecheck')?.cmd || 'npm run typecheck';
      execSync(cmd, { cwd: rootDir, stdio: 'pipe', timeout: timeoutMs });
    } catch (err) {
      const errMsg = err.stdout ? err.stdout.toString() : err.message;
      regressions.push(`Typecheck failed: ${errMsg.slice(-300)}`);
    }
  }

  // Execute each requirement's verification mapping
  for (const req of requirements) {
    const map = mappings.find((m) => m.reqId === req.id);
    if (!map) {
      evidences.push({
        reqId: req.id,
        text: req.text,
        status: 'INCONCLUSIVE',
        evidence: 'No test or validation mapping defined for this requirement.',
      });
      continue;
    }

    if (map.kind === 'contract') {
      // Contract / Invariant validation
      const violation = inv.contractViolations.find((v) => v.toLowerCase().includes(req.text.toLowerCase()));
      if (violation) {
        evidences.push({
          reqId: req.id,
          text: req.text,
          status: 'FAIL',
          evidence: `Living Contract violation: ${violation}`,
        });
      } else {
        evidences.push({
          reqId: req.id,
          text: req.text,
          status: 'INCONCLUSIVE',
          evidence: 'No requirement-specific passing check was recorded.',
        });
      }
      continue;
    }

    if (map.kind === 'test') {
      const target = map.target;
      const isTestFile = /\.(?:test|spec)\.[cm]?js$/.test(target);
      const cmd = isTestFile ? `node --test --test-reporter=tap ${target}` : target;

      try {
        const env = { ...process.env };
        delete env.NODE_TEST_CONTEXT;
        const options = { cwd: rootDir, env, stdio: /** @type {const} */ ('pipe'), timeout: timeoutMs };
        const out = (isTestFile
          ? execFileSync(process.execPath, ['--test', '--test-reporter=tap', '--', target], options)
          : execSync(cmd, options)).toString();
        
        // Strict verification rule: check for skipped tests or zero tests
        const passMatch = out.match(/^(?:#|ℹ) pass\s+(\d+)\s*$/m) || out.match(/(\d+)\s+passing/i);
        const failMatch = out.match(/^(?:#|ℹ) fail\s+(\d+)\s*$/m) || out.match(/(\d+)\s+failing/i);
        const skipMatch = out.match(/^(?:#|ℹ) skipped\s+(\d+)\s*$/m);

        const passCount = passMatch ? Number(passMatch[1]) : 0;
        const failCount = failMatch ? Number(failMatch[1]) : 0;
        const skipCount = skipMatch ? Number(skipMatch[1]) : 0;

        if (failCount > 0) {
          evidences.push({
            reqId: req.id,
            text: req.text,
            status: 'FAIL',
            command: cmd,
            exitCode: 1,
            runCount: passCount,
            skippedCount: skipCount,
            evidence: `Test failed (${failCount} failure${failCount > 1 ? 's' : ''}): ${out.slice(-300).trim()}`,
          });
        } else if (passCount === 0) {
          // No actual tests executed -> INCONCLUSIVE (Never treat skipped or empty run as pass)
          evidences.push({
            reqId: req.id,
            text: req.text,
            status: 'INCONCLUSIVE',
            command: cmd,
            runCount: 0,
            evidence: 'Test command succeeded but zero passing tests were detected.',
          });
        } else {
          evidences.push({
            reqId: req.id,
            text: req.text,
            status: 'PASS',
            command: cmd,
            exitCode: 0,
            runCount: passCount,
            skippedCount: skipCount,
            evidence: `Test passed (${passCount} passing tests).`,
          });
        }
      } catch (err) {
        const errOut = err.stdout ? err.stdout.toString() : (err.stderr ? err.stderr.toString() : err.message);
        evidences.push({
          reqId: req.id,
          text: req.text,
          status: 'FAIL',
          command: cmd,
          exitCode: err.status || 1,
          evidence: `Test execution failed with error: ${errOut.slice(-300).trim()}`,
        });
      }
    }
  }

  const failed = inv.contractViolations.length > 0 || inv.neverAgainViolations.length > 0 || regressions.length > 0;
  const { overallStatus, passCount } = summarizeProof(evidences.map((e) => e.status), failed);
  const durationMs = Date.now() - startTime;
  const summary = `Proof Engine: ${overallStatus} (${passCount}/${requirements.length} requirements verified in ${durationMs}ms)`;

  return {
    overallVerified: overallStatus === 'PASS',
    overallStatus,
    requirements: evidences,
    regressions: [...regressions, ...inv.neverAgainViolations],
    contractViolations: inv.contractViolations,
    impactWarnings: inv.impactWarnings,
    durationMs,
    summary,
  };
}

/** @param {Array<'PASS'|'FAIL'|'INCONCLUSIVE'>} statuses */
function summarizeProof(statuses, failed = false) {
  const passCount = statuses.filter((status) => status === 'PASS').length;
  /** @type {'PASS'|'FAIL'|'INCONCLUSIVE'} */
  const overallStatus = failed || statuses.includes('FAIL') ? 'FAIL'
    : passCount > 0 && passCount === statuses.length ? 'PASS' : 'INCONCLUSIVE';
  return { overallStatus, passCount };
}

module.exports = {
  summarizeProof,
  extractRequirements,
  mapRequirementsToTests,
  checkInvariants,
  runProof,
  verifyProof: runProof,
};
