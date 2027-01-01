// The result card under an answer: what state the work is in and what proves it. It is built only from what DROPs
// recorded (commands that ran, files that changed, checks that failed), never from what the model says about its work.
const fs = require('node:fs');
const { redact } = require('./shell');

const short = (text, max) => { const s = redact(String(text || '')).text.replace(/\s+/g, ' ').trim(); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };

const RUNS = /(?:^|[;&|{(\n])\s*((?:npm|npx|pnpm|yarn|bunx?|node|deno|tsx|python3?|py|pytest|uv|poetry|cargo|go|dotnet|mvn|gradle|make|tsc|eslint|vitest|jest)\b[^;&|}\n]*)/g;
/** @type {[string, RegExp][]} */
const KINDS = [
  ['Tests', /\b(?:vitest|jest|mocha|pytest|unittest|playwright test)\b|--test\b|^(?:npm|pnpm|yarn|bun|cargo|go|dotnet|mvn|gradle|make|deno)(?: run)? test/],
  ['Type check', /\btsc\b|type-?check|\b(?:mypy|pyright)\b/],
  ['Lint', /\b(?:eslint|lint|ruff)\b/],
  ['Build', /^(?!node|python|py\b).*\bbuild\b/],
];
/** What a command checked, in a word or two: its kind, or the script it ran. The shell around it says nothing to a reader. */
function checkName(command) {
  const runs = [...String(command || '').matchAll(RUNS)].map((m) => m[1].trim());
  for (const [name, is] of KINDS) if (runs.some((r) => is.test(r))) return name;
  for (const r of runs) {
    const script = r.match(/^(?:node|deno|bun|tsx|python3?|py)\b.*?([\w.-]+\.(?:[cm]?[jt]sx?|py))\b/) || r.match(/^(?:npm|pnpm|yarn|bun) run ([\w:.-]+)/);
    if (script) return short(script[1], 40);
  }
  return runs.length ? 'Quick script' : 'Command';
}

/** How many tests passed, from the output of the common test runners; 0 when it does not say. */
function passedTests(output) {
  const text = String(output || '').replace(/\u001b\[[0-9;]*m/g, '');
  const hit = text.match(/^[#ℹ]\s*pass\s+(\d+)/m) // node --test
    || text.match(/^\s*Tests:?\s+(?:\d+ (?!passed)\w+[,|]?\s*(?:\|\s*)?)*(\d+) passed/m) // jest, vitest
    || text.match(/\b(\d+) passed\b/) || text.match(/\b(\d+) passing\b/); // pytest, playwright, cargo; mocha
  return hit ? Number(hit[1]) : 0;
}

/** The points of a note DROPs wrote under the answer: its bullets, or its one sentence. */
function notePoints(label) {
  const bullets = [...String(label).matchAll(/^>\s*-\s+(.+)$/gm)].map((m) => m[1]);
  return bullets.length ? bullets : [String(label).replace(/^[\s>]*(?:\*\*DROPs:\*\*|\[DROPs\])\s*/, '')];
}

/**
 * @param {{ turn?: any, run?: any, checks?: any[], requirements?: any[], notes?: string[], stopped?: boolean, error?: boolean, why?: string, findings?: number, todos?: any[] }} facts
 * @returns {null | { state: 'verified'|'untested'|'failed'|'unfinished'|'stopped', files: number, checks: any[], open: string[], requirements?: any, looked?: boolean, tried?: boolean, findings?: number, left?: { done: number, total: number, next: string }, error?: boolean, why?: string }}
 *   null when there is nothing to report, such as after a plain answer.
 */
function turnResult({ turn, run, checks = [], requirements = [], notes = [], stopped = false, error = false, why = '', findings = 0, todos = [] } = {}) {
  if (!turn) return null;
  // A helper file that was made and deleted again within the request is no change.
  const files = Object.entries(turn.files || {}).filter(([abs, before]) => before !== null || fs.existsSync(abs)).length;
  // A test command that found no tests is a gap only for a change. After a question nobody has to add a test.
  const ran = checks.filter((c) => (c.checkedAt || 0) >= turn.at && !(c.empty && c.failure && !files && !run?.edited));
  // An error or a stop with nothing to show for it already has its own line in the chat.
  if (!files && !ran.length && (stopped || error || !notes.length)) return null;
  const fresh = !run?.edited || !!run.verifiedAfterEdit;
  const list = ran.map((c) => ({ text: short(c.display, 80), name: c.noTests && checkName(c.display) === 'Tests' ? 'Quick script' : checkName(c.display), ok: !c.failure, toolId: c.toolId,
    ...(c.failure ? { why: short(c.failure, 160) } : {}), ...(c.tests ? { tests: c.tests } : {}), ...(!c.failure && !fresh ? { old: true } : {}) }))
    .sort((a, b) => Number(a.ok) - Number(b.ok));
  const open = notes.flatMap(notePoints);
  // What this turn itself planned or was asked for and has nothing to show for. Steps of an earlier plan are not its business.
  if (!run?.planLabeled) for (const step of run?.plan?.steps?.values?.() || []) if (['pending', 'in_progress'].includes(step.status) && !step.dropped) open.push(`plan step still open: ${step.content}`);
  for (const step of run?.unprovenSteps || []) open.push(`step ticked, but its check ${step.failed ? 'failed' : 'never ran'} (${step.command}): ${step.content}`);
  for (const ask of run?.unseenAsks || []) open.push(`asked for, but not found in the changed files: ${ask}`);
  for (const line of run?.neverWired || []) open.push(`written, but it can never run: ${line}`);
  for (const file of run?.diagErrors?.keys?.() || []) open.push(`errors remain in ${file}`);
  for (const [file, how] of run?.testTricks || []) open.push(`${file} ${how}: tests passed that way prove nothing`);
  for (const { file, how } of run?.weakTests || []) open.push(`${file}: ${how}`);
  for (const how of new Set(run?.changedChecks?.values?.() || [])) open.push(`a check failed first and passed after its expected value was changed: ${how}`);
  const current = requirements.filter((r) => r.evidence?.at >= turn.at);
  const verified = requirements.filter((r) => r.status === 'verified').length;
  const failed = list.some((c) => !c.ok) || current.some((r) => r.status === 'failed') || !!run?.diagErrors?.size;
  // A clean lint, type check or build says nothing about whether the program does what was asked. Having looked at the page does.
  const looked = !!(run?.ranBehaviorCheck && run.lookedInBrowser);
  const shallow = list.length > 0 && !looked && list.every((c) => ['Lint', 'Type check', 'Build'].includes(c.name)) && !current.some((r) => r.status === 'verified');
  const proven = fresh && !shallow && (list.some((c) => c.ok) || current.some((r) => r.status === 'verified'));
  const state = stopped ? 'stopped' : failed ? 'failed'
    : error || run?.uiIssue || run?.noChangeLabeled || run?.planLabeled ? 'unfinished'
      : proven && !open.length && ((!current.length && !run?.specAsked) || verified === requirements.length) ? 'verified' : 'untested';
  // Work that is not done is named: the first open step of the plan, and how many there are.
  const steps = todos.filter((x) => x.status !== 'completed');
  const next = steps.find((x) => x.status === 'in_progress') || steps[0];
  const left = next && !run?.planLabeled && (state === 'unfinished' || state === 'stopped')
    ? { done: todos.length - steps.length, total: todos.length, next: short(next.content, 120) } : null;
  return {
    state, files, checks: list.slice(0, 6), open: [...new Set(open.map((x) => short(x, 220)))].slice(0, 5),
    ...(list.length > 6 ? { moreChecks: list.length - 6 } : {}),
    ...(current.length || (run?.specAsked && requirements.length) ? { requirements: { verified, total: requirements.length,
      // What is still open comes first; the list is for reading, so a very long one is cut.
      items: [...requirements].sort((a, b) => Number(a.status === 'verified') - Number(b.status === 'verified')).slice(0, 30)
        .map((r) => ({ text: short(r.text || r.id, 160), status: ['verified', 'failed'].includes(r.status) ? r.status : 'open' })) } } : {}),
    ...(files && looked ? { looked: true } : {}),
    // The page was used from start to end after the last change, and only an automatic test is missing.
    ...(files && state === 'untested' && looked && run.played && !list.length && !open.some((x) => !/^no test, build or type-check passed/i.test(x)) ? { tried: true } : {}),
    ...(findings ? { findings } : {}),
    ...(left ? { left } : {}),
    ...(error && state === 'unfinished' ? { error: true, ...(why ? { why: short(String(why).split('\n')[0], 140) } : {}) } : {}),
  };
}

module.exports = { turnResult, checkName, passedTests, notePoints };
