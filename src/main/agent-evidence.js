// @ts-check
// Evidence-based completion helpers and spec parsing for AgentSession.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const fg = require('fast-glob');
const tools = require('./tools');
const { readSpec } = require('./spec-file');
const { settledBy } = require('./check-verdict');
const { changedExpectation } = require('./corrected-check');
const { followUpRequestKey } = require('./follow-up-title');

const ALL = "(?:all|every|everything|each|the (?:whole )?(?:app|application|project|site|page|feature|features|task|work|system|implementation))";
const DONE = '(?:done|met|complete[d]?|finished|addressed|implemented|working|works?|ready|pass(?:es|ed|ing)?|in place|verified)';
/** Claims that the whole work is finished or proven, in the languages the models answer in. */
const CLAIMS_ALL = [
  /\b(?:production[- ]ready|fully (?:implemented|working|functional|tested)|verified|works end to end|fixed and tested|(?:tested|implemented|complete|done) and (?:working|tested|ready|verified))\b/i,
  new RegExp(`\\b${ALL}\\b[^.!?\\n]{0,50}\\b${DONE}\\b`, 'i'),
  /\b(?:implemented|completed|finished|built|added|covered) (?:all|every|everything)\b/i,
  /^\W*(?:all )?(?:done|finished|complete[d]?)\b/i,
  /\b(?:sob|shob|shobkichu|sobkichu|puro)\b[^.!?\n]{0,40}\b(?:shesh|sesh|hoyeche|hoye geche|thik|cholche|ready|done|complete)\b/i,
  /(?:সব|সবকিছু|পুরো)[^।.!?\n]{0,40}(?:শেষ|হয়েছে|সম্পন্ন|ঠিক|চলছে|প্রস্তুত)/,
];

/** Says that every requirement was proved. That is wrong as soon as one was not. */
const CLAIMS_EACH = [
  /\b(?:all|every|each)\b[^.!?\n]{0,30}\b(?:requirements?|features?|points?|criteria)\b[^.!?\n]{0,40}\b(?:verified|tested|proven|proved|pass(?:es|ed|ing)?)\b/i,
  /\b(?:everything|fully|100 ?%)\b[^.!?\n]{0,25}\b(?:verified|tested|proven)\b/i,
  /\b(?:sob|shob|shobgulo|sobgulo)\b[^.!?\n]{0,40}\b(?:verified|tested|pass)\b/i,
  /(?:সব|প্রতিটি)[^।.!?\n]{0,40}(?:যাচাই|পরীক্ষিত|পাস)/,
];

/**
 * When the last answer claims the work is done or verified but DROPs proved less than 80% of the requirements, or
 * claims that each one is proved while any is not, the note to append to it (or null).
 */
function unprovenClaimNote(messages, ok, total, open = []) {
  if (!total || ok >= total) return null;
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant') return null;
  const text = (Array.isArray(last.content) ? last.content : [{ text: String(last.content || '') }]).map((b) => b.text || '').join(' ');
  if (!(ok >= total * 0.8 ? CLAIMS_EACH : CLAIMS_ALL).some((claim) => claim.test(text)) || admitsUnfinished(text)) return null;
  if (/\b(not verified|could not verify|unverified|0 of \d+|not (?:yet )?(?:tested|checked|finished|complete|done))\b|শেষ হয়নি|(?:shesh|sesh) hoy ?(?:ni|nai)/i.test(text)) return null;
  return `[DROPs] Not proven: only ${ok} of ${total} requirements passed a check that DROPs ran itself${open.length ? ` (not verified: ${open.slice(0, 12).join(', ')}${open.length > 12 ? ', …' : ''})` : ''}. Treat the claims above as unverified until those checks pass.`;
}

/** Content fingerprint for the monitored source files. Return null if the scan cannot finish within its bounds. */
/** Every source file of the project with what is in it, or null when that cannot be read in full. */
function sourceState(root) {
  try {
    const entries = fg.sync('**/*', {
      cwd: root, onlyFiles: true, stats: true, dot: true, suppressErrors: false, followSymbolicLinks: false,
      ignore: ['**/node_modules/**', '**/.next/**', '**/.git/**', '**/dist/**', '**/build/**', '**/coverage/**', '**/test-results/**', '**/.drops/**', '**/.bit/**', '**/.h2o/**', '**/*.log', '**/.turbo/**'],
    });
    if (entries.length > 20_000) return null;
    const files = new Map();
    let bytes = 0;
    for (const entry of entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
      const file = path.join(root, entry.path);
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) { files.set(entry.path, `link ${fs.readlinkSync(file)}`); continue; }
      if (!stat.isFile()) continue;
      bytes += stat.size;
      if (bytes > 128 * 1024 * 1024) return null;
      const content = fs.readFileSync(file);
      if (content.length !== stat.size) return null;
      files.set(entry.path, `${content.length} ${crypto.createHash('sha256').update(content).digest('hex')}`);
    }
    return files;
  } catch { return null; }
}

// The throwaway script of the last check. DROPs removes it itself, and that took back every proof given just before.
const THROWAWAY = /(?:^|[\\/])tmp-check(?:-old)?\.[a-z]{1,4}$/i;

/** One hash for the state of the project; without the files the app itself writes, when they are known. */
function sourceFingerprint(root, ignoredFile = null, appData = [], files = sourceState(root)) {
  if (!files) return null;
  const own = new Set(appData), h = crypto.createHash('sha256');
  for (const [name, state] of files) {
    if (own.has(name) || THROWAWAY.test(name) || (ignoredFile && path.relative(ignoredFile, path.join(root, name)) === '')) continue;
    h.update(JSON.stringify([name, state]));
  }
  return h.digest('hex');
}

const NOT_APP_DATA = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|java|kt|cs|php|swift|c|cc|cpp|h|hpp|sh|ps1|bat|html?|css|scss|less|md|ya?ml|toml|ini|lock|sql|prisma)$|(?:^|\/)(?:package(?:-lock)?|[jt]sconfig[\w.-]*|composer|deno|manifest|vercel|\w+\.config|\.[\w.-]+)(?:\.jsonc?)?$/i;
/** What changed between two states when it is only files an app keeps its data in (data.json, app.db, an upload); null: code changed. */
function appDataWritten(before, after) {
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name));
  return changed.every((name) => !NOT_APP_DATA.test(name)) ? changed : null;
}

const hasPassingEvidence = (req) => req.status === 'verified'
  || (req.status === 'unverified' && !req.qa && req.evidence?.passed);
const verifiedCount = (reqs) => (reqs || []).filter(hasPassingEvidence).length;

function evidenceNudgeAllowed(run, reqs) {
  if (!(reqs || []).some((r) => !r.soft && !hasPassingEvidence(r))) return false;
  if ((run.evidenceTotalNudges || 0) >= 8) return false;
  // A nudge that led to a new verified requirement resets the count of fruitless nudges.
  if (run.evidenceNudges && verifiedCount(reqs) > (run.evidenceVerifiedAtNudge ?? -1)) run.evidenceNudges = 0;
  // An agent that has not run a single check gets more nudges (four), each naming where to start.
  return (run.evidenceNudges || 0) < ((run.checkCalls || 0) === 0 ? 4 : 2);
}

/** Facts a QA check must copy exactly: demo accounts, routes, test ids and the app's base URL. */
function specFacts(doc) {
  const text = String(doc || '');
  const emails = [...new Set(text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) || [])].slice(0, 12);
  const accounts = emails.map((email) => {
    const i = text.indexOf(email);
    const near = text.slice(i, i + 160);
    // A password is either labelled ("password: x") or the very next quoted token after the email,
    // with letters and digits ("`a@b.test` – `Admin12345`"). An email with no password is not an account.
    const pw = /\b(?:password|pwd)\b(?:\s*(?:[:=]|is)\s*[`"']?|\s*[`"'])([^\s`"'|,;)]{4,40})/i.exec(text.slice(Math.max(0, i - 60), i + 160))
      || /^[`"']?\s*[–:|,/-]\s*[`"']((?=[^\s`"']*\d)(?=[^\s`"']*[a-z])[^\s`"']{6,40})[`"']/i.exec(near.slice(email.length));
    return { email, password: pw ? pw[1] : null };
  }).filter((a) => a.password);
  const routes = [...new Set((text.match(/(?<![\w:/.])\/[a-z0-9][\w\-/[\]:]*/gi) || []).filter((r) => !/\.(md|ts|tsx|js|json|css)$/i.test(r)))].slice(0, 40);
  const testIds = [...new Set([...text.matchAll(/data-testid=["'`]?([\w-]+)|testid=([\w-]+)|`([a-z]+(?:-[a-z0-9]+)+)`/g)].map((m) => m[1] || m[2] || m[3]).filter(Boolean))].slice(0, 80);
  const port = /localhost:(\d{2,5})/.exec(text)?.[1] || /\bport\b[^\d\n]{0,16}?(\d{4,5})\b/i.exec(text)?.[1];
  return { accounts, routes, testIds, base: `http://localhost:${port || '3000'}`, portNamed: !!port };
}

const demoPasswordRef = (email) => `DROPS_DEMO_PASSWORD_${crypto.createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 12)}`;
const isDemoAccount = (email) => /@(?:example|test|local|localhost)$|\.(?:test|example|local)$/i.test(email);

function redactSpecPasswords(text, facts = specFacts(text)) {
  for (const { email, password } of facts.accounts) {
    const literal = password.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = String(text).replace(new RegExp(`(?<![\\w])${literal}(?![\\w])`, 'g'),
      isDemoAccount(email) ? demoPasswordRef(email) : '[redacted]');
  }
  return String(text);
}

function factsText(f) {
  return [
    `Base URL: ${f.base}`,
    `Demo accounts named in the specification: ${f.accounts.length ? f.accounts.map((a) => `${a.email} / ${isDemoAccount(a.email) ? demoPasswordRef(a.email) : '[redacted]'}`).join('; ') : 'none (sign up a new account where one is needed)'}`,
    `Routes named: ${f.routes.join(', ') || 'none'}`,
    `Test ids named: ${f.testIds.join(', ') || 'none (use labels and visible text)'}`,
  ].join('\n');
}

/** The app's origin when nothing answers there (connection refused or no reply in 3 s); null when it is up. */
async function appDown(url, sandbox) {
  let target;
  try { target = new URL(sandbox ? sandbox.mapUrl(String(url)) : String(url)); } catch { return null; }
  if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(target.hostname)) return null;
  try { await fetch(target.origin + '/', { signal: AbortSignal.timeout(3000), redirect: 'manual' }); return null; } catch { return target.origin; }
}

/** The numbered requirements of the document named in the task (FR, SEC, REQ, NFR), or []. */
function specRequirements(root, task) {
  const spec = readSpec(root, task);
  if (!spec?.requirements.length) return [];
  const list = spec.requirements.map((r) => ({ ...r, text: redactSpecPasswords(r.text, specFacts(spec.doc)) }));
  return Object.assign(list, { doc: spec.doc, docName: spec.name });
}

/** Keeps earlier evidence for requirements that are unchanged; new or reworded ones start unverified. */
function mergeRequirements(old = [], fresh = []) {
  return fresh.map((r) => {
    const prev = old.find((o) => o.id === r.id && o.text === r.text);
    return prev ? prev : { id: r.id, text: r.text, status: 'unverified', evidence: null, ...(r.soft ? { soft: true } : {}) };
  });
}

const CHECK_REQUIREMENT_DEF = {
  name: 'check_requirement',
  description: 'Prove that one requirement from the spec works. You describe a check; DROPs runs it itself and records VERIFIED or NOT verified from the real result (your own statement is never evidence). Kinds: "command" — a test or script that exercises this requirement (exit code 0, and `expect` text in its output if given); "browser" — browser steps like the browser tool ({action, url|target|value|key}) ending on a page that must show `expect`; "http" — a request to the running app whose response must be 2xx and contain `expect`. Check each requirement after building it; re-check after fixing it.',
  input_schema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Requirement id, e.g. FR-3' },
      kind: { type: 'string', enum: ['command', 'browser', 'http'] },
      command: { type: 'string', description: 'kind=command: the test or script to run' },
      steps: { type: 'array', items: { type: 'object' }, description: 'kind=browser: steps, e.g. [{"action":"open","url":"http://localhost:3000/login"},{"action":"fill","target":"Email","value":"a@b.co"},{"action":"click","target":"Log in"}]' },
      url: { type: 'string', description: 'kind=http' },
      method: { type: 'string', description: 'kind=http, default GET' },
      body: { type: 'string', description: 'kind=http, JSON text for POST/PUT' },
      expect: { type: 'string', description: 'Text that must appear in the output / final page / response. Required for browser and http.' },
      use_qa: { type: 'boolean', description: 'Run the independent QA check written for this requirement (when one exists, only it can verify the requirement).' },
      dispute: { type: 'string', description: 'Only with use_qa, once per requirement: say why the QA check itself is wrong (e.g. it logs in with an account the spec does not name, or expects text the spec does not ask for). The QA agent re-reads the spec and decides; it never sees your code.' },
    },
    required: ['id'],
  },
};
tools.registerDef(CHECK_REQUIREMENT_DEF);

function specPlanNote(root, task) {
  const spec = readSpec(root, task);
  if (!spec) return null;
  const n = spec.name, doc = redactSpecPasswords(spec.doc), short = (s) => (s.length > 90 ? s.slice(0, 87) + '…' : s);
  const cut = (lines) => { const body = lines.join('\n'); return body.length > 4000 ? body.slice(0, 4000) + '\n- … (see the document for the rest)' : body; };
  if (spec.points.length && !spec.requirements.length) {
    return `[DROPs plan] ${n} lists ${spec.points.length} points. The task is all of them, not a first part. Before writing code, make a todo_write plan that covers every point, then work through it one item at a time and check each:\n${cut(spec.points.map((x) => `- ${short(redactSpecPasswords(x, specFacts(spec.doc)))}`))}`;
  }
  const journeys = [...doc.matchAll(/^\s*[-*]\s*\*{0,2}(J\d+)\*{0,2}[\s:.–-]+(.+)$/gm)].map((m) => ({ id: m[1], text: m[2].trim() }));
  const reqs = specRequirements(root, task), fr = reqs.filter((r) => r.id.startsWith('FR')), rest = reqs.filter((r) => !r.id.startsWith('FR'));
  const body = cut([...fr, ...rest, ...journeys].map((r) => `- ${r.id}: ${short(r.text)}`));
  return `[DROPs plan] ${n} lists ${fr.length} functional requirements${journeys.length ? ` and ${journeys.length} key journeys` : ''}${rest.length ? `, plus ${rest.length} other${rest.length > 1 ? 's' : ''}` : ''}. The task is all of them, not a first part. Before writing code, make a todo_write plan that covers every requirement (group related ones, e.g. "Contacts: FR-3, FR-4, FR-5"), then work through it one item at a time. Each functional requirement counts as done only when check_requirement has VERIFIED it (DROPs runs the check itself; your word is not evidence):\n${body}`;
}

/** A phrase in an agent's final answer that admits part of the task is still undone, or null. */
function admitsUnfinished(text) {
  const t = String(text || '');
  const pats = [
    /\b(?:ready for|prepared for|foundation for)\s+the\s+remaining\s+\w+(?:\s+\w+)?/i,
    /\bthe\s+remaining\s+(?:features|requirements|pages|screens|functionality|work|items|parts|endpoints)\b(?!\s+(?:are|were|have been)\s+(?:done|complete|completed|implemented))/i,
    /\b(?:not|n't)\s+(?:yet\s+)?(?:been\s+)?(?:implemented|built|done)\s+yet\b/i,
    /\b(?:still|yet)\s+(?:needs?|has|have)\s+to\s+be\s+(?:implemented|built|added|done)\b/i,
    /\b(?:left|remain(?:s|ing)?)\s+to\s+(?:implement|build|do)\b/i,
    /\b(?:ready|about|going)\s+to\s+(?:proceed|start|begin|move on|continue)\s+(?:with|to|on)?\s*(?:implementing|building|the|adding|work)\b/i,
    /\bI(?:'ll|\s+will)\s+(?:now|next)\s+(?:implement|build|add|proceed|continue|work on)\b/i,
    /\bnext(?:\s+step)?,?\s+I(?:'ll|\s+will)\s+(?:implement|build|add)\b/i,
    /\b(?:will|can)\s+be\s+(?:implemented|added|built)\s+(?:later|next|in a (?:later|future|follow-up))\b/i,
    /\bcan\s+now\s+be\s+(?:layered|added|built|implemented)\b/i,
    /\bI(?:'m|\s+am)\s+(?:now\s+)?(?:proceeding|moving\s+on|continuing|going)\s+(?:to|with)\s+(?:implement|build|add|the)\w*\b/i,
    /\bfurther\s+feature\s+(?:implementation|work|development)\b/i,
    /\b(?:further|additional|remaining)\s+(?:specific\s+)?(?:functional\s+)?(?:logic|development|functionality)\b[^.]{0,60}\b(?:can|will|should|needs?)\b/i,
    // The same in Banglish and Bangla. "Kichu baki nai" (nothing is left) and "baki test pass" are not admissions.
    /\bbaki\s+(?:ach?he|ase|roye|thaklo|ro(?:i|y)lo)\b/i,
    /\b(?:ekhono|akhono)\b[^.!?\n]{0,50}\b(?:banano|bananoi|implement|toiri|shesh|sesh|add|jog)\s*(?:kora\s+)?ho(?:y|i)\s*(?:ni|nai|nei)\b/i,
    /\b(?:pore|porer\s+dhap[ei]|erpor|er\s+por)\b[^.!?\n]{0,50}\b(?:banabo|banate\s+hobe|(?:add|implement|jog|toiri|shesh|sesh)\s+(?:kor(?:bo|a\s+hobe|te\s+hobe)|kore\s+di(?:bo|chchi)))\b/i,
    /(?:কাজ|ফিচার|অংশ|পেজ)[^।.!?\n]{0,40}বাকি\s*(?:আছে|রয়েছে|রয়েছে|থাকল|রইল)/,
    /এখনো[^।.!?\n]{0,50}(?:তৈরি|যোগ|শেষ|বানানো|সম্পন্ন)\s*(?:করা\s*)?(?:হয়নি|হয়নি|হয় নি|হয় নি|হয়নাই|বাকি)/,
    /(?:পরে|পরের ধাপে|এরপর)[^।.!?\n]{0,50}(?:বানাব|যোগ করব|যোগ করা হবে|তৈরি করব|তৈরি করা হবে|শেষ করব)/,
  ];
  // "If you want, I can add a wishlist later" offers something extra; it does not say the task is unfinished.
  const offer = /\b(?:if you(?:'d| would)?\s+(?:want|like|prefer|wish)|optional(?:ly)?|chai?le|chan\s+to|bolle|dorkar\s+hole|lagle)\b|চাইলে|বললে|দরকার হলে|লাগলে/i;
  const later = /\b(?:later|next|in a|pore|porer|erpor)\b|er\s+por|পরে|পরের|এরপর/i;
  for (const p of pats) {
    for (const m of t.matchAll(new RegExp(p.source, `${p.flags}g`))) {
      const from = Math.max(...['.', '!', '?', '।', '\n'].map((c) => t.lastIndexOf(c, m.index - 1))) + 1;
      const sentence = t.slice(from).split(/(?<=[.!?।\n])/)[0];
      if (!(offer.test(sentence) && later.test(m[0]))) return m[0].trim();
    }
  }
  return null;
}

function normalizeVerifyCommand(command) {
  let c = String(command || '').trim().replace(/^npm test$/, 'npm run test');
  // Strip leading `cd <dir> &&` / `cd <dir>;` and trailing PowerShell `2>&1 | Select-...` so rechecks match.
  c = c.replace(/^cd\s+(?:"[^"]+"|'[^']+'|\S+)\s*(?:&&|;)\s*/i, '');
  c = c.replace(/\s*2>&1\s*\|\s*Select-.*$/i, '').trim();
  return c;
}

/** Tracks checks by scope and command, and preserves an observed failure until it is rechecked. */
function recordVerification(data, run, { command, scope = '.', passed, output = '', toolId = undefined, parts = undefined, empty = false }) {
  const display = scope === '.' ? command.trim() : `${scope}: ${command.trim()}`;
  const normalized = normalizeVerifyCommand(command);
  const key = JSON.stringify([scope, normalized]);
  const checks = data.verificationChecks ||= [];
  const previous = checks.find((check) => check.key === key);
  const detail = (empty && 'the test command found no tests at all: add a test for this change, or run the changed code in another check')
    || String(output).split(/\r?\n/).find((line) => /Error|FAIL|not ok/i.test(line) && !/\bfail(?:ed|ures?)?:?\s+0\b|\b0 fail/i.test(line))
    || String(output).trim().split(/\r?\n/).at(-1) || 'verification failed';
  const tests = passed ? require('./turn-result').passedTests(output) : 0;
  const isShellSyntaxNoise = !passed && /not a valid statement separator|ParserError/i.test(String(output));
  const failure = (passed || isShellSyntaxNoise) ? null : detail.trim().slice(0, 240);
  const recovered = passed && previous?.failure ? previous.failure : previous?.recovered;
  const recoveredToolId = passed && previous?.failure ? previous.toolId : previous?.recoveredToolId;
  // The same check passed on another line ("npm run test; git status" failed, "npm run test" passed): it is settled.
  // A test command without any test proved nothing, and any later check that passes does.
  const bent = new Map(passed ? checks.filter((check) => check.key !== key && check.failure && /Assert/.test(check.failure))
    .map((check) => /** @type {[any, string]} */ ([check, changedExpectation(check.display, display)])).filter(([, how]) => how) : []);
  for (const [check, how] of bent) (run.changedChecks ||= new Map()).set(check.key, how);
  if (passed) run.changedChecks?.delete(key);
  const settled = passed ? checks.filter((check) => check.key !== key && check.failure && (check.scope || '.') === scope
    && (bent.has(check) || check.empty || settledBy(check.parts, parts) || scriptGone(data.projectDir, check))) : [];
  const next = isShellSyntaxNoise
    ? checks
    : [...checks.filter((check) => check.key !== key && !settled.includes(check)), { key, scope, display, failure, recovered, toolId, recoveredToolId, checkedAt: Date.now(),
      ...(tests ? { tests } : {}), ...(parts?.length ? { parts } : {}), ...(!passed && empty ? { empty: true } : {}), ...(passed && !tests && require('./verify').reportsEmptyTestSuite(output) ? { noTests: true } : {}) }];
  // Keep outstanding failures even when a long run executes many successful checks.
  data.verificationChecks = next.filter((check) => check.failure).concat(next.filter((check) => !check.failure).slice(-20));
  // Only a failure seen in this task fails this task. An older one stays listed as an unresolved issue, but
  // it no longer sends every later task back to "fix" it.
  const since = run.startedAt || 0;
  const hasFailingCheck = data.verificationChecks.some((check) => check.failure && (check.checkedAt || 0) >= since);
  const oldIssues = (passed && !hasFailingCheck)
    ? []
    : (data.unresolvedIssues || []).filter((issue) => !checks.some((check) =>
      check.failure && issue === `${check.display}: ${check.failure}`) && !issue.startsWith(`${display}: `));
  data.unresolvedIssues = [...new Set([...oldIssues, ...data.verificationChecks.filter((check) => check.failure)
    .map((check) => `${check.display}: ${check.failure}`)])].slice(-10);
  run.verifiedAfterEdit = true;
  run.lastVerify = hasFailingCheck ? 'fail' : 'pass';
  return passed && previous?.failure ? `[DROPs] Recheck passed after failing with: ${previous.failure}` : '';
}

/**
 * `node -e "..."` or `python -c "..."` whose own text does not parse, most often because the shell changed its quotes:
 * no line of it ran, so it says nothing about the project. An error while it runs has a frame of the script itself.
 */
function brokenOneLiner(command, output) {
  if (!/^\s*(?:node(?:\.exe)?\s+(?:--?[\w-]+(?:=\S+)?\s+)*(?:-e|-p|-pe|--eval|--print)|(?:python3?|py)\s+-c)\s/i.test(command) || require('./check-verdict').commandParts(command).length !== 1) return false;
  const out = String(output || '').trimStart();
  // PowerShell did not accept the quotes and never started the program.
  if (/^[\w.-]+ : ScriptBlock should only be specified/.test(out)) return /IncorrectValueForCommandParameter/.test(out);
  if (/^\[eval[^\]\s]*\]:\d+/.test(out)) return /^SyntaxError:/m.test(out) && !/^\s+at .*\[eval[^\]\s]*\]:\d+:\d+|^\s+at JSON\.parse/m.test(out);
  return /^File "<string>", line \d+/.test(out) && /^SyntaxError:/m.test(out);
}

/** A failed check of the agent's own script that it has deleted since ("node verify.js" before the fix) can never pass again. */
function scriptGone(root, check) {
  const script = check.parts?.length === 1 && /^(?:node|python3?|py|bash|sh|ruby|php|deno run|bun|tsx)\s+(?:-\S+\s+)*["']?([\w./\\-]+\.\w{1,4})["']?(?:\s|$)/.exec(check.parts[0])?.[1];
  return !!root && !!script && !require('fs').existsSync(require('path').resolve(root, script));
}

/** After scratch scripts were deleted: their old failures are settled when another check has passed since. */
function settleDeletedScripts(data, run) {
  const checks = data.verificationChecks || [];
  const lastPass = Math.max(0, ...checks.filter((c) => !c.failure).map((c) => c.checkedAt || 0));
  const settled = checks.filter((c) => c.failure && (c.checkedAt || 0) <= lastPass && scriptGone(data.projectDir, c));
  if (!settled.length) return;
  data.verificationChecks = checks.filter((c) => !settled.includes(c));
  data.unresolvedIssues = (data.unresolvedIssues || []).filter((issue) => !settled.some((c) => issue === `${c.display}: ${c.failure}`));
  if (run.lastVerify === 'fail' && !data.verificationChecks.some((c) => c.failure && (c.checkedAt || 0) >= (run.startedAt || 0))) run.lastVerify = 'pass';
}

/**
 * Drops failed checks (and their unresolved-issue lines) that name project files which no longer exist, such
 * as `python chess3d.py` after chess3d.py was deleted: they can never pass again and only confuse the agent.
 */
function pruneStaleChecks(data, root) {
  const fs = require('fs');
  const path = require('path');
  const gone = (text) => {
    const files = String(text).match(/[\w./\\-]+\.[a-z0-9]{1,5}\b/gi) || [];
    const local = files.filter((f) => !/^https?:/i.test(f) && !/^\d+(\.\d+)+$/.test(f));
    return local.length > 0 && local.every((f) => {
      try { return !fs.existsSync(path.resolve(root, f)); } catch { return false; }
    });
  };
  const stale = (data.verificationChecks || []).filter((check) => check.failure && gone(check.display));
  if (!stale.length) return 0;
  const staleDisplays = new Set(stale.map((check) => check.display));
  data.verificationChecks = data.verificationChecks.filter((check) => !stale.includes(check));
  data.unresolvedIssues = (data.unresolvedIssues || []).filter((issue) =>
    ![...staleDisplays].some((display) => issue.startsWith(`${display}: `)));
  return stale.length;
}

const COMMAND_FILE = /[\w./\\-]+\.[a-z][a-z0-9]{0,4}\b/gi;
const TEST_RUN = /\s--test\b|\b(?:npm|pnpm|yarn|bun) (?:run )?(?:test|t)\b|\b(?:pytest|vitest|jest|mocha|rspec|phpunit)\b|\b(?:go|cargo|dotnet) test\b/i;
const TEST_FILE = /(?:^|\/)(?:tests?|spec|__tests__)\/|[._-](?:test|spec)\.[a-z]+$|(?:^|\/)test_[^/]*$/i;

/**
 * Drops a failed check that only ran a throwaway file this task made and has deleted: nothing can pass it again,
 * so asking for a recheck cannot end. Another check must have passed after it, and a deleted test file still counts.
 * The same for the project's program run on such a file ("node cli.js demo.txt", often to see it fail on purpose):
 * then real tests must have passed after it, and every other part of the line must be no test, or have passed itself.
 */
function dropScratchFailures(data, run, root) {
  const made = run.scratchFiles;
  const checks = data.verificationChecks || [];
  if (!made?.size) return 0;
  const fs = require('fs');
  const path = require('path');
  const isGoneScratch = (file) => {
    const key = file.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
    return made.has(key) && !TEST_FILE.test(key) && !fs.existsSync(path.resolve(root, file));
  };
  const filesOf = (text) => String(text).match(COMMAND_FILE) || [];
  const ranOnScratch = (check) => {
    const parts = check.parts?.length ? check.parts : [check.display];
    const later = checks.filter((other) => !other.failure && (other.checkedAt || 0) >= (check.checkedAt || 0));
    return parts.some((part) => filesOf(part).some(isGoneScratch))
      && later.some((other) => (other.tests || 0) > 0 && !filesOf(other.display).some(isGoneScratch))
      && parts.every((part) => !TEST_RUN.test(part) || later.some((other) => other.parts?.includes(part)));
  };
  const dropped = checks.filter((check) => {
    if (!check.failure) return false;
    if (ranOnScratch(check)) return true;
    const files = String(check.display).match(COMMAND_FILE) || [];
    return files.length > 0 && files.every(isGoneScratch)
      && checks.some((other) => !other.failure && (other.checkedAt || 0) >= (check.checkedAt || 0)
        && !(String(other.display).match(COMMAND_FILE) || []).some(isGoneScratch));
  });
  if (!dropped.length) return 0;
  data.verificationChecks = checks.filter((check) => !dropped.includes(check));
  data.unresolvedIssues = (data.unresolvedIssues || []).filter((issue) => !dropped.some((check) => issue.startsWith(`${check.display}: `)));
  if (run.lastVerify === 'fail' && !data.verificationChecks.some((check) => check.failure && (check.checkedAt || 0) >= (run.startedAt || 0))) run.lastVerify = 'pass';
  return dropped.length;
}

const MAX_PLAN_TASKS = 40;
const TASK_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const MAX_PLAN_DEPTH = 6;

/** Turn a written implementation plan or a requirements list into an executable task graph. */
function decomposePlan({ steps = [], requirements = [], verification = '' }) {
  const rawSteps = (Array.isArray(steps) ? steps : []).filter((step) => {
    if (typeof step === 'string') return step.trim().length > 0;
    return step && typeof step === 'object' && String(step.content ?? step.text ?? step.step ?? '').trim().length > 0;
  });
  const hasExplicitDeps = rawSteps.some((step) => step && typeof step === 'object' && Array.isArray(step.dependsOn));
  /** @type {{ id: string, content: string, status: string, dependsOn: string[], acceptance?: string, files?: string[], evidence?: string, blocker?: string }[]} */
  const tasks = rawSteps.map((step, index) => {
    if (typeof step === 'string') {
      return {
        id: `step-${index + 1}`,
        content: step.trim(),
        status: 'pending',
        dependsOn: !hasExplicitDeps && index ? [`step-${index}`] : [],
      };
    }
    const id = String(step.id || '').trim() || `step-${index + 1}`;
    const content = String(step.content ?? step.text ?? step.step ?? '').trim();
    const dependsOn = Array.isArray(step.dependsOn)
      ? step.dependsOn.map((d) => String(d).trim()).filter(Boolean)
      : (!hasExplicitDeps && index ? [String(rawSteps[index - 1]?.id || '').trim() || `step-${index}`] : []);
    const task = { id, content, status: 'pending', dependsOn };
    if (step.acceptance && String(step.acceptance).trim()) task.acceptance = String(step.acceptance).trim();
    if (Array.isArray(step.files) && step.files.length) {
      task.files = step.files.map((f) => String(f).trim().replace(/\\/g, '/')).filter(Boolean);
    }
    return task;
  });

  const dependedOn = new Set(tasks.flatMap((t) => t.dependsOn || []));
  const leafIds = tasks.filter((t) => !dependedOn.has(t.id)).map((t) => t.id);
  const reqDeps = leafIds.length ? leafIds : (tasks.length ? [tasks.at(-1).id] : []);
  for (const req of new Map(requirements.map((req) => [req.id, req])).values()) {
    tasks.push({
      id: req.id, content: req.text, status: 'pending', dependsOn: [...reqDeps],
      acceptance: `Run check_requirement for ${req.id}`,
    });
  }
  if (verification && tasks.length) {
    tasks.push({
      id: 'verify-plan', content: 'Verify the combined result', status: 'pending',
      dependsOn: tasks.map(({ id }) => id), acceptance: verification,
    });
  }
  return tasks;
}

/**
 * A plan step with no ID, or one with other characters ("Step 1: UI"), gets a valid ID here, the same one every
 * time, and the steps that wait for it follow. Sending the plan back for this costs a slow model minutes.
 * Two steps with one ID stay an error: which of them is meant is not for DROPs to guess.
 */
function repairTaskIds(todos) {
  if (!todos.some((t) => t.id || t.dependsOn?.length || t.acceptance)) return; // a plain list needs none
  const taken = new Set(todos.map((t) => String(t.id ?? '')).filter((id) => TASK_ID.test(id)));
  const renamed = new Map();
  todos.forEach((t, i) => {
    const old = String(t.id ?? '').trim();
    if (TASK_ID.test(old)) { t.id = old; return; }
    if (renamed.has(old)) { t.id = renamed.get(old); return; }
    const base = old.normalize('NFKD').replace(/[^a-z0-9_-]+/gi, '-').replace(/^[-_]+|-+$/g, '').slice(0, 34) || `step-${i + 1}`;
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    taken.add(id);
    if (old) renamed.set(old, id);
    t.id = id;
  });
  // "dependsOn: 1" in a plan whose steps carry no number means the first step.
  const byNumber = (id) => (/^\d+$/.test(String(id).trim()) && !taken.has(String(id).trim()) ? todos[Number(id) - 1]?.id : undefined);
  for (const t of todos) if (t.dependsOn) t.dependsOn = t.dependsOn.map((id) => renamed.get(String(id).trim()) || byNumber(id) || id);
}

/** Validate a dependency-aware plan while retaining compatibility with plain todo lists. */
function plannedTodos(todos, opts = {}) {
  if (!Array.isArray(todos) || !todos.some((item) => item.id || item.dependsOn?.length || item.acceptance)) return null;
  if (todos.length > MAX_PLAN_TASKS) {
    throw new Error(`Plan has ${todos.length} tasks, exceeding the maximum of ${MAX_PLAN_TASKS}. Split the work into smaller phases.`);
  }
  const byId = new Map();
  for (const item of todos) {
    if (!TASK_ID.test(item.id || '') || byId.has(item.id)) {
      throw new Error('Each planned task needs a unique ID of 1–40 letters, digits, underscores or hyphens.');
    }
    byId.set(item.id, item);
  }
  const depths = new Map();
  const visiting = new Set();
  const visit = (id) => {
    if (depths.has(id)) return depths.get(id);
    if (visiting.has(id)) throw new Error(`Task dependencies contain a cycle at ${id}.`);
    const item = byId.get(id);
    if (!item) throw new Error(`Unknown task dependency: ${id}.`);
    visiting.add(id);
    let maxDepDepth = 0;
    for (const dependency of item.dependsOn || []) {
      const d = visit(dependency);
      if (d > maxDepDepth) maxDepDepth = d;
    }
    visiting.delete(id);
    const depth = 1 + maxDepDepth;
    depths.set(id, depth);
    return depth;
  };
  let maxDepth = 0;
  for (const id of byId.keys()) {
    const d = visit(id);
    if (d > maxDepth) maxDepth = d;
  }
  if (!opts.allowDeepLinear && maxDepth > MAX_PLAN_DEPTH) {
    throw new Error(`Plan dependency graph is ${maxDepth} levels deep, exceeding the maximum of ${MAX_PLAN_DEPTH} levels. Parallelize independent steps or split the work.`);
  }
  const ready = [];
  for (const item of todos) {
    const unmet = (item.dependsOn || []).filter((id) => byId.get(id).status !== 'completed');
    // A finished step stays finished while a step before it is only checked again.
    const waiting = item.status === 'completed' ? unmet.filter((id) => !byId.get(id).recheck) : unmet;
    if (waiting.length && ['in_progress', 'completed'].includes(item.status)) {
      throw new Error(`Task ${item.id} still depends on ${waiting.join(', ')}.`);
    }
    if (!unmet.length && item.status === 'pending') ready.push(item.id);
  }
  return ready;
}

// The model can update a tracked follow-up by ID, but replacing the rest of the plan must not drop it.
function keepUserFollowUps(previous, todos) {
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const tracked = new Map((previous || []).filter((task) => String(task.id || '').startsWith('follow-up-')).map((task) => [task.id, task]));
  const updated = [];
  const seenIds = new Set();
  const seenContents = new Set();
  for (const raw of (todos || [])) {
    const prior = tracked.get(raw.id);
    let task = raw;
    if (prior?.requestKey) {
      const echo = followUpRequestKey(raw.content) === prior.requestKey;
      task = { ...raw, requestKey: prior.requestKey, content: echo ? prior.content : raw.content };
    }
    const key = norm(task.content);
    if ((task.id && seenIds.has(task.id)) || (key && seenContents.has(key))) continue;
    if (task.id) seenIds.add(task.id);
    if (key) seenContents.add(key);
    updated.push(task);
  }
  const extra = [...tracked.values()].filter((task) => !seenIds.has(task.id) && !seenContents.has(norm(task.content)));
  return [...updated, ...extra];
}

/** Builds a structured execution ledger (todos, modified files, open requirements, decisions) for compaction handoffs. */
function executionLedgerSections(data = {}) {
  const sections = {};
  const add = (name, text) => { sections[name] = text; };
  const goal = require('./user-goal').goalText(data);
  if (goal) {
    add('latest user goal', `Latest user request (takes priority over older plan items): ${goal}`);
  }
  // The goal line holds the first 500 characters: what the user ruled out further down stays in sight here.
  const goalLine = String(data.lastUserGoal?.text || ''), limits = (data.lastUserGoal?.limits || []).filter((x) => !goalLine.includes(x));
  if (limits.length) add('limits of the user', `The user also said (these hold for every step):\n${limits.map((x) => `- ${x}`).join('\n')}`);
  if (data.todos?.length && data.todos.some((t) => t.status !== 'completed')) {
    const counts = { completed: 0, in_progress: 0, pending: 0, blocked: 0, failed: 0 };
    for (const t of data.todos) counts[t.status] = (counts[t.status] || 0) + 1;
    add('task plan', `Active task plan (completed=${counts.completed}, in_progress=${counts.in_progress}, pending=${counts.pending}, blocked=${counts.blocked}, failed=${counts.failed}):\n`
      + data.todos.map((t) => `- [${t.status}] ${t.id ? `${t.id} · ` : ''}${t.content}${t.blocker ? ` (blocked: ${t.blocker})` : ''}`
        + (t.dependsOn?.length ? ` (depends on ${t.dependsOn.join(', ')})` : '')
        + (t.acceptance ? ` (verify with ${t.acceptance})` : '')
        + (t.evidence ? ` (evidence: ${String(t.evidence).slice(0, 120)})` : '')).join('\n'));
  }
  const changed = Object.keys(data.changes || {});
  if (changed.length) add('modified files', 'Files modified in this session: ' + changed.join(', '));
  const openReqs = (data.requirements || []).filter((r) => r.status !== 'verified');
  if (openReqs.length) add('unverified requirements', `Requirements not verified yet (${openReqs.length} of ${data.requirements.length}): ${openReqs.slice(0, 30).map((r) => r.id).join(', ')}`);
  if (data.decisions?.length) {
    add('implementation decisions', 'Key implementation decisions:\n' + data.decisions.slice(-15).map((d) => `- ${d}`).join('\n'));
  }
  if (data.unresolvedIssues?.length) {
    add('unresolved issues', 'Unresolved issues:\n' + data.unresolvedIssues.slice(-3).map((u) => `- ${u}`).join('\n'));
  }
  const recovered = (data.verificationChecks || []).filter((check) => !check.failure && check.recovered).slice(-5);
  if (recovered.length) add('recovered checks', 'Checks that passed on re-run:\n' + recovered.map((check) =>
    `- ${check.display} previously failed with: ${check.recovered}`).join('\n'));
  if (data.plan?.tasks?.length && !data.todos?.length) {
    const ready = plannedTodos(data.plan.tasks, { allowDeepLinear: true }) || [];
    add('task graph', 'Implementation task graph:\n' + data.plan.tasks.map((t) =>
      `- ${t.id}: ${t.content}${t.dependsOn?.length ? ` (after ${t.dependsOn.join(', ')})` : ''}${t.acceptance ? ` (verify with ${t.acceptance})` : ''}`).join('\n'));
    if (ready.length) add('ready tasks', 'Ready tasks: ' + ready.join(', '));
  }
  if (data.plan?.goal && !data.planCompleted) add('saved plan', `A saved implementation plan is pinned in the system prompt (goal: ${data.plan.goal}${data.plan.warning ? `; warning: ${data.plan.warning}` : ''}).`);
  if (Array.isArray(data.gateDecisions) && data.gateDecisions.length) {
    add('gate decisions', 'Cross-model gate decisions:\n' + data.gateDecisions.slice(-2).map((g) =>
      `- worker=${g.workerModel} (${g.workerFamily}), critic=${g.criticModel || 'none'} (${g.criticFamily || 'none'}), mode=${g.mode}, verdict=${g.verdict}`
      + (g.remaining?.length ? `, remaining=[${g.remaining.join('; ')}]` : '')).join('\n'));
  }
  return sections;
}

function buildExecutionLedger(data = {}) {
  return Object.values(executionLedgerSections(data));
}

module.exports = {
  TEST_FILE, sourceState, appDataWritten, pruneStaleChecks, settleDeletedScripts, brokenOneLiner,
  dropScratchFailures,
  unprovenClaimNote,
  sourceFingerprint,
  verifiedCount,
  hasPassingEvidence,
  evidenceNudgeAllowed,
  specFacts,
  redactSpecPasswords,
  demoPasswordRef,
  isDemoAccount,
  factsText,
  appDown,
  specRequirements,
  mergeRequirements,
  CHECK_REQUIREMENT_DEF,
  specPlanNote,
  admitsUnfinished,
  buildExecutionLedger,
  executionLedgerSections,
  keepUserFollowUps,
  plannedTodos,
  repairTaskIds,
  decomposePlan,
  MAX_PLAN_TASKS,
  recordVerification,
};
