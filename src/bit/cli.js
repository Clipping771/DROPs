// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { status, wake, installBitIntoProject } = require('./index');
const { listProposals } = require('./approval');
const { runBitDoctor } = require('./reliability');
const { runBitBench } = require('./bench');
const { listMemoryRecords, forgetMemoryRecord, listSuppressed, unsuppressFingerprint, exportBitMemory } = require('./learning');

function runStatus(rootDir = process.cwd()) {
  const s = status(rootDir);
  const lines = [
    `Bit status: ${s.state}`,
    `Config: ${s.configValid ? 'config-valid' : `config-invalid (${s.errors.join('; ')})`}`,
    `Kill-switch (${s.killSwitchFile}): ${s.killSwitchPresent ? 'present' : 'absent'}`,
    `Approvers: ${Array.isArray(s.approvers) ? s.approvers.join(', ') : '(invalid)'}`,
    `Waiting proposals: ${s.waitingProposals}`,
  ];
  lines.push(`Worker: ${s.worker.status}`);
  if (s.handover) lines.push(s.handover.accepted ? `Handover accepted at revision ${s.handover.revision}` : s.handover.reason);
  if (s.memorySummary) {
    lines.push(`Memory: ${s.memorySummary.fixRecords} records, today fixes=${s.memorySummary.daily.fixesApplied}, proposals=${s.memorySummary.daily.proposalsCreated}`);
  }
  if (s.reportOnlyReasons.length) {
    lines.push(`Pending TODO-CONFIRM: ${s.reportOnlyReasons.join('; ')}`);
  }
  return { exitCode: s.configValid ? 0 : 1, output: lines.join('\n') };
}

if (require.main === module) {
  const cmd = process.argv[2] || 'status';
  if (cmd === 'status') {
    const res = runStatus(process.cwd());
    console.log(res.output);
    process.exit(res.exitCode);
  } else if (cmd === 'proposals') {
    console.log(JSON.stringify(listProposals(process.cwd()), null, 2));
    process.exit(0);
  } else if (cmd === 'check') {
    wake({ rootDir: process.cwd(), trigger: 'manual' }).then((r) => {
      console.log(JSON.stringify({ state: r.state, findings: r.findings.length, proposals: r.proposals.length }, null, 2));
      process.exit(0);
    }).catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
  } else if (cmd === 'worker') {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    require('./worker').runWorker(process.cwd(), controller.signal).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    }).finally(() => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    });
  } else if (cmd === 'worker-status') {
    console.log(JSON.stringify(require('./worker').readWorkerStatus(process.cwd()), null, 2));
  } else if (cmd === 'monitoring-history') {
    try { console.log(JSON.stringify(require('./monitoring-history').monitoringHistory(process.cwd()), null, 2)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  } else if (cmd === 'worker-health') {
    const health = require('./worker').workerHealth(process.cwd());
    console.log(JSON.stringify(health, null, 2));
    if (!health.healthy) process.exitCode = 1;
  } else if (cmd === 'dependency-patch') {
    require('./dependency-repair').prepareDependencyPatch(process.cwd(), process.argv[3]).then((result) => {
      console.log(JSON.stringify(result, null, 2));
    }).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else if (cmd === 'backup-upload' || cmd === 'backup-download') {
    const [engine, id] = process.argv.slice(3);
    require('./offsite').transferBackup(process.cwd(), cmd === 'backup-upload' ? 'upload' : 'download', engine, id).then((result) => {
      console.log(JSON.stringify(result, null, 2));
    }).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else if (cmd === 'db-backup' || cmd === 'db-restore-drill') {
    const { backupDatabase, drillDatabase } = require('./database-recovery');
    const [engine, id] = process.argv.slice(3);
    const operation = cmd === 'db-backup' ? backupDatabase : drillDatabase;
    operation(process.cwd(), engine, id).then((result) => {
      console.log(JSON.stringify(result, null, 2));
    }).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else if (cmd === 'sqlite-backup' || cmd === 'sqlite-restore-drill') {
    const { backupSqlite, drillSqliteRestore } = require('./sqlite-recovery');
    const run = cmd === 'sqlite-backup' ? backupSqlite : drillSqliteRestore;
    run(process.cwd(), process.argv[3]).then((result) => {
      console.log(JSON.stringify(result, null, 2));
    }).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else if (cmd === 'metrics') {
    console.log(JSON.stringify(require('./notifier').repairMetrics(process.cwd()), null, 2));
  } else if (cmd === 'incidents') {
    console.log(JSON.stringify(require('./incident-maintenance').listIncidents(process.cwd()), null, 2));
  } else if (cmd === 'accept-handover') {
    require('./handover').acceptHandover(process.cwd()).then((result) => {
      console.log(JSON.stringify(result, null, 2));
    }).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else if (cmd === 'open-pr') {
    try {
      const result = require('./incident-publish').openIncidentPr(process.cwd(), process.argv[3]);
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  } else if (cmd === 'rollout' || cmd === 'rollout-recover') {
    const [actor, id, revision] = process.argv.slice(3);
    require('./rollout').runRollout(process.cwd(), { actor, id, revision, recover: cmd === 'rollout-recover' }).then((result) => {
      const { adapter, policy, ...publicResult } = result;
      console.log(JSON.stringify(publicResult, null, 2));
      if (cmd === 'rollout' && result.status !== 'deployed') process.exitCode = 1;
    }).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else if (cmd === 'deploy-check') {
    require('./incident-maintenance').checkDeployment(process.cwd(), process.argv[3], process.argv[4]).then((result) => {
      console.log(JSON.stringify(result, null, 2));
      if (result.status !== 'healthy') process.exitCode = 1;
    }).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else if (cmd === 'maintain') {
    const approvedBy = process.argv[3];
    wake({ rootDir: process.cwd(), trigger: 'maintenance', approvedBy, retryIncidentId: process.argv[4] }).then((result) => {
      console.log(JSON.stringify(result, null, 2));
      if (result.reason || !result.incidents || result.incidents.some((incident) => ['blocked', 'interrupted'].includes(incident.status))) process.exitCode = 1;
    }).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else if (cmd === 'doctor') {
    const doc = runBitDoctor(process.cwd());
    console.log(JSON.stringify(doc, null, 2));
    process.exit(doc.ok ? 0 : 1);
  } else if (cmd === 'bench') {
    runBitBench().then((b) => {
      console.log(JSON.stringify(b, null, 2));
      process.exit(b.failed === 0 ? 0 : 1);
    }).catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
  } else if (cmd === 'memory') {
    const sub = process.argv[3] || 'list';
    if (sub === 'forget' && process.argv[4]) {
      console.log(JSON.stringify(forgetMemoryRecord(process.cwd(), process.argv[4]), null, 2));
    } else if (sub === 'suppressed') {
      console.log(JSON.stringify(listSuppressed(process.cwd()), null, 2));
    } else if (sub === 'unsuppress' && process.argv[4]) {
      console.log(JSON.stringify(unsuppressFingerprint(process.cwd(), process.argv[4]), null, 2));
    } else if (sub === 'export') {
      console.log(exportBitMemory(process.cwd()));
    } else {
      console.log(JSON.stringify(listMemoryRecords(process.cwd()), null, 2));
    }
    process.exit(0);
  } else if (cmd === 'kill') {
    const root = process.cwd();
    const { valid, errors, config } = require('./config').loadConfig(root);
    if (!valid) {
      console.error(errors.join('; '));
      process.exit(1);
    }
    const killFile = path.resolve(root, config.killSwitchFile);
    fs.mkdirSync(path.dirname(killFile), { recursive: true });
    fs.writeFileSync(killFile, `Killed via CLI at ${new Date().toISOString()}\n`, 'utf8');
    console.log(`Bit kill-switch activated (${config.killSwitchFile}).`);
    process.exit(0);
  } else if (cmd === 'install') {
    const approved = process.argv.includes('--approved');
    const targetDir = process.argv.slice(3).find((a) => !a.startsWith('--')) || process.cwd();
    const res = installBitIntoProject(targetDir, { approved });
    console.log(JSON.stringify(res, null, 2));
    process.exit(0);
  } else {
    console.error(`Unknown bit command "${cmd}".`);
    process.exit(1);
  }
}

module.exports = { runStatus };
