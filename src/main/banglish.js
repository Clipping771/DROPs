'use strict';
// Bangla typed in Latin letters. A small model takes it for Hindi, does not know many of its words, and answers in English
// or Hindi. So DROPs says what the words mean, and looks at the language of the finished answer.

/** What the words mean. The longest entry that fits is used. Only words that English does not have: "more" or "pore" are left out. */
const MEANS = {
  // asking and ordering
  'ber koro': 'find out', 'ber kore': 'find out', 'thik koro': 'fix', 'thik kore': 'fix', 'jog koro': 'add', 'bad dao': 'leave out', 'bad diye': 'without', 'muche dao': 'delete', 'muche felo': 'delete', 'bondho koro': 'stop, turn off',
  'chalu koro': 'start', banao: 'make', baniye: 'make', likho: 'write', lekho: 'write', likhe: 'write', dekhao: 'show', dekho: 'look', bolo: 'tell', bujhao: 'explain', khujo: 'search', khuje: 'search', bodlao: 'change', bodle: 'change',
  sajao: 'sort, arrange', shajao: 'sort, arrange', rakho: 'keep', shorao: 'remove', soriye: 'remove', mochho: 'delete', porikkha: 'test', milao: 'compare, match', gono: 'count', pathao: 'send', namao: 'download', kholo: 'open',
  // asking words
  keno: 'why', kemne: 'how', kivabe: 'how', kibhabe: 'how', kothay: 'where', kobe: 'when', kokhon: 'when', koto: 'how much', koyta: 'how many', konta: 'which one', karon: 'the reason',
  // how much and which
  protita: 'every, each', protiti: 'every, each', proti: 'per, each', shob: 'all', sob: 'all', shobgula: 'all of them', sobgula: 'all of them', 'shobcheye beshi': 'the most', 'sobcheye beshi': 'the most', 'shobcheye kom': 'the least', 'sobcheye kom': 'the least',
  'shobcheye boro': 'the biggest', 'sobcheye boro': 'the biggest', 'shobcheye choto': 'the smallest', 'sobcheye choto': 'the smallest', beshi: 'more, too much', mot: 'total', gor: 'average', shudhu: 'only', sudhu: 'only', kichu: 'something', kisu: 'something', baki: 'the rest', onno: 'other',
  ekta: 'one, a', duita: 'two', tinta: 'three', charta: 'four', pachta: 'five', prothom: 'first', shesh: 'last, finished', sesh: 'last, finished', notun: 'new', purano: 'old', boro: 'big', choto: 'small', alada: 'separate', eki: 'the same', arekta: 'another one',
  // time
  mash: 'month', mas: 'month', masher: 'of the month', maser: 'of the month', bochor: 'year', bochorer: 'of the year', diner: 'of the day', shoptaho: 'week', shoptaher: 'of the week', soptaher: 'of the week', ajker: 'of today', kalker: 'of yesterday or tomorrow', tarikh: 'date', ekhon: 'now', agey: 'before', ager: 'the earlier', porer: 'the next',
  // work and money
  bikri: 'sales', bikrir: 'of the sales', dam: 'price', taka: 'money (taka)', khoroch: 'cost', labh: 'profit', hishab: 'calculation', hisab: 'calculation', jogfol: 'sum', talika: 'list', naam: 'name', bhul: 'wrong, mistake', vul: 'wrong, mistake', shomossha: 'problem', somossa: 'problem', kaj: 'work', lekha: 'text', chobi: 'picture', rong: 'colour',
  lal: 'red', shobuj: 'green', sobuj: 'green', kalo: 'black', shada: 'white', sada: 'white', holud: 'yellow',
  // small words that turn a meaning around
  'kaj kore na': 'does not work', 'hoy na': 'does not happen', bodlabe: 'will change', 'bodlabe na': 'do not change', 'korbe na': 'do not do', 'korba na': 'do not do', nai: 'is not there', nei: 'is not there', theke: 'from', diye: 'with, by', jonno: 'for', moto: 'like', jate: 'so that', jeno: 'so that', jodi: 'if', tahole: 'then', kintu: 'but', chara: 'without', upore: 'above, on top', niche: 'below', majhe: 'in the middle', bhitore: 'inside', pashe: 'beside',
};
const SPLIT = /[^\p{L}\p{M}]+/u;
const LONGEST = Math.max(...Object.keys(MEANS).map((k) => k.split(' ').length));
const prose = (text) => String(text || '').replace(/```[\s\S]*?(?:```|$)|`[^`]*`/g, ' ');

/** Words that show Bangla in Latin letters, in a request or an answer, and that Hindi and English do not have. */
const BANGLISH = /\b(?:keno|kemne|kivabe|kothay|koro|korba|korbe|korben|korchi|korche|korechi|korlam|korle|kora|kore|bolo|bolen|dao|dekho|dekhao|hobe|hoy|hocche|hoyeche|hoise|lagbe|lage|thakbe|theke|ache|ekta|duita|kichu|kisu|amar|tomar|apni|tumi|ami|eta|eita|ota|oita|kaj|thik|banao|baniyechi|bodlao|bodlabe|bodlechi|likhechi|shob|shudhu|moto|jonno|ager|ekhon|ekhane|tahole|kintu|karon|diye|bikri|maser|protita|shesh|bhul)\b/gi;
const HINDI = /\b(?:hai|kyonki|kyunki|isliye|lekin|sirf|sabse|zyada|hain|kya|karo|karna|nahi|nahin|mein|mujhe|kyu|kyun|kaise|chahiye|raha|rahi|gaya|gayi|diya|aap|yeh|woh|aur|sab)\b/gi;
const kinds = (text, words) => new Set((text.match(words) || []).map((w) => w.toLowerCase())).size;

/** Whether a message is Bangla in Latin letters. */
function isBanglish(text) {
  const said = prose(text);
  return kinds(said, BANGLISH) >= 2 && !/\b(?:hai|hain|kya|karo|karna|nahi|nahin|mein|mujhe|kyu|kyun|kaise|chahiye|raha|rahi|aap|yeh|woh)\b/i.test(said);
}

/** "protita = every, each; maser = of the month": the words of this request that have a fixed meaning. */
function meanings(text, max = 24) {
  const words = prose(text).toLowerCase().split(SPLIT).filter(Boolean), out = new Map();
  for (let i = 0; i < words.length && out.size < max;) {
    let n = Math.min(LONGEST, words.length - i);
    while (n && !Object.hasOwn(MEANS, words.slice(i, i + n).join(' '))) n--;
    if (n) { const said = words.slice(i, i + n).join(' '); out.set(said, MEANS[said]); }
    i += n || 1;
  }
  return [...out].map(([said, means]) => `${said} = ${means}`).join('; ');
}

/** What the model is told next to a Banglish request; '' for any other. `answer`: the user left the language of the answer to their own. */
function note(text, answer = true) {
  if (!isBanglish(text)) return '';
  const words = meanings(text);
  return `[DROPs] The user writes Bangla in Latin letters (Banglish), not Hindi.${answer ? ' Answer in Banglish, with short plain words (ache, na, karon, ar, -er, -te; not hai, nahi, kyonki, aur, ka, mein).' : ''}${words ? ` What words of the request mean: ${words}.` : ''}`;
}

/** Whether an answer to a Banglish request is plainly in English or Hindi. Code, names and very short answers say nothing. */
function wrongLanguage(request, answer) {
  if (!isBanglish(request)) return false;
  const said = prose(answer).replace(/^\s*>.*$/gm, ' ');
  if (/[\u0980-\u09ff]/.test(said) || said.split(SPLIT).filter((w) => w.length > 1).length < 12) return false;
  const bangla = kinds(said, BANGLISH);
  return bangla < 2 || kinds(said, HINDI) > bangla;
}

/** Hindi words and what Bangla says instead. A small model mixes the two and does not notice which of its words are Hindi. */
const INSTEAD = {
  hai: 'ache (or nothing)', hain: 'ache (or nothing)', tha: 'chilo', thi: 'chilo', mein: '-te or -e', me: '-te or -e', ka: '-er', ki: '-er', ke: '-er', ko: '-ke', se: 'theke', par: '-te', lekin: 'kintu', aur: 'ar', nahi: 'na', nahin: 'na', mat: 'na',
  kyonki: 'karon', kyunki: 'karon', isliye: 'tai', yeh: 'eta', ye: 'eta', woh: 'ota', sab: 'shob', sabse: 'shobcheye', zyada: 'beshi', kam: 'kom', kuch: 'kichu', kaise: 'kivabe', jab: 'jokhon', agar: 'jodi', toh: 'tahole', bhi: '-o', sirf: 'shudhu', abhi: 'ekhon',
  karo: 'koro', karna: 'kora', karta: 'kore', kiya: 'korechi', hua: 'hoyeche', gaya: 'geche', gayi: 'geche', diya: 'diyechi', liya: 'niyechi', raha: '(verb) -che', rahi: '(verb) -che', rha: '(verb) -che', likha: 'lekha', sahi: 'thik', galat: 'bhul', khali: 'faka', naya: 'notun', mahine: 'mash', har: 'proti', kisi: 'kono',
};
/** The Hindi words an answer really has, each with the Bangla one: " Words to replace: hai -> ache; …"; '' without any. */
function instead(answer) {
  const used = [...new Set(prose(answer).toLowerCase().split(SPLIT))].filter((w) => Object.hasOwn(INSTEAD, w));
  return kinds(prose(answer), HINDI) ? ` These words of your answer are Hindi; say in Bangla: ${used.map((w) => `${w} -> ${INSTEAD[w]}`).join('; ')}.` : '';
}

// The consonants of a word: "khoroch" and "খরচ" are both k-r-c. Vowels and the h of kh, sh, bh are written in many ways.
const SOUND = Object.fromEntries(Object.entries({ k: 'কখ', g: 'গঘ', n: 'ঙংঞণন', c: 'চছ', j: 'জঝয', t: 'টঠতথৎ', d: 'ডঢদধ', p: 'পফ', b: 'বভ', m: 'ম', r: 'র', l: 'ল', s: 'শষস', h: 'হ' }).flatMap(([sound, letters]) => [...letters].map((c) => [c, sound])));
const LATIN = { q: 'k', x: 'k', z: 'j', f: 'p', v: 'b' };
const once = (s) => s.replace(/(.)\1+/g, '$1');
const soundsLatin = (word) => once(word.toLowerCase().replace(/ng/g, 'n').replace(/([kgcjtdpbs])h+/g, '$1').replace(/[qxzfv]/g, (c) => LATIN[c]).replace(/[^bcdghjklmnprst]/g, ''));
const soundsBangla = (word) => once([...word.normalize('NFC').replace(/্য/g, '').replace(/ড়|ঢ়|ড\u09BC|ঢ\u09BC/g, 'র').replace(/য়|য\u09BC/g, '')].map((c) => SOUND[c] || '').join(''));

/** Words of any request; they name no thing: do, show, give, will be, this, all. */
const ORDER = /^(?:kor|dekha|dekhb|likh|lekh|bana|banb|hobe|hoy|thak|lag|dao|dib|day|rakh|jeno|jonno|ekta|egula|oita|eita|shob|sob|shudhu|sudhu|kichu|kisu|theke|diye|amar|tomar|amake|abar|ekhon)/;

/**
 * Tells whether a Banglish word is in a text that has it in Bangla letters or in English: "bikri" is in "মোট বিক্রি" and in
 * "sales". Two consonants must be the whole word, more of them its beginning ("dokan" is in "দোকানের").
 */
function finder(text) {
  const said = String(text || '').toLowerCase(), sounds = new Set((said.match(/[\u0980-\u09FF]+/g) || []).map(soundsBangla));
  return (word) => {
    if (ORDER.test(word)) return false;
    const english = Object.hasOwn(MEANS, word) ? MEANS[word].split(/[^a-z]+/).filter((w) => w.length > 3) : [];
    if (english.some((w) => said.includes(w.replace(/s$/, '')))) return true;
    const own = soundsLatin(word);
    return own.length > 1 && (sounds.has(own) || (own.length > 2 && [...sounds].some((s) => s.startsWith(own))));
  };
}

module.exports = { finder, isBanglish, meanings, note, instead, wrongLanguage };
