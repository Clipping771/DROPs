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
    const killFile = path.join(process.cwd(), '.bit', 'KILL');
    fs.mkdirSync(path.dirname(killFile), { recursive: true });
    fs.writeFileSync(killFile, `Killed via CLI at ${new Date().toISOString()}\n`, 'utf8');
    console.log('Bit kill-switch activated (.bit/KILL).');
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
