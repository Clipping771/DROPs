// /context — per-category token breakdown (system prompt, dynamic context, tools, messages, window).
const providers = require('./providers');

function blockChars(b) {
  if (!b) return 0;
  if (typeof b === 'string') return b.length;
  if (b.type === 'text') return String(b.text || '').length;
  if (b.type === 'thinking') return String(b.thinking || '').length;
  if (b.type === 'tool_use') return String(b.name || '').length + JSON.stringify(b.input || {}).length;
  if (b.type === 'tool_result') return typeof b.content === 'string' ? b.content.length : (b.content || []).reduce((n, x) => n + blockChars(x), 0); // a picture in it is no text
  if (b.type === 'image') return 4000; // rough ~1k token budget per image
  return JSON.stringify(b).length;
}

/**
 * Estimates per-category token usage for a session and formats a readable breakdown.
 * @param {any} session AgentSession (or mock with data, settings(), stableSystemPrompt, dynamicPromptContext, toolDefs)
 * @param {string} [modelOverride]
 */
function contextBreakdown(session, modelOverride = '') {
  const data = session?.data || {};
  const settings = session?.settings?.() || {};
  const model = modelOverride || data.model || settings.defaultModel || 'claude-sonnet-4-6';

  let stableSystem = '';
  let dynamicContext = '';
  let toolsJson = '[]';
  try { stableSystem = session?.stableSystemPrompt?.(model) || ''; } catch {}
  try { dynamicContext = session?.dynamicPromptContext?.(model, '') || ''; } catch {}
  try {
    const loadedMcp = data.activeRun?.loadedMcp ? new Set(data.activeRun.loadedMcp) : new Set();
    toolsJson = JSON.stringify(session?.toolDefs?.(model, loadedMcp) || []);
  } catch {}

  const cats = {
    systemPrompt: Math.round(stableSystem.length / 4),
    projectContext: Math.round(dynamicContext.length / 4),
    tools: Math.round(toolsJson.length / 4),
    userMessages: 0,
    assistantText: 0,
    toolCalls: 0,
    toolResults: 0,
    summaries: 0,
    images: 0,
  };

  for (const m of data.messages || []) {
    const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content || '') }];
    if (m._summary || m._summaryAck) {
      cats.summaries += Math.round(blocks.reduce((s, b) => s + blockChars(b), 0) / 4);
      continue;
    }
    for (const b of blocks) {
      const tok = Math.round(blockChars(b) / 4);
      if (b?.type === 'image') { cats.images += 1; cats.userMessages += tok; }
      else if (b?.type === 'tool_use') cats.toolCalls += tok;
      else if (b?.type === 'tool_result') cats.toolResults += tok;
      else if (m.role === 'assistant') cats.assistantText += tok;
      else cats.userMessages += tok;
    }
  }

  const totalEstimated = cats.systemPrompt + cats.projectContext + cats.tools + cats.userMessages + cats.assistantText + cats.toolCalls + cats.toolResults + cats.summaries;
  const reportedContext = data.usage?.context || 0;
  const windowTokens = providers.contextWindow(model, settings) || 200000;
  const used = reportedContext > 0 ? reportedContext : totalEstimated;
  const pct = Math.min(100, Math.round((used / Math.max(1, windowTokens)) * 100));
  const freeTokens = Math.max(0, windowTokens - used);

  const fmt = (n) => `${n.toLocaleString('en-US')} tok`;
  const lines = [
    `Model: ${model} (${pct}% of ${fmt(windowTokens)} used · ${fmt(freeTokens)} free)`,
    reportedContext > 0 ? `Provider-reported context: ${fmt(reportedContext)}` : null,
    '',
    `System prompt:      ${fmt(cats.systemPrompt)}`,
    `Project & memory:   ${fmt(cats.projectContext)}`,
    `Tool definitions:   ${fmt(cats.tools)}`,
    `User messages:      ${fmt(cats.userMessages)}${cats.images ? ` (${cats.images} image${cats.images === 1 ? '' : 's'})` : ''}`,
    `Assistant text:     ${fmt(cats.assistantText)}`,
    `Tool calls:         ${fmt(cats.toolCalls)}`,
    `Tool results:       ${fmt(cats.toolResults)}`,
    cats.summaries ? `Compacted summaries:${fmt(cats.summaries)}` : null,
    `Estimated total:    ${fmt(totalEstimated)}`,
  ].filter((x) => x !== null);

  return { model, categories: cats, totalEstimated, reportedContext, windowTokens, freeTokens, pct, summaryText: lines.join('\n') };
}

module.exports = { contextBreakdown };
