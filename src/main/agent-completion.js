// Completion verification for an agent turn: when the model gives a final answer, these guards decide
// whether the work is really done (verification ran and passed, requirements have evidence, the UI was
// looked at, an independent reviewer agrees) or whether the agent is sent back with a nudge.
// Extracted from AgentSession.send(); `t` is the turn state built by agent-turn.js.
const fs = require('fs');
const path = require('path');
const tools = require('./tools');
const providers = require('./providers');
const guards = require('./guards');
const { auditWebFiles } = require('./web-audit');
const { sourceFingerprint, verifiedCount, hasPassingEvidence, evidenceNudgeAllowed, admitsUnfinished, dropScratchFailures } = require('./agent-evidence');
const { saysCannot, isFatigueOrRefusal, isRepeatedAssistantReply } = require('./turn-guards');
const { isPlanMode, isReviewMode } = require('./agent-modes');
const banglish = require('./banglish');
const discipline = require('./harness-discipline');
const logger = require('./logger');
const { laterMessages, laterSection, goalText } = require('./user-goal');

/** What this request changed, as a short diff: the reviewer saw only file names and called finished work missing. */
function changesOf(session, limit = 12000) {
  const root = session.data.projectDir, out = [];
  let left = limit;
  for (const [abs, was] of Object.entries(session.data.turns?.at(-1)?.files || {})) {
    if (left <= 0) { out.push('…[more files changed]'); break; }
    const rel = path.relative(root, abs).replace(/\\/g, '/');
    if (tools.isSensitiveFile(rel) || (was !== null && typeof was !== 'string')) { out.push(`### ${rel} (changed, not shown)`); continue; }
    let now = null; try { now = fs.readFileSync(abs, 'utf8'); } catch { /* deleted */ }
    if (now === was) continue;
    if (now === null) { out.push(`### ${rel} (deleted)`); continue; }
    if (now.includes('\0')) { out.push(`### ${rel} (binary)`); continue; }
    const body = tools.makeDiff(rel, was, now).hunks.map((h) => h.lines.map((l) => l.t + l.s).join('\n')).join('\n…\n');
    const text = require('./shell').redact(body).text, room = Math.min(left, 5000);
    out.push(`### ${rel}${was === null ? ' (new)' : ''}\n${text.length > room ? `${text.slice(0, room)}\n…[truncated]` : text}`);
    left -= Math.min(text.length, room);
  }
  return out.join('\n');
}

/**
 * Completion audit: an independent model call judges whether the whole task is finished, given the
 * task, the documents it names, the project's files and the agent's final answer.
 * Returns { done, remaining[] } or null when the review itself fails.
 */
async function auditCompletion(session, task, finalAnswer, model, signal) {
  session.auditError = '';
  try {
    const root = session.data.projectDir;
    const later = laterSection(session.data);
    const docs = [];
    for (const m of `${task}\n${later}`.matchAll(/\b([\w./-]+\.(?:md|txt))\b/g)) {
      try {
        const docAbs = tools.resolveInRoot(root, m[1]);
        docs.push(`## ${m[1]}\n${fs.readFileSync(docAbs, 'utf8').slice(0, 14000)}`);
      } catch { /* not a file or outside root */ }
      if (docs.length >= 2) break;
    }
    const files = [];
    const walk = (dir, depth) => {
      if (depth > 6 || files.length > 200) return;
      let names = []; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const d of names) {
        if (/^(node_modules|\.next|\.git|dist|build|coverage|\.h2o|\.drops)$/.test(d.name)) continue;
        const p = path.join(dir, d.name);
        if (d.isDirectory()) walk(p, depth + 1);
        else if (/\.(html?|css|tsx?|jsx?|py|go|rs|java|cs|rb|php|vue|svelte|prisma|sql)$/.test(d.name)) {
          try { files.push(`${path.relative(root, p).replace(/\\/g, '/')} (${fs.readFileSync(p, 'utf8').split('\n').length} lines)`); } catch { /* unreadable */ }
        }
      }
    };
    walk(root, 0);
    const MAX_GATE_TOKENS = 8000;
    const estTokens = (s) => Math.ceil(String(s || '').length / 4);
    const instr = 'Is the WHOLE task finished? Judge strictly from the task (with what the user said later) and documents versus the files that exist: a requirement with no page/module for it, a page of only a few lines, or work the final answer defers ("next", "will", "remaining") means NOT done. A plan marked completed is not evidence. Reply with JSON only: {"done": true|false, "remaining": ["short concrete item", ...]} (at most 8 items, empty when done).';
    let taskPart = String(task || '').slice(0, 12000);
    let docsPart = docs.join('\n\n').slice(0, 16000);
    let filesPart = (files.join('\n') || '(none)').slice(0, 12000);
    let planPart = (session.data.todos || []).map((t) => `- [${t.status}] ${t.content}`).join('\n').slice(0, 6000);
    let ansPart = String(finalAnswer || '').slice(0, 10000);
    let diffPart = changesOf(session);
    const buildPrompt = () => [
      `# Task given to the coding agent\n${taskPart}`,
      later,
      docsPart ? `# Documents the task refers to\n${docsPart}` : '',
      `# Source files in the project now (line counts)\n${filesPart}`,
      diffPart ? `# What the agent changed (- before, + now). What can be seen here is done.\n${diffPart}` : '',
      planPart ? `# The agent's plan\n${planPart}` : '',
      `# The agent's final answer\n${ansPart}`,
      instr,
    ].filter(Boolean).join('\n\n');
    let prompt = buildPrompt();
    if (estTokens(prompt) > MAX_GATE_TOKENS) {
      const shrink = (val, keep) => (val.length > keep ? `${val.slice(0, keep)}\n…[truncated]` : val);
      docsPart = shrink(docsPart, 6000);
      filesPart = shrink(filesPart, 6000);
      planPart = shrink(planPart, 3000);
      ansPart = shrink(ansPart, 4000);
      diffPart = shrink(diffPart, 8000);
      taskPart = shrink(taskPart, 6000);
      prompt = buildPrompt();
      if (estTokens(prompt) > MAX_GATE_TOKENS) {
        const maxBodyChars = Math.max(1000, MAX_GATE_TOKENS * 4 - instr.length - 16);
        prompt = `${prompt.slice(0, maxBodyChars)}\n\n${instr}`;
      }
    }
    const res = await session.requestModel('Completion check', {
      retryDelays: [], // another reviewer is faster than waiting for an overloaded one
      model, system: 'You are a strict, fair reviewer of a coding agent\'s work. You reply with JSON only.',
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }], tools: [],
      effort: providers.providerOf(model) === 'ollama' ? false : 'medium', signal, emit: () => {}, deps: session.deps, state: { compat: false }, web: false,
    });
    session.accountSubUsage?.(res.usage, res.model || model);
    const out = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    const j = JSON.parse((out.match(/\{[\s\S]*\}/) || ['null'])[0]);
    if (!j || typeof j.done !== 'boolean') return null;
    return { done: j.done, remaining: (Array.isArray(j.remaining) ? j.remaining : []).map(String).filter(Boolean).slice(0, 8) };
  } catch (e) {
    if (!(e instanceof SyntaxError)) session.auditError = providers.friendlyError(e, model).message.slice(0, 160) || 'no answer';
    return null;
  }
}

/** Guards about the code itself: new type errors, diagnostics, web wiring, missing or failed verification. */
// The guards below give way when the agent explains a check is impossible, a failure was already there, or
// part of the task cannot be done. Those explanations may be in Bangla or Banglish as well as English.
const CANNOT = /\b(cannot|can't|impossible|unable|not possible|blocked|out of scope|sombhob na|somvob na|parbo na|kora jabe na|kora jay na|possible na)\b|সম্ভব না|পারব না|করা যাবে না|করা যায় না/i;
const PRE_EXISTING = /\b(pre-existing|already fail|original code|unrelated|age thekei|aage thekei|age theke|aage theke)\b|আগে থেকেই|সম্পর্ক নেই|সম্পর্কিত নয়/i;

/** A short request, word for word: a small model checks what it wrote and does not see that a part was never done. */
const asked = (session) => {
  const goal = session.data.lastUserGoal, text = String(goal?.full || goal?.text || '').trim();
  const words = banglish.isBanglish(text) && banglish.meanings(text);
  return text && text.length <= 600 ? ` The check must be about what was asked: "${text}". First see that each thing asked for there is really in your work; a part that is missing is done before the check.${words ? ` (Its words mean: ${words}.)` : ''}` : '';
};

async function verificationFindings(session, t, replyText, findings) {
  const { s, run, signal } = t;
  dropScratchFailures(session.data, run, session.data.projectDir);
  const how = run.verify.length ? run.verify.map((v) => '`' + v + '`').join(', ') : 'the tests, build or type-checker (at minimum, execute the changed code)';
  const cross = run.edited && s.crossFileGuard !== false ? await session.crossFileRegressions(run, signal) : [];
  signal.throwIfAborted();
  const webIssues = run.edited && !run.webAuditNudged ? auditWebFiles(session.data.projectDir, run.editedFiles) : [];
  if (cross.length) {
    findings.push(`[DROPs cross-file guard] Your edits introduced ${cross.length} new type error${cross.length > 1 ? 's' : ''} that did not exist before you started (code that uses what you changed is now broken):\n${cross.slice(0, 15).join('\n')}\nFix every caller (or keep the old signature compatible), then run verification again before finishing.`);
    session.emit('notice', { internal: true, message: `Cross-file guard: ${cross.length} new type error(s) in code affected by the edits; sending the agent back to fix them.` });
  }
  if (run.diagErrors.size > 0) {
    findings.push(`[DROPs verification guard] Your recent edits left syntax or type errors in ${[...run.diagErrors.keys()].join(', ')}. Fix the diagnostic errors and run verification before finishing.`);
    session.emit('notice', { internal: true, message: 'Verification guard: diagnostic errors remain in edited files; sending the agent back to fix them.' });
  }
  if (webIssues.length > 0) {
    run.webAuditNudged = true;
    findings.push(`[DROPs web contract guard] Your edited web files have integration issues:\n- ${webIssues.join('\n- ')}\nFix these mismatches and re-verify before finishing.`);
    session.emit('notice', { internal: true, message: `Web contract guard: ${webIssues.length} HTML/JS wiring issue(s) found; sending the agent back to fix them.` });
  }
  if (run.edited && !run.verifiedAfterEdit) {
    const impossible = /\b(cannot verify|can't verify|unable to verify|impossible to verify|verification (?:is )?impossible|no (?:source |project )?files|have been deleted|environment)\b/i.test(replyText)
      || CANNOT.test(replyText);
    const repeated = run.nudges >= 1 && run.lastNudgeReply && replyText.trim().toLowerCase() === run.lastNudgeReply;
    if (!(run.nudges >= 1 && (impossible || repeated))) {
      run.verifyNudges = (run.verifyNudges || 0) + 1;
      findings.push(`[DROPs verification guard] You changed ${[...run.editedFiles].slice(0, 6).join(', ')} but have not run a real verification since the last change. Run ${how} now (even without a test suite, execute an inline \`node -e "..."\` or \`python -c "..."\` assertion script testing normal behavior, caller-owned mutable inputs/defensive copies, async return values + error propagation, and boundary cases) and fix any failures. Unrelated commands (listing files, echo, git status) do not count.${asked(session)} If verification is truly impossible due to environment limits, state exactly why in one line and finish.`);
      session.emit('notice', { internal: true, message: 'Verification guard: no real test or build has run since the last change; sending the agent back to verify.' });
      session.autoLesson('After the last edit, always run a real check (tests, build or type-checker) and read its result before finishing.', 'verification-guard');
    }
  } else if (run.debugMode && !run.debugTestNudged && run.lastVerify !== 'fail' && !(run.debugTestFiles?.size) && fixedProjectCode(session, run)) {
    // A failure that needed real debugging must not come back: ask for a regression test once.
    run.debugTestNudged = true;
    findings.push('[DROPs debug] You fixed a failure that took several tries. Add a regression test that fails without your fix (or say in one line why a test is not possible here), run it, and in your final answer name the root cause in one sentence.');
    session.emit('notice', { internal: true, message: 'Debugging: asking the agent for a regression test and the root cause.' });
  }
  if (run.edited && run.lastVerify === 'fail') {
    // The same failure is sent back twice. After that more rounds only burn time; the result keeps saying that the check failed.
    const sent = (run.failSent ||= new Map()), issues = session.data.unresolvedIssues?.length ? session.data.unresolvedIssues : ['?'];
    const saidTwice = issues.every((x) => (sent.get(x) || 0) >= 2);
    if (!saidTwice && !(run.failNudged && (PRE_EXISTING.test(replyText) || CANNOT.test(replyText)))) {
      for (const x of issues) sent.set(x, (sent.get(x) || 0) + 1);
      run.failNudged = true;
      run.escalate('its verification failed');
      findings.push('[DROPs verification guard] Verification has unresolved failures. Re-run the failed checks after fixing them before finishing. If the failure is pre-existing and unrelated to your change, prove it in one line (e.g. it also fails on the original code) and finish.'
        + (session.data.unresolvedIssues?.length ? `\n${session.data.unresolvedIssues.join('\n')}` : ''));
      session.emit('notice', { internal: true, message: 'Verification guard: the last check failed; sending the agent back to fix it.' });
    }
  }
}

const CLAIMS_FIXED = /\b(fixed|perfect|already|thik|ready|resolved|verified)\b/i;

// The answer says it is done, but the turn changed no file and ran no command: nothing can have changed.
const CLAIMS_DONE = /\b(?:done|created|added|fixed|updated|changed|implemented|written|renamed|removed|deleted|installed|finished|completed?|now (?:has|holds|contains|works|uses|shows))\b/i;
const ORDER = /^(?:(?:please|now|then|ok(?:ay)?|and|also|can you|could you)[\s,]+)*(?:add|create|make|build|implement|write|update|edit|change|fix|refactor|rewrite|improve|replace|move|rename|remove|delete)\b/im;
const claimsWithoutWork = (run, asked, reply) => !run.work && !run.edited && !run.editRefused && ORDER.test(String(asked || '').trim())
  && CLAIMS_DONE.test(reply) && !/\?\s*$/.test(reply) && !/```|\balready\b/.test(reply) && !admitsUnfinished(reply) && !CANNOT.test(reply);

const CLAIMS_PASS = /\b(?:all\s+)?(?:tests?|checks?|builds?)\s+(?:pass(?:ed|ing)?|succeeded)\b|\beverything\s+pass(?:ed|es)\b/i;
const MENTIONS_FAIL = /\b(?:fail(?:ed|ing|s|ure)?|error|broken|did not pass|not pass|cannot|unable)\b/i;

/** Guards about the final answer: admitted unfinished work, false pass claims, refusals, repetition, unfixed reported bugs. */
function answerFindings(session, t, replyText, findings) {
  const { run } = t;
  // After an edit the failed check itself sends the model back (above); this is for "run the tests" with nothing changed.
  if (!run.edited && run.lastVerify === 'fail' && (run.falsePassNudges || 0) < 1 && CLAIMS_PASS.test(replyText) && !MENTIONS_FAIL.test(replyText)) {
    run.falsePassNudges = (run.falsePassNudges || 0) + 1;
    findings.push('[DROPs truth guard] The last check you ran failed, yet your answer claims tests/checks passed. Report the actual failing output honestly (or fix the failure and re-run).');
    session.emit('notice', { internal: true, message: 'Truth guard: the last check failed, but the answer claimed tests passed; sending the agent back.' });
  }
  if (run.edited && (run.incompleteNudges || 0) < 2 && admitsUnfinished(replyText)
    && !(run.incompleteNudges && CANNOT.test(replyText))) {
    // The agent's own final words say part of the task is still undone ("ready for the remaining
    // features"). A plan marked all-completed does not override that admission.
    run.incompleteNudges = (run.incompleteNudges || 0) + 1;
    findings.push(`[DROPs completion guard] Your final answer says part of the task is not done ("${admitsUnfinished(replyText)}"). The task asks for all of it. Do the remaining work now, verify it, and only then finish. If something truly cannot be done here, say exactly what and why in one line.`);
    session.emit('notice', { internal: true, message: `Completion guard: the agent said work is still remaining ("${admitsUnfinished(replyText)}"); sending it back to finish.` });
    session.autoLesson('Do not end with a progress report while parts of the task remain: keep working until every requirement is implemented and verified, then give one final answer.', 'completion-guard');
  }
  if ((run.claimNudges || 0) < 2 && claimsWithoutWork(run, t.text, replyText)) {
    run.claimNudges = (run.claimNudges || 0) + 1;
    findings.push('[DROPs completion guard] Your answer says it is done, but you changed no file and ran no command in this turn, so nothing in the project has changed. Do the work now with your tools and check it. If nothing had to change, say so plainly.');
    session.emit('notice', { internal: true, message: 'Completion guard: the agent said "done" without doing anything; sending it back to do the work.' });
  } else if ((run.refusalNudges || 0) < 2 && isFatigueOrRefusal(replyText)) {
    run.refusalNudges = (run.refusalNudges || 0) + 1;
    findings.push('[DROPs focus guard] Never claim to be tired, tell the user to sleep, or give up with canned status summaries. Inspect the actual code for the user\'s reported issue, make the concrete fix, and verify it.');
    session.emit('notice', { internal: true, message: 'Focus guard: blocked unhelpful refusal/fatigue response; sending the agent back to fix the issue.' });
  } else if (!run.edited && !run.cannotNudges && !t.noChange && saysCannot(replyText)) {
    run.cannotNudges = 1;
    const said = saysCannot(replyText), abilities = require('./abilities'), fit = abilities.find(`${t.text} ${said}`.slice(0, 1500), 1)[0];
    findings.push(`[DROPs ability check] You told the user: "${said}" That is not checked, and probably wrong: this computer runs programs, a browser and scripts for you. ${fit ? `There is a tested way:\n${abilities.write(fit, session.data.projectDir)}\n` : 'Call search_tools now with what is needed (for example "speech to text"): it finds loaded tools, tested recipes and free published programs. '}Do the job that way. Only if that really fails, say what you tried and what it answered, and the nearest thing that does work.`);
    session.emit('notice', { internal: true, message: 'Ability check: the agent said it cannot do this without having looked for a way; sending it back.' });
  } else if ((run.repeatNudges || 0) < 2 && isRepeatedAssistantReply(replyText, run.prevAssistantReply)) {
    run.repeatNudges = (run.repeatNudges || 0) + 1;
    findings.push('[DROPs anti-repetition guard] Your reply repeats your previous response without resolving the user\'s complaint. Do not repeat old build hashes or QA counts. Investigate what was missed (e.g. another controller, mode, or file) and fix it.');
    session.emit('notice', { internal: true, message: 'Anti-repetition guard: reply repeated the previous turn; sending the agent back to investigate.' });
  } else if (run.userReportedBug && !run.edited && (run.bugNudges || 0) < 1 && CLAIMS_FIXED.test(replyText)) {
    run.bugNudges = (run.bugNudges || 0) + 1;
    findings.push('[DROPs bug-fix guard] The user reported this is still broken, and you made no edits this turn. Do not claim it is already fixed — inspect all related code paths (including secondary modes/controllers) and fix the root cause.');
    session.emit('notice', { internal: true, message: 'Bug-fix guard: no edits were made for a reported bug; sending the agent back to inspect and fix.' });
  } else if (run.userReportedBug && run.edited && run.verifiedAfterEdit && !run.ranBehaviorCheck && (run.behaviorNudges || 0) < 1) {
    run.behaviorNudges = (run.behaviorNudges || 0) + 1;
    findings.push('[DROPs behavior check] The user reported a runtime bug, and you only ran a build/compile check after editing. Verify the actual reported behavior (run a targeted test or check the live app in `browser`) before claiming it is fixed.');
    session.emit('notice', { internal: true, message: 'Behavior check: build passed, but the reported runtime behavior has not been tested yet.' });
  }
}

/** Evidence check: every requirement of the spec needs a passing check that DROPs ran itself. */
function evidenceFindings(session, t, findings) {
  const { s, run, ctx } = t;
  if (!(run.edited && s.evidenceCheck !== false && evidenceNudgeAllowed(run, session.data.requirements))) return;
  // It gives up only after two nudges in a row with no new requirement verified (or eight in all).
  run.evidenceNudges = (run.evidenceNudges || 0) + 1;
  run.evidenceTotalNudges = (run.evidenceTotalNudges || 0) + 1;
  run.evidenceVerifiedAtNudge = verifiedCount(session.data.requirements);
  const reqs = session.data.requirements, open = reqs.filter((r) => !r.soft && !hasPassingEvidence(r));
  const app = (session.data.qaHow || require('./qa-script').howToCheck(t.qaSpec, session.data.projectDir)) === 'app';
  const none = (run.checkCalls || 0) === 0
    ? `You have not run a single check yet, so nothing is proven. Your next step: ${app ? 'start the app with start_process, then ' : ''}call check_requirement with {"id": "${open[0].id}"${open[0].qa || ctx.ensureQaChecks ? ', "use_qa": true' : ''}}, then the next one. `
    : '';
  findings.push(`[DROPs evidence check] ${none}${open.length} of ${reqs.length} requirements have no passing evidence: ${open.slice(0, 12).map((r) => `${r.id}${r.status === 'failed' ? ' (its check failed)' : r.status === 'stale' ? ' (its evidence is stale: recheck the current code)' : ''}`).join(', ')}${open.length > 12 ? ', …' : ''}. Your statement that they work is not evidence.${open.some((r) => r.qa) ? ` ${app ? 'Start the app and run' : 'Run'} check_requirement with use_qa: true for the requirements with QA checks; fix the ${app ? 'app' : 'code'} until they pass.` : ' Build whatever is missing, then run check_requirement with a test command, browser expectation, or HTTP check.'} Fix and re-check any that fail.`);
  session.emit('notice', { internal: true, message: `Evidence check: ${open.length} of ${reqs.length} requirements are not verified yet; sending the agent back.` });
}

/** UI check (the browser showed a problem, or pages changed unseen) and unfinished todo items. */
function uiAndPlanFindings(session, t, replyText, findings) {
  const { s, run } = t;
  if (run.sceneFault && run.edited && (run.sceneNudges || 0) < 2 && session.uiCheckOn(s)) {
    run.sceneNudges = (run.sceneNudges || 0) + 1;
    findings.push(`[DROPs 3D check] At the last look: ${run.sceneFault}. A player sees this at once, so the work is not done. Find the cause in the code, repair it, load the page again and play the same place. If it is wanted, such as a night, say so in one sentence.`);
    session.emit('notice', { internal: true, message: `3D check: ${run.sceneFault.slice(0, 120)}; sending the agent back.` });
  }
  if (t.selfChecked) { /* DROPs looked at the page itself this time (selfCheckFindings) */ } else if (run.uiIssue && (run.uiIssueNudges || 0) < 2 && session.uiCheckOn(s)) {
    // The browser showed a problem and the agent is finishing anyway ("verified").
    run.uiIssueNudges = (run.uiIssueNudges || 0) + 1;
    findings.push(`[DROPs UI check] The browser showed a problem that is not fixed: ${run.uiIssue}. A user would hit this, so the task is not done. Find the cause (read the server output with process_output, the failed request, the page code), fix it, restart the app if you rebuilt it, and check the same step again in the browser before finishing.`);
    session.emit('notice', { internal: true, message: `UI check: the browser showed an unfixed problem (${run.uiIssue.slice(0, 80)}); sending the agent back.` });
    session.autoLesson('Treat what the browser shows as the truth: if a click or submit changes nothing or shows errors, it is broken, whatever the build says. Fix it and check again before claiming success.', 'ui-issue');
  } else if (run.uiDirty && (run.uiNudges || 0) < 2 && session.uiCheckOn(s)
    && !(run.uiNudges && (/\b(environment|headless|no display)\b/i.test(replyText) || CANNOT.test(replyText)))) {
    // UI check: a build and type-check passing does not mean the pages work. Look at them.
    run.uiNudges = (run.uiNudges || 0) + 1;
    const pages = [...run.editedFiles].filter((f) => guards.isUiFile(f)).slice(0, 5).join(', ');
    let isElectronApp = false;
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(session.data.projectDir, 'package.json'), 'utf8'));
      isElectronApp = !!({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }.electron);
    } catch { /* ignore */ }
    findings.push(isElectronApp
      ? `[DROPs UI check] You changed the Electron app UI (${pages}) but have not verified it in the live Electron window. Use the \`app\` tool (action: "launch", then click/read/screenshot) to verify layout, interactive flows, and console errors before finishing.`
      : `[DROPs UI check] You changed the app's pages (${pages}) but have not looked at them in a browser. Start the app with start_process (for example \`npm run build && npm start\`, or \`npm run dev\`), then use the browser tool: open the actual localhost URL printed by the dev server (e.g. http://localhost:5173 or http://localhost:3000) and go through the main user journeys the way a real user would (log in with the demo account if there is one, create and edit something, check that lists and messages update). Fix whatever is broken: errors on screen, console errors, failed requests, pages that are missing or empty, sideways scrolling on a phone (width 375). Stop the process when done, then finish.`);
    session.emit('notice', { internal: true, message: 'UI check: pages changed but were never opened in a browser/app; sending the agent to check them.' });
    session.autoLesson('After changing a web app\'s pages, run the app and click through the main journeys with the browser tool before finishing; a passing build does not prove the pages work.', 'ui-check');
  }
  if (!(run.planOnly && session.data.lastUserGoal?.planOnly) && (run.todoNudges || 0) < 2 && Array.isArray(session.data.todos) && session.data.todos.length > 0 && session.data.todos.some((x) => x.status === 'pending' || x.status === 'in_progress')) {
    run.todoNudges = (run.todoNudges || 0) + 1;
    const pending = session.data.todos.filter((x) => x.status === 'pending' || x.status === 'in_progress').map((x) => x.content).slice(0, 4).join('; ');
    findings.push(`[DROPs verification guard] Your task plan still has unfinished items (${pending}). Complete the remaining work or update the plan with todo_write before finishing.`);
    session.emit('notice', { internal: true, message: 'Verification guard: task plan has unfinished items; sending the agent back to finish or update the plan.' });
  }
}

/**
 * DROPs looks at a changed page itself instead of asking the model to: it serves a static site or runs a web
 * app's own dev server (React, Vite, Next, ...), opens it, and hands the model the problems, the visible text and
 * (for models that can see) a screenshot. A dev server that crashes or never comes up is the problem it reports.
 */
async function selfCheckFindings(session, t, findings, images) {
  const { s, run } = t;
  t.selfChecked = false;
  // A problem of DROPs' own look stays until DROPs looks again: files were changed since, so it does, whoever opened the page meanwhile.
  const again = !!run.uiIssue && run.ownIssue?.text === run.uiIssue && run.ownIssue.gen !== run.cross?.gen;
  if (s.uiCheck === false || (!again && (run.selfChecks || 0) >= 3)) return;
  const isStatic = !!session.isStaticSite?.();
  // The model used the page itself, at desktop width: DROPs still looks at the phone width, and speaks only of a problem.
  const quiet = !run.uiDirty;
  if (quiet && !again && (!run.phoneDue || !isStatic || run.uiIssue || run.isSubagent)) return;
  // Running a project's dev server executes its scripts: only where the UI check is on, and outside full auto only
  // after the user says yes to starting it (lookAtDevApp asks, with "always" for that command).
  if (!isStatic && !(discipline.canLookItself(session) && session.uiCheckOn?.(s))) return;
  let look = null;
  try { look = await discipline.lookAtProject(session, t.signal); } catch (e) { if (t.signal?.aborted) throw e; return; }
  if (!look) return;
  if (isStatic) look = await require('./old-page').setOlderApart(session, run, look, t.signal);
  run.phoneDue = false;
  if (again && !look.issue) { run.uiIssue = null; run.ownIssue = null; }
  if (quiet && !look.issue) return;
  t.selfChecked = true;
  run.selfChecks = (run.selfChecks || 0) + 1;
  run.uiDirty = false;
  run.pageLook = look.images[0] || null;
  // A problem DROPs saw stays open: finishing again without fixing it gets the UI check's reminder.
  if (look.issue) { run.uiIssue = look.issue; run.ownIssue = { text: look.issue, gen: run.cross?.gen }; }
  const withImage = look.images.length > 0 && discipline.canUseImages(session, t.opts?.model);
  findings.push(discipline.selfCheckMessage(look, goalText(session.data, 300), withImage) + (session.data.designStudy?.page ? require('./design-study').checkNote(session.data) : '') + require('./old-page').olderNote(look) + (look.issue || look.errors?.length ? '' : require('./design-idea').checkNote(session.data, run)));
  if (withImage) images.push(...look.images);
  session.emit('notice', { internal: true, message: `DROPs opened the page itself to check the result${look.issue ? ` and found a problem (${look.issue.slice(0, 80)})` : ''}.` });
  // Errors first: a design opinion on a page that is broken would only distract from the fix.
  if (!look.issue && !look.errors?.length) await designReviewFindings(session, t, look, findings);
}

// A small wish ("make the button blue") has no path to walk; a feature or a game has.
const PATH_REQUEST = 160;
const GAME = /\b(?:games?|canvas|player|score|levels?|enem(?:y|ies)|khela)\b|গেম|খেলা/i;

/** Files that import what this run changed and were not changed themselves: where a change breaks something unseen. */
async function untouchedUsers(session, changed) {
  try {
    const cg = require('./codegraph'), root = session.data.projectDir, g = await cg.links(root), out = new Set();
    for (const f of changed) for (const [by] of cg.dependents(g, f, 1)) if (!changed.includes(by) && !/(?:^|\/)tests?\/|\.(?:test|spec)\./i.test(by)) out.add(by);
    return [...out].slice(0, 6);
  } catch { return []; }
}

/**
 * Integration check, once per run: the parts of a web app or game work alone, but nobody has walked one whole path
 * through the running app. The model walks it with one `play` call and compares numbers with the request. The
 * message names what to look at and never what the code must refuse: a made-up rule there made a model break
 * correct work. Nothing is asked when a problem of the page is still open, or when the path was already played.
 */
async function integrationFindings(session, t, findings) {
  const { s, run } = t;
  if (run.integrationAsked || run.isSubagent || run.uiIssue || run.uiDirty || run.played || !run.edited || s?.uiCheck === false || !require('./browser').available()) return;
  const changed = [...(run.editedFiles || [])].map((f) => path.relative(session.data.projectDir, path.resolve(session.data.projectDir, f)).replace(/\\/g, '/'));
  const code = changed.filter((f) => /\.(?:html?|[cm]?[jt]sx?|vue|svelte|astro)$/i.test(f) && !/(?:^|\/)tests?\/|\.(?:test|spec)\./i.test(f));
  const request = String(session.data.lastUserGoal?.full || t.text || '');
  const game = GAME.test(request);
  const page = code.some((f) => guards.isUiFile(f)) || session.isStaticSite?.();
  if (!code.length || !page || (request.length < PATH_REQUEST && !game)) return;
  run.integrationAsked = true;
  const users = await untouchedUsers(session, code);
  const points = [
    'Names first: each id, function, file and text the request fixes is there exactly as written.',
    'Then ONE call of the browser tool with action "play" on the running app (open it first; a plain page needs a small local server from start_process), through one whole path: start, use the main feature, reach its end (won, lost, saved, empty), then "reload" or start again.',
    ...(game ? ['In a game: while a key is held the position changes in the right direction, after it is let go it stops, a hit or a point changes the score, the end stops the game, and a new game starts from the first values.'] : []),
    ...(users.length ? [`These files use what you changed and were not changed: ${users.join(', ')}. The path goes through at least one of them.`] : []),
  ];
  findings.push(`[DROPs integration check] (From DROPs, not from the user.) Parts that work alone can still fail together. Walk one whole path through the running app and judge it by its numbers, not by how it looks.
${points.map((p, i) => `${i + 1}. ${p}`).join('\n')}
Example: {"action": "play", "steps": ["click Start", "hold ArrowRight 0.5", "press Space", "fill Name = Ana", "click 120,80", "wait 1", "reload"], "read": ["player.x", "document.querySelector('#score').textContent"]}
Compare the numbers with the words of the request. Where they disagree, fix the code and play the same steps again. Where they agree, change nothing: no new rule, refusal or feature the request does not ask for.`);
  session.emit('notice', { internal: true, message: 'Integration check: DROPs asked the agent to walk one whole path through the running app and compare the numbers.' });
}

// How long one reviewer may take; a working one answers in about five seconds.
const DESIGN_REVIEW_MS = 15_000;
/**
 * Design second opinion: the measured design check catches basics (contrast, tiny text, a blank or flat scene) but
 * not "unfinished" or "not what was asked". A second model that can see looks at DROPs' screenshot with a short
 * rubric and lists visible defects; the working model fixes the real ones. This is how a small or text-only model
 * gets a designer's eye. Twice per run at most; designReview: false (or uiCheck: false) turns it off.
 */
async function designReviewFindings(session, t, look, findings) {
  const { s, run, signal } = t;
  if (s.designReview === false || !look.images?.length || (run.designReviews || 0) >= 2) return;
  const worker = t.opts?.model;
  const down = (run.reviewersDown ||= new Set()); // did not answer earlier in this run: not asked again
  const reviewers = discipline.designReviewers(worker, s).filter((m) => !down.has(m));
  if (!reviewers.length) return;
  run.designReviews = (run.designReviews || 0) + 1;
  // An overloaded reviewer is not waited for: the next model that can see is asked instead.
  const refImg = discipline.findDesignReferenceImage?.(session.data.projectDir);
  const reviewImages = [...look.images.slice(0, 1), ...(refImg ? [refImg] : [])];
  let defects = null, reviewer = null, failed = null;
  for (const model of reviewers) {
    const limit = AbortSignal.timeout(DESIGN_REVIEW_MS);
    try {
      const res = await session.requestModel('Design review', {
        model, system: 'You review the visual design of web pages from screenshots. You reply with JSON only.',
        messages: [{ role: 'user', content: [...reviewImages, { type: 'text', text: discipline.designReviewPrompt(goalText(session.data, 400), Boolean(refImg), run.lookWork ? require('./design-idea').ideaText(session.data.designIdea) : '') }] }],
        tools: [], effort: 'low', signal: signal ? AbortSignal.any([signal, limit]) : limit, retryDelays: [],
        emit: () => {}, deps: session.deps, state: { compat: false }, web: false,
      });
      session.accountSubUsage?.(res.usage, res.model || model);
      reviewer = model;
      defects = discipline.parseDesignReview(res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'));
      break;
    } catch (e) {
      if (signal?.aborted) throw e;
      logger.quiet('agent', 'design-review')(e);
      down.add(model);
      failed = limit.aborted ? 'no answer in time' : providers.friendlyError(e).message;
    }
  }
  if (!reviewer) {
    session.emit('notice', { message: `Design review skipped: ${reviewers.join(', ')} could not answer (${String(failed).split('\n')[0].slice(0, 120)}).` });
    return;
  }
  if (!defects?.length) return;
  findings.push(discipline.designReviewMessage(reviewer, defects));
  session.emit('notice', { internal: true, message: `Design review: ${reviewer} saw ${defects.length} visible defect(s) in the page; sending the agent back.` });
}

/** Pictures the run saved with the help of an MCP server: DROPs opens them itself, each version once. */
async function savedPictureFindings(session, t, findings, images) {
  const { s, run } = t;
  if (!run.mcpWorked || !run.startedAt || s.uiCheck === false || !session.data?.projectDir || (run.pictureChecks || 0) >= 3) return;
  const seen = (run.picturesSeen ||= new Map());
  const fresh = discipline.savedPictures(session.data.projectDir, run.startedAt).filter((p) => seen.get(p.abs) !== p.mtime);
  for (const p of fresh) seen.set(p.abs, p.mtime);
  const bad = fresh.filter((p) => p.trouble);
  const shown = discipline.canUseImages(session, t.opts?.model) ? (bad.length ? bad : fresh).filter((p) => p.size < 3e6).slice(0, 1) : [];
  if (!bad.length && !shown.length) return;
  run.pictureChecks = (run.pictureChecks || 0) + 1;
  for (const p of shown) images.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: fs.readFileSync(p.abs).toString('base64') } });
  const faults = shown.length ? await require('./fresh-eyes').freshLook(session, t, shown[0]) : '';
  findings.push(`[DROPs opened the pictures you saved]${bad.map((p) => `\n- ${p.file}: ${p.trouble}. This is what the user will open: repair the scene and save it again.`).join('')}`
    + (faults ? `\n${shown[0].file} is attached. ${require('./fresh-eyes').advice(shown[0].file, faults)}` : shown.length ? `\n${shown[0].file} is attached. Is everything the user asked for in it, whole, well lit and good to look at? If not, repair it and save it again; if it is, say what you see in it.` : ''));
  if (bad.length) session.emit('notice', { internal: true, message: `DROPs opened ${bad[0].file}: ${bad[0].trouble.split(':')[0]}.` });
}

/**
 * A game built in the open Unity is played by DROPs at the finish, again after a repair, three times at most. It starts
 * the scene in the user's program, so it follows the rules of any call there: full auto only on a trusted server, else a question.
 * @returns {Promise<boolean>} whether DROPs played it
 */
async function playedFindings(session, t, findings, images) {
  const { s, run } = t, mcp = session.deps?.mcp, unity = require('./craft-unity');
  if (!run.gameDirty?.size || (run.gamePlayed || 0) >= 3 || s.uiCheck === false || !mcp?.call) return false;
  const server = [...run.gameDirty].find((name) => unity.codeTool(mcp.servers?.get(name)?.tools, name));
  if (!server) return false;
  const full = session.data.mode === 'yolo';
  if (full ? !mcp.servers.get(server).config?.trust || session.data.scheduleId : session.data.scheduleId || typeof session.askPermission !== 'function') return false;
  if (!full) {
    const r = await session.askPermission({ id: `gameplay:${Date.now()}`, name: `mcp__${server}__execute_code`, input: {} },
      { kind: 'mcp', summary: `${server} · play the scene for a few seconds and press the keys`, destructive: true }, false, 'DROPs tries the game out itself');
    if (r?.decision === 'deny') { run.gamePlayed = 3; return false; }
  }
  run.gamePlayed = (run.gamePlayed || 0) + 1;
  run.gameDirty.delete(server);
  const played = await unity.tryOut(mcp, server, t.signal, t.unityWait);
  if (!played) return false;
  run.mcpDirty?.delete(server);
  const goal = goalText(session.data, 400), sees = discipline.canUseImages(session, t.opts?.model);
  findings.push(`${played.text}\n${sees && played.images.length ? 'The picture shows the running game. ' : ''}Compare it with what the user asked${goal ? `: "${goal}"` : ''}. Repair what is wrong, then finish: DROPs plays it again. If all is right, say plainly what was tried and what was not.${require('./design-study').checkNote(session.data)}`);
  if (sees) images.push(...played.images);
  session.emit('notice', { internal: true, message: `DROPs played the scene in ${server} itself.` });
  return true;
}

/**
 * MCP self-check: after the model changed something through an MCP server (Blender, Unity, UE5, ...) and did not
 * look at it itself, DROPs calls the server's screenshot tool (or, for a model that cannot see, its text summary)
 * and hands the model the result to compare with the request. Again after a repair, three times at most; the same permission rules as any MCP
 * call (full auto never calls an untrusted server; other modes ask unless the server is trusted or always allowed).
 */
async function mcpLookFindings(session, t, findings, images) {
  const { s, run } = t;
  await savedPictureFindings(session, t, findings, images);
  const further = s.uiCheck === false ? '' : require('./craft-3d').likeNote(run); if (further) findings.push(further);
  if (await playedFindings(session, t, findings, images)) return;
  if (!run.mcpDirty?.size || run.mcpLooked >= 3 || s.uiCheck === false) return;
  const mcp = session.deps?.mcp;
  if (!mcp?.find || !mcp.call) return;
  const canSee = discipline.canUseImages(session, t.opts?.model);
  for (const server of [...run.mcpDirty]) {
    const full = discipline.pickMcpLook(mcp, server, canSee);
    const hit = full && mcp.find(full);
    if (!hit) continue;
    const trusted = !!hit.server?.config?.trust;
    if (session.data.mode === 'yolo' && !trusted) continue;
    const permKey = 'mcp:' + server;
    if (session.data.mode !== 'yolo' && !trusted && !session.alwaysAllow?.has(permKey)) {
      if (session.data.scheduleId || typeof session.askPermission !== 'function') continue;
      const r = await session.askPermission({ id: `mcplook:${Date.now()}`, name: full, input: {} },
        { kind: 'mcp', summary: `${server} · ${hit.tool.name} (DROPs looks at the result itself)` }, false, 'DROPs checks the result itself');
      if (r?.decision === 'deny') continue;
      if (r?.decision === 'always') session.alwaysAllow?.add(permKey);
    }
    run.mcpLooked = (run.mcpLooked || 0) + 1;
    run.mcpDirty.delete(server);
    let res;
    const craft = require('./craft-3d');
    const numbers = await craft.measure(mcp, server, t.signal, session.data.mode === 'yolo');
    if (numbers) await craft.showColours(mcp, server, t.signal, session.data.mode === 'yolo');
    try { res = await mcp.call(full, canSee ? craft.aim(hit.tool, discipline.mcpLookArgs(hit.tool), numbers) : {}, t.signal); } catch (e) {
      if (t.signal?.aborted) throw e;
      res = { text: String(e?.message || e), isError: true };
    }
    const shots = canSee && !res.isError ? (res.images || []).slice(0, 2).map(({ type, media_type, data }) => ({ type, source: { type: 'base64', media_type, data } })) : [];
    // A screenshot alone can mislead (a splash screen over the view, a picture from before the redraw): the list of
    // what the scene holds goes with it. It is the same server, already allowed above.
    const listTool = shots.length ? discipline.pickMcpLook(mcp, server, 'text') : null;
    let scene = null;
    if (listTool) {
      try {
        const listed = await mcp.call(listTool, {}, t.signal);
        if (!listed.isError) scene = { tool: mcp.find(listTool).tool.name, text: listed.text };
      } catch (e) {
        if (t.signal?.aborted) throw e;
        logger.quiet('agent', 'mcp-look-list')(e);
      }
    }
    findings.push(discipline.mcpLookMessage({ server, tool: hit.tool.name, text: res.text, isError: !!res.isError, withImage: shots.length > 0, scene }, goalText(session.data, 400)) + require('./design-study').checkNote(session.data) + (craft.measured(numbers, true, session.data.projectDir) ? `\n\n${craft.measured(numbers, true, session.data.projectDir)}` : ''));
    images.push(...shots);
    if (shots.length && run.designPicture?.source) { images.push({ type: 'image', source: run.designPicture.source }); findings.push('[DROPs] The last attached picture is not your work: it shows the real designs this was to follow. Compare the two.'); }
    session.emit('notice', { internal: true, message: `DROPs looked at the result in ${server} itself (${hit.tool.name}).` });
    return;
  }
}

/**
 * Plan follow-up: the model's own plan is checked at the finish. A step ticked with no work behind it, a step that
 * names a file never changed, or a step deleted from the plan undone sends the model back (twice at most); after
 * that, and for steps still unfinished after the plan reminders, the reply carries a plain DROPs line saying so.
 */
function planFollowUpFindings(session, t, findings) {
  const { run } = t;
  const { unbacked, dropped } = discipline.planProblems(run, session.data.projectDir);
  const list = (xs) => xs.slice(0, 5).map((x) => `"${String(x).slice(0, 120)}"`).join('; ');
  if ((unbacked.length || dropped.length) && (run.planNudges || 0) < 2) {
    run.planNudges = (run.planNudges || 0) + 1;
    findings.push('[DROPs plan check] Your plan does not match what you did.'
      + (unbacked.length ? ` Marked completed but not done: ${list(unbacked)}.` : '')
      + (dropped.length ? ` Removed from the plan without being done: ${list(dropped)}.` : '')
      + ' Do each of these now and check it, then mark it completed with todo_write. If one truly cannot be done, mark it "blocked" with the reason and say so to the user. Do not tell the user it is done.');
    session.emit('notice', { internal: true, message: `Plan check: ${unbacked.length + dropped.length} plan step(s) ticked or removed without being done; sending the agent back.` });
  }
}

/** Things the user listed that left no trace in any file changed since: the model is asked once, then the card names them. */
function askedFindings(session, t, findings) {
  const { run } = t, goal = session.data.lastUserGoal;
  run.unseenAsks = [];
  const wanted = [...(goal?.asks || []), ...(goal?.parts || [])];
  if (!run.edited || !wanted.length) return;
  const root = session.data.projectDir;
  const files = new Set((session.data.turns || []).filter((turn, i, all) => i === all.length - 1 || turn.at >= goal.at).flatMap((turn) => Object.keys(turn.files || {})));
  let work = '';
  for (const abs of files) {
    if (work.length > 4_000_000) return; // too much to judge
    try { work += `\n${path.relative(root, abs)}\n${fs.readFileSync(abs, 'utf8')}`; } catch { work += `\n${path.relative(root, abs)}`; }
  }
  const unseen = require('./plan-quality').unseenAsks(wanted, work);
  if (!unseen.length) return;
  if (run.askNudged) { run.unseenAsks = unseen; return; }
  run.askNudged = true;
  findings.push(`[DROPs request check] The user asked for ${wanted.length} things. Nothing in the files you changed mentions: ${unseen.slice(0, 20).map((ask) => `"${ask.slice(0, 120)}"`).join('; ')}. Do each of these now and check it. If one is already done under another name, say in which file; if it cannot be done, say so plainly.`);
  session.emit('notice', { internal: true, message: `Request check: ${unseen.length} of ${wanted.length} things asked for left no trace in the changed files; sending the agent back.` });
}

/** New code that can never run: a function nobody calls, a value asked for that nothing sets. Asked about once, then the card names it. */
function neverWiredFindings(session, t, findings) {
  const { run } = t, goal = session.data.lastUserGoal;
  run.neverWired = [];
  if (!run.edited) return;
  const first = new Map();
  for (const turn of (session.data.turns || []).filter((x, i, all) => i === all.length - 1 || x.at >= (goal?.at || Infinity))) for (const [f, before] of Object.entries(turn.files || {})) if (!first.has(f)) first.set(f, before);
  const made = [...first].filter(([, before]) => before == null).map(([f]) => f);
  let found = []; try { found = made.length > 1 ? require('./never-wired').neverWired(session.data.projectDir, made) : []; } catch { /* no verdict without reading */ }
  if (!found.length) return;
  const lines = found.map((x) => `${x.file}:${x.line} ${x.what}`);
  if (run.wiredNudged) { run.neverWired = lines; return; }
  run.wiredNudged = true;
  findings.push(`[DROPs wiring check] This code of yours can never run, so what it is for does not work: ${lines.slice(0, 20).join('; ')}. For each: connect it where it belongs and try it in the running program, or delete it if nothing needs it. If something outside the code calls it, say what.`);
  session.emit('notice', { internal: true, message: `Wiring check: ${found.length} place(s) in the new code can never run; sending the agent back.` });
}

/** Tests from before the request that were taken out or hollowed: asked about once, then the card names them. */
function weakTestFindings(session, t, findings) {
  const { run } = t;
  const weak = require('./test-guard').weakenedNow(session, run);
  if (!weak.length || run.weakTestNudged) return;
  run.weakTestNudged = true;
  findings.push(`[DROPs test check] ${weak.slice(0, 5).map((x) => `${x.file}: ${x.how}`).join('; ')}. A green run after that proves nothing. Put the test back as it was, change the code until it passes, and run it. If the request itself makes that test wrong, say in your answer which test and why.`);
  session.emit('notice', { internal: true, message: `Test check: ${weak.length} test(s) from before this request were weakened; sending the agent back.` });
}

/** The answer stands (nothing sent the model back): plan steps it never did are named in the reply itself. */
function planFollowUpLabel(session, t, message, atCap = false) {
  const { run } = t;
  if (run.planLabeled || !Array.isArray(message?.content)) return;
  const { unbacked, dropped } = discipline.planProblems(run, session.data.projectDir);
  const list = (xs) => xs.slice(0, 5).map((x) => `"${String(x).slice(0, 120)}"`).join('; ');
  const open = (session.data.todos || []).filter((x) => !String(x.id || '').startsWith('follow-up-') && (x.status === 'pending' || x.status === 'in_progress')).map((x) => x.content);
  const notDone = [...unbacked, ...dropped, ...((run.todoNudges || 0) >= 2 || atCap ? open : [])];
  if (!notDone.length) return;
  run.planLabeled = true;
  const label = `\n\n> **DROPs:** these plan steps were not done: ${list(notDone)}${notDone.length > 5 ? ` and ${notDone.length - 5} more` : ''}. The work described above is not finished.`;
  message.content.push({ type: 'text', text: label });
  session.emit('notice', { label, message: `${notDone.length} plan step(s) were not done: the reply's claim is not complete.` });
}

/**
 * The plan gate refused the agent's edit and it is finishing anyway: nothing it describes was written. Without
 * this, a refused edit left the run "unedited", so no other check fired and a false "done" went straight through.
 */
function refusedEditFindings(session, t, findings, message) {
  const { run } = t;
  if (!(run.planBlocks || run.editRefused) || run.edited) return;
  if ((run.refusedEditNudges || 0) >= 2) {
    // The model still claims the work without having written anything: tell the user plainly, in the reply.
    if (!run.noChangeLabeled && Array.isArray(message?.content)) {
      run.noChangeLabeled = true;
      const label = '\n\n> **DROPs:** no file was changed in this reply. The edit was never made, so the work described above is not done.';
      message.content.push({ type: 'text', text: label });
      // The reply has already streamed to the screen: say it there too.
      session.emit('notice', { label, message: 'No file was changed in this reply: the edit was never made, so the work it describes is not done.' });
    }
    return;
  }
  run.refusedEditNudges = (run.refusedEditNudges || 0) + 1;
  findings.push(run.planBlocks
    ? '[DROPs plan first] Your edit was refused because there is no plan yet, so no file has changed: nothing you described '
      + 'was done. Call `todo_write` with the steps, then make the change and check it. Do not tell the user it is done.'
    : '[DROPs no change made] Your edit was refused (see the tool error), so no file has changed: nothing you described was done. '
      + 'Fix what the error says (for example read the file first), make the change, and check it. Do not tell the user it is done.');
  session.emit('notice', { internal: true, message: 'The agent tried to finish although its edit was refused and nothing changed; sending it back.' });
}

/** Whether the completion audit / cross-model gate should review this final answer. */
function auditEligibility(session, t, msg) {
  const { s, run, signal } = t;
  const gateOn = typeof s.crossModelGate === 'boolean'
    ? s.crossModelGate
    : new Set(providers.fusionPool(s).map((c) => c.family)).size >= 2;
  const alreadyVerified = s.completionAudit !== true && s.crossModelGate !== true
    && run.verifiedAfterEdit && run.lastVerify === 'pass' && run.completionTestFingerprint
    && (run.nudges || 0) <= (run.lastChecked ? 1 : 0) && !run.uiIssue && !run.diagErrors.size && !session.data.unresolvedIssues?.length
    && !(session.data.requirements || []).some((req) => req.status !== 'verified')
    && run.completionTestFingerprint === sourceFingerprint(session.data.projectDir);
  // Switched on by the user, it runs for every change; the limits are for the automatic choice.
  const switchedOn = s.completionAudit === true || (s.crossModelGate === true && s.completionAudit !== false);
  const eligible = !msg && run.edited && (run.audits || 0) < 2 && (switchedOn || (run.toolCalls || 0) >= 6) && !signal.aborted
    && !alreadyVerified
    && (switchedOn || (s.completionAudit !== false && session.data.mode === 'yolo' && (run.editedFiles.size >= 3 || !run.verifiedAfterEdit)));
  return { eligible, gateOn };
}

/** Single-model completion audit. Returns a nudge message or null. */
async function selfAudit(session, t, replyText) {
  const { s, run, signal } = t;
  run.audits = (run.audits || 0) + 1;
  const critic = providers.criticModelFor(t.opts.model, s);
  const verdict = await session.auditCompletion(t.text, replyText, critic, signal);
  signal.throwIfAborted();
  if (!(verdict && verdict.done === false && verdict.remaining.length)) return null;
  const reviewKind = critic === t.opts.model ? 'A self-review' : 'An independent review';
  session.emit('notice', { internal: true, message: `Completion audit: ${verdict.remaining.length} part(s) of the task are not done; sending the agent back.` });
  session.autoLesson('Before the final answer, compare the finished work against every requirement in the task; partial work or placeholder pages are not done.', 'completion-audit');
  return `[DROPs completion audit] ${reviewKind} of the task and the project found it is not finished:\n${verdict.remaining.map((r) => `- ${r}`).join('\n')}\nDo this remaining work now (real implementations, no placeholders), verify it, and only then finish.`;
}

function recordGateDecision(session, run, entry) {
  session.data.gateDecisions.push(entry);
  if (session.data.gateDecisions.length > 20) session.data.gateDecisions = session.data.gateDecisions.slice(-20);
  run.gateDecision = entry;
}

/** Ends the turn with a worker-vs-critic escalation written to the transcript. */
function emitGateEscalation(session, escText, escPayload, notice) {
  session.data.messages.push({ role: 'assistant', content: [{ type: 'text', text: escText.trim() }] });
  session.emit('iteration-start', {});
  session.emit('block-start', { index: 0, blockType: 'text' });
  session.emit('text-delta', { index: 0, text: escText.trim() });
  session.emit('block-stop', { index: 0 });
  session.emit('gate-verdict', escPayload);
  session.emit('notice', { internal: true, message: notice });
}

/** Applies a cross-model gate verdict. Returns { msg } to send the agent back, or { stop: true } to end the turn. */
function applyGateVerdict(session, t, sel, verdict, replyText) {
  const { run } = t;
  const model = t.opts.model;
  const workerFailed = run.lastVerify === 'fail' || run.diagErrors.size > 0;
  const entry = {
    at: Date.now(), workerModel: model, workerFamily: sel.workerFamily,
    criticModel: sel.model, criticFamily: sel.criticFamily, mode: sel.mode,
    verdict: verdict.done ? 'done' : 'not_done', remaining: verdict.remaining || [],
  };
  recordGateDecision(session, run, entry);
  if (verdict.done && workerFailed) {
    entry.verdict = 'escalated';
    const workerClaim = run.lastVerify === 'fail' ? 'Verification failed' : `Diagnostic errors in ${[...run.diagErrors.keys()].join(', ')}`;
    const escPayload = {
      ...entry, escalated: true,
      workerClaim: `${model}: ${workerClaim}`,
      criticFindings: `${sel.model}: Critic reported done, contradicting worker verification.`,
    };
    const escText = `\n\n[Cross-model gate escalation]\n- Worker (${model}): ${workerClaim}\n- Critic (${sel.model}): Critic reported done, contradicting worker verification.`;
    emitGateEscalation(session, escText, escPayload, `Cross-model gate escalated: ${escPayload.workerClaim} vs ${escPayload.criticFindings}`);
    return { stop: true };
  }
  if (!verdict.done && verdict.remaining.length && run.audits >= 2) {
    entry.verdict = 'escalated';
    const escPayload = {
      ...entry, escalated: true,
      workerClaim: `${model}: Claimed task complete — ${String(replyText || '').slice(0, 180)}`,
      criticFindings: `${sel.model}: ${verdict.remaining.join('; ')}`,
    };
    const escText = `\n\n[Cross-model gate escalation]\n- Worker (${model}): ${String(replyText || '').slice(0, 180)}\n- Critic (${sel.model}): ${verdict.remaining.join('; ')}`;
    emitGateEscalation(session, escText, escPayload, `Cross-model gate escalated after 2 audits: ${model} claimed done, ${sel.model} found ${verdict.remaining.length} remaining item(s).`);
    return { stop: true };
  }
  if (!verdict.done && verdict.remaining.length) {
    const reviewKind = sel.mode === 'cross-family' ? 'An independent review' : 'A same-family review';
    session.emit('notice', { internal: true, message: `Completion audit (${sel.model}): ${verdict.remaining.length} part(s) of the task are not done; sending the agent back.` });
    session.autoLesson('Before the final answer, compare the finished work against every requirement in the task; partial work or placeholder pages are not done.', 'completion-audit');
    return { msg: `[DROPs completion audit (${sel.mode}: ${sel.model})] ${reviewKind} of the task and the project found it is not finished:\n${verdict.remaining.map((r) => `- ${r}`).join('\n')}\nDo this remaining work now (real implementations, no placeholders), verify it, and only then finish.` };
  }
  session.emit('gate-verdict', entry);
  return {};
}

const REVIEW_LIMIT_MS = 60_000, REVIEWER_REST_MS = 10 * 60_000, SECOND_REVIEWER_MS = 20_000;
const restingReviewers = new Map(); // model -> until when it is not asked again

/**
 * Asks the reviewer. One that fails is replaced by the next; one that is silent for 20 seconds gets the next one beside
 * it and the first verdict counts, so an overloaded service does not hold up a finished task. A reviewer that was
 * replaced rests for a while, unless it still answered first: slow is not the same as down.
 */
async function askReviewers(session, t, first, replyText, resting) {
  const { s, signal } = t;
  const stop = new AbortController();
  const ask = async (sel) => {
    const limited = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(REVIEW_LIMIT_MS)]);
    const verdict = await session.auditCompletion(t.text, replyText, sel.model, limited);
    return { sel, verdict, error: session.auditError };
  };
  const rest = () => restingReviewers.set(first.model, Date.now() + REVIEWER_REST_MS);
  const other = () => providers.criticSelectionFor(t.opts.model, s, { has: (model) => model === first.model || resting.has(model) });
  const withVerdict = async (asked) => { const a = await asked; if (!a.verdict) throw new Error('no verdict'); return a; };
  let timer;
  try {
    const main = ask(first);
    const silent = new Promise((resolve) => { timer = setTimeout(() => resolve(null), SECOND_REVIEWER_MS); });
    let answer = await Promise.race([main, silent]);
    if (!answer) {
      const next = other();
      if (next.model) {
        const second = ask(next);
        answer = await Promise.any([withVerdict(main), withVerdict(second)]).catch(() => second);
        if (answer.sel !== first) rest();
      } else answer = await main;
    } else if (!answer.verdict && answer.error) {
      rest();
      const next = other();
      if (next.model) answer = await ask(next);
    } else if (!answer.verdict) answer = await ask(first); // unreadable answer: once more
    signal.throwIfAborted();
    return answer;
  } finally {
    clearTimeout(timer);
    stop.abort(); // the reviewer that is no longer needed
  }
}

/** Cross-model gate: a critic from another model family judges the work. */
async function crossModelGate(session, t, replyText) {
  const { s, run } = t;
  const resting = { has: (model) => (restingReviewers.get(model) || 0) > Date.now() };
  const first = providers.criticSelectionFor(t.opts.model, s, resting);
  let sel = first.model ? first : providers.criticSelectionFor(t.opts.model, s); // all resting: ask the best one anyway
  session.data.gateDecisions ||= [];
  if (sel.mode === 'unavailable' || !sel.model) {
    const entry = {
      at: Date.now(), workerModel: t.opts.model, workerFamily: sel.workerFamily,
      criticModel: null, criticFamily: null, mode: 'unavailable', verdict: 'skipped', remaining: [],
    };
    recordGateDecision(session, run, entry);
    session.emit('notice', { message: 'Cross-model gate skipped: work was not independently checked (no second model configured).' });
    session.emit('gate-verdict', entry);
    return {};
  }
  run.audits = (run.audits || 0) + 1;
  const answer = await askReviewers(session, t, sel, replyText, resting);
  sel = answer.sel;
  const { verdict, error } = answer;
  if (!verdict) {
    const entry = {
      at: Date.now(), workerModel: t.opts.model, workerFamily: sel.workerFamily,
      criticModel: sel.model, criticFamily: sel.criticFamily, mode: sel.mode,
      verdict: 'unavailable', remaining: [],
    };
    recordGateDecision(session, run, entry);
    session.emit('notice', { message: `Completion audit unavailable (${sel.model}${error ? `: ${error}` : ''}); independent check did not run.` });
    session.emit('gate-verdict', entry);
    return {};
  }
  return applyGateVerdict(session, t, sel, verdict, replyText);
}

/**
 * What every guard still finds when the answer stands. Each guard sends the model back only once or twice; when it
 * gives up, its finding must not vanish: it is written into the reply, so a false "done" never passes silently.
 * Only guards that already sent the model back are listed (the ones that are off or did not apply say nothing).
 */
function givenUpFindings(session, t, replyText) {
  const { s, run } = t;
  const out = [];
  if (run.userReportedBug && !run.edited && run.bugNudges && CLAIMS_FIXED.test(replyText)) {
    out.push('the reported bug: no file was changed, so the fix described above was not made');
  }
  if (run.claimNudges && !out.length && claimsWithoutWork(run, t.text, replyText)) out.push('no file was changed and no command ran in this turn');
  if (run.edited && run.lastVerify === 'fail' && run.failNudged) {
    out.push('the last check failed and was not passed again after a fix (any claim that it was already failing was not proven)');
  } else if (run.edited && !run.verifiedAfterEdit && run.verifyNudges) {
    out.push(`no test, build or type-check passed after the last change (${[...run.editedFiles].slice(0, 3).map((f) => require('node:path').basename(String(f))).join(', ')}): it was not checked`);
  }
  if (run.userReportedBug && run.edited && run.verifiedAfterEdit && !run.ranBehaviorCheck && run.behaviorNudges) {
    out.push('the reported behaviour was not tested: only a build or compile check ran');
  }
  if (run.uiDirty && run.uiNudges && session.uiCheckOn?.(s)) {
    out.push('the changed pages were never opened in a browser');
  }
  if (run.lastChecked && !(session.data.verificationChecks || []).some((c) => (c.checkedAt || 0) >= (run.startedAt || 0) && /\btmp-check\./.test(c.display || ''))) {
    out.push('the adversarial last check (tmp-check) was requested but never run');
  }
  return out;
}

/** Writes what the guards still find into the reply (once per run), and says it on screen too. */
function givenUpLabel(session, t, message, replyText) {
  const { run } = t;
  if (run.givenUpLabeled || !Array.isArray(message?.content)) return;
  const open = givenUpFindings(session, t, replyText);
  if (!open.length) return;
  run.givenUpLabeled = true;
  // The refused-edit label already says nothing changed: do not say it twice.
  const list = run.noChangeLabeled ? open.filter((x) => !/no file was changed/.test(x)) : open;
  if (!list.length) return;
  if (list.some((x) => /no file was changed/.test(x))) run.noChangeLabeled = true;
  const label = `\n\n> **DROPs:** not done or not checked:\n${list.map((x) => `> - ${x}`).join('\n')}\n>\n> Treat the claims above with care.`;
  message.content.push({ type: 'text', text: label });
  session.emit('notice', { label, message: `The reply stands, but ${list.length} thing(s) were not done or not checked: ${list[0].slice(0, 90)}${list.length > 1 ? '…' : ''}` });
}

const MAX_NUDGES = 8;
/** The same message answered twice with words alone: a third time brings nothing but the cost of the request. */
const MAX_IGNORED = 2;
/** Whether the model did anything since it was last sent back. A plan ticked off is no work. */
function workedSince(session) {
  for (const m of [...session.data.messages].reverse()) {
    if (!Array.isArray(m.content)) continue;
    if (m.role === 'user' && m.content.some((b) => b.type === 'text' && b.text.startsWith('[DROPs'))) return false;
    if (m.role === 'assistant' && m.content.some((b) => b.type === 'tool_use' && b.name !== 'todo_write')) return true;
  }
  return true;
}

/** A test that was red before this request is no fault of the work, and the user hears about it from DROPs. */
function oldFailureLabel(session, t, message) {
  const old = t.run.oldFailures;
  if (!old?.length || t.run.oldFailuresLabeled || !Array.isArray(message?.content)) return;
  t.run.oldFailuresLabeled = true;
  const label = `\n\n> **DROPs:** ${old.length === 1 ? '1 test still fails' : `${old.length} tests still fail`}, and it was so before this request too: ${old.slice(0, 5).join(', ')}.`;
  message.content.push({ type: 'text', text: label });
  session.emit('notice', { label, aside: true, message: `Failed before this request too: ${old.slice(0, 5).join(', ')}` });
}

/** Finishing with a problem the browser showed and the agent never fixed: the user is told, not misled. */
function uiIssueLabel(session, t, message) {
  const { run } = t;
  if (!run.uiIssue || run.uiIssueLabeled || !Array.isArray(message?.content)) return;
  run.uiIssueLabeled = true;
  const label = `\n\n> **DROPs:** the page still shows a problem the agent did not fix: ${run.uiIssue}. The work described above is not finished.`;
  message.content.push({ type: 'text', text: label });
  session.emit('notice', { label, message: `The page still shows an unfixed problem (${run.uiIssue.slice(0, 100)}): the reply's claim is not true yet.` });
}

/** The headline of each check in a send-back message ("[DROPs UI check] The browser showed…"), shortened. */
function checkHeadlines(msg) {
  return [...String(msg || '').matchAll(/\[DROPs[^\]]*\][^\n]*/g)]
    .map((m) => { const line = m[0].replace(/\s+/g, ' ').trim(); const end = line.search(/(?<=[.!?])\s/); return (end > 0 ? line.slice(0, end) : line).slice(0, 180); })
    .slice(0, 3);
}

/**
 * The model was sent back as often as allowed and still says it is done. Its reply stands (DROPs never loops
 * forever), but every problem DROPs still knows of is written into it: a false "done" is never passed silently.
 */
function capLabels(session, t, message) {
  const { run } = t;
  if (!Array.isArray(message?.content)) return;
  if ((run.planBlocks || run.editRefused) && !run.edited && !run.noChangeLabeled) {
    run.noChangeLabeled = true;
    const label = '\n\n> **DROPs:** no file was changed in this reply. The edit was never made, so the work described above is not done.';
    message.content.push({ type: 'text', text: label });
    session.emit('notice', { label, message: 'No file was changed in this reply.' });
  }
  uiIssueLabel(session, t, message);
  oldFailureLabel(session, t, message);
  planFollowUpLabel(session, t, message, true);
  if (run.capLabeled) return;
  run.capLabeled = true;
  const open = checkHeadlines(run.lastNudgeMsg);
  if (!open.length) return;
  const label = `\n\n> **DROPs:** this reply was sent back ${run.nudges} times and the last check still found:\n${open.map((x) => `> - ${x}`).join('\n')}\n>\n> The work described above is not verified.`;
  message.content.push({ type: 'text', text: label });
  session.emit('notice', { label, message: `Sent back ${run.nudges} times; the reply still has open problems (${open.length}): it is labeled, not passed.` });
}

// Sent back for one detail, a small model ends with a reply about that detail alone; the user asked for a shop page
// and reads "fixed the header overlap".
const WHOLE_ANSWER = '\n\n[DROPs] The user does not see the reply you just wrote: your next one replaces it. When this is settled, write the final answer about the whole task (what you made or changed, how to open or use it, what you checked), not only about this point.';

/** Whether the project's code was changed after a check failed; a mistake in the agent's own check script needs no regression test. */
function fixedProjectCode(session, run) {
  const commands = [...(run.failCounts?.keys() || [])].join(' ');
  return !run.failCounts?.size || [...(run.fixedFiles || [])].some((f) => fs.existsSync(path.resolve(session.data.projectDir, f)) && !commands.includes(path.basename(f)));
}

// A rule that covers more than the cases a test lists: "every name", "jekono input", "never twice".
const COVERING_RULE = /\b(?:every|everything|whatever|whichever|any|anything|all|always|never|each|nothing (?:else|more|other)|no other|no matter|regardless|(?:ignor\w*|regard to|differ\w* (?:only )?in) (?:upper |lower |letter )?case|case.?insensitiv\w*|shob|sob|shobkichu|protiti|protita|prottek|jekono|je kono|jai hok|kokhono|shobshomoy)\b|(?:সব|প্রতিটি|প্রত্যেক|যেকোনো|যে কোনো|সবসময়|সবসময়|কখনো)/i;
// "Make it fast, same results": the code from before is the measure, and no test of the project has to exist for it.
const SAME_AS_BEFORE = /\bsame (?:results?|outputs?|answers?|behaviou?rs?)\b|\b(?:result|output|kaj|fol)\w* (?:jeno )?(?:ager moto|ek-?i|same)\b|\b(?:without|not) chang(?:e|ing) (?:\w+ ){0,4}(?:results?|outputs?|behaviou?rs?)\b|ফলাফল (?:একই|আগের মতো)/i;
// Situations a normal test never meets, and the bullet that makes the throwaway script meet them.
/** @type {[RegExp, string][]} */
const SITUATIONS = [
  [/\b(?:two|both|several|multiple|many|duita|duto|koyekta)\s+(?:\w+\s+)?(?:windows?|tabs|process(?:es)?|instances|users|clients|workers|requests|threads)\b|\b(?:at once|at the same (?:time|moment)|concurren\w*|(?:in|run\w*) parallel|simultaneous\w*|race conditions?|eksathe|ek ?shathe)\b|একসাথে/i,
    '- really runs at the same time what the request says can happen at the same time: start 2 real processes (or send the requests together, not one after another), each making 30 changes, then count that all 60 are there;'],
  [/\b(?:crash\w*|power (?:cut|loss|failure)|battery|half[- ](?:written|finished)|(?:is|gets|was) killed|dies|interrupted)\b/i,
    '- stops the work in the middle: make a write fail or leave half of it in the file, start again on the same files and look that nothing older is lost, then go on working there, start once more, and look that the old and the new work are both there;'],
  [/\b(?:more|less|fewer|longer|larger|bigger|older|higher|lower|greater) than \d|\b(?:at most|at least|up to|no more than|max(?:imum)?(?: of)?|limit(?: of)?|after|within|every)\s+\d/i,
    '- goes past each number the request names (one below, exactly on it, far beyond it), reached by each kind of action that counts towards it, not only the usual one;'],
  [/\b(?:slow(?:er|ly|s)?|performance|too long|takes (?:minutes|forever|ages)|speed|memory (?:grows|leak|use|usage)|leaks?|freez\w*|hangs?|dhire|dhir|slow hoy)\b|ধীর/i,
    '- runs it with 1,000 and then with 40,000 items that all stay in use, and prints the milliseconds of both: 40 times the items may cost about 40 times the time; far more means a search inside a loop that must go;'],
  [/\b(?:refactor\w*|restructur\w*|clean(?:ing)? up the code|backwards?[- ]compatib\w*|(?:keeps?|must|should|still) (?:on )?work(?:ing|s)? (?:the same|as before|exactly|unchanged)|keep(?:s|ing)? (?:\w+ ){0,4}working|(?:without|not) (?:changing|breaking|break|change) (?:\w+ ){0,4}(?:behaviou?rs?|callers?|results?|outputs?|api)|same (?:behaviou?r|results?|outputs?) (?:as|like) (?:before|now|today)|(?:old|existing|other) callers?|ager moto(?:i)?)\b|আগের মত/i,
    '- makes the same 10 calls on the code from before your change and on the code now, and prints every difference: take the old file from git (git show HEAD:path, saved next to the new one as tmp-check-old with the same ending; DROPs removes it) or, without git, write down from what you read what each old call returned. Call it the way the callers in this project do, with fewer arguments, null and wrong values too, and with lists that hold the same item twice, two that tie, one item, none, and a mixed order;'],
];
const CODE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|py|rb|go|rs|java|kt|cs|php|swift)$/i;

// A long request has many points, and the one that is broken is seldom the one the model thinks of first.
const LONG_REQUEST = 900;
const POINT_LINE = '- goes through the request from its first sentence to its last: for each thing it asks for, one real use of the finished work from a clean start, in the order a user would do it (make, save, change, go back, combine), printing the point with OK or FAIL;';
const INPUT_LINES = [
  '- samples at most 8 representative inputs produced by the real code (not from your memory) and feeds them through what you changed;',
  '- includes the odd ones: quotes and symbols in a name, an empty value, two that look the same, letters outside English wherever text is compared, sorted or searched (é/É, ß, বাংলা), extra parts at the end;',
];

const THROWAWAY_SCRIPT = /^tmp-check(?:-old)?\.[a-z]{1,4}$/i;

/** Passing tests prove only the inputs the model chose. Once per run, it must feed its work what the real code produces. */
function lastCheck(session, t) {
  const { run } = t;
  if (run.lastChecked || !run.edited || !run.verifiedAfterEdit || run.lastVerify !== 'pass') return null;
  // However the tests were run (the shell or verify_build): a build or a type check alone proves no behaviour.
  const tested = (session.data.verificationChecks || []).some((c) => !c.failure && (c.checkedAt || 0) >= (run.startedAt || 0) && (c.tests > 0 || /\b(?:tests?|pytest|vitest|jest|mocha|rspec|phpunit)\b/i.test(c.display || '')));
  const request = [t.text, ...laterMessages(session.data), ...(session.data.requirements || []).map((r) => r.text || '')].join('\n');
  const sameAsBefore = SAME_AS_BEFORE.test(request);
  if (!tested && !sameAsBefore) return null;
  const changedCode = [...run.editedFiles].filter((f) => CODE_FILE.test(f) && !/(?:^|[\\/])tests?[\\/]|\.(?:test|spec)\./i.test(f));
  const covering = COVERING_RULE.test(request);
  const situations = SITUATIONS.filter(([when], i) => when.test(request) || (sameAsBefore && i === SITUATIONS.length - 1)).map(([, line]) => line);
  if (String(t.text || '').length >= LONG_REQUEST) situations.unshift(POINT_LINE);
  if ((!covering && !situations.length) || !changedCode.length) return null;
  const changedTests = [...run.editedFiles].filter((f) => /(?:^|[\\/])tests?[\\/]|\.(?:test|spec)\./i.test(f));
  const scopeNote = `Focus only on the changed code (${changedCode.slice(0, 5).join(', ')}${changedCode.length > 5 ? `, +${changedCode.length - 5} more` : ''}).`;
  const retestNote = changedTests.length ? `only ${changedTests[0]}` : 'only the single affected test file';
  run.lastChecked = true;
  session.emit('notice', { internal: true, message: 'Last check: DROPs asked the agent to try to break its own work once before calling it done.' });
  return `[DROPs last check] (From DROPs, not from the user: do not answer or thank this note.) ${tested ? 'The tests pass, but a test' : 'Your check passed, but it'} proves only the inputs it uses, and you chose those. Try to break the work once before calling it done.

${scopeNote} ${situations[0] === POINT_LINE ? 'Take the whole request, not only the rule you find most interesting, and write' : covering ? 'Take the rule in the request that covers the most (words like "every", "whatever", "any", "all", "always") and write' : 'Take the situation the request describes and write'} ONE short throwaway script, tmp-check.js in the project folder (or the project's own language), that:
${[...situations, ...(covering ? INPUT_LINES : [])].join('\n')}
- prints each input with OK or FAIL and what really happened, with at most 1.5 seconds per case and a 15-second total cap. When a case is slow because the work is slow on purpose (hashing a password, a waiting time), take fewer inputs; never make the work itself weaker for this script.

Run that script now (not the whole test suite) and read the output. If everything passes, finish: DROPs removes tmp-check.js itself. Only if something fails, fix it, add the failing inputs to the test, then re-run tmp-check.js and ${retestNote}.`;
}

/**
 * Removes the last check's script, so that the model does not spend a request on it. Only a file of that name in the
 * project that this turn made. With `passed`, only after its last run was good: a failed one must stay in the
 * way of "done" until the answer stands.
 */
async function removeLastCheck(session, t, passed = false) {
  const root = session.data.projectDir;
  if (!t.run.lastChecked || !t.ctx || !root) return;
  const ran = (session.data.verificationChecks || []).filter((c) => (c.checkedAt || 0) >= (t.run.startedAt || 0) && /\btmp-check\./.test(c.display || '')).at(-1);
  if (passed && (!ran || ran.failure)) return;
  // The script lies in the project folder, a copy of the old code next to the file that was changed.
  const folders = new Set([root, ...[...t.run.editedFiles].map((f) => path.dirname(path.resolve(root, f)))]);
  const names = [...folders].flatMap((dir) => { try { return fs.readdirSync(dir).map((n) => path.relative(root, path.join(dir, n))); } catch { return []; } });
  // Its age alone does not prove that the agent made a file: it must also have named it in a call of this turn.
  const calls = session.data.messages.slice(t.ctx.turn?.msgIndex || 0).filter((m) => m.role === 'assistant' && Array.isArray(m.content))
    .flatMap((m) => m.content).filter((b) => b.type === 'tool_use').map((b) => JSON.stringify(b.input || {})).join('\n');
  for (const name of new Set(names.filter((n) => THROWAWAY_SCRIPT.test(path.basename(n)) && calls.includes(path.basename(n))))) {
    try {
      const prep = await tools.prepare(t.ctx, 'delete_file', { path: name });
      if (!prep.madeHere) continue;
      await prep.run();
      require('./agent-tool-exec').trackEdit(session, { u: { name: 'delete_file', input: { path: name } }, run: t.run }, prep, [name], false, '');
    } catch { /* the file stays: that is no reason to stop the answer */ }
  }
  if (passed) settleCheckSteps(session);
}

/** Plan steps about the script alone ("run tmp-check.js", "clean it up") are done once it passed and is gone; one that names another file is not. */
function settleCheckSteps(session) {
  const files = (text) => String(text || '').match(/[\w./\\-]+\.[a-z]\w{0,4}\b/gi) || [];
  const open = (session.data.todos || []).filter((x) => x.status !== 'completed' && files(x.content).length && files(x.content).every((f) => THROWAWAY_SCRIPT.test(path.basename(f))));
  if (!open.length) return;
  for (const x of open) x.status = 'completed';
  session.emit('todos', { todos: session.data.todos });
}

/** The last check, given as soon as the plan is ticked off: after the final answer it costs that answer a second time. */
function earlyLastCheck(session, t, uses, ticked = false) {
  if (t.run.light || t.s?.autoVerify === false || isPlanMode(session.data.mode) || isReviewMode(session.data.mode) || (t.run.nudges || 0) >= MAX_NUDGES) return null;
  const plan = ticked ? session.data.todos : uses.filter((u) => u.name === 'todo_write').at(-1)?.input?.todos;
  if (!Array.isArray(plan) || !plan.length || !plan.every((x) => x.status === 'completed')) return null;
  return lastCheck(session, t);
}

/** The work is fine, only the words are not the user's: said once, and not counted as work that was sent back. */
function askForLanguage(session, t, replyText) {
  const { s, run } = t;
  if (!(!run.languageNudged && (!s.responseLanguage || s.responseLanguage === 'auto') && banglish.wrongLanguage(t.text, replyText))) return false;
  run.languageNudged = true;
  session.emit('answer-superseded', {});
  session.emit('notice', { internal: true, message: 'The answer was not in the language of the user; asking for the same answer in Banglish.' });
  session.data.messages.push({ role: 'user', content: [{ type: 'text', text: '[DROPs] The user wrote Banglish (Bangla in Latin letters) and does not see the reply you just wrote. Write the same answer again in Banglish, short and in plain words, not in English and not in Hindi. Example of the language: "Kaj shesh. Login ekhon thik moto kaj kore, karon bhul naam-ta thik korechi." Keep code, file names and numbers as they are. Call no tool.' + banglish.instead(replyText) }] });
  return true;
}

/**
 * Light mode has no checks of its own, but a claim that DROPs knows to be false is not passed on: "all tests pass" after a
 * test run that failed, or "done" when nothing was written. Said once; if the answer stays, the user reads it below it.
 */
function lightTruth(session, t, message, replyText) {
  const { run } = t;
  const falsePass = run.lastVerify === 'fail' && CLAIMS_PASS.test(replyText) && !MENTIONS_FAIL.test(replyText), nothing = claimsWithoutWork(run, t.text, replyText);
  if (!falsePass && !nothing) return false;
  if (run.lightNudged) {
    const label = `\n\n> **DROPs:** ${falsePass ? 'the last test run failed, although the answer says that the tests pass' : 'no file was changed and no command ran in this reply'}. The work described above is not done.`;
    message.content.push({ type: 'text', text: label });
    session.emit('notice', { label, message: falsePass ? 'The last test run failed.' : 'No file was changed in this reply.' });
    return false;
  }
  run.lightNudged = true;
  session.emit('answer-superseded', {});
  session.data.messages.push({ role: 'user', content: [{ type: 'text', text: `[DROPs truth guard] ${falsePass ? 'The last check you ran failed, yet your answer says that the tests pass. Fix the cause and run it again, or report the failure as it is.' : 'Your answer says it is done, but you changed no file and ran no command, so nothing has changed. Do the work now with your tools. If nothing had to change, say so.'}` }] });
  return true;
}

/**
 * Runs every completion guard on a final answer. Returns 'continue' when the agent was sent back
 * with a nudge, 'break' when a gate escalation ended the turn, or null when the answer stands.
 */
async function verifyCompletion(session, t, message) {
  const { s, run } = t;
  if (run.light) {
    const said = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    return lightTruth(session, t, message, said) || askForLanguage(session, t, said) ? 'continue' : null;
  }
  if (!(s.autoVerify !== false && !isPlanMode(session.data.mode) && !isReviewMode(session.data.mode))) return null;
  // Sent back as often as allowed: the reply stands, but what is still wrong is said in it, never silently passed.
  if (run.nudges >= MAX_NUDGES) { capLabels(session, t, message); return null; }
  const replyText = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  await removeLastCheck(session, t, true);
  const findings = [];
  await verificationFindings(session, t, replyText, findings);
  answerFindings(session, t, replyText, findings);
  evidenceFindings(session, t, findings);
  refusedEditFindings(session, t, findings, message);
  const images = [];
  await selfCheckFindings(session, t, findings, images);
  await mcpLookFindings(session, t, findings, images);
  uiAndPlanFindings(session, t, replyText, findings);
  await integrationFindings(session, t, findings);
  planFollowUpFindings(session, t, findings);
  askedFindings(session, t, findings);
  neverWiredFindings(session, t, findings);
  weakTestFindings(session, t, findings);
  let msg = findings.length ? findings.join('\n\n') : null;
  // Completion audit / Cross-Model Gate: an independent reviewer call judges whether the whole task is done.
  const { eligible, gateOn } = auditEligibility(session, t, msg);
  if (eligible && !gateOn) {
    msg = await selfAudit(session, t, replyText) || msg;
  } else if (eligible && gateOn) {
    const gate = await crossModelGate(session, t, replyText);
    if (gate.stop) return 'break';
    if (gate.msg) msg = gate.msg;
  }
  msg ||= lastCheck(session, t);
  if (!msg && askForLanguage(session, t, replyText)) return 'continue';
  if (!msg) {
    planFollowUpLabel(session, t, message);
    uiIssueLabel(session, t, message);
    oldFailureLabel(session, t, message);
    givenUpLabel(session, t, message, replyText);
    return null;
  }
  // The evidence check counts its own repeats: a model that is told four times to run a check does run it.
  run.ignored = msg === run.lastNudgeMsg && !msg.includes('[DROPs evidence check]') && !workedSince(session) ? (run.ignored || 0) + 1 : 0;
  if (run.ignored >= MAX_IGNORED) { capLabels(session, t, message); return null; }
  run.nudges++;
  run.lastNudgeMsg = msg;
  msg += WHOLE_ANSWER;
  session.emit('answer-superseded', {});
  run.lastNudgeReply = replyText.trim().toLowerCase();
  if (run.nudges >= 3) run.escalate('verification guard still failing');
  const selfCheckShown = images.length && /\[DROPs (?:checked the page itself\]|looked at the result in |played the scene itself\]|opened the pictures you saved\])/.test(msg);
  session.data.messages.push({ role: 'user', content: [{ type: 'text', text: msg }, ...(selfCheckShown ? await session.asSeen(images, t.opts.model, t.signal) : [])] });
  return 'continue';
}

module.exports = { uiAndPlanFindings, answerFindings, playedFindings, askedFindings, neverWiredFindings, integrationFindings, lastCheck, removeLastCheck, earlyLastCheck, auditCompletion, verifyCompletion, auditEligibility, selfCheckFindings, refusedEditFindings, planFollowUpFindings, planFollowUpLabel, capLabels, givenUpFindings, givenUpLabel, mcpLookFindings, MAX_NUDGES };
