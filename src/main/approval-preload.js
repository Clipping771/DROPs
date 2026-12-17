// @ts-check
'use strict';

// Preload for the approval prompt window only (approval-window.js). It exposes two calls that carry the
// window's one-time token; the main process accepts them only from this window's own top frame.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('approval', {
  read: (token) => ipcRenderer.invoke('approval:read', String(token)),
  answer: (token, response) => ipcRenderer.send('approval:answer', String(token), response === 1 ? 1 : 0),
});
