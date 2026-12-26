// What proves a ticked to-do step: the command it names as its check, seen passing. The model's tick alone is a claim.
const { checkName } = require('./turn-result');

const plain = (command) => String(command || '').replace(/["'`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
/** One of these stands for another of its kind: "npm test" proves more than "npm test -- a.test.js". */
const WHOLE = new Set(['Tests', 'Type check', 'Build']);

/** Remembers how a command ended in this run; the latest result of the same command counts. */
function noteCommand(run, command, ok) {
  (run.commandResults ||= new Map()).set(plain(command), { command, ok, at: Date.now() });
}

const commandOf = (task) => (task?.acceptance ? require('./planner').acceptanceCommand(task.acceptance) : null);

/** @returns {'none' | 'passed' | 'failed' | 'never'} none: the step names no command to run */
function stepProof(task, run, checks = []) {
  const command = commandOf(task);
  if (!command) return 'none';
  const wanted = plain(command), kind = checkName(command);
  const seen = [...(run?.commandResults?.values() || []), ...checks.map((c) => ({ command: c.display, ok: !c.failure, at: c.checkedAt || 0 }))];
  const own = seen.filter((r) => plain(r.command) === wanted || (r.ok && plain(r.command).split(/\s*&&\s*/).includes(wanted))
    || (WHOLE.has(kind) && checkName(r.command) === kind)).sort((a, b) => a.at - b.at).at(-1);
  return !own ? 'never' : own.ok ? 'passed' : 'failed';
}

/**
 * The new to-do list with its ticks compared to what ran. A step keeps the check it was given when a later list leaves
 * it out. Steps of a saved plan (`planned`) are judged by the planner.
 */
function judgeTicks(before, after, run, checks, planned = new Set()) {
  const words = (task) => String(task?.content || '').trim().toLowerCase();
  return after.map((task) => {
    if (planned.has(task.id) || String(task.id || '').startsWith('follow-up-')) return task;
    const prior = (before || []).find((old) => (task.id ? old.id === task.id : words(old) === words(task)));
    const { unchecked, uncheckedAt, ...next } = task;
    if (!next.acceptance && prior?.acceptance && words(prior) === words(task)) next.acceptance = prior.acceptance;
    if (next.status !== 'completed') return next;
    const proof = stepProof(next, run, checks);
    if (proof === 'none' || proof === 'passed') return next;
    // Proved in an earlier run whose command list is gone.
    if (proof === 'never' && prior?.status === 'completed' && !prior.unchecked) return next;
    return { ...next, unchecked: true, uncheckedAt: prior?.uncheckedAt || Date.now() };
  });
}

/** Ticked steps whose own check failed last or never ran, since a point in time. */
function unprovenSteps(todos, run, checks, since = 0) {
  return (todos || []).filter((task) => task.status === 'completed' && task.uncheckedAt >= since && ['failed', 'never'].includes(stepProof(task, run, checks)))
    .map((task) => ({ content: task.content, command: commandOf(task), failed: stepProof(task, run, checks) === 'failed' }));
}

/** What the model is told when it ticks a step without its check. */
function tickNote(steps) {
  if (!steps.length) return '';
  return `\n[DROPs step check] ${steps.slice(0, 4).map((s) => `"${String(s.content).slice(0, 80)}" is ticked, but its check \`${s.command}\` ${s.failed ? 'failed the last time it ran' : 'has not run'}.`).join(' ')} Run it now; until it passes, the step counts as not checked.`;
}

module.exports = { noteCommand, stepProof, judgeTicks, unprovenSteps, tickNote };
