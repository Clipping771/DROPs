// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');
const { POLICY_CLASSES } = require('./types');
const { isSuppressed } = require('./memory-store');
const { findMatchingTemplate } = require('./templates');
const { scrubValue } = require('./scrub');

const proposalCache = new Map();
const PROPOSAL_CACHE_DIRS = 16;

/**
 * Load open proposals from .bit/proposals/ to dedupe by findingFingerprint.
 * @param {string} proposalsDir
 * @returns {import('./types').Proposal[]}
 */
function loadProposals(proposalsDir) {
  if (!fs.existsSync(proposalsDir)) {
    proposalCache.delete(proposalsDir);
    return [];
  }
  const previous = proposalCache.get(proposalsDir);
  const current = new Map();
  const out = [];
  for (const name of fs.readdirSync(proposalsDir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const file = path.join(proposalsDir, name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) continue;
      const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      const cached = previous?.get(name);
      const proposal = cached?.stamp === stamp ? cached.proposal : JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!proposal?.proposalId) continue;
      current.set(name, { stamp, proposal });
      out.push(structuredClone(proposal));
    } catch { /* ignore disappearing or invalid records */ }
  }
  proposalCache.delete(proposalsDir);
  proposalCache.set(proposalsDir, current);
  if (proposalCache.size > PROPOSAL_CACHE_DIRS) proposalCache.delete(proposalCache.keys().next().value);
  return out;
}

function saveProposal(proposalsDir, proposal) {
  fs.mkdirSync(proposalsDir, { recursive: true, mode: 0o700 });
  const target = path.join(proposalsDir, `${proposal.proposalId}.json`);
  const tmp = `${target}.tmp.${randomUUID()}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(proposal, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** The ready-made repair does not fit: the proposal stays open, for a repair that is written and reviewed. */
function withoutTemplate(proposal, reason = '') {
  Object.assign(proposal, { source: 'report-only', templateId: null, action: 'propose', policyClass: POLICY_CLASSES.AUTO, status: 'pending', actor: null });
  if (reason) proposal.pendingReason = reason;
  return proposal;
}

/**
 * Plan a Proposal for a Finding: template match first, otherwise DROPs CLI (or report-only).
 * Deduplicates against open proposals with the same fingerprint.
 * @param {{ finding: import('./types').Finding, rootDir: string, memory: any, proposalsDir?: string, pendingByFingerprint?: Map<string, import('./types').Proposal>, review?: boolean }} opts With `review` no ready-made repair is used: the fix is written in a copy and shown before it goes in.
 */
async function planProposal({ finding, rootDir, memory, proposalsDir, pendingByFingerprint, review = false }) {
  const pDir = proposalsDir || path.join(rootDir, '.bit', 'proposals');
  if (isSuppressed(memory, finding.fingerprint)) {
    return { skipped: true, reason: 'suppressed (3 consecutive failures)' };
  }

  const existing = pendingByFingerprint ? pendingByFingerprint.get(finding.fingerprint)
    : loadProposals(pDir).find((p) => p.findingFingerprint === finding.fingerprint && p.status === 'pending');
  if (existing) {
    if (!existing.finding || !existing.diffSummary) {
      existing.finding = scrubValue(finding);
      existing.diffSummary ||= finding.summary;
      saveProposal(pDir, existing);
    }
    if (review && existing.source === 'template') saveProposal(pDir, withoutTemplate(existing));
    return { skipped: false, deduplicated: true, proposal: existing };
  }

  const tpl = review ? null : findMatchingTemplate(finding);
  const proposalId = `bit-${Date.now().toString(36)}-${finding.fingerprint.slice(7, 13)}`;

  /** @type {import('./types').Proposal} */
  const proposal = {
    proposalId,
    findingFingerprint: finding.fingerprint,
    finding: scrubValue(finding),
    source: tpl ? 'template' : 'report-only',
    templateId: tpl ? tpl.id : null,
    action: tpl ? 'apply-template-fix' : 'propose',
    policyClass: tpl ? POLICY_CLASSES.REVIEW : POLICY_CLASSES.AUTO,
    filesChanged: [],
    diffSummary: finding.summary,
    tests: { ran: false, passed: 0, failed: 0 },
    status: 'pending',
    actor: null,
    createdAt: new Date().toISOString(),
  };

  saveProposal(pDir, proposal);
  return { skipped: false, deduplicated: false, proposal };
}

module.exports = { planProposal, withoutTemplate, loadProposals, saveProposal };
