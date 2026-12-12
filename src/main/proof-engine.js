// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const childProcess = require('node:child_process');
const contracts = require('./contracts');
const codegraph = require('./codegraph');
const neverAgain = require('./never-again');
const { sourceFingerprint } = require('./agent-evidence');
const { runNodeTests, verificationEnv } = require('../bit/test-runner');
const { runAcceptance, acceptancePassed } = require('../bit/acceptance');
const { detectVerifyProfile } = require('../bit/verifier');
const { resolveInRoot } = require('./tools');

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
 * @property {'test'|'typecheck'|'contract'|'command'|'manual'|'browser'} kind
 * @property {string} [target] Test file, command, or contract rule
 * @property {string} [expect] Expected output or outcome
 * @property {Array<{ action: string, [key: string]: unknown }>} [steps] Pinned browser steps
 * @property {string} [expect_url] Expected pathname
 * @property {string} [forbid] Text that must be absent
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
        const abs = resolveInRoot(rootDir, file);
        const stat = fs.statSync(abs);
        if (stat.isFile() && stat.size <= 1024 * 1024) {
          const doc = fs.readFileSync(abs, 'utf8');
          // Match markdown table: | FR-1 | Description |
          for (const m of doc.matchAll(/^\|\s*((?:FR|NFR|SEC|REQ)-\d+)\s*\|\s*([^|\r\n]+)/gm)) {
            const id = m[1].trim();
            const desc = m[2].trim();
            const cat = id.startsWith('SEC') ? 'security' : (id.startsWith('NFR') ? 'invariant' : 'functional');
            reqs.push({ id, text: desc, category: cat });
          }
        }
      } catch { /* skip inaccessible or out-of-project specs */ }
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
 * Select explicit pins authored for these requirements.
 * @param {Requirement[]} requirements
 * @param {RequirementMapping[]} [pins]
 * @returns {RequirementMapping[]}
 */
function mapRequirementsToTests(requirements, pins = []) {
  const known = new Set(requirements.map((requirement) => requirement.id));
  return (Array.isArray(pins) ? pins : []).filter((pin) => {
    if (!known.has(pin?.reqId)) return false;
    if (pin.kind === 'browser') return !!(pin.steps?.length && pin.expect?.trim());
    return typeof pin.target === 'string' && pin.target.trim()
      && (pin.kind === 'contract' || (pin.kind === 'test' && typeof pin.expect === 'string' && pin.expect.trim()));
  });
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
  const neverAgainViolations = neverAgain.verifyFiles(rootDir, changedFiles, { includeRegisteredFiles: true });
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
    } catch (error) { contractViolations.push(`Living Contracts could not run: ${error.message}`); }

    // 2. Check AST Impact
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
 *   independentTests?: Record<string, { test: string, sha256: string }>,
 *   browserSession?: any,
 *   signal?: AbortSignal,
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

  const fingerprint = sourceFingerprint(rootDir);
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
      const env = verificationEnv();
      require('./shell').withCapturedStdio((stdio) => childProcess.execSync(cmd, { cwd: rootDir, stdio, windowsHide: true, timeout: timeoutMs, env }));
    } catch (err) {
      const errMsg = err.stdout ? err.stdout.toString() : err.message;
      regressions.push(`Typecheck failed: ${errMsg.slice(-300)}`);
    }
  }

  // Execute each requirement's verification mapping
  for (const req of requirements) {
    const matching = mappings.filter((m) => m.reqId === req.id);
    if (matching.length !== 1) {
      evidences.push({
        reqId: req.id,
        text: req.text,
        status: 'INCONCLUSIVE',
        evidence: matching.length ? 'Multiple mappings were provided for this requirement.'
          : 'No test or validation mapping defined for this requirement.',
      });
      continue;
    }

    const [map] = matching;
    if (map.kind === 'browser') {
      const session = opts.browserSession;
      if (!session || session.data?.projectDir !== rootDir || !map.steps?.length || !map.expect?.trim()) {
        evidences.push({ reqId: req.id, text: req.text, status: 'INCONCLUSIVE', evidence: 'This browser pin needs steps, expected visible text, and an authorised session.' });
        continue;
      }
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
      const result = await require('./agent-qa').runOneCheck(session, map, req.id, { signal }, {});
      evidences.push({ reqId: req.id, text: req.text,
        status: result.refused || signal.aborted ? 'INCONCLUSIVE' : result.passed ? 'PASS' : 'FAIL',
        evidence: result.refused || result.detail?.split('\n')[0] || 'Browser verification was interrupted.',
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

    if (map.kind === 'test' && typeof map.target === 'string' && /\.(?:test|spec)\.[cm]?js$/.test(map.target)) {
      try {
        const root = fs.realpathSync(rootDir);
        const file = fs.realpathSync(path.resolve(root, map.target));
        const rel = path.relative(root, file);
        if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) || !fs.statSync(file).isFile()) {
          throw new Error('Mapped test must be a regular file in the project.');
        }
        const before = fs.readFileSync(file);
        if (map.expect && !before.toString('utf8').includes(map.expect)) {
          evidences.push({ reqId: req.id, text: req.text, status: 'INCONCLUSIVE', evidence: 'The pinned assertion was not found in the mapped test.' });
          continue;
        }
        const result = await runNodeTests(root, [rel], timeoutMs);
        const unchanged = before.equals(fs.readFileSync(file));
        const passed = unchanged && result.completed && result.exitCode === 0 && result.passed > 0
          && result.failed === 0 && !result.cancelled && !result.skipped;
        const failed = unchanged && result.completed && (result.failed > 0 || result.exitCode !== 0);
        evidences.push({
          reqId: req.id, text: req.text, status: passed ? 'PASS' : failed ? 'FAIL' : 'INCONCLUSIVE',
          command: `node --test -- ${JSON.stringify(rel)}`,
          exitCode: result.exitCode, runCount: result.passed, skippedCount: result.skipped,
          evidence: !unchanged ? 'The mapped test changed during verification.'
            : !result.completed ? 'The runner did not report completed execution.'
            : `Node runner recorded ${result.passed} passed, ${result.failed} failed, ${result.skipped} skipped or todo, and ${result.cancelled} cancelled.`,
        });
      } catch {
        evidences.push({ reqId: req.id, text: req.text, status: 'INCONCLUSIVE', evidence: 'The mapped test could not be verified as a stable project file.' });
      }
      continue;
    }

    evidences.push({
      reqId: req.id, text: req.text, status: 'INCONCLUSIVE',
      evidence: 'This mapping needs an executable, project-local Node test file for passing evidence.',
    });
  }

  if (opts.independentTests) {
    for (const evidence of evidences) {
      if (evidence.status !== 'PASS') continue;
      try {
        const independent = opts.independentTests[evidence.reqId];
        if (!independent) throw new Error('No reviewer acceptance test was mapped to this requirement.');
        const result = await runAcceptance(rootDir, independent, { timeoutMs });
        if (acceptancePassed(result)) {
          evidence.evidence += ` Reviewer acceptance passed ${result.passed} test(s).`;
        } else {
          evidence.status = result.completed && result.failed > 0 ? 'FAIL' : 'INCONCLUSIVE';
          evidence.evidence = `Reviewer acceptance reported ${result.passed} passed, ${result.failed} failed, ${result.skipped ?? 0} skipped and ${result.cancelled ?? 0} cancelled.`;
        }
      } catch (error) {
        evidence.status = 'INCONCLUSIVE';
        evidence.evidence = error.message;
      }
    }
  }
  if (!fingerprint || fingerprint !== sourceFingerprint(rootDir)) {
    for (const evidence of evidences) {
      if (evidence.status !== 'PASS') continue;
      evidence.status = 'INCONCLUSIVE';
      evidence.evidence = 'Project contents changed or could not be fingerprinted during verification.';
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
