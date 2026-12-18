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
      // Background, not an instruction: a bare "verify before claiming completion" made models answer a greeting
      // with a workspace report. The completion guards still enforce verification when work is claimed done.
      text: `[DROPs live session state] Background from earlier work in this session, for reference only. Answer the user's message above; use this only if it is relevant, and check it against the workspace before relying on it.\n<session_state>\n${liveContext}\n</session_state>`,
    }] }],
  };
}

// Keep the checkpoint and subsequent section updates on the same historic user
// messages so prompt-caching providers can reuse those bytes across requests.
function projectExecutionLedger(messages, sections, state) {
  const last = messages.at(-1);
  if (last?.role !== 'user') return null;
  const current = new Map();
  let remaining = 8000;
  for (const [name, text] of Object.entries(sections)) {
    if (remaining <= 0) break;
    const value = text.slice(0, remaining);
    current.set(name, value);
    remaining -= value.length + 2;
  }
  const existing = state.entries || new Map();
  const previous = state.sections || new Map();
  const retained = new Set(messages);
  let updates = [...current].filter(([name, value]) => previous.get(name) !== value);
  let cleared = [...previous.keys()].filter((name) => !current.has(name));
  const updateChars = updates.reduce((sum, [, value]) => sum + value.length, 0);
  const reset = !existing.size || [...existing.keys()].some((message) => !retained.has(message))
    || ((updates.length || cleared.length) && (existing.size >= 5 || (state.chars || 0) + updateChars > 12000));
  if (reset) {
    existing.clear();
    state.chars = 0;
    updates = [...current];
    cleared = [];
  }
  if (updates.length || cleared.length || (reset && previous.size)) {
    const instruction = reset
      ? '[DROPs execution ledger checkpoint] These sections replace earlier ledger records. Verify results against the workspace.'
      : '[DROPs execution ledger update] Replace only the sections listed below. Keep all other sections from earlier ledger records.';
    const text = [instruction, ...updates.map(([name, value]) => `Section ${name}\n${value}`),
      ...cleared.map((name) => `Clear section ${name}`)].join('\n\n');
    const blocks = existing.get(last) || [];
    existing.set(last, [...blocks, { type: 'text', text }]);
    state.chars = (state.chars || 0) + text.length;
  }
  state.entries = existing;
  state.sections = current;
  if (!existing.size) return messages;
  return messages.map((message) => {
    const blocks = existing.get(message);
    if (!blocks) return message;
    const content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content || [];
    return { ...message, content: [...content, ...blocks] };
  });
}

// Keep the full results in the saved transcript. Replace a duplicate only when its
// full, identical result is still present earlier in this provider request.
function compactRepeatedReads(messages) {
  const calls = new Map();
  const reads = new Map();
  let savedChars = 0;
  const projected = messages.map((message) => {
    if (!Array.isArray(message.content)) return message;
    if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type !== 'tool_use' || block.name !== 'read_file' || typeof block.input?.path !== 'string') continue;
        const { path, offset, limit, pages, raw } = block.input;
        calls.set(block.id, JSON.stringify([path, offset ?? 1, limit ?? 2000, pages, !!raw]));
      }
      return message;
    }
    if (message.role !== 'user') return message;
    let changed = false;
    const content = message.content.map((block) => {
      if (block.type !== 'tool_result') return block;
      const key = calls.get(block.tool_use_id);
      calls.delete(block.tool_use_id);
      if (!key || block.is_error || typeof block.content !== 'string' || block.content.length < 2048) return block;
      const prior = reads.get(key);
      if (prior?.content !== block.content) {
        reads.set(key, block);
        return block;
      }
      const reference = `[DROPs] This read returned the same text as the earlier read_file result (${prior.tool_use_id}) for this path and range. Use that result.`;
      if (reference.length >= block.content.length) return block;
      savedChars += block.content.length - reference.length;
      changed = true;
      return { ...block, content: reference };
    });
    return changed ? { ...message, content } : message;
  });
  return { messages: savedChars ? projected : messages, savedChars };
}

// Keep recent tool results and all failures verbatim. Older successful logs
// remain readable from the original session transcript.
function excerptOlderLogs(messages) {
  const calls = new Set();
  let savedChars = 0;
  const projected = messages.map((message, index) => {
    if (!Array.isArray(message.content) || index >= messages.length - 6) return message;
    if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type === 'tool_use' && ['shell', 'powershell', 'process_output'].includes(block.name)) calls.add(block.id);
      }
      return message;
    }
    if (message.role !== 'user') return message;
    let changed = false;
    const content = message.content.map((block) => {
      if (block.type !== 'tool_result' || !calls.delete(block.tool_use_id) || block.is_error
        || typeof block.content !== 'string' || block.content.length <= 12_000) return block;
      const excerpt = block.content.slice(0, 2000)
        + `\n\n[DROPs] Middle of this output omitted from context. Use read_tool_output with tool_call_id "${block.tool_use_id}" to read it.\n\n`
        + block.content.slice(-2000);
      if (excerpt.length >= block.content.length) return block;
      savedChars += block.content.length - excerpt.length;
      changed = true;
      return { ...block, content: excerpt };
    });
    return changed ? { ...message, content } : message;
  });
  return { messages: savedChars ? projected : messages, savedChars };
}

module.exports = { withLiveContext, projectExecutionLedger, compactRepeatedReads, excerptOlderLogs };
