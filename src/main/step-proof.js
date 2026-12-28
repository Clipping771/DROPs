// What proves a ticked to-do step: the command it names as its check, seen passing. The model's tick alone is a claim.
const { checkName } = require('./turn-result');
const { commandParts } = require('./check-verdict');

const plain = (command) => String(command || '').replace(/["'`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
/** One of these stands for another of its kind when it covers everything: "npm test" proves more than "npm test -- a.test.js". */
const WHOLE = new Set(['Tests', 'Type check', 'Build']);
const WHOLE_RUN = /^(?:(?:npm|pnpm|yarn|bun)(?: run)? (?:test|t|build|type-?check|tsc)|(?:npx |bunx |pnpm exec )?(?:vitest(?: run)?|jest|mocha|playwright test|tsc)|node --test|(?:python3? -m |uv run |poetry run )?pytest|python3? -m unittest|(?:cargo|dotnet|mvn|gradle|make|deno|bun) (?:test|build)|go (?:test|build) \.\/\.\.\.)((?: --?[\w-]+(?:=\S+)?| --)*)$/;
const PICKS = /\s--?(?:t|k|m|g|p|w|c|grep|filter|project|package|workspace|scope|dir|prefix|cwd|config|shard|only\w*|changed|related|last-?failed|lf|test\w*)(?=[\s=]|$)/;
/** True for a run of the whole suite, type check or build here: no file, folder or filter picks a part of it. */
function coversAll(command) {
  const parts = plain(command).replace(/\s+2>&1.*$/, '').split(/\s*(?:&&|;)\s*/);
  if (parts.some((p) => /^(?:cd|pushd|set-location)\b/.test(p))) return false;
  return parts.some((p) => { const m = WHOLE_RUN.exec(p); return !!m && !PICKS.test(m[1]); });
}

/**
 * Remembers how a command ended in this run; the latest result of the same command counts. In "node --check a.js; npm test"
 * each part is a command of its own: those in the middle by the codes they printed (`codes`), the last one by the line.
 */
function noteCommand(run, command, ok, codes = []) {
  const note = (text, passed) => (run.commandResults ||= new Map()).set(plain(text), { command: text, ok: passed, at: Date.now() });
  const parts = commandParts(command);
  // After "cd billing" the rest of the line is about that folder: only the line as a whole counts.
  const moved = parts.some((p) => /^(?:cd|chdir|pushd|set-location|sl)\s+(?!["']?\.["']?\s*$)/i.test(p.text.trim()));
  if (!moved) for (const step of codes) note(step.text, step.code === 0);
  if (ok && parts.length > 1 && !moved) note(parts[parts.length - 1].text, true);
  note(command, ok);
}

const commandOf = (task) => (task?.acceptance ? require('./planner').acceptanceCommand(task.acceptance) : null);

/** @returns {'none' | 'passed' | 'failed' | 'never'} none: the step names no command to run */
function stepProof(task, run, checks = []) {
  const command = commandOf(task);
  if (!command) return 'none';
  const wanted = plain(command), kind = checkName(command);
  const seen = [...(run?.commandResults?.values() || []), ...checks.map((c) => ({ command: c.display, ok: !c.failure, at: c.checkedAt || 0 }))];
  // "node --check server.js" only asks whether the file can be read as code: a run of that file that ended well says so too.
  const parsed = /^node (?:--check|-c) (\S+)$/.exec(wanted)?.[1];
  const own = seen.filter((r) => plain(r.command) === wanted || (parsed && r.ok && plain(r.command).split(/\s*(?:&&|;)\s*/).some((p) => p === `node ${parsed}` || p.startsWith(`node ${parsed} `))) || (r.ok && plain(r.command).split(/\s*&&\s*/).includes(wanted))
    || (WHOLE.has(kind) && checkName(r.command) === kind && coversAll(r.command))).sort((a, b) => a.at - b.at).at(-1);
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
