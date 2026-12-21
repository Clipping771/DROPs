function registerFeatureIpc({ handle, store, getCurrentProject }) {
  handle('debug:start', (_ev, opts = {}) => require('./debugger').startDebugSession({ ...(opts || {}), projectDir: getCurrentProject() || opts?.projectDir }));
  handle('debug:breakpoint', (_ev, id, bp) => require('./debugger').setBreakpoint(id, bp));
  handle('debug:step', (_ev, id, action) => require('./debugger').stepDebug(id, action));
  handle('debug:stop', (_ev, id) => require('./debugger').stopDebugSession(id));
  handle('debug:list', () => require('./debugger').listDebugSessions());
  handle('ssh:test', (_ev, target) => require('./ssh-remote').testConnection(target));
  handle('ssh:exec', (_ev, target, command, opts) => require('./ssh-remote').execRemote(target, command, opts));
  handle('ssh:read', (_ev, target, relPath) => require('./ssh-remote').readRemoteFile(target, relPath));
  handle('ssh:write', (_ev, target, relPath, content) => require('./ssh-remote').writeRemoteFile(target, relPath, content));
  handle('ssh:list', (_ev, target, relPath) => require('./ssh-remote').listRemoteDir(target, relPath));
  handle('ssh:gitStatus', (_ev, target) => require('./ssh-remote').gitStatusRemote(target));
  handle('share:publish', (_ev, opts = {}) => require('./share').publishShare({ ...(opts || {}), dataDir: store.getDataDir() }));
  handle('share:withdraw', (_ev, id) => require('./share').withdrawShare(id, { dataDir: store.getDataDir() }));
  handle('share:list', () => require('./share').listShares(store.getDataDir()));
  handle('chrome:start', () => require('./chrome-bridge').defaultBridge.start());
  handle('chrome:stop', () => require('./chrome-bridge').defaultBridge.stop());
  handle('chrome:status', () => require('./chrome-bridge').defaultBridge.status());
  handle('chrome:allowSite', (_ev, origin) => require('./chrome-bridge').defaultBridge.allowSite(origin));
  handle('chrome:revokeSite', (_ev, origin) => require('./chrome-bridge').defaultBridge.revokeSite(origin));
  handle('chrome:action', (_ev, cmd) => require('./chrome-bridge').defaultBridge.sendAction(cmd));
  handle('plugins:list', () => require('./plugins').listPlugins({ dataDir: store.getDataDir() }));
  handle('plugins:inspect', (_ev, sourceDir) => require('./plugins').inspectPlugin(sourceDir));
  handle('plugins:inspectUpdate', (_ev, name) => require('./plugins').inspectPluginUpdate(name, { dataDir: store.getDataDir() }));
  handle('plugins:install', (_ev, sourceDir, opts = {}) => require('./plugins').installPlugin(sourceDir, { dataDir: store.getDataDir(), store, approve: opts?.approve === true, expectedDigest: opts?.expectedDigest }));
  handle('plugins:update', (_ev, name, opts = {}) => require('./plugins').updatePlugin(name, { dataDir: store.getDataDir(), store, approve: opts?.approve === true, expectedDigest: opts?.expectedDigest }));
  handle('plugins:remove', (_ev, name) => require('./plugins').removePlugin(name, { dataDir: store.getDataDir(), store }));
  handle('voice:transcribe', async (_ev, payload = {}) => {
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
