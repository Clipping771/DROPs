function registerFeatureIpc({ handle, store, getCurrentProject, pickFolder }) {
  handle('debug:start', (opts = {}) => {
    const projectDir = getCurrentProject();
    if (!projectDir) throw new Error('Open a project first before starting a debug session.');
    return require('./debugger').startDebugSession({ ...(opts || {}), projectDir });
  });
  handle('debug:breakpoint', (id, bp) => require('./debugger').setBreakpoint(id, bp));
  handle('debug:step', (id, action) => require('./debugger').stepDebug(id, action));
  handle('debug:stop', (id) => require('./debugger').stopDebugSession(id));
  handle('debug:list', () => require('./debugger').listDebugSessions());
  handle('ssh:test', (target) => require('./ssh-remote').testConnection(target));
  handle('ssh:exec', (target, command, opts) => require('./ssh-remote').execRemote(target, command, opts));
  handle('ssh:read', (target, relPath) => require('./ssh-remote').readRemoteFile(target, relPath));
  handle('ssh:write', (target, relPath, content) => require('./ssh-remote').writeRemoteFile(target, relPath, content));
  handle('ssh:list', (target, relPath) => require('./ssh-remote').listRemoteDir(target, relPath));
  handle('ssh:gitStatus', (target) => require('./ssh-remote').gitStatusRemote(target));
  handle('share:publish', (opts = {}) => require('./share').publishShare({ ...(opts || {}), dataDir: store.getDataDir() }));
  handle('share:withdraw', (id) => require('./share').withdrawShare(id, { dataDir: store.getDataDir() }));
  handle('share:list', () => require('./share').listShares(store.getDataDir()));
  handle('chrome:start', () => require('./chrome-bridge').defaultBridge.start());
  handle('chrome:stop', () => require('./chrome-bridge').defaultBridge.stop());
  handle('chrome:status', () => require('./chrome-bridge').defaultBridge.status());
  handle('chrome:allowSite', (origin) => require('./chrome-bridge').defaultBridge.allowSite(origin));
  handle('chrome:revokeSite', (origin) => require('./chrome-bridge').defaultBridge.revokeSite(origin));
  handle('chrome:action', (cmd) => require('./chrome-bridge').defaultBridge.sendAction(cmd));
  // Arguments arrive without the event: main.js checks the sender and leaves it out.
  handle('plugins:pick', async () => {
    const dir = await pickFolder('Choose the folder of the plugin');
    return dir ? require('./plugins').inspectPlugin(dir) : null;
  });
  handle('plugins:list', () => require('./plugins').listPlugins({ dataDir: store.getDataDir() }));
  handle('plugins:inspect', (sourceDir) => require('./plugins').inspectPlugin(sourceDir));
  handle('plugins:inspectUpdate', (name) => require('./plugins').inspectPluginUpdate(name, { dataDir: store.getDataDir() }));
  handle('plugins:install', (sourceDir, opts = {}) => require('./plugins').installPlugin(sourceDir, { dataDir: store.getDataDir(), store, approve: opts?.approve === true, expectedDigest: opts?.expectedDigest }));
  handle('plugins:update', (name, opts = {}) => require('./plugins').updatePlugin(name, { dataDir: store.getDataDir(), store, approve: opts?.approve === true, expectedDigest: opts?.expectedDigest }));
  handle('plugins:remove', (name) => require('./plugins').removePlugin(name, { dataDir: store.getDataDir(), store }));
  handle('voice:transcribe', async (payload = {}) => {
    const media = require('./media');
    const buf = Buffer.from(String(payload.base64 || ''), 'base64');
    return media.transcribeAudioBuffer(buf, {
      lang: payload.lang,
      mimeType: payload.mimeType,
      openaiKey: store.getProviderKey('openai'),
      geminiKey: store.getGeminiKey(),
    });
  });
}

module.exports = { registerFeatureIpc };
