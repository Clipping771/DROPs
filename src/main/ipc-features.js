function registerFeatureIpc({ handle, store, getCurrentProject, pickFolder }) {
  // The debugger, SSH and the Chrome bridge have no channel here: no button used them, and a page that got into the window
  // could have run a command on another computer without a question. They get one together with a button and an approval.
  handle('share:withdraw', (id) => require('./share').withdrawShare(id, { dataDir: store.getDataDir() }));
  handle('share:list', () => require('./share').listShares(store.getDataDir()));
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
  handle('voice:speak', (text) => require('./speak').speakAloud(String(text || '').slice(0, 40_000)));
  handle('voice:transcribe', async (payload = {}) => {
    const media = require('./media');
    const buf = Buffer.from(String(payload.base64 || ''), 'base64');
    return media.transcribeAudioBuffer(buf, {
      lang: payload.lang,
      said: Array.isArray(payload.said) ? payload.said.slice(0, 6).map((x) => String(x).slice(0, 600)) : [],
      mimeType: payload.mimeType,
      openaiKey: store.getProviderKey('openai'),
      geminiKey: store.getGeminiKey(),
    });
  });
}

module.exports = { registerFeatureIpc };
