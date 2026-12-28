// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { BIT_STATES } = require('./types');
const { loadConfig } = require('./config');
const { checkKillSwitch } = require('./killswitch');
const { acquireLock, releaseLock, startLockHeartbeat } = require('./waker');
const { appendJournal, readIncompleteJournals, verifyBitIntegrity, recordUsage, repairAllowance, repairUsage } = require('./reliability');
const { collectObservations } = require('./watcher');
const { classifyObservation } = require('./classifier');
const { loadMemory, saveMemory, updateConfidence, invalidateOnEnvChange, compactMemory } = require('./memory-store');
const { createAuditRecord, appendAudit, readAuditTail } = require('./logger');
const { planProposal, loadProposals, saveProposal } = require('./planner');
const { checkBudgetAndBreaker, evaluateGates } = require('./policy');
const { runHostTests } = require('./test-runner');
const { getTemplate, checkTemplateCaps } = require('./templates');
const { prepareWorktreeDependencies, createWorktree, readWorktreeChangedFiles, discardWorktree, prepareRollback, executeRollback, recoverIncompleteWorktrees, isGitRepo, git, templatePatch, stagedCandidateUnchanged, applyTemplatePatch } = require('./rollback');
const { presentProposal, recordDecision, expireStaleProposals, buildDailySummary } = require('./approval');
const { installBitIntoProject } = require('./installer');

function status(rootDir = process.cwd(), { proposals = loadProposals(path.join(rootDir, '.bit', 'proposals')), includeAuditTail = true, loaded = loadConfig(rootDir) } = {}) {
  const ks = checkKillSwitch(rootDir, loaded.config);
  const memPath = path.join(rootDir, loaded.config.memory?.path || '.bit/memory/bit-memory.json');
  const auditPath = path.join(rootDir, loaded.config.logging?.auditPath || '.bit/logs/bit-audit.jsonl');
  const { memory } = fs.existsSync(memPath) ? loadMemory(memPath) : { memory: null };
  const breaker = memory ? checkBudgetAndBreaker(loaded.config, memory) : { breakerTripped: false, ok: true };

  let state = BIT_STATES.SLEEPING;
  if (ks.killed) state = BIT_STATES.KILLED;
  else if (ks.disabled || breaker.breakerTripped || !breaker.ok) state = BIT_STATES.PAUSED;
  else if (proposals.some((p) => p.status === 'pending')) state = BIT_STATES.WAITING_APPROVAL;

  return {
    state,
    worker: require('./worker').readWorkerStatus(rootDir),
    configValid: loaded.valid,
    ...(loaded.config.maintenance?.requireHandover ? { handover: require('./handover').handoverStatus(rootDir, loaded.config) } : {}),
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
    auditTail: includeAuditTail ? readAuditTail(auditPath, 5) : [],
  };
}

/**
 * Execute one bounded wake -> observe -> classify -> plan -> [approve] -> apply -> verify -> learn -> sleep pass.
 */
async function wake(opts = {}) {
  const rootDir = opts.rootDir || process.cwd();
  const loaded = loadConfig(rootDir);
  const cfg = loaded.config;
  const dryRun = Boolean(opts.dryRun || opts.observeOnly);
  const recordIncidents = !opts.proposalId;
  const incidentWorkflow = recordIncidents && Boolean(cfg.maintenance || opts.observeOnly);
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

  const lock = acquireLock(lockPath, { staleMs: opts.observeOnly ? 5000 : undefined });
  if (!lock.acquired) {
    log('wake-skipped', { details: { reason: lock.reason } });
    return { state: BIT_STATES.SLEEPING, reason: lock.reason, findings: [], proposals: [] };
  }
  const hbTimer = startLockHeartbeat(lockPath);
  const signal = AbortSignal.timeout(Math.max(1, Math.min(2_147_483_647, Math.trunc(cfg.passTimeoutMinutes * 60_000))));
  try {
    appendJournal(journalPath, { traceId, phase: 'wake', status: 'begin', details: { trigger: opts.trigger || 'manual' } });

    const maintenance = require('./incident-maintenance');
    const { memory, recoveredFromCorruption } = loadMemory(memPath);
    if (recoveredFromCorruption) log('memory-recovered', { details: { message: 'Corrupt memory backed up and reset' } });
    try {
      const environment = invalidateOnEnvChange(memPath, rootDir, memory);
      if (environment.invalidated) log('confidence-invalidated', { details: { fixes: environment.invalidated } });
    } catch (error) {
      log('environment-signature-error', { details: { error: error.message } });
    }
    log('wake', { details: { trigger: opts.trigger || 'manual', reclaimedStale: lock.reclaimedStale } });

    const incomplete = readIncompleteJournals(journalPath).filter((j) => j.traceId !== traceId);
    if (incomplete.length) {
      log('journal-recovery', { details: { recoveredTraces: incomplete.map((j) => j.traceId) } });
      for (const j of incomplete) appendJournal(journalPath, { traceId: j.traceId, phase: j.phase, status: 'rollback', details: { reason: 'recovered after crash' } });
    }

    // Chaos recovery: clean up any leftover worktrees from an interrupted pass
    const recoveredWt = opts.observeOnly ? [] : recoverIncompleteWorktrees(rootDir, worktreesRoot, cfg.host?.branchPrefix);
    if (recoveredWt.length) log('chaos-recovery', { details: { recoveredWorktrees: recoveredWt } });

    expireStaleProposals(proposalsDir, auditPath, opts.nowMs);
    const pending = loadProposals(proposalsDir).filter((p) => p.status === 'pending');
    const selected = opts.proposalId ? pending.find((p) => p.proposalId === opts.proposalId && p.source === 'template') : null;
    if (opts.proposalId && !selected) {
      appendJournal(journalPath, { traceId, phase: 'wake', status: 'commit' });
      return { state: BIT_STATES.SLEEPING, reason: 'The template proposal is no longer pending.', findings: [], proposals: [] };
    }
    const pendingByFingerprint = new Map(pending.map((p) => [p.findingFingerprint, p]));

    const breaker = checkBudgetAndBreaker(cfg, memory, opts.nowMs);
    if (breaker.breakerTripped && !opts.observeOnly) {
      log('paused-circuit-breaker', { details: { reasons: breaker.reasons } });
      return { state: BIT_STATES.PAUSED, reason: breaker.reasons.join('; '), findings: [], proposals: [] };
    }

    // OBSERVING
    let commitObservations = () => {};
    const observations = selected?.finding ? [] : collectObservations({
      rootDir,
      logFiles: cfg.host?.logFiles || [],
      testOutput: opts.testOutput || '',
      depAuditOutput: opts.depAuditOutput || '',
      onCheckpoint: recordIncidents ? (commit) => { commitObservations = commit; } : undefined,
    });
    if (!selected?.finding && !opts.testOutput && opts.observeVerify !== false && Array.isArray(cfg.verify?.steps) && cfg.verify.steps.length
      && ['manual', 'worker'].includes(opts.trigger || 'manual')) {
      const { runVerifyProfile } = require('./verifier');
      const { scrubText } = require('./scrub');
      const vRes = await runVerifyProfile({ ...cfg.verify, timeoutSec: Math.min(Number(cfg.verify.timeoutSec) || 120, 120) }, rootDir, signal);
      for (const step of vRes.steps || []) {
        if (step.passed) continue;
        const text = scrubText(step.output || `ERROR verify step ${step.name} failed (exit ${step.exitCode})`).slice(0, 2000);
        observations.push({ source: `verify:${step.name}`, text, rawLineCount: text.split(/\r?\n/).length });
      }
    }
    let serviceHealth;
    if (opts.observeOnly && cfg.maintenance?.monitorHealth) {
      const { revision: _revision, ...health } = await maintenance.probeHealth(new URL(cfg.maintenance.healthUrl));
      serviceHealth = health;
      if (health.status !== 'healthy') {
        observations.push({
          source: 'service-health',
          text: health.httpStatus === null ? 'ERROR service health endpoint unreachable' : `ERROR service health endpoint returned HTTP ${health.httpStatus}`,
          rawLineCount: 1,
        });
      }
    }
    const observers = require('./telemetry');
    const telemetry = opts.observeOnly
      ? (await Promise.all([observers.observePrometheus(cfg), observers.observeExternal(cfg)])).flat()
      : [];
    for (const check of telemetry) {
      if (check.status === 'ok') continue;
      observations.push({
        source: 'telemetry',
        text: `ERROR telemetry ${check.name} ${check.status === 'breached' ? 'exceeded its threshold' : 'is unavailable'}`,
        rawLineCount: 1,
      });
    }
    if (!observations.length && !incidentWorkflow && !selected?.finding) {
      commitObservations();
      log('sleep', { details: { reason: 'no new observations' } });
      appendJournal(journalPath, { traceId, phase: 'wake', status: 'commit' });
      return { state: BIT_STATES.SLEEPING, findings: [], proposals: [] };
    }

    // CLASSIFYING
    const canModel = !opts.observeOnly && opts.useModel && typeof opts.modelFn === 'function';
    const findings = selected?.finding ? [selected.finding] : [];
    const logPositions = new Map();
    for (const obs of observations) {
      signal.throwIfAborted();
      const ks = checkKillSwitch(rootDir, cfg);
      if (ks.killed) { log('kill-check', { details: { reason: ks.reason } }); return { state: BIT_STATES.KILLED, findings, proposals: [] }; }
      const allowance = repairAllowance(cfg, memory);
      const maxTokens = Math.min(4000, allowance.maxTokens);
      const maxCostUsd = allowance.maxCostUsd;
      let usage;
      const modelFn = canModel && maxTokens > 0 && maxCostUsd > 0 ? async (text) => {
        // If a provider fails without reporting usage, pessimistically charge the available allotment.
        usage = repairUsage(null, maxTokens, maxCostUsd);
        const result = await opts.modelFn(text, { maxTokens, maxCostUsd, signal });
        usage = repairUsage(result?.usage, maxTokens, maxCostUsd);
        return result;
      } : null;
      const f = await classifyObservation(obs, { useModel: Boolean(modelFn), modelFn });
      if (usage) {
        recordUsage(memory, usage);
        saveMemory(memPath, memory);
        log('classifier-model-usage', { details: usage });
      }
      if (f) {
        findings.push(f);
        if (obs.position) logPositions.set(f, { source: obs.source, ...obs.position });
        updateConfidence(memory, { fingerprint: f.fingerprint, kind: f.kind, outcome: 'seen', nowMs: opts.nowMs });
        log('finding', { details: { id: f.id, kind: f.kind, fingerprint: f.fingerprint } });
      }
    }

    signal.throwIfAborted();
    if (recordIncidents) {
      if (findings.length) {
        try {
          const { checkCanaryRegression } = require('./context-pack');
          for (const canary of checkCanaryRegression(rootDir, findings.map((finding) => finding.fingerprint), { consume: true })) {
            log('canary-regression', { proposalId: canary.proposalId, details: { fingerprint: canary.fingerprint } });
          }
        } catch (error) {
          log('canary-error', { details: { error: error.message } });
        }
      }
      const incidents = await maintenance.processMaintenance({
        rootDir, cfg, findings, logPositions, commitObservations, signal, approvedBy: dryRun ? null : opts.approvedBy,
        canRun: checkBudgetAndBreaker(cfg, memory, opts.nowMs).ok && !opts.observeOnly, retryId: opts.retryIncidentId, memory, nowMs: opts.nowMs,
        saveMemory: () => saveMemory(memPath, memory),
      });
      for (const incident of incidents) {
        log('maintenance-incident', { details: { id: incident.id, status: incident.status } });
      }
      if (incidentWorkflow) {
        saveMemory(memPath, memory);
        appendJournal(journalPath, { traceId, phase: 'wake', status: 'commit', details: { incidents: incidents.length } });
        return { state: BIT_STATES.SLEEPING, findings, proposals: [], incidents, serviceHealth, telemetry };
      }
    }

    if (!findings.length) {
      saveMemory(memPath, memory);
      log('sleep', { details: { findings: findings.length } });
      appendJournal(journalPath, { traceId, phase: 'wake', status: 'commit' });
      return { state: BIT_STATES.SLEEPING, findings, proposals: [] };
    }

    // PLANNING + APPLYING
    const proposals = [];
    for (const f of findings) {
      signal.throwIfAborted();
      if (selected && f.fingerprint !== selected.findingFingerprint) continue;
      const ks = checkKillSwitch(rootDir, cfg);
      if (ks.killed) { log('kill-check', { details: { reason: ks.reason } }); return { state: BIT_STATES.KILLED, findings, proposals }; }
      if (!pendingByFingerprint.has(f.fingerprint) && (memory.daily.proposalsCreated || 0) >= (cfg.budget?.maxProposalsPerDay ?? 10)) {
        log('budget-paused', { details: { reason: 'maxProposalsPerDay reached' } });
        break;
      }

      const planRes = selected ? { proposal: selected, deduplicated: true, skipped: false }
        : await planProposal({ finding: f, rootDir, memory, proposalsDir, pendingByFingerprint });
      if (planRes.skipped) continue;
      const p = planRes.proposal;
      if (!planRes.deduplicated) memory.daily.proposalsCreated += 1;
      pendingByFingerprint.set(f.fingerprint, p);
      proposals.push(p);
      log('proposal', { proposalId: p.proposalId, policyClass: p.policyClass, details: { source: p.source, templateId: p.templateId, deduplicated: planRes.deduplicated } });

      if ((p.source !== 'template' && p.source !== 'drops') || p.status === 'refused' || dryRun || !cfg.host?.testCommand || cfg.host.testCommand === 'TODO-CONFIRM') {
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

      if (!approvedBy || (opts.proposalId && p.proposalId !== opts.proposalId)) {
        // WAITING_APPROVAL: never apply without explicit approval
        continue;
      }

      recordDecision({ proposalId: p.proposalId, decision: 'approve', actor: approvedBy, proposalsDir, auditPath, config: cfg, nowMs: opts.nowMs });

      const branchName = `${cfg.host?.branchPrefix || 'bit/'}${p.proposalId}`;
      const wtDir = path.join(worktreesRoot, p.proposalId);
      const useGit = isGitRepo(rootDir);
      let workDir = rootDir;
      let rbHandle = null;
      let baseCommit = null;

      try {
        if (useGit) {
          baseCommit = createWorktree(rootDir, branchName, wtDir).baseHead;
          workDir = wtDir;
        } else {
          // Snapshot candidate files BEFORE transform so non-git rollback restores exact prior bytes
          const snapList = [];
          const walkSnap = (d) => {
            for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
              if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.bit') continue;
              const abs = path.join(d, ent.name);
              if (ent.isDirectory()) walkSnap(abs);
              else if (ent.isFile() && /\.(js|jsx|ts|tsx|mjs|cjs|json|html|css|md|snap)$/i.test(ent.name)) snapList.push(path.relative(rootDir, abs).replace(/\\/g, '/'));
            }
          };
          walkSnap(rootDir);
          if (snapList.length > 100) throw new Error('Bit requires Git for template repairs covering more than 100 snapshot files.');
          rbHandle = await prepareRollback({ rootDir, relFiles: snapList, branchName });
        }
        const tpl = getTemplate(p.templateId);
        const tr = tpl ? tpl.transform(workDir, f) : { applied: false, filesChanged: [] };
        const capOk = checkTemplateCaps(tr);
        if (!capOk.ok) {
          if (useGit) discardWorktree(rootDir, wtDir, branchName);
          else if (rbHandle) await executeRollback({ rootDir, handle: rbHandle });
          updateConfidence(memory, { fingerprint: f.fingerprint, kind: f.kind, templateId: p.templateId, outcome: 'failure', note: capOk.reason, nowMs: opts.nowMs });
          // It was approved, but nothing was changed: without this it would stay "approved" for ever.
          saveProposal(proposalsDir, require('./planner').withoutTemplate(p, `The ready-made repair does not fit: ${tr.reason || capOk.reason}`));
          log('template-does-not-fit', { proposalId: p.proposalId, details: { reason: tr.reason || capOk.reason } });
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
        let patch, tree;
        if (useGit) {
          git(workDir, ['--literal-pathspecs', 'add', '-A', '--', ...tr.filesChanged]);
          tree = git(workDir, ['write-tree']);
          patch = templatePatch(workDir);
        }
        if (useGit && !opts.forceVerifyFail) await prepareWorktreeDependencies(rootDir, workDir);
        const testRes = opts.forceVerifyFail
          ? { ran: true, passed: 0, failed: 1, exitCode: 1, output: 'Forced verify failure' }
          : await runHostTests({ testCommand: cfg.host.testCommand, cwd: workDir, signal });
        signal.throwIfAborted();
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
          const stop = checkKillSwitch(rootDir, loadConfig(rootDir).config);
          if (stop.killed || stop.disabled) throw new Error(stop.reason);
          if (useGit) {
            if (!stagedCandidateUnchanged(workDir, { baseHead: baseCommit, tree, files: tr.filesChanged })) {
              throw new Error('Tests modified the candidate patch.');
            }
            applyTemplatePatch(rootDir, { baseCommit, files: actualFiles, patch });
            discardWorktree(rootDir, wtDir, branchName);
          }
          p.status = 'applied';
          saveProposal(proposalsDir, p);
          memory.daily.fixesApplied += 1;
          updateConfidence(memory, { fingerprint: f.fingerprint, kind: f.kind, templateId: p.templateId, outcome: 'success', files: p.filesChanged, note: `Verified (${testRes.passed} passed)`, nowMs: opts.nowMs });
          log('apply', { actor: approvedBy, proposalId: p.proposalId, policyClass: p.policyClass, details: { filesChanged: p.filesChanged, tests: p.tests } });
        }
      } catch (err) {
        try {
          if (rbHandle) await executeRollback({ rootDir, handle: rbHandle, worktreeDir: useGit ? wtDir : undefined });
          else if (useGit) discardWorktree(rootDir, wtDir, branchName);
        } catch (rollbackError) {
          p.status = 'rollback-failed';
          saveProposal(proposalsDir, p);
          log('rollback-failed', { proposalId: p.proposalId, details: { error: rollbackError.message, originalError: err.message } });
          throw new Error('Bit could not finish the rollback. Review the working files and recovery snapshot before retrying.');
        }
        p.status = 'rolled-back';
        saveProposal(proposalsDir, p);
        updateConfidence(memory, { fingerprint: f.fingerprint, kind: f.kind, templateId: p.templateId, outcome: 'rollback', note: err.message, nowMs: opts.nowMs });
        log('rollback', { actor: 'system', proposalId: p.proposalId, details: { error: err.message } });
      }
      if (p.status === 'applied') {
        try {
          require('./context-pack').recordCanaryWatch(rootDir, { proposalId: p.proposalId, fingerprint: f.fingerprint, filesChanged: p.filesChanged });
        } catch (error) {
          log('canary-error', { proposalId: p.proposalId, details: { error: error.message } });
        }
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
  } catch (error) {
    appendJournal(journalPath, { traceId, phase: 'wake', status: 'rollback', details: { reason: String(error.message || error) } });
    if (!signal.aborted) throw error;
    return { state: BIT_STATES.PAUSED, reason: 'Bit pass timed out.', findings: [], proposals: [] };
  } finally {
    clearInterval(hbTimer);
    releaseLock(lockPath);
  }
}

module.exports = { status, wake, presentProposal, installBitIntoProject };
