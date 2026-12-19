// @ts-check
'use strict';

// How the main process takes the user's decisions. A click in DROPs is the decision: nothing asks a second
// time (the owner chose this on 2026-12-19). main.js wires these to IPC handlers; tests drive them directly.

/** agent:permission. Passes the answer on an approval card to the waiting agent; false when it cannot apply. */
function answerPermission(agent, reqId, decision, feedback) {
  if (!agent?.pending.get(reqId)) return false;
  const note = String(feedback || '').slice(0, 2000);
  if (decision === 'deny') return agent.respond(reqId, 'deny', note);
  if (String(reqId).endsWith(':ask') && ['answer', 'skip'].includes(decision)) return agent.respond(reqId, decision, note);
  if (!['allow', 'always', 'always-prefix'].includes(decision)) return false;
  const request = agent.permissionDetails.get(reqId);
  // A dangerous action is allowed once at a time, never "always".
  if (!request || (request.dangerous && decision !== 'allow')) return false;
  return agent.respond(reqId, decision, '');
}

/**
 * Full Auto (yolo) switches on without a confirmation prompt: the owner chose this (2026-12-18), as in
 * Claude Code and similar tools. Choosing Full Auto in the mode menu is the decision.
 */
function createYoloGate() {
  const confirmed = new Set();
  async function ensure(id) {
    confirmed.add(id);
    return true;
  }
  return {
    ensure,
    has: (id) => confirmed.has(id),
    forget: (id) => confirmed.delete(id),
    /** session:setOptions. Applies model/effort/mode; Full Auto also clears approvals already waiting. */
    async setOptions(agent, id, opts = {}) {
      if (opts.mode === 'yolo' && !await ensure(id)) throw new Error('Full Auto (yolo) mode was not approved.');
      for (const k of ['model', 'effort', 'mode']) if (opts[k]) agent.data[k] = opts[k];
      if (opts.mode === 'yolo') agent.skipPendingApprovals();
      agent.save();
      return true;
    },
    /** agent:send. Resolves to an error message when a yolo turn was refused, else null. */
    async checkSend(agent, id, opts) {
      if ((opts?.mode === 'yolo' || agent.data.mode === 'yolo') && !await ensure(id)) return 'Full Auto (yolo) mode was not approved.';
      return null;
    },
  };
}

module.exports = { answerPermission, createYoloGate };
