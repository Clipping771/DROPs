// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');
const { POLICY_CLASSES } = require('./types');
const { isSuppressed } = require('./memory-store');
const { findMatchingTemplate } = require('./templates');
const { scrubValue } = require('./scrub');
const { invokeDrops } = require('./drops-adapter');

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

/**
 * Plan a Proposal for a Finding: template match first, otherwise DROPs CLI (or report-only).
 * Deduplicates against open proposals with the same fingerprint.
 * @param {{ finding: import('./types').Finding, rootDir: string, config: any, memory: any, proposalsDir?: string, worktreeDir?: string, dryRun?: boolean, pendingByFingerprint?: Map<string, import('./types').Proposal> }} opts
 */
async function planProposal({ finding, rootDir, config, memory, proposalsDir, worktreeDir, dryRun = false, pendingByFingerprint }) {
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
    return { skipped: false, deduplicated: true, proposal: existing };
  }

  const tpl = findMatchingTemplate(finding);
  const proposalId = `bit-${Date.now().toString(36)}-${finding.fingerprint.slice(7, 13)}`;
  const propDir = path.join(pDir, proposalId);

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

  if (!tpl && worktreeDir && fs.existsSync(worktreeDir) && config?.drops?.cliPath && config.drops.cliPath !== 'TODO-CONFIRM' && !dryRun) {
    const wt = worktreeDir;
    const cliPath = config.drops.cliPath;
    const res = await invokeDrops({
      cliPath: /[\\/]/.test(cliPath) || /\.[cm]?js$/i.test(cliPath) ? path.resolve(rootDir, cliPath) : cliPath,
      cliRuntime: config.drops.cliRuntime,
      proposalDir: propDir,
      worktreeDir: wt,
      worktreeInput: true,
      timeoutSeconds: config.drops.timeoutSeconds || 600,
      inputPayload: {
        schemaVersion: 1,
        proposalId,
        operation: 'propose-fix',
        finding: {
          kind: finding.kind,
          fingerprint: finding.fingerprint,
          severity: finding.severity,
          summary: finding.summary,
          evidence: finding.evidence,
        },
        constraints: {
          branchPrefix: config.host?.branchPrefix || 'bit/',
          maxFilesChanged: 5,
          forbidden: config.forbiddenActions || [],
        },
        worktree: wt,
      },
    });
    if (res.ok && res.output) {
      proposal.source = 'drops';
      proposal.action = 'drops-code-change';
      proposal.policyClass = POLICY_CLASSES.REVIEW;
      proposal.filesChanged = Array.isArray(res.output.filesChanged) ? res.output.filesChanged : [];
      proposal.diffSummary = require('./scrub').scrubText(res.output.diffSummary || res.output.summary || finding.summary).slice(0, 1000);
      if (res.output.tests) proposal.tests = res.output.tests;
    } else if (res.status === 'refused') {
      proposal.source = 'drops';
      proposal.status = 'refused';
      proposal.diffSummary = res.error || 'Refused by DROPs';
    }
  }

  saveProposal(pDir, proposal);
  return { skipped: false, deduplicated: false, proposal };
}

module.exports = { planProposal, loadProposals, saveProposal };
