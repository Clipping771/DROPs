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
  const nextNum = existing.length + 1;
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

/**
 * Format active decisions into a concise block for model system prompt.
 * Keeps architectural consistency across sessions.
 * @param {string} rootDir
 * @param {number} [maxChars]
 * @returns {string}
 */
function promptSection(rootDir, maxChars = 2000) {
  const active = listDecisions(rootDir).filter((d) => d.status === 'accepted');
  if (!active.length) return '';

  const lines = ['<engineering_decisions>'];
  lines.push('The following architectural decisions are binding for this codebase:');
  for (const d of active.slice(-8)) {
    lines.push(`- [${d.id}] ${d.title}: ${d.chosen} (Reason: ${d.reasoning})`);
  }
  lines.push('</engineering_decisions>');

  const res = lines.join('\n');
  return res.length > maxChars ? res.slice(0, maxChars) + '\n</engineering_decisions>' : res;
}

module.exports = {
  ledgerPath,
  listDecisions,
  recordDecision,
  queryDecisionsForFiles,
  promptSection,
};
