// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { detectVerifyProfile } = require('./verifier');

const BIT_SRC_DIR = __dirname;
const DROPS_CLI_PATH = path.resolve(__dirname, '..', 'cli.js');

/**
 * Install Bit (src/bit/ + bit.config.json + .gitignore entry) into a DROPs-built host app.
 * Requires explicit user approval (`opts.approved === true`) and never overwrites an existing
 * bit.config.json unless `opts.force === true`.
 * @param {string} targetDir
 * @param {{ approved?: boolean, testCommand?: string, cliPath?: string, logFiles?: string[], force?: boolean }} [opts]
 * @returns {{ installed: boolean, bitDir: string, configPath: string, createdConfig: boolean }}
 */
function installBitIntoProject(targetDir, opts = {}) {
  if (!opts || opts.approved !== true) {
    throw new Error('Explicit user approval is required before installing Bit.');
  }
  if (!targetDir) throw new Error('targetDir is required');
  const absTarget = path.resolve(targetDir);
  const bitDir = path.join(absTarget, 'src', 'bit');
  fs.mkdirSync(bitDir, { recursive: true });
  fs.cpSync(BIT_SRC_DIR, bitDir, { recursive: true });
  // Ensure CommonJS works even when the host project has "type": "module" in package.json
  fs.writeFileSync(path.join(bitDir, 'package.json'), '{\n  "type": "commonjs"\n}\n', 'utf8');

  const configPath = path.join(absTarget, 'bit.config.json');
  let createdConfig = false;
  if (!fs.existsSync(configPath) || opts.force) {
    const baseCfg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'bit.config.json'), 'utf8'));
    const verifyProfile = detectVerifyProfile(absTarget);
    const detectedTest = verifyProfile.steps.find((s) => s.name === 'test')?.cmd
      || verifyProfile.steps.find((s) => s.required)?.cmd
      || 'npm test';
    baseCfg.drops.cliPath = opts.cliPath || DROPS_CLI_PATH;
    baseCfg.host.testCommand = opts.testCommand || detectedTest;
    baseCfg.host.logFiles = Array.isArray(opts.logFiles) ? opts.logFiles : ['.bit/logs/runtime.log'];
    baseCfg.verify = verifyProfile;
    baseCfg.installedAt = new Date().toISOString();
    fs.writeFileSync(configPath, JSON.stringify(baseCfg, null, 2) + '\n', 'utf8');
    createdConfig = true;
  }
  const runtimeLog = path.join(absTarget, '.bit', 'logs', 'runtime.log');
  if (!fs.existsSync(runtimeLog)) {
    fs.mkdirSync(path.dirname(runtimeLog), { recursive: true });
    fs.writeFileSync(runtimeLog, '', 'utf8');
  }

  const gitignorePath = path.join(absTarget, '.gitignore');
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

module.exports = { installBitIntoProject, DROPS_CLI_PATH };
