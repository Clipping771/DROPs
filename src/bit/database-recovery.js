// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { loadConfig } = require('./config');
const { checkKillSwitch } = require('./killswitch');
const { atomicWriteFile } = require('./reliability');
const { withCapturedStdio } = require('./subprocess');

const idFormat = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const dbFormat = /^[A-Za-z0-9_]{1,63}$/;

function requireEnabled(root) {
  const { valid, errors, config } = loadConfig(root);
  if (!valid) throw new Error(errors.join('; '));
  const stop = checkKillSwitch(root, config);
  if (stop.disabled || stop.killed) throw new Error(stop.reason);
}

function target(engine, role) {
  if (engine !== 'postgres' && engine !== 'mysql') throw new Error('Choose postgres or mysql.');
  const prefix = `BIT_${engine.toUpperCase()}_${role}`;
  const database = process.env[`${prefix}_DATABASE`];
  if (!dbFormat.test(database || '') || (role === 'DRILL' && !/^bit_drill_[A-Za-z0-9_]+$/.test(database))) {
    throw new Error(`Set ${prefix}_DATABASE to a valid database name. Drill databases must use the bit_drill_ prefix.`);
  }
  if (role === 'DRILL' && database === process.env[`BIT_${engine.toUpperCase()}_SOURCE_DATABASE`]) {
    throw new Error('Use a separate empty database for the drill.');
  }
  // Service definitions and client option files are provisioned by the operator.
  const env = { ...process.env };
  if (engine === 'postgres') {
    const service = env[`${prefix}_SERVICE`];
    if (!service || !dbFormat.test(service)) throw new Error(`Set ${prefix}_SERVICE to a PostgreSQL service name.`);
    for (const name of Object.keys(env)) {
      if (name.startsWith('PG') && !['PGSERVICEFILE', 'PGPASSFILE'].includes(name)) delete env[name];
    }
    // Passing the service and dbname together prevents a service's default dbname from taking precedence.
    return { database, dbArgs: ['--dbname', `service=${service} dbname=${database}`], env, options: [] };
  }
  const config = env[`${prefix}_OPTIONS_FILE`];
  if (!config || !path.isAbsolute(config) || !fs.statSync(config).isFile()) {
    throw new Error(`Set ${prefix}_OPTIONS_FILE to an absolute MySQL option file path.`);
  }
  delete env.MYSQL_PWD;
  return { database, dbArgs: [`--database=${database}`], env, options: ['--defaults-file=' + config] };
}

function invoke(program, args, config, input = null, output = null) {
  const result = withCapturedStdio((stdio) => spawnSync(program, [...config.options, ...args], {
    env: config.env, windowsHide: true, timeout: 120_000, maxBuffer: 128 * 1024,
    encoding: 'utf8', stdio,
  }), [input ?? 'ignore', output ?? 'pipe', 'ignore']);
  if (result.error || result.status !== 0) throw new Error(`${program} did not complete successfully.`);
  return String(result.stdout ?? '').trim();
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function backupDatabase(root, engine) {
  requireEnabled(root);
  const source = target(engine, 'SOURCE');
  const base = path.join(root, '.bit', 'backups', engine);
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const pending = fs.mkdtempSync(path.join(base, '.pending-'));
  const artifact = path.join(pending, 'snapshot');
  try {
    const fd = fs.openSync(artifact, 'wx', 0o600);
    try {
      if (engine === 'postgres') {
        invoke('pg_dump', [...source.dbArgs, '--no-password', '--format=custom'], source, null, fd);
      } else {
        invoke('mysqldump', ['--single-transaction', '--skip-lock-tables', '--skip-add-drop-table',
          '--set-gtid-purged=OFF', '--no-tablespaces', '--', source.database], source, null, fd);
      }
    } finally { fs.closeSync(fd); }
    if (engine === 'postgres') invoke('pg_restore', ['--list', artifact], source, null, 'ignore');
    const bytes = fs.statSync(artifact).size;
    if (!bytes) throw new Error('Database client produced an empty backup.');
    const receipt = { id: randomUUID(), engine, database: source.database, bytes,
      sha256: await digest(artifact), createdAt: new Date().toISOString() };
    requireEnabled(root);
    atomicWriteFile(path.join(pending, 'receipt.json'), JSON.stringify(receipt, null, 2));
    fs.renameSync(pending, path.join(base, receipt.id));
    return receipt;
  } finally {
    fs.rmSync(pending, { recursive: true, force: true });
  }
}

async function drillDatabase(root, engine, id) {
  requireEnabled(root);
  const drill = target(engine, 'DRILL');
  if (!idFormat.test(id || '')) throw new Error('Provide a valid Bit backup ID.');
  const backup = path.join(root, '.bit', 'backups', engine, id);
  const receipt = JSON.parse(fs.readFileSync(path.join(backup, 'receipt.json'), 'utf8'));
  if (receipt.id !== id || receipt.engine !== engine || receipt.database === drill.database) {
    throw new Error('Backup receipt does not match an independent drill target.');
  }
  const pending = fs.mkdtempSync(path.join(path.dirname(backup), '.drill-'));
  const copy = path.join(pending, 'snapshot');
  const pg = engine === 'postgres';
  const count = () => {
    const result = pg
      ? invoke('psql', [...drill.dbArgs, '-XAt', '--no-password', '-v', 'ON_ERROR_STOP=1', '-c',
        "SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')"], drill)
      : invoke('mysql', [...drill.dbArgs, '--batch', '--skip-column-names', '--execute',
        'SELECT count(*) FROM information_schema.tables WHERE table_schema=DATABASE()'], drill);
    if (!/^\d+$/.test(result)) throw new Error('Could not verify the drill database table count.');
    return Number(result);
  };
  try {
    fs.copyFileSync(path.join(backup, 'snapshot'), copy, fs.constants.COPYFILE_EXCL);
    if (await digest(copy) !== receipt.sha256) throw new Error('Database backup checksum mismatch.');
    if (count() !== 0) throw new Error('The drill database must be empty.');
    requireEnabled(root);
    if (pg) {
      invoke('pg_restore', [...drill.dbArgs, '--no-password', '--single-transaction', '--exit-on-error',
        '--no-owner', '--no-privileges', copy], drill);
    } else {
      const input = fs.openSync(copy, 'r');
      try { invoke('mysql', [...drill.dbArgs, '--binary-mode'], drill, input); } finally { fs.closeSync(input); }
    }
    const tables = count();
    if (!tables) throw new Error('The restore produced no relational tables to verify.');
    const result = { id, engine, status: 'PASS', restoredTables: tables, sha256: receipt.sha256, verifiedAt: new Date().toISOString() };
    atomicWriteFile(path.join(backup, 'restore-drill.json'), JSON.stringify(result, null, 2));
    return result;
  } finally {
    fs.rmSync(pending, { recursive: true, force: true });
  }
}

module.exports = { backupDatabase, drillDatabase };
