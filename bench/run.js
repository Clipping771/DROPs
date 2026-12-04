#!/usr/bin/env node
// DROPs benchmark runner.
//   node bench/run.js [--model auto] [--effort medium] [--tasks name1,name2] [--runs 1] [--compare prev.json] [--timeout 300] [--baseline]
// Each task: copy repo/ to a temp folder, let DROPs work on it headlessly, then copy the hidden tests in
// (overwriting anything the agent changed in them) and run the task's check command. Pass = exit code 0.
// --baseline runs the unchanged fixture checks. --patches A --against-patches B compares trusted patches offline.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync, execFileSync } = require('child_process');
const { createHash } = require('crypto');
const { runHeadless } = require('../src/cli');
const { scrubEnv } = require('../src/main/shell');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const model = opt('model', 'auto');
const effort = opt('effort', 'medium');
const timeoutS = Number(opt('timeout', 300));
const only = opt('tasks', '');
const runs = Math.max(1, Number(opt('runs', 1)) || 1);
const comparePath = opt('compare', '');
const jsonlDataset = opt('jsonl-dataset', '');
const reportPath = opt('report', '');
const resumePath = opt('resume', '');
const baseline = args.includes('--baseline');
const patches = opt('patches', '');
const againstPatches = opt('against-patches', '');
const maxTokens = Number(opt('max-tokens', 0));
const maxCost = Number(opt('max-cost', 0));

const TASKS = path.join(__dirname, 'tasks');
const names = fs.existsSync(TASKS)
  ? fs.readdirSync(TASKS).filter((n) => fs.existsSync(path.join(TASKS, n, 'task.json'))).filter((n) => !only || only.split(',').includes(n)).sort()
  : [];

/** Parses a SWE-bench / Terminal-Bench JSONL dataset into normalized benchmark tasks. */
function parseSweBenchJsonl(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line, idx) => {
      const rec = JSON.parse(line);
      return {
        id: rec.instance_id || rec.id || `task-${idx + 1}`,
        category: rec.category || (rec.repo ? rec.repo.split('/').pop() : 'swe-bench'),
        repo: rec.repo || null,
        baseCommit: rec.base_commit || null,
        prompt: rec.problem_statement || rec.prompt || rec.instruction || '',
        check: rec.check || 'npm test',
        testPatch: rec.test_patch || null,
      };
    });
}

/** Classifies a failed benchmark run into an actionable failure bucket. */
function categorizeFailure(row) {
  if (row.pass) return null;
  if (/timeout/i.test(row.error || '')) return 'timeout';
  if (row.stoppedByLimit) return 'stopped_by_limit';
  if (row.error) return 'error';
  if (row.verifyFailed) return 'verify_failed';
  if ((row.toolErrors || 0) >= 3) return 'tool_errors';
  return 'patch_or_test_failed';
}

/** Prepares a SWE-bench / dataset task workspace from a local path or GitHub repo+commit. */
function prepareDatasetRepo(task, dir) {
  if (!task?.repo) return;
  if (/^file:\/\//i.test(task.repo)) throw new Error('Refusing file:// dataset repo URL.');
  if (fs.existsSync(task.repo)) {
    fs.cpSync(task.repo, dir, { recursive: true });
    return;
  }
  const url = /^https?:\/\//i.test(task.repo) ? task.repo : `https://github.com/${task.repo}.git`;
  const cloneArgs = ['clone', ...(task.baseCommit ? [] : ['--depth', '1']), '--', url, dir];
  execFileSync('git', cloneArgs, { stdio: 'pipe', timeout: 180000 });
  if (task.baseCommit) execFileSync('git', ['checkout', String(task.baseCommit)], { cwd: dir, stdio: 'pipe', timeout: 60000 });
}

/** Applies an optional SWE-bench test_patch before running the verification command. */
function gradeDatasetTask(task, dir) {
  if (task.testPatch) {
    const patchFile = path.join(dir, '.drops-test.patch');
    fs.writeFileSync(patchFile, task.testPatch, 'utf8');
    try { execFileSync('git', ['apply', patchFile], { cwd: dir, stdio: 'pipe', timeout: 30000 }); }
    finally { try { fs.unlinkSync(patchFile); } catch { /* ignore */ } }
  }
  return check(dir, task.check || 'npm test');
}

/** Aggregates benchmark run rows into summary metrics including cost-per-success and escalations. */
function summarizeResults(results, { model = 'auto', effort = 'medium', runs = 1 } = {}) {
  const passed = results.filter((r) => r.pass).length;
  const byTask = new Map();
  for (const r of results) { if (!byTask.has(r.task)) byTask.set(r.task, []); byTask.get(r.task).push(r); }
  const passAtKTasks = [...byTask.values()].filter((list) => list.some((r) => r.pass)).length;
  const passAtK = byTask.size ? Math.round((passAtKTasks / byTask.size) * 1000) / 10 : 0;
  const byCategory = {};
  for (const r of results) {
    const c = byCategory[r.category || 'uncategorized'] ||= { total: 0, passed: 0 };
    c.total++;
    if (r.pass) c.passed++;
  }
  for (const c of Object.values(byCategory)) c.passRate = Math.round((c.passed / c.total) * 1000) / 10;

  const failures = {};
  for (const r of results) { if (r.failureBucket) failures[r.failureBucket] = (failures[r.failureBucket] || 0) + 1; }
  const sum = (k) => results.reduce((s, r) => s + (r[k] || 0), 0);
  const costKnown = results.length > 0 && results.every((r) => r.costKnown);
  const cost = costKnown ? Math.round(sum('cost') * 1000) / 1000 : null;
  const escalations = results.filter((r) => (r.models || []).length > 1).length;
  const claimedButFailed = results.filter((r) => !r.pass && !r.verifyFailed && !r.stoppedByLimit && !r.error).length;
  const outageRows = results.filter((r) => r.outage);
  const execRows = results.filter((r) => !r.outage);
  const execPassed = execRows.filter((r) => r.pass).length;
  const outageSeconds = outageRows.reduce((s, r) => s + (r.seconds || 0), 0);
  const totalSeconds = sum('seconds');
  const execSeconds = Math.max(0, totalSeconds - outageSeconds);
  return {
    date: new Date().toISOString(), model, effort, runs, tasks: byTask.size, attempts: results.length, passed,
    successRate: results.length ? Math.round((passed / results.length) * 1000) / 10 : 0, ...(runs > 1 ? { passAtK } : {}),
    outages: outageRows.length, outageSeconds,
    executedAttempts: execRows.length, executedPassed: execPassed,
    effectiveSuccessRate: execRows.length ? Math.round((execPassed / execRows.length) * 1000) / 10 : 0,
    byCategory, failures, escalations,
    escalationRate: results.length ? Math.round((escalations / results.length) * 1000) / 10 : 0,
    claimedButFailed,
    avgAttemptsPerSuccess: passed > 0 ? Math.round((results.length / passed) * 100) / 100 : null,
    costPerSuccess: passed > 0 && cost != null ? Math.round((cost / passed) * 10000) / 10000 : null,
    totalSeconds, executedSeconds: execSeconds, avgSeconds: execRows.length ? Math.round(execSeconds / execRows.length) : 0,
    totalGuardNudges: sum('guardNudges'),
    questions: sum('questions'), approvalRequests: sum('approvals'),
    tokensIn: sum('tokensIn'), tokensOut: sum('tokensOut'), cost, results,
  };
}

/** Formats a benchmark summary into a Markdown scorecard suitable for reviews/leaderboards. */
function formatScorecard(summary) {
  const lines = [
    `# DROPs Benchmark Scorecard`,
    ``,
    `- **Date:** ${summary.date}`,
    `- **Model:** \`${summary.model}\` · **Effort:** \`${summary.effort}\``,
    ...(summary.protocol ? [
      `- **DROPs revision:** \`${summary.protocol.source.commit}\` · **Run fingerprint:** \`${summary.protocol.fingerprint}\``,
      `- **Coverage:** ${summary.attempts}/${summary.plannedAttempts} planned attempts${summary.unattempted ? ` · **Incomplete:** ${summary.unattempted} unattempted` : ''}`,
    ] : []),
    `- **Pass Rate:** **${summary.passed}/${summary.attempts} (${summary.successRate}%)**${summary.passAtK != null ? ` · **pass@${summary.runs}:** ${summary.passAtK}%` : ''}`,
    `- **Avg Time:** ${summary.avgSeconds}s/task · **Tokens:** ${summary.tokensIn} in / ${summary.tokensOut} out · **Cost:** ${summary.cost != null ? `$${summary.cost}` : 'N/A'}${summary.costPerSuccess != null ? ` · **Cost/Success:** $${summary.costPerSuccess}` : ''}`,
    `- **Human input requested:** ${summary.questions ?? 0} questions · ${summary.approvalRequests ?? 0} approval requests`,
    `- **Attempts/Success:** ${summary.avgAttemptsPerSuccess ?? 'N/A'} · **Escalations:** ${summary.escalations ?? 0} (${summary.escalationRate ?? 0}%) · **Guard Nudges:** ${summary.totalGuardNudges ?? 0} · **Unverified False Passes:** ${summary.claimedButFailed ?? 0}`,
    ``,
    `## By Category`,
    `| Category | Passed | Total | Pass Rate |`,
    `|---|---:|---:|---:|`,
    ...Object.entries(summary.byCategory || {}).map(([k, v]) => `| ${k} | ${v.passed} | ${v.total} | ${v.passRate}% |`),
  ];
  const failures = summary.failures || {};
  if (Object.keys(failures).length) {
    lines.push('', '## Failure Breakdown', '| Bucket | Count |', '|---|---:|', ...Object.entries(failures).map(([k, v]) => `| ${k} | ${v} |`));
  }
  return lines.join('\n') + '\n';
}

function check(dir, cmd) {
  try { execSync(cmd, { cwd: dir, stdio: 'pipe', timeout: 180000, env: scrubEnv(), shell: process.platform === 'win32' ? 'cmd.exe' : '/bin/sh' }); return { pass: true }; } catch (e) {
    const infrastructure = typeof e.status !== 'number' || (process.platform !== 'win32' && e.status === 127);
    return { pass: false, infrastructure, out: String(e.stdout || '') + String(e.stderr || '') || String(e.message || '') };
  }
}
function prepare(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `h2o-bench-${name}-`));
  fs.cpSync(path.join(TASKS, name, 'repo'), dir, { recursive: true });
  return dir;
}
function prepareComparisonTasks(taskNames, destination) {
  if (!taskNames.length) throw new Error('Select at least one built-in benchmark task.');
  for (const name of taskNames) {
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name) || !fs.existsSync(path.join(TASKS, name, 'task.json'))) {
      throw new Error(`Unknown built-in benchmark task: ${name}.`);
    }
  }
  fs.mkdirSync(destination);
  const tasks = [];
  for (const name of taskNames) {
    const source = path.join(TASKS, name);
    const { prompt, category } = JSON.parse(fs.readFileSync(path.join(source, 'task.json'), 'utf8'));
    fs.cpSync(path.join(source, 'repo'), path.join(destination, name), { recursive: true });
    tasks.push({ task: name, prompt, category, revision: fixtureRevision(name) });
  }
  fs.writeFileSync(path.join(destination, 'tasks.json'), JSON.stringify(tasks, null, 2) + '\n');
  return tasks;
}

function grade(name, dir) {
  const task = JSON.parse(fs.readFileSync(path.join(TASKS, name, 'task.json'), 'utf8'));
  const hidden = path.join(TASKS, name, 'hidden');
  if (fs.existsSync(hidden)) {
    for (const file of fs.readdirSync(hidden, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const source = path.join(file.parentPath, file.name);
      const relative = path.relative(hidden, source);
      const target = path.join(dir, relative);
      // A candidate cannot divert or replace the files shipped by the evaluator.
      let parent = dir;
      for (const part of path.dirname(relative).split(path.sep)) {
        parent = path.join(parent, part);
        if (!fs.lstatSync(parent, { throwIfNoEntry: false })) fs.mkdirSync(parent);
        if (!fs.lstatSync(parent).isDirectory()) return { pass: false, out: `Evaluator directory was replaced: ${relative}` };
      }
      const existing = fs.lstatSync(target, { throwIfNoEntry: false });
      if (existing?.isDirectory()) return { pass: false, out: `Evaluator file was replaced: ${relative}` };
      if (existing) fs.unlinkSync(target);
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    }
  }
  return check(dir, task.check);
}

function fixtureRevision(name) {
  const directory = path.join(TASKS, name);
  const hash = createHash('sha256');
  const files = fs.readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name))).sort();
  for (const file of files) {
    const contents = fs.readFileSync(path.join(directory, file));
    hash.update(JSON.stringify([file.split(path.sep).join('/'), contents.length]));
    hash.update(contents);
  }
  return hash.digest('hex');
}

function benchmarkSource() {
  const cwd = path.resolve(__dirname, '..');
  let commit = 'unavailable';
  try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* source archive */ }
  const sources = fs.readdirSync(path.join(cwd, 'src'), { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile()).map((file) => path.relative(cwd, path.join(file.parentPath, file.name)).split(path.sep).join('/'));
  const hash = createHash('sha256');
  for (const file of [...sources, 'bench/run.js', 'package.json', 'package-lock.json'].sort()) {
    const absolute = path.join(cwd, file);
    if (!fs.existsSync(absolute)) continue;
    const contents = fs.readFileSync(absolute);
    hash.update(JSON.stringify([file, contents.length]));
    hash.update(contents);
  }
  return { commit, revision: hash.digest('hex') };
}

function resumableResults(previous, protocol) {
  if (previous.protocol?.fingerprint !== protocol.fingerprint) {
    throw new Error('The saved run uses different or unrecorded benchmark inputs. Start a fresh run with these settings.');
  }
  if (!Array.isArray(previous.results)) throw new Error('The saved run has no result rows.');
  const expected = new Map(protocol.tasks.map(({ task, revision }) => [task, revision]));
  const seen = new Set();
  const completed = new Map();
  for (const row of previous.results) {
    const run = row.run ?? 1;
    if (!expected.has(row.task) || expected.get(row.task) !== row.revision || !Number.isSafeInteger(run) || run < 1 || run > protocol.runs || typeof row.pass !== 'boolean') {
      throw new Error('The saved run contains a result outside its benchmark protocol.');
    }
    const key = `${row.task}#${run}`;
    if (seen.has(key)) throw new Error(`The saved run contains a duplicate result for ${key}.`);
    seen.add(key);
    if (!row.outage) completed.set(key, row);
  }
  return completed;
}

function assertComparableProtocol(before, after) {
  if (!before || !after) throw new Error('Both runs need recorded benchmark inputs.');
  const comparableSettings = ({ effort, limits, runs, node, platform, arch }) =>
    JSON.stringify([effort, limits.timeoutS, limits.maxTokens, limits.maxCost, limits.maxSteps, runs, node, platform, arch]);
  if (comparableSettings(before) !== comparableSettings(after)) throw new Error('Use the same effort, limits, run count, and runtime for both benchmarks.');
}

function compareRuns(previous, current) {
  const before = previous.protocol;
  const after = current.protocol;
  assertComparableProtocol(before, after);
  const beforeResults = resumableResults(previous, before);
  const afterResults = resumableResults(current, after);
  const beforeFixtures = new Map(before.tasks.map(({ task, revision }) => [task, revision]));
  const comparisons = [];
  for (const { task, revision } of after.tasks) {
    if (beforeFixtures.get(task) !== revision) continue;
    const pairs = Array.from({ length: after.runs }, (_, index) => {
      const key = `${task}#${index + 1}`;
      return [beforeResults.get(key), afterResults.get(key)];
    });
    if (pairs.some(([prior, next]) => !prior || !next)) continue;
    comparisons.push({ task, pairs, before: pairs.some(([prior]) => prior.pass), after: pairs.some(([, next]) => next.pass) });
  }
  const measured = comparisons.flatMap(({ pairs }) => pairs);
  const avgSecondsDelta = measured.length && measured.every(([prior, next]) => Number.isFinite(prior.seconds) && Number.isFinite(next.seconds))
    ? Math.round(measured.reduce((sum, [prior, next]) => sum + next.seconds - prior.seconds, 0) * 10 / measured.length) / 10 : null;
  return {
    paired: comparisons.length,
    excluded: new Set([...before.tasks, ...after.tasks].map(({ task }) => task)).size - comparisons.length,
    previousPassed: comparisons.filter((row) => row.before).length,
    currentPassed: comparisons.filter((row) => row.after).length,
    avgSecondsDelta,
    improvements: comparisons.filter((row) => !row.before && row.after).map((row) => row.task),
    regressions: comparisons.filter((row) => row.before && !row.after).map((row) => row.task),
  };
}

function evaluatePatch(name, filename) {
  const attempt = prepare(name);
  try {
    if (fs.statSync(filename).size) {
      execFileSync('git', ['apply', '--', filename], { cwd: attempt, stdio: 'pipe', timeout: 30_000 });
    }
    const result = grade(name, attempt);
    return result.infrastructure ? 'ERROR' : result.pass ? 'PASS' : 'FAIL';
  } catch (error) {
    return error.code === 'ENOENT' ? 'MISSING' : 'ERROR';
  } finally {
    fs.rmSync(attempt, { recursive: true, force: true });
  }
}

function comparePatches(left, right, taskNames) {
  if (!taskNames.length) throw new Error('Select at least one built-in benchmark task.');
  const rows = [];
  for (const name of taskNames) {
    const original = prepare(name);
    try {
      const result = grade(name, original);
      if (result.infrastructure) throw new Error(`Could not grade baseline ${name}: ${result.out}`);
      if (result.pass) throw new Error(`Invalid fixture ${name}: the unchanged version already passes.`);
    } finally { fs.rmSync(original, { recursive: true, force: true }); }
    rows.push({
      task: name,
      revision: fixtureRevision(name),
      candidate: evaluatePatch(name, path.resolve(left, name + '.patch')),
      reference: evaluatePatch(name, path.resolve(right, name + '.patch')),
    });
  }
  const comparable = rows.filter((r) => ['PASS', 'FAIL'].includes(r.candidate) && ['PASS', 'FAIL'].includes(r.reference));
  return {
    candidate: left, reference: right, cases: rows,
    paired: comparable.length,
    candidatePassed: comparable.filter((r) => r.candidate === 'PASS').length,
    referencePassed: comparable.filter((r) => r.reference === 'PASS').length,
    improvements: comparable.filter((r) => r.candidate === 'PASS' && r.reference === 'FAIL').map((r) => r.task),
    regressions: comparable.filter((r) => r.reference === 'PASS' && r.candidate === 'FAIL').map((r) => r.task),
  };
}

async function main() {
  if (args.includes('--prepare-comparison')) {
    const output = opt('prepare-comparison', '');
    if (!only || !output || output.startsWith('--')) throw new Error('Supply --tasks and a new directory to --prepare-comparison.');
    const tasks = prepareComparisonTasks([...new Set(only.split(','))], path.resolve(output));
    console.log(`Prepared ${tasks.length} tasks in ${output}.`);
    return;
  }
  if (patches || againstPatches || args.includes('--patches') || args.includes('--against-patches')) {
    if (!patches || !againstPatches || jsonlDataset) throw new Error('Supply both --patches and --against-patches with built-in tasks.');
    const comparison = comparePatches(patches, againstPatches, names);
    const json = JSON.stringify(comparison, null, 2);
    if (reportPath) fs.writeFileSync(path.resolve(reportPath), json + '\n');
    console.log(json);
    if (comparison.paired !== names.length) process.exitCode = 1;
    return;
  }
  if (!Number.isFinite(maxCost) || maxCost < 0 || !Number.isSafeInteger(maxTokens) || maxTokens < 0) throw new Error('Invalid benchmark budget.');
  if (!Number.isSafeInteger(runs) || !Number.isFinite(timeoutS) || timeoutS <= 0) throw new Error('Invalid benchmark run count or timeout.');
  const datasetTasks = jsonlDataset ? parseSweBenchJsonl(fs.readFileSync(path.resolve(jsonlDataset), 'utf8')).filter((t) => !only || only.split(',').includes(t.id)) : null;
  const taskNames = datasetTasks ? datasetTasks.map((t) => t.id) : names;
  if (!taskNames.length || new Set(taskNames).size !== taskNames.length) throw new Error('Select benchmark tasks with unique identifiers.');
  if (baseline && !datasetTasks) {
    console.log('Baseline (untouched repos must FAIL their checks):');
    let bad = 0;
    for (const name of taskNames) {
      const dir = prepare(name);
      try {
        const result = grade(name, dir);
        const state = result.infrastructure ? 'ERROR (grader)' : result.pass ? 'PASSES (bad task!)' : 'fails  (good)';
        console.log(`  ${state}  ${name}`);
        if (result.infrastructure || result.pass) bad++;
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
    if (bad) process.exit(1);
    if (!args.includes('--model')) return;
  }
  console.log(`\nDROPs benchmark · model ${model} · effort ${effort} · ${taskNames.length} tasks${runs > 1 ? ` · ${runs} runs each` : ''}\n`);
  const limits = { timeoutS, maxTokens, maxCost, maxSteps: 60 };
  const tasks = taskNames.map((task, index) => ({ task, revision: datasetTasks
    ? createHash('sha256').update(JSON.stringify(datasetTasks[index])).digest('hex')
    : fixtureRevision(task) }));
  const protocol = { source: benchmarkSource(), model, effort, runs, limits, tasks, node: process.version, platform: process.platform, arch: process.arch };
  const fingerprint = createHash('sha256').update(JSON.stringify(protocol)).digest('hex');
  const runProtocol = { ...protocol, fingerprint };
  const compareTo = comparePath ? JSON.parse(fs.readFileSync(path.resolve(comparePath), 'utf8')) : null;
  if (compareTo) assertComparableProtocol(compareTo.protocol, runProtocol);
  let resumed = new Map();
  if (resumePath) {
    resumed = resumableResults(JSON.parse(fs.readFileSync(path.resolve(resumePath), 'utf8')), runProtocol);
    if (resumed.size) console.log(`Resumed ${resumed.size} completed attempt(s) from ${resumePath}.`);
  }
  const results = [...resumed.values()];
  let quotaStopped = false;
  for (let idx = 0; idx < taskNames.length && !quotaStopped; idx++) {
    const name = taskNames[idx];
    const task = datasetTasks ? datasetTasks[idx] : JSON.parse(fs.readFileSync(path.join(TASKS, name, 'task.json'), 'utf8'));
    for (let runIdx = 1; runIdx <= runs && !quotaStopped; runIdx++) {
      if (resumed.has(`${name}#${runIdx}`)) continue;
      let dir, t0, r, err, g;
      // A provider rate limit is not a task failure: wait and run the task again from scratch.
      for (let attempt = 1; attempt <= 3; attempt++) {
        dir = datasetTasks ? fs.mkdtempSync(path.join(os.tmpdir(), `drops-swe-${name.replace(/[^\w.-]/g, '_')}-`)) : prepare(name);
        if (datasetTasks) prepareDatasetRepo(task, dir);
        t0 = Date.now(); r = null; err = null;
        try {
          r = await runHeadless({
            project: dir, task: task.prompt, model, effort, mode: 'yolo', maxSteps: 60, timeoutMs: timeoutS * 1000,
            maxTokens, maxCost, isolateModelHistory: true,
          });
          if (r.timedOut) err = 'timeout';
        } catch (e) { err = e.message; }
        g = datasetTasks ? gradeDatasetTask(task, dir) : grade(name, dir);
        // A dead key / missing credentials is not a task failure: stop instead of recording fake results.
        if (!g.pass && (r?.errors || [err || '']).some((e) => /key was rejected|rejected the API key|insufficient_user_quota|\b(401|403)\b|No API key|API key not valid|needs a key/i.test(e || ''))) {
          console.error(`\nBenchmark aborted on ${name}: ${(r?.errors || [err])[0]}. No results saved.`);
          try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore EBUSY on Windows */ }
          process.exit(1);
        }
        const errList = r?.errors?.length ? r.errors : (err ? [err] : []);
        const isDailyQuota = !g.pass && errList.some((e) => /daily quota reached|daily limit|free pool.*used up|insufficient_user_quota/i.test(e || ''));
        if (isDailyQuota) { quotaStopped = true; break; }
        const outage5xx = !g.pass && (r?.tools || 0) === 0 && errList.some((e) => /\b(502|503|504)\b|temporarily unavailable|overloaded/i.test(e || ''));
        const quota = !g.pass && errList.some((e) => /quota|rate limit|busy or over quota|429/i.test(e || ''));
        if (outage5xx && attempt < 2) {
          console.log(`  (provider outage 5xx on ${name}, waiting 15s before single retry)`);
          try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
          await new Promise((res) => setTimeout(res, 15000));
          continue;
        }
        if (!quota || attempt === 3) break;
        console.log(`  (rate-limited on ${name}, waiting 70s and retrying — attempt ${attempt + 1}/3)`);
        try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore EBUSY on Windows */ }
        await new Promise((res) => setTimeout(res, 70000));
      }
      const u = r?.usage || {};
      const isOutage = isOutageFailure(g.pass, r?.errors || [], err);
      const row = {
        task: name, revision: tasks[idx].revision, category: task.category, ...(runs > 1 ? { run: runIdx } : {}), pass: g.pass, outage: isOutage, passOnTimeout: Boolean(g.pass && err === 'timeout'), seconds: Math.round((Date.now() - t0) / 1000),
        tokensIn: (u.input || 0) + (u.cacheRead || 0), tokensOut: u.output || 0, cost: u.cost || 0, costKnown: !u.costUnknown,
        questions: r?.questions || 0, approvals: r?.approvalRequests || 0, tools: r?.tools || 0, toolErrors: r?.toolErrors || 0, verifyFailed: !!r?.verifyFailed, stoppedByLimit: !!r?.stoppedByLimit, models: r?.models || [], guardNudges: (r?.notices || []).filter((x) => /guard/i.test(x)).length,
        error: err || (r?.errors || [])[0] || null, failure: g.pass ? null : (g.out || '').split('\n').filter((l) => /not ok|Error|assert|FAIL/i.test(l)).slice(0, 3).join(' | '),
        failureBucket: /** @type {string | null} */ (null),
      };
      row.failureBucket = isOutage ? 'provider_outage' : categorizeFailure(row);
      results.push(row);
      const tag = runs > 1 ? `${name}#${runIdx}` : name;
      const statusLbl = row.pass ? 'PASS  ' : (row.outage ? 'OUTAGE' : 'FAIL  ');
      console.log(`${statusLbl} ${tag.padEnd(28)} ${String(row.seconds).padStart(4)}s  ${String(row.tokensIn).padStart(7)} in ${String(row.tokensOut).padStart(6)} out  ${row.tools} tools${row.guardNudges ? `  ${row.guardNudges} guard` : ''}${row.error ? `  [${row.error.slice(0, 60)}]` : ''}`);
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore EBUSY on Windows */ }
    }
  }
  const plannedAttempts = taskNames.length * runs;
  const summary = { ...summarizeResults(results, { model, effort, runs }), limits, protocol: runProtocol, plannedAttempts, unattempted: plannedAttempts - results.length };
  const { passed, byCategory, passAtK } = summary;
  const byTask = new Map();
  for (const r of results) { if (!byTask.has(r.task)) byTask.set(r.task, []); byTask.get(r.task).push(r); }
  const passAtKTasks = [...byTask.values()].filter((list) => list.some((r) => r.pass)).length;
  console.log(`\nResult: ${passed}/${results.length} passed (${summary.successRate}%)${runs > 1 ? ` · pass@${runs}: ${passAtKTasks}/${byTask.size} (${passAtK}%)` : ''} · avg ${summary.avgSeconds}s/task · ${summary.tokensIn} in / ${summary.tokensOut} out tokens${summary.cost != null ? ` · $${summary.cost} ($${summary.costPerSuccess ?? 'N/A'}/success)` : ' · cost: billed by provider'}`);
  console.log('By category: ' + Object.entries(byCategory).map(([k, v]) => `${k} ${v.passed}/${v.total} (${v.passRate}%)`).join(' · '));
  if (summary.unattempted) console.log(`Incomplete run: ${summary.unattempted}/${plannedAttempts} planned attempts were not recorded.`);

  let comparisonResult;
  if (compareTo) {
    try {
      const comparison = compareRuns(compareTo, summary);
      if (!comparison.paired) throw new Error('No identical fixtures with complete attempts in both runs.');
      const { paired, excluded, previousPassed, currentPassed, improvements, regressions, avgSecondsDelta } = comparison;
      comparisonResult = { ...comparison, against: comparePath };
      console.log(`Compare vs ${comparePath}:`);
      console.log(`  Matched fixtures: ${paired} · ${excluded} excluded · passed: ${previousPassed} → ${currentPassed}`);
      console.log(`  Improvements (${improvements.length}): ${improvements.join(', ') || 'none'}`);
      console.log(`  Regressions  (${regressions.length}): ${regressions.join(', ') || 'none'}`);
      if (avgSecondsDelta != null) console.log(`  Matched average time delta: ${avgSecondsDelta >= 0 ? '+' : ''}${avgSecondsDelta}s/attempt`);
    } catch (e) { console.error(`Compare failed (${comparePath}): ${e.message}`); process.exitCode = 1; }
  }

  const outDir = path.join(__dirname, 'results');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${summary.date.slice(0, 16).replace(/[:T]/g, '-')}-${model.replace(/[^\w.-]/g, '_')}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...summary, ...(comparisonResult ? { comparison: comparisonResult } : {}) }, null, 2));
  console.log(`Saved ${path.relative(process.cwd(), file)}`);
  if (reportPath) {
    fs.writeFileSync(path.resolve(reportPath), formatScorecard(summary));
    console.log(`Saved scorecard ${reportPath}`);
  }
}

const OUTAGE_ERR_RE = /\b(429|502|503|504)\b|temporarily unavailable|overloaded|busy or over quota|daily quota|rate.?limit|Too Many Requests|upstream_unavailable|ESTREAMSTALL|stream stalled/i;

function isOutageFailure(pass, errors = [], err = null) {
  if (pass) return false;
  const errMsgs = [...(Array.isArray(errors) ? errors : []), err || ''].filter(Boolean).map(String);
  return errMsgs.some((e) => OUTAGE_ERR_RE.test(e));
}

if (require.main === module) main().catch((error) => { console.error(error.message || String(error)); process.exitCode = 1; });
module.exports = { comparePatches, prepareComparisonTasks, parseSweBenchJsonl, categorizeFailure, summarizeResults, formatScorecard, prepareDatasetRepo, gradeDatasetTask, isOutageFailure, resumableResults, compareRuns };
