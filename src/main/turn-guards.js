// Deterministic turn-level intent and anti-stall guards for AgentSession.

// One list for everything that asks "is this only go on, or a new request?". Bangla letters such as "য়" have two
// spellings, so both the message and these words are brought to the same one first.
const plainWords = (text) => String(text || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}'’]+/gu, ' ').replace(/’/g, "'").replace('দয়া করে'.normalize('NFC'), '').trim();
const oneOf = (list) => new RegExp(`^(?:${plainPatterns(list)})$`, 'u');
const plainPatterns = (list) => list.map((x) => x.normalize('NFC')).join('|');
/** Said around the point: politeness, "yes", "now", "the work", "the plan". Without a verb they start nothing. */
const FILLERS = new Set(['please plz pls now hm hmm hmmm ok okay okey yes yeah yep sure hae ha haa hya hyan ji accha acha achha vai bhai bro then tahole ekhon akhon kaj kajta kaj-ta kajti ta ti the',
  'work job task plan planta planti this that it just so and to ar r sir boss tumi apni amar হ্যাঁ হ্যা হুম জি জ্বি আচ্ছা ওকে ভাই এখন কাজ কাজটা কাজটি প্ল্যান প্ল্যানটা পরিকল্পনা পরিকল্পনাটা তাহলে তুমি আর'].join(' ').normalize('NFC').split(' '));
const YES = oneOf(['.*(?:^| )(?:ok|okay|okey|yes|yeah|yep|sure|hae|haa?|hya|hyan|ji|accha|acha|achha|thik ache|thik ase|হ্যাঁ|হ্যা|জি|জ্বি|আচ্ছা|ঠিক আছে|ওকে)(?: .*)?']);
const GO_ON = oneOf(['continue(?: (?:koro?|koren|korun|korte thako|working|with|from there|where you left off))?', 'resume(?: koro?)?', 'proceed', 'go on', 'keep (?:going|working|at)', 'carry on', 'move on', 'next(?: step)?', 'finish(?: up| rest| remaining| everything| all)?', '(?:do|complete) (?:rest|remaining|everything|all)',
  '(?:cha|ca)l(?:iy|i|y)e (?:jao|ja|jan|jaw|jaben|geo)', '(?:cha|ca)l(?:ao|aw|a|an)', '(?:cha|ca)lat[ei] thak(?:o|en|un)', 'kort[ei] thak(?:o|en|un)', 'egiye (?:jao|ja|jan|jaw)', 'agao', '(?:tar|er) ?por(?: ki)?', '(?:(?:tham|them)(?:o|ba|iyo|io) na ?)?choluk', '(?:tham|them)(?:o|ba|iyo|io) na', '(?:baki|rest)(?: ?(?:gula|gulo|tuku|shob|sob|ta))*(?: (?:o|e))?(?: (?:shesh |sesh )?(?:koro?|koren|korun|kore (?:dao|den|felo)))?', '(?:sh|s)esh (?:koro?|koren|korun|kore (?:dao|den|felo))', 'taratari(?: koro?)?',
  'চালিয়ে (?:যাও|যা|যান|যাবেন)', 'চালাও', 'চালান', 'চালু রাখো', '(?:চালাতে|করতে) থাক(?:ো|েন|ুন)', 'এগিয়ে (?:যাও|যান)', 'কন্টিনিউ(?: কর(?:ো|েন|ুন))?', '(?:বাকি|বাকিটা|বাকিটুকু|বাকিগুলো|বাকিগুলা)(?: সব)?(?: (?:শেষ )?(?:কর(?:ো|েন|ুন)|করে (?:দাও|দেন|ফেলো)))?', 'শেষ (?:কর(?:ো|েন|ুন)|করে (?:দাও|দেন|ফেলো))']);
/** Agreement to what was just proposed: the request stays the same, but only an approved plan may start from it. */
const DO_IT = oneOf(['go', "let(?:'s| us|s) go", '(?:abar )?(?:chol(?:o|en|un)|chalo)', '(?:ja|jeta) (?:ja )?(?:korar|dorkar|lage|(?:valo|bhalo)(?: mone)?(?: hoy| lage)?)(?: dorkar)? (?:koro?|koren|korun)', '(?:আবার )?চল(?:ো|েন|ুন)', 'do', 'do so', 'go ahead', 'start', 'begin', 'kor', 'koro', 'koren', 'korun', 'kore (?:dao|den|felo)', '(?:abar |again )?(?:sh|s)uru (?:koro?|koren|korun|kore (?:dao|den))', 'start again', 'abar(?: koro?)?', 'again',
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

// How people who write Bangla say that something is broken: what it does not do ("page khule na"), or what happens instead
// ("error dekhay", "atke jay", "abar bhenge geche"). Present and past only: "error dekhabe" describes a wish.
const NOT = '(?:na|nah|nai|ni)';
const DOING = 'dekh(?:ay|ai|acche|aitese|aiteche)';
const BANGLISH_BUG = new RegExp(String.raw`\b(?:` + [
  String.raw`(?:khul(?:e|che|tese|teche)|khole|chol(?:e|che|tese|teche)|as(?:h)?(?:e|che|tese|teche)|${DOING}|kaj (?:koro|kore|korche|kortese|korteche|kortache|hoy|hocche)) ${NOT}`,
  String.raw`(?:save|load|open|submit|click|play|update|login|log ?in|upload|download|connect|start|run|install|render|scroll|print|copy|paste|select) (?:hoy|hoi|hocche|hochche|hoitese|hoiteche|kore|korche|kora jay|kora jacche|ney|nicche) ?${NOT}`,
  String.raw`(?:dekha|kora|lekha|pora|bondho kora) (?:jay|jacche|jaitese) ${NOT}`, String.raw`dekhte (?:pai|pacchi|parchi|partesi|paitesi) ${NOT}`,
  String.raw`(?:thik|fix|solve) (?:hoy|hoi|hocche) ?${NOT}`, String.raw`(?:kichui? hoy|thake|thaktese) ${NOT}`,
].join('|') + String.raw`)\b`, 'i');
// Something bad that happens. With "na" behind it, it no longer does: "error ashe na ekhon" is good news.
const BANGLISH_BAD = new RegExp(String.raw`\b(?:` + [
  String.raw`(?:vanga|bhanga|vangga|elomelo|kata|ulta ?palta) (?:dekhay|dekhai|dekhacche|lage|ashe|hoye (?:jay|geche|ache))`,
  String.raw`(?:atke|atkay|atkaiya) (?:jay|jacche|geche|gese|gelo|ache|thake|gache)`, String.raw`(?:hang|freeze|crash) (?:kore|korche|kortese|hoy|hoye|hocche|khay)`,
  String.raw`(?:bhenge|venge|vhenge|bhege|vege) (?:geche|gese|gelo|jay|jacche)`, String.raw`fail (?:kore|korche|kortese|hoy|hocche|hoitese|hoiteche|khay)`,
  String.raw`error (?:dey|dei|dicche|ditese|diteche|${DOING}|ashe|asche|ashche|pacchi|khay|khacche)`,
].join('|') + String.raw`)\b(?!\s+(?:ar\s+)?${NOT}\b)`, 'i');
const BANGLA_BUG = new RegExp([
  '(?:কাজ (?:করে|করছে|হয়|হচ্ছে)|খোলে|খুলে|খুলছে|চলে|চলছে|আসে|আসছে|দেখায়|দেখাচ্ছে|দেখা (?:যায়|যাচ্ছে)|(?:সেভ|লোড|ওপেন|আপলোড|ডাউনলোড|লগইন) (?:হয়|হচ্ছে)) না',
  '(?:ঠিক|সেভ|লোড|ফিক্স) হয়(?:নি| নি| নাই)', '(?:(?:এরর|ত্রুটি) (?:দেয়|দিচ্ছে|দেখায়|দেখাচ্ছে|আসে|আসছে)|ভেঙে (?:গেছে|যায়|যাচ্ছে)|আটকে (?:যায়|যাচ্ছে|গেছে|আছে)|(?:ক্র্যাশ|হ্যাং) (?:করে|করছে))(?![\\p{L}\\p{M}]| (?:আর )?না)',
].join('|').normalize('NFC'), 'u');
const GOOD_NEWS = [
  /\b(?:error|bug|crash|hang|fail|glitch|freeze|somossa|problem)(?: (?:kore|korche|hoy|hocche|ashe|asche|ashche|dey|dicche|dekhay|dekhacche|pai|pacchi|khay|o))* (?:ar )?(?:na|nah|nai|ni)\b/gi,
  /\b(?:no|without|doesn['’]?t|does not|not|never)(?: (?:more|longer|any))* (?:crash\w*|bugs?|errors?|glitch\w*|stuck)\b/gi,
  new RegExp('(?:এরর|ত্রুটি|সমস্যা|বাগ|ক্র্যাশ|হ্যাং)(?: (?:করে|করছে|হয়|হচ্ছে|দেয়|দেখায়|আসে|আসছে))* (?:আর )?(?:না|নাই|নেই)(?![\\p{L}\\p{M}])'.normalize('NFC'), 'gu'),
];
/** Without the parts that say a problem is gone: "no crash", "error ashe na ekhon". */
const withoutGoodNews = (text) => GOOD_NEWS.reduce((said, news) => said.replace(news, ' '), String(text || '').normalize('NFC'));
/** A bug told in Bangla or Banglish. "Jodi fail kore tahole…" and "jeno crash na kore" say how it should be, not how it is. */
const bugInBangla = (text) => withoutGoodNews(text).split(/[.!?।\n]+/)
  .some((said) => (BANGLISH_BUG.test(said) || BANGLISH_BAD.test(said) || BANGLA_BUG.test(said)) && !/\b(?:jodi|jate|jeno|if)\b|যদি|যাতে|যেন/iu.test(said));

/** Detect when the user reports a live bug, reversed behavior, or broken feature. */
function isUserBugReport(text) {
  // "Jodi crash kore tahole log koro" asks for a feature.
  const s = withoutGoodNews(text).split(/(?<=[.!?।\n])/).filter((said) => !/\bjodi\b|যদি/iu.test(said)).join('').trim();
  if (!s) return false;
  // A long order to build something says "Fix broken interactions" as one of its points. Nothing exists yet that could be broken.
  if (s.length > 1000 && require('./providers').inferTaskCategory(text) === 'feature') return false;
  return /\b(not working|doesn'?t work|does not work|still broken|broken|reversed|inverted|wrong direction|ulta|kaj korche na|kaj kore na|baal kaj|bug|glitch|stuck|crash(?:ing|ed)?|fix (?:all|this|the|it|them|kor|koro))\b/i.test(s) || bugInBangla(s);
}

/** Detect unhelpful AI fatigue, sleep, or giving-up filler instead of actually debugging. */
function isFatigueOrRefusal(text) {
  const s = String(text || '');
  return /\b(khub e klanto|khub klanto|i(?:['’]m| am) (?:(?:very|too|so|completely|really) )?(?:tired|exhausted)|ghumiye jan|ghumiye por|go to sleep|beshi kichu korte parchi na|cannot do anything more|ar parchi na)\b/i.test(s);
}

// A sense or a craft the agent says it does not have. Not "I can't find a bug", not a job it must not do.
const CRAFT = '(?:watch|listen|hear|play|generate|create|make|produce|draw|render|record|speak|control|operate|open|export|convert|edit|view|access|process|transcribe)';
const CANNOT_CRAFT = new RegExp([String.raw`\bI(?:['’]m| am)? (?:can(?:no|['’])t|can not|unable to|not able to)(?: (?:directly|actually|currently|physically))? ${CRAFT}\b`,
  String.raw`\bI (?:do not|don['’]t) have (?:the |any |a )?(?:ability|capability|tools?|way|means|video|audio|access to (?:your |the )?(?:screen|desktop|computer|microphone|camera))\b`,
  String.raw`\bami\b[^.!?\n]{0,50}\b(?:dekhte|shunte|bujhte|banate|korte|chalate|khulte|aankte|toiri korte) (?:pari na|parbo na|parchi na|parina)\b`, 'আমি[^।!?\\n]{0,60}(?:পারি না|পারব না|পারবো না|পারছি না)'].join('|'), 'iu');
const MUST_NOT = /\b(?:password|credentials?|card numbers?|breaking into|hack|malware|illegal|harm|copyright|permission|secret|weapons?)\b|can['’]t (?:help|assist)/i;
/** The sentence in which the agent says that it lacks an ability, or ''. */
function saysCannot(text) {
  return String(text || '').normalize('NFC').split(/(?<=[.!?।\n])\s+/).find((s) => CANNOT_CRAFT.test(s) && !MUST_NOT.test(s))?.trim().slice(0, 300) || '';
}

// "I will do it now": said instead of doing it. Also in Banglish (korbo, dekhbo, jacchi, korchi) and Bangla.
const WILL_DO = /\b(?:I(?:['’]ll| will|['’]m going to| am going to)|let me|let['’]s (?:start|begin))\b|\b(?:kor|dekh|bana|ban|likh|chala|khul|shuru kor|bosha|laga|thik kor|ja|ni|di|nich|dich|jach|korch|dekhch|banach)(?:bo|abo|ibo|chi|cchi|chhi|i)\b|(?:করব|করবো|দেখব|দেখবো|বানাব|বানাবো|করছি|দেখছি|যাচ্ছি|নিচ্ছি)(?=[\s,।.!]|$)/iu;
/** A reply that only announces work. One that asks the user something, or waits for him, is none. */
const onlyPromises = (text) => { const s = String(text || '').normalize('NFC').trim(); return !!s && s.length < 1500 && WILL_DO.test(s) && !/[?？]/.test(s) && !/```|\b(?:if you|once you|when you|after you|jodi|bolle|tumi bolo|janao|let me know)\b|যদি/iu.test(s); };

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
  onlyPromises,
  saysCannot,
  bugInBangla,
  continuationKind,
  isContinuationPrompt,
  isUserBugReport,
  isFatigueOrRefusal,
  isRepeatedAssistantReply,
};
