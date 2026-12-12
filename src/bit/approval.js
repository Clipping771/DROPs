// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { SILENCE_IS_APPROVAL } = require('./types');
const { loadProposals, saveProposal } = require('./planner');
const { createAuditRecord, appendAudit } = require('./logger');

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const EXPIRED_RETENTION_MS = 30 * TWENTY_FOUR_HOURS_MS;

/**
 * Format a proposal for the user approval surface (never hides policyClass or test result).
 * @param {import('./types').Proposal} proposal
 */
function presentProposal(proposal) {
  return {
    proposalId: proposal.proposalId,
    source: proposal.source,
    templateId: proposal.templateId,
    policyClass: proposal.policyClass,
    filesChanged: proposal.filesChanged,
    diffSummary: proposal.diffSummary,
    tests: proposal.tests,
    status: proposal.status,
    actions: ['Approve', 'Reject', 'Snooze'],
    silenceIsApproval: SILENCE_IS_APPROVAL,
  };
}

/**
 * Record an explicit user decision ('approve' | 'reject' | 'snooze') with actor and audit log.
 * @param {{ proposalId: string, decision: 'approve'|'reject'|'snooze', actor: string, proposalsDir: string, auditPath: string, config: any, nowMs?: number }} opts
 */
function recordDecision({ proposalId, decision, actor, proposalsDir, auditPath, config, nowMs = Date.now() }) {
  const proposals = loadProposals(proposalsDir);
  const p = proposals.find((x) => x.proposalId === proposalId);
  if (!p) throw new Error(`Proposal not found: ${proposalId}`);

  if (decision === 'approve') {
    const validApprovers = Array.isArray(config?.approvers) ? config.approvers : [];
    if (!actor || !validApprovers.includes(actor)) {
      throw new Error(`Unauthorized approver "${actor}"`);
    }
    p.status = 'approved';
    p.actor = actor;
  } else if (decision === 'reject') {
    p.status = 'rejected';
    p.actor = actor || 'owner';
  } else if (decision === 'snooze') {
    const anyP = /** @type {any} */ (p);
    anyP.snoozeCount = (anyP.snoozeCount || 0) + 1;
    if (anyP.snoozeCount > 2) {
      p.status = 'expired';
    } else {
      p.status = 'snoozed';
      anyP.snoozedUntil = new Date(nowMs + TWENTY_FOUR_HOURS_MS).toISOString();
    }
    p.actor = actor || 'owner';
  } else {
    throw new Error(`Invalid decision: ${decision}`);
  }

  saveProposal(proposalsDir, p);
  appendAudit(auditPath, createAuditRecord({
    event: `proposal-${p.status}`,
    actor: p.actor,
    proposalId: p.proposalId,
    policyClass: p.policyClass,
    details: { decision },
  }));
  return p;
}

/**
 * Expire pending/snoozed proposals older than 7 days (silence is never approval).
 * @param {string} proposalsDir
 * @param {string} auditPath
 * @param {number} [nowMs]
 */
function expireStaleProposals(proposalsDir, auditPath, nowMs = Date.now()) {
  const proposals = loadProposals(proposalsDir);
  const expired = [];
  for (const p of proposals) {
    if (p.status === 'expired' && nowMs - Date.parse(p.createdAt) >= EXPIRED_RETENTION_MS
      && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(p.proposalId)) {
      const file = path.join(proposalsDir, `${p.proposalId}.json`);
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || nowMs - stat.mtimeMs < EXPIRED_RETENTION_MS) continue;
        const current = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (current.status === 'expired' && current.proposalId === p.proposalId) fs.unlinkSync(file);
      } catch (err) { if (err.code !== 'ENOENT') throw err; }
      continue;
    }
    if (p.status !== 'pending' && p.status !== 'snoozed') continue;
    if (nowMs - Date.parse(p.createdAt) >= SEVEN_DAYS_MS) {
      p.status = 'expired';
      saveProposal(proposalsDir, p);
      appendAudit(auditPath, createAuditRecord({
        event: 'proposal-expired',
        actor: 'system',
        proposalId: p.proposalId,
        policyClass: p.policyClass,
        details: { reason: '7-day timeout without approval' },
      }));
      expired.push(p.proposalId);
    }
  }
  return expired;
}

/**
 * Build a concise daily summary, or return null if nothing happened.
 * @param {{ proposals: import('./types').Proposal[], memory: any }} opts
 */
function buildDailySummary({ proposals, memory }) {
  const waiting = proposals.filter((p) => p.status === 'pending' || p.status === 'snoozed').length;
  const d = memory?.daily || {};
  if (!waiting && !d.fixesApplied && !d.proposalsCreated && !d.rollbacks && !d.tokensUsed) {
    return null;
  }
  return {
    waitingProposals: waiting,
    fixesApplied: d.fixesApplied || 0,
    proposalsCreated: d.proposalsCreated || 0,
    rollbacks: d.rollbacks || 0,
    tokensUsed: d.tokensUsed || 0,
    costUsd: d.costUsd || 0,
  };
}

/**
 * List waiting proposals from disk.
 * @param {string} rootDir
 */
function listProposals(rootDir) {
  const pDir = path.join(rootDir, '.bit', 'proposals');
  if (!fs.existsSync(pDir)) return [];
  return loadProposals(pDir).map(presentProposal);
}

module.exports = {
  SILENCE_IS_APPROVAL,
  presentProposal,
  recordDecision,
  expireStaleProposals,
  buildDailySummary,
  listProposals,
};
