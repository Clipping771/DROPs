// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { atomicWriteFile } = require('../bit/reliability');

const run = promisify(execFile);
const quoteXml = (value) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const systemdArg = (value) => JSON.stringify(value.replace(/[%$]/g, '$&$&'));
const psString = (value) => `'${value.replace(/'/g, "''")}'`;

function scheduleCommand(projectDir, { start = process.execPath, electron = !!process.versions.electron } = {}) {
  const { briefFile } = require('./dream');
  const name = `dev.drops.dream.${path.basename(briefFile(projectDir), '.json')}`;
  const args = [path.resolve(__dirname, '..', 'cli.js'), '--dream', '--project', projectDir];
  const env = Object.fromEntries(Object.entries({
    APPDATA: process.env.APPDATA, DROPS_USER_DIR: require('./brand').env('USER_DIR'),
    PATH: process.env.PATH, ELECTRON_RUN_AS_NODE: electron ? '1' : undefined,
  }).filter(([, value]) => typeof value === 'string'));
  if ([start, ...args, ...Object.values(env)].some((value) => /[\x00-\x1f\x7f]/.test(value))) {
    throw new Error('Dream scheduling needs a command and paths without control characters.');
  }
  return { name, start, args, env };
}

async function updateSchedule(projectDir, action) {
  if (action !== 'enable' && action !== 'disable') throw new Error('Use --dream-schedule enable or disable.');
  const enable = action === 'enable';
  const { name, start, args, env } = scheduleCommand(projectDir);
  const exec = (command, argv) => run(command, argv, { timeout: 15000, windowsHide: true });
  if (process.platform === 'linux') {
    const dir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd', 'user');
    const service = path.join(dir, `${name}.service`);
    const timer = path.join(dir, `${name}.timer`);
    await exec('systemctl', ['--user', 'show-environment']);
    if (enable) {
      const vars = Object.entries(env).map(([key, value]) => `Environment=${JSON.stringify(`${key}=${value}`.replace(/%/g, '%%'))}`);
      atomicWriteFile(service, ['[Unit]', 'Description=DROPs Dream cycle', '[Service]', 'Type=oneshot',
        ...vars, `ExecStart=${[start, ...args].map(systemdArg).join(' ')}`, ''].join('\n'));
      atomicWriteFile(timer, '[Unit]\nDescription=DROPs Dream timer\n[Timer]\nOnCalendar=hourly\nPersistent=true\n[Install]\nWantedBy=timers.target\n');
      await exec('systemctl', ['--user', 'daemon-reload']);
      await exec('systemctl', ['--user', 'enable', '--now', `${name}.timer`]);
    } else if (fs.existsSync(timer) || fs.existsSync(service)) {
      if (fs.existsSync(timer)) await exec('systemctl', ['--user', 'disable', '--now', `${name}.timer`]);
      fs.rmSync(timer, { force: true });
      fs.rmSync(service, { force: true });
      await exec('systemctl', ['--user', 'daemon-reload']);
    }
  } else if (process.platform === 'darwin') {
    const domain = `gui/${process.getuid()}`;
    const job = path.join(os.homedir(), 'Library', 'LaunchAgents', `${name}.plist`);
    if (fs.existsSync(job)) {
      const loaded = await exec('launchctl', ['print', `${domain}/${name}`]).then(() => true, () => false);
      if (loaded) await exec('launchctl', ['bootout', `${domain}/${name}`]);
    }
    if (enable) {
      const argv = [start, ...args].map((value) => `<string>${quoteXml(value)}</string>`);
      const vars = Object.entries(env).map(([key, value]) => `<key>${key}</key><string>${quoteXml(value)}</string>`);
      atomicWriteFile(job, '<?xml version="1.0" encoding="UTF-8"?>\n'
        + `<plist version="1.0"><dict><key>Label</key><string>${name}</string>`
        + `<key>ProgramArguments</key><array>${argv.join('')}</array>`
        + `<key>EnvironmentVariables</key><dict>${vars.join('')}</dict>`
        + '<key>StartInterval</key><integer>3600</integer></dict></plist>\n');
      await exec('launchctl', ['bootstrap', domain, job]);
    } else {
      fs.rmSync(job, { force: true });
    }
  } else if (process.platform === 'win32') {
    const prefix = '$ErrorActionPreference = "Stop"; ';
    const encode = (value) => Buffer.from(value, 'utf16le').toString('base64');
    let script;
    if (enable) {
      const vars = Object.entries(env).map(([key, value]) => `$env:${key} = ${psString(value)}; `).join('');
      const invocation = `${prefix}${vars}& ${[start, ...args].map(psString).join(' ')}; exit $LASTEXITCODE`;
      const argument = '-NoProfile -NonInteractive -EncodedCommand ' + encode(invocation);
      script = `${prefix}$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ${psString(argument)}; `
        + "$trigger = New-ScheduledTaskTrigger -Daily -At '06:00'; "
        + `Register-ScheduledTask -TaskName ${psString(name)} -Action $action -Trigger $trigger -Force | Out-Null`;
    } else {
      script = `${prefix}$task = Get-ScheduledTask -TaskName ${psString(name)} -ErrorAction SilentlyContinue; `
        + 'if ($task) { $task | Unregister-ScheduledTask -Confirm:$false }';
    }
    await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(script)]);
  } else {
    throw new Error(`Dream scheduling is unavailable on ${process.platform}.`);
  }
  return { enabled: enable, projectDir };
}

module.exports = { updateSchedule };
