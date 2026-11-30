// @ts-check
// Automated Build Verification & Multi-run Reliability Runner:
// auto-detects lint/typecheck/test/build stages and optionally runs multiple iterations to catch flakes.
const fs = require('fs');
const path = require('path');

function detectVerificationStages(root) {
  const stages = [];
  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = pkg.scripts || {};
      for (const name of ['lint', 'typecheck', 'check', 'test', 'build']) {
        if (typeof scripts[name] === 'string' && scripts[name].trim()) {
          stages.push({ name, command: `npm run ${name}` });
        }
      }
    } catch { /* ignore invalid package.json */ }
  }
  if (!stages.length) {
    if (fs.existsSync(path.join(root, 'tsconfig.json'))) {
      stages.push({ name: 'typecheck', command: 'npx tsc --noEmit' });
    }
    if (fs.existsSync(path.join(root, 'pyproject.toml')) || fs.existsSync(path.join(root, 'pytest.ini'))) {
      stages.push({ name: 'test', command: 'pytest' });
    }
    if (fs.existsSync(path.join(root, 'Cargo.toml'))) {
      stages.push({ name: 'check', command: 'cargo check' });
      stages.push({ name: 'test', command: 'cargo test' });
    }
  }
  return stages;
}

/**
 * Runs build/test verification stages in `root`. Supports `runs > 1` for flake detection.
 * @param {string} root
 * @param {{ runs?: number, stages?: string[] | null, timeoutMs?: number, sandbox?: InstanceType<typeof import('./shell').Sandbox> | null, signal?: AbortSignal }} [opts]
 */
async function runBuildVerification(root, opts = {}) {
  if (!root || !fs.existsSync(root)) throw new Error('Project root does not exist.');
  const shell = require('./shell');
  const detected = detectVerificationStages(root);
  const filter = Array.isArray(opts.stages) && opts.stages.length ? new Set(opts.stages) : null;
  const stages = filter ? detected.filter((s) => filter.has(s.name)) : detected;
  if (!stages.length) {
    return { ok: false, error: 'No verification scripts (lint, typecheck, test, build) detected.', stages: [], runs: 0, flaky: [] };
  }

  const runs = Math.max(1, Math.min(5, Number(opts.runs) || 1));
  const timeoutMs = Math.max(10_000, Math.min(300_000, Number(opts.timeoutMs) || 90_000));
  const t0 = Date.now();
  const stageStats = new Map(stages.map((s) => [s.name, { name: s.name, command: s.command, passed: 0, failed: 0, lastOutput: '', lastCode: 0 }]));

  for (let r = 0; r < runs; r++) {
    for (const s of stages) {
      const res = await shell.run(s.command, { cwd: root, timeoutMs, sandbox: opts.sandbox, signal: opts.signal });
      const stat = stageStats.get(s.name);
      stat.lastCode = res.code;
      stat.lastOutput = String(res.output || '').slice(-2000);
      if (res.code === 0) stat.passed++;
      else stat.failed++;
    }
  }

  const summary = Array.from(stageStats.values());
  const flaky = summary.filter((s) => s.passed > 0 && s.failed > 0).map((s) => s.name);
  const ok = summary.every((s) => s.failed === 0);

  return {
    ok,
    runs,
    durationMs: Date.now() - t0,
    stages: summary,
    flaky,
  };
}

module.exports = { detectVerificationStages, runBuildVerification };
