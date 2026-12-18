// @ts-check
'use strict';

// The approval prompt main.js shows before an action that runs without per-action prompts (Full Auto,
// executable settings, Bit, git push, ...). It replaces the operating system's message box with a
// window drawn in DROPs' own style, and keeps the same trust boundary:
//   - It is its own BrowserWindow with its own sandboxed preload. The chat page cannot reach its DOM,
//     and nothing it can call answers it.
//   - An answer counts only when it comes from that window's own top frame, carrying the one-time token
//     the main process gave it. Every other sender is ignored.
//   - Closing it, Escape, the owner closing, or any error counts as Cancel. Cancel has focus, so Enter
//     typed ahead never approves, and the action button ignores clicks for a short moment after it
//     appears.

const path = require('path');
const crypto = require('crypto');

const ARM_MS = 350;
const ANSWER = 'approval:answer';
const READ = 'approval:read';

/**
 * @param {{ BrowserWindow: typeof import('electron').BrowserWindow, ipcMain: import('electron').IpcMain,
 *   nativeTheme: import('electron').NativeTheme, getTheme: () => string }} deps
 */
function createApprovalWindows({ BrowserWindow, ipcMain, nativeTheme, getTheme }) {
  /** @type {Map<number, { token: string, payload: object, finish: (r: number) => void, shownAt: number, win: import('electron').BrowserWindow }>} */
  const open = new Map();

  /** The prompt this event may answer, or null when the sender is not a prompt window's top frame. */
  function promptFor(e, token) {
    const entry = open.get(e?.sender?.id);
    if (!entry || entry.win.isDestroyed() || e.sender !== entry.win.webContents) return null;
    if (e.senderFrame && e.senderFrame !== entry.win.webContents.mainFrame) return null;
    if (typeof token !== 'string' || token.length !== entry.token.length
      || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(entry.token))) return null;
    return entry;
  }

  ipcMain.handle(READ, (e, token) => promptFor(e, token)?.payload ?? null);
  ipcMain.on(ANSWER, (e, token, response) => {
    const entry = promptFor(e, token);
    if (!entry) return;
    // A click on the action button in its first moments is treated as an accident, not a choice.
    if (response === 1 && Date.now() - entry.shownAt < ARM_MS) return;
    entry.finish(response === 1 ? 1 : 0);
  });

  /**
   * Shows the prompt over `owner` and resolves to the chosen button's index: 0 is Cancel.
   * @param {import('electron').BrowserWindow} owner
   * @param {{ title?: string, message: string, detail?: string, buttons: string[] }} options
   * @returns {Promise<{ response: number }>}
   */
  // Runs in the approval page (from the main process): waits until the page has filled in its text and its
  // fonts are loaded, then returns the card's height with nothing cut off or scrolled.
  const MEASURE = `new Promise((resolve) => {
    const go = () => document.fonts.ready.then(() => {
      const card = document.querySelector('.card');
      card.style.height = 'auto';
      const h = card.getBoundingClientRect().height + 2;
      card.style.height = '';
      resolve(h);
    });
    if (document.body.classList.contains('ready')) go();
    else new MutationObserver((_, o) => { if (document.body.classList.contains('ready')) { o.disconnect(); go(); } })
      .observe(document.body, { attributes: true });
  })`;

  function show(owner, options) {
    const dark = (() => {
      const t = getTheme();
      return t === 'light' ? false : t === 'dark' ? true : nativeTheme.shouldUseDarkColors;
    })();
    // Size the window to the text as it wraps (the detail box is about 56 characters wide at 12px, the title
    // about 46 at 15px), so a two-line sentence is never cut off behind a scrollbar. Very long details scroll.
    const wrapped = (text, perLine) => String(text || '').split('\n')
      .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / perLine)), 0);
    const detailLines = options.detail ? wrapped(options.detail, 56) : 0;
    const titleLines = wrapped(options.message, 46);
    const height = Math.min(560, 164 + (titleLines - 1) * 21 + detailLines * 19 + (detailLines ? 20 : -10));
    const win = new BrowserWindow({
      parent: owner, modal: true, show: false, frame: false, resizable: false, minimizable: false,
      maximizable: false, fullscreenable: false, skipTaskbar: true, width: 480, height,
      backgroundColor: dark ? '#0b0b0d' : '#ffffff', title: options.title || 'DROPs approval',
      roundedCorners: true, hasShadow: true,
      webPreferences: {
        preload: path.join(__dirname, 'approval-preload.js'), contextIsolation: true, nodeIntegration: false,
        sandbox: true, spellcheck: false, devTools: !require('electron').app.isPackaged,
      },
    });
    win.removeMenu();
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.on('will-attach-webview', (e) => e.preventDefault());

    const token = crypto.randomBytes(24).toString('hex');
    const buttons = Array.isArray(options.buttons) && options.buttons.length >= 2 ? options.buttons : ['Cancel', 'Allow'];
    return new Promise((resolve) => {
      let done = false;
      const id = win.webContents.id;
      const finish = (response) => {
        if (done) return;
        done = true;
        open.delete(id);
        owner?.removeListener?.('closed', onOwnerClosed);
        if (!win.isDestroyed()) win.destroy();
        if (owner && !owner.isDestroyed()) owner.focus();
        resolve({ response });
      };
      const onOwnerClosed = () => finish(0);
      owner?.once?.('closed', onOwnerClosed);
      open.set(id, {
        token, win, finish, shownAt: Infinity,
        payload: { message: String(options.message || ''), detail: String(options.detail || ''), cancel: String(buttons[0]), action: String(buttons[1]), dark },
      });
      win.on('closed', () => finish(0));
      win.webContents.on('render-process-gone', () => finish(0));
      win.once('ready-to-show', async () => {
        // The estimate above is only a start: fonts differ by platform (macOS text runs wider), so measure the
        // filled card once its text and fonts are in and fit the window to it before showing it.
        const natural = await Promise.race([
          win.webContents.executeJavaScript(MEASURE, false).catch(() => 0),
          new Promise((r) => setTimeout(() => r(0), 1500)),
        ]);
        const entry = open.get(id);
        if (!entry || win.isDestroyed()) return;
        if (natural > 0) {
          const h = Math.min(560, Math.max(150, Math.ceil(natural)));
          // macOS can ignore a programmatic resize of a non-resizable window: allow it just for this call.
          win.setResizable(true);
          win.setContentSize(480, h);
          win.setResizable(false);
          // Mark the page once the new size has reached it (tests wait for this; the user never sees the old size).
          await win.webContents.executeJavaScript(`new Promise((r) => { const t = Date.now();
            const check = () => (window.innerHeight >= ${h} - 2 || Date.now() - t > 1000) ? r() : setTimeout(check, 16); check(); })
            .then(() => { document.body.dataset.fitted = '1'; })`, false).catch(() => {});
          if (win.isDestroyed()) return;
        } else if (!win.isDestroyed()) {
          await win.webContents.executeJavaScript(`document.body.dataset.fitted = '1'`, false).catch(() => {});
        }
        entry.shownAt = Date.now();
        win.show();
        win.focus();
      });
      win.loadFile(path.join(__dirname, '..', 'approval', 'approval.html'), { hash: token })
        .catch(() => finish(0));
    });
  }

  return { show, isOpen: () => open.size > 0, ARM_MS };
}

module.exports = { createApprovalWindows };
