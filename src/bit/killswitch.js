// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Check kill-switch file and enabled flag before wake or any state transition.
 * @param {string} rootDir
 * @param {{ killSwitchFile?: string, enabled?: boolean }} [config]
 * @returns {{ killed: boolean, disabled: boolean, reason: string|null }}
 */
function checkKillSwitch(rootDir, config = {}) {
  const rel = config.killSwitchFile || '.bit/KILL';
  const killPath = path.isAbsolute(rel) ? rel : path.join(rootDir, rel);
  if (fs.existsSync(killPath)) {
    return { killed: true, disabled: false, reason: `Kill file present at ${rel}` };
  }
  if (config.enabled === false) {
    return { killed: false, disabled: true, reason: 'Config enabled=false' };
  }
  return { killed: false, disabled: false, reason: null };
}

function isKilled(rootDir, config = {}) {
  return checkKillSwitch(rootDir, config).killed;
}

module.exports = { checkKillSwitch, isKilled };
