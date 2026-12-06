// @ts-check
// DAG Task Scheduler & Re-planning Engine for DROPs.
// Drives ready tasks from plannedTodos(), runs disjoint-file tasks in parallel (max 3),
// enforces per-task acceptance, retries once on failure, and triggers up to 2 re-plans.

const path = require('node:path');
const { plannedTodos } = require('./agent-evidence');

const MAX_PARALLEL_TASKS = 3;
const MAX_REPLANS = 2;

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
  if (task.id === 'verify-plan' || /^FR-\d+$/i.test(task.id || '')) return true;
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

/** Syncs plan tasks, todos, implementation_plan.md, and UI events. */
function syncPlanTasks(session, tasks) {
  if (!session?.data) return;
  session.data.todos = tasks;
  if (session.data.plan) {
    session.data.plan.tasks = tasks;
    session.data.plan.updated = Date.now();
    session.writePlanMarkdown?.(session.data.plan);
  }
  session.emit?.('todos', { todos: tasks });
  if (session.data.plan) session.emit?.('plan-updated', { plan: session.data.plan });
  session.save?.();
}

/** Builds a focused worker prompt for a single DAG task. */
function buildTaskPrompt(plan, task, retryError = '') {
  const parts = [
    `# Planned Task: ${task.id}`,
    `Goal: ${plan?.goal || 'Complete the planned task'}`,
    `Task: ${task.content}`,
  ];
  if (task.files?.length) parts.push(`Target files (only edit what this task needs): ${task.files.join(', ')}`);
  if (task.acceptance) parts.push(`Acceptance check that will run after you finish: ${task.acceptance}`);
  if (retryError) {
    parts.push(`# Previous attempt failed — fix this error:\n${retryError}`);
  }
  return parts.join('\n\n');
}

/**
 * Executes a single planned task using runWorker (for implementation tasks) and
 * runTaskAcceptance (for acceptance/verification), retrying once on failure.
 * Note: runWorker shares the working tree with prompt-level isolation; parallel safety
 * is enforced upstream by selectExecutableBatch's disjoint-file guard.
 */
async function executeSingleTask(session, task, { ctx, opts, run, allowedFiles = null }) {
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    if (ctx.signal?.aborted) throw new Error('aborted');
    const isVerifyOnly = task.id === 'verify-plan' || /^FR-\d+$/i.test(task.id || '');
    if (!isVerifyOnly) {
      const workerCall = {
        id: `plan-${task.id}-${attempt}-${Date.now()}`,
        name: 'task',
        input: {
          mode: 'edit',
          description: `${task.id}: ${String(task.content || '').slice(0, 60)}`,
          prompt: buildTaskPrompt(session.data.plan, task, lastError),
          ...(Array.isArray(allowedFiles) && allowedFiles.length ? { allowedFiles } : {}),
        },
      };
      const meta = { name: 'task', input: workerCall.input, status: 'running', output: '' };
      const workerRes = await session.runWorker(workerCall, meta, opts, ctx, run);
      if (workerRes?.is_error) {
        lastError = String(workerRes.content || 'Worker failed');
        continue;
      }
    }
    const acc = await session.runTaskAcceptance(task, ctx, run);
    if (acc.passed) {
      return { passed: true, evidence: acc.output || task.evidence || 'Passed' };
    }
    lastError = acc.output || 'Acceptance check failed';
  }
  return { passed: false, error: lastError || 'Task failed after retry' };
}

/**
 * Drives the active plan DAG until all tasks complete, a re-plan is needed, or escalation occurs.
 * Returns { status: 'completed' | 'replan' | 'escalated' | 'aborted', message?: string, blockedTask?: object }.
 */
async function drivePlanExecution(session, { ctx, opts, run }) {
  const s = session.settings?.() || {};
  const parallelEnabled = s.parallelPlanning !== false;
  const tasks = session.data?.plan?.tasks;
  if (!Array.isArray(tasks) || !tasks.length) return { status: 'completed' };

  while (!ctx.signal?.aborted) {
    let readyIds;
    try {
      readyIds = plannedTodos(tasks);
    } catch (e) {
      return { status: 'replan', message: `Plan graph error: ${e.message}` };
    }
    if (!readyIds || !readyIds.length) {
      const hasPending = tasks.some((t) => t.status === 'pending' || t.status === 'in_progress');
      if (!hasPending) return { status: 'completed' };
      const blocked = tasks.filter((t) => t.status === 'blocked' || t.status === 'failed');
      return {
        status: 'escalated',
        blockedTask: blocked[0],
        message: `Plan stopped: remaining tasks depend on blocked work (${blocked.map((b) => b.id).join(', ')}).`,
      };
    }

    const byId = new Map(tasks.map((t) => [t.id, t]));
    const readyTasks = readyIds.map((id) => byId.get(id)).filter(Boolean);
    const batch = selectExecutableBatch(readyTasks, { maxParallel: MAX_PARALLEL_TASKS, parallelEnabled });
    for (const t of batch) t.status = 'in_progress';
    syncPlanTasks(session, tasks);

    const outcomes = await Promise.all(
      batch.map(async (task) => {
        const allowedFiles = batch.length > 1 ? [...(targetFilesOf(task) || [])] : null;
        return { task, result: await executeSingleTask(session, task, { ctx, opts, run, allowedFiles }) };
      })
    );

    let failedEntry = null;
    for (const { task, result } of outcomes) {
      if (result.passed) {
        task.status = 'completed';
        task.blocker = undefined;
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
        const msg = `Plan blocked at "${failedEntry.task.id}" (${failedEntry.task.blocker}) after ${MAX_REPLANS} re-plans. Completed: ${completed.join(', ') || 'none'}.`;
        if (session.data.plan) session.data.plan.warning = msg;
        syncPlanTasks(session, tasks);
        return { status: 'escalated', blockedTask: failedEntry.task, message: msg };
      }
      return {
        status: 'replan',
        blockedTask: failedEntry.task,
        message: `[DROPs planner] Task "${failedEntry.task.id}" failed after retry and is marked blocked: ${failedEntry.task.blocker}\n`
          + `Completed tasks: ${completed.join(', ') || 'none'}.\n`
          + `Re-plan the remaining work (re-plan ${run.replanCount}/${MAX_REPLANS}): call \`save_plan\` to split the blocked task, work around it, or drop it with justification.`,
      };
    }
  }
  return { status: 'aborted' };
}

module.exports = {
  MAX_PARALLEL_TASKS,
  MAX_REPLANS,
  targetFilesOf,
  touchesSharedShellState,
  selectExecutableBatch,
  syncPlanTasks,
  drivePlanExecution,
};
