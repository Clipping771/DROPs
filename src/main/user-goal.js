'use strict';
// What the user wants now: the request that started the work plus what they typed while it ran. A check that reads
// only the first message sends finished work back to undo the user's own correction.

const MAX_MESSAGES = 20;
const MAX_CHARS = 1000;
const REPLACES = 'A later message replaces whatever it contradicts in the task or in an earlier message; everything else still stands. '
  + 'What the user changed or withdrew is not missing.';

/** Remembers a message typed during the run, once the model has received it. Cleared by the next request. */
function noteLater(data, text) {
  const said = require('./shell').redact(String(text || '').trim()).text;
  if (said.length <= 4) return; // "ok", "yes": an answer, not a change to the task
  const goal = data.lastUserGoal ||= { text: '', at: Date.now() };
  goal.later = [...(goal.later || []), said.slice(0, MAX_CHARS)].slice(-MAX_MESSAGES);
}

const laterMessages = (data) => data?.lastUserGoal?.later || [];

/** A section for a reviewer that has the whole task already; '' when nothing was added. The newest messages are kept. */
function laterSection(data, max = 6000) {
  const kept = [];
  let room = max;
  for (const said of [...laterMessages(data)].reverse()) {
    room -= said.length + 4;
    if (room < 0 && kept.length) break;
    kept.unshift(said);
  }
  return kept.length ? `# What the user said later, while the agent worked (oldest first)\n${kept.map((said, i) => `${i + 1}. ${said}`).join('\n')}\n${REPLACES}` : '';
}

/** The goal in one line for a short prompt. The later messages keep their place when it has to be cut. */
function goalText(data, max = 1500) {
  const first = String(data?.lastUserGoal?.text || '');
  const later = laterMessages(data);
  if (!later.length) return first.slice(0, max);
  const added = later.join(' | ').slice(-Math.floor(max * 0.6));
  const joiner = first ? ' (later the user said, and this replaces what it contradicts: ' : '(the user said: ';
  return `${first.slice(0, Math.max(0, max - added.length - joiner.length - 1))}${joiner}${added})`;
}

/** The request as it is kept for helpers: the whole of it, or both ends of a very long one. */
function fullRequest(text) {
  const said = require('./shell').redact(String(text || '').trim()).text;
  return said.length > 6000 ? `${said.slice(0, 4500)}\n[…]\n${said.slice(-1500)}` : said;
}

/**
 * The running task when older messages are packed away. A very long one keeps both ends, and from the part between
 * them every listed point and everything the user ruled out; a note says that something was left out.
 */
function pinRequest(text, max = 8000) {
  const said = String(text || '');
  if (said.length <= max) return said;
  const head = said.slice(0, Math.floor(max * 0.45)), tail = said.slice(-Math.floor(max * 0.25)), middle = said.slice(head.length, said.length - tail.length);
  const { requestLimits, listItem } = require('./plan-quality');
  let points = '';
  for (const point of new Set([...requestLimits(middle), ...middle.split('\n').map(listItem).filter(Boolean)])) {
    if (points.length + point.length > max * 0.28) { points += '\n- … (more points in the full request)'; break; }
    points += `\n- ${point.slice(0, 300)}`;
  }
  return `${head}\n\n[DROPs: ${middle.length} characters of this long request are left out here.${points ? ` Points from that part:${points}` : ''}]\n\n${tail}`;
}

/** What a helper reads beside its own brief: the brief is a summary, and an exact output, name or limit is easily lost in it. */
function requestForHelper(data) {
  const request = data?.lastUserGoal?.full || data?.lastUserGoal?.text || '';
  const later = laterSection(data, 3000);
  if (!request && !later) return '';
  return `# The user's request, word for word\nYour task is one part of it. Every name, format, message and limit written here is exact.\n${[request, later].filter(Boolean).join('\n\n')}`;
}

module.exports = { noteLater, laterMessages, laterSection, goalText, fullRequest, pinRequest, requestForHelper };
