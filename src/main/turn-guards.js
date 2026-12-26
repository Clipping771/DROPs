// Deterministic turn-level intent and anti-stall guards for AgentSession.

// One list for everything that asks "is this only go on, or a new request?". Bangla letters such as "য়" have two
// spellings, so both the message and these words are brought to the same one first.
const plainWords = (text) => String(text || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}'’]+/gu, ' ').replace(/’/g, "'").replace('দয়া করে'.normalize('NFC'), '').trim();
const oneOf = (list) => new RegExp(`^(?:${plainPatterns(list)})$`, 'u');
const plainPatterns = (list) => list.map((x) => x.normalize('NFC')).join('|');
/** Said around the point: politeness, "yes", "now", "the work", "the plan". Without a verb they start nothing. */
const FILLERS = new Set(['please plz pls now ok okay okey yes yeah yep sure hae ha haa hya hyan ji accha acha achha vai bhai bro then tahole ekhon akhon kaj kajta kaj-ta kajti ta ti the',
  'work job task plan planta planti this that it just so and to ar r sir boss tumi apni amar হ্যাঁ হ্যা জি জ্বি আচ্ছা ওকে ভাই এখন কাজ কাজটা কাজটি প্ল্যান প্ল্যানটা পরিকল্পনা পরিকল্পনাটা তাহলে তুমি আর'].join(' ').normalize('NFC').split(' '));
const YES = oneOf(['.*(?:^| )(?:ok|okay|okey|yes|yeah|yep|sure|hae|haa?|hya|hyan|ji|accha|acha|achha|thik ache|thik ase|হ্যাঁ|হ্যা|জি|জ্বি|আচ্ছা|ঠিক আছে|ওকে)(?: .*)?']);
const GO_ON = oneOf(['continue(?: (?:koro?|koren|korun|korte thako|working|with|from there|where you left off))?', 'resume(?: koro?)?', 'proceed', 'go on', 'keep (?:going|working|at)', 'carry on', 'move on', 'next(?: step)?', 'finish(?: up| rest| remaining| everything| all)?', '(?:do|complete) (?:rest|remaining|everything|all)',
  '(?:cha|ca)l(?:iy|i|y)e (?:jao|ja|jan|jaw|jaben|geo)', '(?:cha|ca)l(?:ao|aw|a|an)', '(?:cha|ca)lat[ei] thak(?:o|en|un)', 'kort[ei] thak(?:o|en|un)', 'egiye (?:jao|ja|jan|jaw)', 'agao', '(?:baki|rest)(?: ?(?:gula|gulo|tuku|shob|sob|ta))*(?: (?:o|e))?(?: (?:shesh |sesh )?(?:koro?|koren|korun|kore (?:dao|den|felo)))?', '(?:sh|s)esh (?:koro?|koren|korun|kore (?:dao|den|felo))', 'taratari(?: koro?)?',
  'চালিয়ে (?:যাও|যা|যান|যাবেন)', 'চালাও', 'চালান', 'চালু রাখো', '(?:চালাতে|করতে) থাক(?:ো|েন|ুন)', 'এগিয়ে (?:যাও|যান)', 'কন্টিনিউ(?: কর(?:ো|েন|ুন))?', '(?:বাকি|বাকিটা|বাকিটুকু|বাকিগুলো|বাকিগুলা)(?: সব)?(?: (?:শেষ )?(?:কর(?:ো|েন|ুন)|করে (?:দাও|দেন|ফেলো)))?', 'শেষ (?:কর(?:ো|েন|ুন)|করে (?:দাও|দেন|ফেলো))']);
/** Agreement to what was just proposed: the request stays the same, but only an approved plan may start from it. */
const DO_IT = oneOf(['do', 'do so', 'go ahead', 'start', 'begin', 'kor', 'koro', 'koren', 'korun', 'kore (?:dao|den|felo)', '(?:abar |again )?(?:sh|s)uru (?:koro?|koren|korun|kore (?:dao|den))', 'start again', 'abar(?: koro?)?', 'again',
  'কর', 'কর(?:ো|েন|ুন)', 'করে (?:দাও|দেন|ফেলো)', '(?:আবার )?শুরু (?:কর(?:ো|েন|ুন)|করে (?:দাও|দেন))', 'আবার(?: কর(?:ো|েন|ুন))?']);

/**
 * What a short message without anything new in it means, in English, Banglish or Bangla.
 * @returns {'go-on' | 'do-it' | 'yes' | null} null: the message says something of its own
 */
function continuationKind(text) {
  const said = plainWords(text);
  if (!said || said.length > 60 || /\?|؟/.test(String(text))) return null;
  // "Thik ache" is agreement, "thik koro" asks for a repair.
  const rest = said.replace(/(?:^| )(?:thik (?:ache|achhe|ase)|ঠিক আছে)(?= |$)/u, ' ').trim().split(' ').filter((word) => !FILLERS.has(word)).join(' ');
  if (!rest) return YES.test(said) ? 'yes' : null;
  return GO_ON.test(rest) ? 'go-on' : DO_IT.test(rest) ? 'do-it' : null;
}

/** A message that resumes the latest user goal ("continue", "chaliye jao", "বাকিটা করো", "koro"). */
function isContinuationPrompt(text) {
  // What the Continue button of a plan sends. Taken as a new request, it replaced the user's real one.
  if (/^continue and finish the remaining tasks in the execution plan[.!]*$/i.test(String(text || '').trim())) return true;
  const kind = continuationKind(text);
  return kind === 'go-on' || kind === 'do-it';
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
  continuationKind,
  isContinuationPrompt,
  isUserBugReport,
  isFatigueOrRefusal,
  isRepeatedAssistantReply,
};
