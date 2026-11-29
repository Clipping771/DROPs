// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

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
    timeoutSec: 300,
    noVerifierPolicy: hasDetected ? 'enforce' : 'propose-only',
  };
}

/**
 * Build a structured reproduction spec from a finding.
 * @param {import('./types').Finding} finding
 * @param {{ source?: string, command?: string, url?: string }} [ctx]
 */
function buildReproSpec(finding, ctx = {}) {
  const evidence = (finding?.evidence || []).join('\n');
  const urlMatch = evidence.match(/https?:\/\/[^\s)'"]+/i);
  const testFileMatch = evidence.match(/([a-zA-Z0-9_./-]+\.(?:test|spec)\.[jt]sx?)/i);

  if (finding.kind === 'api-404' || finding.kind === 'api-5xx' || finding.kind === 'dead-internal-link' || ctx.url || urlMatch) {
    const methodMatch = evidence.match(/\b(GET|POST|PUT|PATCH|DELETE)\s+https?:\/\//i);
    return {
      type: 'http',
      method: methodMatch ? methodMatch[1].toUpperCase() : 'GET',
      url: ctx.url || (urlMatch ? urlMatch[0] : ''),
      source: ctx.source || 'browser',
    };
  }
  if (finding.kind === 'test-failure' || testFileMatch) {
    return {
      type: 'test',
      command: ctx.command || (testFileMatch ? `node --test ${testFileMatch[1]}` : ''),
      target: testFileMatch?.[1] || '',
      source: ctx.source || 'test-runner',
    };
  }
  if (ctx.command) {
    return {
      type: 'command',
      command: ctx.command,
      source: ctx.source || 'terminal',
    };
  }
  const fileMatch = evidence.match(/([a-zA-Z0-9_./-]+\.[jt]sx?)(?::\d+)?/);
  return {
    type: fileMatch ? 'syntax' : 'none',
    command: fileMatch ? `node --check "${fileMatch[1]}"` : '',
    target: fileMatch?.[1] || '',
    source: ctx.source || 'runtime',
  };
}

function runCmd(cmd, cwd, timeoutMs = 60_000) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return new Promise((resolve) => {
    exec(cmd, { cwd, env, timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      const output = `${stdout || ''}\n${stderr || ''}`.trim();
      const exitCode = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      resolve({ exitCode, output: output.slice(0, 4000) });
    });
  });
}

/**
 * Execute a repro check. Returns `reproduced: true` when the error still occurs.
 * @param {ReturnType<typeof buildReproSpec>} reproSpec
 * @param {string} cwd
 */
async function runReproCheck(reproSpec, cwd) {
  if (!reproSpec || reproSpec.type === 'none') {
    return { ran: false, reproduced: false, output: 'No repro spec' };
  }
  if (reproSpec.type === 'http' && reproSpec.url) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(reproSpec.url, { method: reproSpec.method || 'GET', signal: controller.signal });
      clearTimeout(t);
      const reproduced = res.status >= 400;
      return { ran: true, reproduced, status: res.status, output: `${reproSpec.method || 'GET'} ${reproSpec.url} -> ${res.status}` };
    } catch (e) {
      return { ran: true, reproduced: false, output: `HTTP repro unreachable: ${e.message}` };
    }
  }
  if (reproSpec.command) {
    const r = await runCmd(reproSpec.command, cwd, 60_000);
    return { ran: true, reproduced: r.exitCode !== 0, exitCode: r.exitCode, output: r.output };
  }
  return { ran: false, reproduced: false, output: 'No runnable repro command' };
}

/**
 * Run all steps of a verification profile inside `cwd`.
 * @param {{ steps?: Array<{ name: string, cmd: string, required?: boolean }>, timeoutSec?: number }} profile
 * @param {string} cwd
 */
async function runVerifyProfile(profile, cwd) {
  const steps = Array.isArray(profile?.steps) ? profile.steps : [];
  if (!steps.length) {
    return { ran: false, allRequiredPassed: false, steps: [], passedCount: 0, failedCount: 0 };
  }
  const timeoutMs = Math.max(10_000, Number(profile?.timeoutSec || 300) * 1000);
  const results = [];
  let allRequiredPassed = true;
  let passedCount = 0;
  let failedCount = 0;

  for (const step of steps) {
    const r = await runCmd(step.cmd, cwd, timeoutMs);
    const passed = r.exitCode === 0;
    if (passed) passedCount += 1;
    else {
      failedCount += 1;
      if (step.required !== false) allRequiredPassed = false;
    }
    results.push({ name: step.name, cmd: step.cmd, required: step.required !== false, passed, exitCode: r.exitCode, output: r.output.slice(0, 800) });
  }
  return { ran: true, allRequiredPassed, steps: results, passedCount, failedCount };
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
