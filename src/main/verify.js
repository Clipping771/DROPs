// @ts-check
// Automated Build Verification & Multi-run Reliability Runner:
// auto-detects lint/typecheck/test/build stages and optionally runs multiple iterations to catch flakes.
const fs = require('fs');
const path = require('path');

function detectVerificationStages(root) {
  return detectStagesInDirectory(root);
}

function detectStagesInDirectory(root, inheritedManager = 'npm') {
  const stages = [];
  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = pkg.scripts || {};
      const manager = packageManager(root, pkg.packageManager, inheritedManager);
      for (const name of ['lint', 'typecheck', 'check', 'test', 'build']) {
        if (typeof scripts[name] === 'string' && scripts[name].trim()) {
          stages.push({ name, command: `${manager} run ${name}`, scriptBodies: [scripts['pre' + name], scripts[name], scripts['post' + name]].filter((body) => typeof body === 'string') });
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
    if (fs.existsSync(path.join(root, 'go.mod'))) stages.push({ name: 'test', command: 'go test ./...' });
    if (fs.existsSync(path.join(root, 'Cargo.toml'))) {
      stages.push({ name: 'check', command: 'cargo check' });
      stages.push({ name: 'test', command: 'cargo test' });
    }
  }
  return stages;
}

function packageManager(root, declared, fallback = 'npm') {
  const name = typeof declared === 'string' ? declared.split('@')[0] : '';
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) return name;
  for (const [lock, manager] of [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['package-lock.json', 'npm']]) {
    if (fs.existsSync(path.join(root, lock))) return manager;
  }
  return fallback;
}

function manifest(root) {
  try { return fs.readFileSync(path.join(root, 'package.json'), 'utf8'); } catch { return ''; }
}

function planVerification(root, { stages = null, files = [] } = {}) {
  root = fs.realpathSync(root);
  const folders = new Set(['.']);
  const boundaries = ['package.json', 'pytest.ini', 'pyproject.toml', 'Cargo.toml', 'go.mod'];
  const { resolveInRoot } = require('./tools');
  for (const file of files) {
    const relative = path.relative(root, resolveInRoot(root, file));
    if (!relative) continue;
    for (let dir = path.dirname(relative); dir !== '.'; dir = path.dirname(dir)) {
      const abs = path.join(root, dir);
      try {
        if (fs.realpathSync(abs) !== abs) continue;
        if (boundaries.some((file) => fs.lstatSync(path.join(abs, file), { throwIfNoEntry: false })?.isFile())) {
          folders.add(dir);
          break;
        }
      } catch { /* try the next parent folder */ }
    }
  }
  const filter = Array.isArray(stages) && stages.length ? new Set(stages) : null;
  const rootManifest = manifest(root);
  let declared;
  try { declared = JSON.parse(rootManifest).packageManager; } catch { /* root package is optional */ }
  const inheritedManager = packageManager(root, declared);
  return [...folders].sort().flatMap((dir) => {
    const cwd = path.join(root, dir);
    const packageJson = dir === '.' ? rootManifest : manifest(cwd);
    return detectStagesInDirectory(cwd, inheritedManager)
      .filter(({ name }) => !filter || filter.has(name))
      .map((stage) => ({ ...stage, cwd, scope: dir.split(path.sep).join('/'), packageJson }));
  });
}

function reportsEmptyTestSuite(output) {
  if (/^\s*(?:#|ℹ) fail\s+[1-9]/m.test(output)) return false; // a test that failed is a test
  return /^\s*(?:(?:#|ℹ) (?:tests|pass)|Tests:)\s+0(?:\s|$)/m.test(output)
    || /^\s*(?:no tests (?:found|ran|collected)\b|collected 0 items\b)/im.test(output);
}

/**
 * Runs build/test verification stages in `root`. Supports `runs > 1` for flake detection.
 * @param {string} root
 * @param {{ runs?: number, stages?: string[] | null, files?: string[], plan?: ReturnType<typeof planVerification>, timeoutMs?: number, sandbox?: InstanceType<typeof import('./shell').Sandbox> | null, hostSandbox?: InstanceType<typeof import('./os-sandbox').HostSandbox> | null, signal?: AbortSignal }} [opts]
 */
async function runBuildVerification(root, opts = {}) {
  if (!root || !fs.existsSync(root)) throw new Error('Project root does not exist.');
  const shell = require('./shell');
  const stages = opts.plan || planVerification(root, opts);
  const unknown = opts.stages?.filter((name) => !stages.some((stage) => stage.name === name));
  if (unknown?.length && stages.length) {
    return { ok: false, error: `Requested checks are unavailable: ${unknown.join(', ')}.`, stages: [], runs: 0, flaky: [] };
  }
  if (!stages.length) {
    return { ok: false, error: 'No verification scripts (lint, typecheck, test, build) detected.', stages: [], runs: 0, flaky: [] };
  }

  const runs = Math.max(1, Math.min(5, Number(opts.runs) || 1));
  const timeoutMs = Math.max(10_000, Math.min(300_000, Number(opts.timeoutMs) || 90_000));
  const t0 = Date.now();
  const stageStats = stages.map(({ name, command, scope }) => ({
    name, command, scope, passed: 0, failed: 0, lastOutput: '', lastFailure: '', lastCode: 0,
  }));

  for (let r = 0; r < runs; r++) {
    for (const [index, s] of stages.entries()) {
      if (opts.signal?.aborted) throw new Error('Verification stopped.');
      if (fs.realpathSync(s.cwd) !== s.cwd || manifest(s.cwd) !== s.packageJson) {
        throw new Error(`Verification scope changed in ${s.scope}. Select and approve the updated checks.`);
      }
      const executable = [s.command, ...(s.scriptBodies || [])];
      if (executable.some((command) => shell.assessCommand(command, s.cwd, { sandbox: Boolean(opts.sandbox) }).dangerous)) {
        throw new Error('Verification contains a blocked command in ' + s.scope + '.');
      }
      const res = await shell.run(s.command, { cwd: s.cwd, timeoutMs, sandbox: opts.sandbox, hostSandbox: opts.hostSandbox, signal: opts.signal, env: { CI: '1' } });
      if (opts.signal?.aborted) throw new Error('Verification stopped.');
      const stat = stageStats[index];
      stat.lastCode = res.code;
      const output = shell.stripAnsi(String(res.output || ''));
      const emptySuite = s.name === 'test' && reportsEmptyTestSuite(output);
      stat.lastOutput = shell.redact(output).text.slice(-2000);
      if (res.code === 0 && !res.killed && !emptySuite) stat.passed++;
      else {
        stat.failed++;
        stat.lastFailure = res.killed || (emptySuite ? 'The test runner reported no passing tests.' : stat.lastOutput) || `Exited with code ${res.code}`;
      }
    }
  }

  const summary = stageStats;
  const flaky = summary.filter((s) => s.passed > 0 && s.failed > 0).map((s) => s.scope === '.' ? s.name : `${s.scope}:${s.name}`);
  const ok = summary.every((s) => s.failed === 0);

  return {
    ok,
    runs,
    durationMs: Date.now() - t0,
    stages: summary,
    flaky,
  };
}

module.exports = { detectVerificationStages, planVerification, reportsEmptyTestSuite, runBuildVerification };
