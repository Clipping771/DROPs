// Deterministic turn-level intent and anti-stall guards for AgentSession.

/** Detect short continuation prompts ("continue", "resume", "chalao", etc.) that should resume the latest user goal. */
function isContinuationPrompt(text) {
  const s = String(text || '').trim().toLowerCase().replace(/[.!?]+$/g, '');
  // What the Continue button of a plan sends. Taken as a new request, it replaced the user's real one.
  if (s === 'continue and finish the remaining tasks in the execution plan') return true;
  if (!s || s.length > 40) return false;
  return /^(continue|resume|proceed|go on|keep going|carry on|next|chalao|chala|kor|koro|taratari|abar|baki|finish it|do it)$/i.test(s);
}

/** Detect when the user reports a live bug, reversed behavior, or broken feature. */
function isUserBugReport(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  return /\b(not working|doesn'?t work|does not work|still broken|broken|reversed|inverted|wrong direction|ulta|kaj korche na|kaj kore na|baal kaj|bug|glitch|stuck|crash(?:ing|ed)?|fix (?:all|this|the|it|them|kor|koro))\b/i.test(s);
}

/** Detect unhelpful AI fatigue, sleep, or giving-up filler instead of actually debugging. */
function isFatigueOrRefusal(text) {
  const s = String(text || '');
  return /\b(khub e klanto|khub klanto|i(?:['’]m| am) (?:(?:very|too|so|completely|really) )?(?:tired|exhausted)|ghumiye jan|ghumiye por|go to sleep|beshi kichu korte parchi na|cannot do anything more|ar parchi na)\b/i.test(s);
}

/** Detect when an assistant reply repeats the immediately preceding assistant reply without progress. */
function isRepeatedAssistantReply(replyText, prevAssistantReply) {
  const norm = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const cur = norm(replyText);
  const prev = norm(prevAssistantReply);
  if (cur.length < 40 || prev.length < 40) return false;
  if (cur === prev) return true;
  const prefixLen = Math.min(220, cur.length, prev.length);
  return prefixLen >= 80 && cur.slice(0, prefixLen) === prev.slice(0, prefixLen);
}

module.exports = {
  isContinuationPrompt,
  isUserBugReport,
  isFatigueOrRefusal,
  isRepeatedAssistantReply,
};
