// @ts-check
'use strict';

// Main-process gates for settings and modes that let the agent act without per-action prompts.
// main.js wires these to IPC handlers; tests drive them directly with a fake confirmNative.

/** Settings that start programs, send data off the machine, or widen what runs unattended. */
const EXECUTABLE_SETTINGS = [
  'mcpServers', 'hooks', 'afterEditCommand', 'allowProjectMcp', 'allowCommands', 'denyCommands',
  'customProviders', 'customBaseUrl', 'healSentryUrl', 'healOtelUrl',
  'sandboxImage', 'computerUse',
];

/** True for an empty URL or one that points at this machine. */
function isLoopbackUrl(u) {
  if (!u) return true;
  try {
    const h = new URL(String(u)).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '127.0.0.1' || h === '::1';
  } catch { return false; }
}

/** Names of the settings in `patch` that need native confirmation before they are saved. */
function executableSettingChanges(patch, previous) {
  const changed = EXECUTABLE_SETTINGS.filter((key) => key in patch
    && JSON.stringify(patch[key]) !== JSON.stringify(previous[key] ?? (key === 'mcpServers' ? {} : '')));
  if ('ollamaUrl' in patch && patch.ollamaUrl !== previous.ollamaUrl && !isLoopbackUrl(patch.ollamaUrl)) changed.push('ollamaUrl');
  if ('lmstudioUrl' in patch && patch.lmstudioUrl !== previous.lmstudioUrl && !isLoopbackUrl(patch.lmstudioUrl)) changed.push('lmstudioUrl');
  if (patch.mode === 'yolo' && previous.mode !== 'yolo') changed.push('mode=yolo');
  if (patch.autonomousMode === true && previous.autonomousMode !== true) changed.push('autonomousMode=true');
  return changed;
}

/**
 * Full Auto (yolo) needs a native confirmation once per session per app run. The set lives in memory
 * only, so a session saved in yolo mode asks again after a restart.
 * @param {(message: string, detail: string, actionLabel?: string) => Promise<boolean>} confirmNative
 */
function createYoloGate(confirmNative) {
  const confirmed = new Set();
  async function ensure(id) {
    if (confirmed.has(id)) return true;
    const ok = await confirmNative(
      'Enable Full Auto (yolo) mode for this session?',
      'Full Auto runs ordinary shell commands, file edits, and web fetches without per-action prompts.',
      'Enable Full Auto',
    );
    if (ok) confirmed.add(id);
    return ok;
  }
  return {
    ensure,
    has: (id) => confirmed.has(id),
    forget: (id) => confirmed.delete(id),
    /** session:setOptions. Throws when yolo was refused; otherwise applies model/effort/mode. */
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

module.exports = { EXECUTABLE_SETTINGS, isLoopbackUrl, executableSettingChanges, createYoloGate };
