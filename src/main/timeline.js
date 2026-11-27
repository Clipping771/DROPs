// @ts-check
// Semantic Visual Time-Machine: records code diffs + AI reasoning + test/red-team status
// + optional screenshot paths as scrubbable project snapshots.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_SNAPSHOTS = 100;

function projectKey(projectDir) {
  return crypto.createHash('sha1').update(path.resolve(String(projectDir || 'default'))).digest('hex').slice(0, 16);
}

function indexFile(projectDir) {
  const brand = require('./brand');
  return path.join(brand.appDataDir(), 'timeline', `${projectKey(projectDir)}.json`);
}

function loadList(projectDir) {
  const f = indexFile(projectDir);
  if (!fs.existsSync(f)) return [];
  const data = require('./store').readJsonWithBackup(f, { version: 1, snapshots: [] });
  return Array.isArray(data?.snapshots) ? data.snapshots : [];
}

function saveList(projectDir, snapshots) {
  const f = indexFile(projectDir);
  require('./store').writeJson(f, { version: 1, snapshots: snapshots.slice(-MAX_SNAPSHOTS) }, { pretty: false, backup: true });
}

/** Records one semantic snapshot in the project's timeline (secrets redacted). */
function recordSnapshot(projectDir, {
  sessionId = '',
  label = 'Snapshot',
  reasoning = '',
  changedFiles = [],
  diffSummary = '',
  testStatus = 'unknown',
  redTeamScore = null,
  screenshotPath = '',
} = {}) {
  if (!projectDir) throw new Error('projectDir is required');
  const shell = require('./shell');
  const f = indexFile(projectDir);
  return require('./store').withFileLockSync(f, () => {
    const list = loadList(projectDir);
    const snap = {
      id: `tl_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      ts: Date.now(),
      sessionId: String(sessionId || '').slice(0, 64),
      label: shell.redact(String(label || 'Snapshot').slice(0, 160)).text,
      reasoning: shell.redact(String(reasoning || '').slice(0, 1200)).text,
      changedFiles: (Array.isArray(changedFiles) ? changedFiles : []).slice(0, 40).map((x) => String(x)),
      diffSummary: shell.redact(String(diffSummary || '').slice(0, 2000)).text,
      testStatus: String(testStatus || 'unknown'),
      redTeamScore: typeof redTeamScore === 'number' ? redTeamScore : null,
      screenshotPath: (() => {
        const raw = String(screenshotPath || '').trim().slice(0, 300);
        if (!raw) return '';
        try {
          const { resolveInRoot } = require('./tools');
          return resolveInRoot(projectDir, raw);
        } catch {
          return '';
        }
      })(),
    };
    list.push(snap);
    saveList(projectDir, list);
    return snap;
  });
}

function listSnapshots(projectDir) {
  return loadList(projectDir).slice().reverse();
}

function getSnapshot(projectDir, id) {
  return loadList(projectDir).find((s) => s.id === id) || null;
}

function compareSnapshots(projectDir, idA, idB) {
  const a = getSnapshot(projectDir, idA);
  const b = getSnapshot(projectDir, idB);
  if (!a || !b) return null;
  const setA = new Set(a.changedFiles || []);
  const setB = new Set(b.changedFiles || []);
  return {
    from: a.id,
    to: b.id,
    elapsedMs: Math.abs((b.ts || 0) - (a.ts || 0)),
    addedFiles: [...setB].filter((x) => !setA.has(x)),
    removedFiles: [...setA].filter((x) => !setB.has(x)),
    commonFiles: [...setB].filter((x) => setA.has(x)),
    statusDelta: `${a.testStatus} -> ${b.testStatus}`,
  };
}

module.exports = {
  recordSnapshot,
  listSnapshots,
  getSnapshot,
  compareSnapshots,
};
