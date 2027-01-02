// The generic tool path (file edits, shell, browser, fetch, reads…): tools.prepare() describes the
// action, the permission gate decides whether it may run, and the result updates the run's guard
// state (edited files, verification, diagnostics, UI checks). Extracted from AgentSession.runOneInner().
// `call` is { u, meta, ctx, opts, run, fail } as built by agent-tool-dispatch.js.
const fs = require('fs');
const path = require('path');
const brand = require('./brand');
const tools = require('./tools');
const guards = require('./guards');
const discipline = require('./harness-discipline');
const { verdict } = require('./check-verdict');
const { bytesOf } = require('./checkpoint');
const testGuard = require('./test-guard');
const { testTrick, advice: trickAdvice } = require('./test-trick');

const REMOVES = /\b(?:rm|rmdir|rd|del|erase|ri|remove-item|unlink(?:Sync)?|rmSync|rimraf)\b/i;
const shell = require('./shell');
const lessons = require('./lessons');
const contracts = require('./contracts');
const preview = require('./preview');
const { recordVerification, settleDeletedScripts, brokenOneLiner } = require('./agent-evidence');
const { isPlanMode, isReviewMode, requiresSandbox, isCodeAutoMode, sandboxCheck } = require('./agent-modes');

/** The problem a page showed, if it is this work's to fix: an error on someone else's site that was only looked at is not. */
function pageProblem(res, run) {
  if (!res || typeof res !== 'object' || !res.uiIssue) return null;
  let host = '';
  try { host = new URL(res.url).hostname; } catch { /* unknown: keep the problem */ }
  const ours = !host || /^(?:localhost|.*\.localhost|127(?:\.\d+){3}|\[::1\])$/.test(host);
  return ours || run.edited ? res.uiIssue : null;
}

// Keep explicitly captioned screenshots available to the UI even after the model's image context is trimmed.
function keepNamedScreenshot(input, meta, images, run) {
  const label = String(input?.label || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const image = images?.[0];
  const data = image?.source?.data;
  if (input?.action !== 'screenshot' || !label || typeof data !== 'string' || !data || data.length > 7_000_000 || (run.namedScreenshots || 0) >= 12) return '';
  run.namedScreenshots = (run.namedScreenshots || 0) + 1;
  const comparisonId = String(input?.comparison_id || '').trim().slice(0, 80);
  meta.screenshot = { ...image, label, comparisonId };
  (run.screenshotLabels ||= []).push({ label, comparisonId });
  return label;
}

/** How risky a prepared action is: dangerous actions always ask, and auto modes refuse them. */
function assessRisk(session, u, prep, cmd) {
  let risk = prep.kind === 'shell' ? shell.assessCommand(cmd, session.data.projectDir, { sandbox: Boolean(session.procs.sandbox) }) : { dangerous: false };
  if (prep.kind === 'shell' && session.data.isBackground && /\bgit(?:\.exe)?\b[^\n]*(?:\b|-)(reset|checkout|clean|rebase|merge|cherry-pick|push|commit|restore|add|rm|mv|stash|worktree|branch\s+-[dD]|pull|fetch|apply)\b/i.test(cmd)) {
    risk = { dangerous: true, reason: 'Mutating git operation from a background session sharing the working tree.' };
  }
  if (prep.kind === 'edit' && u.name !== 'remember' && (prep.files || [prep.summary]).some((f) => tools.isSensitiveFile(f))) {
    risk = { dangerous: true, reason: 'Modifies a sensitive configuration, credential, or git hook file.' };
  }
  if (prep.kind === 'shell' && !risk.dangerous) {
    if (/(?:Get-ChildItem|gci|dir|ls|Select-String)\s+["']?(?:[A-Za-z]:\\(?:Users)?|\$env:(?:USERPROFILE|LOCALAPPDATA|APPDATA))["']?\s+.*(?:-Recurse|\/s\b)|find\s+\/\s+/i.test(cmd)) {
      risk = { dangerous: true, reason: 'Runs a full-drive or user-profile recursive search (may take several minutes).' };
    } else if (/(?:Chrome|Edge|BraveSoftware|Opera|Firefox).*?(?:User Data|Profiles|History|Login Data|Cookies)|(?:AppData|LOCALAPPDATA|APPDATA).*(?:History|Bookmarks|Web Data|Login Data)/i.test(cmd)) {
      risk = { dangerous: true, reason: 'Accesses personal browser history, cookies, or profile data.' };
    }
  }
  return risk;
}

/** Whether the user must approve this action in the current mode. */
function needsApproval(session, u, prep, { mode, cmd, dangerous, autoCheck, allowHit, isFetch }) {
  if (dangerous) return true;
  if (autoCheck) return false;
  if (mode === 'yolo') return false;
  if (isFetch) return !session.alwaysAllow.has(prep.permKey) && (isReviewMode(mode) || mode !== 'yolo');
  if (isReviewMode(mode)) return false;
  if (u.name === 'todo_write') return false;
  if (prep.kind === 'edit') return !isCodeAutoMode(mode) && !session.alwaysAllow.has('edit');
  return !allowHit && !session.alwaysAllow.has('shell') && !((u.name === 'shell' || u.name === 'powershell') && tools.isSafeCommand(cmd));
}

/** "Always allow commands like this": remembered for the session and saved to Settings. */
function rememberAllowPrefix(session, cmd) {
  const pat = shell.prefixPatternFor(cmd);
  if (!pat || session.sessionAllowPrefixes.includes(pat)) return;
  session.sessionAllowPrefixes.push(pat);
  if (process.env.NODE_TEST_CONTEXT) return;
  try {
    const store = require('./store');
    const cur = String(session.settings().allowCommands || '').trim();
    const lines = shell.parseRules(cur);
    if (!lines.includes(pat)) store.setSettings({ allowCommands: cur ? `${cur}\n${pat}` : pat }, {}, { internal: true });
  } catch { /* best effort */ }
}

function canAskInteractiveUser(session, call) {
  if (!session || session.data?.scheduleId || session.data?.isBackground) return false;
  if (session.deps?.noChat) return false;
  if (typeof session.deps?.send !== 'function') return false;
  if (call?.run?.isSubagent || String(call?.u?.id || '').includes('~')) return false;
  return true;
}

/** Shared one-time approval prompt for browser upload and download transfers. */
async function askInteractiveTransferApproval(session, call, prep, { summary, reason, permKey, dangerous = false, denyNoun = 'transfer', isNew = undefined }) {
  const { u, meta } = call;
  if (!canAskInteractiveUser(session, call)) {
    throw new Error(`Browser ${denyNoun} requires interactive user approval and is refused in headless, background, scheduled, or sub-agent runs.`);
  }
  const mode = session.data?.mode;
  if (isPlanMode(mode) || isReviewMode(mode)) {
    throw new Error(`[${isPlanMode(mode) ? 'plan' : 'review'} mode] Browser ${denyNoun} is not allowed in read-only mode.`);
  }
  const transferPrep = {
    ...prep,
    askEveryTime: true,
    noAlways: true,
    dangerous: !!dangerous,
    summary,
    reason,
    permKey,
    ...(isNew !== undefined ? { preview: { ...(prep.preview || {}), isNew } } : {}),
  };
  meta.status = 'waiting';
  const r = await session.askPermission(u, transferPrep, !!dangerous, reason);
  if (r.decision === 'deny') {
    meta.status = 'denied';
    const msg = `The user denied this ${denyNoun}.${r.feedback ? ` Their instructions: ${r.feedback}` : ' Do not retry it; adjust your approach or ask.'}`;
    throw Object.assign(new Error(msg), { denied: true });
  }
  meta.status = 'running';
  session.emit('tool-running', { id: u.id });
  return true;
}

/** Asks the user; returns a denial result, or null when approved. */
async function requestApproval(session, { u, meta }, prep, { dangerous, risk, cmd, exactKey }) {
  meta.status = 'waiting';
  const r = await session.askPermission(u, prep, dangerous, risk.reason);
  if (r.decision === 'deny') {
    meta.status = 'denied';
    const msg = `The user denied this ${prep.kind === 'edit' ? 'change' : 'command'}.${r.feedback ? ` Their instructions: ${r.feedback}` : ' Do not retry it; adjust your approach or ask.'}`;
    meta.output = msg;
    session.emit('tool-end', { id: u.id, ok: false, denied: true, output: msg });
    return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: msg };
  }
  if (exactKey) session.approvedCommands.add(exactKey);
  if (r.decision === 'always' && !prep.noAlways && !dangerous) session.alwaysAllow.add(prep.permKey || prep.kind);
  else if (r.decision === 'always-prefix' && prep.kind === 'shell' && !dangerous) rememberAllowPrefix(session, cmd);
  meta.status = 'running';
  session.emit('tool-running', { id: u.id });
  return null;
}

/** The permission gate for a non-read action. Returns a refusal result, or null when it may run. */
async function authorize(session, call, prep) {
  const { u, fail } = call;
  const mode = session.data.mode;
  const isFetch = prep.kind === 'fetch';
  if (isPlanMode(mode) && !isFetch) return fail('Plan mode is on: changes and commands are not allowed. Present your plan instead.');
  if (session.isSpecLocked() && !isFetch) {
    return fail('Spec-First workflow is active: call `save_plan` and get user approval before modifying files or running state-changing commands.');
  }
  const cmd = u.input.command || '';
  const risk = assessRisk(session, u, prep, cmd);
  if ((prep.isUpload || prep.isDownload) && (isPlanMode(mode) || isReviewMode(mode))) {
    const noun = prep.isDownload ? 'Saving downloaded files' : 'File upload';
    return fail(`[${isPlanMode(mode) ? 'plan' : 'review'} mode] ${noun} is not allowed in read-only mode.`);
  }
  if (prep.isDownload) {
    if (!canAskInteractiveUser(session, call)) {
      return fail('Saving a downloaded file requires interactive user approval and is refused in headless, background, scheduled, or sub-agent runs.', true, true);
    }
    if (!prep.needsHostApproval) return null;
    // Host check for download {url} uses the same approval rule and permKey as "open" (never askEveryTime here).
    const askHost = needsApproval(session, u, { ...prep, askEveryTime: false }, { mode, cmd, dangerous: false, autoCheck: false, allowHit: false, isFetch });
    if (!askHost) return null;
    return requestApproval(session, call, { ...prep, noAlways: false }, { dangerous: false, risk: { dangerous: false, reason: '' }, cmd, exactKey: '' });
  }
  if (isReviewMode(mode) && !isFetch) {
    if (prep.kind === 'edit') return fail('[review mode] Blocked ' + u.name + ' — review mode is read-only.');
    if (prep.kind !== 'shell' || risk.dangerous || !tools.isSafeCommand(cmd) || /^\s*git\s+(?:diff|show|log)\b/i.test(cmd)) {
      return fail('[review mode] Blocked state-changing or unverified command. Use project inspection tools instead.');
    }
  }
  // User rules from Settings → Safety: deny always blocks; allow skips the prompt (never for dangerous commands).
  const rules = prep.kind === 'shell' ? session.commandRules() : null;
  const denyHit = rules && shell.matchRule(rules.deny, cmd, { anySegment: true });
  if (denyHit) return fail(`Blocked by your deny rule "${denyHit}" (Settings → Safety). Do not run it; find another way or ask the user.`, true);
  const allowHit = rules && !risk.dangerous && shell.matchRule(rules.allow, cmd);
  const dangerous = risk.dangerous || !!prep.dangerous;
  const sandbox = session.procs.sandbox;
  const autoCheck = mode === 'auto-review' && u.name === 'shell' && prep.kind === 'shell'
    && sandbox instanceof shell.Sandbox && !sandbox.network && sandboxCheck.test(cmd.trim()) && !dangerous;
  if (requiresSandbox(mode) && prep.kind === 'shell' && !(sandbox instanceof shell.Sandbox)) {
    return fail('The selected permission profile requires Docker. Command blocked.');
  }
  if (prep.askEveryTime && !canAskInteractiveUser(session, call)) {
    return fail('File upload outside localhost requires interactive user approval and is refused in headless, background, scheduled, or sub-agent runs.', true, true);
  }
  if (dangerous && !prep.askEveryTime && (mode === 'auto-review' || mode === 'yolo')) {
    const profile = mode === 'auto-review' ? 'Auto review declined this action.' : 'Full auto blocked this action.';
    const reason = risk.reason || 'This operation requires authorization.';
    const result = fail(`${profile} ${reason} The action did not run.`, true, true);
    return { ...result, content: `${result.content} Explain the blocker briefly. Do not suggest that the user run the blocked command or bypass approval. Only this command was stopped, by a rule of this mode: other commands still run, so do not tell the user that you cannot reach this computer.${prep.kind === 'shell' && REMOVES.test(cmd) ? ' To remove a file, or a folder you made in this task, call delete_file on it: it can be undone, so it is allowed. The same for a file or folder outside the project when the user asked for it: call delete_file with its full path, and it goes to the Recycle Bin.' : ''}` };
  }
  if (autoCheck) {
    try { await sandbox.ensure(); } catch (error) { return fail(`Docker verification failed: ${error.message}`); }
    session.emit('notice', { internal: true, message: 'Auto review approved a verification command inside Docker.' });
  }
  let ask = prep.askEveryTime || needsApproval(session, u, prep, { mode, cmd, dangerous, autoCheck, allowHit, isFetch });
  const exactKey = prep.kind === 'shell' ? String(cmd).trim() : '';
  if (ask && !dangerous && !prep.askEveryTime && exactKey && session.approvedCommands.has(exactKey)) ask = false;
  if (!ask) return null;
  return requestApproval(session, call, prep, { dangerous, risk: risk.reason ? risk : { dangerous, reason: prep.reason || '' }, cmd, exactKey });
}

const editedPathsOf = (u, prep) => (Array.isArray(prep.files) && prep.files.length ? prep.files : [u.input.path || u.input.to || u.input.file].filter(Boolean));

/** Before an edit: type-check baselines and the live preview's "writing" state. */
async function beforeEdit(session, { u, ctx, run }, prep) {
  const paths = prep.files?.length ? prep.files : [u.input.path || u.input.from, u.input.to].filter(Boolean);
  for (const target of paths) {
    ctx.signal?.throwIfAborted();
    await session.captureTsBaseline(run, target, ctx.signal);
  }
  ctx.signal?.throwIfAborted();
  if (!process.env.DROPS_NO_AUTO_PREVIEW) {
    const ep = String(u.input?.path || '').replace(/\\/g, '/');
    if (preview.isHtml(ep) || preview.isStyleFile(ep)) {
      session.emit('preview-status', { state: 'writing', file: ep, at: Date.now() });
    }
  }
}

/** A per-action checkpoint of every file an edit touches. Returns the first checkpoint id. */
function recordActionCheckpoint(session, u, prep) {
  let actionCheckpointId = '';
  try {
    for (const cpRel of editedPathsOf(u, prep)) {
      const cpAbs = tools.resolveInRoot(session.data.projectDir, cpRel);
      const cp = require('./checkpoint').recordCheckpoint(session.data.id, {
        projectDir: session.data.projectDir,
        turnIndex: Math.max(0, (session.data.turns?.length || 1) - 1),
        toolId: u.id,
        toolName: u.name,
        filePath: cpAbs,
      });
      if (cp?.id && !actionCheckpointId) actionCheckpointId = cp.id;
    }
  } catch { /* best-effort per-action checkpoint */ }
  return actionCheckpointId;
}

function recordToolMetrics(run, name, elapsedMs, isError, input) {
  run.toolMetrics = run.toolMetrics || { calls: 0, errors: 0, totalMs: 0, byTool: {} };
  run.toolMetrics.calls++;
  run.toolMetrics.totalMs += elapsedMs;
  if (isError) run.toolMetrics.errors++;
  const tm = (run.toolMetrics.byTool[name] ||= { calls: 0, errors: 0, totalMs: 0 });
  tm.calls++; tm.totalMs += elapsedMs; if (isError) tm.errors++;
  // Plan follow-up: work done, so a plan step ticked afterwards has something behind it.
  discipline.noteWork(run, name, isError, input);
}

/** After a successful edit: the after-edit hook, project contracts and Never-Again regressions. */
async function afterEditChecks(session, { u, ctx, run }, prep) {
  let text = '';
  try { text += await session.runEditHook(prep.summary, ctx.signal); } catch (e) { text += `\n[after-edit hook] failed: ${e.message}`; }
  try {
    const cPaths = editedPathsOf(u, prep);
    const cRes = contracts.verifyFiles(session.data.projectDir, cPaths);
    if (cRes.violations.length) {
      text += contracts.formatViolations(cRes);
      session._turnHadContractOrToolError = true;
    }
    const regressions = require('./never-again').verifyFiles(session.data.projectDir, cPaths);
    if (regressions.length) {
      text += '\n[Never-Again] ' + regressions.join('\n');
      session._turnHadContractOrToolError = true;
    }
    for (const file of cPaths) {
      const abs = tools.resolveInRoot(session.data.projectDir, file), tricks = (run.testTricks ||= new Map()), before = session.data.turns?.at(-1)?.files?.[abs];
      const how = testTrick(file, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '', before == null ? '' : String(bytesOf(before)));
      if (!how) tricks.delete(fileKey(file));
      else { tricks.set(fileKey(file), how); text += trickAdvice(file, how); }
    }
  } catch { /* best-effort */ }
  return text;
}

/** A failed action: actionable error text, recovery advice, and escalation after repeated errors. */
function onToolError(session, { u, opts, run }, text) {
  text = guards.formatActionableToolError(u.name, u.input, text);
  const advice = run.guard.recoveryAdvice?.(guards.failureKey(u.name, u.input), text, session.data.projectDir);
  if (advice) text += `\n\n${advice}`;
  run.errStreak = (run.errStreak || 0) + 1;
  if (run.errStreak >= 4 || run.guard.shouldEscalate?.()) {
    session._turnHadContractOrToolError = true;
    run.errStreak = 0;
    const prevModel = opts.model;
    run.escalate?.('it hit repeated tool errors');
    if (opts.model === prevModel && run.guard.shouldStopSafely?.()) {
      text += '\n\n[DROPs stop-safe guard] Repeated identical failures exceeded safe retry bounds without measurable progress. Stop editing blindly and report the exact unresolved root cause clearly.';
    }
  }
  return text;
}

const fileKey = (k) => String(k).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();

/**
 * Deleting a scratch file this same run created (a temp QA harness) puts the project back as it was: it must
 * not demand a fresh verification, or "verify → clean up → verify again" loops.
 */
function scratchDeleted(run, keys) {
  for (const k of keys) {
    run.createdFiles.delete(fileKey(k));
    for (const e of [...run.editedFiles]) if (fileKey(e) === fileKey(k)) run.editedFiles.delete(e);
  }
  if (run.createdFiles.size) return;
  const snap = run.scratchSnap;
  run.scratchSnap = null;
  if (!snap || snap.real) return;
  // A check that passed while the scratch file was there (often that file itself) still counts.
  if (!run.verifiedAfterEdit) { run.verifiedAfterEdit = snap.verifiedAfterEdit; run.lastVerify = snap.lastVerify; }
  run.ranBehaviorCheck = run.ranBehaviorCheck || snap.ranBehaviorCheck;
  run.uiDirty = run.uiDirty && snap.uiDirty;
  if (!run.editedFiles.size) run.edited = snap.edited;
}

/** A command can delete scratch files as well ("Remove-Item repro.js"): they are no longer changes of this run. */
function forgetDeletedScratch(session, run) {
  if (!run.createdFiles?.size) return;
  const gone = [...run.createdFiles].filter((k) => !fs.existsSync(path.resolve(session.data.projectDir, k)));
  if (gone.length) scratchDeleted(run, gone);
  settleDeletedScripts(session.data, run);
}

/** An edit marks the run as needing verification again; deleting a scratch file it created undoes that. */
function trackEdit(session, { u, run }, prep, editedPaths, isError, text) {
  const keys = editedPaths.length ? editedPaths : [brand.memoryFile(session.data.projectDir)];
  run.createdFiles ||= new Set();
  // A Word, Excel or PDF file is finished work, not code: it leaves no test to run and no page to open.
  if (keys.every(require('./documents').isDocument)) {
    if (!isError) { run.edited = true; for (const k of keys) run.editedFiles.add(k); }
    return;
  }
  if (u.name === 'delete_file' && !isError && (prep.madeHere || keys.every((k) => run.createdFiles.has(fileKey(k))))) {
    for (const k of keys) (run.removedOwn ||= new Set()).add(k);
    scratchDeleted(run, keys);
    settleDeletedScripts(session.data, run);
  } else {
    const isNewFile = !isError && u.name === 'write_file' && !!prep.preview?.isNew;
    if (isNewFile) {
      if (!run.createdFiles.size) run.scratchSnap = { verifiedAfterEdit: run.verifiedAfterEdit, lastVerify: run.lastVerify, uiDirty: !!run.uiDirty, edited: !!run.edited, ranBehaviorCheck: !!run.ranBehaviorCheck, real: false };
      for (const k of keys) { run.createdFiles.add(fileKey(k)); (run.scratchFiles ||= new Set()).add(fileKey(k)); }
    } else if (run.scratchSnap) run.scratchSnap.real = true;
    run.edited = true; run.milestoneDirty = true; run.verifiedAfterEdit = false; run.lastVerify = null; run.failNudged = false; run.ranBehaviorCheck = false; run.lookedInBrowser = false; run.played = false;
    if (keys.some((k) => !/\.(?:css|svg|md|txt)$/i.test(k))) run.pageUsed = false; // the page's behaviour may have changed
    for (const k of keys) {
      run.editedFiles.add(k);
      // In a plain static site the page's behaviour lives in its .js files (a game's chess.js), so changing them
      // changes the UI too and the page must be looked at, not only syntax-checked.
      if (guards.isUiFile(k) || (/\.m?js$/i.test(k) && session.isStaticSite?.())) { run.uiDirty = true; run.phoneDue = true; run.pageLook = null; }
    }
  }
  if (run.cross) run.cross.gen++;
  const diagKey = keys[0];
  if (/Diagnostics: (SYNTAX ERROR|TYPE ERRORS|INVALID JSON)/.test(text)) run.diagErrors.set(diagKey, text.slice(text.indexOf('Diagnostics:')));
  else {
    for (const k of keys) run.diagErrors.delete(k);
    if (/Diagnostics: type check passed \(tsc\)/.test(text)) {
      for (const [dk, dv] of run.diagErrors.entries()) {
        if (/TYPE ERRORS \(tsc\)/.test(dv)) run.diagErrors.delete(dk);
      }
    }
  }
}

/** A page without what follows ? or #; empty when the address is none. */
function pageOf(url) {
  try { const u = new URL(url); return u.origin + u.pathname; } catch { return ''; }
}

/** Browser steps: looking at the app counts as the UI check; what it showed stays open until fixed. */
async function trackBrowser(session, { u, run, ctx }, res, isError, text) {
  // Looking at the app in the browser after the last page change counts as the UI check.
  if (!isError && !/Could not open/.test(text)) {
    run.uiDirty = false;
    if (u.input.action !== 'close') { run.ranBehaviorCheck = true; run.lookedInBrowser = true; }
  }
  // What the browser showed is evidence: the latest problem stays open until a later step (or a
  // fix and a fresh look) shows the page working.
  // The live browser pane: a picture of the page after each browser step (UI only, not for the model).
  if (!isError && u.input.action === 'open' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\b/i.test(u.input.url || '')) {
    session._devServerUrl = u.input.url;
  }
  if (u.input.action !== 'close') await session.emitFrame(session.data.projectDir, u.input.action);
  if (!isError) require('./scene-eye').noteScene(run, u, res);
  let issue = pageProblem(res, run);
  if (issue && run.edited && await require('./old-page').deadBefore(session, run, issue, ctx?.signal)) issue = null; // as before this request
  const loads = ['open', 'reload'].includes(u.input.action), page = loads ? pageOf(res?.url || u.input.url) : '';
  if (issue) { run.uiIssue = issue; run.issueOnLoad = page ? { page, gen: run.cross?.gen } : null; }
  // Only a click or Enter that worked clears it; re-opening a page proves nothing. But a fault that came with the page
  // itself is gone when that page comes without it after a change.
  else if (!isError && page && run.uiIssue && run.issueOnLoad?.page === page && run.issueOnLoad.gen !== run.cross?.gen) run.uiIssue = null;
  else if (!isError && !res?.still && ['click', 'double_click', 'press'].includes(u.input.action)) run.uiIssue = null;
  // A plain site has no tests or build: using the page and seeing it work is its real check.
  const played = u.input.action === 'play' && require('./browser-play').acts(u.input.steps); // only reading is not using
  if (!isError && (played || ['click', 'double_click', 'press', 'fill'].includes(u.input.action))) run.pageUsed = true;
  if (!isError && !issue && played) { run.played = true; run.uiIssue = null; } // the whole path ran
  if (run.edited && run.pageUsed && !run.uiDirty && !run.uiIssue && !run.diagErrors?.size && session.isStaticSite?.()
    && !session.settings?.().requireVerification && [...run.editedFiles].every((f) => /\.(?:html?|css|m?js|json|svg|md|txt)$/i.test(f))) run.verifiedAfterEdit = true;
}

/** A verification command's outcome is recorded unless project files changed while it ran. */
async function recordShellVerification(session, { u, ctx, run }, { generation, beforeVerification, isError, outcome, empty }, text) {
  if (generation !== run.cross?.gen) {
    return text + '\n[DROPs] Project files changed during the check. Re-run it on the combined edits.';
  }
  if (ctx.signal?.aborted) return text;
  const recheck = recordVerification(session.data, run, { command: u.input.command, passed: outcome.passed, output: text, toolId: u.id, parts: outcome.checks, empty });
  if (outcome.passed && isError) text += `\n[DROPs] ${outcome.counts ? `The tests passed (${outcome.counts.pass})` : 'The checks passed'}; only another part of this command line failed.`;
  // Tests, or a script of its own that runs the code; a build, a linter or a syntax check shows no behaviour.
  if (outcome.passed && /\b(test|vitest|jest|playwright|pytest|cargo\s+test|go\s+test|node\s+(?:--test|-e)|python\s+-c)\b|(?:^|[;&|]\s*)(?:node|python3?|py|ruby|php|bun|tsx)\s+(?!--check|-m\b)[\w./\\-]+\.\w{2,4}\b/im.test(String(u.input.command || ''))) {
    run.ranBehaviorCheck = true;
  }
  session.publishVerification();
  if (recheck) text += `\n${recheck}`;
  if (run.fingerprint && outcome.passed) {
    run.verificationFingerprint = beforeVerification && beforeVerification === run.fingerprint() ? beforeVerification : null;
  }
  if (run.lastVerify === 'pass' && run.milestoneDirty) await session.maybeMilestoneCommit(run, u.input.command);
  return text;
}

/** Runs the prepared action and folds its outcome into the run state. */
async function execute(session, call, prep) {
  const { u, meta, ctx, run } = call;
  if (prep.kind === 'edit' && u.name !== 'remember') await beforeEdit(session, call, prep);
  if (prep.kind === 'shell' && guards.isNonGitRepoCommand(u.input?.command || '', fs.existsSync(path.join(session.data.projectDir, '.git')))) {
    const msg = 'Not a Git repository — inspect files directly with read_file or list_dir instead of running git commands.';
    meta.status = 'error'; meta.output = msg;
    session.emit('tool-end', { id: u.id, ok: false, output: msg });
    return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: msg };
  }
  const toolStartedAt = Date.now();
  let actionCheckpointId = prep.kind === 'edit' && u.name !== 'remember' ? recordActionCheckpoint(session, u, prep) : '';
  const generation = run.cross?.gen;
  let isVerification = prep.kind === 'shell' && guards.isVerificationCommand(u.input.command, run.verify, [...run.editedFiles]);
  const beforeVerification = isVerification ? run.fingerprint?.() : null;
  // Full Auto saves a new picture or data file from a page on this computer itself (the owner's decision, 2026-12-29):
  // the question held a task for 76 minutes while nobody was there. Every other file is still asked.
  const onNeedApproval = prep.isDownload
    ? (info) => (session.data.mode === 'yolo' && info.harmless) || askInteractiveTransferApproval(session, call, prep, {
        summary: info.summary || `Save ${info.fileName} (${info.sizeText}) from ${info.origin} to ${info.destRel}`,
        reason: info.reason || `Saves ${info.fileName} (${info.sizeText}) into the project at ${info.destRel}.`,
        permKey: `browser-download:${info.origin}`,
        dangerous: !!info.dangerous,
        denyNoun: 'file download',
        isNew: info.isNew,
      })
    : prep.isUpload
      ? (realMeta) => {
          const fileSummary = prep.fileSummary || 'file';
          return askInteractiveTransferApproval(session, call, prep, {
            summary: `Upload ${fileSummary} to ${realMeta.siteLabel}`,
            reason: `Uploads ${fileSummary} to ${realMeta.siteLabel}.`,
            permKey: 'browser-upload:' + realMeta.siteLabel,
            dangerous: true,
            denyNoun: 'file upload',
          });
        }
      : undefined;
  const onBeforeSave = prep.isDownload
    ? async (destRel) => {
        actionCheckpointId = recordActionCheckpoint(session, u, { ...prep, files: [destRel] }) || actionCheckpointId;
      }
    : undefined;
  if (prep.kind === 'shell') await testGuard.keepBefore(session.data.projectDir, run, u.input?.command || '');
  const shield = shell.projectShield(session.data.projectDir);
  const res = await prep.run(
    (chunk) => session.emit('tool-output', { id: u.id, chunk: shield(chunk).text }),
    onNeedApproval || onBeforeSave ? { onNeedApproval, onBeforeSave } : undefined,
  );
  const toolElapsedMs = Date.now() - toolStartedAt;
  const red = shield(typeof res === 'string' ? res : res.text);
  let text = red.count ? `${red.text}\n[DROPs secret shield: ${red.count} secret${red.count > 1 ? 's' : ''} masked]` : red.text;
  const broken = prep.kind === 'shell' && brokenOneLiner(u.input.command, text);
  if (broken) {
    isVerification = false;
    text += '\n[DROPs] This one-line script itself has a syntax error (the shell changes quotes inside it), so nothing ran and nothing about the project was shown. Write it to a small file and run that instead.';
  }
  const exitError = typeof res === 'object' && !!res.isError;
  const emptySuite = isVerification && (require('./verify').reportsEmptyTestSuite(text) || (!exitError && testGuard.provesNothing(session.data.projectDir, u.input.command, text)));
  // "node --test; echo done" ends with exit code 0 although tests failed: the test summary counts, not the last command.
  let outcome = isVerification ? verdict({ command: u.input.command, output: text, isError: exitError, empty: emptySuite, steps: typeof res === 'object' ? res.steps : undefined,
    pipesHide: !!session.procs.sandbox || shell.detectHostShell().kind !== 'powershell',
    isCheck: (part) => guards.isVerificationCommand(part, run.verify, [...run.editedFiles]) }) : null;
  // No tests in the project: nothing failed when another check has passed since the last change.
  const stillProven = emptySuite && !exitError && !outcome?.hiddenFail && (outcome?.passed || (run.verifiedAfterEdit && run.lastVerify === 'pass'));
  let isError = exitError || !!outcome?.hiddenFail || (emptySuite && !stillProven);
  const old = outcome && isError && !emptySuite && !outcome.shown ? await require('./old-failure').failedBefore(session, run, { command: u.input.command, output: text, signal: ctx.signal }) : null;
  if (old) {
    run.oldFailures = old;
    isError = false;
    outcome = { ...outcome, passed: (outcome.counts?.pass || 0) > 0, hiddenFail: false, known: true };
    text += `\n[DROPs] ${old.length === 1 ? 'The failing test is' : 'All failing tests are'} older than this request: ${old.slice(0, 5).join(', ')}. DROPs ran the same command on the project as it was before, and it failed there in the same way. Leave it alone, do not prove it again, and mention it in one line of your answer.`;
  }
  if (outcome && isError && !old && outcome.counts?.fail) run.testFailed = true;
  if (outcome?.hiddenFail) text += `\n[DROPs] ${outcome.counts?.fail ? `${outcome.counts.fail} test(s) failed` : 'A check in this command line failed'}, although the line itself ended with exit code 0.`;
  if (outcome?.shown) text += `\n[DROPs] "${outcome.shown.slice(0, 120)}" ended with an error message of the program itself. If you wanted to see that error, it is fine and needs no other run. If that input should work, it is a fault: fix it.`;
  if (outcome?.unknown && !emptySuite) text += `\n[DROPs] This line ended with 0, but not because of "${outcome.unknown.slice(0, 120)}": its own exit code was not seen, so it does not count as passed. Run it once more alone, as the last command of the line.`;
  if (emptySuite) text += `\n[DROPs] The test runner reported no passing tests.${stillProven ? ' This project has none; your other check counts.'
    : outcome?.checks.length > 1 ? ' So this line proved nothing: run your own check once more alone, so that its exit code is seen. That is enough; do not run the empty test command again.' : ''}`;
  if (prep.kind === 'shell' && u.input?.command) require('./step-proof').noteCommand(run, u.input.command, outcome ? !!outcome.passed && !outcome.unknown : !isError, typeof res === 'object' && res.steps || []);
  recordToolMetrics(run, u.name, toolElapsedMs, isError, u.input);
  if (prep.kind === 'edit' && !isError && u.name !== 'remember') text += await afterEditChecks(session, call, prep);
  run.guard.record(u.name, u.input, !isError, text);
  session.autoLesson(lessons.fromToolResult(u.name, u.input, text, !!session.procs.sandbox), u.name);
  if (isError) text = onToolError(session, call, text);
  else run.errStreak = 0;
  const savedDownload = prep.isDownload && !isError && typeof res === 'object' && res?.savedRel ? res.savedRel : null;
  if (savedDownload && res.savedDiff) meta.diff = res.savedDiff;
  const editedPaths = savedDownload ? [savedDownload] : editedPathsOf(u, prep);
  if (((prep.kind === 'edit' && !prep.scratchFolder) || savedDownload) && !isError && ctx.turn && editedPaths.length) {
    for (const ep of editedPaths) {
      try { const abs = tools.resolveInRoot(session.data.projectDir, ep); (ctx.turn.after ||= {})[abs] = fs.existsSync(abs) ? require('./checkpoint').keepBytes(fs.readFileSync(abs)) : null; } catch { /* outside the project */ }
    }
  }
  if (((prep.kind === 'edit' && !prep.scratchFolder) || savedDownload) && u.name !== 'remember') trackEdit(session, call, savedDownload ? { ...prep, files: editedPaths } : prep, editedPaths, isError, text);
  if (prep.kind === 'edit' && !isError && !prep.scratchFolder) for (const f of editedPaths) text += require('./web-3d').deliver(session.data.projectDir, f, session) + require('./city-kit').deliver(session.data.projectDir, f, session) + require('./model-files').stillModels(session, f);
  if (prep.kind === 'edit' && !isError && editedPaths.some((f) => /\.(?:[cm]?js|py)$/i.test(f))) ctx.earlyQa?.();
  if (prep.kind === 'shell') forgetDeletedScratch(session, run);
  if (u.name === 'browser') await trackBrowser(session, call, res, isError, text);
  if (!isError && typeof res === 'object' && res?.film) text = `${await require('./show-files').showFilm(session, call, res.film)}\n\n${text}`;
  if (isVerification && !outcome?.shown && !outcome?.unknown && !(stillProven && !outcome.passed) && !(outcome?.known && !outcome.passed)) text = await recordShellVerification(session, call, { generation, beforeVerification, isError, outcome, empty: emptySuite }, text);
  // Root-cause debugging: point at this project's own frames, and after a repeated failure of the
  // same check, switch the agent to an engineer's debugging procedure.
  if (prep.kind === 'shell' && isError && !broken) text += session.debugFailure(run, u.input.command, text);
  if (run.failCounts?.size && prep.kind === 'edit' && !isError) for (const file of editedPaths) (run.fixedFiles ||= new Set()).add(file);
  if (run.debugMode && prep.kind === 'edit') {
    for (const file of editedPaths) {
      if (/(^|[/\\])(tests?|__tests__|spec)[/\\]|\.(test|spec)\.[a-z]+$|_test\.(py|go)$|(^|[/\\])test_.*\.py$/i.test(file)) {
        run.debugTestFiles?.add(file);
      }
    }
  }
  return toolResult(session, call, prep, { res, text, isError, actionCheckpointId, editedPaths });
}

/** The tool card's final state and the tool_result handed back to the model. */
function toolResult(session, { u, meta, run }, prep, { res, text, isError, actionCheckpointId, editedPaths }) {
  meta.status = isError ? 'error' : 'done';
  meta.output = text.length > 20000 ? text.slice(0, 20000) + '\n…' : text;
  const images = typeof res === 'object' && Array.isArray(res.images) ? res.images : null;
  const screenshotLabel = u.name === 'browser' && !isError ? keepNamedScreenshot(u.input, meta, images, run) : '';
  // Screenshots (browser) and pictures (read_file) are shown in the tool's card in the app.
  session.emit('tool-end', {
    id: u.id,
    ok: !isError,
    output: meta.output,
    diff: prep.preview,
    ...(actionCheckpointId ? { checkpointId: actionCheckpointId } : {}),
    ...(images ? { images: images.map((b) => ({ source: b.source })) } : {}),
    ...(screenshotLabel ? { screenshotLabel, screenshotComparisonId: meta.screenshot.comparisonId } : {}),
  });
  try { require('./event-bus').emitEvent('session.tool_end', { sessionId: session.data.id, projectDir: session.data.projectDir, data: { tool: u.name, kind: prep.kind, ok: !isError, files: editedPaths.slice(0, 10) } }); } catch { /* best-effort audit */ }
  return { type: 'tool_result', tool_use_id: u.id, content: text, ...(isError ? { is_error: true } : {}), ...(images ? { _images: images } : {}) };
}

/** Prepares, authorizes and runs a tool under the file locks of the paths it edits. */
function runPreparedTool(session, call) {
  const { u, meta, ctx, fail } = call;
  return session.withFileLocks(session.editLockKeys(u.name, u.input), ctx.signal, async () => {
    let prep;
    try { prep = await tools.prepare(ctx, u.name, u.input); } catch (e) {
      // A refused edit ("read it first", a bad old_string…) changed nothing: remembered so a later "done" is checked.
      if (discipline.PLAN_GATED.has(u.name) && call.run) call.run.editRefused = true;
      session.emit('tool-start', { id: u.id, name: u.name, input: u.input, summary: u.input?.path || u.input?.to || '' });
      return fail(e.message);
    }
    meta.summary = prep.summary;
    if (prep.preview) meta.diff = prep.preview;
    session.emit('tool-start', { id: u.id, name: u.name, input: u.input, summary: prep.summary, diff: prep.preview });
    if (prep.kind !== 'read') {
      if (u.name === 'delete_file' && prep.kind !== 'outside' && !prep.madeHere && !prep.scratchFolder && !needsApproval(session, u, prep, { mode: session.data.mode, cmd: '', dangerous: false, autoCheck: false, allowHit: false, isFetch: false })) {
        const kept = require('./own-notes').keepReason(`${require('./user-goal').goalText(session.data, 8000)} ${session.data.lastUserGoal?.full || ''}`, path.relative(session.data.projectDir, prep.abs), fs.statSync(prep.abs, { throwIfNoEntry: false })?.size);
        if (kept) return fail(kept);
      }
      const refused = await authorize(session, call, prep);
      if (refused) return refused;
    }
    try { return await execute(session, call, prep); } catch (e) {
      if (e?.denied) {
        meta.status = 'denied';
        meta.output = e.message;
        session.emit('tool-end', { id: u.id, ok: false, denied: true, output: e.message });
        return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: e.message };
      }
      return fail(e?.message || String(e));
    }
  });
}

module.exports = { authorize, pageProblem, trackBrowser, trackEdit, runPreparedTool, keepNamedScreenshot, assessRisk, needsApproval };
