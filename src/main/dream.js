// @ts-check
// Night-Shift Dream Mode: runs idle flake hunting, isolated mutation probes,
// and lesson/skill consolidation, producing a Morning Engineering Brief without modifying the main repo.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

function briefFile(projectDir) {
  const brand = require('./brand');
  const key = crypto.createHash('sha1').update(path.resolve(String(projectDir || 'default'))).digest('hex').slice(0, 16);
  return path.join(brand.appDataDir(), 'dream', `${key}.json`);
}

function runShell(cwd, command, timeoutMs = 45_000) {
  const isWin = process.platform === 'win32';
  const bin = isWin ? 'cmd.exe' : 'sh';
  const args = isWin ? ['/d', '/s', '/c', command] : ['-c', command];
  return execFileAsync(bin, args, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 })
    .then(() => ({ ok: true }))
    .catch(() => ({ ok: false }));
}

async function huntFlakes(projectDir, command, runs = 3) {
  if (!command) return { skipped: true, runs: 0, passed: 0, failed: 0, flaky: false };
  const count = Math.min(Math.max(1, Number(runs) || 3), 5);
  let passed = 0;
  let failed = 0;
  for (let i = 0; i < count; i++) {
    const r = await runShell(projectDir, command);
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
  const srcAbs = path.join(projectDir, relFile);
  if (!fs.existsSync(srcAbs)) {
    return { skipped: true, caught: false, reason: `Target not found: ${relFile}` };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-dream-mut-'));
  try {
    fs.cpSync(projectDir, tmpDir, {
      recursive: true,
      filter: (s) => !/node_modules|\.git[\\/]|dist[\\/]/.test(s),
    });
    if (fs.existsSync(path.join(projectDir, 'node_modules')) && !fs.existsSync(path.join(tmpDir, 'node_modules'))) {
      try { fs.symlinkSync(path.join(projectDir, 'node_modules'), path.join(tmpDir, 'node_modules'), 'junction'); } catch { /* optional */ }
    }
    const mutAbs = path.join(tmpDir, relFile);
    const orig = fs.readFileSync(mutAbs, 'utf8');
    if (!orig.includes(target)) {
      return { skipped: true, caught: false, reason: 'Target snippet not found in file' };
    }
    fs.writeFileSync(mutAbs, orig.replace(target, replacement), 'utf8');
    const res = await runShell(tmpDir, verifyCommand);
    // If tests failed on the mutated copy, the test suite successfully caught the bug!
    return { skipped: false, caught: !res.ok, relFile };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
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
      flakeReport.skipped ? 'Flake hunter: skipped' : `Flake hunter: ${flakeReport.passed}/${flakeReport.runs} passed${flakeReport.flaky ? ' (FLAKY DETECTED)' : ''}`,
      mutationReport.skipped ? 'Mutation probe: skipped' : `Mutation probe (${mutationReport.relFile}): ${mutationReport.caught ? 'CAUGHT by tests' : 'SURVIVED (test gap!)'}`,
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

module.exports = {
  runDreamCycle,
  latestBrief,
  huntFlakes,
  probeMutation,
};
