// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const brand = require('./brand');
const run = promisify(execFile);

function contains(root, candidate) {
  const rel = path.relative(root, candidate);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

function privateDirectories() {
  const homeData = ['.ssh', '.aws', '.gnupg', '.docker'].map((name) => path.join(os.homedir(), name));
  return [brand.appDataDir(), brand.homeDir(), ...homeData].map((dir) => {
    try { return fs.realpathSync(dir); } catch { return path.resolve(dir); }
  });
}

function sandboxWorkspace(cwd, dataDirs) {
  if (!cwd) return null;
  const root = fs.realpathSync(cwd);
  if (!fs.statSync(root).isDirectory() || contains(root, os.homedir()) ||
      [...dataDirs, '/proc', '/sys', '/dev', '/run', '/etc', '/sandbox-home'].some((dir) => contains(dir, root) || contains(root, dir))) {
    throw new Error('MCP stdio isolation needs a regular project directory separate from private and system data.');
  }
  return root;
}

function sandboxEnvironment(config) {
  const env = [];
  for (const [key, value] of Object.entries(config.env || {})) {
    if (!/^[a-z_][a-z_0-9]*$/i.test(key) || typeof value !== 'string' || value.includes('\0')) {
      throw new Error('Invalid MCP sandbox environment entry.');
    }
    if (!['HOME', 'PATH', 'TMPDIR'].includes(key)) env.push([key, value]);
  }
  return env;
}

/** Build an isolated Linux stdio launch. */
function sandboxedStdio(config) {
  const command = ['/usr/bin/bwrap', '/bin/bwrap'].find((file) => fs.existsSync(file));
  if (!command) throw new Error('MCP stdio isolation requires Bubblewrap (bwrap).');
  const dataDirs = privateDirectories();
  const runtimes = ['/usr', '/bin', '/lib', '/lib64'].filter((dir) => fs.existsSync(dir));
  if (runtimes.some((dir) => dataDirs.some((data) => contains(fs.realpathSync(dir), data)))) {
    throw new Error('MCP stdio isolation cannot expose DROPs data as a system runtime directory.');
  }
  const args = ['--unshare-all', '--unshare-user', '--unshare-net', '--disable-userns', '--die-with-parent', '--new-session',
    '--clearenv', '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/sandbox-home'];
  for (const dir of runtimes) args.push('--ro-bind', dir, dir);

  const workspace = sandboxWorkspace(config.cwd, dataDirs);
  if (workspace) args.push('--ro-bind', workspace, workspace);
  for (const [key, value] of sandboxEnvironment(config)) args.push('--setenv', key, value);
  args.push('--setenv', 'HOME', '/sandbox-home', '--setenv', 'PATH', '/usr/bin:/bin', '--setenv', 'TMPDIR', '/tmp',
    '--chdir', workspace || '/sandbox-home', '--', config.command, ...(config.args || []));
  return { command, args, cwd: '/', env: { PATH: '/usr/bin:/bin' } };
}

const validSandboxImage = (name) => typeof name === 'string' && name.length <= 180
  && /^[a-z\d][a-z\d._/-]*(?::[A-Za-z\d._-]+)?(?:@sha256:[a-f\d]{64})?$/.test(name) && !/\s/.test(name);

function dockerStdio(config) {
  const workspace = sandboxWorkspace(config.cwd, privateDirectories());
  const image = config.sandboxImage || 'node:22-bookworm';
  if (!validSandboxImage(image)) throw new Error('Invalid MCP Docker image name.');
  const windows = process.platform === 'win32';
  const desktopBinary = path.join(process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files',
    'Docker', 'Docker', 'resources', 'bin', 'docker.exe');
  const command = (windows ? [desktopBinary] : ['/Applications/Docker.app/Contents/Resources/bin/docker', '/usr/bin/docker', '/usr/local/bin/docker'])
    .find((file) => fs.existsSync(file));
  if (!command) throw new Error('MCP stdio isolation requires the local Docker CLI.');
  const mac = path.join(os.homedir(), '.docker', 'run', 'docker.sock');
  const socket = windows ? 'npipe:////./pipe/docker_engine'
    : `unix://${process.platform === 'darwin' && fs.existsSync(mac) ? mac : '/var/run/docker.sock'}`;
  const name = `drops-mcp-${randomUUID()}`;
  const args = ['--host', socket, 'run', '--rm', '--interactive', '--pull=never', '--name', name,
    '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--user=65534:65534', '--pids-limit=128', '--memory=512m', '--tmpfs=/tmp:rw,nosuid,nodev,mode=1777'];
  if (workspace) {
    const bindSource = `"source=${workspace.replace(/"/g, '""')}"`;
    args.push('--mount', `type=bind,${bindSource},target=/workspace,readonly`, '--workdir', '/workspace');
  } else args.push('--workdir', '/tmp');
  const variables = sandboxEnvironment(config);
  let environmentDir;
  if (variables.length) {
    if (variables.some(([, value]) => /[\r\n]/.test(value))) throw new Error('MCP Docker environment values must be single-line.');
    environmentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-mcp-env-'));
    const envFile = path.join(environmentDir, 'env');
    try {
      if (!require('./store').restrictFilePermissions(environmentDir, { isDir: true })) {
        throw new Error('Could not protect the MCP Docker environment file.');
      }
      fs.writeFileSync(envFile, variables.map(([key, value]) => `${key}=${value}\n`).join(''), { mode: 0o600, flag: 'wx' });
      args.push('--env-file', envFile);
    } catch (error) {
      fs.rmSync(environmentDir, { recursive: true, force: true });
      throw error;
    }
  }
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
    args.push('--env', `${key}=`, '--env', `${key.toLowerCase()}=`);
  }
  args.push('--env', 'HOME=/tmp', '--env', 'TMPDIR=/tmp', `--entrypoint=${config.command}`, '--', image, ...(config.args || []));
  const env = require('./shell').scrubEnv();
  for (const key of Object.keys(env)) if (/^DOCKER_(?:HOST|CONTEXT|TLS|TLS_VERIFY|CERT_PATH)$/i.test(key)) delete env[key];
  const clearEnvironment = () => {
    if (environmentDir) fs.rmSync(environmentDir, { recursive: true, force: true });
    environmentDir = null;
  };
  const cleanup = async () => {
    try { clearEnvironment(); } finally {
      await run(command, ['--host', socket, 'rm', '-f', name], { env, timeout: 8000, windowsHide: true }).catch(() => undefined);
    }
  };
  return { launch: { command, args, cwd: path.dirname(command), env }, cleanup, clearEnvironment };
}

module.exports = { sandboxedStdio, dockerStdio, validSandboxImage };
