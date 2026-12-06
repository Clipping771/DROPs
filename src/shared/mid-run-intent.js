'use strict';

(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else window.MidRunIntent = factory();
})(function () {
// Recognize local status replies and questions promoted from the queue.
const actionStart = /^(?:(?:and|then|also)\s+|(?:please|actually)[\s,]+|(?:can|could|would)\s+(?:you|we)\s+|i\s+(?:want|need)\s+(?:you\s+)?to\s+)*(?:fix|solve|repair|debug|patch|edit|modify|change|update|add|create|build|rebuild|implement|write|remove|delete|refactor|rename|install|run|rerun|re-run|test|deploy|commit|push|revert|undo|stop|cancel|make|restyle|redesign|polish|replace|check|review|inspect|use|keep|skip|switch to|don['’]t|do not|avoid)\b/i;
const banglaAction = /\b(?:koro|kore\s*(?:dao|den)|banao|baniye\s*dao|dekho\s*to|chalao|dao)\b|(?:করো|করুন|করে\s*(?:দাও|দিন)|বানাও|চালাও|দেখো)/i;
const question = /^(?:why|what|how|when|where|which|who|is|are|does|do|did|have|has|was|were|should|could|can|would|kon|কোন)\s|^(?:tumi|apni|তুমি|আপনি)\s+(?:ki|কি|কী)\s+|^(?:please\s+)?(?:explain|tell me|can you explain)\b|^i\s+(?:need|want)\s+to\s+(?:know|understand)\b|\b(?:keno|kivabe|kibhabe|kokhon|kothay|konta|koyta|koto\s*dur|ki mone hoy|ki obostha|parbe ki)\b|\b(?:ki|kee)\s+(?:pass|fail|hobe|hoise|hoyeche|bujhso|dekhso)\b|\b(?:hoise|hoyeche|korso|korcho|dekhecho|ach[e]?|ase)\s+ki\b|(?:কেন|কীভাবে|কিভাবে|কখন|কোথায়|কোথায়|কোনটা|কয়টা|কত\s*দূর|কী মনে হয়|কি মনে হয়)|(?:কি|কী)\s+(?:হবে|হয়েছে|হয়েছে|দেখেছ|পাস|ফেল)|[?？]$/i;
const resultQuestion = /^(?:tests?|build|deploy|run)\s+(?:(?:ki\s+)?(?:pass|fail)\s+(?:hoise|hoyeche|korse|korche)|(?:hoise|hoyeche)(?:\s+ki)?|(?:status|results?)\s*(?:please)?)\s*[?!.]*$/i;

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
  return !!statusQuestionLanguage(text) || resultQuestion.test(text) || (question.test(text) && !isWorkRequest(text));
}

function isWorkRequest(prompt) {
  const text = normalizeQuestion(prompt);
  if (!text || statusQuestionLanguage(text) || resultQuestion.test(text) || /^(?:stop|cancel|continue|resume)$/.test(text)) return false;
  if (hasActionRequest(text)) return true;
  if (question.test(prompt.trim()) || /\b(?:ki|kee) (?:hocce|hocche|hochhe|hoitese)\b|(?:কি|কী) হচ্ছে/.test(text)) return false;
  const desiredChange = /^(?:i (?:need|want) (?:a |the )?|ami (?:chai|chacchi|chacci) |আমি চাই ).+/.test(text);
  const symptom = /\b(?:stops? working|doesn['’]t (?:work|load|open|save|respond)|is broken|keeps crashing|turns? white|goes white|not working|kaj kore na|shada dekha jay|sada dekha jay)\b|(?:কাজ করে না|সাদা হয়ে যায়|সাদা হয়ে যায়|খুলছে না)/.test(text);
  return desiredChange || symptom;
}

function midRunAction(prompt) {
  if (/^(?:after (?:this|the current task|you) (?:finishes?|is done|are done)|once (?:this|the current task) (?:finishes|is done)|kaj shesh hole)\b/i.test(prompt.trim()) ||
      /^কাজ শেষ হলে(?:\s|[,।])/.test(prompt.trim())) return 'queue';
  return isWorkRequest(prompt) ? 'steer' : 'inline';
}

return { isStandaloneQuestion, isWorkRequest, midRunAction, statusQuestionLanguage, nextStepQuestionLanguage, testResultQuestionLanguage };
});
