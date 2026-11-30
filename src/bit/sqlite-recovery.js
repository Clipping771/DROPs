// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { loadConfig } = require('./config');
const { checkKillSwitch } = require('./killswitch');
const { atomicWriteFile } = require('./reliability');

const backupRoot = (root) => path.join(root, '.bit', 'backups', 'sqlite');

function assertEnabled(root) {
  const { valid, errors, config } = loadConfig(root);
  if (!valid) throw new Error(errors.join('; '));
  const stop = checkKillSwitch(root, config);
  if (stop.killed || stop.disabled) throw new Error(stop.reason);
}

function sqlite() {
  try {
    return /** @type {typeof import('node:sqlite')} */ (require('node:sqlite'));
  } catch (error) {
    if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
    throw new Error('SQLite recovery requires a Node.js runtime with node:sqlite backup support (Node 22.16+).');
  }
}

function checkIntegrity(file) {
  const { DatabaseSync } = sqlite();
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema = OFF');
    const results = db.prepare('PRAGMA integrity_check').all();
    if (results.length !== 1 || results[0].integrity_check !== 'ok') {
      throw new Error('SQLite integrity check failed.');
    }
  } finally {
    db.close();
  }
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function backupSqlite(root, sourcePath) {
  assertEnabled(root);
  if (typeof sourcePath !== 'string' || !sourcePath || path.isAbsolute(sourcePath)) {
    throw new Error('Provide a project-relative database file.');
  }
  root = fs.realpathSync(root);
  const source = fs.realpathSync(path.resolve(root, sourcePath));
  const relative = path.relative(root, source);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
      || relative.split(path.sep)[0] === '.bit' || !fs.statSync(source).isFile()) {
    throw new Error('The SQLite source must be a regular project file outside .bit.');
  }

  const { DatabaseSync, backup } = sqlite();
  if (typeof backup !== 'function') throw new Error('SQLite recovery requires Node.js 22.16+ with node:sqlite backup support.');
  fs.mkdirSync(backupRoot(root), { recursive: true, mode: 0o700 });
  const staging = fs.mkdtempSync(path.join(backupRoot(root), '.pending-'));
  const id = randomUUID();
  const file = path.join(staging, 'snapshot.sqlite');
  try {
    const db = new DatabaseSync(source, { readOnly: true });
    try {
      db.exec('PRAGMA trusted_schema = OFF');
      await backup(db, file);
    } finally {
      db.close();
    }
    fs.chmodSync(file, 0o600);
    checkIntegrity(file);
    const receipt = { id, source: relative, createdAt: new Date().toISOString(), sha256: await sha256(file), bytes: fs.statSync(file).size };
    assertEnabled(root);
    atomicWriteFile(path.join(staging, 'receipt.json'), JSON.stringify(receipt, null, 2));
    fs.renameSync(staging, path.join(backupRoot(root), id));
    return receipt;
  } finally {
    if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function drillSqliteRestore(root, id) {
  assertEnabled(root);
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) {
    throw new Error('Provide a valid Bit SQLite backup ID.');
  }
  const base = backupRoot(root);
  const recorded = path.join(base, id);
  const receipt = JSON.parse(fs.readFileSync(path.join(recorded, 'receipt.json'), 'utf8'));
  if (receipt.id !== id) throw new Error('SQLite backup receipt does not match its ID.');
  const staging = fs.mkdtempSync(path.join(base, '.drill-'));
  try {
    const restored = path.join(staging, 'restored.sqlite');
    fs.copyFileSync(path.join(recorded, 'snapshot.sqlite'), restored, fs.constants.COPYFILE_EXCL);
    const digest = await sha256(restored);
    try {
      if (digest !== receipt.sha256) throw new Error('SQLite backup checksum mismatch.');
      checkIntegrity(restored);
    } catch (error) {
      const failure = { id, status: 'FAIL', sha256: digest, verifiedAt: new Date().toISOString() };
      atomicWriteFile(path.join(recorded, 'restore-drill.json'), JSON.stringify(failure, null, 2));
      throw error;
    }
    assertEnabled(root);
    const result = { id, status: 'PASS', sha256: receipt.sha256, verifiedAt: new Date().toISOString() };
    atomicWriteFile(path.join(recorded, 'restore-drill.json'), JSON.stringify(result, null, 2));
    return result;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = { backupSqlite, drillSqliteRestore };
