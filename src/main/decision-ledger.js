// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

/**
 * @typedef {Object} ArchitecturalDecision
 * @property {string} id Unique decision id, e.g. "ADR-001"
 * @property {string} timestamp ISO timestamp
 * @property {string} title Short imperative title of the decision
 * @property {string} context Why this decision was needed (problem statement)
 * @property {string} chosen Solution chosen
 * @property {string[]} [rejected] Rejected alternatives and reasons
 * @property {string} reasoning Core rationale behind the choice
 * @property {string[]} affectedFiles Files or modules impacted
 * @property {'accepted'|'deprecated'|'superseded'} status Current status
 * @property {string} [supersedes] Previous ADR ID this replaces
 */

/**
 * Returns path to project's decisions file.
 * @param {string} rootDir
 * @returns {string}
 */
function ledgerPath(rootDir) {
  return path.join(rootDir, '.drops', 'decisions.jsonl');
}

/**
 * Read all decisions from the project ledger.
 * @param {string} rootDir
 * @returns {ArchitecturalDecision[]}
 */
function listDecisions(rootDir) {
  const p = ledgerPath(rootDir);
  if (!fs.existsSync(p)) return [];

  const results = [];
  try {
    const lines = fs.readFileSync(p, 'utf8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const item = JSON.parse(trimmed);
        if (item && item.id) results.push(item);
      } catch { /* skip corrupted lines safely */ }
    }
  } catch { return []; }

  return results;
}

/**
 * Record a new architectural decision.
 * Automatically marks superseded decisions if `supersedes` is passed.
 * @param {string} rootDir
 * @param {Omit<ArchitecturalDecision, 'id'|'timestamp'|'status'> & { id?: string, status?: ArchitecturalDecision['status'] }} decision
 * @returns {ArchitecturalDecision}
 */
function recordDecision(rootDir, decision) {
  const p = ledgerPath(rootDir);
  fs.mkdirSync(path.dirname(p), { recursive: true });

  const existing = listDecisions(rootDir);
  // One past the highest number: a line that cannot be read must not lead to the same number twice.
  const nextNum = Math.max(existing.length, ...existing.map((d) => Number(/^ADR-(\d+)$/.exec(d.id)?.[1]) || 0)) + 1;
  const id = decision.id || `ADR-${String(nextNum).padStart(3, '0')}`;

  /** @type {ArchitecturalDecision} */
  const record = {
    id,
    timestamp: new Date().toISOString(),
    title: decision.title || 'Architectural Decision',
    context: decision.context || '',
    chosen: decision.chosen || '',
    rejected: Array.isArray(decision.rejected) ? decision.rejected : [],
    reasoning: decision.reasoning || '',
    affectedFiles: Array.isArray(decision.affectedFiles) ? decision.affectedFiles : [],
    status: decision.status || 'accepted',
    supersedes: decision.supersedes || undefined,
  };

  // If superseding an old decision, update the old decision's status
  if (record.supersedes) {
    let modified = false;
    for (const item of existing) {
      if (item.id === record.supersedes && item.status === 'accepted') {
        item.status = 'superseded';
        modified = true;
      }
    }
    if (modified) {
      const lines = existing.map((it) => JSON.stringify(it)).join('\n') + '\n';
      fs.writeFileSync(p, lines, 'utf8');
    }
  }

  // Append new decision
  fs.appendFileSync(p, JSON.stringify(record) + '\n', 'utf8');
  return record;
}

/**
 * Find active decisions impacting a given set of files.
 * @param {string} rootDir
 * @param {string[]} targetFiles
 * @returns {ArchitecturalDecision[]}
 */
function queryDecisionsForFiles(rootDir, targetFiles) {
  if (!targetFiles || !targetFiles.length) return [];
  const all = listDecisions(rootDir).filter((d) => d.status === 'accepted');
  const targetSet = new Set(targetFiles.map((f) => path.normalize(f)));

  return all.filter((d) => {
    return (d.affectedFiles || []).some((af) => {
      const norm = path.normalize(af);
      return targetSet.has(norm) || targetFiles.some((tf) => tf.includes(norm) || norm.includes(tf));
    });
  });
}

const wordsOf = (text) => new Set(String(text || '').toLowerCase().match(/[\p{L}\p{M}\p{N}_]{4,}/gu) || []);

/**
 * The decisions in force for the system prompt: those that touch the request first, then the newest. What does not fit
 * is counted, with its titles as far as there is room, and where to read it.
 * @param {string} rootDir
 * @param {number} [maxChars]
 * @param {string} [query] the user's request
 * @returns {string}
 */
function promptSection(rootDir, maxChars = 2000, query = '') {
  const active = listDecisions(rootDir).filter((d) => d.status === 'accepted');
  if (!active.length) return '';
  const asked = wordsOf(query);
  const hits = (d) => { let n = 0; for (const w of wordsOf([d.title, d.chosen, ...(d.affectedFiles || [])].join(' '))) if (asked.has(w)) n++; return n; };
  const ranked = active.map((d, at) => ({ d, at, hits: asked.size ? hits(d) : 0 })).sort((a, b) => b.hits - a.hits || b.at - a.at);

  const head = '<engineering_decisions>\nThe following architectural decisions are binding for this codebase:', end = '\n</engineering_decisions>';
  let room = maxChars - head.length - end.length - Math.min(300, Math.floor(maxChars * 0.2));
  const shown = [], left = [];
  for (const item of ranked) {
    const { d } = item, why = d.reasoning ? ` (Reason: ${d.reasoning})` : '', full = `- [${d.id}] ${d.title}: ${d.chosen}${why}`;
    // A long reason gives way before the decision itself does.
    const line = full.length <= 400 ? full : `${full.slice(0, 399)}…`;
    if (line.length + 1 <= room) { shown.push({ ...item, line }); room -= line.length + 1; } else left.push(d);
  }
  let note = '';
  if (left.length) {
    note = `\n- ${left.length} more in .drops/decisions.jsonl; read it before you change one of these: `;
    const space = maxChars - head.length - end.length - note.length - shown.reduce((n, x) => n + x.line.length + 1, 0);
    let titles = '';
    for (const d of left) { const next = `${titles ? '; ' : ''}${String(d.title).slice(0, 60)}`; if (titles.length + next.length + 1 > space) { titles += '…'; break; } titles += next; }
    note += titles;
  }
  return head + shown.sort((a, b) => a.at - b.at).map((x) => `\n${x.line}`).join('') + note + end;
}

module.exports = {
  ledgerPath,
  listDecisions,
  recordDecision,
  queryDecisionsForFiles,
  promptSection,
};
