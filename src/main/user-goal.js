'use strict';
// What the user wants now: the request that started the work plus what they typed while it ran. A check that reads
// only the first message sends finished work back to undo the user's own correction.

const MAX_MESSAGES = 20;
const MAX_CHARS = 4000;
const REPLACES = 'A later message replaces whatever it contradicts in the task or in an earlier message; everything else still stands. '
  + 'What the user changed or withdrew is not missing.';

/** Remembers a message typed during the run, once the model has received it. Cleared by the next request. */
function noteLater(data, text) {
  const said = require('./shell').redact(String(text || '').trim()).text;
  if (data.lastUserGoal?.planOnly && require('./turn-guards').continuationKind(said)) planAgreed(data.lastUserGoal);
  if (said.length <= 4) return; // "ok", "yes": an answer, not a change to the task
  const goal = data.lastUserGoal ||= { text: '', at: Date.now() };
  const tests = require('./test-guard');
  if (tests.wantsTestsKept(said)) goal.keepTests = true;
  else if (goal.keepTests && tests.mayChangeTests(said)) goal.keepTests = false;
  goal.later = [...(goal.later || []), pinRequest(said, MAX_CHARS)].slice(-MAX_MESSAGES);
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

/** The request as it is kept for helpers: the whole of it, or both ends of a very long one with the points and limits between them. */
function fullRequest(text) {
  const said = require('./shell').redact(String(text || '').trim()).text;
  return pinRequest(said, 6000);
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

// "Make a plan. Do not write code yet.", "plan banao, ekhono code likho na", "শুধু প্ল্যান দাও": the plan is the work of this turn.
const PLAN = /\b(?:plan|planning|proposal|design|porikolpona)\b|প্ল্যান|প্লান|পরিকল্পনা/iu;
const NOT_YET = [
  /\b(?:do not|don['’]t|without|no need to)\s+(?:\w+\s+){0,2}?(?:writ(?:e|ing)|start(?:ing)?|cod(?:e|ing)|implement(?:ing)?|build(?:ing)?|creat(?:e|ing)|chang(?:e|ing)|edit(?:ing)?|mak(?:e|ing))\b[^.!?\n]{0,40}\b(?:yet|for now|right now|until i|till i|before i|now)\b/i,
  /\b(?:do not|don['’]t|without)\s+(?:write|writing|start|starting)\s+(?:any\s+|the\s+)?(?:code|coding|implementation)\b/i,
  /\bno code(?: yet| for now)?\s*(?:[.!,;]|$)/i,
  /\b(?:ekhon|ekhono|ekhoni|ekhuni|akhon|akhono|akhoni)\b[^.!?\n]{0,30}\b(?:code|kaj|file|likh\w*|bana\w*|shuru|suru|start|implement)\b[^.!?\n]{0,20}\b(?:na|nah)\b/i,
  /\bcode\s+(?:likh\w*|kor\w*|start\s+kor\w*|shuru\s+kor\w*)\s+(?:na|nah)\b/i,
  /(?:এখন|এখনই|এখনো|এখনও)\s[^।.!?\n]{0,30}(?:কোড|কাজ|লিখ|লেখ|বানা|শুরু)[^।.!?\n]{0,20}\s(?:না|নয়)(?![\p{L}\p{M}])/iu,
  /কোড\s+(?:লিখ|লেখ|কর)[\p{L}\p{M}]*\s+না(?![\p{L}\p{M}])/iu,
];
const JUST_A_PLAN = /\bplan only\b|\b(?:only|just)\s+(?:(?:make|write|give|show|create|want|need)\s+(?:me\s+)?)?(?:a\s+|the\s+)?plan\b(?!\w)|\b(?:shudhu|sudhu|shudu|sudu|kebol|khali)\s+(?:ekta\s+)?plan\b|(?:শুধু|কেবল)\s+(?:একটা\s+|একটি\s+)?(?:প্ল্যান|প্লান|পরিকল্পনা)/iu;

/** Whether the user wants a plan now and the work only after their word. */
function wantsPlanOnly(text) {
  const said = String(text || '');
  return said.length < 6000 && (JUST_A_PLAN.test(said) || (PLAN.test(said) && NOT_YET.some((r) => r.test(said))));
}

// "Why does it fail? Do not change anything.", "karon ta bolo, kichu bodlabe na", "কিছু বদলাবে না". Not "do not change anything else".
const NO_CHANGE = [
  /\b(?:do not|don['’]t|without)\s+(?:chang(?:e|ing)|edit(?:ing)?|modify(?:ing)?|touch(?:ing)?)\s+(?:anything|any (?:code|files?)|the code|my code)\b(?!\s+(?:else|other|outside|in|about|except|more|unless|that|which|yet|until))/i,
  /(?<!\b(?:onno|onnno|ar|aar|baki|r)\s)\b(?:kichu|kisu|kichui|kisui|kono\s*kichu|code)\s+(?:bodla(?:be|ba|bo|bi|ben|io|iyo|yo|o)|(?:change|edit|fix|thik)\s+(?:koro|korba|korbe|korben|korbi|korio|koiro|koris))\s+(?:na|nah)\b/i,
  /(?<!(?:অন্য|আর|বাকি)\s)(?:কিছু|কিছুই|কোড)\s+(?:বদলা|পাল্টা|(?:পরিবর্তন|চেঞ্জ|এডিট|ঠিক)\s+কর)[\p{L}\p{M}]*\s+না(?![\p{L}\p{M}])/iu,
  // "code e haat dio na", "kono file touch koro na", "kono change korba na", "no changes", "কোডে হাত দিও না"
  /(?<!\b(?:onno|onnno|ar|aar|baki|r)\s)\b(?:code|(?:kono|kichu|any)\s*(?:file|code|kichu)?|[\w/-]+\.\w{1,4})\s*(?:e|te|ta|er)?\s+(?:haat|hat)\s+(?:di|de|la)\w*\s+(?:na|nah)\b/i,
  /(?<!\b(?:onno|onnno|ar|aar|baki|r)\s)\b(?:code|kono\s+(?:file|code)|kichu)\s*(?:e|te|ta)?\s+(?:(?:touch|modify|update|poriborton)\s+(?:kor|koi)\w*|dhor\w*)\s+(?:na|nah)\b/i,
  /\bkono\s+(?:change|edit|poriborton)\s+(?:kor|koi)\w*\s+(?:na|nah)\b/i,
  /\bno (?:code )?(?:changes?|edits?)\s*(?:[.!,;]|$)/i,
  /(?<!(?:অন্য|আর|বাকি)\s)(?:কোডে|কিছুতে|কোনো ফাইলে|কোন ফাইলে)\s+হাত\s+(?:দি|দে)[\p{L}\p{M}]*\s+না(?![\p{L}\p{M}])/iu,
  /(?:কোনো|কোন)\s+(?:পরিবর্তন|চেঞ্জ|এডিট)\s+(?:কর|কো)[\p{L}\p{M}]*\s+না(?![\p{L}\p{M}])/iu,
];
// "Just explain how it works", "shudhu bujhao", "শুধু ব্যাখ্যা করো": an explanation and nothing else.
const JUST_EXPLAIN = /^\s*(?:please\s+|can you\s+)?(?:just|only)\s+(?:explain|describe|tell me)\b|\b(?:shudhu|sudhu|shudu|sudu|kebol|khali)\s+(?:amake\s+)?(?:bujh?a\w*|bujhiye|explain|bolo|bolen|byakkha)\b|(?:শুধু|কেবল)\s+(?:আমাকে\s+)?(?:বুঝ|বোঝ|ব্যাখ্যা|বলো|বলেন)/iu;
const ASKS = /\?|\b(?:why|what|how|where|which|explain|tell|show|check|review|find|look|keno|kno|ki|karon|bolo|bol|dekho|dekhao|janao|bujhao)\b|কেন|কী|কি|কারণ|বলো|বল|দেখ|জানাও|বুঝ/iu;
const ORDERS = /(?:^|[.!?\n]\s*)(?:(?:please|then|and|now)\s+)*(?:add|create|make|build|implement|write|update|change|fix|refactor|rename|remove|delete)\b|\b(?:banao|banaw|add koro|thik kore|fix kore)\b|বানাও|ঠিক করে/iu;

// "login thik koro", "button ta lal koro": work is wanted beside the explanation.
const BANGLISH_ORDER = /\b(?!(?:explain|check|review|byakkha|touch|describe|bornona)\b)\w+\s+koro\b(?!\s+(?:na|nah)\b)|\b(?:likho|banao|bosao|lagao)\b(?!\s+(?:na|nah)\b)|(?:ঠিক|লাল|যোগ|তৈরি)\s+করো(?!\s+না)/iu;

/** Whether the user only wants an answer, and nothing in the project may change. */
function wantsNoChange(text) {
  const said = String(text || '');
  return said.length < 6000 && (JUST_EXPLAIN.test(said) || (NO_CHANGE.some((r) => r.test(said)) && ASKS.test(said))) && !ORDERS.test(said.replace(/\b(?:do not|don['’]t)\s+\w+/gi, '')) && !BANGLISH_ORDER.test(said);
}

/** The user has agreed to the plan: "do not write code yet" is over, and no helper may still read it. */
function planAgreed(goal) {
  if (!goal?.planOnly) return;
  for (const key of ['text', 'full']) if (goal[key]) goal[key] += '\n(The user has agreed to the plan since then: carry it out now. That no code was wanted yet is over.)';
  if (goal.limits) goal.limits = goal.limits.filter((limit) => !NOT_YET.some((r) => r.test(limit)) && !JUST_A_PLAN.test(limit));
  goal.planOnly = false;
}

module.exports = { wantsNoChange, wantsPlanOnly, planAgreed, noteLater, laterMessages, laterSection, goalText, fullRequest, pinRequest, requestForHelper };
