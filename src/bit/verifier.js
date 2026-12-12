// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { captureTestProcess } = require('./test-runner');
const MAX_VERIFY_CONCURRENCY = 3;
const MAX_VERIFY_TIMEOUT_SEC = 480;

/**
 * Auto-detect a verification profile for any Node/TS/Python/Go/Rust project.
 * @param {string} rootDir
 */
function detectVerifyProfile(rootDir) {
  /** @type {Array<{ name: string, cmd: string, required: boolean, detected: boolean }>} */
  const steps = [];
  const pkgPath = path.join(rootDir, 'package.json');

  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = pkg.scripts || {};
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };

      if (scripts.typecheck) {
        steps.push({ name: 'typecheck', cmd: 'npm run typecheck', required: true, detected: true });
      } else if (fs.existsSync(path.join(rootDir, 'tsconfig.json')) || deps.typescript) {
        steps.push({ name: 'typecheck', cmd: 'npx tsc --noEmit', required: true, detected: true });
      }

      if (scripts.lint) {
        steps.push({ name: 'lint', cmd: 'npm run lint', required: false, detected: true });
      } else if (deps.eslint) {
        steps.push({ name: 'lint', cmd: 'npx eslint . --quiet', required: false, detected: true });
      }

      if (scripts.test && !/no test specified/i.test(String(scripts.test))) {
        steps.push({ name: 'test', cmd: 'npm test', required: true, detected: true });
      }

      if (scripts.build) {
        steps.push({ name: 'build', cmd: 'npm run build', required: true, detected: true });
      }
    } catch { /* ignore malformed package.json */ }
  }

  if (!steps.length && (fs.existsSync(path.join(rootDir, 'pyproject.toml')) || fs.existsSync(path.join(rootDir, 'pytest.ini')))) {
    steps.push({ name: 'test', cmd: 'pytest -q', required: true, detected: true });
  }
  if (!steps.length && fs.existsSync(path.join(rootDir, 'go.mod'))) {
    steps.push({ name: 'test', cmd: 'go test ./...', required: true, detected: true });
    steps.push({ name: 'build', cmd: 'go build ./...', required: true, detected: true });
  }
  if (!steps.length && fs.existsSync(path.join(rootDir, 'Cargo.toml'))) {
    steps.push({ name: 'test', cmd: 'cargo test', required: true, detected: true });
  }

  const hasDetected = steps.length > 0;
  return {
    steps,
    timeoutSec: MAX_VERIFY_TIMEOUT_SEC,
    noVerifierPolicy: hasDetected ? 'enforce' : 'propose-only',
  };
}

/**
 * Build a structured reproduction spec from a finding.
 * @param {import('./types').Finding} finding
 * @param {{ source?: string, command?: string, url?: string }} [ctx]
 */
function buildReproSpec(finding, ctx = {}) {
  if (ctx.url) return { type: 'http', method: 'GET', url: ctx.url, source: 'configured' };
  if (ctx.command) return { type: 'command', command: ctx.command, source: 'configured' };
  // Finding evidence describes a failure. It cannot nominate a program or endpoint to execute.
  return { type: 'none' };
}

async function runCmd(cmd, cwd, timeoutMs, signal) {
  const result = await captureTestProcess(cmd, [], { cwd, timeoutMs, signal, shell: true });
  return {
    completed: result.completed,
    exitCode: result.exitCode,
    output: `${result.stdout}\n${result.stderr}`.trim().slice(0, 4000),
  };
}

/**
 * Execute a repro check. Returns `reproduced: true` when the error still occurs.
 * @param {ReturnType<typeof buildReproSpec>} reproSpec
 * @param {string} cwd
 */
async function runReproCheck(reproSpec, cwd, signal = undefined) {
  signal?.throwIfAborted();
  if (!reproSpec || reproSpec.type === 'none') {
    return { ran: false, reproduced: false, output: 'No repro spec' };
  }
  if (reproSpec.type === 'http' && reproSpec.url) {
    const url = new URL(reproSpec.url);
    if (reproSpec.source !== 'configured' || url.protocol !== 'http:' ||
        !['127.0.0.1', '[::1]'].includes(url.hostname) || !url.port || url.username || url.password) {
      return { ran: false, reproduced: false, output: 'HTTP reproduction requires a configured local test endpoint.' };
    }
    try {
      const deadline = AbortSignal.timeout(8000);
      const res = await fetch(reproSpec.url, { method: 'GET', redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
      await res.body?.cancel();
      const reproduced = res.status >= 400;
      return { ran: true, reproduced, status: res.status, output: `${reproSpec.method || 'GET'} ${reproSpec.url} -> ${res.status}` };
    } catch (e) {
      return { ran: false, reproduced: false, output: `HTTP repro unreachable: ${e.message}` };
    }
  }
  if (reproSpec.command) {
    const r = await runCmd(reproSpec.command, cwd, 60_000, signal);
    return { ran: r.completed, reproduced: r.completed && r.exitCode !== 0, exitCode: r.exitCode, output: r.output };
  }
  return { ran: false, reproduced: false, output: 'No runnable repro command' };
}

/**
 * Run all steps of a verification profile inside `cwd`.
 * Adjacent steps in an explicitly named parallel group must be independent.
 * @param {{ steps?: Array<{ name: string, cmd: string, required?: boolean, parallelGroup?: string }>, timeoutSec?: number }} profile
 * @param {string} cwd
 */
async function runVerifyProfile(profile, cwd, signal = undefined) {
  const steps = Array.isArray(profile?.steps) ? profile.steps : [];
  if (!steps.length) {
    return { ran: false, allRequiredPassed: false, steps: [], passedCount: 0, failedCount: 0 };
  }
  const timeoutSec = Number(profile.timeoutSec) || MAX_VERIFY_TIMEOUT_SEC;
  const timeoutMs = Math.min(MAX_VERIFY_TIMEOUT_SEC, Math.max(10, timeoutSec)) * 1000;
  const results = [];
  const verifyStep = async (step) => {
    const r = await runCmd(step.cmd, cwd, timeoutMs, signal);
    return {
      name: step.name, cmd: step.cmd, required: step.required !== false,
      completed: r.completed, passed: r.completed && r.exitCode === 0, exitCode: r.exitCode, output: r.output.slice(0, 800),
    };
  };
  let next = 0;
  while (next < steps.length && !signal?.aborted) {
    const step = steps[next++];
    const batch = [step];
    if (step.parallelGroup) {
      while (batch.length < MAX_VERIFY_CONCURRENCY && steps[next]?.parallelGroup === step.parallelGroup) {
        batch.push(steps[next++]);
      }
    }
    results.push(...await Promise.all(batch.map(verifyStep)));
  }
  const passedCount = results.filter((step) => step.passed).length;
  return {
    ran: true,
    allRequiredPassed: !signal?.aborted && results.length === steps.length && results.every((step) => !step.required || step.passed),
    steps: results, passedCount, failedCount: results.length - passedCount,
  };
}

/**
 * @param {{ reproRanBefore?: boolean, reproBefore?: boolean, reproAfter?: boolean, genericPassed?: boolean }} opts
 * @returns {'VERIFIED_REPRO'|'VERIFIED_GENERIC'|'UNVERIFIED'}
 */
function determineVerificationLevel({ reproRanBefore = false, reproBefore = false, reproAfter = true, genericPassed = false }) {
  if (reproRanBefore && reproBefore && !reproAfter && genericPassed) return 'VERIFIED_REPRO';
  if (genericPassed) return 'VERIFIED_GENERIC';
  return 'UNVERIFIED';
}

module.exports = {
  detectVerifyProfile,
  buildReproSpec,
  runReproCheck,
  runVerifyProfile,
  determineVerificationLevel,
};
