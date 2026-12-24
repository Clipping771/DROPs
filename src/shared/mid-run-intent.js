'use strict';

(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else window.MidRunIntent = factory();
})(function () {
// Recognize local status replies and questions promoted from the queue.
const actionStart = /^(?:(?:and|then|also)\s+|(?:please|actually)[\s,]+|(?:can|could|would)\s+(?:you|we)\s+|i\s+(?:want|need)\s+(?:you\s+)?to\s+)*(?:fix|solve|repair|debug|patch|edit|modify|change|update|add|create|build|rebuild|implement|write|remove|delete|refactor|rename|install|run|rerun|re-run|test|deploy|commit|push|revert|undo|stop|cancel|make|restyle|redesign|polish|replace|check|review|inspect|use|keep|skip|switch to|don['’]t|do not|avoid)\b/i;
const banglaAction = /\b(?:koro|kore\s*(?:dao|den)|banao|baniye\s*dao|dekho\s*to|chalao|dekhao|boshao|shorao|bodlao|lagao|dao)\b|(?:করো|করুন|করে\s*(?:দাও|দিন)|বানাও|চালাও|দেখো)/i;
const question = /^(?:why|what|how|when|where|which|who|is|are|does|do|did|have|has|was|were|should|could|can|would|kon|কোন)\s|^(?:tumi|apni|তুমি|আপনি)\s+(?:ki|কি|কী)\s+|^(?:please\s+)?(?:explain|tell me|can you explain)\b|^i\s+(?:need|want)\s+to\s+(?:know|understand)\b|\b(?:keno|kivabe|kibhabe|kokhon|kothay|konta|koyta|koto\s*dur|ki mone hoy|ki obostha|parbe ki)\b|\b(?:ki|kee)\s+(?:pass|fail|hobe|hoise|hoyeche|bujhso|dekhso)\b|\b(?:hoise|hoyeche|korso|korcho|dekhecho|ach[e]?|ase)\s+ki\b|(?:কেন|কীভাবে|কিভাবে|কখন|কোথায়|কোথায়|কোনটা|কয়টা|কত\s*দূর|কী মনে হয়|কি মনে হয়)|(?:কি|কী)\s+(?:হবে|হয়েছে|হয়েছে|দেখেছ|পাস|ফেল)|[?？]$/i;
const resultQuestion = /^(?:tests?|build|deploy|run)\s+(?:(?:ki\s+)?(?:pass|fail)\s+(?:hoise|hoyeche|korse|korche)|(?:hoise|hoyeche)(?:\s+ki)?|(?:status|results?)\s*(?:please)?)\s*[?!.]*$/i;

// "ki" or "koto" anywhere makes a sentence a question in Banglish, and people rarely type the question mark.
const banglaQuestion = /\b(?:ki|kee|ken|kan|keno|koto[a-z]*|koyta|koyti|koita|kobe|kokhon|kemne|kemon|kivabe|kibhabe|kothay|kothae|kon|kondike|konta|naki|kichu (?:pele|pela|paiso|paile))\b|\bache to$|(?:^|\s)(?:কি|কী|কেন|কত\S*|কয়টা|কয়টা|কবে|কখন|কেমন|কীভাবে|কিভাবে|কোথায়|কোথায়|কোন|কোনটা|নাকি)(?=\s|$)|^(?:eta|time left|how (?:long|much|many))$/i;
// "bro when will it be done": the name in front does not change what it is.
const calling = /^(?:(?:vai|bhai|bro|hey|hi|ok|okay|accha|acha|ar|and|so|but|ভাই|আচ্ছা|আর)[\s,]+)+/i;
// Said to DROPs, not asked of it: there is nothing to do.
const smallTalk = /^(?:(?:ok(?:ay)?|thanks?|thank you|thx|ty|great|nice|cool|good(?: job| work)?|perfect|awesome|well done|hi|hello|hey|salam|wait|hmm+|yes|yeah|yep|no|nah?|never ?mind|lol|wow|continue|resume|go on|keep going|ha+|hae|hya|ji|accha|acha|thik ?ache|dhonnobad|(?:onek |khub )?(?:valo|bhalo|shundor|sundor)(?: (?:hoyeche|hoise|hocche|hocce|lagche|lagse))?|vai|bhai|bro|so much|a lot|ধন্যবাদ|আচ্ছা|ঠিক আছে|হ্যাঁ|না|(?:খুব |অনেক )?(?:ভালো|সুন্দর)(?: (?:হয়েছে|হয়েছে|হচ্ছে|লাগছে))?|ভাই)(?:[\s,!.]+|$))+$/i;
const yes = /^(?:(?:yes|yeah|yep|ok(?:ay)?|sure|allow|approve|go ahead|do it|run it|ha+|hae|hya|ji|thik ?ache|koro|kore dao|dao|হ্যাঁ|ঠিক আছে|করো|করুন|করে দাও)(?:[\s,!.]+|$))+$/i;
const stop = /^(?:(?:please|vai|bhai|ekhon|ekhoni|ভাই|এখন) )?(?:stop|stop it|stop now|stop please|abort|cancel|thamo|thamao|thamun|থামো|থামাও|থামুন)(?: (?:please|now|vai|bhai|ekhon|ekhoni|ভাই|এখন))?$/;

function hasActionRequest(text) {
  const clauses = text.split(/(?:[!?।\n;,]+|\.{2,}|\.\s+|\b(?:and then|then|and please|ki holo|ki hoise)\s+)/i);
  return clauses.some((part) => actionStart.test(part.trim())) || banglaAction.test(text);
}

function normalizeQuestion(prompt) {
  return prompt.trim().toLowerCase().replace(/[?!.।…]+$/, '').trim().replace(/\s+/g, ' ');
}

function nextStepQuestionLanguage(prompt) {
  const text = normalizeQuestion(prompt);
  if (/^(?:porer (?:dhap|step) (?:ki|kee)|(?:পরের|পরবর্তী) ধাপ (?:কি|কী))$/.test(text)) return 'bn';
  if (/^(?:what(?:['’]s| is) (?:next|the next step)|next step)$/.test(text)) return 'en';
  return '';
}

function statusQuestionLanguage(prompt) {
  const nextStep = nextStepQuestionLanguage(prompt);
  if (nextStep) return nextStep;
  const text = normalizeQuestion(prompt);
  const bn = text.replace(/^(?:vai|bhai|ভাই|ekhon|এখন)[ ,]+|[ ,]+(?:vai|bhai|ভাই|ekhon|এখন)$/g, '');
  if (/^(?:(?:ki|kee|ky) (?:korcho|korchho|korco|korso|korteso|holo|hlo|hoilo|hoise|hoyese|obostha|obosta)|(?:kaj )?koto ?dur|(?:কি|কী) (?:করছ|করছো|করতেছো|করতেছ|হলো|হল|হইলো|হয়েছে|হয়েছে|অবস্থা)|(?:কাজ )?কত ?দূর)$/.test(bn)) return 'bn';
  if (/^(?:what['’]s going on|what are you doing(?: (?:right )?now)?|what happened|any (?:updates?|progress)|current status|status update|done yet)$/.test(text)) return 'en';
  return '';
}

function testResultQuestionLanguage(prompt) {
  const text = normalizeQuestion(prompt);
  if (/^(?:tests?|test suite) (?:ki |kee )?(?:pass|fail) (?:hoise|hoyeche|korse|korche)$/.test(text) ||
      /^(?:টেস্ট|টেস্টগুলো) (?:কি |কী )?(?:পাস|ফেল) (?:হয়েছে|হয়েছে|করেছে)$/.test(text)) return 'bn';
  if (/^(?:did|do|have|has) (?:the )?(?:tests?|test suite) (?:pass|fail|passed|failed)$/.test(text)) return 'en';
  return '';
}

function isStandaloneQuestion(prompt) {
  const text = prompt.trim();
  return !!statusQuestionLanguage(text) || resultQuestion.test(text) || ((question.test(text.replace(calling, '')) || banglaQuestion.test(normalizeQuestion(text))) && !isWorkRequest(text));
}

/** A time question, whoever it is for: "kotokkhon lagbe", "how long". */
function isTimeQuestion(prompt) {
  const text = normalizeQuestion(prompt).replace(calling, '');
  return text.length < 80 && !hasActionRequest(text) && /\bkoto ?(?:kkhon|khon|kkhn|(?:time|somoy|shomoy|deri|min(?:ute)?|ghonta)\b)|\bkobe (?:shesh|hobe)|\bkokhon (?:shesh|hobe)|কতক্ষণ|কত (?:সময়|সময়|দেরি)|\bhow (?:long|much (?:longer|time|more time))\b|\btime left\b|^eta$|\bwhen will (?:it|this|you) (?:be )?(?:done|finish|ready)/.test(text);
}

// A wish or a fault, told without saying what to do: "dark mode chai", "font choto", "login kaj kore na".
const wishOrFault = /\b(?:chai|lagbe|lagbo|dorkar|hobe|hoite hobe|uchit|thakbe|thakuk|hok|need(?:s|ed)?|want|should|must|instead|too|broken|missing|wrong|ugly|slow|choto|boro|beshi|kom|faltu|baje|kharap|bhul|vul|bodlano|dekha(?:y|cche|cce)|dekha jay)\b|\b(?:kore|lage|lagche|lagse|ashe|ase|hoy|hocche|hocce|jay|jacche|thake|khule|dekhay|chole|pare) ?(?:na|nah|nai|ni)\b|\b(?:doesn['’]?t|does not|isn['’]?t|is not|not working|can['’]?t|won['’]?t)\b|(?:চাই|লাগবে|দরকার|হবে|উচিত|থাকবে|ছোট|বড়|ভুল|খারাপ|দেখা যায়)(?=\s|$)|(?:করে|আসে|হয়|যায়|লাগে|লাগছে) না(?=\s|$)/i;

/** Asks for something in so many words, or says what is wrong or wanted: it belongs in the plan as it stands. */
function isClearRequest(prompt) {
  const text = normalizeQuestion(prompt);
  return isWorkRequest(prompt) && (hasActionRequest(text) || wishOrFault.test(text));
}

function isWorkRequest(prompt) {
  const text = normalizeQuestion(prompt);
  if (!text || statusQuestionLanguage(text) || resultQuestion.test(text) || stop.test(text)) return false;
  if (hasActionRequest(text)) return true;
  if (question.test(prompt.trim().replace(calling, '')) || banglaQuestion.test(text) || smallTalk.test(text)) return false;
  // What is neither a question nor small talk is about the work: "dark mode chai", "font choto", "not that one, the
  // left one". Reading these as questions got a polite answer and no change.
  return true;
}

const isYes = (prompt) => yes.test(prompt.trim());

/** "Yes", "hae", "ok thanks": an answer or a kind word by itself. It names no work, so it can be no step of a plan. */
const isBareReply = (prompt) => isYes(prompt) || smallTalk.test(normalizeQuestion(prompt));

// Recognize explicit positional plan edits without confusing them with project-file deletion.
function planRemovalCount(prompt) {
  const text = normalizeQuestion(prompt).replace(/\s+/g, ' ');
  const count = text.match(/^(?:please )?(?:remove|drop|delete) (?:the )?last (\d+|one|two|three|four|five) (?:plan (?:items|steps)|(?:items|steps) (?:from|in) the plan)$/)?.[1]
    || text.match(/^last (\d+|ekta|duita|tinta|charta|pachta) (?:plan(?: items?)?|steps?) (?:baad|bad) (?:dao|deo)(?:[ ,]+(?:ogula|oigula|egula) ager plan)?$/)?.[1];
  if (!count) return null;
  const words = { one: 1, two: 2, three: 3, four: 4, five: 5, ekta: 1, duita: 2, tinta: 3, charta: 4, pachta: 5 };
  return words[count] || Number(count);
}

function midRunAction(prompt) {
  if (planRemovalCount(prompt) !== null) return 'inline';
  if (stop.test(normalizeQuestion(prompt))) return 'stop';
  if (/^(?:after (?:this|the current task|you) (?:finishes?|is done|are done)|once (?:this|the current task) (?:finishes|is done)|kaj shesh hole)\b/i.test(prompt.trim()) ||
      /^কাজ শেষ হলে(?:\s|[,।])/.test(prompt.trim())) return 'queue';
  return isWorkRequest(prompt) ? 'steer' : 'inline';
}

return { planRemovalCount, isStandaloneQuestion, isClearRequest, isTimeQuestion, isWorkRequest, isYes, isBareReply, midRunAction, statusQuestionLanguage, nextStepQuestionLanguage, testResultQuestionLanguage };
});
