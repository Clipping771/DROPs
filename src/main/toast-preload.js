// @ts-check
'use strict';

// Preload for the notification window only (toast-window.js). The main process accepts these calls only from it.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('toast', {
  ready: () => ipcRenderer.send('toast:ready'),
  height: (px) => ipcRenderer.send('toast:height', Number(px)),
  act: (id, action, text) => ipcRenderer.send('toast:act', Number(id), String(action), text == null ? '' : String(text)),
  onEvent: (fn) => ipcRenderer.on('toast:event', (_e, type, data) => fn(type, data)),
});
