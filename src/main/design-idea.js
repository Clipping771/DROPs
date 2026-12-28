'use strict';
// One idea before the look. A small model builds a clean page that could belong to anybody, because nothing made it decide
// what the page is about. For work on a look DROPs asks for that decision first (in the task list it writes anyway, so it
// costs no extra model call), keeps it, and holds the finished page against it. All of it is advice: nothing is refused.

const PLACE = String.raw`(?:web ?sites?|sites?|landing(?: page)?|home ?page|web ?page|page|dashboard|portfolio|web ?app|app|shop|store|ui|interface|screen)`;
// Between "make a" and the thing: words that turn it into another job ("a backup of the site", "a CLI app", "a page that ...").
const BETWEEN = String.raw`(?:(?!(?:of|for|from|that|which|to|and|in|on|sure|cli|api|rest|backup|copy|script|bot|test(?!\s+(?:dashboard|site|website|portal|app)\b)|tests|server|list|pdf|console|terminal)\b)[\w'’-]+\s+){0,5}`;
const NEW_THING = new RegExp([
  String.raw`\b(?:make|build|create|design|develop)(?: me| us)? (?:an?|my|our|new|one) ${BETWEEN}${PLACE}\b(?! (?:count|query|parser|route|test|loader|script|object|size|number|title|icons?))`,
  String.raw`(?<!\bto )\b(?:design|build|create|develop) the ${BETWEEN}${PLACE}\b(?! (?:count|query|parser|route|test|loader|script|object|size|number|title|icons?))`,
  String.raw`\b(?:want|need|give me) an? ${BETWEEN}${PLACE}\b`,
  String.raw`\b(?:ekta|ekti|akta|notun) (?:[\w'’-]+ ){0,3}${PLACE}\b(?!.*\b(?:script|test|api)\b)`,
  String.raw`\b${PLACE}\b(?: ta| ti)?(?: [\w'’-]+){0,3} (?:bana\w*|bani\w*|toiri)\b`,
  String.raw`(?:ওয়েবসাইট|সাইট|পেজ|ড্যাশবোর্ড|অ্যাপ|এপ)[^।\n]{0,40}(?:বানা|তৈরি|লাগবে|চাই)`,
].join('|'), 'iu');
const LOOK = /\b(?:redesign|restyle|design|style|theme|beautiful|creative|innovative|modern|sundor|shundor)\b|\bthe look\b|\blooks? (?:(?:more|much|a bit|a lot|very|really) )?(?:better|modern|good|great|nice|nicer|clean|cleaner|premium|professional|fresh)\b|ডিজাইন|সুন্দর/iu;
const CHANGE = /\b(?:make|change|improve|give|new|better|update|redo|rework|koro|korte|kore|dao|bodlao|banao|notun)\b|কর|দাও|বদল|নতুন/iu;
// Words such as "design" that mean something else, a look that is given already, and programs that have their own craft notes.
const OTHER = /\b(?:design patterns?|(?:database|db|api|system|schema|class|software) design|redux|zustand|pinia|vuex|blender|unity|unreal|godot|3d model|logo|pdf|docx?|word file|slides?|pptx?|excel)\b/i;
const GIVEN = /\b(?:hubuhu|exactly like|pixel.?perfect|same as (?:the|this)|match (?:the|this)|from (?:the|this) (?:mock-?up|figma|screenshot|design)|oitar moto|eitar moto)\b|হুবহু/iu;
const ANEW = /\b(?:redesign|restyle|new (?:look|design|style|theme)|notun (?:look|design|style|theme)|different (?:look|design|style)|onno (?:rokom|design))\b|নতুন ডিজাইন/iu;
const UI_FILE = /\.(?:html?|css|scss|less|jsx|tsx|vue|svelte|astro)$/i;

/** Whether a request makes a page or gives it a look: the work that needs an idea first. */
function isLookWork(text) {
  const t = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/\S{120,}/g, ' ').replace(/[\w./\\-]+\.\w{1,6}\b/g, ' '); // no pasted data, no file names
  if (t.trim().length < 8 || OTHER.test(t) || GIVEN.test(t)) return false;
  const category = require('./providers').inferTaskCategory(t);
  if (category === 'question' || category === 'test' || category === 'refactor') return false;
  if (ANEW.test(t)) return true;
  if (category === 'bugfix') return false;
  return NEW_THING.test(t) || (LOOK.test(t) && CHANGE.test(t));
}

/** The user wants another look than the one there is. */
const isAnew = (text) => ANEW.test(String(text || ''));

const line = (text, max = 240) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** The saved idea in a few lines; '' without one. */
function ideaText(idea) {
  if (!idea?.idea) return '';
  return [['For', idea.who], ['Idea', idea.idea], ['Remembered for', idea.remember], ['Avoid', idea.avoid], ['Colours', (idea.colours || []).join(', ')], ['Fonts', idea.fonts]]
    .filter(([, value]) => value).map(([name, value]) => `- ${name}: ${value}`).join('\n');
}

const TASTE = 'About the look, the user said: ';

/** What the user said about looks in this project, newest last. */
function tasteOf(projectDir) {
  const lessons = require('./lessons');
  return lessons.load().filter((l) => l.text.startsWith(TASTE) && lessons.isActive(l) && l.projectDir === projectDir)
    .sort((a, b) => a.last - b.last).slice(-8).map((l) => l.text.slice(TASTE.length));
}

const ASPECT = /\b(?:colou?rs?|blue|red|green|purple|yellow|orange|pink|white|black|dark|light|gradients?|fonts?|text(?! ?files?)|icons?|logo|layout|animations?|buttons?|cards?|sidebar|spacing|shadows?|borders?|background(?! (?:job|task|process|worker))|design(?! er kaj)|emoji|rong|lekha)\b|রঙ|রং|ফন্ট|আইকন|ডিজাইন|লেখা/iu;
const JUDGED = /\b(?:(?:valo|bhalo|vallo) (?:lage|legeche|lagche|lageni|na)|pochondo|posondo|(?:do not|don['’]?t|didn['’]?t) like|i (?:like|love|hate|prefer)|looks? (?:bad|ugly|cheap|boring|generic|great|good)|too (?:big|small|bright|dark|much|many)|baje|bishri|kharap|conventional|shadharon)\b|ভালো লাগ|পছন্দ|বাজে|খারাপ/iu;

/**
 * The sentence in which the user judges a part of the look ("blue color valo lage nai"), or null. A bare "I don't like it"
 * names nothing that could be avoided next time and is left out. So are questions and anything that holds a secret.
 */
function tasteIn(text) {
  const own = String(text || '').replace(/<pasted_content[\s\S]*?<\/pasted_content[^>]*>|```[\s\S]*?(?:```|$)/g, '\n').replace(/^>.*$/gm, '');
  if (own.length > 1500) return null; // a brief, not a reaction
  for (const part of own.split(/\n+|(?<=[.!?।])\s+/)) {
    const said = line(part, 1000);
    if (said.length < 8 || said.length > 200 || said.endsWith('?') || !ASPECT.test(said) || !JUDGED.test(said)) continue;
    return require('./shell').redact(said).count ? null : said;
  }
  return null;
}

/** Keeps what the user thinks of a look, once there is a look to judge. Returns the sentence, or null. */
function learnTaste(data, text) {
  if (!data.designIdea || !data.projectDir) return null;
  const said = tasteIn(text);
  if (said) require('./lessons').add(TASTE + said, 'user', 'design', { scope: 'project', projectDir: data.projectDir });
  return said;
}

/** What goes with a request for a look: decide first, or the idea that stands already. */
function brief(data, text, { taste = true } = {}) {
  const has = ideaText(data.designIdea), anew = ANEW.test(String(text || ''));
  const said = taste ? tasteOf(data.projectDir) : [];
  const likes = said.length ? `\nWhat the user said about looks in this project. It counts more than your own taste:\n${said.map((s) => `- ${s}`).join('\n')}` : '';
  if (has && !anew) return `[DROPs design] This project's look already has an idea. Keep every new part in it:\n${has}${likes}`;
  return '[DROPs design] Decide what the look is about before you write it. Send the decision as `design` in your first `todo_write`, together with your first edit or read:\n'
    + '- who: who uses this, and what they came to do\n'
    + '- idea: ONE concrete thing from this subject that shapes everything. A bicycle workshop could take the repair ticket on the handlebar: a punched hole, boxes ticked by hand, one ink colour. Find your own in this subject, never this one. Not "modern and clean": that fits any page\n'
    + '- remember: the one part a visitor still knows tomorrow. Give it the most room and care, keep the rest quiet\n'
    + '- avoid: the usual look for this kind of page, which you will not make\n'
    + '- colours: background, text and one accent, as hex. fonts: one or two\n'
    + 'Then take shapes, spacing, words and movement from the idea on every screen. Use the subject\'s real words, never filler text. '
    + 'If the project already has a look and the user did not ask for a new one, read its styles first: that look is the idea.'
    + (has ? `\nThe idea until now, which the user wants to leave:\n${has}` : '') + likes;
}

const EMPTY = new Set(('a an and the of for with in on to it is that this very modern clean minimal minimalist minimalistic simple sleek professional elegant beautiful nice good great '
  + 'stylish responsive user friendly intuitive attractive creative unique innovative design look feel style layout page site website app ui ux interface sundor shundor').split(' '));

const channel = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
function luminance(hex) {
  const h = hex.length === 4 ? hex.slice(1).replace(/./g, '$&$&') : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => channel(parseInt(h.slice(i, i + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Saves the idea sent with the task list. Returns what is wrong with it, said once per run, or ''. */
function keep(data, sent, run = undefined) {
  if (!sent || typeof sent !== 'object') return '';
  const colours = (Array.isArray(sent.colours) ? sent.colours : String(sent.colours || '').split(/[\s,;]+/))
    .map((c) => (/#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/i.exec(String(c)) || [''])[0].toLowerCase()).filter(Boolean).slice(0, 6);
  const idea = { who: line(sent.who), idea: line(sent.idea), remember: line(sent.remember), avoid: line(sent.avoid), colours, fonts: line(sent.fonts, 120), at: Date.now() };
  if (!idea.idea) return '';
  data.designIdea = idea;
  if (run?.ideaJudged) return '';
  const wrong = [];
  const own = (idea.idea.toLowerCase().match(/[\p{L}\p{M}]+/gu) || []).filter((w) => !EMPTY.has(w));
  if (own.length < 3) wrong.push('the idea fits any page. Name one concrete thing from this subject (an object, a place, a material, a habit) and what it does to type, lines and space');
  if (colours.length >= 2) {
    const [a, b] = colours.map(luminance), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < 4.5) wrong.push(`text ${colours[1]} on background ${colours[0]} has a contrast of ${ratio.toFixed(1)}:1, hard to read. Take at least 4.5:1`);
  }
  if (!wrong.length) return '';
  if (run) run.ideaJudged = true;
  return ` [DROPs design] Before you go on, send \`design\` again: ${wrong.join('; ')}.`;
}

/** The request for an idea that goes with the first page file written without one, once; '' when there is nothing to say. */
function lateNote(data, run, uses) {
  if (!run?.lookWork || run.ideaAsked || data.designIdea) return '';
  if (!uses.some((u) => u.name === 'write_file' && UI_FILE.test(String(u.input?.path || '')))) return '';
  run.ideaAsked = true;
  return '\n[DROPs design] The file is saved, but nothing says what its look is about. Send `design` with your next `todo_write` (who, idea, remember, avoid, colours, fonts) and bring this file in line with it.';
}

const VIOLET = /(?:linear|radial|conic)-gradient\([^;{}]*#(?:667eea|764ba2|6366f1|8b5cf6|a855f7|7c3aed|4f46e5|9333ea)\b|\bfrom-(?:indigo|purple|violet)-\d+[^"'`]*\bto-(?:indigo|purple|violet|pink|blue)-\d+/i;
const FILLED_TEXT = /background-clip\s*:\s*text|\bbg-clip-text\b/i;
const EMOJI_ICON = /<(?:div|span|i|h[1-6]|button)\b[^>]*>\s*\p{Extended_Pictographic}\uFE0F?\s*(?:<|\s)/gu;

/** What the changed page files show about the idea: colours that never arrived and marks of the look every generator makes. */
function pageMarks(idea, files) {
  const text = files.map((f) => f.text).join('\n'), low = text.toLowerCase(), marks = [];
  const missing = (idea?.colours || []).filter((c) => !low.includes(c));
  // Colours written in another form (rgb, oklch, theme names) cannot be compared: only a file with other hex colours tells.
  if (idea?.colours?.length && missing.length === idea.colours.length && /#[0-9a-f]{6}\b/i.test(text)) marks.push(`none of the idea's colours (${idea.colours.join(', ')}) is used`);
  if (VIOLET.test(text)) marks.push('an indigo or violet gradient');
  if (FILLED_TEXT.test(text)) marks.push('a headline filled with a gradient');
  const emoji = (text.match(EMOJI_ICON) || []).length;
  if (emoji >= 3) marks.push(`${emoji} emoji used as icons`);
  return marks;
}

/** The text of the page files changed in this session, newest kept small enough to scan quickly. */
function changedPages(data) {
  const fs = require('fs'), path = require('path'), files = [];
  for (const rel of Object.keys(data.changes || {}).filter((f) => UI_FILE.test(f)).slice(-30)) {
    try {
      const file = path.resolve(data.projectDir, rel);
      if (fs.statSync(file).size <= 400_000) files.push({ rel, text: fs.readFileSync(file, 'utf8') });
    } catch { /* deleted since */ }
  }
  return files;
}

/** What goes with DROPs' own look at a finished page; '' when the request was not about a look. */
function checkNote(data, run) {
  if (!run?.lookWork) return '';
  const idea = ideaText(data.designIdea), marks = pageMarks(data.designIdea, changedPages(data));
  if (!idea && !marks.length) return '';
  return '\n\n[DROPs design]'
    + (idea ? ` The idea was:\n${idea}\nName where a visitor sees it on this page, and whether the part to remember really stands out. If the page would fit another subject after changing the words, change the part that makes it ordinary.` : '')
    + (marks.length ? `\nFound in the files: ${marks.join('; ')}. These make a page look like many others: replace them, unless the user asked for them or the project had them before.` : '');
}

const SCHEMA = {
  type: 'object',
  description: 'Only when you make or restyle a page or app: what its look is about, decided before the first file. Send it once',
  properties: {
    who: { type: 'string', description: 'Who uses it, to do what' },
    idea: { type: 'string', description: 'One concrete thing from the subject that shapes the whole look' },
    remember: { type: 'string', description: 'The one part people remember' },
    avoid: { type: 'string', description: 'The usual look not to make' },
    colours: { type: 'array', items: { type: 'string' }, description: 'Hex: background, text, accent' },
    fonts: { type: 'string' },
  },
  required: ['idea'],
};

module.exports = { isAnew, isLookWork, ideaText, tasteIn, learnTaste, tasteOf, brief, keep, lateNote, pageMarks, checkNote, SCHEMA };
