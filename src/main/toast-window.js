// @ts-check
'use strict';

// DROPs' own desktop notifications on Windows: small cards in the corner of the screen, in the app's style, with a
// reply field. (Windows draws its own toasts and lets an app change only the text and the icon.) One window holds
// up to MAX_CARDS cards; it never takes focus by itself and is gone when the last card is.
// The page is its own sandboxed window: it gets plain text to show and can only answer for cards it was given.

const path = require('path');

const MAX_CARDS = 3;
const WIDTH = 396; // the card is 372 wide; the rest is room for its shadow

/**
 * @typedef {{ title: string, body: string, placeholder?: string, stay?: boolean, onOpen: () => void, onReply?: (text: string) => void }} Toast
 * @param {{ BrowserWindow: typeof import('electron').BrowserWindow, ipcMain: import('electron').IpcMain, screen: import('electron').Screen,
 *   isDark: () => boolean, getOwner: () => import('electron').BrowserWindow | null }} deps
 */
function createToasts({ BrowserWindow, ipcMain, screen, isDark, getOwner }) {
  /** @type {import('electron').BrowserWindow | null} */
  let win = null;
  let ready = false;
  let nextId = 1;
  /** @type {Map<number, Toast>} */
  const cards = new Map();

  const fromPage = (e) => !!win && !win.isDestroyed() && e.sender === win.webContents && (!e.senderFrame || e.senderFrame === win.webContents.mainFrame);
  const send = (...args) => { if (win && !win.isDestroyed() && ready) win.webContents.send('toast:event', ...args); };
  const payload = (id, t) => ({ id, title: t.title, body: t.body, placeholder: t.onReply ? t.placeholder || 'Reply' : '', stay: !!t.stay });

  function place(height) {
    if (!win || win.isDestroyed()) return;
    const owner = getOwner();
    const display = owner && !owner.isDestroyed() ? screen.getDisplayMatching(owner.getBounds()) : screen.getPrimaryDisplay();
    const area = display.workArea;
    const h = Math.min(Math.ceil(height), area.height);
    win.setBounds({ x: area.x + area.width - WIDTH - 4, y: area.y + area.height - h - 4, width: WIDTH, height: h });
  }

  function close() {
    cards.clear();
    ready = false;
    const old = win;
    win = null;
    if (old && !old.isDestroyed()) old.destroy();
  }

  function remove(id) {
    cards.delete(id);
    if (!cards.size) close();
  }

  ipcMain.on('toast:ready', (e) => {
    if (!fromPage(e)) return;
    ready = true;
    for (const [id, t] of cards) send('add', payload(id, t));
  });
  ipcMain.on('toast:height', (e, height) => {
    if (!fromPage(e) || !Number.isFinite(height) || height <= 0) return;
    place(height);
    if (win && !win.isVisible()) { win.showInactive(); win.setAlwaysOnTop(true, 'pop-up-menu'); }
  });
  ipcMain.on('toast:act', (e, id, action, text) => {
    if (!fromPage(e)) return;
    const toast = cards.get(id);
    if (!toast) return;
    if (action === 'reply') {
      const reply = typeof text === 'string' ? text.trim().slice(0, 3000) : '';
      if (!reply || !toast.onReply) return;
      cards.set(id, { ...toast, onReply: undefined, onOpen: () => {} }); // one answer per card; the page shows "Sent" and closes it
      toast.onReply(reply);
      return;
    }
    // Opening one is looking at DROPs: waiting for the window's focus left the others lying there when Windows gave none.
    if (action === 'open') { close(); toast.onOpen(); } else remove(id);
  });

  function open() {
    win = new BrowserWindow({
      show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, width: WIDTH, height: 140, title: 'DROPs notification',
      webPreferences: { preload: path.join(__dirname, 'toast-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
    });
    const own = win;
    own.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    own.webContents.on('will-navigate', (e) => e.preventDefault());
    own.webContents.on('will-attach-webview', (e) => e.preventDefault());
    const gone = () => { if (win === own) close(); };
    own.on('closed', gone);
    own.webContents.on('render-process-gone', gone);
    own.loadFile(path.join(__dirname, '..', 'toast', 'toast.html'), { hash: isDark() ? 'dark' : 'light' }).catch(gone);
  }

  return {
    /** @param {Toast} toast */
    show(toast) {
      const id = nextId++;
      cards.set(id, toast);
      if (cards.size > MAX_CARDS) {
        const oldest = cards.keys().next().value;
        cards.delete(oldest);
        send('remove', oldest);
      }
      if (!win || win.isDestroyed()) open();
      else send('add', payload(id, toast));
    },
    /** Closes every card: the user is looking at DROPs now. */
    clear: close,
  };
}

module.exports = { createToasts, MAX_CARDS };
