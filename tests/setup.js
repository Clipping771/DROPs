// Loaded before every test file (npm test: node --import ./tests/setup.js --test …).
// Tests never write into the real DROPs data: settings, sessions, tasks, progress notes and crash reports
// go to a throwaway app data folder, and lessons to a throwaway user folder. A test file that sets its own
// APPDATA keeps it. HOME stays real: git and Electron need it.
const fs = require('fs');
const os = require('os');
const path = require('path');

// Everything a test file puts in the temp folder goes into one folder of its own, removed when the file ends.
// Before, each run left hundreds of folders behind and they filled the developer's disk.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-t-'));
for (const name of ['TEMP', 'TMP', 'TMPDIR']) process.env[name] = scratch;
process.on('exit', () => {
  try { process.chdir(os.homedir()); fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* a program still holds a file */ }
});

if (!process.env.DROPS_TEST_REAL_DATA) {
  const tmp = fs.mkdtempSync(path.join(scratch, 'drops-test-data-'));
  process.env.APPDATA = path.join(tmp, 'appdata');
  process.env.DROPS_USER_DIR = path.join(tmp, 'user');
  fs.mkdirSync(process.env.APPDATA, { recursive: true });
  fs.mkdirSync(process.env.DROPS_USER_DIR, { recursive: true });
}

// Tests that drive the agent in Full Auto check other features and pass no osSandbox setting: they run
// commands on the host as before. tests/os-sandbox.test.js turns the OS sandbox on explicitly.
if (!process.env.DROPS_OS_SANDBOX) process.env.DROPS_OS_SANDBOX = 'off';
