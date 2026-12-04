'use strict';

// Keep the provider's system prefix stable as the execution ledger changes.
// Attach the live state to the current request without mutating saved history or tool results.
function withLiveContext(system, messages, stableSystem, liveContext) {
  const last = messages.at(-1);
  if (!stableSystem || !liveContext || last?.role !== 'user') return { system, messages };
  const content = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content || [];
  return {
    system: stableSystem,
    messages: [...messages.slice(0, -1), { ...last, content: [...content, {
      type: 'text',
      text: `[DROPs live session state] Verify prior results against the workspace before claiming completion.\n<session_state>\n${liveContext}\n</session_state>`,
    }] }],
  };
}

module.exports = { withLiveContext };
