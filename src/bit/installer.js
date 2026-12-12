// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { detectVerifyProfile } = require('./verifier');

const BIT_SRC_DIR = __dirname;
const DROPS_CLI_PATH = path.resolve(__dirname, '..', 'cli.js');

function bundledCliConfig() {
  const { bundledArchive } = require('./drops-adapter');
  if (process.env.PORTABLE_EXECUTABLE_DIR || !process.versions.electron ||
      !bundledArchive(DROPS_CLI_PATH, process.execPath)) return null;
  return { cliPath: DROPS_CLI_PATH, cliRuntime: process.execPath };
}

function checkInstallPath(root, file, directory = false) {
  const segments = path.relative(root, file).split(path.sep);
  let current = root;
  for (const [index, part] of segments.entries()) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    const expectDir = directory || index < segments.length - 1;
    if (expectDir ? !stat.isDirectory() : !stat.isFile()) {
      throw new Error('Bit installation needs a regular ' + (expectDir ? 'directory' : 'file') + ' at ' + path.relative(root, current));
    }
    if (!expectDir && stat.nlink > 1) throw new Error('Bit installation cannot overwrite a hard-linked file: ' + path.relative(root, current));
  }
}

function checkCopyPaths(root, source, destination) {
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const target = path.join(destination, entry.name);
    checkInstallPath(root, target, entry.isDirectory());
    if (entry.isDirectory()) checkCopyPaths(root, path.join(source, entry.name), target);
  }
}

/**
 * Install Bit (src/bit/ + bit.config.json + .gitignore entry) into a DROPs-built host app.
 * Requires explicit user approval (`opts.approved === true`) and never overwrites an existing
 * bit.config.json unless `opts.force === true`.
 * @param {string} targetDir
 * @param {{ approved?: boolean, testCommand?: string, cliPath?: string, logFiles?: string[], force?: boolean, connectBundledCli?: boolean }} [opts]
 * @returns {{ installed: boolean, bitDir: string, configPath: string, createdConfig: boolean }}
 */
function installBitIntoProject(targetDir, opts = {}) {
  if (!opts || opts.approved !== true) {
    throw new Error('Explicit user approval is required before installing Bit.');
  }
  if (!targetDir) throw new Error('targetDir is required');
  const absTarget = fs.realpathSync(targetDir);
  const bitDir = path.join(absTarget, 'src', 'bit');
  const configPath = path.join(absTarget, 'bit.config.json');
  const runtimeLog = path.join(absTarget, '.bit', 'logs', 'runtime.log');
  const gitignorePath = path.join(absTarget, '.gitignore');
  for (const file of [configPath, runtimeLog, gitignorePath, path.join(absTarget, '.bit', 'integrity.json')]) checkInstallPath(absTarget, file);
  const copySource = fs.realpathSync(BIT_SRC_DIR) !== bitDir;
  if (copySource) {
    checkInstallPath(absTarget, bitDir, true);
    checkInstallPath(absTarget, path.join(bitDir, 'package.json'));
    checkCopyPaths(absTarget, BIT_SRC_DIR, bitDir);
  }
  const createdConfig = !fs.existsSync(configPath) || Boolean(opts.force);
  const bundled = bundledCliConfig();
  let baseCfg;
  if (createdConfig) {
    baseCfg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'bit.config.json'), 'utf8'));
    const verifyProfile = detectVerifyProfile(absTarget);
    const detectedTest = verifyProfile.steps.find((s) => s.name === 'test')?.cmd || 'TODO-CONFIRM';
    // Standalone Node cannot execute files inside Electron's application archive.
    const externalCli = !DROPS_CLI_PATH.split(path.sep).includes('app.asar') && fs.existsSync(DROPS_CLI_PATH);
    Object.assign(baseCfg.drops, opts.cliPath ? { cliPath: opts.cliPath }
      : bundled || { cliPath: externalCli ? DROPS_CLI_PATH : 'TODO-CONFIRM' });
    baseCfg.host.testCommand = opts.testCommand || detectedTest;
    baseCfg.host.logFiles = Array.isArray(opts.logFiles) ? opts.logFiles : ['.bit/logs/runtime.log'];
    baseCfg.verify = verifyProfile;
    baseCfg.installedAt = new Date().toISOString();
  } else if (opts.connectBundledCli) {
    if (!bundled) throw new Error('This DROPs installation has no persistent bundled CLI.');
    baseCfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (baseCfg.drops?.cliPath !== 'TODO-CONFIRM' && !baseCfg.drops?.cliRuntime) {
      throw new Error('Bit already uses a separately configured DROPs CLI.');
    }
    Object.assign(baseCfg.drops, bundled);
    const result = require('./config').validateConfig(baseCfg);
    if (!result.valid) throw new Error(result.errors.join('; '));
  }
  if (copySource) {
    fs.mkdirSync(bitDir, { recursive: true });
    fs.cpSync(BIT_SRC_DIR, bitDir, { recursive: true });
    // Ensure CommonJS works even when the host project uses ES modules.
    fs.writeFileSync(path.join(bitDir, 'package.json'), '{\n  "type": "commonjs"\n}\n', 'utf8');
  }
  if (baseCfg) {
    require('./reliability').atomicWriteFile(configPath, JSON.stringify(baseCfg, null, 2) + '\n');
  }
  if (!fs.existsSync(runtimeLog)) {
    fs.mkdirSync(path.dirname(runtimeLog), { recursive: true });
    fs.writeFileSync(runtimeLog, '', 'utf8');
  }
  if (copySource || createdConfig) require('./reliability').snapshotBitIntegrity(absTarget);

  const ignoreEntry = '.bit/';
  if (fs.existsSync(gitignorePath)) {
    const cur = fs.readFileSync(gitignorePath, 'utf8');
    if (!cur.split(/\r?\n/).some((l) => l.trim() === ignoreEntry || l.trim() === '.bit')) {
      fs.appendFileSync(gitignorePath, `${cur.endsWith('\n') ? '' : '\n'}${ignoreEntry}\n`, 'utf8');
    }
  } else {
    fs.writeFileSync(gitignorePath, `${ignoreEntry}\n`, 'utf8');
  }

  return { installed: true, bitDir, configPath, createdConfig };
}

module.exports = { installBitIntoProject, bundledCliConfig, DROPS_CLI_PATH };
