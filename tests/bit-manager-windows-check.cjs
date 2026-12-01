// This check runs on the Windows verification branch and extends the existing UI fixture.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const file = path.join(__dirname, 'ui.test.js');
const source = fs.readFileSync(file, 'utf8');
const marker = "await dialog.getByRole('button', { name: 'Close Bit Manager' }).click();";
const insertion = `
  const desktop = app.process();
  await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 100); });
  for (let attempt = 0; attempt < 100 && desktop.exitCode === null && desktop.signalCode === null; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(desktop.exitCode !== null || desktop.signalCode !== null, 'DROPs desktop exited');
  app = undefined;
  const heartbeat = JSON.parse(fs.readFileSync(workerFile, 'utf8'));
  let latest;
  for (let attempt = 0; attempt < 35; attempt++) {
    latest = JSON.parse(fs.readFileSync(workerFile, 'utf8'));
    if (latest.heartbeatAt !== heartbeat.heartbeatAt) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.equal(latest.pid, heartbeat.pid);
  assert.notEqual(latest.heartbeatAt, heartbeat.heartbeatAt, 'same worker kept sending heartbeats after DROPs quit');
`;

if (!source.includes(marker)) throw new Error('Bit Manager fixture no longer has its close-dialog step.');

const fixture = new Module(file, module);
fixture.filename = file;
fixture.paths = Module._nodeModulePaths(__dirname);
fixture._compile(source.replace(marker, () => marker + insertion), file);
