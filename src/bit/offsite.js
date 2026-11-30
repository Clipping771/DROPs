// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { loadConfig } = require('./config');
const { checkKillSwitch } = require('./killswitch');

const exec = promisify(execFile);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function verifySnapshot(folder, engine, id) {
  const manifest = path.join(folder, 'receipt.json');
  const snapshot = path.join(folder, engine === 'sqlite' ? 'snapshot.sqlite' : 'snapshot');
  const file = fs.lstatSync(manifest);
  if (!file.isFile() || file.size > 64 * 1024) throw new Error('Backup receipt is unavailable.');
  const receipt = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const contents = fs.lstatSync(snapshot);
  if (receipt.id !== id || (engine !== 'sqlite' && receipt.engine !== engine)
      || !contents.isFile() || !contents.size || receipt.bytes !== contents.size ||
      !/^[a-f0-9]{64}$/.test(receipt.sha256) || await sha256(snapshot) !== receipt.sha256) {
    throw new Error('Backup snapshot or receipt failed integrity verification.');
  }
  return { manifest, snapshot, receipt };
}

async function awsS3(args) {
  try {
    await exec('aws', ['--no-cli-pager', 's3api', ...args], {
      timeout: 180_000, maxBuffer: 128 * 1024, windowsHide: true,
      env: { ...process.env, AWS_CLI_AUTO_PROMPT: 'off' },
    });
  } catch {
    throw new Error(`AWS S3 ${args[0]} failed. Check the AWS CLI and access to the configured backup bucket.`);
  }
}

async function transferBackup(root, direction, engine, id, run = awsS3) {
  if (!['sqlite', 'postgres', 'mysql'].includes(engine) || typeof id !== 'string' || !uuid.test(id)) {
    throw new Error('Supply a backup engine and a valid backup ID.');
  }
  if (direction !== 'upload' && direction !== 'download') throw new Error('Choose upload or download.');
  const { config, valid, errors } = loadConfig(root);
  if (!valid) throw new Error(errors.join('; '));
  const stop = checkKillSwitch(root, config);
  if (stop.disabled || stop.killed) throw new Error(stop.reason);
  const { bucket, prefix = 'bit-backups' } = config.offsite || {};
  if (!bucket) throw new Error('Configure offsite.bucket before transferring backups.');
  const base = path.join(root, '.bit', 'backups', engine);
  const destination = path.join(base, id);
  const key = (name) => ['--bucket', bucket, '--key', `${prefix}/${engine}/${id}/${name}`];
  if (direction === 'upload') {
    const { manifest, snapshot, receipt } = await verifySnapshot(destination, engine, id);
    const encryption = ['--server-side-encryption', 'AES256', '--if-none-match', '*'];
    const put = async (name, file) => {
      try { await run(['put-object', ...key(name), '--body', file, ...encryption]); }
      catch (error) {
        const retry = fs.mkdtempSync(path.join(base, '.offsite-retry-'));
        const existing = path.join(retry, 'existing');
        try {
          await run(['get-object', ...key(name), existing]);
          if (await sha256(existing) !== await sha256(file)) throw new Error('Off-site key already holds different backup contents.');
        } catch (check) {
          if (check.message.includes('different backup contents')) throw check;
          throw error;
        } finally { fs.rmSync(retry, { recursive: true, force: true }); }
      }
    };
    await put('snapshot', snapshot);
    await put('receipt.json', manifest);
    return { engine, id, status: 'uploaded', sha256: receipt.sha256 };
  }
  if (fs.existsSync(destination)) throw new Error('A local backup with this ID already exists.');
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const pending = fs.mkdtempSync(path.join(base, '.offsite-'));
  try {
    const target = path.join(pending, engine === 'sqlite' ? 'snapshot.sqlite' : 'snapshot');
    await run(['get-object', ...key('receipt.json'), path.join(pending, 'receipt.json')]);
    await run(['get-object', ...key('snapshot'), target]);
    const { receipt } = await verifySnapshot(pending, engine, id);
    if (fs.existsSync(destination)) throw new Error('A local backup with this ID already exists.');
    fs.renameSync(pending, destination);
    return { engine, id, status: 'downloaded', sha256: receipt.sha256 };
  } finally {
    fs.rmSync(pending, { recursive: true, force: true });
  }
}

module.exports = { transferBackup };
