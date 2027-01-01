// @ts-check
// DAG Task Scheduler & Re-planning Engine for DROPs.
// Drives ready tasks from plannedTodos(), runs disjoint-file tasks in parallel (max 3),
// enforces per-task acceptance, retries once on failure, and triggers up to 2 re-plans.

const fs = require('node:fs');
const path = require('node:path');
const { plannedTodos, keepUserFollowUps, TEST_FILE } = require('./agent-evidence');
const { redact } = require('./shell');
const { isRequirementId } = require('./spec-file');
const { continuationKind } = require('./turn-guards');
const providers = require('./providers');

const MAX_PARALLEL_TASKS = 3;
const MAX_REPLANS = 2;

function isPlanContinuation(text, approvedPlan = false) {
  const request = String(text || '').trim().replace(/[.!।]+$/, '').replace(/\s+/g, ' ');
  const kind = continuationKind(text);
  if (kind === 'go-on' || (approvedPlan && kind)) return true;
  return /^(?:(?:please )?(?:continue|resume|proceed) with (?:the |this )?(?:approved plan|current plan|plan|next step)|(?:please )?implement (?:this|the|the approved) plan|continue and finish the remaining tasks in the execution plan|the plan is approved\. implement it now step by step, keep the todo list updated, and verify everything at the end)$/i.test(request);
}

function blockedPlanOutcome(tasks, blockedTask) {
  const plain = (value, limit) => redact(String(value || '')).text.replace(/\s+/g, ' ').trim().slice(0, limit);
  const step = plain(blockedTask?.content || blockedTask?.title, 110) || 'An unfinished plan step';
  const reason = plain(blockedTask?.blocker, 240) || 'No specific error was recorded for this step.';
  const remaining = tasks.filter((task) => task.status === 'pending' || task.status === 'in_progress').length;
  const summary = remaining ? `${remaining} more ${remaining === 1 ? 'step is' : 'steps are'} still waiting.` : '';
  return { status: 'escalated', blockedTask,
    message: [`Plan paused at “${step}”.`, reason, summary].filter(Boolean).join(' ') };
}

const COMMANDS = new Set(('npm npx pnpm yarn bun bunx deno node tsc tsx eslint prettier vite vitest jest mocha ava playwright cypress python python3 py pip pip3 '
  + 'pipenv poetry uv uvx pytest mypy ruff black flake8 tox ruby rake bundle rspec php composer phpunit artisan java javac mvn gradle kotlinc cargo '
  + 'rustc dotnet gcc g++ clang cmake ctest ninja swift flutter dart zig terraform docker docker-compose podman kubectl helm git gh curl wget '
  + 'powershell pwsh cmd bash sh zsh echo cat ls dir type grep rg cd mkdir true false sqlite3 psql mysql redis-cli blender godot').split(' '));
// Also ordinary English words: only a command when what follows looks like one.
const WORD_COMMANDS = { go: /^(?:test|build|vet|run|mod|fmt|generate|install)\b/, make: /^(?:$|-|[a-z0-9_.:-]+$)/i, test: /^(?:-[a-z]|!|["'$])/, find: /^[./"']/, sort: /^[-./]/, exit: /^\d*$/, time: /^[a-z]+ /, just: /^[a-z0-9_:-]+$/ };

// "git show on both branches and read greet.js", "node -e check of add(2) and npm test": words between the arguments that no
// program takes. A sentence taken for a command is a check nobody can run, and finished work was called unproven for it.
const SENTENCE = /\s(?:and|or|of|which|that|with|shows?|says|prints|returns|gives|reports|outputs|confirms?|lists)\s|^git status (?:is )?clean\b/i;
// "python temp script choliye total verify kora": the same in Banglish or Bangla, and Python that is given no file to run.
const BANGLISH = /\s(?:kora|kore|korle|koro|diye|theke|choliye|chaliye|hobe|hoy|thakbe|dekhabe|dekhay|ache|jeno)(?=\s|$)|[\u0980-\u09ff]/i;
const NO_SCRIPT = /^(?:python3?|py)\s+[a-z]+\s+[a-z]+(?:\s|$)/i;
// "src/api.js defines fetchUser", "legacy/ is unchanged", "/health answers": a file, a folder or a page, not a program.
const isProgramPath = (word) => /[\\/]/.test(word) && !/[\\/]$|^\/[\w-]*$/.test(word) && (!/\.\w+$/.test(word) || /\.(?:exe|cmd|bat|ps1|sh)$/i.test(word));
const unquoted = (text) => text.replace(/"[^"]*"|'[^']*'/g, '""');

function looksLikeCommand(text) {
  if ((SENTENCE.test(unquoted(text)) || BANGLISH.test(unquoted(text))) && !/^(?:echo|write-(?:host|output)|git commit)\b/i.test(text)) return false;
  if (NO_SCRIPT.test(text)) return false;
  // "Legs/frame objects created", "Input/output present": two words with a slash, then what became of them.
  if (/^[A-Za-z]+\/[A-Za-z]+\s/.test(text) && /\s(?:is|are|created|exists?|present|visible|applied|added|placed|built|done|ready|works?|looks?|correct|complete[d]?)\b[^|&]*$/i.test(text) && !/\s--?\w/.test(text)) return false;
  const [word = '', ...rest] = text.split(/\s+/);
  // "git repository is initialised", "node server starts": a sentence that happens to begin with a tool's name.
  if (/^(?:is|are|was|the|all|should|must|can|has|works?|server|project|repository|starts?|runs?)\b(?![\\/.]\w|\s+-)/i.test(rest.join(' ')) && rest[0] !== 'run') return false;
  const bare = word.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, '');
  if (Object.hasOwn(WORD_COMMANDS, bare)) return WORD_COMMANDS[bare].test(rest.join(' '));
  return (COMMANDS.has(bare) && !/^[A-Z]/.test(word)) || /^[A-Z][a-z]+-[A-Z][A-Za-z]+$/.test(word) // Test-Path
    || /^(?:[.$&([{]|[A-Za-z]:\\)/.test(word) || isProgramPath(word) || /&&|\|\||\s--?[a-z]/.test(text);
}

/**
 * The shell command in a plan step's acceptance text, or null when the text only describes the result.
 * Models are asked for "a check or observation", and smaller ones usually write a sentence.
 */
function acceptanceCommand(acceptance) {
  const text = String(acceptance || '').trim();
  // "node --test a.test.js passes, including a second run": what follows is about the result, not an argument.
  const direct = text.replace(/^(?:run|execute)\s+/i, '').replace(/^`([^`]+)`$/, '$1')
    .replace(/^((?:[^"'`]|"[^"]*"|'[^']*')*?)\s+(?:pass(?:es|ed)?|succeeds?|works|completes|exits (?:with )?(?:code )?0)(?:\.?$|[,;]\s[\s\S]*|\s+\(?(?:\d+|all|every)\b[\s\S]*|\s+(?:with|without|and|after|on|for|including|when)\s[^|&;]*$)/i, '$1');
  if (!direct.includes('`') && looksLikeCommand(direct)) return direct;
  // "npm test and npm run build": the first one is a check that can be run.
  const first = /^((?:[^"'`]|"[^"]*"|'[^']*')*?)\s+and\s+(.+)$/i.exec(direct);
  if (first && !direct.includes('`') && looksLikeCommand(first[1]) && looksLikeCommand(first[2])) return first[1];
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1].trim()).find((code) => /\s/.test(code) && looksLikeCommand(code)) || null;
}

/**
 * Returns canonicalized target file paths for a task, or null if target files are unknown.
 * Unknown target files must never run in parallel.
 */
function targetFilesOf(task) {
  const files = Array.isArray(task?.files) ? task.files : [];
  const norm = files
    .map((f) => {
      const raw = String(f || '').trim().replace(/\\/g, '/');
      if (!raw) return '';
      const clean = path.posix.normalize(raw).replace(/^\.\//, '');
      return process.platform === 'win32' ? clean.toLowerCase() : clean;
    })
    .filter(Boolean);
  return norm.length ? new Set(norm) : null;
}

/**
 * Conservative check for whether a task runs a shell command that touches shared state
 * (package managers, git, DB migrations, build/test suites, dev servers, or verify-plan).
 */
function touchesSharedShellState(task) {
  if (!task) return true;
  if (task.id === 'verify-plan' || isRequirementId(task.id)) return true;
  const text = `${task.acceptance || ''}\n${task.content || ''}`;
  return /\b(npm\s+(?:install|ci|test|run\b)|npx\b|pnpm\b|yarn\b|pip\s+install|pytest\b|go\s+test\b|cargo\s+(?:test|build|check)\b|vitest\b|jest\b|mocha\b|git\s+|prisma\b|migrate\b|docker\b|start_process|node\s+(?:--test\b|[^\s-][^\s]*\.[cm]?js\b))/i.test(text);
}

/**
 * Selects up to `maxParallel` ready tasks that are safe to execute together.
 * Parallel execution requires: parallelEnabled !== false, known disjoint target file sets,
 * and no shared-state shell commands. When in doubt, returns a single task (sequential).
 */
function selectExecutableBatch(readyTasks, { maxParallel = MAX_PARALLEL_TASKS, parallelEnabled = true } = {}) {
  if (!Array.isArray(readyTasks) || !readyTasks.length) return [];
  const first = readyTasks[0];
  if (!parallelEnabled || readyTasks.length === 1) return [first];

  const firstFiles = targetFilesOf(first);
  if (!firstFiles || touchesSharedShellState(first)) return [first];

  const batch = [first];
  const usedFiles = new Set(firstFiles);
  for (let i = 1; i < readyTasks.length && batch.length < maxParallel; i++) {
    const candidate = readyTasks[i];
    const candFiles = targetFilesOf(candidate);
    if (!candFiles || touchesSharedShellState(candidate)) continue;
    let disjoint = true;
    for (const f of candFiles) {
      if (usedFiles.has(f)) { disjoint = false; break; }
    }
    if (disjoint) {
      batch.push(candidate);
      for (const f of candFiles) usedFiles.add(f);
    }
  }
  return batch;
}

const MAX_TOGETHER = 12;
/** The files of a step without its tests; null when the plan does not say them. */
const sourceFiles = (task) => { const files = targetFilesOf(task); return files && [...files].filter((file) => !TEST_FILE.test(file)); };

/**
 * The steps in a row that work on the same source file as `first` or on tests, itself included. They can hardly run side by side, and a
 * helper for each one reads that file anew: a module of one file, split into 22 steps, took over 15 minutes and 98 requests. One
 * helper does them together; the check of each step still runs on its own.
 */
function sameFileSteps(first, tasks) {
  const own = first.recheck ? null : sourceFiles(first), group = [first];
  if (!own || own.length > 1) return group;
  let [file] = own;
  const done = new Set(tasks.filter((task) => task.status === 'completed').map((task) => task.id)).add(first.id);
  for (const task of tasks) {
    if (group.length >= MAX_TOGETHER) break;
    if (done.has(task.id) || task.status !== 'pending' || task.recheck || task.id === 'verify-plan' || isRequirementId(task.id)) continue;
    const files = sourceFiles(task);
    if (!files || files.length > 1 || (file && files.length && files[0] !== file) || !(task.dependsOn || []).every((id) => done.has(id))) continue;
    group.push(task);
    file ||= files[0];
    done.add(task.id);
  }
  return group;
}

/** Syncs plan tasks, todos, implementation_plan.md, and UI events. */
function syncPlanTasks(session, tasks) {
  if (!session?.data) return;
  session.data.todos = keepUserFollowUps(session.data.todos, tasks);
  if (session.data.plan) {
    session.data.plan.tasks = tasks;
    session.data.plan.updated = Date.now();
    session.writePlanMarkdown?.(session.data.plan);
  }
  session.emit?.('todos', { todos: session.data.todos });
  if (session.data.plan) session.emit?.('plan-updated', { plan: session.data.plan });
  session.save?.();
}

/** Builds a focused worker prompt for a single DAG task. */
// Every command of the check only looks whether the file can be read as code. In a real run nine steps of a game were "proved" so.
const SYNTAX_ONLY = /^\s*(?:(?:node\s+(?:--check|-c)|(?:python3?|py)\s+-m\s+py_compile)\s+[^&;|]+(?:&&|;|$)\s*)+$/;

function buildTaskPrompt(plan, task, retryError = '') {
  const parts = [
    `# Planned Task: ${task.id}`,
    `Goal: ${plan?.goal || 'Complete the planned task'}`,
    `Task: ${task.content}`,
  ];
  if (task.files?.length) parts.push(`Target files (only edit what this task needs): ${task.files.join(', ')}`);
  if (task.acceptance) parts.push(`Acceptance check that will run after you finish: ${task.acceptance}`);
  if (SYNTAX_ONLY.test(task.acceptance || '')) parts.push('That check reads only the syntax, it runs nothing. Before you report, run the code once yourself (a short script that imports it and calls its main functions, or the page in the browser) and repair what fails.');
  if (retryError) {
    parts.push(`# Previous attempt failed — fix this error:\n${retryError}`);
  }
  return parts.join('\n\n');
}

function acceptedPlanHistory(task, accepted) {
  const dependencies = new Set(task.dependsOn || []);
  const steps = [...accepted];
  const direct = steps.filter((step) => dependencies.has(step.id));
  const recent = steps.filter((step) => !dependencies.has(step.id)).slice(-3);
  const relevant = new Set([...direct.slice(-8), ...recent]);
  return steps.filter((step) => relevant.has(step)).flatMap((step) => {
    const description = redact(String(step.content || '')).text.slice(0, 250);
    const files = (step.files || []).slice(0, 8).map((file) => redact(String(file)).text).join(', ').slice(0, 400);
    return [
      { role: 'user', content: [{ type: 'text', text: `Plan step ${step.id}: ${description}` }] },
      { role: 'assistant', content: [{ type: 'text', text: `[DROPs plan record] ${step.unchecked ? 'The step is finished, but it had no runnable check: nothing has proved it. Look at its files before you build on it.' : 'The acceptance check passed.'}${files ? ` Declared target files: ${files}` : ''}` }] },
    ];
  });
}

/**
 * The work of a step was done before the plan was saved: all its files were made in this turn, and its check, which looks
 * at more than the syntax, passes. In a real run three.js lay there already, and a helper spent its 40 steps on it again.
 * A file that is older than the turn proves nothing: a weak check passes on it before the change, too.
 */
async function doneBefore(session, task, { ctx, opts, run, started }) {
  const files = targetFilesOf(task), since = ctx.turn?.at, root = session.data.projectDir, check = acceptanceCommand(task.acceptance);
  if (!files?.size || !since || !root || !check || /--check\b|\bpy_compile\b/.test(check)) return false;
  for (const file of files) {
    const st = fs.statSync(path.resolve(root, file), { throwIfNoEntry: false });
    if (!st?.isFile() || !st.size || st.birthtimeMs < since || Math.floor(st.birthtimeMs) > started) return false; // Date.now() has whole milliseconds
  }
  return (await session.runTaskAcceptance(task, ctx, run, opts)).passed && !task.unchecked;
}

/** A helper that ran out of steps after changing files may well have done its part: the check of the step decides, not the limit. */
const workerError = (result) => (result?.is_error && !result.outOfSteps ? String(result.content || 'Worker failed') : null);

async function implementPlanTask(session, task, { ctx, opts, run, planContext, allowedFiles, attempt, lastError, proof, started }) {
  ctx.signal?.throwIfAborted();
  if (task.id === 'verify-plan' || isRequirementId(task.id)) return null;
  if (task.recheck && attempt === 0) return null; // finished before: its check comes first
  if (attempt === 0 && await doneBefore(session, task, { ctx, opts, run, started })) return null;
  proof.edits++;
  const workerCall = {
    id: `plan-${task.id}-${attempt}-${Date.now()}`,
    name: 'task',
    input: {
      mode: 'edit',
      description: `${task.id}: ${String(task.content || '').slice(0, 60)}`,
      prompt: buildTaskPrompt(session.data.plan, task, lastError),
      files: task.files || [],
      ...(allowedFiles?.length ? { allowedFiles } : {}),
    },
  };
  const meta = { name: 'task', input: workerCall.input, status: 'running', output: '' };
  const economical = attempt === 0 && run.auto && (targetFilesOf(task)?.size === 1) && task.acceptance;
  const model = economical ? providers.cheapModelFor(opts.model, session.settings?.()) : opts.model;
  const workerOpts = economical && model !== opts.model ? { ...opts, model, effort: 'low' } : opts;
  const workerRes = await session.runWorker(workerCall, meta, workerOpts, ctx, run, planContext);
  return workerError(workerRes);
}

/** One helper for several steps of the same file. Their checks run afterwards, one by one. */
async function implementTogether(session, steps, { ctx, opts, run, planContext, results, proof, attempt }) {
  ctx.signal?.throwIfAborted();
  proof.edits++;
  const prompt = [
    `# Planned Tasks: ${steps.map((task) => task.id).join(', ')}`,
    `Goal: ${session.data.plan?.goal || 'Complete the planned tasks'}`,
    `These ${steps.length} steps work on the same file. Do all of them, in this order, and keep the earlier ones working:`,
    ...steps.map((task, index) => [`${index + 1}. ${task.id}: ${task.content}`, `   Files: ${task.files.join(', ')}`,
      ...(task.acceptance ? [`   Acceptance check that will run after you finish: ${task.acceptance}`] : []),
      ...(results.get(task)?.error ? [`   Previous attempt failed — fix this error: ${results.get(task).error}`] : [])].join('\n')),
  ].join('\n\n');
  const input = { mode: 'edit', description: `${steps.length} steps: ${String(steps[0].content || '').slice(0, 50)}`, prompt, files: [...new Set(steps.flatMap((task) => task.files || []))] };
  const call = { id: `plan-${steps[0].id}-${attempt}-${Date.now()}`, name: 'task', input };
  const result = await session.runWorker(call, { name: 'task', input, status: 'running', output: '' }, opts, ctx, run, planContext);
  return workerError(result);
}

async function executeBatch(session, batch, { together, ctx, opts, run, planContext, accepted, proof, started }) {
  const results = new Map();
  for (let attempt = 0; attempt < 3; attempt++) {
    const pending = batch.filter((task) => !results.get(task)?.passed && attempt < (task.recheck ? 3 : 2));
    if (!pending.length) break;
    const shared = together && pending.length > 1
      ? { error: await implementTogether(session, pending, { ctx, opts, run, planContext: { ...planContext, history: acceptedPlanHistory(pending[0], accepted) }, results, proof, attempt }) } : null;
    const settled = await Promise.allSettled(pending.map(async (task) => {
      if (shared) return { task, error: shared.error };
      const allowedFiles = batch.length > 1 ? [...targetFilesOf(task)] : null;
      const taskContext = { ...planContext, history: acceptedPlanHistory(task, accepted) };
      const lastError = results.get(task)?.error || '';
      const error = await implementPlanTask(session, task, { ctx, opts, run, planContext: taskContext, allowedFiles, attempt, lastError, proof, started });
      return { task, error };
    }));
    // Acceptance commands can inspect the combined workspace and may share
    // test/build state. Run them only after all edits in this round settle.
    for (const result of settled) {
      if (result.status === 'rejected') throw result.reason;
    }
    for (const result of settled) {
      if (result.status !== 'fulfilled') continue;
      const { task, error } = result.value;
      ctx.signal?.throwIfAborted();
      const check = error ? { passed: false, output: error } : await session.runTaskAcceptance(task, ctx, run, opts);
      if (check.passed && !task.unchecked) proof.passedAt.set(checkOf(task), proof.edits);
      results.set(task, check.passed
        ? { passed: true, evidence: check.output || task.evidence || 'Passed' }
        : { passed: false, error: check.output || 'Acceptance check failed' });
    }
  }
  return results;
}

const checkOf = (task) => (task.id === 'verify-plan' || isRequirementId(task.id) ? null : acceptanceCommand(task.acceptance));
const MAX_RECHECKS = 2;

/**
 * Later steps can break an earlier one. Before the end, every finished step whose check has not passed since the last
 * change is opened again, once per command: the check runs first, and only a step that fails is worked on.
 * @returns {boolean} whether a step was opened
 */
function reopenStale(tasks, proof) {
  if (!proof.edits) return false;
  const covered = new Set();
  let opened = false;
  for (const task of tasks) {
    const check = task.status === 'completed' ? checkOf(task) : null;
    if (!check || covered.has(check) || proof.passedAt.get(check) === proof.edits) continue;
    covered.add(check);
    const times = proof.rechecks.get(check) || 0;
    if (times >= MAX_RECHECKS) { task.unchecked = true; task.evidence = 'Its check passed, but the project changed afterwards.'; continue; }
    proof.rechecks.set(check, times + 1);
    task.status = 'pending';
    task.recheck = true;
    opened = true;
  }
  return opened;
}

/** A test the model wrote itself held up the steps that play the game. Such a step comes last, unless the user asked for that test. */
function testLast(tasks, blocked) {
  const isTest = (file) => require('./agent-evidence').TEST_FILE.test(String(file).replace(/\\/g, '/'));
  if (!blocked.files?.length || !blocked.files.every(isTest)) return '';
  const waiting = tasks.filter((t) => t !== blocked && t.status !== 'completed' && t.id !== 'verify-plan' && !(t.files?.length && t.files.every(isTest)));
  return waiting.length ? `\nThis step only repairs a test. Unless the user asked for that test, put it last and let no step depend on it: do ${waiting.slice(0, 5).map((t) => t.id).join(', ')} first. If the test shows a real fault of the program, repair the program.` : '';
}

/**
 * Drives the active plan DAG until all tasks complete, a re-plan is needed, or escalation occurs.
 * Returns { status: 'completed' | 'replan' | 'escalated' | 'aborted', message?: string, blockedTask?: object }.
 */
async function drivePlanExecution(session, { ctx, opts, run }) {
  const s = session.settings?.() || {};
  const usesSharedHooks = String(s.afterEditCommand || '').trim()
    || session.activeHooks?.some((hook) => ['PreToolUse', 'PostToolUse'].includes(hook.event));
  const parallelEnabled = s.parallelPlanning !== false && !usesSharedHooks;
  const tasks = session.data?.plan?.tasks;
  if (!Array.isArray(tasks) || !tasks.length) return { status: 'completed' };
  const planContext = { goal: session.data.plan.goal || '', repoMaps: new Map() };
  const accepted = new Set(), started = Date.now();
  const proof = { edits: 0, passedAt: new Map(), rechecks: new Map() };

  while (!ctx.signal?.aborted) {
    if (session.steerQueue?.length) return { status: 'steered' };
    let readyIds;
    try {
      readyIds = plannedTodos(tasks, { allowDeepLinear: true }); // the depth was judged when the plan was saved
      const onlyChecksLeft = tasks.every((task) => task.status === 'completed' || task.id === 'verify-plan' || isRequirementId(task.id));
      if (onlyChecksLeft && reopenStale(tasks, proof)) readyIds = plannedTodos(tasks, { allowDeepLinear: true });
    } catch (e) {
      return { status: 'replan', message: `[DROPs planner] Plan graph error: ${e.message}` };
    }
    if (!readyIds || !readyIds.length) {
      if (tasks.every((task) => task.status === 'completed')) return { status: 'completed' };
      const blocked = tasks.find((task) => task.status === 'blocked' || task.status === 'failed');
      return blockedPlanOutcome(tasks, blocked || tasks.find((task) => task.status !== 'completed'));
    }

    const byId = new Map(tasks.map((t) => [t.id, t]));
    const readyTasks = readyIds.map((id) => byId.get(id)).filter(Boolean);
    let batch = selectExecutableBatch(readyTasks, { maxParallel: MAX_PARALLEL_TASKS, parallelEnabled });
    const group = batch.length === 1 ? sameFileSteps(batch[0], tasks) : batch;
    const together = batch.length === 1 && group.length > 1;
    batch = group;
    for (const t of batch) t.status = 'in_progress';
    syncPlanTasks(session, tasks);

    let outcomes;
    try {
      outcomes = await executeBatch(session, batch, { together, ctx, opts, run, planContext, accepted, proof, started });
    } catch (error) {
      for (const task of batch) task.status = 'pending';
      syncPlanTasks(session, tasks);
      if (ctx.signal?.aborted) return { status: 'aborted' };
      throw error;
    }

    let failedEntry = null;
    for (const [task, result] of outcomes) {
      if (result.passed) {
        task.status = 'completed';
        accepted.add(task);
        task.blocker = undefined;
        delete task.recheck;
        if (result.evidence) task.evidence = result.evidence;
      } else {
        task.status = 'blocked';
        task.blocker = String(result.error || 'Failed').slice(0, 240);
        if (!failedEntry) failedEntry = { task, error: result.error };
      }
    }
    syncPlanTasks(session, tasks);

    if (failedEntry) {
      run.replanCount = (run.replanCount || 0) + 1;
      const completed = tasks.filter((t) => t.status === 'completed').map((t) => t.id);
      if (run.replanCount > MAX_REPLANS) {
        const outcome = blockedPlanOutcome(tasks, failedEntry.task);
        if (session.data.plan) session.data.plan.warning = outcome.message;
        syncPlanTasks(session, tasks);
        return outcome;
      }
      return {
        status: 'replan',
        blockedTask: failedEntry.task,
        message: `[DROPs planner] Task "${failedEntry.task.id}" failed after retry and is marked blocked: ${failedEntry.task.blocker}\n`
          + `Completed tasks: ${completed.join(', ') || 'none'}.\n`
          + `Re-plan the remaining work (re-plan ${run.replanCount}/${MAX_REPLANS}): call \`save_plan\` to split the blocked task, work around it, or drop it with justification.${testLast(tasks, failedEntry.task)}`,
      };
    }
  }
  return { status: 'aborted' };
}

module.exports = {
  acceptanceCommand,
  MAX_PARALLEL_TASKS,
  MAX_REPLANS,
  targetFilesOf,
  touchesSharedShellState,
  selectExecutableBatch,
  syncPlanTasks,
  isPlanContinuation,
  drivePlanExecution,
  sameFileSteps,
};
