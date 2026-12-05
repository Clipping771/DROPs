'use strict';

const { statusQuestionLanguage } = require('../shared/mid-run-intent');
const DEFAULT_SESSION_TITLE = 'New session';
const LIMIT = 64;
const greeting = /^(?:(?:hi+|hey+|hello|yo|good morning|good evening|salam|assalamu\s*alaikum|হাই|হ্যালো|সালাম|আসসালামু\s*আলাইকুম)(?:\s+(?:drops|there|bro|bhai|vai|ভাই))?)(?:[\s,!.?।:]+|$)/i;
const acknowledgement = /^(?:ok(?:ay)?|yes|yep|no|sure|thanks?|thank you|continue|go ahead|go on|proceed|do it|run it|try again|can you help(?: me)?|i need help|how are you|thik ache|chaliye jao|ঠিক আছে|ধন্যবাদ|কেমন আছো|চালিয়ে যাও|চালিয়ে যাও)$/i;
const compact = (text) => String(text || '').replace(/\s+/g, ' ').trim();

function titleFromPrompt(prompt) {
  for (const line of String(prompt || '').split(/\r?\n/)) {
    const text = compact(line).replace(greeting, '').trim();
    if (!/[\p{L}\p{N}]/u.test(text) || acknowledgement.test(text.replace(/[.?!…।]+$/, '').trim()) || statusQuestionLanguage(text)) continue;
    const chars = Array.from(text);
    if (chars.length <= LIMIT) return text;
    const prefix = chars.slice(0, LIMIT - 1).join('');
    const lastSpace = prefix.lastIndexOf(' ');
    return (lastSpace >= LIMIT / 2 ? prefix.slice(0, lastSpace) : prefix).trimEnd() + '…';
  }
  return '';
}

function isPlaceholderTitle(title) {
  const text = compact(title);
  return !text || text === DEFAULT_SESSION_TITLE || !titleFromPrompt(text);
}

function userPrompts(data) {
  if (data.turns?.length) return data.turns.map((turn) => turn.text);
  return [...(data.archive || []), ...(data.messages || [])].filter((entry) => entry.role === 'user')
    .map(({ content }) => typeof content === 'string' ? content : content?.find((block) => block.type === 'text')?.text);
}

function resolveSessionTitle(data, prompt = '') {
  const current = data.title;
  if (data.titleSource === 'manual') return current;
  const worktreePrefix = data.worktree?.branch ? `[${data.worktree.branch}] ` : '';
  const placeholder = worktreePrefix + DEFAULT_SESSION_TITLE;
  const titleBody = worktreePrefix && current?.startsWith(worktreePrefix) ? current.slice(worktreePrefix.length) : current;
  if (titleBody && !isPlaceholderTitle(titleBody)) return current;

  const history = userPrompts(data);
  // Legacy titles have no provenance. Only repair a low-information name the
  // old auto-namer could have copied from the opening prompt.
  if (titleBody && titleBody !== DEFAULT_SESSION_TITLE
    && titleBody !== compact(history[0]).slice(0, LIMIT)) return current;

  for (const entry of [...history, prompt]) {
    const title = titleFromPrompt(entry);
    if (title) return worktreePrefix + title;
  }
  return placeholder;
}

module.exports = { DEFAULT_SESSION_TITLE, isPlaceholderTitle, resolveSessionTitle };
