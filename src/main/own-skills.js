// @ts-check
// Skills DROPs makes from its own finished work with something new. Nothing in one is written by a model: it holds the
// commands that ran and succeeded, the mistakes that were seen and then repaired, and the check that proved the job.
// It is kept only when that check passes once more, and it is switched off when jobs that used it keep failing.
const fs = require('fs');
const path = require('path');
const shell = require('./shell');
const { parseSkill, skillIntegrityHash, readSkillDir } = require('./commands');
const { checkName } = require('./turn-result');
const { commandParts, testCounts } = require('./check-verdict');

const RECORD = '.source.json', OWN = 'DROPs';
const MAX_OWN = 20;         // every listed skill costs room in each request, which a small model feels first
const FAILS_IN_A_ROW = 3;
const PROOF_MS = 120_000;
// A check that is a test suite, a type check or a build may run twice. Any other script may send or change something.
const REPEATABLE = new Set(['Tests', 'Type check', 'Build']);

// Known to every model, or part of the shell: no skill is needed for these.
const EVERYDAY = new Set(('npm npx pnpm yarn bun bunx node deno tsx python python3 py pip pip3 pipx uv poetry git gh cd ls dir cat type echo mkdir copy cp mv move rm del ren set export '
  + 'if for foreach while test exit curl wget where which head tail grep rg findstr sort powershell pwsh cmd bash sh sudo start sleep winget choco scoop brew apt apt-get cargo rustc go dotnet mvn gradle make '
  + 'typescript tsc eslint prettier jest vitest mocha pytest ruff mypy requests express react react-dom lodash axios dotenv nodemon ts-node wheel setuptools').split(' '));
const INSTALLS = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add)\s+(.+)/i, /\bpip3?\s+install\s+(.+)/i, /\b(?:uv|poetry|cargo)\s+(?:add|install)\s+(.+)/i, /\bgo\s+(?:get|install)\s+(.+)/i,
  /\bdotnet\s+add\s+(?:\S+\s+)?package\s+(\S+)/i, /\b(?:winget|choco|scoop|brew|gem)\s+install\s+(.+)/i, /\bcomposer\s+require\s+(.+)/i, /\b(?:npx|bunx)\s+(.+)/i,
];
const LOOKS_ONLY = /^\s*(?:cd|ls|dir|cat|type|echo|head|tail|grep|rg|findstr|where|which|git|get-\w+|select-\w+|write-\w+|test-path)\b/i;

const plain = (text) => String(text || '').trim().toLowerCase();
const programOf = (part) => plain(part).replace(/^&\s*/, '').replace(/^["']/, '').split(/["'\s]/)[0].split(/[\\/]/).pop().replace(/\.(?:exe|cmd|ps1)$/, '');
const slug = (text) => plain(text).replace(/^@/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
/** The words a page or an error message would use for a package: "@tanstack/react-query" → react-query, tanstack. */
const wordsOf = (topic) => topic.replace(/^@/, '').split('/').map((w) => w.replace(/[.-]?(?:js|py)$/, '')).filter((w) => w.length >= 2);
const mentions = (text, topic) => wordsOf(topic).some((w) => new RegExp(`(?<![a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`, 'i').test(String(text || '')));

/** New things a command installs or starts, by name. */
function topicsOf(command) {
  const found = [];
  for (const { text } of commandParts(command)) {
    for (const re of INSTALLS) {
      const m = text.match(re);
      if (!m) continue;
      const words = m[1].split(/\s*\d?[|>]/)[0].split(/\s+/);
      const names = words.filter((w, i) => /^@?[a-z][\w.-]*(?:\/[\w.-]+)*(?:\[[\w,]+\])?(?:[@=~<>^!].*)?$/i.test(w) && !/^(?:-r|--requirement|--prefix|--registry|--source|-c)$/i.test(words[i - 1] || ''));
      for (const n of /\b(?:npx|bunx)\b/i.test(m[0]) ? names.slice(0, 1) : names) found.push(plain(n).replace(/(?!^)[@=~<>^![].*$/, ''));
      break;
    }
    const program = programOf(text);
    if (/^[a-z][\w-]{2,30}$/.test(program)) found.push(program);
  }
  return [...new Set(found)].filter((t) => slug(t).length >= 2 && !EVERYDAY.has(t) && !t.startsWith('@types/'));
}

/** A command as it may be kept: one short line without this project's folder, or '' when it should not be kept at all. */
function keepable(command, root) {
  let text = String(command || '').trim();
  if (!text || text.length > 300 || /[\r\n`]/.test(text)) return '';
  if (shell.redact(text).count || shell.assessCommand(text, root).dangerous) return '';
  for (const [dir, sign] of [[root, '.'], [require('os').homedir(), '~']]) {
    if (dir) for (const d of new Set([dir, dir.replace(/\\/g, '/')])) text = text.replace(new RegExp(d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), () => sign);
  }
  return text;
}

/** The line of an output that says what went wrong, as harmless plain text. */
function errorLine(output) {
  const lines = shell.stripAnsi(String(output || '')).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^\[(?:exit code|DROPs)/.test(l));
  const line = lines.find((l) => /error|fail|not (?:found|recognized)|cannot|can't|invalid|unknown|missing|denied|no such/i.test(l)) || lines.at(-1) || '';
  return shell.redact(line).text.replace(/https?:\/\/\S+/g, '(link)').replace(/[`<>]/g, '').replace(/\s+/g, ' ').slice(0, 160);
}

/** What ran in one turn, in order: { command, ok, output } and pages read. Refused calls are left out. */
function whatRan(turn, toolMeta) {
  const ran = [], pages = [];
  for (const step of turn?.steps || []) {
    const meta = toolMeta?.[step.id];
    if (!meta || step.denied) continue;
    if (step.name === 'shell' && meta.input?.command) ran.push({ id: step.id, command: String(meta.input.command), ok: step.ok, output: meta.output });
    if (step.name === 'fetch_url' && step.ok) { const u = URL.parse(String(meta.input?.url || '')); if (u?.protocol === 'https:') pages.push(`${u.origin}${u.pathname}`); }
  }
  return { ran, pages: [...new Set(pages)] };
}

const INFO = /\s--?(?:version|help|h|v)\b/i;
/** The same thing tried in another way: enough of the words agree, and an install is about a package of that name. */
function sameAttempt(bad, good) {
  if (plain(bad) === plain(good)) return true;
  if (INFO.test(good)) return false;
  const words = (c) => new Set(plain(c).split(/[\s"';&|=]+/).filter(Boolean));
  const a = words(bad), b = words(good), programs = (c) => commandParts(c).map((p) => programOf(p.text)).filter((p) => p && p !== 'cd');
  if (!programs(bad).some((p) => programs(good).includes(p))) return false;
  if (INSTALLS.some((re) => re.test(bad))) return INSTALLS.some((re) => re.test(good)) && topicsOf(bad).some((x) => topicsOf(good).some((y) => x.includes(y) || y.includes(x)));
  const both = [...a].filter((w) => b.has(w)).length;
  // "npm test" and "npm run build" share a program and nothing else.
  return both >= 2 && both / (a.size + b.size - both) >= 0.3;
}

/** Commands that failed, and how the same thing worked later. */
function repaired(ran, root) {
  const out = [], seen = new Set();
  ran.forEach((bad, i) => {
    const wrong = !bad.ok && keepable(bad.command, root);
    if (!wrong || seen.has(wrong)) return;
    const good = ran.slice(i + 1).find((r) => r.ok && sameAttempt(bad.command, r.command));
    const right = good && keepable(good.command, root);
    const why = errorLine(bad.output);
    if (!right || !why) return;
    seen.add(wrong);
    out.push({ wrong, why, right });
  });
  return out;
}

/**
 * The skill a finished job is worth, or null. Only a job that passed its check, used something new, and either needed its
 * documentation or a repair on the way.
 * @param {{ turn: any, toolMeta: any, checks?: any[], root: string, skills?: any[] }} job skills: those that exist already
 */
function draft({ turn, toolMeta, checks = [], root, skills = [] }) {
  if (turn?.result?.state !== 'verified') return null;
  const { ran, pages } = whatRan(turn, toolMeta);
  const proofs = checks.filter((c) => !c.failure && (c.checkedAt || 0) >= turn.at && (c.scope || '.') === '.')
    .map((c) => ran.find((r) => r.id === c.toolId && r.ok)?.command)
    .filter((c) => c && REPEATABLE.has(checkName(c)) && keepable(c, root) && !/\b(?:install|add|deploy|publish|push|commit|release)\b/i.test(c));
  const proof = proofs.find((c) => checkName(c) === 'Tests') || proofs[0];
  if (!proof) return null;
  const mistakes = repaired(ran, root);
  const good = ran.filter((r) => r.ok).map((r) => r.command);
  const score = (t) => 2 * pages.filter((p) => mentions(p, t)).length + mistakes.filter((m) => mentions(`${m.wrong} ${m.why}`, t)).length;
  const topic = [...new Set(good.flatMap(topicsOf))].map((t) => ({ t, n: score(t) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n)[0]?.t;
  if (!topic) return null;
  const name = `use-${slug(topic)}`;
  if (skills.some((k) => k.name === name || mentions(`${k.name} ${k.description}`, topic))) return null;
  const about = (text) => mentions(text, topic);
  const steps = [...new Set(good.filter((c) => about(c) && !commandParts(c).every((p) => LOOKS_ONLY.test(p.text))).map((c) => keepable(c, root)).filter(Boolean))].slice(-8);
  if (!steps.length) return null;
  const known = mistakes.filter((m) => about(`${m.wrong} ${m.why} ${m.right}`)).slice(0, 5);
  const read = pages.filter(about).slice(0, 4);
  const code = (c) => `\`${c}\``;
  const text = [
    '---', `name: ${name}`, `description: How to use ${topic} on this computer: commands that worked here and mistakes to avoid. Load it before work with ${topic}.`, '---',
    `# ${topic}`, '',
    'DROPs wrote this from one finished job. Every command below really ran. File names come from that job: use your own.', '',
    '## Commands that worked, in this order', ...steps.map((c, i) => `${i + 1}. ${code(c)}`), '',
    ...(known.length ? ['## Mistakes made before, and what worked instead', ...known.map((m) => (m.wrong === m.right
      ? `- ${code(m.wrong)} first failed ("${m.why}") and passed after the files were corrected.` : `- Not ${code(m.wrong)} ("${m.why}"). Use ${code(m.right)}.`)), ''] : []),
    ...(read.length ? ['## Documentation used', ...read.map((p) => `- ${p}`), ''] : []),
    '## Check', `The job was proved with ${code(keepable(proof, root))}. Prove yours with a check of its own.`, '',
  ].join('\n');
  // An error message or a command can carry somebody else's words. One that reads like an order is not kept.
  if (require('./skill-store').reviewFiles([{ path: 'SKILL.md', bytes: Buffer.from(text) }]).length || !parseSkill(text, name)) return null;
  return { name, topic, text, proof };
}

/** Runs the proving check once more. */
async function proves(proof, { root, sandbox, hostSandbox, signal }) {
  const r = await shell.run(proof, { cwd: root, sandbox, hostSandbox, signal, timeoutMs: PROOF_MS, env: { CI: '1' } });
  return r.code === 0 && !r.killed && !testCounts(r.output)?.fail && !require('./verify').reportsEmptyTestSuite(shell.stripAnsi(r.output));
}

const recordOf = (dir) => { try { const r = JSON.parse(fs.readFileSync(path.join(dir, RECORD), 'utf8')); return r?.own === true && r.source === OWN ? r : null; } catch { return null; } };
const write = (dir, record) => require('./memory-hybrid').saveAtomicJson(path.join(dir, RECORD), record);
/** Every skill DROPs made: { name, description, dir, record }. */
const ownSkills = (userDir) => readSkillDir(userDir, 'user').flatMap((k) => { const record = k.dir !== userDir && recordOf(k.dir); return record ? [{ ...k, record }] : []; });
const isOff = (dir) => !!recordOf(dir)?.off;

/** Keeps a proved skill. Only a switched off skill of DROPs' own is ever replaced. */
function save(skill, userDir) {
  const dir = path.join(userDir, skill.name), before = recordOf(dir);
  if (fs.existsSync(path.join(userDir, `${skill.name}.md`)) || (fs.existsSync(dir) && !before?.off)) return false;
  if (!before && ownSkills(userDir).length >= MAX_OWN) return false;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), skill.text);
  write(dir, { source: OWN, own: true, topic: skill.topic, proof: skill.proof, sha256: skillIntegrityHash(skill.text), installedAt: new Date().toISOString(), uses: 0, passed: 0, failedInRow: 0 });
  return true;
}

/** Counts how the jobs that loaded these skills ended. Gives back the names it switched off. */
function noteUse(names, state, userDir) {
  const off = [];
  for (const k of ownSkills(userDir)) {
    if (!names.has(k.name)) continue;
    const r = { ...k.record, uses: (k.record.uses || 0) + 1 };
    if (state === 'verified') { r.passed = (r.passed || 0) + 1; r.failedInRow = 0; }
    else if (state === 'failed') r.failedInRow = (r.failedInRow || 0) + 1;
    if (r.failedInRow >= FAILS_IN_A_ROW && !r.off) { r.off = true; off.push(k.name); }
    write(k.dir, r);
  }
  return off;
}

function setOff(name, off, userDir) {
  const k = ownSkills(userDir).find((x) => x.name === name);
  if (!k) return false;
  write(k.dir, { ...k.record, off: !!off, failedInRow: 0 });
  return true;
}

/** After a turn: counts the skills it used, then makes, proves and keeps a new one when the job was worth it. */
async function afterTurn(session, turn) {
  const s = session.settings?.() || {}, dir = session.skillsDir(), root = session.data.projectDir;
  const used = session.ownSkillsUsed;
  session.ownSkillsUsed = new Set();
  if (used?.size && turn?.result) {
    const off = noteUse(used, turn.result.state, dir);
    if (off.length) session.emit('notice', { skill: off[0], message: `Skill switched off: ${off.join(', ')}. ${FAILS_IN_A_ROW} jobs in a row that used it failed.` });
  }
  if (s.ownSkills === false || s.hostedReview || session.data.bitGuardrails || session.deps?.noChat || !root) return null;
  const skill = draft({ turn, toolMeta: session.data.toolMeta, checks: session.data.verificationChecks, root, skills: session.skills() });
  if (!skill) return null;
  const stop = session.ownSkillProof = new AbortController();
  try {
    await session.endSnap; // the folder as the turn left it is recorded before the check may write to it
    if (stop.signal.aborted || session.disposed) return null;
    const ok = await proves(skill.proof, { root, sandbox: session.procs.sandbox, hostSandbox: session.procs.hostSandbox, signal: stop.signal });
    if (!ok || stop.signal.aborted || !save(skill, dir)) return null;
    session.emit('notice', { skill: skill.name, message: `Skill learned: ${skill.topic}` });
    return skill.name;
  } finally { if (session.ownSkillProof === stop) session.ownSkillProof = null; }
}

module.exports = { draft, topicsOf, errorLine, keepable, proves, save, noteUse, setOff, ownSkills, isOff, afterTurn, MAX_OWN, FAILS_IN_A_ROW };
