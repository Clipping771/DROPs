// @ts-check
// Night-Shift Dream Mode: runs idle flake hunting, isolated mutation probes,
// and lesson/skill consolidation, producing a Morning Engineering Brief without modifying the main repo.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const MINIMUM_INTERVAL_MS = 6 * 3600_000;
const busySessions = new Set();

function dreamDir() {
  return path.join(require('./brand').appDataDir(), 'dream');
}

function briefFile(projectDir) {
  let project = path.resolve(String(projectDir || 'default'));
  // The headless CLI resolves symlinks before writing the brief. Use the same key when reading through an alias.
  try { project = fs.realpathSync(project); } catch { /* Preserve the key for paths that are no longer available. */ }
  const key = crypto.createHash('sha1').update(project).digest('hex').slice(0, 16);
  return path.join(dreamDir(), `${key}.json`);
}

function markAgentBusy(sessionId, busy) {
  const wasBusy = busySessions.size > 0;
  if (busy) busySessions.add(sessionId);
  else busySessions.delete(sessionId);
  if (wasBusy === (busySessions.size > 0)) return;
  const dir = path.join(dreamDir(), 'activity');
  const marker = path.join(dir, String(process.pid));
  if (busySessions.size) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(marker, '', { mode: 0o600 });
  } else {
    fs.rmSync(marker, { force: true });
  }
}

function hasBusyAgent() {
  const dir = path.join(dreamDir(), 'activity');
  if (!fs.existsSync(dir)) return false;
  const { isPidAlive } = require('../bit/waker');
  return fs.readdirSync(dir).some((name) => /^\d+$/.test(name) && isPidAlive(Number(name)));
}

async function runShell(cwd, command, timeoutMs = 45_000) {
  const shell = require('./shell');
  if (shell.assessCommand(command, cwd).dangerous) {
    return { ok: false, inconclusive: 'Verification command requires separate review' };
  }
  const result = await shell.run(command, { cwd, timeoutMs });
  return { ok: result.code === 0 && !result.killed, inconclusive: result.killed || result.code < 0
    ? 'Verification timed out or could not finish' : '' };
}

/**
 * Runs something in a copy of the project that is removed afterwards.
 * maxFiles: null is returned for a larger project. modules: the installed packages can be read from the copy.
 * @param {string} projectDir
 * @param {(dir: string) => any} run
 * @param {{ maxFiles?: number, modules?: boolean }} [options]
 */
async function withProjectCopy(projectDir, run, { maxFiles = Infinity, modules = false } = {}) {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'drops-dream-'));
  const skip = new Set(['node_modules', '.git', '.bit', 'dist', 'build', '.next', 'coverage']);
  const { isSensitiveFile } = require('./tools');
  const link = path.join(tmpDir, 'node_modules');
  let count = 0;
  try {
    await fs.promises.cp(projectDir, tmpDir, {
      recursive: true,
      filter: async (file) => {
        const rel = path.relative(projectDir, file);
        if (count > maxFiles) return false;
        count++;
        return !rel || (!skip.has(path.basename(file)) && !isSensitiveFile(rel)
          && !(await fs.promises.lstat(file)).isSymbolicLink());
      },
    });
    if (count > maxFiles) return null;
    const installed = path.join(projectDir, 'node_modules');
    if (modules && fs.existsSync(installed)) await fs.promises.symlink(installed, link, 'junction');
    return await run(tmpDir);
  } finally {
    // The link goes first, so that nothing behind it can be removed with the copy.
    if (modules) await fs.promises.unlink(link).catch(() => fs.promises.rmdir(link).catch(() => {}));
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
}

async function huntFlakes(projectDir, command, runs = 3) {
  if (!command) return { skipped: true, runs: 0, passed: 0, failed: 0, flaky: false };
  const count = Math.min(Math.max(1, Number(runs) || 3), 5);
  let passed = 0;
  let failed = 0;
  for (let i = 0; i < count; i++) {
    const r = await withProjectCopy(projectDir, (dir) => runShell(dir, command));
    if (r.inconclusive) return { skipped: true, runs: i + 1, passed, failed, flaky: false, reason: r.inconclusive };
    if (r.ok) passed += 1;
    else failed += 1;
  }
  return { skipped: false, runs: count, passed, failed, flaky: passed > 0 && failed > 0 };
}

/**
 * Runs a single reversible mutation probe inside an isolated temporary copy of `projectDir`.
 * Never modifies `projectDir`.
 */
async function probeMutation(projectDir, opts = {}) {
  const { relFile, target, replacement = '', verifyCommand } = /** @type {any} */ (opts || {});
  if (!relFile || !target || !verifyCommand) {
    return { skipped: true, caught: false, reason: 'No mutation target/command provided' };
  }
  const { resolveInRoot } = require('./tools');
  const srcAbs = resolveInRoot(projectDir, relFile);
  if (!fs.existsSync(srcAbs)) {
    return { skipped: true, caught: false, reason: `Target not found: ${relFile}` };
  }
  return withProjectCopy(projectDir, async (tmpDir) => {
    const mutAbs = resolveInRoot(tmpDir, relFile);
    if (!fs.existsSync(mutAbs)) return { skipped: true, caught: false, reason: 'Target is excluded from the isolated copy' };
    const orig = fs.readFileSync(mutAbs, 'utf8');
    if (!orig.includes(target)) {
      return { skipped: true, caught: false, reason: 'Target snippet not found in file' };
    }
    if (!(await withProjectCopy(projectDir, (baseline) => runShell(baseline, verifyCommand))).ok) {
      return { skipped: true, caught: false, reason: 'Baseline verification did not pass' };
    }
    fs.writeFileSync(mutAbs, orig.replace(target, replacement), 'utf8');
    const res = await runShell(tmpDir, verifyCommand);
    if (res.inconclusive) return { skipped: true, caught: false, reason: res.inconclusive };
    // If tests failed on the mutated copy, the test suite successfully caught the bug!
    return { skipped: false, caught: !res.ok, relFile };
  });
}

/** Runs one complete Dream Cycle and persists the Morning Engineering Brief. */
async function runDreamCycle(projectDir, { flakeCommand = '', flakeRuns = 3, mutation = null } = {}) {
  if (!projectDir || !fs.existsSync(projectDir)) throw new Error('Valid projectDir is required.');
  const lessons = require('./lessons');
  const contracts = require('./contracts');

  const flakeReport = await huntFlakes(projectDir, flakeCommand, flakeRuns);
  const mutationReport = await probeMutation(projectDir, mutation || {});
  const skillCandidates = lessons.skillCandidates(3);
  const lowUtilityLessons = lessons.list().filter((l) => l.lowUtility).map((l) => l.text);
  const contractCount = contracts.parseContracts(projectDir).length;

  const brief = {
    ts: Date.now(),
    projectDir,
    flakeReport,
    mutationReport,
    skillCandidates,
    lowUtilityLessons,
    contractCount,
    summary: [
      flakeReport.skipped ? `Flake check: ${flakeReport.reason || 'No verification command configured'}` : `Flake hunter: ${flakeReport.passed}/${flakeReport.runs} passed${flakeReport.flaky ? ' (FLAKY DETECTED)' : ''}`,
      mutationReport.skipped ? `Mutation check: ${mutationReport.reason}` : `Mutation probe (${mutationReport.relFile}): ${mutationReport.caught ? 'CAUGHT by tests' : 'SURVIVED (test gap!)'}`,
      `Skill candidates: ${skillCandidates.length}, low-utility lessons: ${lowUtilityLessons.length}, active contracts: ${contractCount}`,
    ].join(' | '),
  };

  require('./store').writeJson(briefFile(projectDir), brief, { pretty: true, backup: true });
  return brief;
}

function latestBrief(projectDir) {
  const f = briefFile(projectDir);
  if (!fs.existsSync(f)) return null;
  return require('./store').readJsonWithBackup(f, null);
}

function probeConfigFile(projectDir) {
  return briefFile(projectDir).replace(/\.json$/, '.probes.json');
}

function saveProbeConfig(projectDir, config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Dream probe configuration must be a JSON object.');
  const { flakeCommand = '', flakeRuns = 3, mutation = null } = config;
  if (typeof flakeCommand !== 'string' || !Number.isInteger(flakeRuns) || flakeRuns < 1 || flakeRuns > 5) {
    throw new Error('Use a flake command string and one to five runs.');
  }
  if (mutation && (typeof mutation.relFile !== 'string' || !mutation.relFile || typeof mutation.target !== 'string' || !mutation.target ||
    typeof mutation.verifyCommand !== 'string' || !mutation.verifyCommand || (mutation.replacement !== undefined && typeof mutation.replacement !== 'string'))) {
    throw new Error('A mutation needs a project-relative file, target text, and verification command.');
  }
  const options = { flakeCommand, flakeRuns, mutation };
  require('./store').writeJson(probeConfigFile(projectDir), options, { privateFile: true });
  return options;
}

async function runConfiguredCycle(projectDir, { dueOnly = false } = {}) {
  const root = fs.realpathSync(projectDir);
  const lock = briefFile(root).replace(/\.json$/, '.lock');
  const { acquireLock, releaseLock } = require('../bit/waker');
  if (!acquireLock(lock).acquired) return { skipped: true, reason: 'A Dream cycle is already running' };
  try {
    const previous = latestBrief(root);
    if (hasBusyAgent()) return { skipped: true, reason: 'An agent is running' };
    if (dueOnly && previous && Date.now() - previous.ts < MINIMUM_INTERVAL_MS) {
      return { skipped: true, reason: 'The last Dream cycle ran within six hours' };
    }
    const config = require('./store').readJsonWithBackup(probeConfigFile(root), {});
    return await runDreamCycle(root, config);
  } finally {
    releaseLock(lock);
  }
}

module.exports = {
  withProjectCopy,
  runDreamCycle,
  latestBrief,
  huntFlakes,
  probeMutation,
  saveProbeConfig,
  runConfiguredCycle,
  markAgentBusy,
  briefFile,
};
