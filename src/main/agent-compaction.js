// Context compaction for AgentSession: replaces older messages with a model-written summary so long
// sessions stay inside the token budget. Extracted from agent.js; AgentSession.compact() delegates here.
const providers = require('./providers');
const ctxEngine = require('./context');
const { buildExecutionLedger } = require('./agent-evidence');
const { writeProgress } = require('./agent-instructions');

const SUMMARY_PREFIX = '[Context summary of the earlier conversation — older messages were compacted]';
// In-turn compaction: messages kept verbatim, and how long a turn must be before it can be compacted.
const IN_TURN_KEEP = 6;
const IN_TURN_MIN_MESSAGES = 16;

/** Index of the first message to keep verbatim, or null when there is nothing worth compacting. */
function compactionCut(msgs, lastTurn, reason, inTurn) {
  let cut;
  if (reason === 'manual') cut = msgs.length;
  else if (inTurn) {
    cut = Math.max(0, msgs.length - IN_TURN_KEEP);
    let back = cut;
    while (back > 1 && msgs[back].role !== 'assistant') back--;
    if (msgs[back]?.role === 'assistant') cut = back;
    else {
      while (cut < msgs.length && msgs[cut].role !== 'assistant') cut++;
      if (cut >= msgs.length) return null;
    }
  } else cut = lastTurn?.msgIndex ?? msgs.length;
  return cut <= 2 ? null : cut;
}

/** The running task's own words, carried over verbatim by an in-turn compaction. */
function pinnedTaskText(msgs, lastTurn, cut, inTurn) {
  const taskMsg = inTurn && lastTurn?.msgIndex != null && lastTurn.msgIndex < cut ? msgs[lastTurn.msgIndex] : null;
  let taskText = taskMsg ? (typeof taskMsg.content === 'string' ? taskMsg.content : (taskMsg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')).trim() : '';
  if (!taskText && inTurn) {
    if (lastTurn?.taskText) taskText = lastTurn.taskText;
    else if (msgs[0]?._summary) {
      const prevSummary = (msgs[0].content || []).map((b) => b.text || '').join('\n');
      const m = prevSummary.match(/## Current task \(verbatim — still in progress\)\n([\s\S]*?)(?:\n\n<session_state>|$)/);
      if (m) taskText = m[1].trim();
    }
  }
  return taskText;
}

/**
 * Replaces older messages with a summary. `inTurn` compacts inside the running task: the latest
 * IN_TURN_KEEP messages stay verbatim (starting at an assistant message so every tool result keeps
 * its tool call), and the task text is carried over word for word.
 */
async function compactSession(session, opts, signal, reason, { inTurn = false } = {}) {
  const data = session.data;
  const msgs = data.messages;
  const lastTurn = data.turns[data.turns.length - 1];
  const cut = compactionCut(msgs, lastTurn, reason, inTurn);
  if (cut == null) return false;
  const head = msgs.slice(0, cut);
  const tail = msgs.slice(cut);
  let preCompactNote = '';
  const hooks = session.activeHooks || [];
  if (hooks.some((h) => h.event === 'PreCompact')) {
    const r = await require('./hooks').runHooks(hooks, 'PreCompact', session.hookPayload({ reason, messages: head.length, inTurn }), { cwd: session.data.projectDir, signal });
    for (const n of r.notes) session.emit('notice', { message: `Hook: ${n}` });
    // Only the user's own /compact can be held back: without the automatic one a long chat no longer fits into the model.
    if (r.blocked && reason === 'manual') {
      session.emit('notice', { message: `Compaction cancelled by PreCompact hook: ${r.reason}` });
      return false;
    }
    if (r.blocked) r.context.push(r.reason);
    if (r.context.length) preCompactNote = `\n\n<pre_compact_hook>\n${r.context.join('\n\n')}\n</pre_compact_hook>`;
  }
  session.emit('compact-start', { reason, messages: head.length });
  // What stands in an open 3D program is read from the program, not remembered by the summarizer.
  const scene = require('./craft-3d').standsNote(session._activeRunState);
  const stateLines = [...buildExecutionLedger(data), ...(scene ? [scene] : [])];
  const stateNote = stateLines.length ? `\n\n<session_state>\n${stateLines.join('\n')}\n</session_state>` : '';
  const focus = String(opts.compactFocus || '').trim().slice(0, 1000);
  const focusNote = focus ? `\n\n<user_focus>\nThe user asks to keep above all: ${focus}\n</user_focus>` : '';
  // The working model writes the summary: everything older than the last few messages becomes this text, so
  // it must keep what the main model understood, not what the cheapest model in the family made of it.
  const summary = await session.trackModelRequest('Context summary', (onModel) => providers.complete({
    model: opts.model, system: ctxEngine.SUMMARY_SYSTEM, activity: 'Context summary',
    sessionId: data.id, turnIndex: data.turns.length - 1, workload: data.bitGuardrails ? 'bit' : 'chat',
    ...(providers.providerOf(opts.model) === 'ollama' ? {} : { effort: 'medium' }),
    deps: session.deps, signal,
    prompt: `Compress this coding session transcript into the handoff document.${stateNote}${focusNote}${preCompactNote}\n\n<transcript>\n${ctxEngine.transcriptText(head, Math.min(400_000, providers.contextWindow(opts.model, session.settings?.() || {}) * 2))}\n</transcript>`,
    onModel, onUsage: (usage, model) => session.accountSubUsage(usage, model),
  }), signal);
  signal.throwIfAborted();
  if (!summary) throw new Error('Compaction produced an empty summary.');
  // The task being worked on and the session state are copied exactly, not left to the summarizer.
  const taskText = pinnedTaskText(msgs, lastTurn, cut, inTurn);
  if (inTurn && lastTurn && taskText) lastTurn.taskText = taskText;
  // What the files offer each other stands on the disk: copied from there, never summed up from memory.
  let names = ''; try { if (inTurn) { const o = require('./code-outline'); names = [o.assetsOutline(data), o.changedOutline(data)].filter(Boolean).join('\n\n## '); } } catch { /* the summary stands without it */ }
  const pinned = `${taskText ? `\n\n## Current task (verbatim — still in progress)\n${require('./user-goal').pinRequest(taskText)}` : ''}${stateNote}${names ? `\n\n## ${names}` : ''}`;
  data.archive.push(...head.filter((m) => !m._summary && !m._summaryAck));
  if (data.archive.length > 400) data.archive = data.archive.slice(-400);
  const summaryMsg = { role: 'user', content: [{ type: 'text', text: `${SUMMARY_PREFIX}\n\n${summary}${pinned}` }], _summary: true };
  // In a turn the kept tail starts with an assistant message, so no acknowledgement goes in between.
  data.messages = inTurn
    ? [summaryMsg, ...tail]
    : [summaryMsg, { role: 'assistant', content: [{ type: 'text', text: 'Understood. I have the context from the summary and will continue from there.' }], _summaryAck: true }, ...tail];
  const offset = inTurn ? 1 : 2;
  for (const t of data.turns) t.msgIndex = t.msgIndex == null || t.msgIndex < cut ? null : t.msgIndex - cut + offset;
  // The running turn still owns its file snapshot; keep msgIndex null so rewind does not wipe the summary.
  if (inTurn && lastTurn) lastTurn.msgIndex = null;
  data.compactions.push({ at: Date.now(), summary, archived: head.length, reason: inTurn ? 'auto-in-turn' : reason });
  data.usage.context = Math.round((summaryMsg.content[0].text.length + ctxEngine.transcriptText(tail).length) / 4);
  session.save(true);
  session.emit('compacted', { summary, reason, archived: head.length, usage: data.usage });
  return true;
}

/**
 * Compacts automatically once the context passes `compactAt`. Earlier turns go first; a single long
 * task that alone outgrows the budget is compacted inside the turn (the task text and the latest
 * steps are kept verbatim). A failed compaction is retried after 30 s and never fails the turn.
 */
async function maybeAutoCompact(session, { turn, opts, signal, run, compactAt }) {
  if (session.steerQueue.length || !(session.data.usage.context > compactAt) || Date.now() < (run.retryCompactionAt || 0)) return;
  const minInTurnMsgs = compactAt <= 16384 ? 6 : IN_TURN_MIN_MESSAGES;
  const inTurn = !(turn.msgIndex > 2) && session.data.messages.length - (turn.msgIndex ?? 0) > minInTurnMsgs;
  if (!(turn.msgIndex > 2 || inTurn)) return;
  const controller = new AbortController();
  session.autoCompaction = controller;
  try {
    const compactSignal = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(120_000)]);
    if (await session.compact(opts, compactSignal, 'auto', { inTurn })) {
      if (session.data.projectDir) writeProgress(session.data.projectDir, session.data);
    }
  } catch (e) {
    if (signal.aborted) throw e;
    run.retryCompactionAt = Date.now() + 30_000;
    if (!controller.signal.aborted) session.emit('notice', { internal: true, message: `Context compaction failed (${e.message}); continuing with the full context.` });
  } finally {
    session.autoCompaction = null;
  }
}

module.exports = { SUMMARY_PREFIX, IN_TURN_KEEP, IN_TURN_MIN_MESSAGES, compactionCut, compactSession, maybeAutoCompact };
