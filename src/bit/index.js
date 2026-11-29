// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { BIT_STATES } = require('./types');
const { loadConfig } = require('./config');
const { checkKillSwitch } = require('./killswitch');
const { acquireLock, releaseLock, startLockHeartbeat } = require('./waker');
const { appendJournal, readIncompleteJournals, verifyBitIntegrity } = require('./reliability');
const { collectObservations } = require('./watcher');
const { classifyObservation } = require('./classifier');
const { loadMemory, saveMemory, updateConfidence, compactMemory } = require('./memory-store');
const { createAuditRecord, appendAudit, readAuditTail } = require('./logger');
const { planProposal, loadProposals, saveProposal } = require('./planner');
const { checkBudgetAndBreaker, evaluateGates } = require('./policy');
const { runHostTests } = require('./test-runner');
const { getTemplate, checkTemplateCaps } = require('./templates');
const { createWorktree, readWorktreeChangedFiles, discardWorktree, prepareRollback, executeRollback, recoverIncompleteWorktrees, isGitRepo } = require('./rollback');
const { presentProposal, recordDecision, expireStaleProposals, buildDailySummary } = require('./approval');
const { installBitIntoProject } = require('./installer');

function status(rootDir = process.cwd()) {
  const loaded = loadConfig(rootDir);
  const ks = checkKillSwitch(rootDir, loaded.config);
  const memPath = path.join(rootDir, loaded.config.memory?.path || '.bit/memory/bit-memory.json');
  const auditPath = path.join(rootDir, loaded.config.logging?.auditPath || '.bit/logs/bit-audit.jsonl');
  const { memory } = fs.existsSync(memPath) ? loadMemory(memPath) : { memory: null };
  const proposals = loadProposals(path.join(rootDir, '.bit', 'proposals'));
  const breaker = memory ? checkBudgetAndBreaker(loaded.config, memory) : { breakerTripped: false, ok: true };

  let state = BIT_STATES.SLEEPING;
  if (ks.killed) state = BIT_STATES.KILLED;
  else if (ks.disabled || breaker.breakerTripped || !breaker.ok) state = BIT_STATES.PAUSED;
  else if (proposals.some((p) => p.status === 'pending')) state = BIT_STATES.WAITING_APPROVAL;

  return {
    state,
    configValid: loaded.valid,
    errors: loaded.errors,
    reportOnlyReasons: loaded.reportOnlyReasons,
    approvers: loaded.config.approvers,
    killSwitchPresent: ks.killed,
    killSwitchFile: loaded.config.killSwitchFile,
    memorySummary: memory ? {
      fixRecords: memory.fixes.length,
      daily: memory.daily,
      topFingerprints: [...memory.fixes].sort((a, b) => b.confidence - a.confidence).slice(0, 5).map((f) => ({ fingerprint: f.fingerprint, kind: f.kind, confidence: f.confidence })),
    } : null,
    waitingProposals: proposals.filter((p) => p.status === 'pending').length,
    auditTail: readAuditTail(auditPath, 5),
  };
}

/**
 * Execute one bounded wake -> observe -> classify -> plan -> [approve] -> apply -> verify -> learn -> sleep pass.
 */
async function wake(opts = {}) {
  const rootDir = opts.rootDir || process.cwd();
  const loaded = loadConfig(rootDir);
  const cfg = loaded.config;
  const auditPath = path.join(rootDir, cfg.logging?.auditPath || '.bit/logs/bit-audit.jsonl');
  const memPath = path.join(rootDir, cfg.memory?.path || '.bit/memory/bit-memory.json');
  const lockPath = path.join(rootDir, '.bit', 'bit.lock');
  const proposalsDir = path.join(rootDir, '.bit', 'proposals');
  const worktreesRoot = path.join(rootDir, cfg.drops?.worktreeRoot || '.bit/worktrees');

  const traceId = `tr_${crypto.randomBytes(6).toString('hex')}`;
  const journalPath = path.join(rootDir, '.bit', 'journal.jsonl');

  const log = (event, extra = {}) => {
    appendAudit(auditPath, createAuditRecord({ event, traceId, ...extra }), { rotateAtBytes: cfg.logging?.rotateAtBytes });
  };

  if (opts.checkIntegrity === true) {
    const integ = verifyBitIntegrity(rootDir);
    if (!integ.ok) {
      log('integrity-failed', { details: { tampered: integ.tampered } });
      return { state: BIT_STATES.PAUSED, reason: `Integrity check failed: ${integ.tampered.join(', ')}`, findings: [], proposals: [] };
    }
  }

  const ks0 = checkKillSwitch(rootDir, cfg);
  if (ks0.killed || ks0.disabled) {
    log('kill-check', { details: { reason: ks0.reason } });
    return { state: ks0.killed ? BIT_STATES.KILLED : BIT_STATES.PAUSED, reason: ks0.reason, findings: [], proposals: [] };
  }

  if (!loaded.valid) {
    log('config-invalid', { details: { errors: loaded.errors } });
    return { state: BIT_STATES.PAUSED, reason: loaded.errors.join('; '), findings: [], proposals: [] };
  }

  const lock = acquireLock(lockPath);
  if (!lock.acquired) {
    log('wake-skipped', { details: { reason: lock.reason } });
    return { state: BIT_STATES.SLEEPING, reason: lock.reason, findings: [], proposals: [] };
  }
  const hbTimer = startLockHeartbeat(lockPath);
  appendJournal(journalPath, { traceId, phase: 'wake', status: 'begin', details: { trigger: opts.trigger || 'manual' } });

  const { memory, recoveredFromCorruption } = loadMemory(memPath);
  if (recoveredFromCorruption) log('memory-recovered', { details: { message: 'Corrupt memory backed up and reset' } });

  try {
    log('wake', { details: { trigger: opts.trigger || 'manual', reclaimedStale: lock.reclaimedStale } });

    const incomplete = readIncompleteJournals(journalPath).filter((j) => j.traceId !== traceId);
    if (incomplete.length) {
      log('journal-recovery', { details: { recoveredTraces: incomplete.map((j) => j.traceId) } });
      for (const j of incomplete) appendJournal(journalPath, { traceId: j.traceId, phase: j.phase, status: 'rollback', details: { reason: 'recovered after crash' } });
    }

    // Chaos recovery: clean up any leftover worktrees from an interrupted pass
    const recoveredWt = recoverIncompleteWorktrees(rootDir, worktreesRoot);
    if (recoveredWt.length) log('chaos-recovery', { details: { recoveredWorktrees: recoveredWt } });

    expireStaleProposals(proposalsDir, auditPath, opts.nowMs);

    const breaker = checkBudgetAndBreaker(cfg, memory, opts.nowMs);
    if (breaker.breakerTripped) {
      log('paused-circuit-breaker', { details: { reasons: breaker.reasons } });
      return { state: BIT_STATES.PAUSED, reason: breaker.reasons.join('; '), findings: [], proposals: [] };
    }

    // OBSERVING
    const observations = collectObservations({
      rootDir,
      logFiles: cfg.host?.logFiles || [],
      testOutput: opts.testOutput || '',
      depAuditOutput: opts.depAuditOutput || '',
    });
    if (!observations.length) {
      log('sleep', { details: { reason: 'no new observations' } });
      return { state: BIT_STATES.SLEEPING, findings: [], proposals: [] };
    }

    // CLASSIFYING
    const canModel = Boolean(opts.useModel) && (memory.daily.tokensUsed < (cfg.budget?.maxTokensPerDay ?? 50000)) && (memory.daily.costUsd < (cfg.budget?.maxCostPerDayUsd ?? 1.0));
    const findings = [];
    for (const obs of observations) {
      const ks = checkKillSwitch(rootDir, cfg);
      if (ks.killed) { log('kill-check', { details: { reason: ks.reason } }); return { state: BIT_STATES.KILLED, findings, proposals: [] }; }
      const f = await classifyObservation(obs, { useModel: canModel, modelFn: opts.modelFn || null });
      if (f) {
        findings.push(f);
        updateConfidence(memory, { fingerprint: f.fingerprint, kind: f.kind, outcome: 'seen', nowMs: opts.nowMs });
        log('finding', { details: { id: f.id, kind: f.kind, fingerprint: f.fingerprint } });
      }
    }

    if (!findings.length) {
      saveMemory(memPath, memory);
      log('sleep', { details: { reason: 'no actionable findings' } });
      return { state: BIT_STATES.SLEEPING, findings: [], proposals: [] };
    }

    // PLANNING + APPLYING
    const proposals = [];
    for (const f of findings) {
      const ks = checkKillSwitch(rootDir, cfg);
      if (ks.killed) { log('kill-check', { details: { reason: ks.reason } }); return { state: BIT_STATES.KILLED, findings, proposals }; }
      if ((memory.daily.proposalsCreated || 0) >= (cfg.budget?.maxProposalsPerDay ?? 10)) {
        log('budget-paused', { details: { reason: 'maxProposalsPerDay reached' } });
        break;
      }

      const planRes = await planProposal({ finding: f, rootDir, config: cfg, memory, proposalsDir, dryRun: Boolean(opts.dryRun) });
      if (planRes.skipped) continue;
      const p = planRes.proposal;
      if (!planRes.deduplicated) memory.daily.proposalsCreated += 1;
      proposals.push(p);
      log('proposal', { proposalId: p.proposalId, policyClass: p.policyClass, details: { source: p.source, templateId: p.templateId, deduplicated: planRes.deduplicated } });

      if ((p.source !== 'template' && p.source !== 'drops') || p.status === 'refused' || opts.dryRun || !cfg.host?.testCommand || cfg.host.testCommand === 'TODO-CONFIRM') {
        continue;
      }

      // Test-only harness auto-approver is strictly blocked unless BIT_TEST_HARNESS === '1'
      let approvedBy = opts.approvedBy || null;
      if (!approvedBy && opts.testAutoApproveForHarness === true) {
        if (process.env.BIT_TEST_HARNESS !== '1') {
          throw new Error('Test-only auto-approver is disabled outside test harness');
        }
        approvedBy = cfg.approvers[0];
      }

      if (!approvedBy) {
        // WAITING_APPROVAL: never apply without explicit approval
        continue;
      }

      recordDecision({ proposalId: p.proposalId, decision: 'approve', actor: approvedBy, proposalsDir, auditPath, config: cfg, nowMs: opts.nowMs });

      const branchName = `${cfg.host?.branchPrefix || 'bit/'}${p.proposalId}`;
      const wtDir = path.join(worktreesRoot, p.proposalId);
      const useGit = isGitRepo(rootDir);
      let workDir = rootDir;
      let rbHandle = null;

      try {
        if (useGit) {
          createWorktree(rootDir, branchName, wtDir);
          workDir = wtDir;
        } else {
          // Snapshot candidate files BEFORE transform so non-git rollback restores exact prior bytes
          const snapList = [];
          const walkSnap = (d) => {
            for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
              if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.bit') continue;
              const abs = path.join(d, ent.name);
              if (ent.isDirectory()) walkSnap(abs);
              else if (/\.(js|ts|mjs|cjs|json|html|snap)$/i.test(ent.name)) snapList.push(path.relative(rootDir, abs).replace(/\\/g, '/'));
            }
          };
          walkSnap(rootDir);
          rbHandle = await prepareRollback({ rootDir, relFiles: snapList.slice(0, 100), branchName });
        }
        const tpl = getTemplate(p.templateId);
        const tr = tpl ? tpl.transform(workDir, f) : { applied: false, filesChanged: [] };
        const capOk = checkTemplateCaps(tr);
        if (!capOk.ok) {
          if (useGit) discardWorktree(rootDir, wtDir, branchName);
          else if (rbHandle) await executeRollback({ rootDir, handle: rbHandle });
          updateConfidence(memory, { fingerprint: f.fingerprint, kind: f.kind, templateId: p.templateId, outcome: 'failure', note: capOk.reason, nowMs: opts.nowMs });
          continue;
        }

        if (useGit) rbHandle = await prepareRollback({ rootDir, relFiles: tr.filesChanged, branchName });
        p.filesChanged = tr.filesChanged;

        if (opts.simulateKillMidApply) {
          fs.mkdirSync(path.join(rootDir, '.bit'), { recursive: true });
          fs.writeFileSync(path.join(rootDir, cfg.killSwitchFile || '.bit/KILL'), 'killed mid-apply', 'utf8');
          throw new Error('Simulated kill mid-apply');
        }

        // VERIFYING
        const testRes = opts.forceVerifyFail
          ? { ran: true, passed: 0, failed: 1, exitCode: 1, output: 'Forced verify failure' }
          : await runHostTests({ testCommand: cfg.host.testCommand, cwd: workDir });
        p.tests = { ran: testRes.ran, passed: testRes.passed, failed: testRes.failed };

        const actualFiles = useGit ? readWorktreeChangedFiles(workDir) : tr.filesChanged;
        const gate = evaluateGates({
          action: p.action,
          branchName,
          proposalFiles: p.filesChanged,
          actualFiles,
          testResult: testRes,
          rollbackReady: rbHandle.ready,
          approvedBy,
          config: cfg,
          memory,
          nowMs: opts.nowMs,
        });

        log('gate-decision', { actor: approvedBy, proposalId: p.proposalId, policyClass: gate.policyClass, details: { allowed: gate.allowed, reasons: gate.reasons } });

        if (!gate.allowed) {
          await executeRollback({ rootDir, handle: rbHandle, worktreeDir: useGit ? wtDir : undefined });
          p.status = 'rolled-back';
          saveProposal(proposalsDir, p);
          updateConfidence(memory, { fingerprint: f.fingerprint, kind: f.kind, templateId: p.templateId, outcome: 'rollback', files: p.filesChanged, note: gate.reasons.join('; '), nowMs: opts.nowMs });
          log('rollback', { actor: 'system', proposalId: p.proposalId, policyClass: p.policyClass, details: { reasons: gate.reasons } });
        } else {
          // Apply verified template changes to target root (or leave clean bit/ branch)
          if (useGit) {
            for (const rel of tr.filesChanged) {
              fs.mkdirSync(path.dirname(path.join(rootDir, rel)), { recursive: true });
              fs.copyFileSync(path.join(workDir, rel), path.join(rootDir, rel));
            }
            discardWorktree(rootDir, wtDir, branchName);
          }
          p.status = 'applied';
          saveProposal(proposalsDir, p);
          memory.daily.fixesApplied += 1;
          updateConfidence(memory, { fingerprint: f.fingerprint, kind: f.kind, templateId: p.templateId, outcome: 'success', files: p.filesChanged, note: `Verified (${testRes.passed} passed)`, nowMs: opts.nowMs });
          log('apply', { actor: approvedBy, proposalId: p.proposalId, policyClass: p.policyClass, details: { filesChanged: p.filesChanged, tests: p.tests } });
        }
      } catch (err) {
        if (rbHandle) await executeRollback({ rootDir, handle: rbHandle, worktreeDir: useGit ? wtDir : undefined }).catch(() => {});
        else if (useGit) discardWorktree(rootDir, wtDir, branchName);
        updateConfidence(memory, { fingerprint: f.fingerprint, kind: f.kind, templateId: p.templateId, outcome: 'rollback', note: err.message, nowMs: opts.nowMs });
        log('rollback', { actor: 'system', proposalId: p.proposalId, details: { error: err.message } });
      }
    }

    const openFps = new Set(loadProposals(proposalsDir).filter((x) => x.status === 'pending').map((x) => x.findingFingerprint));
    const compacted = compactMemory(memory, { maxBytes: cfg.memory?.maxBytes, maxFixRecords: cfg.memory?.maxFixRecords, openProposalFingerprints: openFps, nowMs: opts.nowMs });
    if (compacted.removed > 0) log('memory-compacted', { details: { removed: compacted.removed } });
    saveMemory(memPath, memory);
    log('sleep', { details: { findings: findings.length, proposals: proposals.length } });

    const waiting = proposals.some((x) => x.status === 'pending');
    appendJournal(journalPath, { traceId, phase: 'wake', status: 'commit', details: { findings: findings.length, proposals: proposals.length } });
    return { state: waiting ? BIT_STATES.WAITING_APPROVAL : BIT_STATES.SLEEPING, traceId, findings, proposals, summary: buildDailySummary({ proposals, memory }) };
  } finally {
    clearInterval(hbTimer);
    releaseLock(lockPath);
  }
}

module.exports = { status, wake, presentProposal, installBitIntoProject };
