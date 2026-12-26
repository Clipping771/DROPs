#!/usr/bin/env node
// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TASKS_DIR = path.join(__dirname, 'tasks');
const RESULTS_DIR = path.join(__dirname, 'results');

function parseArgs(argv) {
  const opts = { limit: 0, task: '', model: '', timeout: 120, dryRun: false, repeat: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--limit' && argv[i + 1]) opts.limit = Math.max(0, Number(argv[++i]) || 0);
    else if (a === '--task' && argv[i + 1]) opts.task = String(argv[++i]);
    else if (a === '--model' && argv[i + 1]) opts.model = String(argv[++i]);
    else if (a === '--timeout' && argv[i + 1]) opts.timeout = Math.max(5, Number(argv[++i]) || 120);
    else if (a === '--repeat' && argv[i + 1]) opts.repeat = Math.min(10, Math.max(1, Math.trunc(Number(argv[++i])) || 1));
    else if (a === '--dry-run') opts.dryRun = true;
  }
  return opts;
}

function loadTasks(tasksDir = TASKS_DIR, filterId = '') {
  if (!fs.existsSync(tasksDir)) return [];
  return fs.readdirSync(tasksDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && (!filterId || d.name === filterId))
    .map((d) => {
      const dir = path.join(tasksDir, d.name);
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'task.json'), 'utf8'));
      const graderDir = path.join(dir, 'grader');
      return { id: d.name, dir, repoDir: path.join(dir, 'repo'), graderDir: fs.existsSync(graderDir) ? graderDir : '', ...meta };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

function runCheck(workDir, command) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(command, { cwd: workDir, env, shell: true, encoding: 'utf8', timeout: 30_000 });
}

/**
 * Grades the agent's work. The task's held-out `grader/` files (everything but `grader/mutants/`) are
 * copied over the result first, so edited or deleted tests cannot make a task pass. `mutants` swap a
 * source file for a known-broken version; the check must then fail, or the agent's tests missed it.
 */
function evaluateTaskChecks(workDir, task) {
  const failures = [];
  let checkExitCode = 0;

  if (task.graderDir) {
    fs.cpSync(task.graderDir, workDir, {
      recursive: true,
      filter: (src) => path.relative(task.graderDir, src).split(path.sep)[0] !== 'mutants',
    });
  }
  if (task.check) {
    const r = runCheck(workDir, task.check);
    checkExitCode = r.status ?? 1;
    if (checkExitCode !== 0) {
      failures.push(`Check exited ${checkExitCode}: ${(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
    }
  }
  if (task.check && checkExitCode === 0) {
    for (const m of task.mutants || []) {
      const target = path.join(workDir, m.file);
      const original = fs.existsSync(target) ? fs.readFileSync(target) : null;
      try {
        fs.writeFileSync(target, fs.readFileSync(path.join(task.graderDir, m.with)));
        if ((runCheck(workDir, task.check).status ?? 1) === 0) failures.push(`Tests did not catch mutant "${m.name || m.with}" in ${m.file}`);
      } finally {
        if (original) fs.writeFileSync(target, original);
        else fs.rmSync(target, { force: true });
      }
    }
  }
  for (const rel of task.filesExist || []) {
    if (!fs.existsSync(path.join(workDir, rel))) {
      failures.push(`Missing expected file: ${rel}`);
    }
  }
  for (const [rel, needle] of Object.entries(task.fileContains || {})) {
    const abs = path.join(workDir, rel);
    const body = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
    if (!body.includes(needle)) failures.push(`Expected "${needle}" in ${rel}`);
  }
  for (const [rel, needle] of Object.entries(task.fileNotContains || {})) {
    const abs = path.join(workDir, rel);
    const body = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
    if (body.includes(needle)) failures.push(`Forbidden "${needle}" still present in ${rel}`);
  }

  return { passed: failures.length === 0, checkExitCode, failures };
}

function runHeadlessCli(workDir, task, opts) {
  const args = [
    path.join(ROOT, 'src', 'cli.js'),
    '-p', workDir,
    '--mode', 'yolo',
    '--json',
    '--timeout', String(opts.timeout),
  ];
  if (opts.model) args.push('--model', opts.model);
  args.push(task.prompt);

  const t0 = Date.now();
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: (opts.timeout + 15) * 1000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const durationMs = Date.now() - t0;
  let parsed = null;
  try {
    const raw = String(r.stdout || '').trim();
    const idx = raw.indexOf('{');
    if (idx >= 0) parsed = JSON.parse(raw.slice(idx));
  } catch { /* non-JSON error output */ }

  const u = parsed?.usage || {};
  const tokens = {
    input: Number(u.input) || 0,
    output: Number(u.output) || 0,
    cacheRead: Number(u.cacheRead) || 0,
    cacheWrite: Number(u.cacheWrite) || 0,
    total: (Number(u.input) || 0) + (Number(u.output) || 0),
  };
  const error = parsed?.errors?.[0] || (r.status !== 0 ? String(r.stderr || '').trim().slice(0, 300) : '');
  return {
    infraError: isInfraError(error, tokens.total),
    cliExitCode: r.status ?? 1,
    durationMs,
    tokens,
    cost: Number(u.cost) || 0,
    error,
  };
}

/** A provider or network failure before the agent did any work: not a verdict on the agent. */
function isInfraError(error, tokens = 0) {
  if (!error || tokens > 0) return false;
  return /daily limit|rate.?limit|quota|\b429\b|\b5\d\d\b|overloaded|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|api key|unauthori[sz]ed|\b401\b|\b403\b/i.test(error);
}

function shortCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim() || 'nogit';
  } catch {
    return 'nogit';
  }
}

/**
 * Scores per run and per task. Infra errors (quota, outage, bad key) are counted apart and left out of
 * the pass rate; with --repeat the report gives the mean pass rate and the spread across runs.
 */
function summarizeResults(results, meta = {}) {
  const graded = results.filter((r) => !r.infraError);
  const passed = graded.filter((r) => r.passed).length;
  const total = graded.length;
  const infraErrors = results.length - graded.length;
  const totalMs = results.reduce((s, r) => s + (r.durationMs || 0), 0);
  const totalTokens = results.reduce((s, r) => s + (r.tokens?.total || 0), 0);
  const totalCost = results.reduce((s, r) => s + (r.cost || 0), 0);
  const runIds = [...new Set(results.map((r) => r.run || 1))].sort((x, y) => x - y);
  const runs = runIds.map((run) => {
    const rows = graded.filter((r) => (r.run || 1) === run);
    const ok = rows.filter((r) => r.passed).length;
    return { run, passed: ok, total: rows.length, passRate: rows.length ? Number(((ok / rows.length) * 100).toFixed(1)) : 0 };
  });
  const rates = runs.filter((r) => r.total).map((r) => r.passRate);
  const mean = rates.length ? rates.reduce((x, y) => x + y, 0) / rates.length : 0;
  const sd = rates.length > 1 ? Math.sqrt(rates.reduce((x, y) => x + (y - mean) ** 2, 0) / (rates.length - 1)) : 0;
  const perTask = {};
  for (const r of results) {
    const t = (perTask[r.id] ||= { id: r.id, category: r.category, passed: 0, graded: 0, infra: 0 });
    if (r.infraError) t.infra++;
    else { t.graded++; if (r.passed) t.passed++; }
  }
  return {
    ...meta,
    score: `${passed}/${total}`,
    passed,
    total,
    infraErrors,
    passRate: total ? Number(((passed / total) * 100).toFixed(1)) : 0,
    repeats: runIds.length,
    runs,
    passRateMean: Number(mean.toFixed(1)),
    passRateStdDev: Number(sd.toFixed(1)),
    passRateMin: rates.length ? Math.min(...rates) : 0,
    passRateMax: rates.length ? Math.max(...rates) : 0,
    flakyTasks: Object.values(perTask).filter((t) => t.passed > 0 && t.passed < t.graded).map((t) => t.id),
    perTask: Object.values(perTask),
    totalDurationMs: totalMs,
    totalTokens,
    tokensPerRun: runIds.length ? Math.round(totalTokens / runIds.length) : 0,
    totalCost: Number(totalCost.toFixed(6)),
    results,
  };
}

function formatMarkdown(summary) {
  const lines = [
    `# DROPs Eval Report (${summary.date})`,
    '',
    `- **Commit:** \`${summary.commit}\``,
    `- **Mode:** ${summary.dryRun ? 'dry-run (fixture check only)' : `headless CLI (${summary.model || 'auto'})`}`,
    `- **Score:** **${summary.score}** (${summary.passRate}%)${summary.infraErrors ? ` — ${summary.infraErrors} infra error(s) excluded` : ''}`,
    ...(summary.repeats > 1 ? [
      `- **Runs:** ${summary.repeats} — pass rate mean ${summary.passRateMean}% ± ${summary.passRateStdDev} (min ${summary.passRateMin}%, max ${summary.passRateMax}%)`,
      `- **Flaky tasks:** ${summary.flakyTasks.length ? summary.flakyTasks.map((t) => `\`${t}\``).join(', ') : 'none'}`,
    ] : []),
    `- **Total Time:** ${(summary.totalDurationMs / 1000).toFixed(1)}s`,
    `- **Total Tokens:** ${summary.totalTokens}${summary.repeats > 1 ? ` (${summary.tokensPerRun} per run)` : ''}`,
    '',
    '| Task | Run | Category | Result | Time (s) | Tokens | Notes |',
    '| --- | ---: | --- | --- | ---: | ---: | --- |',
  ];
  for (const r of summary.results) {
    const note = r.passed ? 'ok' : (r.error || r.failures?.[0] || 'failed').replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 90);
    const result = r.infraError ? 'INFRA' : r.passed ? 'PASS' : 'FAIL';
    lines.push(`| \`${r.id}\` | ${r.run || 1} | ${r.category} | ${result} | ${(r.durationMs / 1000).toFixed(1)} | ${r.tokens?.total || 0} | ${note} |`);
  }
  return lines.join('\n') + '\n';
}

function saveResults(summary, outDir = RESULTS_DIR) {
  fs.mkdirSync(outDir, { recursive: true });
  const name = `${summary.date}_${summary.commit}${summary.dryRun ? '_dryrun' : ''}${summary.repeats > 1 ? `_x${summary.repeats}` : ''}`;
  // A second run on the same day and commit (another model, say) gets its own number instead of replacing the first.
  let base = name;
  for (let n = 2; fs.existsSync(path.join(outDir, `${base}.json`)); n++) base = `${name}-${n}`;
  const jsonPath = path.join(outDir, `${base}.json`);
  const mdPath = path.join(outDir, `${base}.md`);
  fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2) + '\n');
  fs.writeFileSync(mdPath, formatMarkdown(summary));
  return { jsonPath, mdPath };
}

function runSuite(opts = parseArgs(process.argv.slice(2))) {
  // A baseline means nothing unless the exact model is named: "auto" can route to anything.
  if (!opts.dryRun && (!opts.model || opts.model === 'auto')) {
    throw new Error('Pass --model <exact model id> (not "auto") so results compare across runs.');
  }
  const all = loadTasks(TASKS_DIR, opts.task);
  const tasks = opts.limit > 0 ? all.slice(0, opts.limit) : all;
  const results = [];

  for (let run = 1; run <= (opts.repeat || 1); run++) for (const task of tasks) {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `drops-eval-${task.id}-`));
    try {
      fs.cpSync(task.repoDir, workDir, { recursive: true });
      const cliRes = opts.dryRun
        ? { cliExitCode: 0, durationMs: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0, error: '', infraError: false }
        : runHeadlessCli(workDir, task, opts);
      const tCheck0 = Date.now();
      const checkRes = evaluateTaskChecks(workDir, task);
      const durationMs = cliRes.durationMs + (opts.dryRun ? Date.now() - tCheck0 : 0);
      const row = {
        id: task.id,
        run,
        category: task.category,
        passed: checkRes.passed && !cliRes.infraError,
        infraError: !!cliRes.infraError,
        cliExitCode: cliRes.cliExitCode,
        checkExitCode: checkRes.checkExitCode,
        durationMs,
        tokens: cliRes.tokens,
        cost: cliRes.cost,
        error: cliRes.error,
        failures: checkRes.failures,
      };
      results.push(row);
      console.log(`${row.infraError ? 'INFRA' : row.passed ? 'PASS' : 'FAIL'} ${row.id}${opts.repeat > 1 ? ` #${run}` : ''} (${(row.durationMs / 1000).toFixed(1)}s, ${row.tokens.total} tok)`);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  const date = new Date().toISOString().slice(0, 10);
  const summary = summarizeResults(results, { date, commit: shortCommit(), model: opts.model || 'auto', dryRun: opts.dryRun, timeoutSeconds: opts.timeout });
  const saved = saveResults(summary);
  if (summary.repeats > 1) console.log(`\nRuns: ${summary.repeats} | mean ${summary.passRateMean}% ± ${summary.passRateStdDev} | flaky: ${summary.flakyTasks.join(', ') || 'none'}`);
  if (summary.infraErrors) console.log(`Infra errors (excluded): ${summary.infraErrors}`);
  console.log(`\nScore: ${summary.score} (${summary.passRate}%) | Time: ${(summary.totalDurationMs / 1000).toFixed(1)}s | Tokens: ${summary.totalTokens}`);
  console.log(`Saved: ${saved.jsonPath}`);
  return summary;
}

if (require.main === module) {
  try {
    const summary = runSuite();
    process.exitCode = summary.passed === summary.total && !summary.infraErrors ? 0 : 1;
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
  }
}

module.exports = { parseArgs, loadTasks, evaluateTaskChecks, isInfraError, summarizeResults, formatMarkdown, saveResults, runSuite };
