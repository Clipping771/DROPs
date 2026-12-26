// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { atomicWriteFile, repairAllowance, repairUsage, recordUsage } = require('./reliability');
const { classifyAction, checkBudgetAndBreaker } = require('./policy');
const { prepareWorktreeDependencies, createWorktree, discardWorktree, git, isGitRepo, readWorktreeChangedFiles, stagedCandidateUnchanged } = require('./rollback');
const { auditFinalDiff, computeDiffRiskScore } = require('./guardrails');
const { createBitPrPayload } = require('./maintenance');
const { checkKillSwitch } = require('./killswitch');
const { loadConfig, validateConfig } = require('./config');
const { policyDigest, handoverStatus, readHandover, independentChecks } = require('./handover');
const { acceptanceFile, runAcceptance, acceptancePassed } = require('./acceptance');
const { acquireLock, releaseLock } = require('./waker');
const { runHostTests } = require('./test-runner');
const { invokeDropsOnce } = require('./drops-adapter');
const { scrubText } = require('./scrub');
const { withCapturedStdio } = require('./subprocess');

const incidentsDir = (rootDir) => path.join(rootDir, '.bit', 'incidents');
const incidentId = (fingerprint) => createHash('sha256').update(fingerprint).digest('hex');

function listIncidents(rootDir) {
  const dir = incidentsDir(rootDir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
    .map((name) => {
      const incident = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (incident.id !== name.slice(0, -5)) throw new Error(`Invalid incident record: ${name}`);
      return incident;
    });
}

const OPEN_STATES = ['awaiting-approval', 'blocked', 'interrupted'];
/**
 * The incidents a person still has to look at. One that a proposal stands for, or that was fixed or turned down since it
 * was last seen, is left out; it comes back when it happens again. A repair that failed says why.
 */
function openIncidents(incidents, proposals) {
  return incidents.flatMap((incident) => {
    if (!OPEN_STATES.includes(incident.status)) return [incident];
    if (Date.parse(incident.ignoredAt) >= Date.parse(incident.lastSeenAt)) return [];
    const own = proposals.filter((p) => p.findingFingerprint && p.findingFingerprint === incident.finding?.fingerprint);
    if (own.some((p) => p.status === 'pending' || (p.closedAt && Date.parse(p.closedAt) >= Date.parse(incident.lastSeenAt)))) return [];
    const failed = own.filter((p) => ['refused', 'rolled-back'].includes(p.status)).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).at(-1);
    return [failed ? { ...incident, failedRepair: failed.pendingReason || 'The last repair did not work.' } : incident];
  });
}

function saveIncident(rootDir, incident) {
  atomicWriteFile(path.join(incidentsDir(rootDir), `${incident.id}.json`), JSON.stringify(incident, null, 2));
}

const recordResult = ({ ran, completed, source, passed, failed, exitCode, cancelled = 0, skipped = 0, output }) => ({
  ran, completed, source, passed, failed, exitCode, cancelled, skipped, excerpt: scrubText(output).slice(-2000),
});
const green = (result) => result.completed && !result.cancelled && result.exitCode === 0 && result.passed > 0 && result.failed === 0;

const verificationStages = ['before', 'after', 'tests', 'smoke'];
function assertCompletedRepairChecks(incident) {
  for (const name of verificationStages) {
    const check = incident.checks?.[name];
    const valid = name === 'before' ? check?.failed > 0 && check.exitCode !== 0 : check && green(check);
    if (!check?.completed || check.cancelled || !valid) throw new Error(`The incident does not have a valid ${name} result.`);
  }
}


/** Call under the Bit wake lock. Interrupted attempts require explicit operator retry. */
async function processMaintenance({ rootDir, cfg, findings, logPositions = new Map(), commitObservations = () => {}, approvedBy, canRun, retryId, memory, saveMemory, signal = undefined, nowMs = Date.now() }) {
  const byId = new Map(listIncidents(rootDir).map((incident) => [incident.id, incident]));
  for (const incident of byId.values()) {
    if (incident.status === 'running') {
      incident.status = 'interrupted';
      incident.reason = 'Previous attempt did not finish. Retry explicitly after reviewing it.';
      saveIncident(rootDir, incident);
    }
  }
  for (const finding of findings) {
    const id = incidentId(finding.fingerprint);
    const incident = byId.get(id) || { id, status: 'awaiting-approval', attempts: 0, occurrences: 0, firstSeenAt: new Date(nowMs).toISOString() };
    const position = logPositions.get(finding);
    if (position) {
      const previous = incident.logPositions?.[position.source];
      if (previous?.identity === position.identity && previous.offset >= position.offset) continue;
      incident.logPositions = { ...incident.logPositions, [position.source]: { identity: position.identity, offset: position.offset } };
    }
    incident.occurrences++;
    incident.finding = finding;
    incident.lastSeenAt = new Date().toISOString();
    saveIncident(rootDir, incident);
    byId.set(id, incident);
  }

  commitObservations();

  if (!cfg.maintenance) return [...byId.values()];

  if (cfg.maintenance.watchDeployment && cfg.maintenance.healthUrl) {
    const url = new URL(cfg.maintenance.healthUrl);
    const intervalMs = cfg.wakeIntervalMinutes * 60_000;
    const due = [...byId.values()]
      .filter((item) => item.status === 'verified' && item.deployment?.healthUrl === url.href
        && nowMs - Date.parse(item.deployment.checkedAt) >= intervalMs)
      .sort((a, b) => Date.parse(a.deployment.checkedAt) - Date.parse(b.deployment.checkedAt))[0];
    if (due) await recordDeploymentHealth(rootDir, due, due.deployment.revision, url, nowMs);
  }

  const authorized = canRun && cfg.approvers.includes(approvedBy)
    && (!cfg.maintenance.requireHandover || require('./handover').handoverStatus(rootDir, cfg).accepted)
    && classifyAction('drops-code-change', cfg) === 'REVIEW'
    && classifyAction('run-tests', cfg) === 'REVIEW';
  const notify = () => require('./notifier').deliverIncidentAlerts(rootDir, cfg, byId.values(), nowMs);
  if (!authorized) {
    await notify();
    return [...byId.values()];
  }

  const incident = retryId ? byId.get(retryId) : null;
  const canRetry = incident && (['blocked', 'interrupted'].includes(incident.status)
    || (incident.status === 'verified' && !incident.pullRequest));
  if (retryId && !canRetry) {
    throw new Error('Retry requires a blocked, interrupted, or unpublished verified incident');
  }
  const candidates = retryId ? [incident] : [...byId.values()].filter((item) => item.status === 'awaiting-approval');
  for (const candidate of candidates) {
    signal?.throwIfAborted();
    if (!checkBudgetAndBreaker(cfg, memory, nowMs).ok) break;
    memory.daily.proposalsCreated = (memory.daily.proposalsCreated || 0) + 1;
    saveMemory();
    await verifyIncident(rootDir, cfg, candidate, memory, saveMemory, signal);
  }
  await notify();
  return [...byId.values()];
}

async function verifyIncident(rootDir, cfg, incident, memory, saveMemory, signal) {
  if (!isGitRepo(rootDir)) throw new Error('Bit maintenance requires a Git checkout');
  const worktree = path.join(rootDir, '.bit', 'worktrees', `maintenance-${incident.id}`);
  const branchName = `${cfg.host.branchPrefix || 'bit/'}maintenance-${incident.id}`;
  const dir = path.join(incidentsDir(rootDir), incident.id);
  const previousAttempts = incident.attempts;
  incident.attempts++;
  incident.status = 'running';
  incident.reason = null;
  incident.checks = {};
  delete incident.acceptance;
  delete incident.acceptanceManifestDigest;
  delete incident.patch;
  delete incident.patchSha256;
  delete incident.candidateTree;
  delete incident.review;
  delete incident.deployment;
  delete incident.verificationPolicyDigest;
  delete incident.verifiedAt;
  saveIncident(rootDir, incident);
  let created = false;
  const verifiedPolicy = policyDigest(cfg);
  let configText;
  let currentConfig;
  const assertEnabled = () => {
    signal?.throwIfAborted();
    const text = fs.readFileSync(path.join(rootDir, 'bit.config.json'), 'utf8');
    if (text !== configText) {
      const parsed = JSON.parse(text);
      if (!validateConfig(parsed).valid || policyDigest(parsed) !== verifiedPolicy) {
        throw new Error('Bit maintenance policy changed during verification.');
      }
      configText = text;
      currentConfig = parsed;
    }
    const state = checkKillSwitch(rootDir, currentConfig);
    if (state.disabled || state.killed) throw new Error(state.reason);
  };
  const run = (testCommand) => runHostTests({ testCommand, cwd: worktree, signal });
  try {
    assertEnabled();
    const handover = cfg.maintenance.requireHandover ? readHandover(rootDir) : null;
    const reviewerChecks = handover ? independentChecks(handover.manifest, cfg) : [];
    for (const entry of reviewerChecks) {
      if (acceptanceFile(rootDir, entry.test).sha256 !== entry.sha256) throw new Error('The reviewer acceptance test changed. Prepare a new handover.');
    }
    // A previous attempt owns only this dedicated worktree and branch.
    if (previousAttempts && fs.existsSync(worktree)) discardWorktree(rootDir, worktree, branchName);
    incident.baseCommit = createWorktree(rootDir, branchName, worktree).baseHead;
    created = true;
    await prepareWorktreeDependencies(rootDir, worktree);

    const repetitions = cfg.maintenance.reproRuns ?? 2;
    const baselineRuns = [];
    incident.reproduction = { baseline: baselineRuns, candidate: [] };
    for (let round = 0; round < repetitions; round++) {
      assertEnabled();
      const check = await run(cfg.maintenance.reproCommand);
      const evidence = recordResult(check);
      baselineRuns.push(evidence);
      incident.checks.before = evidence;
      if (!check.completed || check.cancelled || check.exitCode === 0 || check.failed < 1) {
        throw new Error('The baseline reproduction did not consistently report a failing test.');
      }
      if (round && (check.passed !== baselineRuns[0].passed || check.failed !== baselineRuns[0].failed || (check.skipped ?? 0) !== baselineRuns[0].skipped)) {
        throw new Error('The baseline reproduction reported inconsistent test counts.');
      }
      if (git(worktree, ['status', '--porcelain'])) throw new Error('Baseline verification modified the worktree.');
    }

    assertEnabled();
    const cliPath = cfg.drops.cliPath;
    const { maxTokens, maxCostUsd } = repairAllowance(cfg, memory);
    if (maxCostUsd <= 0 || maxTokens <= 0) throw new Error('Bit model budget is exhausted.');
    const result = await invokeDropsOnce({
      cliPath: /[\\/]/.test(cliPath) || /\.[cm]?js$/i.test(cliPath) ? path.resolve(rootDir, cliPath) : cliPath,
      cliRuntime: cfg.drops.cliRuntime,
      proposalDir: dir,
      worktreeDir: worktree,
      timeoutSeconds: cfg.drops.timeoutSeconds,
      signal,
      worktreeInput: true,
      extraArgs: ['--max-steps', '20', '--max-cost', String(maxCostUsd), '--max-tokens', String(maxTokens)],
      inputPayload: { finding: incident.finding, baseline: incident.checks.before, baseCommit: incident.baseCommit },
    });
    if (result.status !== 'unavailable') {
      recordUsage(memory, repairUsage(result.output?.usage, maxTokens, maxCostUsd));
      saveMemory();
    }
    if (!result.ok || result.output?.ok === false) throw new Error(result.error || 'DROPs CLI reported an unsuccessful run.');
    if (git(worktree, ['rev-parse', 'HEAD']) !== incident.baseCommit) throw new Error('DROPs changed the worktree HEAD.');

    const stagedDiff = (args) => withCapturedStdio((stdio) => execFileSync('git', [
      'diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames', ...args, incident.baseCommit,
    ], { cwd: worktree, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, windowsHide: true, stdio }), ['ignore', 'pipe', 'pipe']);
    const changedFiles = readWorktreeChangedFiles(worktree);
    if (!auditFinalDiff({ diffText: '', filesChanged: changedFiles }).ok) throw new Error('Patch changes protected paths or exceeds the file limit.');
    git(worktree, ['add', '--all']);
    const candidateTree = git(worktree, ['write-tree']);
    const patch = stagedDiff([]);
    const files = stagedDiff(['--name-only', '-z']).split('\0').filter(Boolean);
    if (!patch || !files.length) throw new Error('DROPs produced no patch.');
    const audit = auditFinalDiff({ diffText: patch, filesChanged: files });
    const verificationFile = /(^|\/)(?:tests?|__tests__|\.github)\/|\.(?:test|spec)\.|(?:^|\/)(?:package(?:-lock)?\.json|[^/]*\.config\.[^/]+)$/i;
    if (!audit.ok || audit.requiresDepApproval || files.some((file) => verificationFile.test(file))
      || /^(?:new file mode (?!100644)|old mode |new mode |Binary files )/m.test(patch)) {
      throw new Error('Patch changes protected files, verification inputs, file modes, or exceeds the diff policy.');
    }
    const assertCandidateUnchanged = () => {
      if (!stagedCandidateUnchanged(worktree, { baseHead: incident.baseCommit, tree: candidateTree, files })) {
        throw new Error('Verification modified the candidate patch or base.');
      }
    };

    for (const [name, command] of Object.entries({
      after: cfg.maintenance.reproCommand, tests: cfg.host.testCommand, smoke: cfg.maintenance.smokeCommand,
    })) {
      const runs = name === 'after' ? repetitions : 1;
      for (let round = 0; round < runs; round++) {
        assertEnabled();
        const check = await run(command);
        const evidence = recordResult(check);
        if (name === 'after') incident.reproduction.candidate.push(evidence);
        incident.checks[name] = evidence;
        if (!green(check)) throw new Error(`${name} check did not report passing tests.`);
        if (name === 'after' && (check.passed !== baselineRuns[0].passed + baselineRuns[0].failed ||
            (check.skipped ?? 0) !== (baselineRuns[0].skipped ?? 0))) {
          throw new Error('Candidate reproduction did not execute the same number of cases as the baseline.');
        }
        assertCandidateUnchanged();
      }
    }
    assertEnabled();
    if (reviewerChecks.length) {
      incident.acceptance = [];
      for (const entry of reviewerChecks) {
        const result = await runAcceptance(rootDir, entry, { cwd: worktree });
        const passed = acceptancePassed(result);
        incident.acceptance.push({ id: entry.id, passed, testsPassed: result.passed, testsFailed: result.failed });
        if (!passed) throw new Error(`Reviewer acceptance failed for ${entry.id}.`);
        assertCandidateUnchanged();
      }
      if (readHandover(rootDir).manifestDigest !== handover.manifestDigest || !handoverStatus(rootDir, cfg).accepted
        || reviewerChecks.some((entry) => acceptanceFile(rootDir, entry.test).sha256 !== entry.sha256)) {
        throw new Error('The accepted handover or its reviewer tests changed during repair verification.');
      }
      incident.acceptanceManifestDigest = handover.manifestDigest;
    }
    const artifact = path.join(dir, 'fix.patch');
    atomicWriteFile(artifact, patch);
    incident.patch = path.relative(rootDir, artifact);
    incident.files = files;
    incident.candidateTree = candidateTree;
    incident.patchSha256 = createHash('sha256').update(patch).digest('hex');
    const verificationLevel = 'VERIFIED_REPRO';
    const risk = computeDiffRiskScore({
      filesChanged: files, linesChanged: audit.changedLines, verificationLevel, confidence: incident.finding.confidence, hasTests: true,
    });
    incident.review = createBitPrPayload({
      proposalId: `maintenance-${incident.id}`, findingFingerprint: incident.finding.fingerprint,
      diffSummary: scrubText(incident.finding.summary), filesChanged: files,
    }, { kind: incident.finding.kind, rootCauseSummary: 'See the incident evidence and the reproduced failure.', verificationLevel, riskScore: risk.score });
    incident.review.branch = branchName;
    incident.review.body += `\n\nBase commit: ${incident.baseCommit}\nPatch SHA-256: ${incident.patchSha256}\n\n`
      + Object.entries(incident.checks).map(([name, check]) => `- ${name}: ${check.passed} passed, ${check.failed} failed (exit ${check.exitCode})`).join('\n');
    if (reviewerChecks.length) incident.review.body += `\n- Reviewer acceptance: ${reviewerChecks.length}/${reviewerChecks.length} requirements passed.`;
    assertEnabled();
    incident.verificationPolicyDigest = verifiedPolicy;
    incident.status = 'verified';
    incident.verifiedAt = new Date().toISOString();
  } catch (error) {
    incident.status = 'blocked';
    incident.reason = scrubText(String(error?.message || error)).slice(0, 1000);
  } finally {
    if (created) discardWorktree(rootDir, worktree, branchName);
    saveIncident(rootDir, incident);
  }
}

// The operator supplies the exact deployment revision; the endpoint attests it in a response header.
async function checkDeployment(rootDir, id, revision) {
  if (typeof revision !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) {
    throw new Error('Use the full deployed Git commit SHA.');
  }
  const lockPath = path.join(rootDir, '.bit', 'bit.lock');
  const lock = acquireLock(lockPath);
  if (!lock.acquired) throw new Error(lock.reason || 'Bit is busy.');
  try {
    const { config, valid, errors } = loadConfig(rootDir);
    if (!valid) throw new Error(errors.join('; '));
    const switchState = checkKillSwitch(rootDir, config);
    if (switchState.disabled || switchState.killed) throw new Error(switchState.reason);
    const incident = listIncidents(rootDir).find((item) => item.id === id);
    if (incident?.status !== 'verified' || !incident.candidateTree) {
      throw new Error('Select an incident verified with a recorded candidate tree.');
    }
    if (!config.maintenance?.healthUrl) throw new Error('Configure maintenance.healthUrl first.');
    if (git(rootDir, ['rev-parse', '--verify', `${revision}^{tree}`]) !== incident.candidateTree) {
      throw new Error('The deployment commit does not match the verified candidate tree.');
    }
    return await recordDeploymentHealth(rootDir, incident, revision, new URL(config.maintenance.healthUrl), Date.now());
  } finally {
    releaseLock(lockPath);
  }
}

async function probeHealth(url) {
  const start = Date.now();
  try {
    const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(10_000), redirect: 'manual' });
    return {
      checkedAt: new Date().toISOString(),
      durationMs: Date.now() - start,
      httpStatus: response.status,
      status: response.ok ? 'healthy' : 'unhealthy',
      revision: response.headers.get('x-drops-revision'),
    };
  } catch {
    return { checkedAt: new Date().toISOString(), durationMs: Date.now() - start, httpStatus: null, status: 'unreachable', revision: null };
  }
}

async function recordDeploymentHealth(rootDir, incident, revision, url, nowMs) {
  const result = await probeHealth(url);
  const deployment = {
    revision, healthUrl: url.href, checkedAt: new Date(nowMs).toISOString(), httpStatus: result.httpStatus,
    status: result.status === 'unreachable' ? 'unreachable'
      : result.revision !== revision ? 'version-mismatch'
      : result.status === 'healthy' ? 'healthy' : 'regressed',
  };
  incident.deployment = deployment;
  saveIncident(rootDir, incident);
  return deployment;
}

module.exports = { verificationStages, assertCompletedRepairChecks, listIncidents, openIncidents, saveIncident, processMaintenance, checkDeployment, probeHealth };
