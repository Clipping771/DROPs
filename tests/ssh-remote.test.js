'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const ssh = require('../src/main/ssh-remote');

test('A3: parseSshTarget and resolveRemotePath reject injection and path traversal', () => {
  const ok = ssh.parseSshTarget('ssh://alice@devbox.local:2222/srv/app');
  assert.equal(ok.user, 'alice');
  assert.equal(ok.host, 'devbox.local');
  assert.equal(ok.port, 2222);
  assert.equal(ok.remotePath, '/srv/app');
  assert.equal(ok.destination, 'alice@devbox.local');

  assert.throws(() => ssh.parseSshTarget('ssh://-oProxyCommand=evil@host/srv'), /Invalid SSH/);
  assert.throws(() => ssh.parseSshTarget('ssh://alice@host;rm/srv'), /Invalid SSH/);
  assert.throws(() => ssh.parseSshTarget('http://host/srv'), /ssh:\/\//);

  assert.equal(ssh.resolveRemotePath('/srv/app', 'src/index.js'), '/srv/app/src/index.js');
  assert.throws(() => ssh.resolveRemotePath('/srv/app', '../../etc/passwd'), /escapes/i);
  assert.throws(() => ssh.resolveRemotePath('/srv/app', '/etc/passwd'), /relative/i);
});

test('A3: SSH remote executes commands, reads/writes files, lists dirs, and checks git using BatchMode ssh-agent', async () => {
  const calls = [];
  const execCmd = async (args, opts = {}) => {
    calls.push({ args, stdin: opts.stdin });
    const cmd = args[args.length - 1];
    if (cmd.includes('cat --')) return { ok: true, code: 0, stdout: 'console.log(1);\n', stderr: '' };
    if (cmd.includes('ls -1A')) return { ok: true, code: 0, stdout: 'package.json\nsrc\n', stderr: '' };
    return { ok: true, code: 0, stdout: '/srv/app\n', stderr: '' };
  };

  const target = 'ssh://alice@devbox.local:2222/srv/app';
  const conn = await ssh.testConnection(target, { execCmd });
  assert.equal(conn.ok, true);
  assert.deepEqual(calls[0].args.slice(0, 7), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-p', '2222', '--']);
  assert.equal(calls[0].args[7], 'alice@devbox.local');

  const content = await ssh.readRemoteFile(target, 'src/index.js', { execCmd });
  assert.equal(content, 'console.log(1);\n');

  await ssh.writeRemoteFile(target, 'src/out.js', 'export const x = 2;\n', { execCmd });
  assert.equal(calls[2].stdin, 'export const x = 2;\n');

  const files = await ssh.listRemoteDir(target, '.', { execCmd });
  assert.deepEqual(files, ['package.json', 'src']);

  const git = await ssh.gitStatusRemote(target, { execCmd });
  assert.equal(git.ok, true);
  assert.match(calls[4].args[8], /git status --porcelain=v1 -b/);
});
