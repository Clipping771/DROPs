// @ts-check
'use strict';

// Judges a plan before it is carried out. Small models write plans that look fine and cannot be checked: a step with
// "Chess logic compiles" as its check, four jobs in one step, no file names, a request left out. save_plan sends such
// a plan back with the exact reasons, so the model repairs it instead of being told in advance to "plan well".

const { acceptanceCommand } = require('./planner');
const { isRequirementId } = require('./spec-file');

const MAX_STEP_FILES = 8;
const MAX_STEP_PARTS = 4;
const MAX_ASKS = 250; // the order of a whole game has about 200 points; 30 was only its city
const REQUIREMENT_CHECK = /^Run\s+check_requirement\s+for\s+[a-z0-9_-]+$/i;
// Always succeed, whatever the step did.
const EMPTY_CHECK = /^(?:echo\b[^&|;]*|true|exit(?:\s+0)?|ls|dir|pwd|cd(?:\s+\S+)?)$/i;
// node -e "console.log('BROWSER-STEP: play it')": written by a model whose step had been refused for having no command.
const ONLY_PRINTS = /^node\s+(?:-e|--eval)\s+"\s*console\.log\('[^']*'\);?\s*"$/i;
// Steps that look or run, and change no file of the project themselves.
const CHANGES_NO_FILES = /^(?:run|re-?run|verify|test|check|start|launch|inspect|review|read|confirm|validate|deploy|commit)\b/i;
const DOC_FILE = /\.(?:md|mdx|txt|rst|adoc)$/i;

/** Runnable proof for a step: a command that can fail, or a requirement check. */
function checkable(acceptance) {
  const text = String(acceptance || '').trim();
  if (REQUIREMENT_CHECK.test(text)) return true;
  const command = acceptanceCommand(text);
  return !!command && !command.split(/\s*(?:&&|;)\s*(?=(?:[^"]*"[^"]*")*[^"]*$)/).filter(Boolean).every((part) => EMPTY_CHECK.test(part) || ONLY_PRINTS.test(part));
}

/** The separate jobs named in a step title: "UI, move history, AI player, and verify build" is four. */
function stepParts(content) {
  const plain = String(content || '').replace(/\([^)]*\)|`[^`]*`/g, ' ');
  return plain.split(/\s*(?:[,;，]|\s(?:and|এবং)\s)\s*/i).map((part) => part.trim()).filter(Boolean).length;
}

// "- x", "2. x", "3) x", "a) x", "(b) x", "১. x"
const LIST_ITEM = /^\s*(?:[-*•]|\(?(?:(?:\d|[০-৯]){1,2}|[a-z])[.)।])\s+(.+)$/iu;
// What the work must not do or use, in English, Banglish and Bangla.
const FORBIDS = /\b(?:do not|don['’]t|must not|mustn['’]t|should not|shouldn['’]t|cannot use|never|without|avoid|no (?:new |extra |other |external )?(?:librar\w+|framework\w*|dependenc\w+|package\w*|login|ads?|cdn|build step))\b|\b(?:kor|use kor|rakh|di|dekha|bodla|add kor|chho|cho)(?:ba|be|o|bo|io|iyo|bi|en|a jabe)? na\b|\b(?:lagbe|thakbe|jabe|hobe) na\b|\b(?:chhara|chara)\b|\bonno (?:kichu|kothao|kono)\b.*\bna\b|\b(?:thik|same|ager moto|jemon ache temon) (?:rakh|thak)\w*|(?:কর|রাখ|দি|দেখা|বদলা)[\p{L}\p{M}]* না(?![\p{L}\p{M}])|(?:লাগবে|থাকবে|যাবে|হবে) না(?![\p{L}\p{M}])|ছাড়া/iu;
const withoutCode = (text) => String(text || '').normalize('NFC').replace(/\r\n?/g, '\n').replace(/```[\s\S]*?(?:```|$)/g, '\n');
const listItem = (line) => line.match(LIST_ITEM)?.[1]?.replace(/[*_`]/g, '').trim() || '';

/** Every line with its point and the heading it stands under: "NPCs should:", "DO NOT:". The heading says who or what is meant. */
function outline(text) {
  let head = '';
  return withoutCode(text).split('\n').map((line) => {
    const item = listItem(line);
    if (!item && line.trim()) head = /:\s*$/.test(line) ? line.replace(/[*_`#]/g, '').trim() : '';
    else if (/^\s*\(?\d{1,2}[.)]\s/.test(line) && !/:\s*$/.test(head)) head = '';
    return { line, item, head };
  });
}
const under = (head) => FORBIDS.test(head) || /\b(?:should|must|can|may|will)\s*:$/i.test(head);

/** The numbered parts of a long request ("4. VEHICLE SYSTEM" with its own points below); [] when the numbers are the points themselves. */
function requestSections(text) {
  const lines = outline(text).filter((x) => x.line.trim()), numbered = (x) => /^\s*\d{1,2}[.)]\s/.test(x.line);
  const found = lines.filter((x, i) => numbered(x) && lines[i + 1] && !numbered(lines[i + 1])).map((x) => x.item.slice(0, 160));
  return found.length >= 3 ? found : [];
}

/** The separate things a request lists ("- dark mode", "2. export to PDF"). A request without a list has none. */
function requestAsks(text) {
  const asks = [];
  for (const { item, head } of outline(text)) {
    // A prohibition ("Do not add a login") is a limit on every step, not a step: requestLimits keeps it.
    if (item.length > 2 && !FORBIDS.test(head) && !/^(?:do not|don['’]t|never|no|avoid)\b/i.test(item)) asks.push(item.slice(0, 160));
  }
  return asks.length > 1 ? [...new Set(asks)].slice(0, MAX_ASKS) : [];
}

/** What the user ruled out ("Do not use any library", "login lagbe na"), sentence by sentence, in their own words. */
function requestLimits(text) {
  const sentences = outline(text).flatMap(({ line, item, head }) => (item && under(head) ? [`${head} ${item}`] : (item || line).split(/(?<=[.!?।])\s+/))).filter((x) => !/^[^.!?]{0,60}:\s*$/.test(x));
  return [...new Set(sentences.map((x) => x.trim()).filter((x) => x.length > 5 && !/\?$/.test(x) && FORBIDS.test(x.replace(/\bkaj koro na\b/gi, ''))).map((x) => x.slice(0, 200)))].slice(0, 30);
}

const HAS_PARTS = /\b(?:app|application|site|website|webpage|page|dashboard|game|tool|system|program|shop|store|blog|editor|extension|bot)\b[^,:]{0,40}?(?:\b(?:with|including|includes|featuring|that has|which has)\b|:)\s*(.+)$/i;
const PART_ENDS = /\s*(?:\b(?:thakbe|lagbe|thakte hobe|dite hobe|kora jabe|korte parbe|kora jay|chai|dio|add koro)\b|থাকবে|লাগবে|করা যাবে|থাকতে হবে|চাই)\s*$/iu;
// "Write login and logout in src/a.js. Then add changePassword.": what is ordered by name, and only what has the form of a
// name in code or is one short thing. "Make it faster" and "keep it clean" name nothing that a file could show.
const ORDERED = /^(?:(?:please|then|and|also|next|now|finally|after that)[\s,]+)*(?:add|create|write|implement|build)\s+(.+)$/i;
const CODE_NAME = /^(?:[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+|[a-z]\w*_\w+|[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+)(?:\([^)]*\))?$/;
function orderedThings(sentence, split) {
  const said = ORDERED.exec(sentence)?.[1]?.replace(/\s+(?:in|to|into|inside|for|from|on|using|that|which|so that)\s.*$/i, '');
  if (!said) return [];
  const things = split(said).map((p) => p.replace(/[`"']/g, '').replace(/^(?:functions?|methods?|class(?:es)?)\s+/i, ''));
  if (things.some((p) => p.split(/\s+/).length > 3)) return [];
  return things.filter((p) => CODE_NAME.test(p) || (things.some((x) => CODE_NAME.test(x)) && /^\w{3,}$/.test(p)) || (/^[a-z]{4,}$/.test(p) && things.length > 1));
}

/**
 * The parts a sentence names in passing: "a notes app with login, dark mode and export to PDF", "login thakbe, dark mode
 * thakbe ar PDF export kora jabe". Three or more short ones only: fewer, or longer ones, are mostly ordinary prose.
 */
function inlineParts(text) {
  const parts = [], ordered = [];
  for (const sentence of withoutCode(text).split('\n').filter((line) => !listItem(line)).flatMap((line) => line.split(/(?<=[.!?।])\s+/))) {
    if (FORBIDS.test(sentence)) continue;
    const said = sentence.replace(/[.!?।\s]+$/u, '');
    const split = (x) => x.split(/\s*(?:[,;]|\s(?:and|plus|ar|ebong|&)\s|\s(?:এবং|আর|ও)\s)\s*/iu).map((p) => p.replace(/^(?:and|plus|ar|ebong|a|an|the|এবং|আর)\s+/iu, '').trim()).filter(Boolean);
    const named = split(HAS_PARTS.exec(said)?.[1] || '');
    const wished = split(said).filter((p) => PART_ENDS.test(p)).map((p) => p.replace(PART_ENDS, ''));
    ordered.push(...orderedThings(said, split));
    const found = named.length >= 3 ? named.map((p) => p.replace(PART_ENDS, '')) : wished;
    if (found.length >= 3 && found.every((p) => p.length > 1 && p.length <= 60 && p.split(/\s+/).length <= 7)) parts.push(...found);
  }
  return [...new Set([...parts, ...(ordered.length > 1 ? ordered : [])])].slice(0, MAX_ASKS);
}

const COMMON = new Set(('the and for with that this from into your you are was not but all any can should must have has use using make made add added create '
  + 'implement build show support work works working page app please need want like also when where which each every').split(' '));
const words = (text) => new Set((String(text || '').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [])
  .filter((word) => (word.length > 2 || /\d/.test(word)) && !COMMON.has(word)).map((word) => word.slice(0, 5)));

/** Share of the words of `text` that also occur in `other`, 0–1. */
function overlap(text, other) {
  const own = [...words(text)];
  if (!own.length) return 1;
  const rest = other instanceof Set ? other : words(other);
  return own.filter((word) => rest.has(word)).length / own.length;
}

/** Listed requests that no step covers, as "R2: export to PDF". The model may answer for one by its number in goalAlignment. */
function uncoveredAsks(asks, plan, tasks) {
  const planned = words([plan.architecture, ...tasks.filter((task) => task.id !== 'verify-plan')
    .flatMap((task) => [task.content, task.acceptance, ...(task.files || [])])].join(' '));
  return (asks || []).map((ask, index) => ({ id: `R${index + 1}`, ask }))
    .filter(({ id, ask }) => overlap(ask, planned) < 0.5 && !new RegExp(`\\b${id}\\b`).test(plan.goalAlignment || ''))
    .map(({ id, ask }) => `${id}: ${ask}`);
}

// Words that every program contains prove nothing (cut to five letters like the others): "exports.login" is no PDF export.
const SYNTAX = /^(?:expor|impor|class|funct|retur|defau|const|strin|numbe|text|data|file|files|new|get|set|user|users|run|walk|move)$/; // "run and jump": a game that walks has no word for it

/**
 * Listed requests of which not one word occurs in the work: `work` is the text and the names of all changed files.
 * Deliberately careful: a request counts as seen when any of its words is there, one without Latin words is not judged,
 * and nothing is said when none of the requests is recognised (another language, or a request that is no feature).
 */
function unseenAsks(asks, work) {
  const text = String(work || '').toLowerCase();
  // "list notes, search notes, export notes": the word they share says nothing about any one of them.
  const all = (asks || []).map((ask) => words(ask)), shared = (word) => all.filter((own) => own.has(word)).length > Math.max(1, all.length / 2);
  const judged = (asks || []).map((ask) => ({ ask, own: [...words(ask)].filter((word) => /^[a-z0-9]+$/.test(word) && !SYNTAX.test(word) && !shared(word)) })).filter((x) => x.own.length);
  const banglish = require('./banglish'), inBangla = banglish.isBanglish((asks || []).join(' ')) ? banglish.finder(text) : () => false;
  const unseen = judged.filter((x) => !x.own.some((word) => text.includes(word))
    && !(x.ask.toLowerCase().match(/[a-z]{3,}/g) || []).some((word) => x.own.includes(word.slice(0, 5)) && inBangla(word)));
  return unseen.length < judged.length ? unseen.map((x) => x.ask) : [];
}

/**
 * What must change before this plan can be carried out and checked; empty when it is good.
 * Plain string steps are an outline the lead works through itself, so only their coverage is judged.
 * @param {{ architecture?: string, goalAlignment?: string, structuredDag?: boolean }} plan
 * @param {{ id: string, content: string, status?: string, acceptance?: string, files?: string[] }[]} tasks
 * @param {string[]} [asks]
 */
function planProblems(plan, tasks, asks = []) {
  const problems = [];
  const open = tasks.filter((task) => task.status !== 'completed' && task.id !== 'verify-plan' && !isRequirementId(task.id));
  if (plan.structuredDag) {
    const name = (list) => list.slice(0, 8).map((task) => task.id).join(', ');
    const onlyDocs = (task) => !!task.files?.length && task.files.every((file) => DOC_FILE.test(file));
    const unchecked = open.filter((task) => !onlyDocs(task) && !checkable(task.acceptance));
    if (unchecked.length) {
      problems.push(`No runnable check: ${name(unchecked)}. Set acceptance to a command that fails when the step is wrong, such as \`npm run build\`, \`npx tsc --noEmit\`, \`node --test tests/x.test.js\` or \`node -e "require('assert')(…)"\`. A sentence about the result cannot be run.`);
    }
    const noFiles = open.filter((task) => !task.files?.length && !CHANGES_NO_FILES.test(task.content));
    if (noFiles.length) problems.push(`No files named: ${name(noFiles)}. List in files the paths each step creates or changes.`);
    const big = open.filter((task) => stepParts(task.content) >= MAX_STEP_PARTS || (task.files?.length || 0) > MAX_STEP_FILES);
    if (big.length) problems.push(`Too much in one step: ${name(big)}. Split each into steps that do one thing and can be checked alone.`);
  }
  const missing = uncoveredAsks(asks, plan, tasks);
  if (missing.length) {
    problems.push(`The user asked for these and no step covers them:\n${missing.slice(0, 12).map((ask) => `- ${ask}`).join('\n')}\nAdd a step for each. If a step already covers one, or it needs none, say so in goalAlignment by its number.`);
  }
  return problems;
}

/**
 * Takes over finished work when a plan for the same request is replaced, so a re-plan continues the job instead of
 * restarting it. Work is recognised by what it does: another step that reuses the ID is not done.
 * Changes `tasks` (statuses) and, while the old plan is still `underway`, returns the finished steps the new one left out.
 */
function carryFinished(tasks, { previous, underway }, maxTasks) {
  const same = (a, b) => String(a || '').trim().toLowerCase().replace(/\s+/g, ' ') === String(b || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const byId = new Map(previous.map((task) => [task.id, task]));
  for (const task of tasks) {
    const prev = byId.get(task.id);
    if (!prev) continue;
    const reworded = !/^step-\d+$/.test(task.id) && overlap(task.content, prev.content) >= 0.6 && overlap(prev.content, task.content) >= 0.6;
    if (prev.status === 'completed' && task.id !== 'verify-plan' && (same(task.content, prev.content) || reworded)) {
      // Another check than the one that passed: the work stays, its proof does not. The new check runs before anything is redone.
      if (task.acceptance && !same(task.acceptance, prev.acceptance)) {
        if (acceptanceCommand(task.acceptance)) { task.recheck = true; continue; }
        task.unchecked = true;
      } else if (prev.unchecked) task.unchecked = true;
      task.status = 'completed';
      if (prev.evidence) task.evidence = prev.evidence;
    } else if (['blocked', 'failed'].includes(prev.status) && prev.content === task.content && prev.acceptance === task.acceptance) {
      task.status = prev.status;
      if (prev.blocker) task.blocker = prev.blocker;
    }
  }
  if (!underway) return [];
  const ids = new Set(tasks.map((task) => task.id));
  const left = previous.filter((task) => task.status === 'completed' && task.id && task.id !== 'verify-plan'
    && !isRequirementId(task.id) && !/^follow-up-/.test(task.id) && !ids.has(task.id) && !tasks.some((other) => same(other.content, task.content)));
  return left.slice(0, Math.max(0, maxTasks - tasks.length)).map((task) => ({ ...task, dependsOn: [] }));
}

module.exports = { requestLimits, requestSections, inlineParts, listItem, unseenAsks, planProblems, requestAsks, carryFinished, checkable, stepParts };
