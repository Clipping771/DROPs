// Tool dispatch for AgentSession.runOneInner(): policy checks every call goes through, then one handler
// per tool name. Tools without a handler here (file edits, shell, browser, fetch…) go through
// tools.prepare() and the permission/execution path in agent-tool-exec.js.
//
// A handler is (session, call) => tool_result, where call = { u, meta, ctx, opts, run, fail }.
const path = require('path');
const tools = require('./tools');
const { CUT_OFF, CUT_OFF_NOTE } = require('./tool-input');
const ctxEngine = require('./context');
const guards = require('./guards');
const shell = require('./shell');
const decisionLedger = require('./decision-ledger');
const { sourceFingerprint, recordVerification, decomposePlan, plannedTodos, MAX_PLAN_TASKS } = require('./agent-evidence');
const { planProblems, carryFinished } = require('./plan-quality');
const { isRequirementId } = require('./spec-file');
const { isPlanMode, isReviewMode, requiresSandbox, sandboxCheck } = require('./agent-modes');
const { runPreparedTool } = require('./agent-tool-exec');

const MCP_RESOURCE_TOOLS = new Set(['list_mcp_resources', 'read_mcp_resource']);
const HOSTED_REVIEW_TOOLS = new Set(['read_file', 'list_dir', 'glob', 'grep', 'code_search', 'find_references', 'impact']);
const BIT_REPAIR_TOOLS = new Set([
  'read_file', 'list_dir', 'glob', 'grep', 'git_status', 'git_diff', 'code_search', 'find_references', 'impact',
  'write_file', 'edit_file', 'multi_edit', 'apply_patch', 'rename_file', 'delete_file', 'todo_write', 'wrap_up',
]);

function loadMcpSchema(run, name) {
  const loaded = (run.loadedMcp ||= new Set());
  loaded.delete(name);
  loaded.add(name);
  if (loaded.size > 12) loaded.delete(loaded.values().next().value);
}

/** The error result for a failed or refused call; also feeds the loop guard and model escalation. */
function toolFailure(session, u, meta, run) {
  return (msg, blocked, denied = false) => {
    const formatted = (!blocked && !denied) ? guards.formatActionableToolError(u.name, u.input, msg) : msg;
    if (!blocked) run.guard.record(u.name, u.input, false, formatted);
    run.errStreak = (run.errStreak || 0) + 1;
    if (run.errStreak >= 3) { run.errStreak = 0; run.escalate?.('it hit repeated tool errors'); }
    meta.status = denied ? 'denied' : 'error'; meta.output = formatted;
    session.emit('tool-end', { id: u.id, ok: false, output: formatted, ...(denied ? { denied: true } : {}) });
    return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: formatted };
  };
}

/**
 * A finished call: record it on the tool card and return its result.
 * @param {{ ok?: boolean, diff?: object }} [options] `ok` (default true); other fields go on the tool-end event.
 */
function done(session, u, meta, out, options = {}) {
  const { ok = true, ...end } = options;
  meta.status = ok ? 'done' : 'error'; meta.output = out;
  session.emit('tool-end', { id: u.id, ok, output: out, ...end });
  return { type: 'tool_result', tool_use_id: u.id, ...(ok ? {} : { is_error: true }), content: out };
}

const readOnlyMode = (session) => isPlanMode(session.data.mode) || isReviewMode(session.data.mode) || session.isSpecLocked();

/** Policy checks every call passes first. Returns a refusal result, or null when the call may run. */
function preflight(session, call) {
  const { u, run, fail } = call;
  if (session.settings().hostedReview && !HOSTED_REVIEW_TOOLS.has(u.name)) {
    return fail('Hosted review permits read-only repository inspection tools.', true);
  }
  if (session.data.bitGuardrails && !BIT_REPAIR_TOOLS.has(u.name)) {
    return fail('Bit can inspect and edit the isolated checkout. The approved verifier runs commands independently.', true);
  }
  const isMcp = u.name.startsWith('mcp__');
  const isMcpResource = MCP_RESOURCE_TOOLS.has(u.name);
  if (!isMcp || u.input?.[CUT_OFF]) {
    const invalid = isMcp ? CUT_OFF_NOTE : tools.validate(u.name, u.input);
    if (invalid) { session.emit('tool-start', { id: u.id, name: u.name, input: u.input || {}, summary: '' }); return fail(`Invalid input: ${invalid}. Re-issue the call with valid arguments.`); }
  }
  // Loop guard: identical repeats and repeated failures on the same target.
  // Allow save_plan up to 2 repair attempts + 1 linear fallback without LoopGuard blocking.
  const blocked = u.name === 'save_plan' && (run.planRepairAttempts || 0) <= 2
    ? null
    : run.guard.check(u.name, u.input);
  if (blocked) {
    session.emit('tool-start', { id: u.id, name: u.name, input: u.input, summary: 'blocked by loop guard' });
    session.emit('notice', { internal: true, message: blocked.split(':')[0] + ': blocked a repeated failing approach.' });
    run.escalate?.('it got stuck repeating a failing approach');
    return fail(blocked, true);
  }
  if (requiresSandbox(session.data.mode)
      && (isMcp || isMcpResource || ['app', 'computer', 'lsp_query', 'run_workflow', 'search_tools'].includes(u.name)
        || (u.name === 'task' && u.input.mode === 'edit'))) {
    return fail('This tool requires a host integration and is unavailable in this sandbox profile.', true);
  }
  if (run.allowedFiles && run.allowedFiles.size) {
    if (isMcp || isMcpResource || ['shell', 'powershell', 'start_process', 'verify_build', 'browser', 'app', 'computer', 'run_workflow', 'swarm', 'search_tools'].includes(u.name)) {
      return fail('Parallel workers can edit their declared files only. The lead runs commands and integrations.', true);
    }
    const lockKeys = session.editLockKeys(u.name, u.input);
    if (lockKeys.some((k) => k === '*' || !run.allowedFiles.has(k))) {
      return fail(`Parallel worker is restricted to its declared files and cannot modify "${u.input?.path || u.input?.to || u.name}".`, true);
    }
  }
  return null;
}

// ---------- handlers that run before the turn's starting Git checkpoint ----------

async function searchTools(session, { u, meta, run, fail }) {
  session.emit('tool-start', { id: u.id, name: u.name, input: u.input, summary: 'Tool discovery' });
  const query = String(u.input.query || '').trim().toLowerCase();
  if (!query || query.length > 256) return fail('Provide a tool name or up to 256 characters of search terms.');
  // Built-in opt-in tools (apply_patch, verify_build, remember, ...) first, then connected MCP tools.
  const defs = [...(session.searchableBuiltinDefs?.() || []), ...(session.deps.mcp?.toolDefs?.(new Set()) || [])];
  const exact = defs.find((def) => def.name.toLowerCase() === query);
  const terms = query.match(/[\p{L}\p{N}]+/gu) || [];
  const found = (list) => list.filter(({ name, description }) => terms.length &&
    terms.every((term) => `${name} ${description}`.toLowerCase().includes(term))).slice(0, 5).map(({ name }) => name);
  let names = exact ? [exact.name] : found(defs);
  // "blender execute code scene info" names two tools at once: no tool has all of the words. Then the tools whose own
  // name holds the most of them, at least two.
  if (!names.length) {
    const score = (def) => terms.filter((term) => term.length > 2 && def.name.toLowerCase().split(/[^\p{L}\p{N}]+/u).includes(term)).length;
    names = defs.map((def) => [score(def), def.name]).filter(([n]) => n >= 2).sort((a, b) => b[0] - a[0]).slice(0, 5).map(([, name]) => name);
  }
  for (const name of names) loadMcpSchema(run, name);
  let text = names.length ? `Tools available on the next call: ${names.join(', ')}` : 'No built-in or connected MCP tools match that query.';
  if (!exact) {
    const abilities = require('./abilities'), recipes = abilities.find(query);
    if (recipes.length) text += `\n\n${recipes.map((a) => abilities.write(a, session.data?.projectDir)).join('\n\n')}`;
    else if (!names.length) text += `\n\n${await abilities.outside(query, (url) => require('./tools').safeFetch(url, { signal: AbortSignal.timeout(12000) })) || 'Nothing is published under these words either: try others, or web_search.'}`;
  }
  run.guard.record(u.name, u.input, true);
  return done(session, u, meta, text);
}

function readToolOutput(session, { u, meta, ctx, fail }) {
  session.emit('tool-start', { id: u.id, name: u.name, input: u.input, summary: 'Earlier tool output' });
  if (!ctx.canReadToolOutput) return fail('Only the main session can read its earlier tool output.', true);
  const id = u.input.tool_call_id;
  if (!['shell', 'powershell', 'process_output'].includes(session.data.toolMeta[id]?.name)) {
    return fail('No shell or process output found for that tool call.', true);
  }
  const result = [...(session.data.archive || []), ...session.data.messages].reverse().find((message) =>
    Array.isArray(message.content) && message.content.some((block) => block.type === 'tool_result' && block.tool_use_id === id))
    ?.content.find((block) => block.type === 'tool_result' && block.tool_use_id === id);
  if (typeof result?.content !== 'string') return fail('This output is no longer in the session transcript.', true);
  const start = Math.max(0, (u.input.offset || 1) - 1);
  const limit = Math.min(8000, Math.max(1, u.input.limit || 4000));
  const part = result.content.slice(start, start + limit);
  if (!part) return fail('The offset is past the end of this output.', true);
  const end = start + part.length;
  const text = `${part}\n\n[DROPs] Characters ${start + 1}–${end} of ${result.content.length}.${end < result.content.length ? ` Next offset: ${end + 1}.` : ''}`;
  return done(session, u, meta, text);
}

// ---------- handlers ----------

function markChapter(session, { u, meta }) {
  const title = String(u.input.title || '').trim().slice(0, 60) || 'Chapter';
  meta.summary = title; meta.status = 'done'; meta.output = 'Chapter marked.';
  session.emit('chapter', { id: u.id, title, summary: String(u.input.summary || '').slice(0, 160) });
  return { type: 'tool_result', tool_use_id: u.id, content: 'Chapter marked. Continue the work.' };
}

/** A report tool: shows `summary` on its card and always succeeds (a failure is the report's text). */
async function reportTool(session, { u, meta }, summary, produce, failText) {
  meta.summary = summary; session.emit('tool-start', { id: u.id, name: u.name, input: u.input, summary });
  let out;
  try { out = await produce(); } catch (e) { out = `${failText}: ${e.message}`; }
  return done(session, u, meta, out);
}

async function otherChats(session, call) {
  const { u, meta, fail } = call;
  meta.summary = `${u.input?.action || 'search'} ${u.input?.query || u.input?.title || ''}`.trim().slice(0, 80);
  session.emit('tool-start', { id: u.id, name: u.name, input: u.input, summary: meta.summary });
  let out;
  try { out = await require('./other-chats').run(session, u, fail); } catch (e) { return fail(`Other chats: ${e.message}`); }
  return typeof out === 'string' ? done(session, u, meta, out) : out;
}

async function ownSettings(session, call) {
  const { u, meta, fail } = call, i = u.input || {};
  meta.summary = `${i.name || 'all'}${i.value === undefined ? '' : ` = ${i.value}`}`.slice(0, 80);
  session.emit('tool-start', { id: u.id, name: u.name, input: u.input, summary: meta.summary });
  let out;
  try { out = await require('./own-settings').run(session, u, fail); } catch (e) { return fail(`Settings: ${e.message}`); }
  return typeof out === 'string' ? done(session, u, meta, out) : out;
}

async function watchWork(session, call) {
  const { u, meta, fail, run } = call;
  meta.summary = String(u.input?.name || u.input?.path || 'watch').slice(0, 80);
  session.emit('tool-start', { id: u.id, name: u.name, input: u.input, summary: meta.summary });
  let out;
  try { out = await require('./watch-work').run(session, u, fail, run); } catch (e) { return fail(`Watching: ${e.message}`); }
  return typeof out === 'string' ? done(session, u, meta, out) : out;
}

async function userTerminal(session, call) {
  const out = await require('./user-terminal').run(session, call, require('./agent-tool-exec').authorize);
  return typeof out === 'string' ? done(session, call.u, call.meta, out) : out;
}

function audit(session, call) {
  const area = ['security', 'performance'].includes(call.u.input.area) ? call.u.input.area : 'all';
  return reportTool(session, call, area, () => require('./audit').auditReport(session.data.projectDir, area), 'The audit could not run');
}

async function shipCheck(session, call) {
  const { u, meta, fail } = call;
  const action = String(u.input?.action || 'check').toLowerCase();
  if (action === 'comments') {
    const summary = u.input?.pr ? `PR #${u.input.pr} comments` : 'PR review comments';
    return reportTool(session, call, summary, () => require('./ship').prCommentsReport(session.data.projectDir, { prNumber: u.input?.pr }), 'Could not read PR comments');
  }
  if (action === 'watch' || action === 'unwatch') {
    const pr = Number(u.input?.pr), watcher = require('./pr-watch');
    if (!Number.isInteger(pr) || pr <= 0) return fail(`ship_check ${action} needs the number of the pull request in \`pr\`.`);
    if (action === 'unwatch') return reportTool(session, call, `Stop watching PR #${pr}`, async () => (watcher.stopWatch(session.data.projectDir, pr) ? `Stopped watching PR #${pr}.` : `PR #${pr} was not watched.`), 'Could not stop watching');
    if (isPlanMode(session.data.mode) || isReviewMode(session.data.mode)) return fail('This read-only mode cannot watch a pull request: watching leads to commits.');
    if (!session.deps.resend) return fail('Watching a pull request works in the DROPs app only.');
    const summary = `Watch PR #${pr}`;
    const r = session.data.mode === 'yolo' ? { decision: 'allow' } : await session.askPermission(u, { kind: 'schedule', summary: `Watch pull request #${pr} and go on in this chat by itself when it needs work (at most ${watcher.DEFAULT_MAX_TRIES} times)` }, false, 'DROPs works on it later without a new message from you');
    if (r.decision === 'deny') return fail(`The user does not want this pull request watched.${r.feedback ? ` Their words: ${r.feedback}` : ''}`);
    return reportTool(session, call, summary, async () => {
      const state = await require('./ship').inspectPrWatchState(session.data.projectDir, pr);
      if (!state.hasPr) throw new Error(state.unknown ? 'GitHub did not answer (is `gh` installed and signed in?).' : `There is no pull request #${pr}.`);
      if (state.pr?.state !== 'OPEN') throw new Error(`Pull request #${pr} is ${String(state.pr?.state).toLowerCase()}.`);
      watcher.watchFor(session, pr);
      return `Watching PR #${pr} until it is merged or closed, while DROPs is open. Do not poll it: end your turn when nothing else is left. DROPs starts you again when it needs work.`;
    }, 'Could not watch the pull request');
  }
  if (action === 'reply') {
    const mode = session.data.mode;
    if (isPlanMode(mode) || isReviewMode(mode)) {
      return fail(`[${isPlanMode(mode) ? 'plan' : 'review'} mode] Replying to PR review comments is not allowed in read-only mode.`);
    }
    const cid = u.input?.comment_id;
    const body = String(u.input?.reply_body || '').trim();
    if (!cid || !body) return fail('ship_check reply requires comment_id and reply_body.');
    const summary = `Reply to PR comment #${cid}`;
    const prep = {
      kind: 'pr_reply',
      askEveryTime: true,
      noAlways: true,
      summary,
      preview: { isNew: false, diff: `Comment #${cid}\n+ ${body}` },
    };
    meta.status = 'waiting';
    const r = await session.askPermission(u, prep, false, 'Replying to a GitHub PR review comment posts publicly on GitHub.');
    if (r.decision === 'deny') {
      meta.status = 'denied';
      const msg = `The user denied posting this PR review reply.${r.feedback ? ` Their instructions: ${r.feedback}` : ''}`;
      meta.output = msg;
      session.emit('tool-end', { id: u.id, ok: false, denied: true, output: msg });
      return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: msg };
    }
    meta.status = 'running';
    session.emit('tool-running', { id: u.id });
    return reportTool(session, call, summary, async () => {
      const res = await require('./ship').replyToPrReviewComment(session.data.projectDir, { prNumber: u.input?.pr, commentId: cid, body });
      return res.ok ? `Replied to comment #${cid} on PR #${res.prNumber}: ${res.url}` : `Reply failed: ${res.error}`;
    }, 'Could not reply to PR comment');
  }
  const summary = u.input?.base ? `vs ${u.input.base}` : 'policy & CI';
  return reportTool(session, call, summary, () => require('./ship').shipReport(session.data.projectDir, { baseRef: u.input?.base, includeCi: u.input?.include_ci !== false }), 'Ship check could not run');
}

function impact(session, call) {
  const target = String(call.u.input.target || '').trim();
  return reportTool(session, call, target, () => require('./storage-queue').code('impactReport', [session.data.projectDir, target], () => require('./codegraph').impactReport(session.data.projectDir, target)), 'Could not map the project');
}

function codeSearch(session, call) {
  const q = String(call.u.input.query || '').trim();
  return reportTool(session, call, q, () => require('./storage-queue').code('searchCode', [session.data.projectDir, q, call.u.input.limit || 12], () => require('./codegraph').searchCode(session.data.projectDir, q, call.u.input.limit || 12)), 'Could not search the codebase');
}

function findReferences(session, call) {
  const sym = String(call.u.input.name || '').trim();
  return reportTool(session, call, sym, () => require('./codegraph').findReferences(session.data.projectDir, sym, call.u.input.file || null), 'Could not find references');
}

function typeCheck(session, call) {
  const files = Array.isArray(call.u.input.files) ? call.u.input.files : null;
  return reportTool(session, call, files?.length ? files.join(', ') : 'project', () => require('./codegraph').typeCheckAsync(session.data.projectDir, files, call.ctx.signal), 'Type check failed');
}

async function lspQuery(session, { u, meta }) {
  const summary = `${u.input.action || 'status'}${u.input.file ? ` ${u.input.file}` : ''}`;
  meta.summary = summary; session.emit('tool-start', { id: u.id, name: 'lsp_query', input: u.input, summary });
  let out; let ok = true;
  try { out = await require('./lsp').queryLsp(session.data.projectDir, u.input); } catch (e) { out = `LSP query failed: ${e.message}`; ok = false; }
  return done(session, u, meta, out, { ok });
}

/**
 * Turns save_plan's steps into a task DAG. A plan that cannot run, or whose steps cannot be checked, goes back with the
 * reasons, twice. After that a broken graph becomes a linear plan and a weak plan is saved with a warning: a small
 * model must never be stuck at planning.
 */
function planTasks(session, { u, run, fail }, plan, rawSteps, earlier) {
  const requirements = (session.data.requirements || []).filter((r) => isRequirementId(r.id) && !r.soft);
  const hasExplicitDeps = rawSteps.some((st) => st && typeof st === 'object' && Array.isArray(st.dependsOn));
  let tasks = decomposePlan({ steps: rawSteps, requirements, verification: plan.verification });
  // Steps finished under the plan this one replaces stay finished and stay listed.
  const takeOver = () => {
    tasks = [...carryFinished(tasks, earlier, MAX_PLAN_TASKS), ...tasks];
    const done = new Set(tasks.filter((task) => task.status === 'completed').map((task) => task.id));
    for (const task of tasks) if (done.has(task.id)) task.dependsOn = (task.dependsOn || []).filter((id) => done.has(id));
  };
  const sendBack = (message, summary) => {
    run.planRepairAttempts = (run.planRepairAttempts || 0) + 1;
    if (run.planRepairAttempts > 2) return null;
    session.emit('tool-start', { id: u.id, name: 'save_plan', input: u.input, summary });
    return { failed: fail(`${message} Repair the plan and call save_plan again (attempt ${run.planRepairAttempts}/2).`) };
  };
  const asked = session.data.lastUserGoal?.sections || session.data.lastUserGoal?.asks?.slice(0, 40);
  const tooWeak = (problems) => `The plan was not saved; it is too weak to carry out:\n${problems.map((problem, index) => `${index + 1}. ${problem}`).join('\n')}\n`;
  takeOver();
  try {
    plannedTodos(tasks, { allowDeepLinear: !hasExplicitDeps });
    const problems = planProblems(plan, tasks, asked);
    if (problems.length) {
      const back = sendBack(tooWeak(problems), 'weak plan');
      if (back) return back;
      plan.warning = `The plan still has gaps: ${problems.map((problem) => problem.split('. ')[0].replace(/\s+/g, ' ')).join('; ')}`.slice(0, 400);
    }
    run.planRepairAttempts = 0;
  } catch (err) {
    const reason = String(err?.message || err);
    // Too deep is the only fault: the steps can be carried out in order, with their files and checks. Such a plan was sent back
    // twice before it was taken just so; a model wrote 15 steps out three times.
    try {
      plannedTodos(tasks, { allowDeepLinear: true });
      const weak = planProblems(plan, tasks, asked);
      const back = weak.length ? sendBack(tooWeak(weak), 'weak plan') : null;
      if (back) return back;
      run.planRepairAttempts = 0;
      return { tasks };
    } catch { /* the graph itself is broken */ }
    const back = sendBack(`Invalid task plan: ${reason}`, 'invalid plan');
    if (back) return back;
    run.planRepairAttempts = 0;
    const verifyReserve = plan.verification ? 1 : 0;
    const linearSteps = plan.steps.slice(0, Math.max(1, 40 - verifyReserve));
    tasks = decomposePlan({
      steps: linearSteps,
      requirements: requirements.slice(0, Math.max(0, 40 - linearSteps.length - verifyReserve)),
      verification: plan.verification,
    });
    takeOver();
    plannedTodos(tasks, { allowDeepLinear: true });
    plan.warning = `Plan fell back to sequential steps: ${reason}`;
  }
  return { tasks };
}

function savePlan(session, call) {
  const { u, meta } = call;
  const rawSteps = Array.isArray(u.input.steps) ? u.input.steps : [];
  const stepText = (s) => (typeof s === 'string' ? s : String(s?.content ?? s?.text ?? s?.step ?? '')).trim();
  const plan = {
    goal: String(u.input.goal || '').trim(),
    rationale: String(u.input.rationale || '').trim(),
    goalAlignment: String(u.input.goalAlignment || '').trim(),
    architecture: String(u.input.architecture || '').trim(),
    files: Array.isArray(u.input.files) ? u.input.files.map(String) : [],
    steps: rawSteps.map(stepText).filter(Boolean),
    rawSteps,
    structuredDag: rawSteps.some((st) => st && typeof st === 'object'),
    risks: Array.isArray(u.input.risks) ? u.input.risks.map(String) : [],
    verification: String(u.input.verification || '').trim(),
    fileName: 'implementation_plan.md',
    updated: Date.now(),
  };
  // A plan replaced while the user's request is the same continues that work; for another request it starts clean.
  // Plans saved before requests were recorded on them keep their finished steps only where the new plan names them.
  const before = session.data.plan;
  plan.request = session.data.lastUserGoal?.text || '';
  const previous = before?.tasks || session.data.todos || [];
  const sameRequest = !!before && before.request === plan.request;
  const underway = sameRequest && previous.some((task) => task.status === 'completed') && previous.some((task) => task.status !== 'completed');
  // "Connect the board" is the next step, not the new goal of a chess game that is half built.
  if (underway && before.goal) plan.goal = before.goal;
  const earlier = { previous: sameRequest || before?.request === undefined ? previous : [], underway };
  const { tasks, failed } = planTasks(session, call, plan, rawSteps, earlier);
  if (failed) return failed;
  if (tasks.length) {
    const carried = underway ? tasks.filter((task) => task.status === 'completed' && !plan.steps.includes(task.content)).map((task) => task.content) : [];
    if (carried.length) plan.steps = [...carried, ...plan.steps];
    plan.tasks = tasks;
    session.data.plan = plan;
    session.updateTodos(tasks.map((t) => ({ ...t })));
  }
  session.writePlanMarkdown(plan);
  session.data.plan = plan;
  session.save();
  session.emit('plan-updated', { plan });
  const warnNote = plan.warning ? ` Warning: ${plan.warning}` : '';
  const out = `Plan saved to implementation_plan.md (${plan.steps.length} steps${plan.files.length ? `, ${plan.files.length} files` : ''}).${warnNote} It will stay pinned in your context.`;
  meta.summary = plan.goal.slice(0, 60); meta.status = 'done'; meta.output = out;
  session.emit('tool-start', { id: u.id, name: 'save_plan', input: u.input, summary: meta.summary });
  session.emit('tool-end', { id: u.id, ok: true, output: out });
  return { type: 'tool_result', tool_use_id: u.id, content: out };
}

async function installBit(session, { u, meta, fail }) {
  meta.summary = 'Install Bit'; session.emit('tool-start', { id: u.id, name: 'install_bit', input: u.input, summary: meta.summary });
  if (readOnlyMode(session)) {
    return fail('Read-only / Spec-First mode blocks installing Bit.');
  }
  const r = await session.askPermission(
    u,
    { kind: 'install_bit', summary: 'Install Bit Manager (src/bit/ + bit.config.json)' },
    false,
    'Installs Bit Manager files into this project; requires explicit user approval'
  );
  if (r.decision === 'deny') {
    meta.status = 'denied';
    const msg = `The user denied installing Bit.${r.feedback ? ` Their instructions: ${r.feedback}` : ''}`;
    meta.output = msg;
    session.emit('tool-end', { id: u.id, ok: false, denied: true, output: msg });
    return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: msg };
  }
  session.emit('tool-running', { id: u.id });
  try {
    const profile = ctxEngine.projectProfile(session.data.projectDir);
    const testCommand = u.input?.testCommand || profile.verify?.[0];
    const logFiles = Array.isArray(u.input?.logFiles) ? u.input.logFiles.map(String) : [];
    const res = require('../bit/installer').installBitIntoProject(session.data.projectDir, {
      approved: true,
      testCommand,
      logFiles,
    });
    return done(session, u, meta, `Installed Bit in ${res.bitDir} (${res.createdConfig ? 'created bit.config.json' : 'kept existing bit.config.json'}).`);
  } catch (e) {
    return fail(`Could not install Bit: ${e.message}`);
  }
}

function recordDecision(session, { u, meta, fail }) {
  meta.summary = `Record Decision: ${u.input?.title || ''}`;
  session.emit('tool-start', { id: u.id, name: 'record_decision', input: u.input, summary: meta.summary });
  try {
    const adr = decisionLedger.recordDecision(session.data.projectDir, {
      title: String(u.input?.title || ''),
      context: String(u.input?.context || ''),
      chosen: String(u.input?.chosen || ''),
      rejected: Array.isArray(u.input?.rejected) ? u.input.rejected.map(String) : [],
      reasoning: String(u.input?.reasoning || ''),
      affectedFiles: Array.isArray(u.input?.affectedFiles) ? u.input.affectedFiles.map(String) : [],
      supersedes: u.input?.supersedes ? String(u.input.supersedes) : undefined,
    });
    return done(session, u, meta, `Recorded decision ${adr.id}: "${adr.title}" in .drops/decisions.jsonl.`);
  } catch (e) {
    return fail(`Could not record decision: ${e.message}`);
  }
}

function generateWiki(session, { u, meta, fail }) {
  meta.summary = 'Codebase Wiki'; session.emit('tool-start', { id: u.id, name: 'generate_wiki', input: u.input, summary: meta.summary });
  if (readOnlyMode(session)) {
    return fail('Read-only / Spec-First mode blocks writing ARCHITECTURE.md.');
  }
  try {
    const extraRoots = session.settings()?.extraRootsByProject?.[session.data.projectDir] || [];
    const res = require('./wiki').generateCodebaseWiki(session.data.projectDir, { extraRoots });
    const out = `Generated ${res.path} (${res.filesScanned} files scanned, ${res.hubCount} dependency hubs).`;
    return done(session, u, meta, out, { diff: { path: res.path, isNew: true, added: 1, removed: 0, hunks: [] } });
  } catch (e) {
    return done(session, u, meta, `Wiki generation failed: ${e.message}`, { ok: false });
  }
}

/** Plans verify_build's stages and asks for approval. Returns { stages } or { failed }. */
async function approveVerification(session, { u, meta, run, fail }, runs) {
  const mode = session.data.mode;
  if (readOnlyMode(session)) return { failed: fail('Read-only / Spec-First mode blocks running project build scripts.') };
  const verifyMod = require('./verify');
  let stages;
  try {
    stages = verifyMod.planVerification(session.data.projectDir, { stages: u.input?.stages, files: [...run.editedFiles, ...(u.input?.files || [])] });
  } catch (e) { return { failed: fail(`Could not plan verification: ${e.message}`) }; }
  if (!stages.length) return { failed: fail('No requested verification scripts found.') };
  const unavailable = u.input?.stages?.filter((name) => !stages.some((stage) => stage.name === name));
  if (unavailable?.length) return { failed: fail(`Requested checks are unavailable: ${unavailable.join(', ')}.`) };
  const exactCmds = stages.map(({ command, scope, scriptBodies }) =>
    command + ' (in ' + scope + ')' + (scriptBodies?.length ? '\n  ' + scriptBodies.join('\n  ') : '')).join('\n');
  const sandbox = session.procs.sandbox;
  if (requiresSandbox(mode) && !(sandbox instanceof shell.Sandbox)) return { failed: fail('The selected permission profile requires Docker.') };
  const rules = session.commandRules();
  const denied = stages.find(({ command, scriptBodies }) => [command, ...(scriptBodies || [])].some((text) => shell.matchRule(rules.deny, text, { anySegment: true })));
  if (denied) return { failed: fail(`Verification command blocked by your deny rules: ${denied.command}`) };
  const autoCheck = mode === 'auto-review' && sandbox instanceof shell.Sandbox && !sandbox.network
    && stages.every(({ command }) => sandboxCheck.test(command));
  const permKey = 'verify:' + require('crypto').createHash('sha256').update(JSON.stringify([stages, runs])).digest('hex');
  if (session.data.scheduleId && !session.alwaysAllow.has(permKey)) return { failed: fail('Scheduled runs cannot execute unapproved project verification scripts.') };
  if (mode !== 'yolo' && !autoCheck && !session.alwaysAllow.has(permKey)) {
    meta.status = 'waiting';
    const r = await session.askPermission(u, { kind: 'shell', summary: `Run project verification: ${exactCmds}${runs > 1 ? ` (${runs} iterations)` : ''}` }, false);
    if (r.decision === 'deny') return { failed: fail('The user denied running build verification.') };
    if (r.decision === 'always') session.alwaysAllow.add(permKey);
    session.emit('tool-running', { id: u.id });
  }
  return { stages };
}

async function verifyBuild(session, call) {
  const { u, meta, ctx, run, fail } = call;
  const runs = Math.max(1, Math.min(5, Number(u.input?.runs) || 1));
  meta.summary = runs > 1 ? `verify (${runs}x)` : 'verify build';
  session.emit('tool-start', { id: u.id, name: 'verify_build', input: u.input, summary: meta.summary });
  const { stages, failed } = await approveVerification(session, call, runs);
  if (failed) return failed;
  const verifyMod = require('./verify');
  try {
    const generation = run.cross?.gen;
    const before = run.fingerprint?.();
    const settings = session.settings();
    const stampCompletion = run.edited && session.data.mode === 'yolo' && !u.input?.stages?.length && !run.nudges
      && settings.completionAudit === undefined && settings.crossModelGate !== true
      && stages.some((stage) => stage.name === 'test');
    const completionBefore = stampCompletion ? (before || sourceFingerprint(session.data.projectDir)) : null;
    const res = await verifyMod.runBuildVerification(session.data.projectDir, { runs, plan: stages, sandbox: session.procs.sandbox, hostSandbox: session.procs.hostSandbox, signal: ctx.signal });
    if (generation !== run.cross?.gen) return fail('Project files changed during verification. Re-run the checks on the combined edits.');
    const lines = [];
    for (const stage of res.stages || []) {
      const { scope, name, command, lastFailure, passed, failed: failedRuns } = stage;
      const label = scope === '.' ? name : `${scope}: ${name}`;
      lines.push(`${failedRuns ? 'FAIL' : 'PASS'} ${label} (${passed}/${runs} passed)`);
      if (lastFailure) {
        const cwd = path.join(session.data.projectDir, scope);
        lines.push(lastFailure + session.debugFailure(run, command, lastFailure, cwd));
      }
      const recheck = recordVerification(session.data, run, { command, scope, passed: failedRuns === 0, output: lastFailure, toolId: u.id });
      if (recheck) lines.push(recheck);
    }
    session.publishVerification();
    if (run.fingerprint && res.ok) {
      run.verificationFingerprint = before && before === run.fingerprint() ? before : null;
    }
    if (completionBefore && res.ok && !res.flaky?.length
      && res.stages.some((stage) => stage.name === 'test' && stage.passed > 0 && stage.failed === 0)
      && completionBefore === (run.verificationFingerprint || sourceFingerprint(session.data.projectDir))) {
      run.completionTestFingerprint = completionBefore;
    }
    if (res.ok && run.lastVerify === 'pass' && run.milestoneDirty) await session.maybeMilestoneCommit(run, 'verify build');
    if (res.flaky?.length) lines.push(`Flaky stages detected: ${res.flaky.join(', ')}`);
    return done(session, u, meta, lines.join('\n') || res.error || 'Verification complete.', { ok: !!res.ok });
  } catch (e) {
    return done(session, u, meta, `Verification failed: ${e.message}`, { ok: false });
  }
}

/** Tools answered before the turn's starting Git checkpoint is taken. */
const EARLY_TOOL_HANDLERS = Object.assign(Object.create(null), {
  search_tools: searchTools,
  read_tool_output: readToolOutput,
});

/** One handler per tool name; the order of the old if-chain no longer matters since names are unique. */
const TOOL_HANDLERS = Object.assign(Object.create(null), {
  task: (s, { u, meta, opts, ctx, run }) => (u.input.mode === 'edit' ? s.runWorker(u, meta, opts, ctx, run) : s.runTask(u, meta, opts)),
  web_search: (s, { u, meta, opts, ctx }) => s.runWebSearch(u, meta, opts, ctx.signal),
  ask_user: (s, { u, meta }) => s.runAskUser(u, meta),
  swarm: (s, { u, meta }) => s.runSwarm(u, meta),
  run_workflow: (s, { u, meta, opts, ctx, run }) => s.runWorkflow(u, meta, opts, ctx, run),
  generate_image: (s, { u, meta, ctx }) => s.runGenerateImage(u, meta, ctx),
  wrap_up: (s, { u, meta, run }) => s.runWrapUp(u, meta, run),
  mark_chapter: markChapter,
  other_chats: otherChats,
  watch_work: watchWork,
  user_terminal: userTerminal,
  drops_settings: ownSettings,
  show_visual: (s, call) => require('./visual').showVisual(s, call),
  show_files: (s, call) => require('./show-files').showFiles(s, call),
  find_breaking_change: (s, { u, meta, ctx }) => s.runFindBreak(u, meta, ctx),
  app: (s, { u, meta, ctx, run }) => s.runApp(u, meta, ctx, run),
  computer: (s, { u, meta, ctx, run }) => s.runComputer(u, meta, ctx, run),
  skill: (s, { u, meta, opts, ctx }) => (u.input.find || u.input.install ? s.runFindSkill(u, meta, opts, ctx.signal) : s.runSkill(u, meta, opts?.model)),
  schedule: (s, { u, meta, opts }) => s.runSchedule(u, meta, opts),
  audit,
  ship_check: shipCheck,
  save_plan: savePlan,
  impact,
  install_bit: installBit,
  record_decision: recordDecision,
  generate_wiki: generateWiki,
  verify_build: verifyBuild,
  code_search: codeSearch,
  find_references: findReferences,
  type_check: typeCheck,
  lsp_query: lspQuery,
  check_requirement: (s, { u, meta, ctx, run }) => s.runCheckRequirement(u, meta, ctx, run),
});

/** Runs one tool call after its tool card exists (runOneInner). */
async function dispatchTool(session, call) {
  const { u, meta, ctx, run, fail } = call;
  const refusal = preflight(session, call);
  if (refusal) return refusal;
  // Plan first: the first change of a multi-part request waits for a todo_write plan, whichever tool makes it.
  const planFirst = require('./harness-discipline').planGate(session, run, u.name, u.input);
  if (planFirst) { session.emit('tool-start', { id: u.id, name: u.name, input: u.input, summary: u.input?.path || u.input?.description || '' }); return fail(planFirst); }
  if (MCP_RESOURCE_TOOLS.has(u.name)) return session.runMcpResource(u, meta, ctx, run, fail);
  const early = EARLY_TOOL_HANDLERS[u.name];
  if (early) return early(session, call);
  if (!tools.READ_ONLY.has(u.name) || u.name === 'ship_check' || (u.name === 'task' && u.input.mode === 'edit')) {
    await ctx.startShellCheckpoint?.();
    ctx.signal.throwIfAborted();
  }
  const handler = TOOL_HANDLERS[u.name];
  if (handler) return handler(session, call);
  if (u.name.startsWith('mcp__')) return session.runMcp(u, meta, ctx, run, fail, call.opts);
  return runPreparedTool(session, call);
}

module.exports = {
  MCP_RESOURCE_TOOLS, HOSTED_REVIEW_TOOLS, BIT_REPAIR_TOOLS, EARLY_TOOL_HANDLERS, TOOL_HANDLERS,
  loadMcpSchema, toolFailure, preflight, dispatchTool,
};
