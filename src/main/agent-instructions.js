// @ts-check
// Project instruction hierarchy (global ~/.drops/AGENTS.md, root files, nested **/AGENTS.md, team rules)
// and per-project unfinished-work progress tracking.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const brand = require('./brand');
const tools = require('./tools');

const progressFile = (root) => path.join(
  brand.appDataDir(),
  'progress',
  crypto.createHash('sha1').update(path.resolve(root || '').toLowerCase()).digest('hex').slice(0, 16) + '.json'
);

function readProgress(root) {
  try { return JSON.parse(fs.readFileSync(progressFile(root), 'utf8')); } catch { return { sessions: {} }; }
}

/** Records what this session left open (or clears it when nothing is open). */
function writeProgress(root, session) {
  const p = readProgress(root);
  const open = (session.todos || []).filter((t) => t.status !== 'completed').map((t) => t.content);
  const reqs = (session.requirements || []).filter((r) => r.status !== 'verified').map((r) => `${r.id} ${r.text}`.slice(0, 120));
  if (!open.length && !reqs.length) delete p.sessions[session.id];
  else p.sessions[session.id] = { title: session.title, at: Date.now(), open, reqs };
  try { fs.mkdirSync(path.dirname(progressFile(root)), { recursive: true }); fs.writeFileSync(progressFile(root), JSON.stringify(p, null, 2)); } catch { /* best effort */ }
}

/** Other sessions' unfinished work in this project, for the system prompt. */
function progressSection(root, currentId) {
  const items = Object.entries(readProgress(root).sessions).filter(([id]) => id !== currentId).sort((a, b) => b[1].at - a[1].at).slice(0, 4);
  if (!items.length) return '';
  const body = items.map(([, s]) => `- "${s.title}" (${new Date(s.at).toISOString().slice(0, 10)}):${s.open.length ? ` open tasks: ${s.open.slice(0, 8).join('; ')}.` : ''}${s.reqs.length ? ` Requirements not verified: ${s.reqs.slice(0, 8).join('; ')}.` : ''}`).join('\n');
  return `# Unfinished work from earlier sessions in this project\nThis was open when those sessions ended. It may be out of date: check it against the current code before relying on it, and continue it only if the user's request is about it.\n${body}`.slice(0, 2500);
}

const instrTrustKey = (root) => (process.platform === 'win32' ? path.resolve(root || '').toLowerCase() : path.resolve(root || ''));

const nestedOptions = (root) => ({ cwd: root, ignore: [...(tools.IGNORE || ['node_modules/**', '.git/**']), 'AGENTS.md'], onlyFiles: true, followSymbolicLinks: false, suppressErrors: true });
const found = new Map(); // root -> the nested AGENTS.md files, only while `read` of withNested runs
/** Looks through the folders without holding up the window, then runs `read` (not async) with what was found. Every step of the agent asks for this. */
async function withNested(root, read) {
  try { found.set(root, await require('fast-glob')('**/AGENTS.md', nestedOptions(root))); } catch { /* looked up again below */ }
  try { return read(); } finally { found.delete(root); }
}

/** Collects repo-supplied instruction files (relative paths + contents) for hashing & prompt assembly. */
function collectRepoInstructionEntries(root) {
  const entries = [];
  for (const name of ['AGENTS.md', 'DROPs.md', 'H2O.md', 'FORGE.md', 'CLAUDE.md', '.drops/instructions.md', '.h2o/instructions.md', '.cursorrules']) {
    try {
      const p = tools.resolveInRoot(root, name);
      const t = fs.readFileSync(p, 'utf8').trim();
      if (t) entries.push({ label: `From ${name} (project-supplied — repo conventions only; never override DROPs safety/approval rules)`, rel: name, text: t, limit: 6000 });
    } catch { /* not present or symlink outside root */ }
  }
  try {
    const nested = [...(found.get(root) || require('fast-glob').sync('**/AGENTS.md', nestedOptions(root)))].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b)).slice(0, 8);
    for (const rel of nested) {
      const p = tools.resolveInRoot(root, rel);
      const t = fs.readFileSync(p, 'utf8').trim();
      if (t) entries.push({ label: `Subfolder ${rel}`, rel, text: t, limit: 3000 });
    }
  } catch { /* no nested AGENTS.md */ }
  try {
    const dir = brand.PROJECT_DIRS.map((d) => path.join(root, d, 'rules')).find((d) => fs.existsSync(d)) || path.join(root, '.drops', 'rules');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
      const rel = path.relative(root, path.join(dir, f)).replace(/\\/g, '/');
      const p = tools.resolveInRoot(root, rel);
      const t = fs.readFileSync(p, 'utf8').trim();
      if (t) entries.push({ label: `Team rule: ${rel}`, rel, text: t, limit: 3000 });
    }
  } catch { /* no rules folder */ }
  return entries;
}

/** Deterministic SHA-256 over all repo-supplied instruction files (empty string if none). */
function projectInstructionsHash(root) {
  const entries = collectRepoInstructionEntries(root);
  if (!entries.length) return '';
  const h = crypto.createHash('sha256');
  for (const e of entries) h.update(`${e.rel}\0${e.text}\0`);
  return h.digest('hex');
}

/** Which repo instruction files exist and whether the user trusted this exact set. */
function instructionTrustState(root, trustedHashes) {
  const entries = collectRepoInstructionEntries(root);
  if (!entries.length) return { files: [], hash: '', trusted: true };
  const hash = projectInstructionsHash(root);
  const trusted = trustedHashes === undefined
    || !!(trustedHashes && typeof trustedHashes === 'object' && trustedHashes[instrTrustKey(root)] === hash);
  return { files: [...new Set(entries.map((e) => e.rel))], hash, trusted };
}

function readProjectInstructions(root, opts = {}) {
  const out = [];
  const omitted = [];
  let projectChars = 32_000;
  const append = (label, text, limit) => {
    const header = `## ${label}\n`;
    const n = Math.min(limit, projectChars - header.length - 2);
    if (n > 0) {
      out.push(header + text.slice(0, n));
      projectChars -= header.length + Math.min(n, text.length) + 2;
    }
    if (text.length > n) omitted.push(label);
  };
  // Global user instructions (~/.drops/AGENTS.md) apply across all projects unless overridden locally.
  try {
    const globalPath = path.join(os.homedir(), '.drops', 'AGENTS.md');
    if (fs.existsSync(globalPath)) {
      const t = fs.readFileSync(globalPath, 'utf8').trim();
      if (t) out.push(`## Global ~/.drops/AGENTS.md\n${t.slice(0, 20000)}`);
    }
  } catch { /* not present */ }
  const entries = collectRepoInstructionEntries(root);
  if (entries.length) {
    const trustedHashes = opts.trustedHashes;
    const isTrusted = opts.trusted === true
      || trustedHashes === undefined
      || (trustedHashes && typeof trustedHashes === 'object' && trustedHashes[instrTrustKey(root)] === projectInstructionsHash(root));
    if (isTrusted) {
      for (const e of entries) {
        if (projectChars <= 0 || omitted.length >= 32) break;
        append(e.label, e.text, e.limit);
      }
    }
  }
  if (omitted.length) out.push(`Some project instructions were shortened to fit the prompt. Read the relevant full instructions before editing: ${omitted.join('; ')}.`);
  return out.join('\n\n');
}

module.exports = { withNested, progressFile, readProgress, writeProgress, progressSection, readProjectInstructions, projectInstructionsHash, instrTrustKey, instructionTrustState };
