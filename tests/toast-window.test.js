'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createToasts } = require('../src/main/toast-window');

/** A card window without Electron: it remembers whether it still stands. */
function desk() {
  const ipcMain = new EventEmitter(), windows = [];
  class BrowserWindow extends EventEmitter {
    constructor() { super(); this.gone = false; this.webContents = Object.assign(new EventEmitter(), { mainFrame: {}, setWindowOpenHandler() {}, send() {} }); windows.push(this); }
    isDestroyed() { return this.gone; }
    destroy() { this.gone = true; this.emit('closed'); }
    async loadFile() {}
  }
  const toasts = createToasts(/** @type {any} */ ({ BrowserWindow, ipcMain, screen: {}, isDark: () => true, getOwner: () => null }));
  return { toasts, windows, act: (...args) => ipcMain.emit('toast:act', { sender: windows.at(-1).webContents }, ...args) };
}

test('a click that opens DROPs takes the other cards away too, also when Windows does not give DROPs the focus', () => {
  const d = desk(), opened = [];
  for (const title of ['One', 'Two', 'Three']) d.toasts.show({ title, body: '', onOpen: () => opened.push(title) });
  d.act(3, 'open');
  assert.deepEqual(opened, ['Three']);
  assert.equal(d.windows[0].isDestroyed(), true, 'no card stays on the screen for work the user is looking at');
});

test('a card that is only closed leaves the others', () => {
  const d = desk();
  for (const title of ['One', 'Two']) d.toasts.show({ title, body: '', onOpen() {} });
  d.act(1, 'close'); assert.equal(d.windows[0].isDestroyed(), false);
  d.act(2, 'close'); assert.equal(d.windows[0].isDestroyed(), true);
});
