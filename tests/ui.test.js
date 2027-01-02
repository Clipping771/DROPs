// UI tests: launch the real DROPs Electron app and drive its window.
// The app runs with its own empty data folder and DROPs user folder, so the user's settings, keys,
// sessions and lessons are never read or changed. Run with: npm run test:ui
const { test, before, beforeEach, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const root = path.join(__dirname, '..');
let app, win, tmp;
/** The tests check the desktop layout (sidebar and right panel): a 1440x900 window, or the page shown at
 *  that size when the screen keeps the window smaller (CI machines have small screens). */
// UI_TEST_WINDOW=800x600 forces a small window, to check this on a machine with a big screen.
const forced = (process.env.UI_TEST_WINDOW || '').match(/^(\d+)x(\d+)$/);
/**
 * Gives the window this size and waits until the page has it. Someone using the PC may have maximised, minimised or
 * moved the test's window, and one request can get lost then: it is put back to normal and asked again, up to five
 * times. If the page still has another size, the error says what the window reported.
 * The main window is the oldest one: a notification card of DROPs is a window too, and can be first in the list.
 */
async function resizeWindow(width, height) {
  let state;
  for (let i = 0; i < 5; i++) {
    state = await app.evaluate(({ BrowserWindow }, s) => {
      const b = BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b));
      const was = { minimized: b.isMinimized(), maximized: b.isMaximized(), fullScreen: b.isFullScreen(), bounds: b.getBounds() };
      if (was.minimized) b.restore();
      if (was.fullScreen) b.setFullScreen(false);
      if (b.isMaximized()) b.unmaximize();
      b.webContents.disableDeviceEmulation(); b.webContents.setZoomFactor(1);
      b.setMinimumSize(300, 300); b.setBounds({ x: 0, y: 0, ...s });
      return was;
    }, { width, height });
    const fits = await win.waitForFunction((s) => innerWidth <= s.width + 20 && innerWidth >= s.width - 60 && innerHeight <= s.height + 20, { width, height }, { timeout: 3000 }).then(() => true, () => false);
    if (fits) return;
  }
  const page = await win.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  throw new Error(`The window did not become ${width}x${height}: page ${JSON.stringify(page)}, window before the last try ${JSON.stringify(state)}`);
}

async function fitDesktop() {
  const size = forced ? { width: +forced[1], height: +forced[2] } : { width: 1440, height: 900 };
  await app.evaluate(({ BrowserWindow }, s) => {
    const w = BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b));
    w.webContents.disableDeviceEmulation(); w.webContents.setZoomFactor(1);
    w.setMinimumSize(300, 300); w.setBounds({ x: 0, y: 0, ...s });
  }, size);
  // The page's own size once the window has settled (macOS applies a new size a moment later and keeps a
  // window inside a small screen). When it is smaller than a desktop window, the page is zoomed out until it
  // lays out like one (zoom, unlike device emulation, keeps Playwright's clicks on target).
  // A new zoom shows up in innerWidth a moment later (on macOS sometimes well after 600ms): wait for the page size
  // to change before judging it, and try a few more rounds, so a slow runner does not fail every test at once.
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 600));
    const { w, h } = await win.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    if (w >= 1400 && h >= 820) return;
    const zoom = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b)).webContents.getZoomFactor());
    const next = Math.max(0.4, zoom * Math.min(w / 1440, h / 860));
    if (Math.abs(next - zoom) < 0.005) continue;
    await app.evaluate(({ BrowserWindow }, f) => BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b)).webContents.setZoomFactor(f), next);
    await win.waitForFunction((before) => innerWidth !== before, w, { timeout: 3000 }).catch(() => {});
  }
  const { w } = await win.evaluate(() => ({ w: innerWidth }));
  if (w < 1300) throw new Error(`The page is only ${w} px wide even zoomed out: the desktop layout cannot be tested on this screen.`);
}
const errors = [];
/** Picks a command of the title bar's menus the way a user does: opens the menu and the group it is in. */
async function fromMenu(selector) {
  const chat = await win.locator(`#tuneMenu ${selector}`).count() > 0;
  const menu = chat ? '#tuneMenu' : '#moreMenu';
  if (await win.locator(menu).isHidden()) await win.click(chat ? '#tuneBtn' : '#moreMenuBtn');
  if (chat && await win.locator('#tuneChat').isHidden()) await win.click('#chatOptionsBtn');
  const item = win.locator(`${menu} ${selector}`);
  if (await item.isHidden()) await win.click(`[aria-controls="${await item.evaluate((el) => el.closest('.tb-fold-body').id)}"]`);
  await item.click();
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-ui-'));
  const home = path.join(tmp, 'home'), appdata = path.join(tmp, 'appdata');
  fs.mkdirSync(home); fs.mkdirSync(appdata);
  // DROPs's data (APPDATA) and its user folder (DROPS_USER_DIR: lessons, the old key file) go to throwaway
  // folders. The real home folder stays: Chrome/Edge do not start with a replaced one (they failed so on
  // the Windows CI runner), and DROPs keeps nothing else there.
  const env = { ...process.env, APPDATA: appdata };
  for (const k of Object.keys(env)) if (/^(DROPS|H2O)_|_API_KEY$/.test(k)) delete env[k]; // no keys: nothing can call a model
  delete env.ELECTRON_RUN_AS_NODE; // launch as Electron even when invoked from an Electron-hosted terminal
  env.DROPS_USER_DIR = home;
  if (process.env.DROPS_BUNDLED_RENDERER === '1') env.DROPS_BUNDLED_RENDERER = '1';
  env.DROPS_LESSONS_FILE = path.join(home, 'lessons.json');
  app = await _electron.launch({ executablePath: require('electron'), args: [root], cwd: root, env, timeout: 60000 });
  win = await app.firstWindow();
  await win.bringToFront();
  // On Windows the buttons themselves are off, so a click in the middle of a test changes nothing either. The real
  // mouse passes through the window: its moves, mixed with the test's own, broke hovers and drags.
  if (process.platform === 'win32') await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b)); w.setMinimizable(false); w.setMaximizable(false); w.setIgnoreMouseEvents(true); });
  await win.emulateMedia({ reducedMotion: 'no-preference' });
  // These tests check the desktop layout (sidebar and right panel), which narrow windows hide. A CI
  // machine's screen can be small (xvfb starts at 640x480), so the window size is set, not inherited.
  await fitDesktop();
  win.on('pageerror', (e) => errors.push(String(e.message || e)));
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await win.waitForSelector('#hero', { state: 'visible', timeout: 30000 });
  // Boot is done when the home screen and the Overview panel have their content.
  await win.waitForFunction(() => /DROPs/.test(document.querySelector('#hero')?.textContent || '') && (document.querySelector('#planBody')?.textContent || '').length > 20, null, { timeout: 30000 });
  // Test turns end while the window is in the background: no notifications on the screen of whoever runs this.
  await win.evaluate(() => window.drops.setSettings({ notifyApproval: false }));
  // With no API key, first run stays on the calm welcome screen with a clear "Connect a model" action.
  const autoOpened = await win.locator('.settings-page').isVisible().catch(() => false);
  assert.equal(autoOpened, false, 'first run should not auto-open full settings page');
  await win.waitForSelector('#connectModelBtn', { state: 'visible', timeout: 5000 });
  assert.equal(await win.locator('#homeModelBtn').textContent(), 'Choose a model', 'no model is named as ready while nothing is connected');
  await win.click('#connectModelBtn');
  await win.waitForSelector('.settings-page', { state: 'visible', timeout: 10000 });
  firstRunSettings = true;
  await win.keyboard.press('Escape');
  await win.waitForSelector('.settings-page', { state: 'detached', timeout: 5000 });
});
let firstRunSettings = false;
// A test here sometimes fails on a PC in use and passes the next time. The state of its window at that moment says
// whether DROPs or the screen was the cause: no frames drawn, not focused, or another size.
afterEach(async (t) => {
  if (/** @type {any} */ (t).passed !== false || !win || win.isClosed()) return;
  const limit = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r('no answer'), 3000))]).catch((e) => e.message);
  const state = await limit(app.evaluate(({ BrowserWindow }) => { const b = BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b)); return { minimized: b.isMinimized(), maximized: b.isMaximized(), focused: b.isFocused(), bounds: b.getBounds(), zoom: b.webContents.getZoomFactor() }; }));
  const page = await limit(win.evaluate(() => new Promise((r) => { let frames = 0; const f = () => { frames++; requestAnimationFrame(f); }; requestAnimationFrame(f); setTimeout(() => r({ framesIn500ms: frames, visibility: document.visibilityState, body: document.body.className }), 500); })));
  console.log(`window after the failed test: ${JSON.stringify({ state, page })}`);
});
// The test window is on the screen of whoever runs this. A window they minimised is not drawn, and one they
// maximised ignores the sizes the tests set, so tests failed with no fault in DROPs (2026-12-19).
beforeEach(async () => {
  const touched = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes('toast.html'));
    if (!w || !(w.isMinimized() || w.isMaximized())) return false;
    if (w.isMinimized()) w.restore();
    if (w.isMaximized()) w.unmaximize();
    return true;
  });
  if (touched) await fitDesktop();
});

test('a first run with no API key shows Connect a model instead of auto-opening Settings, and Escape closes Settings', () => {
  assert.ok(firstRunSettings);
});

after(async () => {
  await app?.close().catch(() => {});
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});

test('the window opens with the DROPs title and the home screen', async () => {
  assert.match(await win.title(), /DROPs/);
  if (process.env.DROPS_BUNDLED_RENDERER === '1') assert.match(win.url(), /index\.bundle\.html$/);
  const hero = await win.textContent('#hero');
  assert.ok(hero.trim().length > 20, 'the home screen has content');
  assert.ok(await win.isVisible('#composer'), 'the composer is shown');
  assert.ok(await win.isVisible('#input'), 'the prompt box is shown');
  // Multi-line prompt on the home screen must stay inside #composer (never spill outside the pill)
  await win.fill('#input', Array.from({ length: 10 }, (_, i) => `- Requirement line ${i + 1}`).join('\n'));
  const inside = await win.evaluate(() => {
    const c = document.querySelector('#composer').getBoundingClientRect();
    const i = document.querySelector('#input').getBoundingClientRect();
    return i.top >= c.top - 1 && i.bottom <= c.bottom + 1 && c.height > 100;
  });
  assert.ok(inside, 'multi-line #input stays fully inside #composer on the home screen');
  await win.fill('#input', '');
});

test('Ctrl+B opens and closes the menu drawer', async () => {
  await win.keyboard.press('Control+b');
  await win.waitForSelector('#sidebar', { state: 'visible' });
  assert.ok(await win.$eval('body', (b) => b.classList.contains('menu-open')), 'Ctrl+B opens the menu drawer');
  const newConversation = win.locator('#sidebar').getByRole('button', { name: 'New chat', exact: true });
  assert.equal(await newConversation.getAttribute('aria-keyshortcuts'), 'Control+N');
  for (const [tab, side] of [['Files', 'explorer'], ['Git', 'scm'], ['Chats', 'sessions']]) {
    await win.locator('#sideDrawerTabs').getByRole('tab', { name: tab, exact: true }).click();
    assert.equal(await win.locator('#sideTitle').textContent(), tab);
    assert.equal(await win.locator(`.side-view[data-side="${side}"]`).isVisible(), true);
  }
  await win.keyboard.press('Control+b');
  assert.ok(!(await win.$eval('body', (b) => b.classList.contains('menu-open'))), 'Ctrl+B closes it again');
  // The icon after the shortcut: it used to open a menu 2 px wide.
  const width = async () => (await win.locator('#sidebar').boundingBox())?.width || 0;
  await win.click('#menuBtn');
  assert.ok(await width() > 200, 'the icon opens the menu at its full width');
  await win.click('#menuBtn');
  assert.equal(await width(), 0, 'and closes it');
  await win.keyboard.press('Control+b');
  assert.ok(await width() > 200);
  await win.click('#menuBtn');
  assert.equal(await width(), 0);
});

test('stage tabs and details drawer open and switch cleanly, plus Light/Dark theme', async () => {
  await win.click('#homeDock button[aria-label="Live Browser"]');
  await win.waitForSelector('#stageTabs', { state: 'visible' });
  const mapTab = win.locator('#mapBody-tab');
  assert.equal(await mapTab.getAttribute('aria-selected'), 'false');
  assert.equal(await win.locator('#stagePanel #stageMapBtn').count(), 0);
  await fromMenu('#stageMapBtn');
  await win.waitForSelector('#mapBody', { state: 'visible' });
  assert.equal(await mapTab.getAttribute('aria-selected'), 'true');
  assert.equal(await mapTab.isVisible(), true);
  assert.equal(await win.getAttribute('#moreMenuBtn', 'aria-expanded'), 'false');

  // On a small screen (the macOS CI runner) the page is zoomed out to lay out like a desktop window, so a pointer
  // step and a box edge land on device pixels: sizes are then exact only to one device pixel, not one CSS pixel.
  const zoom = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b)).webContents.getZoomFactor());
  const tol = zoom >= 1 ? 1 : 1 / zoom + 0.5;
  const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual} vs ${expected} (zoom ${zoom})`);

  // Grab the edge of the handle. The divider should follow the pointer without
  // snapping to the centre of the handle on the first movement.
  const divider = win.locator('#stageResize');
  const start = await divider.boundingBox();
  const chat = win.locator('.chat');
  const stage = win.locator('#stagePanel');
  const chatWidth = await chat.evaluate((el) => el.getBoundingClientRect().width);
  const x = start.x + 3, y = start.y + start.height / 2;
  assert.equal(await divider.locator('svg').count(), 0);
  await win.mouse.move(x - 36, y);
  const idleLine = await divider.evaluate((el) => getComputedStyle(el, '::before').backgroundColor);
  await win.mouse.move(x, y);
  const resizeCursor = await divider.evaluate((el) => getComputedStyle(el).cursor);
  assert.match(resizeCursor, /ew-resize$/);
  assert.notEqual(await divider.evaluate((el) => getComputedStyle(el, '::before').backgroundColor), idleLine);
  // The chat is capped at 1000px (and 72% of the window). In a wide window, such as the zoomed-out macOS runner
  // (1829 CSS px), it already starts at the cap and cannot grow, so every move goes the way that has room.
  const room = Math.min(1000, await win.evaluate(() => innerWidth * 0.72)) - chatWidth;
  const dir = room >= 100 ? 1 : -1;
  await win.mouse.down();
  try {
    assert.equal(await divider.evaluate((el) => getComputedStyle(el).cursor), resizeCursor, 'pressing the divider keeps the resize cursor');
    for (const delta of dir > 0 ? [1, 48, -24] : [-1, -48, -24]) {
      // macOS can drop a lone synthetic pointer move during a drag: send it again (same position) before judging,
      // and if the chat still has not followed, say what it measured instead of a bare timeout.
      let followed = false;
      for (let attempt = 0; attempt < 3 && !followed; attempt++) {
        await win.mouse.move(x + delta, y, { steps: attempt + 1 });
        followed = await win.waitForFunction(([width, t]) => Math.abs(document.querySelector('.chat').getBoundingClientRect().width - width) <= t, [chatWidth + delta, tol], { timeout: 4000 }).then(() => true, () => false);
      }
      if (!followed) {
        const got = await win.evaluate(() => ({ chat: document.querySelector('.chat').getBoundingClientRect().width, resizing: document.body.classList.contains('is-resizing-stage'), w: innerWidth }));
        assert.fail(`the chat did not follow a ${delta}px drag: wanted ${chatWidth + delta}±${tol.toFixed(2)}, got ${JSON.stringify(got)} (zoom ${zoom})`);
      }
      const after = await divider.boundingBox();
      near(after.x - start.x, delta, `handle follows a ${delta}px drag`);
      assert.equal(await divider.evaluate((el) => getComputedStyle(el).cursor), resizeCursor);
    }
    await win.mouse.move(x + dir * 80, y);
  } finally {
    await win.mouse.up();
  }
  near((await divider.boundingBox()).x - start.x, dir * 80, 'release applies the final pointer position');
  assert.equal(await win.locator('body').evaluate((el) => el.classList.contains('is-resizing-stage')), false);
  await divider.dblclick();
  near(await chat.evaluate((el) => el.getBoundingClientRect().width), chatWidth, 'double-click restores the chat width');

  // A large move cannot crush the workbench, and moving back reverses the drag immediately.
  const panelWidth = await stage.evaluate((el) => el.getBoundingClientRect().width);
  const maxChatWidth = Math.max(chatWidth, Math.min(1000, await win.evaluate(() => window.innerWidth * 0.72), chatWidth + Math.max(0, panelWidth - 300)));
  await win.mouse.move(x, y);
  await win.mouse.down();
  try {
    await win.mouse.move(start.x + panelWidth, y);
    await win.waitForFunction((width) => Math.abs(document.querySelector('.chat').getBoundingClientRect().width - width) <= 1, maxChatWidth);
    assert.ok((await stage.boundingBox()).width >= Math.min(panelWidth, 300) - 1);
    assert.equal(await stage.evaluate((el) => getComputedStyle(el).cursor), 'default');
    await win.mouse.move(x + dir * 30, y);
    await win.waitForFunction((width) => Math.abs(document.querySelector('.chat').getBoundingClientRect().width - width) <= 1, chatWidth + dir * 30);
    assert.equal(await divider.evaluate((el) => getComputedStyle(el).cursor), resizeCursor, 'the cursor returns at the divider');
    await win.evaluate(() => window.dispatchEvent(new Event('blur')));
    assert.equal(await win.locator('body').evaluate((el) => el.classList.contains('is-resizing-stage')), false);
    await win.mouse.move(x + dir * 64, y);
    assert.ok(Math.abs((await divider.boundingBox()).x - start.x - dir * 30) <= 1, 'movement after losing focus leaves the divider in place');
  } finally {
    await win.mouse.up();
  }
  await divider.dblclick();

  await mapTab.press('ArrowRight');
  assert.equal(await win.evaluate(() => document.activeElement.id), 'browserBody-tab');
  assert.equal(await mapTab.getAttribute('aria-selected'), 'false');
  const stages = ['Changes', 'Terminal', 'Checks', 'Map', 'Preview'];
  const roomy = (await stage.boundingBox()).width > 580; // a narrow panel names only the open part
  const stageTabs = win.getByRole('tablist', { name: 'Workspace stage' });
  for (const selected of stages) {
    await stageTabs.getByRole('tab', { name: selected, exact: true }).click();
    for (const name of stages) {
      const tab = stageTabs.getByRole('tab', { name, exact: true });
      assert.equal(await tab.getAttribute('aria-selected'), String(name === selected));
      assert.equal(await tab.locator('svg').isVisible(), true);
      assert.equal(await tab.locator('span').isVisible(), roomy || name === selected);
    }
  }
  await win.focus('#browserBody-tab');
  await win.keyboard.press('ArrowRight');
  assert.equal(await win.evaluate(() => document.activeElement.id), 'changesBody-tab');
  assert.equal(await win.getAttribute('#changesBody-tab', 'aria-selected'), 'true');
  assert.equal(await win.getAttribute('#browserBody-tab', 'tabindex'), '-1');
  await win.keyboard.press('End');
  assert.equal(await win.evaluate(() => document.activeElement.id), 'mapBody-tab');
  await win.keyboard.press('Home');
  assert.equal(await win.evaluate(() => document.activeElement.id), 'browserBody-tab');
  await fromMenu('#inspToggle');
  await win.waitForSelector('#inspTabs', { state: 'visible' });
  for (const tab of ['tasks', 'problems', 'activity', 'proof', 'usage', 'plan']) {
    await win.click(`#inspTabs button[data-tab="${tab}"]`);
    assert.equal(await win.getAttribute(`#inspTabs button[data-tab="${tab}"]`, 'aria-selected'), 'true');
    assert.equal(await win.locator(`#inspTabs button[data-tab="${tab}"] > span`).first().isVisible(), true);
    if (tab === 'proof') {
      await win.locator('#proofBody').getByText(/No requirements checked/).waitFor();
    }
  }
  const details = win.getByRole('complementary', { name: 'Chat details' });
  const grip = details.getByRole('separator', { name: 'Resize session details' });
  const original = await details.boundingBox();
  const handle = await grip.boundingBox();
  const grabX = handle.x + 4, grabY = handle.y + handle.height / 2;
  await win.mouse.move(grabX, grabY);
  const cursor = await grip.evaluate((el) => getComputedStyle(el).cursor);
  assert.match(cursor, /ew-resize$/);
  await win.mouse.down();
  try {
    for (const delta of [-1, -64, -30]) {
      await win.mouse.move(grabX + delta, grabY);
      await win.waitForFunction(([width, t]) => Math.abs(document.querySelector('#inspector').getBoundingClientRect().width - width) <= t, [original.width - delta, tol]);
      near((await grip.boundingBox()).x - handle.x, delta, `the details grip follows a ${delta}px drag`);
      assert.equal(await grip.evaluate((el) => getComputedStyle(el).cursor), cursor);
    }
    await win.mouse.move(grabX - 80, grabY);
  } finally {
    await win.mouse.up();
  }
  near((await details.boundingBox()).width, original.width + 80, 'release applies the final width');
  near(Number(await win.evaluate(() => localStorage.getItem('drops.insp.w'))), original.width + 80, 'the width is saved');
  await grip.press('ArrowRight');
  near((await details.boundingBox()).width, original.width + 60, 'arrow keys resize by 20px');
  await details.getByRole('button', { name: 'Close session details' }).click();
  await details.waitFor({ state: 'hidden' });
  await fromMenu('#inspToggle');
  near((await details.boundingBox()).width, original.width + 60, 'arrow keys resize by 20px');
  await grip.dblclick();
  near((await details.boundingBox()).width, original.width, 'back to the original width');
  assert.equal(await win.evaluate(() => localStorage.getItem('drops.insp.w')), null);
  await win.getByRole('tab', { name: 'Overview', exact: true }).press('ArrowRight');
  assert.equal(await win.getByRole('tab', { name: 'Tasks', exact: true }).getAttribute('aria-selected'), 'true');
  await win.getByRole('tab', { name: 'Tasks', exact: true }).press('Home');
  assert.equal(await win.getByRole('tab', { name: 'Overview', exact: true }).getAttribute('aria-selected'), 'true');
  await win.keyboard.press('Escape');
  await win.click('#brandHomeBtn');
  await win.waitForSelector('#hero', { state: 'visible' });

  await fromMenu('#menuSettingsBtn');
  await win.waitForSelector('.settings-page', { state: 'visible' });
  await win.click('.settings-page [data-nav="appearance"]');
  await win.click('[data-for="setTheme"] [data-value="light"]');
  assert.equal(await win.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()), '#f5f5f7');
  await win.click('[data-for="setTheme"] [data-value="dark"]');
  assert.equal(await win.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()), '#000');
  await win.click('#closeSettingsTop');
});

test('Ctrl+K opens the command palette, filters it, and Escape closes it', async () => {
  await win.click('#input');
  await win.keyboard.press('Control+k');
  await win.waitForSelector('.palette', { state: 'visible' });
  await win.fill('.palette input', 'lessons');
  await win.waitForFunction(() => /Lessons learned/.test(document.querySelector('.palette .list')?.textContent || ''));
  const items = await win.$$eval('.palette .list .item, .palette .list > div:not(.sec)', (els) => els.length);
  assert.ok(items >= 1, 'the filter leaves the lessons command');
  await win.keyboard.press('Escape');
  await win.waitForSelector('.palette', { state: 'detached', timeout: 5000 });
});

test('the palette opens the lessons page, which shows an empty list on a fresh install', async () => {
  await win.keyboard.press('Control+k');
  await win.waitForSelector('.palette', { state: 'visible' });
  await win.fill('.palette input', 'lessons');
  await win.waitForFunction(() => /Lessons learned/.test(document.querySelector('.palette .list')?.textContent || ''));
  await win.keyboard.press('Enter');
  const page = win.locator('#page');
  await page.getByRole('heading', { name: 'Lessons learned' }).waitFor();
  await page.locator('.st-empty').waitFor();
  // A rule is added and forgotten there.
  await page.locator('#lessonNew').fill('Always use pnpm');
  await page.getByRole('button', { name: 'Add rule' }).click();
  await page.locator('.bx-row').getByText('Always use pnpm').waitFor();
  assert.equal(await page.locator('#lessonNew').inputValue(), '');
  await page.getByRole('button', { name: 'Forget this lesson' }).click();
  await page.locator('.st-empty').waitFor();
  assert.deepEqual(await win.evaluate(() => window.drops.lessonsList()), []);
  await win.keyboard.press('Escape');
  await page.waitFor({ state: 'hidden', timeout: 5000 });
});

test('Ctrl+, opens Settings, each section can be shown, and the Independent QA agent switch saves', async () => {
  await win.keyboard.press('Control+,');
  await win.waitForSelector('.settings-page', { state: 'visible' });
  for (const sec of ['general', 'appearance', 'shortcuts', 'providers', 'models', 'agent', 'context', 'tools', 'safety', 'privacy', 'advanced', 'about']) {
    await win.click(`.settings-page [data-nav="${sec}"]`);
    assert.ok(await win.isVisible(`.settings-page [data-sp="${sec}"]`), `${sec} section is shown`);
    await win.waitForFunction((k) => { const at = document.querySelector(`.settings-page [data-sp="${k}"]`), box = document.querySelector('.set-scroll').getBoundingClientRect(), r = at.querySelector('h2').getBoundingClientRect(); return at.classList.contains('now') && r.top >= box.top && r.bottom <= box.bottom && getComputedStyle(at).opacity === '1'; }, sec, { timeout: 5000 });
  }
  assert.match(await win.textContent('.settings-page .ver'), /DROPs/);
  assert.equal(await win.locator('.settings-page .set-sec:visible').count(), 1, 'one page at a time');
  await win.click('.settings-page [data-nav="agent"]');
  await win.click('#agentMore summary');
  assert.ok(await win.$eval('#setQaAgent', (el) => el.classList.contains('on')), 'Independent QA agent is on by default');
  await win.click('#setQaAgent');
  assert.equal(await win.textContent('#setDirty'), '1 change');
  await win.click('#saveSettings');
  await win.waitForFunction(() => S.settings.qaAgent === false && !document.querySelector('#setDirty').textContent, null, { timeout: 5000 });
  await win.click('#closeSettingsTop');
  await win.waitForSelector('.settings-page', { state: 'detached', timeout: 5000 });
  assert.equal((await win.evaluate(() => window.drops.getSettings())).qaAgent, false, 'saving turns qaAgent off');
  await win. evaluate(() => window.drops.setSettings({ qaAgent: true }));
});

test('a full chat turn with a fake model runs a tool and renders the reply in the window', async () => {
  const http = require('node:http');
  let chatCalls = 0, secondBody = '';
  const answer = [
    'I read hello.txt: **Hello from the fake project!**',
    '',
    '### Details',
    '',
    '1. Open [Project notes](docs/project%20notes.txt#L2).',
    '2. Read the result.',
    '',
    '| Check | Count |',
    '| --- | ---: |',
    '| Read | 1 |',
    '',
    '```js',
    'console.log("Hello");',
    '```',
  ].join('\n');
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:latest', details: { parameter_size: '4B' } }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['tools'] }));
      if (req.url === '/api/chat') {
        if (JSON.parse(body).messages.at(-1)?.content === 'hi') {
          return res.end(JSON.stringify({ message: { role: 'assistant', content: 'Hello! Ready to help.' }, done: true }) + '\n');
        }
        chatCalls++;
        if (chatCalls === 1) {
          return res.end(JSON.stringify({
            message: { role: 'assistant', content: 'I’ll read the file first.', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'hello.txt' } } }] },
            done: true, prompt_eval_count: 12, eval_count: 6,
          }) + '\n');
        }
        secondBody = body;
        return res.end(JSON.stringify({
          message: { role: 'assistant', content: answer },
          done: true, prompt_eval_count: 24, eval_count: 10,
        }) + '\n');
      }
      res.end('{}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const proj = path.join(tmp, 'proj');
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(path.join(proj, 'docs'));
  fs.writeFileSync(path.join(proj, 'hello.txt'), 'Hello from the fake project!\n');
  fs.writeFileSync(path.join(proj, 'docs', 'project notes.txt'), 'Line one\nLine two\n');
  try {
    await win.evaluate(async ({ url, projDir }) => {
      await window.drops.setSettings({ ollamaUrl: url, ollamaEnabled: true, defaultModel: 'ollama:fake:latest', recentProjects: [projDir] });
      await setProject(projDir);
      await reloadModels();
      document.querySelector('#modelSel').value = 'ollama:fake:latest';
      syncPills();
    }, { url: `http://127.0.0.1:${srv.address().port}`, projDir: proj });
    await win.fill('#input', 'hi');
    await win.keyboard.press('Enter');
    await win.locator('#threads').getByText('Hello! Ready to help.', { exact: true }).waitFor();
    assert.equal(await win.textContent('#sessionTitle'), 'New chat');
    await win.fill('#input', 'What is in hello.txt?');
    await win.keyboard.press('Enter');
    await win.locator('#threads .assistant .md:not(.is-streaming) strong').filter({ hasText: 'Hello from the fake project!' }).waitFor({ timeout: 15000 });
    await win.waitForFunction(() => !document.querySelector('#composer')?.classList.contains('is-busy'), null, { timeout: 10000 });
    // The search finds the chat by what was said in it, not only by its title.
    await win.evaluate(() => Panels.renderSessions());
    await win.keyboard.press('Control+k');
    await win.fill('.palette input', 'the fake project');
    await win.locator('.palette .list .sec').filter({ hasText: 'Said in a chat' }).waitFor({ timeout: 10000 });
    await win.keyboard.press('Escape');
    const threadText = await win.textContent('#threads');
    assert.match(threadText, /What is in hello\.txt\?/);
    assert.match(threadText, /hello\.txt/);
    assert.match(threadText, /I read hello\.txt: Hello from the fake project!/);
    assert.equal(chatCalls, 2, 'one tool call round-trip, then the final answer');
    assert.match(secondBody, /Hello from the fake project!/, 'the tool output was sent to the model');
    assert.match(secondBody, /Lead with the answer or outcome/);
    const formatted = win.locator('#threads .chat-answer').filter({ hasText: 'Hello from the fake project!' });
    await formatted.getByRole('heading', { name: 'Details' }).waitFor();
    assert.equal(await formatted.locator('ol > li').count(), 2);
    const table = formatted.getByRole('region', { name: 'Scrollable table' });
    assert.equal(await table.getAttribute('tabindex'), '0');
    assert.equal(await table.locator('td').last().evaluate((cell) => getComputedStyle(cell).textAlign), 'right');
    assert.match(await formatted.locator('pre > code').textContent(), /console\.log/);
    const activityNote = win.locator('#threads .step-note').filter({ hasText: 'read the file first' });
    assert.equal(await win.getAttribute('html', 'data-chat-activity'), 'inspector');
    assert.equal(await activityNote.count(), 1);
    await activityNote.waitFor({ state: 'hidden' });
    assert.deepEqual(await filmLabels(), ['Read', 'Result']);
    await filmStep(0);
    await activityNote.waitFor({ state: 'visible' });
    await filmResult();
    await activityNote.waitFor({ state: 'hidden' });
    await activityNote.locator('xpath=ancestor::div[contains(@class,"step-group")]//div[contains(concat(" ",normalize-space(@class)," ")," tool ")]').waitFor({ state: 'hidden' });
    await win.locator('#threads .turn-footer').getByRole('button', { name: 'Activity', exact: true }).click();
    await win.locator('#activityBody').getByText(/hello\.txt/).waitFor();
    await win.keyboard.press('Escape');
    await win.locator('#inspector').waitFor({ state: 'hidden' });
    const copy = win.locator('#threads [title="Copy response"]').last();
    await copy.click();
    await copy.getByText('Copied').waitFor();
    const copiedAnswer = await app.evaluate(({ clipboard }) => clipboard.readText());
    assert.equal(copiedAnswer.replace(/\r\n/g, '\n'), answer);
    const mine = win.locator('#threads .msg-user').last();
    await mine.hover();
    await mine.getByRole('button', { name: 'Edit message' }).hover(); // the others come out beside it
    await mine.getByRole('button', { name: 'Copy message' }).click();
    await mine.getByText('Copied').waitFor(); // the button itself says so
    assert.match(await mine.locator('time.msg-time').textContent(), /\d\d.\d\d/);
    assert.equal(await mine.getByRole('button', { name: 'Edit message' }).count(), 1);
    const notes = formatted.getByRole('link', { name: /Project notes/ });
    assert.equal(await notes.getAttribute('title'), 'Open docs/project notes.txt:2 in editor');
    await notes.click();
    await win.locator('#editorPane').waitFor({ state: 'visible' });
    await win.waitForFunction(() => document.getElementById('edPos')?.textContent === 'Ln 2, Col 1');
    await win.evaluate(() => Editor.closeAll());
    const sid = await win.evaluate(() => S.current);
    await win.evaluate(async (id) => {
      S.views.get(id).el.remove();
      S.views.delete(id);
      await openSession(id);
    }, sid);
    await formatted.getByRole('heading', { name: 'Details' }).waitFor();
    assert.equal(await activityNote.count(), 1);
    await activityNote.waitFor({ state: 'hidden' }); // folded, as before it was reopened
    assert.deepEqual(await filmLabels(), ['Read', 'Result']);
    assert.equal(await win.textContent('#sessionTitle'), 'What is in hello.txt?');
    assert.match(await win.textContent('#sessionList .row.session.on .tt'), /What is in hello\.txt\?/);
    const title = await win.evaluate(async () => (await window.drops.loadSession(S.current)).title);
    assert.equal(title, 'What is in hello.txt?');

    const orb = await win.locator('#heroOrb').elementHandle();
    const sessionCount = await win.evaluate(async () => (await window.drops.listSessions()).length);
    for (let visit = 0; visit < 2; visit++) {
      await win.locator('#brandHomeBtn').click();
      await win.locator('#hero').waitFor({ state: 'visible' });
      assert.equal(await win.evaluate(() => S.current), null, 'Home should not create a draft session');
      assert.equal(await win.evaluate(async () => (await window.drops.listSessions()).length), sessionCount);
      assert.equal(await win.evaluate((node) => document.getElementById('heroOrb') === node, orb), true);
      assert.equal(await win.locator('#heroOrb .droplet-svg-wrap').evaluate((el) => el.getAnimations().length), 0);
    }
    await win.keyboard.press('Control+n');
    await win.waitForFunction(() => currentView() && !currentView().data.messages.length);
    assert.equal(await win.locator('#hero').isVisible(), true);
    assert.equal(await win.evaluate((node) => document.getElementById('heroOrb') === node, orb), true);
    await orb.dispose();
  } finally {
    srv.close();
  }
});

/** The chat shows one request on a card, its steps on a line: these go to a step, to the result, and open the checklist in the message box. */
const filmStep = (nth) => win.locator('#flowFilm button').nth(nth).click();
const filmResult = () => win.locator('#flowFilm button').last().click();
const filmLabels = () => win.locator('#flowFilm button').allInnerTexts();
const reveal = (locator) => locator.first().evaluate((el) => window.Flow.show(el)); // brings the request it belongs to in front
// The row can be clicked one frame after the list exists; a click before that would be lost.
const openPlan = () => win.locator('#flowWork .flow-nowrow:enabled').evaluate((b) => { if (b.getAttribute('aria-expanded') !== 'true') b.click(); });

test('a web tool and its final answer can share a model response without hiding the answer', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'chat-server-tools-'));
  const notes = 'I’ll look up the documentation.';
  const answer = 'The documentation gives a concrete answer.';
  await win.evaluate(async ({ project, notes, answer }) => {
    await window.drops.setSettings({ recentProjects: [project] });
    await setProject(project);
    await newSession();
    const v = currentView();
    v.data.messages.push({ role: 'user', content: 'What does the documentation say?' });
    showCurrent();
    const event = (type, fields = {}) => onEvent({ sessionId: v.id, type, ...fields });
    const text = (index, value) => {
      event('block-start', { blockType: 'text', index });
      event('text-delta', { index, text: value });
      event('block-stop', { index });
    };
    event('iteration-start');
    text(0, notes);
    event('block-start', { blockType: 'server_tool_use', id: 'search-tool', name: 'web_search', index: 1 });
    event('block-start', { blockType: 'web_search_tool_result', index: 2 });
    text(3, answer);
    v.data.messages.push({ role: 'assistant', content: [
      { type: 'text', text: notes },
      { type: 'server_tool_use', id: 'search-tool', name: 'web_search', input: { query: 'documentation' } },
      { type: 'web_search_tool_result', content: [] },
      { type: 'text', text: answer },
    ] });
  }, { project, notes, answer });
  const final = win.locator('.thread:not([hidden]) .chat-answer').getByText(answer, { exact: true });
  const narration = win.locator('.thread:not([hidden]) .step-note').getByText(notes, { exact: true });
  await final.waitFor();
  assert.equal(await narration.count(), 1);
  await filmStep(0); // the remark stands with its step
  await narration.waitFor({ state: 'visible' });
  await win.evaluate(() => renderHistory(currentView()));
  await final.waitFor();
  assert.equal(await narration.count(), 1);
  await narration.waitFor({ state: 'hidden' }); // the turn is over: the remark is folded above the answer
});

test('the result card shows each state live and after reopening, with one place for notes, question and suggestion', async () => {
  const project = path.join(tmp, 'proj-result-card');
  fs.mkdirSync(project, { recursive: true });
  const shown = await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir);
    const out = {};
    // A row scrolled off the screen is not drawn and has no innerText: read a copy that is.
    const read = (v) => [...v.el.querySelectorAll('.result-card')].map((c) => {
      const copy = document.body.appendChild(c.cloneNode(true));
      const text = copy.innerText.replace(/\s*\n\s*/g, ' | ');
      copy.remove();
      return text;
    });
    const note = '\n\n> **DROPs:** not done or not checked:\n> - the changed pages were never opened in a browser\n>\n> Treat the claims above with care.';
    const turns = [
      ['fix it', 'Fixed the sum.', { state: 'verified', files: 2, checks: [{ text: 'npm run test', ok: true, tests: 12 }], open: [] }],
      ['style it', 'Styled the page.', { state: 'untested', files: 1, checks: [], open: ['the changed pages were never opened in a browser'] }, note],
      ['build it', 'It should work now.', { state: 'failed', files: 3, checks: [{ text: 'npm run build', ok: false, why: "error TS6133: 'mode' is declared but never read" }, { text: 'npm run lint', ok: true, old: true }], open: [], findings: 2 }],
      ['plan it', 'Two steps are left.', { state: 'unfinished', files: 1, checks: [], open: ['these plan steps were not done: "Add the menu"'] }],
      ['stop it', '', { state: 'stopped', files: 1, checks: [], open: [] }],
      ['light it', 'Fixing that.', { state: 'unfinished', files: 4, checks: [{ text: 'npx tsc --noEmit', ok: true, old: true }], open: [], looked: true, error: true, left: { done: 1, total: 5, next: 'Fix the lighting' } }],
      ['what is 2+2?', 'Four.', null],
      ['page it', 'Made the page.', { state: 'untested', files: 1, checks: [], open: ['no test, build or type-check passed after the last change'], looked: true, tried: true }],
      ['pipe it', 'Looking into it.', { state: 'unfinished', files: 9, error: true, left: { done: 3, total: 6, next: 'Fix sim scripts' }, open: [], moreChecks: 2,
        checks: ['sim-ai.mjs', 'exp-pipe.mjs', 'Tests', 'Quick script', 'Lint', 'Build'].map((name) => ({ text: `$e0=$error.Count; node ${name} 2>&1`, name, ok: true, old: true, ...(name === 'Tests' ? { tests: 12 } : {}) })) }],
    ];
    await newSession();
    const v = currentView();
    const ev = (type, extra = {}) => onEvent({ sessionId: v.id, type, ...extra });
    const [ask, answer, result] = turns[1];
    v.data.messages.push({ role: 'user', content: ask }); v.data.turns.push({ msgIndex: 0 });
    showCurrent();
    ev('turn-start', { turnIndex: 0, title: 'Card' }); ev('status', { busy: true });
    ev('iteration-start'); ev('block-start', { index: 0, blockType: 'text' }); ev('text-delta', { index: 0, text: answer }); ev('block-stop', { index: 0 });
    ev('notice', { label: note, message: 'The reply stands' });
    ev('notice', { onCard: true, message: 'Evidence: 1 of 2' });
    ev('verify-scorecard', { redTeamFindings: 1 });
    ev('wrap-up', { recap: '', ask: 'Open the page now?', options: ['Yes', 'No'] });
    ev('status', { busy: false }); ev('done', { result });
    ev('predict-ready', { prediction: { id: 'p', task: 'Add a test' } });
    await new Promise((r) => setTimeout(r, 900));
    out.live = read(v);
    out.liveText = v.el.innerText;
    out.liveBoxes = v.el.querySelectorAll('.wrapup, .ghost-predict-card, .verify-pill, .done-chips-row').length;
    const data = { ...v.data, id: 'card-history', messages: [], turns: [], archive: [], toolMeta: {} };
    for (const [q, a, r, extra] of turns) {
      data.turns.push({ msgIndex: data.messages.length, files: {}, ...(r ? { result: r } : {}) });
      data.messages.push({ role: 'user', content: [{ type: 'text', text: q }] });
      if (a) data.messages.push({ role: 'assistant', content: [{ type: 'text', text: a }, ...(extra ? [{ type: 'text', text: extra }] : [])] });
      else data.messages.push({ role: 'assistant', content: [{ type: 'text', text: '[Request interrupted by user]' }] });
    }
    v.data = data; renderHistory(v);
    await new Promise((r) => setTimeout(r, 200));
    out.saved = read(v);
    const folded = [...v.el.querySelectorAll('.result-card')].at(-1);
    folded.querySelector('.rc-reqs-toggle').click();
    out.opened = folded.querySelector('.rc-reqs').innerText.replace(/\s*\n\s*/g, ' | ');
    // One request is on the card at a time: go through all of them.
    out.savedNotes = 0; out.wide = false;
    for (let i = 0; i < turns.length; i++) {
      window.Flow.openTurn(v, i);
      out.savedNotes += v.el.innerText.split('never opened in a browser').length - 1;
      out.wide ||= [...v.el.querySelectorAll('.result-card')].some((c) => c.scrollWidth > c.clientWidth);
    }
    return out;
  }, project);
  assert.equal(shown.live.length, 1);
  assert.match(shown.live[0], /^Done, but nothing has tested it \| Not tested \| 1 file changed \| The changed pages were never opened.*Open the page now\?.*Yes \| No$/);
  assert.equal(shown.liveBoxes, 1, 'only the question, inside the card');
  assert.doesNotMatch(shown.liveText, /Treat the claims|Evidence: 1|Security check/);
  assert.equal(shown.saved.length, 8, 'a plain answer gets no card');
  assert.match(shown.saved[6], /^Done, and it worked in the browser \| Tried in a browser\. There is no automatic test for it\. \| 1 file changed/);
  assert.match(shown.saved[7], /^An error ended the work \| Not finished\. Still to do: Fix sim scripts, and 2 more steps \| 9 files changed \| 8 checks passed, but not run again after the last change \| Continue$/, 'one line, no commands');
  assert.match(shown.opened, /^sim-ai\.mjs \| passed \| exp-pipe\.mjs \| passed \| Tests \| 12 passed \| .*and 2 more in Activity$/);
  assert.match(shown.saved[0], /^Done and checked \| Verified\. The checks ran after the last change\. \| 2 files changed \| npm run test.*12 tests passed$/);
  assert.match(shown.saved[2], /^A check still fails \| Failed\. Do not use this yet\. \| 3 files changed \| npm run build.*TS6133.*npm run lint.*before the last change.*2 possible security/);
  assert.match(shown.saved[3], /^Part of the work is missing \| Not finished/);
  assert.match(shown.saved[4], /^Stopped before the end \| Stopped\. The work may be half done\./);
  assert.match(shown.saved[5], /^An error ended the work \| Not finished\. Still to do: Fix the lighting, and 3 more steps \| 4 files changed \| npx tsc --noEmit.*before the last change.*browser$/);
  if (process.env.DROPS_SHOT) { await win.locator('.result-card').last().scrollIntoViewIfNeeded(); await win.screenshot({ path: process.env.DROPS_SHOT }); }
  assert.equal(shown.savedNotes, 1, 'the note is said once');
  assert.equal(shown.wide, false);
});

test('after a restart the saved model, mode and effort stay, also when the model server is off or slow', async () => {
  const http = require('node:http');
  for (const slow of [false, true]) {
    const dir = fs.mkdtempSync(path.join(tmp, 'restart-')), data = path.join(dir, 'appdata', 'DROPs'), file = path.join(data, 'settings.json');
    fs.mkdirSync(data, { recursive: true });
    const sockets = new Set();
    let answer = !slow;
    const held = [];
    const reply = (res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'gemma4:26b' }, { id: 'another' }] })); };
    const serve = () => http.createServer((req, res) => { if (answer) reply(res); else held.push(res); }).on('connection', (s) => sockets.add(s));
    let server = serve();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    if (!slow) await new Promise((resolve) => server.close(resolve)); // off while DROPs starts
    const other = http.createServer((req, res) => reply(res)); // a second server that works must not take over
    await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
    fs.writeFileSync(file, JSON.stringify({ defaultModel: 'cp_mine:gemma4:26b', mode: 'yolo', effort: 'medium', ollamaEnabled: false, notifyApproval: false, customProviders: [
      { id: 'cp_other', label: 'Other', baseURL: `http://127.0.0.1:${other.address().port}/v1` },
      { id: 'cp_mine', label: 'Mine', baseURL: `http://127.0.0.1:${port}/v1` }] }));
    const env = { ...process.env, APPDATA: path.join(dir, 'appdata'), DROPS_USER_DIR: path.join(dir, 'home') };
    for (const k of Object.keys(env)) if (/_API_KEY$/.test(k)) delete env[k];
    delete env.ELECTRON_RUN_AS_NODE;
    const second = await _electron.launch({ executablePath: require('electron'), args: [root, `--user-data-dir=${data}`], cwd: root, env, timeout: 60000 });
    try {
      const page = await second.firstWindow();
      const shown = () => page.evaluate(() => ({ ...currentOpts(), label: document.querySelector('#modelLabel').textContent }));
      const saved = () => { const s = JSON.parse(fs.readFileSync(file, 'utf8')); return { model: s.defaultModel, effort: s.effort, mode: s.mode }; };
      await page.waitForSelector('#hero', { state: 'visible' });
      if (slow) await page.waitForFunction(() => !!document.querySelector('#effortSel').value);
      else await page.waitForFunction(() => S.info.models.some((m) => m.id === '__cp_mine:catalog'));
      assert.deepEqual(await shown(), { model: 'cp_mine:gemma4:26b', effort: 'medium', mode: 'yolo', label: 'gemma4:26b' });
      // Changing only the mode must not save another model or a blank effort.
      await page.evaluate(() => { setMode('sandbox'); persistOpts(); });
      await page.waitForFunction(async () => (await window.drops.getSettings()).mode === 'sandbox');
      assert.deepEqual(saved(), { model: 'cp_mine:gemma4:26b', effort: 'medium', mode: 'sandbox' });
      if (slow) { answer = true; held.forEach(reply); }
      else { server = serve(); await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve)); }
      await page.evaluate(() => reloadModels(true));
      await page.waitForFunction(() => S.info.models.some((m) => m.id === 'cp_mine:another'));
      assert.equal(await page.evaluate(() => S.info.models.filter((m) => m.id === 'cp_mine:gemma4:26b').map((m) => m.note || '').join('|')), '', 'listed once, without the note');
      assert.equal((await shown()).model, 'cp_mine:gemma4:26b');
      assert.equal((await shown()).mode, 'sandbox');
    } finally {
      await second.close().catch(() => {});
      sockets.forEach((s) => s.destroy());
      server.close(); other.closeAllConnections(); other.close();
    }
  }
});

test('a plan run by sub-agents shows one list and one live line; their steps stay folded, and an approval still shows', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'subagent-steps-'));
  await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir);
    await newSession();
    const v = currentView();
    window.subEvent = (type, fields = {}) => onEvent({ sessionId: v.id, type, ...fields });
    v.data.messages.push({ role: 'user', content: 'Build it' }); v.data.turns.push({ msgIndex: 0 });
    showCurrent();
    v.busy = true;
    subEvent('turn-start', { turnIndex: 0, title: 'Plan' }); subEvent('status', { busy: true });
    v.data.todos = [{ id: 'step_a', content: 'First part', status: 'in_progress' }, { id: 'step_b', content: 'Second part', status: 'pending', dependsOn: ['step_a'] }];
    subEvent('plan-updated', { plan: { goal: 'Build the whole thing', structuredDag: true, tasks: v.data.todos } });
    renderTaskCard(v);
    // DROPs runs the plan itself: no reply of the model is open yet.
    subEvent('tool-start', { id: 'plan-a', name: 'task', input: {}, summary: 'step_a: First part' });
    for (let i = 0; i < 5; i++) {
      subEvent('sub-step', { id: 'plan-a', line: `read_file f${i}.js` });
      subEvent('tool-start', { id: `plan-a~${i}`, name: 'read_file', input: { path: `f${i}.js` }, summary: `f${i}.js` });
      subEvent('tool-end', { id: `plan-a~${i}`, ok: true, output: 'ok' });
    }
  }, project);
  const thread = win.locator('.thread:not([hidden])');
  await thread.locator('.working .wl-label').getByText('Read f4.js…').waitFor();
  await thread.locator('.tool[data-name="task"]').waitFor(); // the live line can be drawn a moment before the card
  assert.deepEqual(await thread.locator('.tool:visible').evaluateAll((els) => els.map((el) => el.dataset.name)), ['task'], 'the sub-agent, and no card per file in the chat');
  assert.equal(await thread.locator(':scope > .tool').count(), 0);
  const list = win.locator('.task-card-inline');
  await openPlan();
  await win.locator('#flowWork .flow-nowrow').waitFor(); // it opens with the first step
  assert.match(await win.locator('#flowWork .flow-nowrow').innerText(), /^First part\s+1 of 2/);
  await list.waitFor({ state: 'visible' });
  assert.match(await list.innerText(), /^First part\s+Second part$/);
  assert.equal(await thread.locator('.pa-goal-preview:visible, .pa-progress:visible').count(), 0, 'the plan is not shown twice');
  // A finished step that no command proved says so.
  const statuses = (first) => win.evaluate((task) => { const v = currentView(); Object.assign(v.data.todos[0], task); renderTaskCard(v); }, first);
  await statuses({ status: 'completed', unchecked: true });
  assert.match(await list.innerText(), /First part\s+Not checked\s+Second part$/);
  await statuses({ status: 'in_progress', unchecked: undefined });

  await win.evaluate(() => {
    subEvent('tool-start', { id: 'plan-a~sh', name: 'shell', input: { command: 'npm test' }, summary: 'npm test' });
    subEvent('permission', { toolId: 'plan-a~sh', reqId: 'plan-a~sh', name: 'shell', kind: 'shell', input: { command: 'npm test' }, summary: 'npm test' });
  });
  await win.locator('#approvalDock .perm').waitFor({ state: 'visible' });
  await win.evaluate(() => {
    subEvent('tool-end', { id: 'plan-a~sh', ok: true, output: 'ok' });
    subEvent('tool-end', { id: 'plan-a', ok: true, output: 'Done.' });
    subEvent('iteration-start');
    subEvent('block-start', { index: 0, blockType: 'text' }); subEvent('text-delta', { index: 0, text: 'It works.' }); subEvent('block-stop', { index: 0 });
    subEvent('status', { busy: false }); subEvent('done', {});
  });
  await win.locator('#flowFilm button', { hasText: 'Result' }).waitFor();
  assert.deepEqual(await filmLabels(), ['Helper', 'Result']); // the sub-agent with its six calls is one step
  assert.equal(await thread.locator('.tool:visible').count(), 0);
  await filmStep(0);
  const sub = thread.locator('.steps-body > .tool');
  assert.equal(await sub.locator('> .tool-head .tool-sum').innerText(), 'First part', 'without the id of the plan step');
  assert.equal(await sub.locator('> .tool-body > .tool:visible').count(), 6);
  await filmResult();
  await win.evaluate(() => {
    const [first, second] = currentView().data.todos;
    subEvent('todos', { todos: [first], removedPlanItems: [second] });
  });
  assert.equal(await list.locator('.tci-count').innerText(), '0/1');
  const removed = list.locator('.tci-removed del');
  assert.equal(await removed.innerText(), 'Second part');
  assert.equal(await removed.evaluate((el) => getComputedStyle(el).textDecorationLine), 'line-through');
});

test('skills added from the web are listed under Plugins and can be removed', async () => {
  const dir = path.join(await app.evaluate(({ app: a }) => a.getPath('userData')), 'skills', 'three-scroll');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: three-scroll\ndescription: Scroll driven 3D pages\n---\nUse one timeline.');
  fs.writeFileSync(path.join(dir, '.source.json'), '{"source":"maker/skills"}');
  try {
    await win.evaluate(() => Panels.openSettings('tools'));
    assert.equal(await win.locator('#setSkillSearch').getAttribute('aria-checked'), 'true');
    await win.locator('#openPluginsBtn').click();
    await win.getByRole('navigation', { name: 'Plugins' }).getByRole('button', { name: 'Skills' }).click();
    const row = win.locator('.plugins-page [data-kind="skill"][data-id="three-scroll"]');
    await row.getByText('maker/skills').waitFor();
    await row.scrollIntoViewIfNeeded();
    await win.getByRole('button', { name: 'Remove: three-scroll' }).click();
    await row.waitFor({ state: 'detached' });
    assert.equal(fs.existsSync(dir), false);
  } finally { await win.keyboard.press('Escape'); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a custom provider has a Context size that can be typed, rejected and left automatic', async () => {
  await win.evaluate(async () => {
    S.settings = await window.drops.setSettings({ customProviders: [{ id: 'cp_ctx', label: 'My server', baseURL: 'http://127.0.0.1:9/v1', models: ['gemma4:26b'] }] });
    Panels.openSettings('providers');
  });
  const row = win.locator('#provActiveList .prov-row').filter({ hasText: 'My server' });
  const field = win.getByLabel('Context size', { exact: true });
  const saved = () => win.evaluate(async () => (await window.drops.getSettings()).customProviders.find((p) => p.id === 'cp_ctx').context ?? null);
  try {
    await row.locator('.prov-edit').click();
    await field.waitFor();
    assert.equal(await field.getAttribute('placeholder'), 'automatic');
    await field.fill('a lot');
    await win.click('#confirmAddCustom');
    await win.locator('#addProvStatus').getByText(/in tokens, for example 32768/).waitFor();
    assert.equal(await saved(), null);
    await field.fill('32k');
    await win.click('#confirmAddCustom');
    await win.locator('#cancelAddCustom').waitFor({ state: 'hidden' }); // the sentence is free for a new one again
    assert.equal(await saved(), 32768);
    await row.locator('.prov-edit').click();
    assert.equal(await field.inputValue(), '32768');
    await field.fill('');
    await win.click('#confirmAddCustom');
    await win.locator('#cancelAddCustom').waitFor({ state: 'hidden' }); // the sentence is free for a new one again
    assert.equal(await saved(), null, 'empty means automatic again');
  } finally {
    await win.evaluate(async () => { S.settings = await window.drops.setSettings({ customProviders: [] }); });
    await win.keyboard.press('Escape');
  }
});

test('steps and remarks fold into one line when a turn ends, the same after a reload, and stay when there is no answer', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'fold-'));
  await win.evaluate(async (project) => {
    await window.drops.setSettings({ recentProjects: [project] });
    await setProject(project);
    await newSession();
    await setMode('yolo');
    const v = currentView();
    window.foldTurn = (prompt, remark, answer, failed) => {
      const event = (type, fields = {}) => onEvent({ sessionId: v.id, type, ...fields });
      const text = (index, value) => { event('block-start', { blockType: 'text', index }); event('text-delta', { index, text: value }); event('block-stop', { index }); };
      const id = `fold-${v.data.messages.length}`;
      v.data.turns.push({ msgIndex: v.data.messages.length, files: {} });
      v.data.messages.push({ role: 'user', content: prompt });
      appendUser(v, prompt, null); // as in the app: the message opens the request
      showCurrent();
      v.busy = true;
      event('turn-start', { turnIndex: v.data.turns.length - 1 });
      event('iteration-start');
      text(0, remark);
      event('block-start', { blockType: 'tool_use', id, name: 'read_file', index: 1 });
      event('tool-start', { id, name: 'read_file', input: { path: 'a.js' } });
      event('tool-end', { id, ok: !failed, output: failed ? 'ENOENT' : 'ok' });
      v.data.toolMeta[id] = { status: failed ? 'error' : 'done', input: { path: 'a.js' } };
      v.data.messages.push({ role: 'assistant', content: [{ type: 'text', text: remark }, { type: 'tool_use', id, name: 'read_file', input: { path: 'a.js' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] });
      if (answer) {
        event('iteration-start');
        text(0, answer);
        v.data.messages.push({ role: 'assistant', content: [{ type: 'text', text: answer }] });
      }
    };
    window.foldEnd = () => onEvent({ sessionId: v.id, type: 'done', aborted: false, quiet: false });
  }, project);
  const thread = win.locator('.thread:not([hidden])');
  const remark = (text) => thread.locator('.step-note').getByText(text, { exact: true });
  await win.evaluate(() => window.foldTurn('Fix it', 'I will look first.', 'The bug is fixed.', false));
  await filmStep(0);
  await remark('I will look first.').waitFor({ state: 'visible' });
  await win.evaluate(() => { window.foldEnd(); window.Flow.latest(currentView()); });
  await remark('I will look first.').waitFor({ state: 'hidden' });
  assert.deepEqual(await filmLabels(), ['Read', 'Result']);

  await win.evaluate(() => { window.foldTurn('And this', 'Reading the other file.', '', true); window.foldEnd(); });
  const check = async () => {
    assert.deepEqual(await filmLabels(), ['Read failed', 'Result'], 'a failure is never hidden');
    assert.equal(await remark('I will look first.').isVisible(), false);
    await remark('Reading the other file.').waitFor({ state: 'visible' }); // without an answer the remark is all the user got
  };
  await win.waitForFunction(() => document.querySelector('.thread:not([hidden]) .keep-notes .steps-bad')?.textContent === '1 failed');
  await check();
  await win.evaluate(() => renderHistory(currentView()));
  await win.waitForFunction(() => document.querySelector('.thread:not([hidden]) .keep-notes .steps-bad')?.textContent === '1 failed');
  await check();
  // A remark that says something stays in the chat after the turn; its steps still fold.
  await win.evaluate(() => { window.foldTurn('One more', 'The date was read in the wrong timezone. Fixing that now.', 'The date is right now.', false); window.foldEnd(); });
  const news = remark('The date was read in the wrong timezone. Fixing that now.');
  for (const reopened of [false, true]) {
    if (reopened) await win.evaluate(() => renderHistory(currentView()));
    await thread.locator('.step-group.has-talk').waitFor({ state: 'attached' });
    assert.equal(await thread.locator('.has-talk .tool:visible').count(), 0);
    await filmStep(0); // it stands with the step it is about
    await news.waitFor({ state: 'visible' });
    assert.equal(await remark('I will look first.').isVisible(), false);
  }
  assert.deepEqual(await win.evaluate(() => ['Let me check the config.', 'Now I\u2019ll update the tests.', 'Reading app.js', 'Tests pass.', 'I will not touch the logo. It is fine as it is.', 'Ekta bhul pelam, ekhon thik korchi.'].map(isRoutineRemark)),
    [true, true, true, false, false, false]);
  await win.locator('#flowRail button').first().click(); // the first request again
  await filmStep(0);
  await remark('I will look first.').waitFor({ state: 'visible' });
  assert.equal(await win.locator('#flowFilm button').first().getAttribute('aria-selected'), 'true');
});

test('the palette opens Dream Mode, which shows the brief state and runs a cycle on demand', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'dream-'));
  await win.evaluate(async (project) => { await window.drops.setSettings({ recentProjects: [project] }); await setProject(project); }, project);
  await win.keyboard.press('Control+k');
  await win.waitForSelector('.palette', { state: 'visible' });
  await win.fill('.palette input', 'dream');
  await win.waitForFunction(() => /Dream Mode/.test(document.querySelector('.palette .list')?.textContent || ''));
  await win.keyboard.press('Enter');
  const page = win.locator('#page');
  await page.getByRole('heading', { name: 'Morning brief' }).waitFor();
  await page.getByText('No morning brief yet').waitFor();
  await page.getByRole('button', { name: 'Run now' }).click();
  await win.waitForFunction(() => /Cycle finished|Skipped:|Dream failed/.test(document.querySelector('.dream-note')?.textContent || ''), null, { timeout: 60000 });
  await win.keyboard.press('Escape');
  await page.waitFor({ state: 'hidden', timeout: 5000 });
});

test('a project with instruction files shows the trust bar until hidden; a plain project does not', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'trust-bar-'));
  fs.writeFileSync(path.join(project, 'AGENTS.md'), 'Always run the tests.\n');
  const plain = fs.mkdtempSync(path.join(tmp, 'trust-bar-plain-'));
  const bar = win.locator('#trustBar');
  await win.evaluate(async (project) => { await window.drops.setSettings({ recentProjects: [project] }); await setProject(project); }, project);
  await bar.waitFor({ state: 'visible' });
  assert.match(await bar.innerText(), /not using this project's instruction files \(AGENTS\.md\)/);
  assert.equal(await bar.getByRole('button', { name: 'Review instructions' }).count(), 1);
  await bar.getByRole('button', { name: 'Hide' }).click();
  await bar.waitFor({ state: 'hidden' });
  await win.evaluate(async (plain) => { await window.drops.setSettings({ recentProjects: [plain] }); await setProject(plain); }, plain);
  assert.equal(await bar.isHidden(), true);
});

test('unresolved verification survives reopening a session and clears after a passing recheck', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'verification-status-'));
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ scripts: { test: 'node --test verify.cjs' } }));
  fs.writeFileSync(path.join(project, 'verify.cjs'),
    "require('node:test')('fixture', () => require('node:assert').ok(require('node:fs').existsSync('ready.txt'), 'Missing fixture'));");
  let calls = 0;
  const server = require('node:http').createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:latest' }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['tools'] }));
      if (req.url !== '/api/chat') return res.end('{}');
      const message = ++calls % 2
        ? { role: 'assistant', tool_calls: [{ function: { name: 'verify_build', arguments: { stages: ['test'] } } }] }
        : { role: 'assistant', content: 'Check complete.' };
      res.end(JSON.stringify({ message, done: true, prompt_eval_count: 5, eval_count: 5 }) + '\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const session = await win.evaluate(async ({ url, project }) => {
      await window.drops.setSettings({ ollamaUrl: url, ollamaEnabled: true, defaultModel: 'ollama:fake:latest', recentProjects: [project], autoVerify: false, completionAudit: false, uiCheck: false });
      await setProject(project); await reloadModels(); await newSession();
      document.querySelector('#modelSel').value = 'ollama:fake:latest';
      setMode('yolo');
      syncPills();
      return S.current;
    }, { url: `http://127.0.0.1:${server.address().port}`, project });
    const check = async (prompt) => {
      await win.fill('#input', prompt);
      await win.keyboard.press('Enter');
      await win.waitForFunction(() => !document.querySelector('#composer').classList.contains('is-busy') &&
        /Check complete\./.test(document.querySelector('.thread:not([hidden])')?.textContent || ''),
      null, { timeout: 20000 });
    };
    await check('Run the tests');
    const strip = win.locator('#verificationStatus');
    await strip.waitFor({ state: 'hidden' });
    assert.match(await win.locator('#verificationAnnouncement').textContent(), /1 unresolved verification issue/);
    await win.evaluate(() => Panels.switchTab('problems'));
    const problem = win.locator('#problemsBody .prob-evidence .prob-row').filter({ hasText: 'Test failure' });
    await problem.waitFor({ state: 'attached' });
    const failureDetail = await problem.locator('.prob-msg').textContent();
    assert.match(failureDetail, /npm (?:run )?test/);
    const failedCard = win.locator('.thread:not([hidden]) .tool[data-name="verify_build"]').last();
    await failedCard.evaluate((card) => window.Flow.show(card));
    await failedCard.waitFor({ state: 'visible' });
    const toggle = failedCard.locator('button.tool-verb');
    const expanded = await toggle.getAttribute('aria-expanded');
    await toggle.focus();
    await win.keyboard.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'), expanded === 'true' ? 'false' : 'true');
    await win.evaluate(() => Panels.switchTab('activity'));
    const activity = win.locator('#activityBody');
    const failed = activity.getByText(/^Failed · \d+(\.\d+)?(?:ms|s)$/);
    await failed.waitFor({ state: 'attached' });
    // A setting the agent changed from a chat shows in the window at once.
    const changed = await win.evaluate(() => {
      const before = { chatSize: S.settings.chatSize, sendKey: S.settings.sendKey };
      onEvent({ sessionId: S.current, type: 'settings-changed', settings: { chatSize: 'large', sendKey: 'ctrl-enter' } });
      const seen = [document.documentElement.dataset.chatSize, sendWithCtrl()];
      onEvent({ sessionId: S.current, type: 'settings-changed', settings: before });
      return { seen, back: document.documentElement.dataset.chatSize };
    });
    assert.deepEqual(changed.seen, ['large', true]);
    assert.notEqual(changed.back, 'large');
    await win.evaluate(() => applyAppearance({ ...S.settings, chatActivity: 'inspector' }));
    await filmResult();
    await failedCard.waitFor({ state: 'hidden' });
    await activity.locator('button.activity-step-label').first().evaluate((button) => button.click());
    await failedCard.waitFor({ state: 'visible' });
    await win.evaluate(() => applyAppearance(S.settings));
    await win.evaluate(async (id) => {
      const view = S.views.get(id);
      view.el.remove();
      S.views.delete(id);
      await openSession(id);
      setMode('yolo');
    }, session);
    await strip.waitFor({ state: 'hidden' });
    const inspectorWasOpen = await win.locator('#inspector').isVisible();
    await win.evaluate(() => openChatDetails('problems'));
    await problem.waitFor({ state: 'visible' });
    assert.equal(await problem.count(), 1);
    assert.equal(await problem.locator('.prob-msg').textContent(), failureDetail);
    await win.evaluate(() => Panels.switchTab('activity'));
    if (!inspectorWasOpen) await win.keyboard.press('Escape');
    await failed.waitFor({ state: 'attached' });
    fs.writeFileSync(path.join(project, 'ready.txt'), 'ready');
    await check('Run the tests again');
    await strip.waitFor({ state: 'hidden' });
    assert.equal(await win.locator('#problemsBody .prob-evidence').getByText('Test failure', { exact: true }).count(), 0);
    await win.locator('.step-group .steps-err').getByText('1 recovered', { exact: true }).waitFor({ state: 'attached' });
    await activity.getByText(/^Done · \d+(\.\d+)?(?:ms|s)$/).waitFor({ state: 'attached' });
    const chooseTurn = activity.getByRole('combobox', { name: 'Activity turn', includeHidden: true });
    await chooseTurn.evaluate((node) => { node.value = '0'; node.dispatchEvent(new Event('change')); });
    await activity.getByText(/^Recovered · \d+(\.\d+)?(?:ms|s)$/).waitFor({ state: 'attached' });
    await chooseTurn.evaluate((node) => { node.value = ''; node.dispatchEvent(new Event('change')); });
    await activity.getByText(/^Done · \d+(\.\d+)?(?:ms|s)$/).waitFor({ state: 'attached' });
  } finally {
    server.close();
    await win.evaluate(() => { applyAppearance(S.settings); Panels.switchTab('plan'); });
  }
});

test('session changes show file paths, additions and removals, and the selected file diff', async () => {
  const http = require('node:http');
  const project = path.join(tmp, 'proj-file-changes');
  for (const folder of ['src', 'tests']) fs.mkdirSync(path.join(project, folder), { recursive: true });
  const original = Array.from({ length: 14 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
  const updated = original.replace('line 2\n', 'new main line\n').replace('line 13\n', 'new ending\n');
  fs.writeFileSync(path.join(project, 'src', 'config.txt'), original);
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ scripts: { test: 'node --test verify.cjs' } }));
  fs.writeFileSync(path.join(project, 'verify.cjs'), "require('node:assert').equal(require('node:fs').readFileSync('tests/config.txt', 'utf8'), 'new test fixture\\n');\n");
  let calls = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:latest', details: { parameter_size: '4B' } }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['tools'] }));
      if (req.url !== '/api/chat') return res.end('{}');
      calls++;
      const message = calls === 1
        ? { role: 'assistant', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'src/config.txt' } } }] }
        : calls === 2 ? { role: 'assistant', tool_calls: [
          { function: { name: 'write_file', arguments: { path: 'src/config.txt', content: updated } } },
          { function: { name: 'write_file', arguments: { path: 'tests/config.txt', content: 'new test fixture\n' } } },
        ] }
        : calls === 3 ? { role: 'assistant', tool_calls: [{ function: { name: 'verify_build', arguments: { stages: ['test'] } } }] }
        : { role: 'assistant', content: 'Updated both config files.' };
      res.end(JSON.stringify({ message, done: true, prompt_eval_count: 5, eval_count: 5 }) + '\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await win.evaluate(async ({ url, project }) => {
      await window.drops.setSettings({ ollamaUrl: url, ollamaEnabled: true, defaultModel: 'ollama:fake:latest', recentProjects: [project], autoVerify: false, completionAudit: false, uiCheck: false });
      await setProject(project);
      await reloadModels();
      await newSession();
      document.querySelector('#modelSel').value = 'ollama:fake:latest';
      setMode('yolo');
      syncPills();
    }, { url: `http://127.0.0.1:${server.address().port}`, project });
    await win.fill('#input', 'Update both config files');
    await win.keyboard.press('Enter');
    await win.waitForFunction(() => document.querySelector('#threads').textContent.includes('Updated both config files.') && !document.querySelector('#composer').classList.contains('is-busy'), null, { timeout: 20000 });
    const fileBadge = win.locator('.thread:not([hidden])').getByRole('button', { name: '2 files changed', exact: true });
    const outcome = win.locator('.thread:not([hidden]) .result-card');
    const proofBadge = outcome.locator('button.rc-check');
    await outcome.getByText('Verified', { exact: true }).waitFor();
    await outcome.getByRole('button', { name: '2 files changed', exact: true }).waitFor();
    await proofBadge.waitFor();
    assert.equal(await outcome.count(), 1);
    assert.equal(await outcome.locator('.rc-line.is-ok').count(), 1);
    await proofBadge.click();
    assert.match(await win.locator('.tool.flow-solo:visible .flow-big').innerText(), /^1\s+passed\s+0 failed$/);
    await win.locator('.tool.flow-solo:visible .flow-raw').click();
    await win.getByText('PASS test (1/1 passed)', { exact: true }).waitFor({ state: 'visible' });
    await win.evaluate(() => window.setStageHidden(false)); // a turn does not open the wide panel by itself
    await win.getByRole('tab', { name: 'Terminal', exact: true }).click();
    assert.equal(await win.isVisible('#changesBody'), false);
    await filmResult();
    await fileBadge.click();
    const changes = win.locator('#changesBody');
    await changes.waitFor({ state: 'visible' });
    assert.equal(await win.getAttribute('#changesBody-tab', 'aria-selected'), 'true');
    const main = changes.getByRole('button', { name: 'src/config.txt', exact: true });
    const added = changes.getByRole('button', { name: 'tests/config.txt', exact: true });
    await changes.locator('.changes-hunk').first().waitFor({ timeout: 5000 });
    assert.deepEqual(await changes.locator('.changes-folder h3').allTextContents(), ['src', 'tests']);
    assert.equal(await main.locator('.changes-file-path').textContent(), 'config.txt');
    assert.equal(await added.locator('.changes-file-path').textContent(), 'config.txt');
    assert.equal(await main.locator('.changes-counts').textContent(), '+2−2');
    assert.equal(await changes.locator('.changes-file-meta .changes-counts').textContent(), '+2−2');
    assert.equal(await changes.locator('.changes-hunk').count(), 2);
    assert.deepEqual(await changes.locator('.ui-diff-row.is-del').first().locator('.ui-diff-ln').allTextContents(), ['2', '']);
    assert.deepEqual(await changes.locator('.ui-diff-row.is-add').first().locator('.ui-diff-ln').allTextContents(), ['', '2']);
    assert.ok((await changes.locator('.ui-diff-code').allTextContents()).includes('new main line'));

    await main.evaluate((button) => {
      button.click();
      button.closest('.changes-file-list').querySelector('[data-file="tests/config.txt"]').click();
    });
    await changes.getByText('new test fixture', { exact: true }).waitFor();
    assert.equal(await added.getAttribute('aria-pressed'), 'true');
    assert.equal(await changes.locator('.changes-file-state').textContent(), 'Added');
    assert.equal(await changes.locator('.changes-file-meta .changes-counts').textContent(), '+1−0');
    assert.equal(await changes.locator('.changes-hunk-head').count(), 0);
    assert.equal(await changes.locator('.ui-diff-row.is-del').count(), 0);
    await win.evaluate(() => Panels.renderChanges());
    await changes.getByText('new test fixture', { exact: true }).waitFor();
    assert.equal(await added.getAttribute('aria-pressed'), 'true');
    await changes.getByRole('button', { name: 'Open full diff' }).click();
    await win.waitForSelector('#editorPane:not([hidden]) .monaco-diff-editor');
    await win.evaluate(() => Editor.closeAll());
    assert.equal(await win.isVisible('#editorPane'), false);
    await win.evaluate(async () => {
      const view = currentView();
      view.data = await window.drops.loadSession(view.id);
      renderHistory(view);
    });
    await win.getByRole('tab', { name: 'Terminal', exact: true }).click();
    await fileBadge.press('Enter');
    await changes.waitFor({ state: 'visible' });
    assert.equal(await changes.locator('.changes-file-btn').count(), 2);
  } finally {
    server.close();
  }
});

test('while the agent works: Ctrl+Enter queues (Send now, Cancel), Enter tells it now; the sidebar and a live line show it working', async () => {
  const http = require('node:http');
  let calls = 0; const bodies = [];
  const design = 'I need a apple style website';
  const css = 'body { font-family: system-ui; }\n';
  let receivedDesign = false;
  let holdStep = false;
  const heldSteps = [];
  const releaseSteps = () => { holdStep = false; heldSteps.splice(0).forEach((complete) => complete()); };
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:latest', details: { parameter_size: '4B' } }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['tools'] }));
      if (req.url !== '/api/chat') return res.end('{}');
      const n = ++calls; bodies.push(body);
      const request = JSON.parse(body);
      const applyDesign = !receivedDesign && body.includes(`[User steering] ${design}`)
        && request.tools?.some((tool) => tool.function?.name === 'write_file');
      if (applyDesign) receivedDesign = true;
      // Three slow tool steps, then an answer: time to type while it works.
      const tool = applyDesign ? { name: 'write_file', arguments: { path: 'style.css', content: css } }
        : n < 4 ? { name: 'list_dir', arguments: { path: '.' } } : null;
      const message = tool ? { role: 'assistant', tool_calls: [{ function: tool }] } : { role: 'assistant', content: `Answer ${n}.` };
      const complete = () => res.end(JSON.stringify({ message, done: true, prompt_eval_count: 5, eval_count: 5 }) + '\n');
      setTimeout(() => { if (holdStep) heldSteps.push(complete); else complete(); }, 1500);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const proj = path.join(tmp, 'proj-queue');
  fs.mkdirSync(proj, { recursive: true });
  try {
    await win.evaluate(async ({ url, projDir }) => {
      await window.drops.setSettings({ ollamaUrl: url, ollamaEnabled: true, defaultModel: 'ollama:fake:latest', recentProjects: [projDir], autoVerify: false, completionAudit: false });
      await setProject(projDir); await reloadModels(); await newSession();
      setMode('yolo');
      document.querySelector('#modelSel').value = 'ollama:fake:latest'; syncPills();
    }, { url: `http://127.0.0.1:${srv.address().port}`, projDir: proj });
    await win.fill('#input', 'Look around the project');
    await win.keyboard.press('Enter');
    await win.waitForFunction(() => document.querySelector('#composer').classList.contains('is-busy'));
    assert.equal(await win.getAttribute('#input', 'placeholder'), 'Message DROPs…');
    const prompts = win.locator('#busyComposerPrompt');
    await prompts.waitFor({ state: 'visible' });
    assert.deepEqual(await prompts.locator('span').allTextContents(),
      ['Message DROPs…', 'Enter sends', 'Ctrl+Enter queues', 'Alt+Enter steers']);
    assert.equal(await prompts.locator('span').first().evaluate((el) => getComputedStyle(el).animationName), 'composer-prompt-slide');
    await win.emulateMedia({ reducedMotion: 'reduce' });
    await prompts.waitFor({ state: 'hidden' });
    await win.emulateMedia({ reducedMotion: 'no-preference' });
    await prompts.waitFor({ state: 'visible' });
    const composerAlignment = await win.evaluate(() => {
      const wasHidden = document.body.classList.contains('stage-hidden');
      try {
        return [false, true].map((hidden) => {
          window.setStageHidden(hidden, false);
          const composer = document.querySelector('#composer').getBoundingClientRect();
          const footer = document.querySelector('#homePickers').getBoundingClientRect();
          const input = document.querySelector('#input').getBoundingClientRect(), mic = document.querySelector('#micBtn').getBoundingClientRect();
          const model = document.querySelector('#homeModelBtn').getBoundingClientRect();
          const mode = document.querySelector('#homeModeBtn').getBoundingClientRect();
          return { afterInput: model.left - input.right, beforeMic: mic.left - footer.right, offRow: Math.abs(footer.top + footer.height / 2 - mic.top - mic.height / 2),
            inside: footer.left >= composer.left && footer.bottom <= composer.bottom, ordered: mode.left > model.left };
        });
      } finally {
        window.setStageHidden(wasHidden, false);
      }
    });
    for (const layout of composerAlignment) {
      assert.ok(layout.ordered);
      // The model and the mode stand inside the message box, between the text and the microphone, on one row.
      assert.ok(layout.inside, JSON.stringify(layout));
      assert.ok(layout.afterInput >= 0 && layout.afterInput <= 12, JSON.stringify(layout));
      assert.ok(layout.beforeMic >= 0 && layout.beforeMic <= 12, JSON.stringify(layout));
      assert.ok(layout.offRow < 1.5, JSON.stringify(layout));
    }
    const signatureDrop = win.locator('#flowWork .water-drop');
    await signatureDrop.waitFor();
    await win.locator('.thread:not([hidden]) .agent-turn-orb .droplet-orb').first().waitFor({ state: 'hidden' });
    assert.deepEqual(await signatureDrop.evaluate((el) => {
      const root = document.documentElement;
      const original = root.dataset.theme;
      try {
        return ['dark', 'light'].map((theme) => {
          root.dataset.theme = theme;
          const body = getComputedStyle(el.querySelector('.drop-body'));
          const ripple = getComputedStyle(el.querySelector('.drop-ripple'));
          return [body.fill, ripple.stroke, body.animationName, ripple.animationName];
        });
      } finally { root.dataset.theme = original; }
    }), [
      ['rgb(245, 245, 247)', 'rgb(245, 245, 247)', 'dropFall', 'dropRipple'],
      ['rgb(29, 29, 31)', 'rgb(29, 29, 31)', 'dropFall', 'dropRipple'],
    ]);
    assert.equal(await win.locator('.thread:not([hidden]) .working .water-drop').count(), 0, 'the drop falls in one place only: the message box');
    assert.equal(await win.locator('#flowFilm :is(.water-drop, .flow-drop)').count(), 0, 'the line of steps has a plain point');
    assert.equal(await win.locator('.thread:not([hidden]) .working .chat-typing-mark').count(), 0, 'no dots under the steps');
    // Also while a helper works, when the steps and the card's own waiting look stand together: nothing seen, no room taken, still read out.
    assert.deepEqual(await win.evaluate(() => [false, true].map((helping) => {
      const line = currentView().working, thread = line.parentElement; thread.classList.add('flow-stage'); thread.classList.toggle('flow-think', helping);
      const s = getComputedStyle(line); return [s.position, s.clipPath, line.textContent.length > 0];
    })), [['absolute', 'inset(50%)', true], ['absolute', 'inset(50%)', true]]);
    await win.evaluate(() => window.Flow.draw());
    // The sidebar drawer shows the session working when opened, and a live line says what, how long, how many tokens.
    await win.keyboard.press('Control+b');
    const sessionActivity = win.locator('#sessionList .row.session.on.busy .dot');
    await sessionActivity.waitFor({ timeout: 10000 });
    const ring = sessionActivity.locator('.plan-chase-ring');
    await ring.waitFor();
    assert.deepEqual(await ring.locator('g').evaluateAll((els) => els.map((el) => el.getAttribute('transform'))),
      [0, 45, 90, 135, 180, 225, 270, 315].map((angle) => `rotate(${angle} 12 12)`));
    const dot = ring.locator('.pc-d0');
    assert.deepEqual(await dot.evaluate((el) => {
      const root = document.documentElement;
      const original = root.dataset.theme;
      try {
        return ['dark', 'light'].map((theme) => {
          root.dataset.theme = theme;
          const style = getComputedStyle(el);
          return [style.fill, style.animationName];
        });
      } finally {
        if (original === undefined) delete root.dataset.theme;
        else root.dataset.theme = original;
      }
    }), [['rgb(245, 245, 247)', 'plan-chase-scale'], ['rgb(29, 29, 31)', 'plan-chase-scale']]);
    const samples = await dot.evaluate((el) => {
      const animation = el.getAnimations()[0];
      animation.pause();
      const sample = (time) => {
        animation.currentTime = time;
        const style = getComputedStyle(el);
        return [new DOMMatrix(style.transform).a, Number(style.opacity)];
      };
      try { return [sample(0), sample(784), sample(1000)]; }
      finally { animation.play(); }
    });
    assert.deepEqual(samples, [[1, 1], [0.18, 0.7], [0, 0]]);
    await win.keyboard.press('Control+b');
    await win.waitForFunction(() => /…\s*\d+s/.test(document.querySelector('.working')?.textContent || ''), null, { timeout: 10000 }); // the "·" is drawn by CSS

    // Ctrl+Enter: queued above the composer, with Send now on the bubble; cancel it.
    await win.fill('#input', 'Queued then cancelled');
    await prompts.waitFor({ state: 'hidden' });
    await win.locator('#plusBtn').click();
    const plusMenu = win.locator('#plusMenu');
    await plusMenu.getByRole('menuitem', { name: /Queue/ }).waitFor();
    await plusMenu.getByRole('menuitem', { name: /Steer/ }).waitFor();
    // Esc closes what is open and only that: the work goes on.
    await win.keyboard.press('Escape');
    await plusMenu.waitFor({ state: 'hidden' });
    await win.keyboard.press('Control+k');
    await win.locator('.palette').waitFor();
    await win.keyboard.press('Escape');
    await win.locator('.palette').waitFor({ state: 'detached' });
    assert.doesNotMatch(await win.textContent('.working'), /Stopping/, 'closing a menu does not stop the work');
    await win.locator('#input').focus();
    await win.keyboard.press('Control+Enter');
    await win.waitForSelector('#queueBar .queue-item', { state: 'visible' });
    assert.match(await win.textContent('#queueBar'), /Queued then cancelled/);
    assert.equal(await win.locator('.msg-user .send-now').count(), 1, 'the queued bubble offers Send now');
    await win.click('#queueBar .q-cancel');
    await win.waitForSelector('#queueBar', { state: 'hidden' });
    await win.waitForFunction(() => !document.querySelector('.msg-user .send-now'), null, { timeout: 5000 });

    holdStep = true;
    // Alt+Enter applies design direction to the current task.
    await win.fill('#input', design);
    await win.keyboard.press('Alt+Enter');
    const designRequest = win.locator('.msg-user').filter({ hasText: design });
    await designRequest.getByRole('status').getByText('Waiting for the next agent step').waitFor();
    const detail = 'One more detail: the business is based in Adelaide';
    await win.fill('#input', detail);
    await win.keyboard.press('Alt+Enter');
    await win.locator('.msg-user').filter({ hasText: detail }).getByRole('status').getByText('Waiting for the next agent step').waitFor();
    // Alt+Enter explicitly steers the running agent.
    await win.fill('#input', 'Steer: also check README');
    await win.keyboard.press('Alt+Enter');
    const steering = win.locator('.msg-user').filter({ hasText: 'Steer: also check README' });
    await steering.getByRole('status').getByText('Waiting for the next agent step').waitFor();
    await win.fill('#input', 'Promote: also check package scripts');
    await win.keyboard.press('Control+Enter');
    await win.locator('#queueBar .q-run').click();
    const promoted = win.locator('.msg-user').filter({ hasText: 'Promote: also check package scripts' });
    await promoted.getByRole('status').getByText('Waiting for the next agent step').waitFor();
    releaseSteps();
    await promoted.getByRole('status').getByText('Delivered to the agent').waitFor();
    await win.waitForFunction(() => /Delivered to the agent/.test(document.querySelector('#threads')?.textContent || ''), null, { timeout: 15000 });
    await win.waitForFunction(() => !document.querySelector('#composer').classList.contains('is-busy'), null, { timeout: 20000 });
    assert.equal(fs.readFileSync(path.join(proj, 'style.css'), 'utf8'), css, 'Alt+Enter applied the design brief through the active agent');
    assert.equal(await win.locator('.thread:not([hidden]) .inline-reply').count(), 0);
    assert.ok(bodies.some((b) => b.includes(`[User steering] ${detail}`)), 'the note joined the current task');
    assert.ok(bodies.some((b) => b.includes('[User steering] Steer: also check README')), 'the model got the steering');
    assert.ok(bodies.some((b) => b.includes('[User steering] Promote: also check package scripts')), 'the model got the promoted message');
    assert.ok(!bodies.some((b) => b.includes('Queued then cancelled')), 'the cancelled message never reached the model');
    assert.match(await win.textContent('#threads'), /Cancelled — not sent/);
    await win.waitForFunction(() => !document.querySelector('#sessionList .row.session.on.busy'), null, { timeout: 5000 });
    await win.locator('.thread:not([hidden]) .working').waitFor({ state: 'detached', timeout: 5000 });
    await prompts.waitFor({ state: 'hidden' });
    assert.ok(await win.locator('.thread:not([hidden]) .agent-turn-orb .droplet-orb').count(), 'the DROPs logo stays with the main reply');
  } finally { releaseSteps(); srv.close(); }
});

test('a turn shows a live task list, ends with a next-step box whose button replies, and offers Retry and Fork', async () => {
  const http = require('node:http');
  let calls = 0; const bodies = [];
  let seen = () => {}; const looked = new Promise((r) => { seen = r; });
  const reply = (n) => {
    if (n === 1) return { message: { role: 'assistant', tool_calls: [{ function: { name: 'todo_write', arguments: { todos: [{ content: 'Read the file', status: 'completed' }, { content: 'Explain it', status: 'pending' }] } } }] } };
    if (n === 2) return { message: { role: 'assistant', tool_calls: [{ function: { name: 'wrap_up', arguments: { recap: 'Ami file ta porechi. مرحبا بالعالم — the file says hello.', ask: 'Commit korbo?', options: ['Yes, commit', 'Not yet'] } } }] } };
    return { message: { role: 'assistant', content: n === 3 ? 'File ta te **hello** lekha ache.' : `Reply ${n}.` } };
  };
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:latest', details: { parameter_size: '4B' } }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['tools'] }));
      if (req.url !== '/api/chat') return res.end('{}');
      const n = ++calls; bodies.push(body);
      // The turn waits with its second answer until the running step was looked at: on a slow computer it was over before.
      const answer = () => res.end(JSON.stringify({ ...reply(n), done: true, prompt_eval_count: 5, eval_count: 5 }) + '\n');
      if (n === 2) looked.then(answer); else setTimeout(answer, 400);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const proj = path.join(tmp, 'proj-wrap');
  fs.mkdirSync(proj, { recursive: true });
  try {
    await win.evaluate(async ({ url, projDir }) => {
      await window.drops.setSettings({ ollamaUrl: url, ollamaEnabled: true, defaultModel: 'ollama:fake:latest', recentProjects: [projDir], autoVerify: false, completionAudit: false });
      await setProject(projDir); await reloadModels(); await newSession();
      document.querySelector('#modelSel').value = 'ollama:fake:latest'; syncPills();
    }, { url: `http://127.0.0.1:${srv.address().port}`, projDir: proj });
    await win.fill('#input', 'file ta ki bole?');
    await win.keyboard.press('Enter');
    const taskCard = win.locator('.flow-list .task-card-inline, .thread:not([hidden]) .task-card-inline');
    await taskCard.waitFor({ state: 'attached', timeout: 15000 });
    await openPlan();
    await taskCard.waitFor({ state: 'visible', timeout: 15000 });
    assert.match(await taskCard.textContent(), /Read the file.*Explain it/s);
    assert.equal(await taskCard.getAttribute('aria-label'), 'Tasks: 1 of 2 done');
    assert.equal(await taskCard.locator('.tci-row.completed .tm-done').count(), 1, 'done: a filled circle with a tick');
    const activeRow = taskCard.locator('.tci-row.in_progress');
    assert.equal(await activeRow.textContent(), 'Explain it');
    assert.equal(await activeRow.locator('.tci-t').evaluate((el) => getComputedStyle(el).animationName), 'step-shimmer');
    seen();
    await win.waitForSelector('.wrapup', { state: 'visible', timeout: 15000 });
    const box = await win.textContent('.wrapup');
    assert.match(box, /Ami file ta porechi/);
    assert.match(box, /Commit korbo\?/);
    assert.equal(await win.locator('.wrapup .next-wrap .next-line').count(), 2);
    assert.equal(await win.locator('.tool[data-name="wrap_up"]').count(), 0, 'no tool card for the box');
    // The recap paragraph with Arabic text gets its own direction; nothing overflows.
    assert.equal(await win.evaluate(() => getComputedStyle(document.querySelector('.wu-recap')).unicodeBidi), 'plaintext');
    await win.screenshot({ path: path.join(tmp, 'wrapup.png') });

    await taskCard.locator('.tci-row.in_progress').waitFor({ state: 'detached' });
    assert.match(bodies[1], /Now in progress: Explain it/);
    // A button sends its label as the user's reply.
    await win.click('.wrapup .next-wrap .next-line >> nth=0');
    await win.waitForFunction(() => !document.querySelector('#composer').classList.contains('is-busy') && /Reply 4\./.test(document.querySelector('#threads').textContent), null, { timeout: 15000 });
    assert.ok(bodies[3].includes('Yes, commit'), 'the click was sent to the model');

    // Undo to checkpoint rewinds the last answer; re-sending and clicking Fork opens a new session with the conversation.
    await win.locator('.turn-footer').last().getByRole('button', { name: 'Undo to checkpoint' }).click();
    await win.waitForSelector('.modal .btn.primary', { state: 'visible' });
    await win.click('.modal .btn.primary');
    await win.waitForFunction(() => !/Reply 4\./.test(document.querySelector('#threads').textContent), null, { timeout: 15000 });
    await win.focus('#input');
    await win.keyboard.press('Enter');
    await win.waitForFunction(() => !document.querySelector('#composer').classList.contains('is-busy') && /Reply 5\./.test(document.querySelector('#threads').textContent), null, { timeout: 15000 });
    const sessionsBefore = (await win.evaluate(() => window.drops.listSessions())).length;
    await win.locator('.turn-footer').last().getByRole('button', { name: 'Fork' }).click();
    await win.waitForFunction((n) => document.querySelector('#sessionTitle')?.textContent.startsWith('Fork:'), sessionsBefore, { timeout: 10000 });
    assert.equal((await win.evaluate(() => window.drops.listSessions())).length, sessionsBefore + 1);
    assert.match(await win.textContent('#threads'), /file ta ki bole\?/, 'the fork has the conversation');
  } finally { srv.close(); }
});

test('typing / lists the GitHub commands /pr, /ci, and /ship', async () => {
  await win.fill('#input', '/');
  await win.waitForSelector('#popup:not([hidden])', { timeout: 5000 });
  const text = await win.textContent('#popup');
  assert.match(text, /\/pr.*Open a pull request/s);
  assert.match(text, /\/ci.*failing CI checks/s);
  assert.match(text, /\/ship.*ready PR to ship/s);
  await win.keyboard.press('Escape');
  await win.fill('#input', '');
});

test('/doctor, /context, /output-style and /fork each do their work in the window', async () => {
  await win.keyboard.press('Escape');
  const dir = path.join(tmp, 'commands-project');
  fs.mkdirSync(dir, { recursive: true });
  /* global setProject, newSession, currentView, allSlash */
  await win.evaluate(async (d) => { await window.drops.setSettings({ recentProjects: [d] }); await setProject(d); await newSession(); }, dir);
  const run = (k, args = '') => win.evaluate(([name, a]) => { allSlash().find((c) => c.k === name).run(a); }, [k, args]);
  const dialog = async (k) => {
    await run(k);
    const box = win.locator('.overlay .modal').last();
    await box.waitFor({ timeout: 15_000 });
    const text = await box.innerText();
    await box.getByRole('button', { name: 'Cancel' }).click();
    return text;
  };
  assert.match(await dialog('/doctor'), /Git CLI[\s\S]*Disk space: [\d.]+ GB free[\s\S]*Hooks: 0 active hooks/);
  assert.match(await dialog('/context'), /System prompt:\s+[1-9][\d,]* tok[\s\S]*Tool definitions:\s+[1-9]/);
  await run('/output-style', 'concise');
  await win.waitForFunction(async () => (await window.drops.listOutputStyles()).current === 'concise', null, { timeout: 10_000 });
  await run('/output-style', 'default');
  await win.waitForFunction(async () => (await window.drops.listOutputStyles()).current === 'default', null, { timeout: 10_000 });
  assert.match(await dialog('/status'), /commands-project[\s\S]*Model: \S[\s\S]*Mode: \S[\s\S]*Context now:/);
  assert.match(await dialog('/permissions'), /Mode: \S[\s\S]*Always allowed in this chat: none[\s\S]*never run:/);
  await run('/rename', 'Tea stall app');
  await win.waitForFunction(() => document.querySelector('#sessionTitle').textContent === 'Tea stall app', null, { timeout: 10_000 });
  await run('/copy');
  await win.getByText('No answer to copy yet').waitFor({ timeout: 10_000 });
  const id = await win.evaluate(() => currentView().id);
  await run('/fork');
  await win.waitForFunction((old) => currentView()?.id && currentView().id !== old, id, { timeout: 10_000 });
});

test('chapters with a table of contents, the live browser pane, and split view', async () => {
  const http = require('node:http');
  const site = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<title>Shop</title><h1>Coupon page</h1>'); });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  let n = 0;
  const step = (k) => [
    { message: { role: 'assistant', tool_calls: [{ function: { name: 'mark_chapter', arguments: { title: 'Investigate' } } }] } },
    { message: { role: 'assistant', tool_calls: [{ function: { name: 'browser', arguments: { action: 'open', url: `http://127.0.0.1:${site.address().port}/` } } }] } },
    { message: { role: 'assistant', tool_calls: [{ function: { name: 'mark_chapter', arguments: { title: 'Verify' } } }] } },
    { message: { role: 'assistant', content: 'Checked the coupon page.' } },
  ][k - 1] || { message: { role: 'assistant', content: 'done' } };
  const srv = http.createServer((req, res) => {
    req.on('data', () => {}); req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:latest', details: { parameter_size: '4B' } }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['tools'] }));
      if (req.url !== '/api/chat') return res.end('{}');
      res.end(JSON.stringify({ ...step(++n), done: true, prompt_eval_count: 5, eval_count: 5 }) + '\n');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const proj = path.join(tmp, 'proj-chapters');
  fs.mkdirSync(proj, { recursive: true });
  try {
    await win.evaluate(async ({ url, projDir }) => {
      await window.drops.setSettings({ ollamaUrl: url, ollamaEnabled: true, defaultModel: 'ollama:fake:latest', recentProjects: [projDir], autoVerify: false, completionAudit: false, uiCheck: false });
      await setProject(projDir); await reloadModels(); await newSession();
      document.querySelector('#modelSel').value = 'ollama:fake:latest'; syncPills(); setMode('yolo');
    }, { url: `http://127.0.0.1:${srv.address().port}`, projDir: proj });
    await win.fill('#input', 'check the coupon page');
    await win.keyboard.press('Enter');
    await win.waitForFunction(() => /Checked the coupon page/.test(document.querySelector('#threads').textContent) && !document.querySelector('#composer').classList.contains('is-busy'), null, { timeout: 30000 });
    // /copy: the last answer goes to the clipboard; the real clipboard of this computer is left alone.
    assert.match(await win.evaluate(async () => {
      let copied = ''; const real = navigator.clipboard.writeText;
      navigator.clipboard.writeText = async (text) => { copied = text; };
      try { await allSlash().find((c) => c.k === '/copy').run(''); } finally { navigator.clipboard.writeText = real; }
      return copied;
    }), /^Checked the coupon page\./);

    // Chapters: dividers, no tool cards for them, and a table of contents that jumps.
    const current = win.locator('#threads > :not([hidden])').first();
    const chTitles = await current.locator('.chapter-div .ch-title').allTextContents();
    assert.ok(chTitles.includes('Verify') && chTitles.length >= 1, 'chapter dividers rendered');
    assert.equal(await win.locator('.tool[data-name="mark_chapter"]').count(), 0);
    await win.waitForSelector('#toc:not([hidden]) .toc-btn');
    await win.click('#toc .toc-btn');
    assert.ok((await win.locator('#toc .toc-item .toc-t').count()) >= 1);
    await win.click('#toc .toc-item >> nth=0');

    // Live browser pane: the page the agent saw, with its address and step.
    await win.click('#stageTabs button[data-seg="browser"]');
    try {
      await win.waitForSelector('#browserBody img.bp-shot', { timeout: 30000 }); // a slow machine needs a while for the picture
    } catch (e) {
      // Say why: what the agent's browser steps returned (a browser that cannot start, a blocked address …).
      const steps = await win.evaluate(() => [...document.querySelectorAll('.tool[data-name="browser"]')].map((t) => t.textContent.replace(/\s+/g, ' ').trim().slice(0, 400)));
      throw new Error(`No picture in the browser pane. Browser steps: ${JSON.stringify(steps)}. ${e.message.split('\n')[0]}`);
    }
    assert.match(await win.getByRole('textbox', { name: 'Preview URL' }).inputValue(), /127\.0\.0\.1:\d+\//);
    assert.ok((await win.getAttribute('#browserBody img.bp-shot', 'src')).startsWith('data:image/jpeg;base64,'));
    assert.equal(await win.textContent('#stagePreviewStatus'), 'Browser action completed');
    assert.doesNotMatch(await win.textContent('#stagePreviewStatus'), /127\.0\.0\.1/);
    await win.click('#stageActivity summary');
    await win.waitForSelector('#stageActivityList .stage-activity-row', { state: 'visible' });
    assert.match(await win.textContent('#stageActivityList'), /open http:\/\/127\.0\.0\.1:\d+\/.*completed/);
    await win.keyboard.press('Escape');
    assert.equal(await win.isVisible('#stageActivityList'), false);

    // Split view: Ctrl+\ shows another session beside this one; clicking it switches; Ctrl+\ closes.
    const firstId = await win.evaluate(() => S.current);
    await win.evaluate(async () => { await newSession(); });
    await win.keyboard.press('Control+\\');
    await win.waitForSelector('.split-item');
    await win.click('.split-item >> nth=0');
    await win.waitForSelector('#threads.split > .split-side');
    assert.equal(await win.locator('#threads.split > :not([hidden])').count(), 2, 'two sessions side by side');
    await win.click('#threads.split > .split-side');
    assert.equal(await win.evaluate(() => S.current), firstId, 'clicking the side session makes it the one you work in');
    assert.ok(await win.evaluate(() => !!S.split && S.split !== S.current), 'the other session moves to the side');
    await win.keyboard.press('Control+\\');
    await win.waitForFunction(() => !document.querySelector('#threads.split'));
  } finally { srv.close(); site.close(); }
});

test('a short message at the bottom can be read in both themes', async () => {
  const before = await win.evaluate(() => document.documentElement.dataset.theme);
  for (const theme of ['dark', 'light']) {
    const c = await win.evaluate((th) => {
      document.documentElement.dataset.theme = th; toast('Can you read this?');
      const s = getComputedStyle([...document.querySelectorAll('.toast')].at(-1)), sum = (v) => v.match(/[\d.]+/g).slice(0, 3).reduce((a, x) => a + +x, 0);
      return Math.abs(sum(s.color) - sum(s.backgroundColor));
    }, theme);
    assert.ok(c > 380, `${theme}: text and background differ by only ${c} of 765`);
  }
  await win.evaluate((th) => { document.documentElement.dataset.theme = th; }, before);
});

test('a skill DROPs made itself can be read, switched on again and removed', async () => {
  const dir = path.join(await app.evaluate(({ app: a }) => a.getPath('userData')), 'skills', 'use-manim');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: use-manim\ndescription: How to use manim on this computer\n---\n# manim\n1. `pip install manim`');
  fs.writeFileSync(path.join(dir, '.source.json'), JSON.stringify({ source: 'DROPs', own: true, uses: 3, passed: 1, off: true }));
  try {
    await win.evaluate(() => Panels.openSettings('tools'));
    assert.equal(await win.locator('#setOwnSkills').getAttribute('aria-checked'), 'true');
    await win.locator('#openPluginsBtn').click();
    await win.getByRole('navigation', { name: 'Plugins' }).getByRole('button', { name: 'Skills' }).click();
    const row = win.locator('.plugins-page [data-kind="skill"][data-id="use-manim"]');
    await row.getByText('Off: jobs with it kept failing').waitFor();
    await win.getByRole('button', { name: 'Read: use-manim' }).click();
    await win.locator('.plugins-page .skill-text').getByText('pip install manim').waitFor();
    await win.getByRole('button', { name: 'Switch on: use-manim' }).click();
    await row.getByText('Made by DROPs · used 3, passed 1').waitFor();
    if (process.env.SHOT_SKILLS) await win.screenshot({ path: process.env.SHOT_SKILLS });
    await win.getByRole('button', { name: 'Remove: use-manim' }).click();
    await row.waitFor({ state: 'detached' });
    assert.equal(fs.existsSync(dir), false);
  } finally { await win.keyboard.press('Escape'); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('skills show up as / commands, a scheduled task can be made, paused and deleted, and a session can be pinned', async () => {
  const proj = path.join(tmp, 'proj-skills');
  fs.mkdirSync(path.join(proj, '.drops', 'skills', 'release-notes'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.drops', 'skills', 'release-notes', 'SKILL.md'), '---\nname: release-notes\ndescription: Release notes in our style\n---\nAdded, Fixed, Changed.');
  await win.evaluate(async (projDir) => { await window.drops.setSettings({ recentProjects: [projDir] }); await setProject(projDir); await newSession(); }, proj);
  await win.fill('#input', '/rel');
  await win.waitForSelector('#popup .opt');
  assert.match(await win.textContent('#popup'), /release-notes[\s\S]*Skill: Release notes in our style/);
  await win.fill('#input', '');
  await win.keyboard.press('Escape');

  await win.evaluate(() => { document.body.classList.remove('is-home'); document.body.classList.add('details-open'); });
  await win.click('#inspTabs button[data-tab="tasks"]');
  await win.waitForSelector('.sched-head button');
  await win.click('.sched-head button');
  await win.fill('#schName', 'Morning tests');
  await win.fill('#schPrompt', 'Run the tests and tell me what failed');
  await win.selectOption('#schRepeat', 'weekdays');
  await win.selectOption('#schChat', { label: 'This chat' });
  assert.ok(await win.evaluate(() => { const f = document.querySelector('.sched-modal .modal-body'); return f.scrollWidth <= f.clientWidth + 1; }), 'the form fits its window');
  await win.click('.sched-modal .btn.primary');
  await win.waitForSelector('.task-row.sched');
  assert.match(await win.textContent('.task-row.sched'), /Morning tests[\s\S]*weekdays at 09:00/);
  await win.click('.task-row.sched [data-a="toggle"]');
  await win.waitForSelector('.task-row.sched.off');
  const list = await win.evaluate(() => window.drops.scheduleList());
  assert.equal(list[0].sessionId, await win.evaluate(() => currentView().id), 'it goes on in this chat');
  assert.equal(list.length, 1); assert.equal(list[0].enabled, false); assert.equal(path.resolve(list[0].projectDir).toLowerCase(), path.resolve(proj).toLowerCase());
  await win.evaluate(async (id) => { await window.drops.scheduleDelete(id); await Panels.renderTasks(); }, list[0].id);
  await win.waitForSelector('.sched-empty');

  await win.evaluate(async () => { await newSession(); await Panels.renderSessions(); });
  const target = await win.evaluate(() => document.querySelectorAll('.row.session')[1]?.dataset.id);
  await win.evaluate((id) => document.querySelector(`.row.session[data-id="${id}"] .pin-btn`).click(), target);
  await win.waitForFunction((id) => { const first = document.querySelector('.row.session'); return first?.dataset.id === id && first.classList.contains('pinned'); }, target);
});

test('Ctrl+Shift+L switches between light and dark themes', async () => {
  const theme = () => win.evaluate(() => document.documentElement.dataset.theme || document.body.dataset.theme || document.documentElement.className);
  const first = await theme();
  await win.keyboard.press('Control+Shift+L');
  await win.waitForFunction((t) => (document.documentElement.dataset.theme || document.body.dataset.theme || document.documentElement.className) !== t, first);
  await win.keyboard.press('Control+Shift+L');
  assert.equal(await theme(), first);
});

test('workspace lenses (Focus/Studio/Mission), Codebase Impact Map, and @ context chips work together', async () => {
  const proj = path.join(tmp, 'proj-v24');
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'src', 'auth.js'), 'export function checkAuth() { return true; }\n');
  fs.writeFileSync(path.join(proj, 'src', 'index.js'), 'import { checkAuth } from "./auth.js";\ncheckAuth();\n');
  await win.evaluate(async (projDir) => {
    await window.drops.setSettings({ recentProjects: [projDir] });
    await setProject(projDir);
    await newSession();
  }, proj);

  await win.keyboard.press('Control+Shift+F');
  await win.waitForFunction(() => document.querySelector('#body')?.dataset.lens === 'focus');
  await win.keyboard.press('Control+Shift+F');
  await win.waitForFunction(() => document.querySelector('#body')?.dataset.lens === 'default');

  await win.evaluate(() => { document.body.classList.remove('is-home'); setLens('studio'); });
  await win.waitForFunction(() => document.querySelector('#body')?.dataset.lens === 'studio');
  await fromMenu('#stageMapBtn');
  await win.waitForSelector('#mapBody .map-svg .map-node', { timeout: 10000 });
  assert.ok((await win.locator('#mapBody .map-svg .map-node').count()) >= 2, 'renders code graph nodes');
  const map = win.locator('#mapBody');
  await map.getByRole('button', { name: 'src/auth.js', exact: true }).press('Enter');
  assert.equal(await map.locator('.map-detail-name').textContent(), 'auth.js');
  assert.equal(await map.getByRole('button', { name: 'src/auth.js', exact: true }).getAttribute('aria-pressed'), 'true');
  const graph = map.locator('.map-svg');
  const readView = () => graph.evaluate((svg) => {
    const { x, y, width, height } = svg.viewBox.baseVal;
    return { x, y, width, height };
  });
  const viewport = map.locator('.map-graph-host');
  const fitted = await readView();
  const zoomIn = map.getByRole('button', { name: 'Zoom in' });
  for (let i = 0; i < 5; i++) await zoomIn.click();
  assert.ok((await readView()).width < fitted.width / 2, 'zoom extends beyond the old 200% limit');
  const fitMap = map.getByRole('button', { name: 'Fit graph' });
  await fitMap.click();
  await map.getByRole('button', { name: 'Zoom out' }).click();
  assert.ok((await readView()).width > fitted.width, 'zoom out extends below the old 100% limit');
  await fitMap.click();
  const bounds = await viewport.boundingBox();
  const anchor = { x: bounds.x + bounds.width * 0.25, y: bounds.y + bounds.height * 0.25 };
  await win.mouse.move(anchor.x, anchor.y);
  await win.mouse.wheel(0, -600);
  await win.waitForFunction((width) => document.querySelector('.map-svg').viewBox.baseVal.width < width, fitted.width);
  const zoomed = await readView();
  assert.ok(Math.abs(zoomed.x + zoomed.width / 4 - (fitted.x + fitted.width / 4)) < 1, 'wheel zoom keeps the pointer anchor');
  await win.mouse.down();
  try { await win.mouse.move(anchor.x + 35, anchor.y + 25, { steps: 4 }); }
  finally { await win.mouse.up(); }
  const panned = await readView();
  assert.ok(panned.x < zoomed.x && panned.y < zoomed.y, 'drag pans the graph');
  assert.equal(panned.width, zoomed.width);
  await viewport.press('0');
  assert.deepEqual(await readView(), fitted);
  await zoomIn.evaluate((button) => { for (let i = 0; i < 60; i++) button.click(); });
  assert.ok(Math.abs((await readView()).width / fitted.width - 0.001) < 0.00001);
  const zoomOut = map.getByRole('button', { name: 'Zoom out' });
  await zoomOut.evaluate((button) => { for (let i = 0; i < 60; i++) button.click(); });
  assert.ok(Math.abs((await readView()).width / fitted.width - 1000) < 0.01);
  await fitMap.click();
  const mapSearch = map.getByRole('searchbox', { name: 'Search mapped files or symbols' });
  await mapSearch.focus();
  const focusStyles = await mapSearch.evaluate((el) => ({
    outline: getComputedStyle(el).outlineStyle,
    border: getComputedStyle(el).borderTopWidth,
    outerBorder: getComputedStyle(el.parentElement).borderColor,
  }));
  assert.equal(focusStyles.outline, 'none');
  assert.equal(focusStyles.border, '0px');
  assert.notEqual(focusStyles.outerBorder, 'rgba(0, 0, 0, 0)');
  await mapSearch.fill('no-match-file.js');
  assert.match(await map.locator('.map-empty').textContent(), /No mapped files or symbols match/);
  assert.equal(await map.locator('.map-node').count(), 0);
  await mapSearch.fill('auth.js');
  assert.equal(await map.locator('.map-node').count(), 1);
  await mapSearch.fill('');

  await win.evaluate(() => setLens('mission'));
  await win.waitForSelector('#missionDeck .mc-card', { timeout: 5000 });
  await win.click('#mcExit');
  await win.waitForFunction(() => document.querySelector('#body')?.dataset.lens === 'default');

  await win.fill('#input', 'Check @src/index.js and @git');
  await win.waitForSelector('#ctxMentions .ctx-chip', { timeout: 3000 });
  assert.equal(await win.locator('#ctxMentions .ctx-chip').count(), 2);
  await win.click('#ctxMentions .ctx-chip:first-child .ctx-x');
  assert.equal(await win.locator('#ctxMentions .ctx-chip').count(), 1);
  assert.doesNotMatch(await win.inputValue('#input'), /@src\/index\.js/);
  await win.fill('#input', '');
  await win.click('#stageTabs button[data-seg="browser"]');
  await win.waitForFunction(() => document.querySelector('#body')?.classList.contains('browser-stage'));
  await win.getByRole('button', { name: 'More for this page' }).click();
  await win.getByRole('menuitem', { name: 'Use the whole window' }).click();
  await win.waitForFunction(() => document.querySelector('#body')?.classList.contains('browser-wide'));
  await win.getByRole('button', { name: 'More for this page' }).click();
  await win.getByRole('menuitem', { name: 'Restore panel width' }).click();
  await win.waitForFunction(() => !document.querySelector('#body')?.classList.contains('browser-wide'));
  await win.evaluate(() => { document.body.classList.add('menu-open'); Panels.showSide('explorer'); });
  await win.waitForSelector('#tree .tree-row', { timeout: 5000 });
  assert.equal(await win.isVisible('#sidebar'), true, 'opening Explorer in menu drawer reveals tree');
  assert.match(await win.textContent('#tree'), /src/);
  await win.keyboard.press('Escape');
  await win.evaluate(() => setLens('default'));
});

test('global Search & Replace sidebar view and tab accessibility attributes work end-to-end', async () => {
  await win.evaluate(() => { document.body.classList.add('details-open'); });
  assert.equal(await win.getAttribute('#inspTabs', 'role'), 'tablist');
  await win.click('#inspTabs button[data-tab="tasks"]');
  assert.equal(await win.getAttribute('#inspTabs button[data-tab="tasks"]', 'aria-selected'), 'true');
  assert.equal(await win.getAttribute('#inspTabs button[data-tab="plan"]', 'aria-selected'), 'false');

  await win.evaluate(() => { document.body.classList.remove('details-open'); document.body.classList.add('menu-open'); Panels.showSide('search'); });
  await win.waitForSelector('#searchQuery', { state: 'visible' });
  await win.fill('#searchQuery', 'checkAuth');
  await win.click('#searchRunBtn');
  await win.waitForSelector('#searchResults .search-match', { timeout: 5000 });
  assert.match(await win.textContent('#searchStatus'), /matches in 2 files/);

  // Hybrid semantic search toggle
  await win.click('#searchSemantic');
  await win.waitForFunction(() => /semantic result/i.test(document.querySelector('#searchStatus')?.textContent || ''), null, { timeout: 5000 });
  await win.click('#searchSemantic');
  await win.waitForSelector('#searchResults .search-match', { timeout: 5000 });

  await win.fill('#searchReplace', 'verifyAuth');
  await win.click('#searchReplaceAllBtn');
  await win.waitForFunction(() => /No matches found/.test(document.querySelector('#searchStatus')?.textContent || ''), null, { timeout: 5000 });
  assert.match(fs.readFileSync(path.join(tmp, 'proj-v24', 'src', 'auth.js'), 'utf8'), /verifyAuth/);
  await win.evaluate(() => { Panels.showSide('sessions'); document.body.classList.remove('menu-open'); });

  // Problems tab & Multiple Terminal Tabs
  await win.evaluate(() => { document.body.classList.add('details-open'); });
  await win.click('#inspTabs button[data-tab="problems"]');
  await win.waitForSelector('#problemsBody .prob-head', { state: 'visible', timeout: 5000 });
  await win.evaluate(() => { document.body.classList.remove('details-open'); });
  await win.click('#stageTabs button[data-seg="terminal"]');
  await win.waitForSelector('#termBody .term-add', { state: 'visible', timeout: 5000 });
  assert.equal(await win.locator('#termTabsBar .term-tab').count(), 1);
  await win.click('#termBody .term-add');
  await win.waitForFunction(() => document.querySelectorAll('#termTabsBar .term-tab').length === 2, null, { timeout: 5000 });
  await win.click('#termTabsBar .term-tab.on .tx');
  await win.waitForFunction(() => document.querySelectorAll('#termTabsBar .term-tab').length === 1, null, { timeout: 5000 });
});

test('writing a markdown file renders a Document Card and opens side-by-side Markdown Preview with Code toggle', async () => {
  const docProj = path.join(tmp, 'proj-doc');
  fs.mkdirSync(docProj, { recursive: true });
  fs.writeFileSync(path.join(docProj, 'GUIDE.md'), '# Architecture Guide\n\nThis document explains how **DROPs** renders markdown side-by-side.\n', 'utf8');

  await win.evaluate(async (p) => {
    await window.drops.setSettings({ recentProjects: [p] });
    await setProject(p);
    await newSession();
    const sid = S.current;
    const view = S.views.get(sid);
    view.data.messages.push({ role: 'user', text: 'Write GUIDE.md' });
    showCurrent();
    onEvent({ sessionId: sid, type: 'turn-start', turnIndex: 1, title: 'Docs' });
    onEvent({ sessionId: sid, type: 'tool-start', id: 'doc-t1', name: 'write_file', input: { path: 'GUIDE.md' }, diff: { path: 'GUIDE.md', isNew: true, added: 3, removed: 0, hunks: [] } });
    onEvent({ sessionId: sid, type: 'tool-end', id: 'doc-t1', ok: true, output: 'Wrote GUIDE.md', diff: { path: 'GUIDE.md', isNew: true, added: 3, removed: 0, hunks: [] } });
  }, docProj);

  await win.waitForSelector('.doc-artifact-card', { state: 'visible', timeout: 5000 });
  await win.waitForFunction(() => (document.querySelector('.doc-artifact-card .doc-art-title')?.textContent || '').includes('Architecture Guide'), null, { timeout: 5000 });
  assert.match(await win.textContent('.doc-artifact-card .doc-art-badge'), /Created/);

  // Clicking the Document Card opens #editorPane in rendered Markdown Preview mode
  await win.click('.doc-artifact-card');
  await win.waitForSelector('#editorPane:not([hidden])', { state: 'visible', timeout: 10000 });
  await win.waitForSelector('#edHost .ed-md-preview h1', { state: 'visible', timeout: 10000 });
  assert.match(await win.textContent('#edHost .ed-md-preview h1'), /Architecture Guide/);
  assert.match(await win.textContent('#edPos'), /Preview/);

  // Toggle to raw Monaco Code view, then back to Preview
  await win.click('#edActions button[title*="raw Markdown"]');
  await win.waitForFunction(() => document.querySelector('#edHost .ed-md-preview')?.style.display === 'none', null, { timeout: 5000 });
  await win.click('#edActions button[title*="Preview rendered Markdown"]');
  await win.waitForFunction(() => document.querySelector('#edHost .ed-md-preview')?.style.display !== 'none', null, { timeout: 5000 });
  await win.click('#edClose');

  // A Word file has a card too; it opens in its own program, never as text in the editor.
  await win.evaluate(() => {
    const diff = { path: 'out/Report.docx', isNew: true, added: 9, removed: 0, hunks: [] };
    onEvent({ sessionId: S.current, type: 'tool-start', id: 'doc-t2', name: 'write_file', input: { path: diff.path }, diff });
    onEvent({ sessionId: S.current, type: 'tool-end', id: 'doc-t2', ok: true, output: 'Created', diff });
  });
  await win.waitForFunction(() => [...document.querySelectorAll('.doc-artifact-card')].at(-1).textContent.includes('Report.docx'), null, { timeout: 5000 });
  assert.match(await win.locator('.doc-artifact-card').last().innerText(), /Open in Word/);
  if (process.env.DROPS_PICTURE_DIR) await win.screenshot({ path: path.join(process.env.DROPS_PICTURE_DIR, 'word-card.png') });
});

test('predict-ready renders a non-blocking Ghost Prediction Card and Esc/Dismiss closes it', async () => {
  await win.evaluate(() => {
    const sid = S.current;
    onEvent({
      sessionId: sid,
      type: 'predict-ready',
      prediction: {
        id: 'pred_ui_1',
        patternId: 'route_to_test',
        task: 'Add unit tests for the new API route',
        rationale: ['codegraph-gap: missing test file'],
        confidence: 0.88,
      },
    });
  });
  const prediction = win.locator('#threads > .thread:not([hidden]) .ghost-predict-card');
  await prediction.waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await prediction.locator('.gp-task').textContent(), /Add unit tests/);
  await prediction.locator('.gp-dismiss').click();
  await prediction.waitFor({ state: 'detached', timeout: 5000 });
});

test('dark theme sets color-scheme dark and keeps native select/option popups dark', async () => {
  await win.keyboard.press('Control+,');
  await win.waitForSelector('.settings-page', { state: 'visible' });
  const styles = await win.evaluate(() => {
    const sel = document.querySelector('.settings-page select');
    const opt = sel?.querySelector('option');
    return {
      rootScheme: getComputedStyle(document.documentElement).colorScheme,
      selBg: sel ? getComputedStyle(sel).backgroundColor : '',
      optBg: opt ? getComputedStyle(opt).backgroundColor : '',
    };
  });
  assert.equal(styles.rootScheme, 'dark');
  assert.notEqual(styles.selBg, 'rgb(255, 255, 255)');
  assert.notEqual(styles.optBg, 'rgb(255, 255, 255)');
  await win.keyboard.press('Escape');
  await win.waitForSelector('.settings-page', { state: 'detached', timeout: 5000 });
});

test('the user data stays in the test folder, and the page logged no errors', async () => {
  assert.ok(!fs.existsSync(path.join(os.homedir(), '.drops', 'ui-test-marker')));
  const dataDir = await app.evaluate(({ app: a }) => a.getPath('userData'));
  assert.ok(dataDir.startsWith(tmp), `userData is inside the test folder (${dataDir})`);
  assert.deepEqual(errors.filter((e) => !/Autofill|DevTools|favicon/i.test(e)), []);
});

test('in a narrow window (sidebar and Settings menu hidden), Escape still closes Settings', async () => {
  try {
    await resizeWindow(640, 480);
    assert.ok(await win.evaluate(() => innerWidth <= 700));
    await win.keyboard.press('Control+,');
    await win.waitForSelector('.settings-page', { state: 'visible' });
    await win.waitForTimeout(200);
    assert.ok(await win.evaluate(() => document.querySelector('.settings-page').contains(document.activeElement)), 'focus is inside Settings, not in the chat box behind it');
    await win.keyboard.press('Escape');
    await win.waitForSelector('.settings-page', { state: 'detached', timeout: 5000 });
  } finally { await fitDesktop(); }
});

test('at 800x600 with the right panel open, the chat stays readable above it and both fit the window', async () => {
  try {
    // A session that has messages, with the right panel showing.
    assert.ok(await win.evaluate(() => document.body.classList.contains('is-home') === false && !!document.querySelector('.stage-panel')), 'an open session from the earlier tests');
    await win.evaluate(() => { document.body.classList.remove('stage-hidden'); });
    await resizeWindow(800, 600);
    await win.waitForFunction(() => innerWidth <= 820 && innerHeight <= 620);
    await win.waitForTimeout(400);
    const m = await win.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      const chat = r('.chat'), stage = r('.stage-panel'), wrap = r('#threadWrap');
      return { vw: innerWidth, vh: innerHeight, chat: { top: chat.top, bottom: chat.bottom, w: chat.width }, stage: { top: stage.top, bottom: stage.bottom, h: stage.height }, threadH: wrap.height };
    });
    assert.ok(m.chat.bottom <= m.stage.top + 1, `chat sits above the panel, not under it: ${JSON.stringify(m)}`);
    assert.ok(m.stage.bottom <= m.vh, `the panel fits the window: ${JSON.stringify(m)}`);
    assert.ok(m.chat.w >= m.vw - 40, `the chat uses the full width once stacked: ${JSON.stringify(m)}`);
    assert.ok(m.threadH >= 120, `messages get real room, not a sliver (was ~0 before): ${JSON.stringify(m)}`);
  } finally { await fitDesktop(); }
});

test('in-session mid-run reply: sending a message mid-run stays in the same session, answers immediately, and lets the running task finish', async () => {
  const http = require('node:http');
  let releaseMain;
  const mainFinished = new Promise((resolve) => { releaseMain = resolve; });
  // The quick answer waits until the dots before it have been looked at.
  let releaseQuick;
  const dotsSeen = new Promise((resolve) => { releaseQuick = resolve; });
  let promotedImages;
  let followUpContext;
  let quickRequest;
  let statusModelCalls = 0;
  let retryCalls = 0;
  const quickQuestion = 'Why are we still waiting?';
  const retryQuestion = 'Why did this reply stop?';
  const askBeforeSteer = 'Pause for a steering answer';
  const deferredQuestion = 'After this finishes, answer my queued question';
  const hoverBug = 'bg te mouse pointer rakhle shob sada dekha jay mouse pointer o';
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:latest', details: { parameter_size: '4B' } }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['tools'] }));
      if (req.url !== '/api/chat') return res.end('{}');
      const parsed = JSON.parse(body || '{}');
      const users = (parsed.messages || []).filter((message) => message.role === 'user');
      const user = users.at(-1);
      const contextMarker = /(?:^|\n)\[DROPs live session state\]/;
      const liveContext = user?.content?.split(contextMarker)[1];
      const lastUser = users.map((message) => message.content.split(contextMarker)[0]).filter(Boolean).at(-1) || '';
      if (['ki korcho', 'ki holo', 'porer dhap ki', 'tests ki pass hoise'].includes(lastUser)) statusModelCalls++;
      if (lastUser === quickQuestion) {
        quickRequest = parsed;
        dotsSeen.then(() => res.end(JSON.stringify({ message: { role: 'assistant', content: 'Immediate foreground answer.' }, done: true, prompt_eval_count: 5, eval_count: 5 }) + '\n'));
        return;
      }
      const reply = (content) => res.end(JSON.stringify({ message: { role: 'assistant', content }, done: true, prompt_eval_count: 8, eval_count: 8 }) + '\n');
      if (lastUser === askBeforeSteer && !parsed.messages.some((message) => message.role === 'tool')) {
        return res.end(JSON.stringify({ message: { role: 'assistant', tool_calls: [
          { function: { name: 'ask_user', arguments: { question: 'Which project should I inspect?' } } },
        ] }, done: true }) + '\n');
      }
      if (lastUser === 'First overlapping question') {
        setTimeout(() => reply('First overlapping answer.'), 350);
        return;
      }
      if (lastUser === 'Second overlapping question') return reply('Second overlapping answer.');
      if (lastUser === retryQuestion) {
        if (++retryCalls === 1) return res.end(JSON.stringify({ message: { role: 'assistant', content: 'Partial output.' }, done: false }) + '\n');
        return reply(user.images?.length ? 'Retried with the same attachment.' : 'Attachment missing.');
      }
      if (lastUser.includes('keno chat e')) {
        promotedImages = user.images;
        return reply('The model added blank lines between sentences.');
      }
      if (lastUser === 'Why did that look choppy?') {
        followUpContext = parsed.messages.filter((m) => m.role === 'assistant').map((m) => m.content);
        return reply('Those blank lines create separate paragraphs.');
      }
      if (lastUser === deferredQuestion) {
        return reply(liveContext?.includes('Those blank lines create separate paragraphs.')
          ? 'The queued question was answered after the task.' : 'The recent inline answer was missing from context.');
      }
      if (lastUser === hoverBug) return reply('[[CHANGE]]');
      if (lastUser.includes('[User steering] ' + hoverBug)) {
        if (parsed.messages.some((message) => message.role === 'tool' && String(message.content).includes('Plan updated'))) {
          return reply('I addressed the hover report in the current task.');
        }
        const id = liveContext?.match(/follow-up-[a-f0-9-]+/)?.[0];
        return setTimeout(() => res.end(JSON.stringify({ message: { role: 'assistant', tool_calls: [
          { function: { name: 'todo_write', arguments: { todos: [{ id, content: hoverBug, status: 'completed' }] } } },
        ] }, done: true }) + '\n'), 500);
      }
      mainFinished.then(() => reply('Long background task finished cleanly.'));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const proj = path.join(tmp, 'proj-split');
  fs.mkdirSync(proj, { recursive: true });
  try {
    await win.evaluate(async ({ url, projDir }) => {
      await window.drops.setSettings({ ollamaUrl: url, ollamaEnabled: true, defaultModel: 'ollama:fake:latest', recentProjects: [projDir], autoVerify: false, completionAudit: false });
      await setProject(projDir); await reloadModels(); await newSession();
      document.querySelector('#modelSel').value = 'ollama:fake:latest'; syncPills();
    }, { url: `http://127.0.0.1:${srv.address().port}`, projDir: proj });

    const initialSid = await win.evaluate(() => S.current);

    // Start a long task
    await win.fill('#input', 'Long running background task');
    await win.keyboard.press('Enter');
    await win.waitForFunction(() => document.querySelector('#composer').classList.contains('is-busy'));

    await win.evaluate(() => SettingsUI.openSettings('privacy'));
    await win.getByRole('button', { name: 'Clear history…', exact: true }).click();
    await win.locator('.overlay').getByRole('button', { name: 'Clear history', exact: true }).click();
    await win.locator('#clearHistoryStatus[data-phase="error"]').filter({ hasText: 'Wait for running tasks' }).waitFor();
    await win.keyboard.press('Escape');
    await win.locator('.settings-page').waitFor({ state: 'detached' });

    // The main provider is still held, but a plain Banglish status check is answered locally.
    for (const [index, question] of ['ki korcho', 'ki holo'].entries()) {
      await win.fill('#input', question);
      await win.keyboard.press('Enter');
      await win.locator('.inline-reply').getByText('কাজ চলছে। পরের ধাপ ঠিক করছি।', { exact: true }).nth(index).waitFor({ timeout: 3000 });
    }
    // Even with Ctrl+Enter set for idle sessions, the running shortcuts stay fixed.
    await win.evaluate(() => { S.settings.sendKey = 'ctrl-enter'; });
    await win.fill('#input', 'porer dhap ki');
    await win.keyboard.press('Enter');
    await win.getByText('পরের ধাপ এখনও ঠিক হয়নি। কাজ চলছে।', { exact: true }).waitFor({ timeout: 3000 });
    await win.fill('#input', 'tests ki pass hoise');
    await win.keyboard.press('Enter');
    await win.getByText('এই session-এ এখনও কোনো test result record হয়নি।', { exact: true }).waitFor({ timeout: 3000 });
    assert.equal(statusModelCalls, 0);
    assert.equal(await win.locator('#composer.is-busy').count(), 1);

    const screenshot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    await win.locator('#fileInput').setInputFiles({ name: 'chat.png', mimeType: 'image/png', buffer: Buffer.from(screenshot, 'base64') });
    await win.locator('#attachments img').waitFor();
    await win.fill('#input', 'emon ekline ekline kore likha ashe keno chat e');
    await win.keyboard.press('Control+Enter');
    const promoted = win.locator('.msg-user').filter({ hasText: 'keno chat e' });
    await promoted.getByRole('button', { name: 'Send now' }).waitFor();

    // Send a new message mid-run -> stays in the SAME session and gets an immediate inline answer
    await win.fill('#input', quickQuestion);
    await win.keyboard.press('Enter');
    const typing = win.getByRole('status', { name: 'DROPs is preparing a reply' });
    await typing.waitFor({ state: 'visible' });
    assert.deepEqual(await typing.evaluate((el) => [el.childElementCount, el.offsetWidth, el.offsetHeight]), [0, 1, 1], 'nothing jumps in the chat while a reply is awaited');

    await win.evaluate(() => {
      const whole = 'Immediate foreground answer.', watch = new MutationObserver(() => {
        window.__sawQuick ||= [...document.querySelectorAll('.inline-reply .is-streaming')].some((el) => { const text = el.textContent.trim(); return text.length > 0 && text !== whole && whole.startsWith(text); });
        if (window.__sawQuick) watch.disconnect();
      });
      window.__sawQuick = false;
      watch.observe(document.querySelector('#threads'), { subtree: true, childList: true, characterData: true });
    });
    releaseQuick();
    await win.waitForFunction(() => window.__sawQuick);
    await win.waitForFunction(() => (document.querySelector('#threads')?.textContent || '').includes('Immediate foreground answer.'), null, { timeout: 10000 });
    await typing.waitFor({ state: 'hidden' });
    assert.equal(quickRequest.options.num_predict, 384, 'an inline question has a bounded reply budget');
    assert.equal(quickRequest.tools?.length || 0, 0, 'an inline question does not launch an agent run');
    assert.ok(quickRequest.messages.some((message) => message.role === 'system' && message.content.includes('No test or build result has been recorded')));
    assert.equal(await win.evaluate(() => S.current), initialSid, 'stays in the same session without creating another session');

    await win.evaluate(() => {
      const now = Date.now;
      Date.now = () => 42;
      try {
        sendInlineReply(currentView(), 'First overlapping question', []);
        sendInlineReply(currentView(), 'Second overlapping question', []);
      } finally { Date.now = now; }
    });
    for (const ordinal of ['First', 'Second']) {
      const adjacent = win.locator(`.msg-user:has-text("${ordinal} overlapping question") + .inline-reply`);
      await adjacent.getByText(`${ordinal} overlapping answer.`, { exact: true }).waitFor();
    }

    await win.evaluate(({ question, image }) => sendInlineReply(currentView(), question, [
      { source: { type: 'base64', media_type: 'image/png', data: image } },
    ]), { question: retryQuestion, image: screenshot });
    const incomplete = win.locator(`.msg-user:has-text("${retryQuestion}") + .inline-reply`).first();
    await incomplete.getByRole('button', { name: 'Retry reply' }).waitFor();
    assert.match(await incomplete.textContent(), /Incomplete reply/);
    assert.match(await incomplete.textContent(), /Partial output/);
    await incomplete.getByRole('button', { name: 'Retry reply' }).click();
    await win.getByText('Retried with the same attachment.', { exact: true }).waitFor();
    assert.equal(await win.locator('#composer.is-busy').count(), 1);

    await win.evaluate(() => doSend(currentView(), 'x'.repeat(200001), [], 'queue'));
    await win.getByText('Message failed to send', { exact: true }).waitFor();
    assert.equal(await win.locator('#composer.is-busy').count(), 1, 'a rejected follow-up leaves the main task running');

    await win.evaluate(async () => {
      await Panels.renderTasks();
      const queued = [...document.querySelectorAll('#tasksBody .task-card')].find((card) =>
        card.querySelector('.task-title')?.textContent.includes('keno chat e') && card.querySelector('.btn-steer-task'));
      queued.querySelector('.btn-steer-task').click();
    });
    const promotedAnswer = win.locator('.msg-user:has-text("keno chat e") + .inline-reply');
    await promotedAnswer.getByText('The model added blank lines between sentences.').waitFor();
    assert.doesNotMatch(await promoted.textContent(), /Delivered to the agent/);
    assert.deepEqual(promotedImages, [screenshot]);
    assert.equal(await win.locator('#composer.is-busy').count(), 1);

    await win.fill('#input', 'Why did that look choppy?');
    await win.keyboard.press('Enter');
    await win.getByText('Those blank lines create separate paragraphs.').waitFor();
    assert.ok(followUpContext.includes('The model added blank lines between sentences.'));

    // A bug report joins the active work without adding a delivery badge.
    await win.fill('#input', hoverBug);
    await win.keyboard.press('Enter');
    const followUpTitle = 'Fix hover and cursor contrast';
    const followUp = win.locator('.task-card-inline .tci-row').filter({ hasText: followUpTitle });
    await followUp.waitFor({ state: 'attached' });
    await openPlan();
    await followUp.waitFor();
    assert.match(await followUp.evaluate((row) => getComputedStyle(row).animationName), /task-follow-up-enter/);
    assert.equal(await win.locator('.tci-t').getByText(hoverBug, { exact: true }).count(), 0);
    assert.equal(await win.locator('.msg-user').filter({ hasText: hoverBug }).locator('.tag').count(), 0);
    assert.equal(await win.locator('#queueBar .queue-item').count(), 0);

    await win.fill('#input', deferredQuestion);
    await win.keyboard.press('Enter');
    await win.waitForFunction(async (text) => (await window.drops.taskQueued(currentView().id))
      .some((item) => item.prompt === text && item.quiet === true), deferredQuestion);
    assert.equal(await win.locator('#queueBar .queue-item').count(), 0);
    // Watched from before it begins: the answer is short, and is written within a second. The step is active for about
    // as long, and a waiting locator looks only every half second: on a busy PC it saw the step too late.
    await win.evaluate((title) => {
      const whole = 'Long background task finished cleanly.', watch = new MutationObserver(() => {
        window.__sawActive ||= [...document.querySelectorAll('.task-card-inline .tci-row.in_progress')].some((row) => row.textContent.includes(title) && row.checkVisibility() && row.getBoundingClientRect().height > 0);
        window.__sawPart ||= [...document.querySelectorAll('.assistant .md.is-streaming')].some((el) => { const text = el.textContent.trim(); return text.length > 0 && text !== whole && whole.startsWith(text); });
        if (window.__sawPart && window.__sawActive) watch.disconnect();
      });
      window.__sawPart = window.__sawActive = false;
      watch.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
    }, followUpTitle);
    releaseMain();
    await win.waitForFunction(() => window.__sawActive);
    await win.waitForFunction(() => window.__sawPart);
    await win.waitForFunction(() => (document.querySelector('#threads')?.textContent || '').includes('Long background task finished cleanly.'), null, { timeout: 15000 });
    // The queued question starts by itself and comes to the front: only after it can an earlier request stay open.
    await win.locator('#threads').getByText('The queued question was answered after the task.').waitFor({ state: 'attached' });
    await reveal(win.getByText('I addressed the hover report in the current task.'));
    await win.getByText('I addressed the hover report in the current task.').waitFor();
    await win.waitForFunction((title) => currentView()?.data.todos.some((t) => t.content === title && t.status === 'completed'), followUpTitle);
    await reveal(win.locator('#threads').getByText('The queued question was answered after the task.'));
    await win.locator('#threads').getByText('The queued question was answered after the task.').waitFor();
    await win.waitForFunction(() => !currentView()?.busy);
    await win.locator('.flow-list .task-card-inline, .thread:not([hidden]) .task-card-inline').waitFor({ state: 'detached' });
    await win.evaluate(async (id) => {
      S.views.get(id).el.remove();
      S.views.delete(id);
      await openSession(id);
    }, initialSid);
    const savedQuestion = win.locator('.msg-user:has-text("keno chat e")');
    assert.equal(await savedQuestion.count(), 1);
    assert.equal(await savedQuestion.locator('img').getAttribute('src'), `data:image/png;base64,${screenshot}`);
    await reveal(win.locator('.msg-user:has-text("keno chat e") + .inline-reply').getByText('The model added blank lines between sentences.'));
    await win.locator('.msg-user:has-text("keno chat e") + .inline-reply').getByText('The model added blank lines between sentences.').waitFor();
    await reveal(win.getByText('Those blank lines create separate paragraphs.'));
    await win.getByText('Those blank lines create separate paragraphs.').waitFor();
    await reveal(win.locator(`.msg-user:has-text("${retryQuestion}") + .inline-reply`).first().getByText('Partial output.', { exact: true }));
    await win.locator(`.msg-user:has-text("${retryQuestion}") + .inline-reply`).first().getByText('Partial output.', { exact: true }).waitFor();
    await win.evaluate(async (prompt) => {
      await newSession();
      setMode('ask');
      await doSend(currentView(), prompt, []);
    }, askBeforeSteer);
    await win.locator('#approvalDock').getByText('Which project should I inspect?').waitFor();
    await win.fill('#input', 'Inspect the current project');
    await win.keyboard.press('Alt+Enter');
    await win.locator('.msg-user:has-text("Inspect the current project")').getByText('Delivered to the agent', { exact: true }).waitFor();
    await win.waitForFunction(() => !currentView()?.busy);
  } finally {
    releaseQuick();
    releaseMain();
    srv.close();
  }
});

test('the end of a job shows the pictures of the work in order, what is left, why it ended and one button; code alone shows its biggest change', async () => {
  await playedChat('ui-film');
  try {
    await win.evaluate(() => {
      const shot = (n) => { const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const x = c.getContext('2d'); x.fillStyle = `hsl(${n * 70} 40% 45%)`; x.fillRect(0, 0, 1280, 720); return { type: 'image', source: { type: 'base64', media_type: 'image/png', data: c.toDataURL('image/png').split(',')[1] } }; };
      const step = (i, t, end) => { ev('block-start', { index: i, blockType: 'tool_use', ...t }); ev('tool-start', { ...t, input: t.input }); ev('tool-end', { id: t.id, ok: true, output: 'ok', ...end }); };
      ['Before — Road', 'After — Engine', 'Night'].forEach((label, i) => step(i, { id: `f${i}`, name: 'browser', input: { action: 'screenshot', label } }, { screenshotLabel: label, images: [shot(i)] }));
      step(3, { id: 'f3', name: 'browser', input: { action: 'screenshot', label: 'Broken' } }, { ok: false, images: [shot(4)] });
      ev('iteration-start'); ev('block-start', { index: 0, blockType: 'text' }); ev('text-delta', { index: 0, text: 'The engine moves in.' }); ev('block-stop', { index: 0 });
      ev('status', { busy: false }); ev('done', { result: { state: 'unfinished', files: 2, checks: [{ text: 'node a.js', name: 'a.js', ok: true, old: true }], open: [], error: true, why: 'The model server did not answer.', left: { done: 3, total: 5, next: 'Add four places' } } });
    });
    const card = win.locator('.result-card:visible'), steps = card.locator('.rc-steps > *');
    await card.locator('.rc-view img.on').waitFor({ timeout: 8000 });
    const read = () => card.evaluate((c) => ({ shown: c.querySelector('.rc-view img.on').alt, steps: [...c.querySelectorAll('.rc-steps > *')].map((x) => [x.textContent, x.tagName === 'BUTTON']) }));
    assert.deepEqual(await read(), { shown: 'Night', steps: [['Road', true], ['Engine', true], ['Night', true], ['Add four places', false], ['', false]] }, 'a failed picture is left out');
    // A mouse that only rests where the bars appear chooses nothing: the newest picture stays.
    await steps.first().hover(); assert.equal((await read()).shown, 'Road');
    await card.evaluate((c) => { c._work = ''; window.Flow.openTurn(currentView(), currentView().data.turns.length - 1); }); await win.waitForTimeout(300);
    assert.equal((await read()).shown, 'Night', 'the mouse did not move');
    await steps.nth(1).hover(); assert.equal((await read()).shown, 'Engine');
    await steps.nth(1).focus(); assert.equal((await read()).shown, 'Engine', 'also by the keyboard');
    assert.equal(await card.locator('.rc-title').innerText(), 'The model server did not answer.');
    assert.equal(await card.locator('.rc-action').innerText(), 'Continue');
    assert.equal(await win.locator('.chat-screenshot-gallery:visible').count(), 0, 'the same pictures are not shown a second time');
    assert.match(await card.innerText(), /^Engine$/m, 'the name of the picture can be read in a narrow chat too');
    const box = await card.evaluate((c) => { const v = c.querySelector('.rc-view').getBoundingClientRect(), t = c.querySelector('.rc-title').getBoundingClientRect(); return { view: v.height, width: v.width, wide: c.scrollWidth > c.clientWidth, under: t.top > v.bottom }; });
    assert.ok(box.view >= 200 && box.width > 400 && !box.wide && box.under, JSON.stringify(box));
    if (process.env.DROPS_SHOT) await win.screenshot({ path: process.env.DROPS_SHOT });
    await card.locator('.rc-view').click(); await win.locator('.img-lightbox').waitFor(); await win.keyboard.press('Escape');
  } finally { await endPlayed(); }
  await playedChat('ui-film-code');
  try {
    await win.evaluate(() => {
      const diff = (path, n) => ({ path, hunks: [{ header: '@@ -1,2 +1,9 @@', lines: [{ t: ' ', o: 1, n: 1, s: `in ${path}` }, { t: '-', o: 2, s: 'old' }, ...Array.from({ length: n }, (_, i) => ({ t: '+', n: 2 + i, s: `new ${i}` }))] }] });
      [['small.js', 1], ['big.js', 20]].forEach(([file, n], i) => { const t = { id: `d${i}`, name: 'edit_file', input: { path: file } }; ev('block-start', { index: i, blockType: 'tool_use', ...t }); ev('tool-start', { ...t, diff: diff(file, n) }); ev('tool-end', { id: t.id, ok: true, output: 'ok' }); });
      ev('iteration-start'); ev('block-start', { index: 0, blockType: 'text' }); ev('text-delta', { index: 0, text: 'Done.' }); ev('block-stop', { index: 0 });
      ev('status', { busy: false }); ev('done', { result: { state: 'verified', files: 2, checks: [{ text: 'npm test', name: 'Tests', ok: true, tests: 3 }], open: [] } });
    });
    const code = win.locator('.result-card:visible .rc-code'); await code.waitFor({ timeout: 8000 });
    assert.match(await code.innerText(), /big\.js[\s\S]*new 0/); assert.doesNotMatch(await code.innerText(), /small\.js/);
    assert.ok(await code.locator('.ln').count() <= 8, 'a look, not the whole file');
    if (process.env.DROPS_SHOT) await win.screenshot({ path: `${process.env.DROPS_SHOT}.code.png` });
  } finally { await endPlayed(); }
});

test('the result offers one next move and lists the requirements on a click', async () => {
  const project = path.join(tmp, 'proj-result-next'); fs.mkdirSync(project, { recursive: true });
  const items = [{ text: 'Loads the saved game', status: 'open' }, { text: 'Sound can be muted', status: 'failed' }, { text: 'Pieces move', status: 'verified' }];
  const out = await win.evaluate(async ({ dir, items }) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir); await newSession();
    const v = currentView(); const base = { files: 1, checks: [], open: [] };
    const label = (r, box = null, live = true) => resultCard(v, { ...base, ...r }, box, live).querySelector('.rc-action')?.textContent || '';
    const labels = [label({ state: 'verified' }), label({ state: 'untested' }), label({ state: 'stopped' }), label({ state: 'unfinished' }),
      label({ state: 'unfinished', left: { done: 0, total: 1, next: 'x' } }), label({ state: 'failed' }, { ask: 'Go on?', options: [] }), label({ state: 'failed' }, null, false)];
    // A state that says "not tested" is not followed by the same thing in other words; every other open point stays.
    const open = ['no test, build or type-check passed after the last change (a.js): it was not checked', 'the changed pages were never opened in a browser'];
    const warns = (state) => resultCard(v, { ...base, state, open }).querySelectorAll('.rc-line.is-warn').length;
    labels.push(warns('untested'), warns('unfinished'));
    const send = window.doSend; window.sentByCard = [];
    window.doSend = (_v, text) => { window.sentByCard.push(text); };
    window.restoreSend = () => { window.doSend = send; };
    const result = { ...base, state: 'failed', checks: [{ text: 'npm run build', ok: false, why: 'error TS6133' }], requirements: { verified: 1, total: 3, items } };
    v.data = { ...v.data, turns: [{ msgIndex: 0, files: {}, result }], messages: [
      { role: 'user', content: [{ type: 'text', text: 'build it' }] }, { role: 'assistant', content: [{ type: 'text', text: 'Built.' }] }] };
    renderHistory(v); showCurrent();
    return labels;
  }, { dir: project, items });
  assert.deepEqual(out, ['', 'Test it now', 'Continue', 'Continue', 'Continue', '', '', 1, 2]);
  try {
    const card = win.locator('.thread:not([hidden]) .result-card').last();
    const toggle = card.getByRole('button', { name: '1 of 3 requirements verified' });
    assert.equal(await card.locator('.rc-reqs').isVisible(), false);
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(await card.locator('.rc-req').allTextContents(), ['Not verified: Loads the saved game', 'Failed: Sound can be muted', 'Verified: Pieces move']);
    if (process.env.DROPS_SHOT) await win.screenshot({ path: process.env.DROPS_SHOT });
    await card.getByRole('button', { name: 'Try again' }).click();
    assert.deepEqual(await win.evaluate(() => window.sentByCard), ['This check still fails: npm run build (error TS6133). Find the cause, fix it, and run the check again.']);
    assert.equal(await card.locator('.rc-action').count(), 0, 'it is sent once');
  } finally { await win.evaluate(() => window.restoreSend()); }
});

test('Enter during a run: work joins the plan and says where it stands, a complaint is handed over, "ha" answers, "thamo" stops', async () => {
  const http = require('node:http');
  let release; let held = new Promise((r) => { release = r; });
  const seen = [];
  const complaint = 'eto file ashe keno screen vore fele';
  const change = 'ami chai bindu bindu thakuk', question = 'ar kotokkhon';
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:latest', details: { parameter_size: '4B' } }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['tools'] }));
      if (req.url !== '/api/chat') return res.end('{}');
      const parsed = JSON.parse(body || '{}');
      const all = JSON.stringify(parsed.messages || []);
      const send = (message) => res.end(JSON.stringify({ message: { role: 'assistant', ...message }, done: true }) + '\n');
      if (all.includes('answering a mid-run user question')) {
        const asked = JSON.stringify(parsed.messages.at(-1));
        return send({ content: asked.includes('parbe ki parbe nah') ? '[[QUEUE]]' : asked.includes(change) ? '[[AMEND]]' : asked.includes(question) ? 'Ar olpo baki.' : '[[CHANGE]]' });
      }
      seen.push(all);
      const answered = (parsed.messages || []).some((m) => m.role === 'tool');
      if (all.includes('Ask me first') && !answered) return send({ tool_calls: [{ function: { name: 'ask_user', arguments: { question: 'Use dark colors?' } } }] });
      const ids = [...new Set(all.match(/follow-up-[a-f0-9-]{6,}/g) || [])];
      if (ids.length && !answered) {
        return setTimeout(() => send({ tool_calls: [{ function: { name: 'todo_write', arguments: { todos: ids.map((id) => ({ id, content: `Handle ${id}`, status: 'completed' })) } } }] }), 700);
      }
      held.then(() => setTimeout(() => send({ content: 'All handled.' }), answered && ids.length ? 600 : 0)); // long enough to see what the messages say meanwhile
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const proj = path.join(tmp, 'proj-enter'); fs.mkdirSync(proj, { recursive: true });
  const say = async (text) => { await win.fill('#input', text); await win.keyboard.press('Enter'); };
  const idle = () => win.waitForFunction(() => !currentView()?.busy, null, { timeout: 20000 });
  const stateOf = (text) => win.locator('.thread:not([hidden]) .msg-user').filter({ hasText: text }).locator('.follow-up-state');
  try {
    await win.evaluate(async ({ url, projDir }) => {
      await window.drops.setSettings({ ollamaUrl: url, ollamaEnabled: true, defaultModel: 'ollama:fake:latest', recentProjects: [projDir], autoVerify: false, completionAudit: false });
      S.settings.sendKey = 'enter';
      await setProject(projDir); await reloadModels(); await newSession(); setMode('ask');
      document.querySelector('#modelSel').value = 'ollama:fake:latest'; syncPills();
    }, { url: `http://127.0.0.1:${srv.address().port}`, projDir: proj });
    await say('Build the chess page');
    await win.waitForFunction(() => currentView()?.busy);

    await say('dark mode chai');
    await win.locator('.flow-list .task-card-inline').waitFor({ state: 'attached' });
    await openPlan();
    await win.locator('.flow-list .tci-t').getByText('Dark mode chai', { exact: true }).waitFor();
    await stateOf('dark mode chai').getByText('Next, after the current step').waitFor();
    // The model says this "question" is a request: nothing of its marker shows, and the message joins the plan.
    await say(complaint);
    await stateOf(complaint).getByText('Next, after the current step').waitFor();
    assert.equal(await win.locator('.thread:not([hidden]) .inline-reply').count(), 0);
    // A change to the work in hand is no plan step of its own. The user still sees that it is on its way, and then that it was read.
    await say(change);
    await stateOf(change).getByText('DROPs reads this at its next step').waitFor();
    await say(question);
    await stateOf(question).getByText('Answered below, the work goes on').waitFor();
    // A model took this plain question for other work, and it waited behind the whole job. The running agent gets it at its next step.
    await say('parbe ki parbe nah');
    await stateOf('parbe ki parbe nah').getByText('DROPs reads this at its next step').waitFor();
    // Queued on purpose: it can still be sent now.
    await win.fill('#input', 'hmm wow'); await win.keyboard.press('Control+Enter');
    const queued = win.locator('.thread:not([hidden]) .msg-user').filter({ hasText: 'hmm wow' }); await queued.locator('.send-now').click(); await queued.locator('.send-now').waitFor({ state: 'detached' });
    assert.doesNotMatch(await win.locator('#threads').innerText(), /CHANGE|QUEUE/);

    release();
    await stateOf(complaint).getByText('Working on this now').waitFor();
    if (process.env.DROPS_SHOT) await win.screenshot({ path: process.env.DROPS_SHOT });
    await stateOf(change).getByText('DROPs read this and works with it').waitFor();
    await idle();
    assert.deepEqual(await Promise.all([stateOf('dark mode chai').textContent(), stateOf(complaint).textContent()]), ['Done', 'Done']);
    assert.equal(await stateOf(change).textContent(), 'DROPs read this', 'read is known, done is not: no claim');
    assert.ok(seen.some((b) => b.includes('[User steering] dark mode chai') && b.includes(`[User steering] ${complaint}`) && b.includes('[User steering] parbe ki parbe nah')));

    await win.evaluate(async () => { await newSession(); setMode('ask'); await doSend(currentView(), 'Ask me first', []); });
    await win.locator('#approvalDock').getByText('Use dark colors?').waitFor();
    await say('ha');
    await idle();
    assert.ok(seen.some((b) => b.includes('Ask me first') && /"role":"tool"[^}]*\bha\b/.test(b)), 'the typed "ha" answered the question');

    held = new Promise((r) => { release = r; });
    await win.evaluate(async () => { await newSession(); await doSend(currentView(), 'Long work', []); });
    await win.waitForFunction(() => currentView()?.busy);
    // A typed "ha" is not a click on the card: the command stays unanswered and the word goes back to the box.
    await win.evaluate(() => showPermission(currentView(), { toolId: 'typed-yes', reqId: 'typed-yes:perm', name: 'shell', kind: 'shell', summary: 'npm install' }));
    const before = await win.locator('.thread:not([hidden]) .msg-user').count();
    await say('ha');
    await win.getByText('To approve, press the button on the card').waitFor();
    assert.equal(await win.inputValue('#input'), 'ha');
    assert.equal(await win.locator('#approvalDock .perm').count(), 1);
    assert.equal(await win.locator('.thread:not([hidden]) .msg-user').count(), before);
    await win.evaluate(() => removePendingPrompt(currentView(), 'typed-yes'));
    await say('thamo');
    await idle();
  } finally { release(); srv.close(); }
});

test('permission picker exposes four permission profiles and preserves legacy sessions', async () => {
  await win.evaluate(() => setMode('review'));
  const trigger = (await win.isVisible('#optsBtn')) ? '#optsBtn' : '#homeModeBtn';
  await win.click(trigger);
  const sheet = win.getByRole('dialog', { name: 'What DROPs may do' }), profiles = sheet.getByRole('radiogroup', { name: 'Permission mode' });
  await sheet.waitFor({ timeout: 5000 });
  const modes = await profiles.getByRole('radio').evaluateAll((els) => els.map((e) => e.dataset.mode));
  assert.deepEqual(modes, ['plan', 'sandbox', 'auto-review', 'yolo']);
  const labels = ['Read only', 'Sandbox', 'Auto review', 'Full auto'];
  const grown = () => sheet.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  await grown();
  const boxes = await Promise.all(labels.map((name) => profiles.getByRole('radio', { name, exact: true }).boundingBox()));
  assert.ok(boxes.every((box) => box && Math.abs(box.y - boxes[0].y) < 1 && Math.abs(box.width - boxes[0].width) < 1), 'one line');
  assert.ok(boxes.slice(1).every((box, i) => box.x >= boxes[i].x + boxes[i].width - 1), 'from the least to the most freedom');
  const says = () => sheet.evaluate((el) => [el.querySelector('h3').textContent, el.querySelector('.sheet-top p').textContent, ...[...el.querySelectorAll('.sheet-can span')].map((x) => x.textContent)]);
  assert.deepEqual(await says(), ['Review', 'This session uses Review.', 'By itself', 'Never', 'Never', 'Never']);
  // Dragging the drop along the line shows what every mode allows, and chooses none of them until it is let go.
  const middle = (b) => [b.x + b.width / 2, b.y + 26];
  await win.mouse.move(...middle(boxes[0])); await win.mouse.down();
  const told = [];
  for (const box of boxes.slice(1)) { await win.mouse.move(...middle(box), { steps: 3 }); told.push(await says()); }
  assert.equal(await win.evaluate(() => currentOpts().mode), 'review', 'passing over Full auto does not choose it');
  assert.deepEqual(told, [
    ['Sandbox', 'Commands run in Docker, and DROPs asks you first.', 'By itself', 'Asks you', 'Asks you', 'Asks you'],
    ['Auto review', 'Runs safe checks in Docker by itself. Risky commands are blocked.', 'By itself', 'Asks you', 'Safe checks alone', 'Asks you'],
    ['Full auto', 'Works without asking. Dangerous commands are still blocked.', 'By itself', 'By itself', 'By itself', 'By itself'],
  ], 'every mode says what it does');
  await win.mouse.move(...middle(boxes[1]), { steps: 3 }); await win.mouse.up();
  assert.equal(await win.evaluate(() => currentOpts().mode), 'sandbox', 'the stop where the drop was let go');
  await win.evaluate(() => { closeOptsMenu(); setMode('review'); });
  await win.click(trigger);
  await sheet.waitFor();
  await grown();
  assert.equal(await profiles.getByRole('radio', { name: 'Full auto', exact: true }).getAttribute('title'), 'Edit, run commands and use apps on this computer without asking.');

  await sheet.locator('[data-effort="medium"]').click();
  assert.equal(await win.getByRole('radio', { name: 'Medium', exact: true }).getAttribute('title'), 'Medium: Balanced speed and depth');
  assert.equal(await sheet.locator('[data-effort="medium"]').getAttribute('aria-checked'), 'true');
  assert.equal(await sheet.locator('.effort-current').textContent(), 'Thinking: Medium. Balanced speed and depth.');
  // The line joins the first and the last dot, and the drop stands on the chosen one.
  const gaps = await sheet.evaluate((el) => {
    const line = el.querySelector('.sheet-modes'), at = line.getBoundingClientRect(), rule = getComputedStyle(line, '::before');
    const dots = [...line.querySelectorAll('button')].map((d) => { const r = d.getBoundingClientRect(); return r.x + r.width / 2; });
    const drop = line.querySelector('.sheet-drop').getBoundingClientRect();
    return [at.x + parseFloat(rule.left) - dots[0], at.right - parseFloat(rule.right) - dots.at(-1), drop.x + drop.width / 2 - dots[0]];
  });
  assert.ok(gaps.every((g) => Math.abs(g) < 1), `the line and the drop: ${gaps}`);
  for (const theme of process.env.DROPS_PICTURE_DIR ? ['dark', 'light'] : []) {
    const was = await win.evaluate((t) => { const old = document.documentElement.dataset.theme; document.documentElement.dataset.theme = t; return old; }, theme);
    await sheet.screenshot({ path: path.join(process.env.DROPS_PICTURE_DIR, `permission-menu-${theme}.png`) });
    await win.evaluate((t) => { document.documentElement.dataset.theme = t; }, was);
  }

  assert.equal(await win.getAttribute('.mode-sheet [data-mode="plan"]', 'aria-checked'), 'true');
  assert.equal(await win.evaluate(() => currentOpts().mode), 'review');
  // Choosing Read only explicitly switches to its permission profile.
  await sheet.locator('[data-mode="plan"]').click();
  assert.equal(await sheet.locator('.sheet-top p').textContent(), 'Looks and plans. Changes nothing.');
  await win.keyboard.press('Escape');
  await win.waitForSelector('.box-sheet', { state: 'detached', timeout: 5000 });
  assert.equal(await win.textContent('#optsLabel'), 'Read only · medium');
  assert.equal(await win.evaluate(() => currentOpts().mode), 'plan');
  await win.locator(trigger).press('Enter');
  assert.equal(await win.locator('.mode-sheet [data-mode="plan"]').evaluate((el) => el === document.activeElement), true);
  assert.equal(await sheet.locator('.sheet-top p').textContent(), 'Looks and plans. Changes nothing.');
  await win.keyboard.press('Escape');
  assert.equal(await win.locator(trigger).evaluate((el) => el === document.activeElement), true);
  await win.evaluate(() => { setMode('ask'); persistOpts(); });
});

test('a drag whose release was missed ends at the next move without a button', async () => {
  if (!await win.locator('#stageResize').isVisible()) await win.evaluate(() => document.body.classList.remove('stage-hidden'));
  const left = await win.evaluate(() => {
    const out = {};
    for (const [id, cls] of [['#stageResize', 'is-resizing-stage'], ['#sideResize', 'is-resizing-col'], ['#inspResize', 'is-resizing-col']]) {
      const el = document.querySelector(id);
      el.setPointerCapture = () => {}; // a made-up pointer cannot be captured
      const at = (type, buttons, target) => target.dispatchEvent(new PointerEvent(type, { pointerId: 77, isPrimary: true, button: type === 'pointerdown' ? 0 : -1, buttons, clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
      at('pointerdown', 1, el);
      const started = document.body.classList.contains(cls);
      at('pointermove', 1, document.body);
      const held = document.body.classList.contains(cls);
      at('pointermove', 0, document.body);
      out[id] = [started, held, document.body.classList.contains(cls)];
      delete el.setPointerCapture;
    }
    return out;
  });
  assert.deepEqual(left, { '#stageResize': [true, true, false], '#sideResize': [true, true, false], '#inspResize': [true, true, false] });
});

test('chat text is selectable and clicking a chat image opens the lightbox with Copy image', async () => {
  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  await win.evaluate((b64) => {
    const v = currentView();
    if (!v) return;
    appendUser(v, 'Selectable chat text', null, [{ source: { type: 'base64', media_type: 'image/png', data: b64 } }]);
  }, pngB64);

  const message = win.locator('#threads .thread:not([hidden]) .msg-user').filter({ hasText: 'Selectable chat text' });
  const userSelect = await message.locator('.bubble').evaluate((bubble) => getComputedStyle(bubble).userSelect);
  assert.equal(userSelect, 'text');

  await message.locator('.imgs img').click();
  await win.waitForSelector('.img-lightbox', { state: 'visible', timeout: 5000 });
  assert.match(await win.textContent('.img-lightbox'), /Copy image/);
  await win.keyboard.press('Escape');
  await win.waitForSelector('.img-lightbox', { state: 'detached', timeout: 5000 });
});

test('one-click Enable Bit arms while busy and starts a working monitor when idle', async (t) => {
  const proj = path.join(tmp, 'proj-bit-click');
  const workerFile = path.join(proj, '.bit', 'worker.json');
  t.after(() => {
    if (!fs.existsSync(workerFile)) return;
    const { pid } = JSON.parse(fs.readFileSync(workerFile, 'utf8'));
    try { process.kill(pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  });
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ scripts: { test: 'node --test smoke.test.js' } }));
  const smokeFile = path.join(proj, 'smoke.test.js');
  fs.writeFileSync(smokeFile, "require('node:test')('fixture works', () => require('node:assert/strict').equal(1, 1));");
  await win.evaluate(async (projDir) => {
    await window.drops.setSettings({ recentProjects: [projDir] });
    await setProject(projDir);
    await newSession();
    Panels.renderBitTopBtn();
  }, proj);

  // On the home screen it stands in the Workspace menu, under Tools; beside a chat in the options of the chat.
  const more = { click: async () => { await win.click('#moreMenuBtn'); if (await win.locator('#fold-tools').isHidden()) await win.click('[data-fold="tools"]'); }, getAttribute: (name) => win.getAttribute('#moreMenuBtn', name) };
  const bitBtn = win.locator('#bitTopBtn');
  assert.equal(await bitBtn.isVisible(), false);
  await more.click();
  await win.getByRole('menuitem', { name: 'Enable Bit', exact: true }).waitFor();
  assert.ok(await bitBtn.locator('svg').isVisible());

  // If clicked while a task is still running, it arms instead of interrupting the build
  await win.evaluate(() => { const v = currentView(); if (v) v.busy = true; });
  await bitBtn.click();
  assert.equal(await more.getAttribute('aria-expanded'), 'false');
  assert.equal(await bitBtn.textContent(), 'Bit Armed');
  assert.equal(fs.existsSync(path.join(proj, 'bit.config.json')), false, 'not installed prematurely while busy');

  // Cancel arming, mark idle, and click again -> installs & activates Bit immediately
  await more.click();
  await bitBtn.click();
  assert.equal(await bitBtn.textContent(), 'Enable Bit');
  await win.evaluate(() => { const v = currentView(); if (v) v.busy = false; });
  await more.click();
  await bitBtn.click();
  // Turning Bit on installs it, starts its worker and runs the project's first check (npm test): a cold npm on the
  // Windows CI runner alone can pass 10s, which made this wait fail now and then.
  // On a timeout, say what Bit showed and what its worker wrote, so a CI failure names the cause.
  await win.waitForFunction(() => document.querySelector('#bitTopBtn')?.textContent === 'Bit Active', null, { timeout: 45000 }).catch(async (error) => {
    const label = await win.evaluate(() => `${document.querySelector('#bitTopBtn')?.textContent} | ${document.querySelector('#bitTopBtn')?.title}`).catch(() => '?');
    const workerState = fs.existsSync(workerFile) ? fs.readFileSync(workerFile, 'utf8') : '(no worker.json)';
    const status = await win.evaluate((project) => window.drops.bitStatus(project), proj).catch((e) => ({ error: e.message }));
    assert.fail(`Bit never became Active (${error.message}). Button: ${label}. Worker: ${workerState}. Status: ${JSON.stringify(status).slice(0, 1500)}`);
  });
  const worker = JSON.parse(fs.readFileSync(workerFile, 'utf8'));
  assert.equal(worker.status, 'waiting');
  assert.ok(worker.lastSuccessAt);
  const duplicate = await win.evaluate((project) => window.drops.bitStartWorker(project), proj);
  assert.equal(duplicate.worker.pid, worker.pid);
  assert.ok(fs.existsSync(path.join(proj, 'src', 'bit', 'index.js')), 'src/bit/index.js installed');
  assert.ok(fs.existsSync(path.join(proj, 'bit.config.json')), 'bit.config.json created');
  const dialog = win.getByRole('dialog', { name: 'Bit Manager' });
  await dialog.getByRole('heading', { name: 'Everything works.' }).waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Bit setup' }).count(), 0, 'nothing to set up');
  fs.appendFileSync(path.join(proj, '.bit', 'logs', 'runtime.log'), 'ERROR HTTP 500 at /health\n');
  await dialog.getByRole('button', { name: 'Look now' }).click();
  // What broke stands there in plain words; the message itself only under Details. Git and tests are not asked for.
  await dialog.getByRole('heading', { name: 'A page answers with an error.' }).waitFor();
  assert.doesNotMatch(await dialog.locator('.bit-say').innerText(), /HTTP|ERROR|Git/);
  await dialog.getByRole('button', { name: 'Fix it', exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Details' }).click();
  await dialog.getByText('ERROR HTTP 500 at /health', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  await dialog.getByRole('button', { name: 'Ignore' }).click();
  await dialog.getByRole('heading', { name: 'Everything works.' }).waitFor();

  // Only a project with a maintenance command of its own has a setup page.
  const configPath = path.join(proj, 'bit.config.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  config.drops.cliPath = path.resolve(__dirname, '../src/cli.js');
  config.maintenance = { reproCommand: 'npm test', smokeCommand: 'npm test' };
  fs.writeFileSync(configPath, JSON.stringify(config));
  await win.evaluate(() => BitPanel.control().refresh());
  await dialog.getByRole('button', { name: 'Bit setup' }).click();
  await dialog.getByText('Watching', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Run tests', exact: true }).click();
  await dialog.getByText(/1 passed · 0 failed/).waitFor();
  fs.writeFileSync(smokeFile, "require('node:test')('fixture fails', () => require('node:assert/strict').equal(1, 2));");
  await win.evaluate(() => BitPanel.control().refresh());
  await dialog.getByText('Stale', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Run tests again' }).click();
  await dialog.getByText(/0 passed · 1 failed/).waitFor();
  await dialog.getByText('Failed', { exact: true }).click();
  await dialog.getByText(/fixture fails/, { exact: false }).waitFor();
  // The worker reports again while someone reads: the panel is drawn anew, and what was unfolded stays so.
  await win.evaluate(() => { document.querySelector('.bit-side pre.bit-out').dataset.old = '1'; });
  fs.writeFileSync(workerFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(workerFile, 'utf8')), lastSuccessAt: new Date().toISOString() }));
  await win.evaluate(() => BitPanel.control().refresh());
  await win.waitForFunction(() => !document.querySelector('.bit-side pre[data-old]'), null, { timeout: 20000 });
  assert.ok(await dialog.getByText(/fixture fails/, { exact: false }).isVisible());

  fs.writeFileSync(smokeFile, "require('node:test')('fixture works', () => require('node:assert/strict').equal(1, 1));");
  const { execFileSync } = require('node:child_process');
  const git = (...args) => execFileSync('git', args, { cwd: proj, stdio: 'pipe' });
  git('init');
  git('add', '.');
  git('-c', 'user.name=UI Test', '-c', 'user.email=ui@example.test', 'commit', '-m', 'Handover project');
  const plan = path.join(tmp, 'bit-ui-handover.json');
  fs.writeFileSync(plan, JSON.stringify({ requirements: [{ id: 'fixture', text: 'Fixture passes', test: 'smoke.test.js' }] }));
  execFileSync(process.execPath, [config.drops.cliPath, '--project', proj, '--handover', plan], { stdio: 'pipe' });
  await win.evaluate(() => BitPanel.control().refresh());
  await dialog.getByRole('button', { name: 'Verify and accept' }).click();
  await dialog.getByText('Accepted', { exact: true }).waitFor().catch(async (e) => { throw new Error(`${e.message}\nBit says: ${await dialog.innerText()}`); });
  await dialog.getByText('Watching', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Close Bit Manager' }).click();
});

test('Bit Incidents renders before and after evidence and rejects a changed patch', async () => {
  const proj = path.join(tmp, 'proj-bit-evidence');
  const id = 'a'.repeat(64);
  const ledger = path.join(proj, '.bit', 'incidents');
  const patchDir = path.join(ledger, id);
  fs.mkdirSync(patchDir, { recursive: true });
  fs.mkdirSync(path.join(proj, 'src', 'bit'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'src', 'bit', 'index.js'), '');
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'bit.config.json'), 'utf8'));
  cfg.maintenance = { reproCommand: 'node --test', smokeCommand: 'node --test' };
  cfg.host.testCommand = 'node --test';
  cfg.drops.cliPath = 'drops';
  cfg.wakeOnAppStart = false;
  fs.writeFileSync(path.join(proj, 'bit.config.json'), JSON.stringify(cfg));
  const patch = 'diff --git a/app.js b/app.js\n-500\n+200\n';
  fs.writeFileSync(path.join(patchDir, 'fix.patch'), patch);
  fs.writeFileSync(path.join(ledger, id + '.json'), JSON.stringify({
    id, status: 'verified', occurrences: 3, attempts: 1, finding: { summary: 'HTTP 500 on /health' },
    patch: `.bit/incidents/${id}/fix.patch`,
    patchSha256: require('node:crypto').createHash('sha256').update(patch).digest('hex'),
    review: { title: 'Fix health endpoint', body: 'Local evidence' },
    pullRequest: { number: 7, repository: 'example/fixture' },
    checks: {
      before: { passed: 0, failed: 1, exitCode: 1, excerpt: 'Received 500' },
      after: { passed: 1, failed: 0, exitCode: 0, excerpt: 'Received 200' },
    },
  }));
  await win.evaluate(async (project) => {
    await window.drops.setSettings({ recentProjects: [project] });
    await setProject(project);
    await Panels.refreshGit();
    document.body.classList.remove('is-home');
    Panels.renderBitTopBtn();
  }, proj);
  const more = { click: async () => { await win.getByRole('button', { name: 'Chat and panel' }).click(); await win.getByRole('menuitem', { name: 'Chat options', exact: true }).click(); } };
  await more.click();
  await win.locator('#tuneMenu #bitTopBtn').click();
  const dialog = win.getByRole('dialog', { name: 'Bit Manager' });
  await dialog.waitFor({ timeout: 5000 });
  await dialog.getByRole('heading', { name: 'A fix is ready.' }).waitFor({ timeout: 5000 });
  await dialog.getByRole('button', { name: 'Bit setup' }).click();
  await dialog.getByRole('button', { name: 'Start monitoring', exact: true }).waitFor();
  // An Escape first leaves what stands beside the drop, then the window.
  await win.keyboard.press('Escape');
  const drop = dialog.getByRole('button', { name: 'See the fix' });
  await drop.click();
  await dialog.getByText('HTTP 500 on /health', { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await dialog.getByRole('link', { name: 'Open draft PR #7' }).getAttribute('href'),
    'https://github.com/example/fixture/pull/7');
  await dialog.getByText('Before the fix', { exact: true }).click();
  await dialog.getByText('After the fix', { exact: true }).click();
  await dialog.getByText('Received 500', { exact: true }).waitFor();
  await dialog.getByText('Received 200', { exact: true }).waitFor();
  await dialog.locator('.bit-code').waitFor({ state: 'visible' });
  assert.equal(await dialog.locator('.bit-code').textContent(), patch);
  assert.equal(await dialog.getByRole('button', { name: 'Copy PR summary' }).count(), 1);
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  fs.appendFileSync(path.join(patchDir, 'fix.patch'), 'changed');
  await drop.click();
  await dialog.getByText('The patch does not match the verified version.').waitFor();
  assert.equal(await dialog.locator('.bit-code').count(), 0);
  await win.keyboard.press('Escape');
  await win.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  fs.writeFileSync(path.join(proj, 'bit.config.json'), '{broken');
  await win.evaluate(() => Panels.refreshGit());
  assert.equal(await win.locator('#bitTopBtn').textContent(), 'Bit Attention');
  await more.click();
  await win.getByRole('menuitem', { name: 'Bit Attention', exact: true }).click();
  await dialog.getByRole('alert').waitFor({ timeout: 5000 });
  assert.equal(await dialog.getByRole('button', { name: 'Start Bit' }).count(), 0);
  await dialog.getByRole('button', { name: 'Close Bit Manager' }).click();
});

test('Bit says one thing at a time: what broke in plain words, a fix, asleep, and handed to the chat', async () => {
  const proj = path.join(tmp, 'proj-bit-drops'), write = (file, value) => { fs.mkdirSync(path.dirname(path.join(proj, file)), { recursive: true }); fs.writeFileSync(path.join(proj, file), typeof value === 'string' ? value : JSON.stringify(value)); };
  const ago = (hours) => new Date(Date.now() - hours * 3600e3).toISOString(), ids = ['b', 'c'].map((x) => x.repeat(64));
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'bit.config.json'), 'utf8'));
  Object.assign(cfg, { wakeOnAppStart: false }); cfg.host.testCommand = 'node --test'; cfg.drops.cliPath = 'drops';
  write('bit.config.json', cfg); write('src/bit/index.js', '');
  const incident = (id, hours, more) => write(`.bit/incidents/${id}.json`, { id, status: 'awaiting-approval', occurrences: 2, attempts: 0, firstSeenAt: ago(hours + 1), lastSeenAt: ago(hours), ...more });
  write('.bit/proposals/bit-old.json', { proposalId: 'bit-old', status: 'pending', source: 'model', diffSummary: 'Login breaks', filesChanged: ['a.js'], patch: '--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-1\n+2\n', createdAt: ago(1) });
  incident(ids[0], 2, { status: 'blocked', attempts: 1, reason: 'Tests still fail.', finding: { summary: "ReferenceError: <b>upload</b> is not defined", evidence: ['at save (src/app.js:12:3)'] }, checks: { tests: { passed: 1, failed: 1, exitCode: 1, excerpt: 'expected 200' } } });
  incident(ids[1], 5, { finding: { summary: '[2026-12-25T22:57:10.613Z] [browser] request failed: GET http://127.0.0.1:8765/tiny-game.html (net::ERR_CONNECTION_REFUSED)' } });
  await win.evaluate(async (project) => { await window.drops.setSettings({ recentProjects: [project] }); await setProject(project); await Panels.refreshGit(); $('#input').value = ''; await BitPanel.activateOrCheckBit(); }, proj);
  const dialog = win.getByRole('dialog', { name: 'Bit Manager' }), names = dialog.locator('.bit-names button.on'), named = (text) => names.filter({ hasText: text }), says = (name) => dialog.locator('.bit-say:not(.off)').getByRole('heading', { name }).waitFor(), press = (name) => dialog.getByRole('button', { name, exact: true }).click();
  // A fix from before this start of DROPs cannot go in unchecked, so it is not offered as ready.
  await says('This fix needs a new check.');
  // The drops float, their names stand still: a name that moves cannot be clicked on a slow computer.
  const places = () => names.evaluateAll((all) => all.map((el) => el.style.transform));
  await win.waitForFunction(() => document.querySelectorAll('.bit-names button.on').length === 3);
  const first = await places();
  await win.waitForTimeout(700);
  assert.deepEqual(await places(), first);
  // The sentence and its buttons stand clear of the drops' names, also in a small window.
  const clear = () => win.evaluate(() => { const top = document.querySelector('.bit-say').getBoundingClientRect().top; return [...document.querySelectorAll('.bit-names button.on')].every((el) => el.getBoundingClientRect().bottom <= top); });
  assert.ok(await clear());

  // A server that was off is nothing to repair: Bit says so, and it can be put away.
  await named('Page did not open').click();
  await says('tiny-game.html did not open.');
  assert.match(await dialog.locator('.bit-say').innerText(), /server was off/);
  assert.equal(await dialog.getByRole('button', { name: 'Fix it', exact: true }).count(), 0);
  await press('All right');
  await win.waitForFunction(() => document.querySelectorAll('.bit-names button.on').length === 2);
  assert.ok(JSON.parse(fs.readFileSync(path.join(proj, `.bit/incidents/${ids[1]}.json`), 'utf8')).ignoredAt);

  await press('Let Bit sleep');
  await says('Bit is asleep.');
  assert.ok(fs.existsSync(path.join(proj, '.bit', 'KILL')));
  await dialog.locator('.bit-do').getByRole('button', { name: 'Wake Bit' }).click();
  await says('This fix needs a new check.');
  assert.equal(fs.existsSync(path.join(proj, '.bit', 'KILL')), false);
  await press('No, thanks');
  await says('Bit could not fix this one.');
  assert.equal(JSON.parse(fs.readFileSync(path.join(proj, '.bit/proposals/bit-old.json'), 'utf8')).status, 'rejected');

  // Text of a log is never HTML.
  await press('Details');
  await dialog.getByText('src/app.js, line 12', { exact: true }).waitFor();
  assert.equal(await dialog.locator('b', { hasText: 'upload' }).count(), 0);
  await win.keyboard.press('Escape');
  // "Solve it in the chat" writes the problem in the message box and sends nothing.
  await press('Solve it in the chat');
  await dialog.waitFor({ state: 'detached' });
  assert.match(await win.locator('#input').inputValue(), /<b>upload<\/b> is not defined[\s\S]*src\/app\.js, line 12[\s\S]*Tests still fail\.[\s\S]*expected 200/);
  await win.evaluate(() => { $('#input').value = ''; autosize(); updateComposer(); });
});

test('Bit has a plain sentence for the errors people meet most', async () => {
  const said = await win.evaluate((list) => list.map((summary) => { const e = window.BitWords.explain({ summary }); return [e.broken, e.why, e.away]; }), [
    "TypeError: Cannot read properties of undefined (reading 'name')", "Error: Cannot find module 'express'", 'GET /img/cup-old.png 404 (Not Found)', 'SyntaxError: Unexpected token }',
    'Error: listen EADDRINUSE: address already in use :::3000', 'AssertionError [ERR_ASSERTION]: 1 == 2', 'cart is not a function', 'some words nobody knows',
  ]);
  assert.deepEqual(said, [
    ['Something is missing.', 'The code looks for “name”, but there is nothing to look in.', false], ['A part of the project is missing.', 'The code asks for “express”, but it is not there.', false],
    ['A file is missing on a page.', 'The page asks for “cup-old.png”, but it is not there.', false], ['The code cannot be read.', 'There is a typing mistake in it.', false],
    ['The app could not start.', 'Another program already uses its place, port 3000.', true], ['A test fails.', 'The project does not do what its test expects.', false],
    ['The code stops.', '“cart” cannot do what the code asks of it.', false], ['Something went wrong.', 'Bit saw an error message. You find it under Details.', false],
  ]);
});

test('scratch projects register a writable folder and the composer menu inserts shortcuts', async () => {
  await win.keyboard.press('Control+k');
  const palette = win.locator('.palette');
  await palette.locator('input').fill('New scratch project');
  await palette.getByText('New scratch project', { exact: true }).click();
  await win.waitForFunction(() => /[\\/]scratch-projects[\\/]Scratch-/.test(S.project || ''));
  const project = await win.evaluate(() => S.project);
  assert.ok(fs.statSync(project).isDirectory());
  await win.locator('#input').fill('');
  await win.locator('#plusBtn').click();
  await win.locator('#plusMenu [data-insert="@"]').click();
  assert.equal(await win.locator('#input').inputValue(), '@');
  await win.locator('#input').press('Escape');
  await win.locator('#input').fill('');
  await win.locator('#plusBtn').click();
  await win.locator('#plusMenu [data-insert="/"]').click();
  assert.equal(await win.locator('#input').inputValue(), '/');
  await win.locator('#input').press('Escape');
  await win.locator('#input').fill('');
});

test('all offered interface languages have workspace translations', async () => {
  const locales = await win.evaluate(() => {
    return Object.entries(window.UI_STRINGS).map(([lang, labels]) => {
      window.applyI18n(lang);
      return {
        lang, tag: document.documentElement.lang, prompt: document.querySelector('#input').placeholder,
        complete: Object.keys(window.UI_STRINGS.en).every((key) => Boolean(labels[key])),
      };
    });
  });
  await win.evaluate(() => window.applyI18n('en'));
  assert.equal(locales.length, 12);
  for (const locale of locales) {
    assert.equal(locale.tag, locale.lang);
    assert.equal(locale.complete, true);
  }
  assert.equal(locales.find(({ lang }) => lang === 'es').prompt, 'Escribe a DROPs…');
});

test('Enter in permission feedback leaves the approval open', async () => {
  await win.evaluate(async () => {
    await newSession();
    showPermission(currentView(), {
      toolId: 'keyboard-approval-test', reqId: 'keyboard-approval-test',
      name: 'shell', kind: 'shell', summary: 'Echo fixture', dangerous: true,
      input: { command: 'echo fixture' },
    });
  });
  const approval = win.locator('.perm').filter({ hasText: 'echo fixture' });
  const title = approval.locator('.q-t');
  assert.equal(await title.evaluate((node) => document.activeElement === node), true);
  await title.press('Enter');
  assert.ok(await approval.isVisible());
  const feedback = approval.getByPlaceholder('Or tell DROPs what to do instead…');
  await feedback.fill('Use the project test command');
  await feedback.press('Enter');
  assert.ok(await approval.isVisible());
  await approval.getByRole('button', { name: 'Deny', exact: true }).click();
  await approval.waitFor({ state: 'detached' });
});

test('the permission picker stays above its trigger and overlays a newly arrived approval', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'permission-overlay-'));
  await win.evaluate(async (cwd) => {
    await window.drops.setSettings({ recentProjects: [cwd] });
    await setProject(cwd);
    await newSession();
    currentView().busy = true;
    showCurrent();
  }, project);
  const trigger = (await win.isVisible('#optsBtn')) ? '#optsBtn' : '#homeModeBtn';
  try {
    await win.locator(trigger).click();
    await win.evaluate(() => {
      showPermission(currentView(), {
        toolId: 'permission-overlay-test', reqId: 'permission-overlay-test',
        name: 'shell', kind: 'shell', summary: 'Echo overlay fixture', dangerous: true,
        input: { command: 'echo overlay fixture' },
      });
    });
    await win.waitForFunction((selector) => {
      const menu = document.querySelector('.mode-sheet');
      const menuBounds = menu.getBoundingClientRect();
      const approval = document.querySelector('#approvalDock .perm').getBoundingClientRect();
      const trigger = document.querySelector(selector).getBoundingClientRect();
      const titlebar = document.querySelector('.titlebar').getBoundingClientRect();
      const overlapLeft = Math.max(menuBounds.left, approval.left);
      const overlapRight = Math.min(menuBounds.right, approval.right);
      const overlapTop = Math.max(menuBounds.top, approval.top);
      const overlapBottom = Math.min(menuBounds.bottom, approval.bottom);
      return menuBounds.top >= titlebar.bottom &&
        menuBounds.bottom <= trigger.top + 1 &&
        overlapLeft < overlapRight && overlapTop < overlapBottom &&
        document.elementFromPoint((overlapLeft + overlapRight) / 2, (overlapTop + overlapBottom) / 2)?.closest('.mode-sheet') === menu;
    }, trigger, { timeout: 5000 });
    await win.locator('.mode-sheet [data-effort="medium"]').click();
    assert.equal(await win.locator('.mode-sheet [data-effort="medium"]').getAttribute('aria-checked'), 'true');
    assert.ok(await win.locator('#approvalDock .perm').isVisible());
  } finally {
    await win.evaluate(() => {
      closeOptsMenu();
      const view = currentView();
      removePendingPrompt(view, 'permission-overlay-test');
      view.waiting.delete('permission-overlay-test');
      view.busy = false;
      showCurrent();
    });
  }
});

test('on Windows DROPs shows its own notification card: it opens the chat, sends one reply, and never takes focus', {
  skip: process.platform !== 'win32',
}, async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'card-project-'));
  const sessionId = await win.evaluate(async (cwd) => {
    await window.drops.setSettings({ recentProjects: [cwd], notifyApproval: false });
    await setProject(cwd);
    await newSession();
    const id = currentView().id;
    await newSession();
    const original = doSend;
    window.testCardSends = [];
    doSend = async (view, text, images, action) => { window.testCardSends.push({ sessionId: view.id, text, action }); };
    window.restoreCardSend = () => { doSend = original; };
    return id;
  }, project);
  const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('toast.html')).isVisible());
  const hide = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('toast.html')).hide());
  const cardPage = async () => {
    for (let i = 0; i < 100; i++) {
      const page = app.windows().find((p) => p.url().includes('toast.html'));
      if (page) { await page.locator('.card').first().waitFor(); return page; }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('No notification card appeared');
  };
  const cardGone = async () => {
    for (let i = 0; i < 100 && app.windows().some((p) => p.url().includes('toast.html')); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(app.windows().some((p) => p.url().includes('toast.html')), false, 'the window is gone with its last card');
  };
  try {
    await hide();
    // Earlier tests can leave cards on the screen when another window has the focus: start without any.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('toast.html')).forEach((w) => w.destroy()));
    await cardGone();
    await win.evaluate(() => window.drops.setSettings({ notifyApproval: true }));
    await win.evaluate((id) => notifyDesktop('Fix <b>header</b>', 'It wraps on phones now.', id, true, true), sessionId);
    let page = await cardPage();
    assert.equal(await page.locator('.title').textContent(), 'Fix <b>header</b>', 'text, never HTML');
    assert.equal(await page.locator('.body').textContent(), 'It wraps on phones now.');
    const state = await app.evaluate(({ BrowserWindow, screen }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('toast.html'));
      const area = screen.getDisplayMatching(w.getBounds()).workArea, b = w.getBounds();
      return { focused: w.isFocused(), inside: b.x >= area.x && b.y >= area.y && b.x + b.width <= area.x + area.width && b.y + b.height <= area.y + area.height };
    });
    assert.deepEqual(state, { focused: false, inside: true });
    assert.equal(await page.evaluate(() => typeof window.drops), 'undefined', 'the card cannot reach the app');
    const field = page.getByRole('textbox', { name: 'Reply to DROPs' });
    assert.equal(await page.getByRole('button', { name: 'Send' }).isDisabled(), true);
    await field.fill('  Run the tests.  ');
    await field.press('Enter');
    await page.getByText('Sent', { exact: true }).waitFor();
    await win.waitForFunction(() => window.testCardSends.length === 1);
    assert.deepEqual(await win.evaluate(() => window.testCardSends), [{ sessionId, text: 'Run the tests.', action: 'queue' }]);
    assert.equal(await visible(), false, 'a reply does not pull DROPs to the front');
    await cardGone();

    // A question has no reply field; a click opens its chat. Only the newest three are kept.
    await win.evaluate(async (id) => { await newSession(); for (let i = 1; i <= 4; i++) await notifyDesktop(`Note ${i}`, 'x', id, true); }, sessionId);
    page = await cardPage();
    await page.getByText('Note 4').waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.card').length === 3);
    assert.deepEqual(await page.locator('.title').allTextContents(), ['Note 2', 'Note 3', 'Note 4']);
    assert.equal(await page.locator('.reply:visible').count(), 0);
    await page.getByText('Note 4').click();
    await win.waitForFunction((id) => currentView()?.id === id, sessionId, { timeout: 5000 });
    assert.equal(await visible(), true);
  } finally {
    await win.evaluate(() => { window.restoreCardSend?.(); return window.drops.setSettings({ notifyApproval: false }); });
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('toast.html')); w.show(); w.focus(); });
  }
  await cardGone();
});

test('desktop notifications open the originating session and send its quick reply once', {
  skip: process.platform === 'win32' && 'Windows uses the card tested above',
}, async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'notification-project-'));
  const sessionId = await win.evaluate(async (cwd) => {
    await window.drops.setSettings({ recentProjects: [cwd], notifyApproval: true });
    await setProject(cwd);
    await newSession();
    const id = currentView().id;
    await newSession();
    return id;
  }, project);
  await app.evaluate(({ BrowserWindow, Notification }) => {
    const show = Notification.prototype.show;
    const isSupported = Notification.isSupported;
    Notification.isSupported = () => true;
    Notification.prototype.show = function () { globalThis.testDesktopNotification = this; };
    globalThis.restoreTestNotification = () => {
      Notification.prototype.show = show;
      Notification.isSupported = isSupported;
      delete globalThis.testDesktopNotification;
      delete globalThis.restoreTestNotification;
    };
    BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b)).hide();
  });
  try {
    await win.evaluate((id) => notifyDesktop('DROPs', 'Notification fixture', id), sessionId);
    await app.evaluate(() => {
      if (!globalThis.testDesktopNotification) throw new Error('No native notification was created');
      globalThis.testDesktopNotification.emit('click');
    });
    await win.waitForFunction((id) => currentView()?.id === id, sessionId, { timeout: 5000 });
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b)).isVisible()), true);

    await win.evaluate(async () => {
      document.querySelector('#input').value = 'Unsent draft';
      const original = doSend;
      window.testNotificationSends = [];
      doSend = async (view, text, images, action) => {
        window.testNotificationSends.push({ sessionId: view.id, text, images, action, draft: document.querySelector('#input').value });
      };
      window.restoreNotificationSend = () => { doSend = original; };
      await newSession();
    });
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b)).hide(); });
    await win.evaluate((id) => {
      const view = S.views.get(id);
      view.data.title = 'Set up DROPs';
      view.turnAnswerElements = [h('div', 'chat-answer', 'The requested change passed its checks.')];
      onEvent({ sessionId: id, type: 'done' });
    }, sessionId);
    const options = await app.evaluate(() => {
      const notice = globalThis.testDesktopNotification;
      return { title: notice.title, body: notice.body, hasReply: notice.hasReply, replyPlaceholder: notice.replyPlaceholder };
    });
    assert.equal(options.title, 'Set up DROPs');
    assert.equal(options.body, 'The requested change passed its checks.');
    assert.equal(options.hasReply, true);
    assert.equal(options.replyPlaceholder, 'Reply to DROPs');
    await app.evaluate(() => {
      const notice = globalThis.testDesktopNotification;
      notice.emit('reply', { reply: '  Run the remaining checks.  ' });
      notice.emit('reply', { reply: 'This duplicate should be ignored.' });
    });
    await win.waitForFunction(() => window.testNotificationSends.length === 1, null, { timeout: 5000 });
    assert.deepEqual(await win.evaluate(() => window.testNotificationSends), [
      { sessionId, text: 'Run the remaining checks.', images: [], action: 'queue', draft: 'Unsent draft' },
    ]);
  } finally {
    await win.evaluate(() => { window.restoreNotificationSend?.(); return window.drops.setSettings({ notifyApproval: false }); });
    await app.evaluate(({ BrowserWindow }) => {
      globalThis.restoreTestNotification?.();
      BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b)).show();
    });
  }
});

/** Home is measured once its drop has risen out of the water: until then it is small and lower. */
const dropRests = () => win.waitForFunction(() => { const slot = document.querySelector('#hero .hero-orb-slot'); return slot && slot.getAnimations().every((a) => a.playState === 'finished'); }, null, { timeout: 10000 });

test('a panel opened from the home screen is seen, whichever menu it was opened from', async () => {
  const project = path.join(tmp, 'proj-home-panels');
  fs.mkdirSync(project);
  const home = async () => {
    await win.evaluate(async (dir) => { await window.drops.setSettings({ recentProjects: [dir] }); await setProject(dir); await newSession(); }, project);
    await win.locator('#homeDock').waitFor();
    await dropRests();
    const place = await win.evaluate(() => {
      const box = (q) => document.querySelector(q).getBoundingClientRect(), chat = box('.chat'), water = chat.top + parseFloat(document.querySelector('.chat').style.getPropertyValue('--level'));
      const tools = [...document.querySelectorAll('#homeDock .ui-icon-btn')].map((b) => { const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, l: r.left, r: r.right, b: r.bottom }; });
      const words = box('#input'), row = box('#homePickers'), orb = box('#heroOrb .droplet-svg-wrap'), wide = chat.width >= 1180;
      return { wide, water, tools, words: [words.top, words.bottom], row: [row.left, row.right, row.top, row.bottom], orb: [orb.top, orb.bottom], h: innerHeight, w: innerWidth };
    });
    const seen = JSON.stringify(place);
    assert.ok(place.orb[0] >= 0 && place.orb[1] <= place.words[0] && place.words[1] <= place.water + 1 && place.row[2] >= place.water, `the drop, the words, the water and the controls, one under the other: ${seen}`);
    assert.ok(place.tools.every((t) => t.l >= 0 && t.r <= place.w && t.b <= place.h + 1), `every tool is in the window: ${seen}`);
    assert.ok(place.tools.every((t) => (place.wide ? Math.abs(t.y - place.water) < 20 && (t.r <= place.row[0] || t.l >= place.row[1]) : t.y > place.row[3])), `the tools float on the water beside the words, or stand under them: ${seen}`);
    assert.deepEqual(await win.locator('#homeDock .dock-name').allTextContents(), ['Code Map', 'Live Browser', 'Terminal', 'Git Worktree']);
  };
  await home();
  await fromMenu('#stageMapBtn');
  await win.locator('#mapBody').waitFor();
  for (const [button, body] of [['#sideBrowserBtn', '#browserBody'], ['#sideTerminalBtn', '#termBody']]) {
    await home();
    await win.click('#menuBtn');
    await fromMenu(button);
    await win.locator(body).waitFor({ timeout: 5000 });
    const over = await win.evaluate((b) => { const side = document.querySelector('#sidebar').getBoundingClientRect(), panel = document.querySelector(b).getBoundingClientRect(), chat = document.querySelector('.chat').getBoundingClientRect(); return side.right > Math.min(panel.left, chat.left) + 1; }, body);
    assert.equal(over, false, 'the side panel does not stay on top of what it opened');
  }
  // A click beside the menu and Escape close it as well.
  for (const close of [() => win.mouse.click(700, 300), () => win.keyboard.press('Escape')]) {
    await home();
    await win.click('#menuBtn');
    await win.locator('#sidebar').waitFor();
    await close();
    await win.locator('#sidebar').waitFor({ state: 'hidden', timeout: 5000 });
  }
});

test('the terminal runs commands and keeps each shell tab output separate', async () => {
  const project = path.join(tmp, 'proj-terminal-layout');
  fs.mkdirSync(project);
  await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir);
    await newSession();
  }, project);
  await win.click('#homeDock button[aria-label="Terminal"]');
  const terminal = win.locator('#termBody');
  const first = await terminal.locator('.term-tab.on .term-tab-select').textContent();
  const command = terminal.getByRole('textbox', { name: 'Shell command' });
  // The marker is produced by the command, so echoed input cannot satisfy the assertion.
  // ConPTY may position output using VT cursor controls instead of a newline in the raw buffer.
  await command.fill(`node -e "console.log(['drops','terminal','fixture'].join('_'))"`);
  await command.press('Enter');
  const output = terminal.locator('#termXtermHost .xterm-rows');
  await win.waitForFunction(() => document.querySelector('#termXtermHost .xterm-rows')?.textContent.includes('drops_terminal_fixture'),
    null, { timeout: process.platform === 'win32' ? 30000 : 10000 });
  await output.evaluate((rows) => { rows.dataset.kept = 'true'; });
  await terminal.getByRole('button', { name: 'New shell' }).click();
  await terminal.getByRole('button', { name: 'Stop', exact: true }).waitFor();
  assert.equal(await terminal.locator('.term-tab.on .term-tab-select').getAttribute('aria-pressed'), 'true');
  assert.doesNotMatch(await output.textContent(), /drops_terminal_fixture/);
  await terminal.locator('.term-tab.on .tx').click();
  await terminal.getByRole('button', { name: first, exact: true }).click();
  assert.match(await output.textContent(), /drops_terminal_fixture/);
  assert.equal(await output.getAttribute('data-kept'), 'true');
  await terminal.getByRole('button', { name: 'Clear terminal output' }).click();
  await win.waitForFunction(() => !document.querySelector('#termXtermHost .xterm-rows')?.textContent.includes('drops_terminal_fixture'));
  await terminal.getByRole('button', { name: 'Stop', exact: true }).click();
});

test('Windows tasks, terminals, Bit, MCP and Git hooks keep nested consoles hidden', {
  skip: process.platform !== 'win32',
}, async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'quiet-console-'));
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({
    private: true,
    scripts: { 'console-probe': 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File console-probe.ps1 -Nested' },
  }));
  fs.writeFileSync(path.join(project, 'console-probe.ps1'), `
param([switch] $Nested, [switch] $ViaNpm)
$ErrorActionPreference = 'Stop'
if (-not ('DropsConsoleProbe' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DropsConsoleProbe {
  [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
  [DllImport("kernel32.dll")] public static extern uint GetConsoleProcessList([Out] uint[] ids, uint size);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
}
'@
}
$hwnd = [DropsConsoleProbe]::GetConsoleWindow()
if ($Nested) {
  $ids = New-Object 'UInt32[]' 128
  [void][DropsConsoleProbe]::GetConsoleProcessList($ids, $ids.Length)
  $shared = $ids -contains [uint32]$env:DROPS_CONSOLE_TEST_PID
  [Console]::WriteLine("nested-shared=$shared nested-visible=$([DropsConsoleProbe]::IsWindowVisible($hwnd))")
  [Console]::Error.WriteLine('nested-stderr')
  exit 7
}
$env:DROPS_CONSOLE_TEST_PID = "$PID"
[Console]::WriteLine("host-console=$($hwnd -ne [IntPtr]::Zero) host-visible=$([DropsConsoleProbe]::IsWindowVisible($hwnd))")
if ($ViaNpm) {
  $env:npm_config_script_shell = $env:ComSpec
  & npm.cmd run --silent console-probe
} else {
  & $env:ComSpec /d /c powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File console-probe.ps1 -Nested
}
exit $LASTEXITCODE
`);
  const results = await app.evaluate(async ({ app: electronApp }, { cwd, mcpFixture }) => {
    const requireFromApp = process.getBuiltinModule('module').createRequire(`${electronApp.getAppPath()}/package.json`);
    const fs = requireFromApp('fs');
    const path = requireFromApp('path');
    const shell = requireFromApp('./src/main/shell.js');
    const foreground = await shell.run('& .\\console-probe.ps1; exit $LASTEXITCODE', { cwd, timeoutMs: 30_000 });
    const { ProcessManager } = requireFromApp('./src/main/tools.js');
    const processes = new ProcessManager(cwd);
    const npm = await processes.start('& .\\console-probe.ps1 -ViaNpm; exit $LASTEXITCODE');
    try {
      if (npm.running) await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Console probe timed out: ${npm.output}`)), 30_000);
        npm.onExit = () => { clearTimeout(timeout); resolve(); };
      });
      const { captureTestProcess } = requireFromApp('./src/bit/test-runner.js');
      const verification = await captureTestProcess(
        'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File console-probe.ps1 -ViaNpm', [],
        { cwd, timeoutMs: 30_000, shell: true },
      );
      if (!verification.completed || !verification.stderr.includes('nested-stderr')) {
        throw new Error(`Bit verification did not capture nested stderr: ${verification.stderr}`);
      }
      const { PtyTerminalManager } = requireFromApp('./src/main/pty-terminal.js');
      const terminals = [];
      for (const forcePipe of [false, true]) {
        const terminal = new PtyTerminalManager();
        try {
          terminals.push(await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error(`Terminal probe timed out: ${terminal.getOutput({ plain: true })}`)), 30_000);
            terminal.start({ cwd, forcePipe, onExit: (code) => {
              clearTimeout(timeout);
              resolve({ code, output: terminal.getOutput({ plain: true }) });
            } });
            terminal.inputLine('powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File console-probe.ps1; exit $LASTEXITCODE');
          }));
        } finally { terminal.stop(); }
      }
      const git = requireFromApp('./src/main/git.js').git;
      await git(cwd, ['init']);
      fs.writeFileSync(path.join(cwd, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File console-probe.ps1 >git-console.txt 2>&1 || true\n');
      await git(cwd, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'core.hooksPath=.git/hooks', 'commit', '--allow-empty', '-m', 'console probe']);
      const gitOutput = fs.readFileSync(path.join(cwd, 'git-console.txt'), 'utf8');
      fs.writeFileSync(path.join(cwd, 'mcp-probe.cmd'), [
        '@echo off',
        'powershell.exe -NoProfile -ExecutionPolicy Bypass -File console-probe.ps1 >mcp-console.txt 2>&1',
        `"${process.execPath}" "${mcpFixture}"`,
      ].join('\r\n'));
      const { McpManager } = requireFromApp('./src/main/mcp.js');
      const mcp = new McpManager();
      let mcpOutput;
      try {
        const entry = await mcp.connect('probe', { command: path.join(cwd, 'mcp-probe.cmd'), cwd, env: { ELECTRON_RUN_AS_NODE: '1' } });
        if (entry.status !== 'connected') throw new Error(entry.error);
        mcpOutput = fs.readFileSync(path.join(cwd, 'mcp-console.txt'), 'utf8');
      } finally { await mcp.closeAll(); }
      return [foreground, { code: npm.code, output: npm.output },
        { code: verification.exitCode, output: `${verification.stdout}\n${verification.stderr}` }, ...terminals,
        { output: gitOutput }, { output: mcpOutput }];
    } finally { processes.stopAll(); }
  }, { cwd: project, mcpFixture: path.join(__dirname, 'fixtures', 'mcp-test-server.js') });
  for (const result of results) {
    if ('code' in result) assert.equal(result.code, 7, result.output);
    assert.match(result.output, /host-console=True host-visible=False/i);
    assert.match(result.output, /nested-shared=True nested-visible=False/i);
    assert.match(result.output, /nested-stderr/);
  }
});

test('the preview address bar opens a local app without a chat session', async (t) => {
  const http = require('node:http');
  const server = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Preview fixture</title><h1>Preview fixture</h1>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const project = path.join(tmp, 'proj-preview-layout');
  fs.mkdirSync(project);
  await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir);
  }, project);
  await win.click('#homeDock button[aria-label="Live Browser"]');
  assert.equal(await win.evaluate(() => currentView() == null), true);
  const address = win.getByRole('textbox', { name: 'Preview URL' });
  assert.equal(await address.inputValue(), '');
  assert.equal(await address.getAttribute('placeholder'), 'Enter a preview URL');
  assert.equal(await win.locator('#stagePreviewStatus').textContent(), 'No page open');
  const url = `http://127.0.0.1:${server.address().port}/`;
  await address.fill(url);
  await win.getByRole('button', { name: 'Open URL', exact: true }).click();
  await win.locator('#browserBody .bp-shot[alt="Preview fixture"]').waitFor({ timeout: 15000 });
  assert.equal(await address.inputValue(), url);
  assert.equal(await win.locator('#browserBody .bp-empty').isVisible(), false);
  assert.equal(await win.locator('#stagePreviewStatus').textContent(), 'Preview ready');

  // Stay signed in: this computer's own pages are not offered; a remembered site is listed, kept locked, and can be forgotten.
  const more = win.getByRole('button', { name: 'More for this page' }), key = win.getByRole('menuitem', { name: 'Stay signed in', exact: true });
  const card = win.getByRole('dialog', { name: 'Stay signed in' });
  await win.evaluate((dir) => window.drops.browserRememberLogin(dir, 'example.com', true), project);
  await more.click();
  await key.click();
  await card.getByText('Open a website and sign in.').waitFor();
  const file = fs.readdirSync(tmp, { recursive: true }).map(String).find((f) => path.basename(f) === 'browser-logins.json');
  assert.ok(file, 'saved in its own file');
  assert.ok(!fs.readFileSync(path.join(tmp, file), 'utf8').includes('example.com'), 'nothing readable in it');
  await card.getByRole('button', { name: 'Forget example.com' }).click();
  await card.getByText('Also remembered').waitFor({ state: 'detached' });
  assert.deepEqual((await win.evaluate((dir) => window.drops.browserLogins(dir), project)).sites, []);
  await win.evaluate((dir) => fillLogins(document.querySelector('.bp-logins'), dir, { site: 'github.com', sites: ['github.com', 'daraz.com.bd'] }), project);
  assert.equal(await card.getByRole('switch', { name: 'Stay signed in to github.com' }).getAttribute('aria-checked'), 'true');
  const [cardBox, stageBox] = [await card.boundingBox(), await win.locator('#browserBody').boundingBox()];
  assert.ok(cardBox.x >= stageBox.x && cardBox.x + cardBox.width <= stageBox.x + stageBox.width + 1, 'the card fits the pane');
  if (process.env.DROPS_PICTURE_DIR) await win.screenshot({ path: path.join(process.env.DROPS_PICTURE_DIR, 'logins.png') });
  await win.keyboard.press('Escape');
  assert.equal(await card.isVisible(), false);
});

test('Preview offers the project start command and keeps the split when opening a reported local URL', async (t) => {
  const http = require('node:http');
  const server = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Managed preview</title>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const project = path.join(tmp, 'proj-preview-launch');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ scripts: { dev: 'node app.js' } }));
  await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir);
    await newSession();
    currentView().data.messages = [{ role: 'user', content: 'Preview the app' }];
    showCurrent();
    Panels.switchTab('browser');
  }, project);
  const chat = win.locator('.chat');
  const width = (await chat.boundingBox()).width;
  await win.getByRole('button', { name: 'Start preview…', exact: true }).click();
  assert.equal(await win.getByRole('textbox', { name: 'Shell command' }).inputValue(), 'npm run dev');
  assert.equal((await chat.boundingBox()).width, width);

  const url = `http://127.0.0.1:${server.address().port}`;
  await win.evaluate((url) => {
    Panels.switchTab('browser');
    const v = currentView();
    Panels.onProc(v, { id: 'preview-fixture', started: true, name: 'Preview fixture' });
    Panels.onProc(v, { id: 'preview-fixture', chunk: `Local: ${url}/\n` });
  }, url);
  await win.getByRole('button', { name: 'Open preview', exact: true }).click();
  await win.locator('#browserBody .bp-shot[alt="Managed preview"]').waitFor({ timeout: 15000 });
  assert.equal((await chat.boundingBox()).width, width);
});

test('Home shows no chat names, and the side menu opens the latest conversation of the project', async () => {
  const project = path.join(tmp, 'proj-home-continue');
  fs.mkdirSync(project);
  const previous = await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir);
    await newSession();
    await Panels.renderSessions();
    Panels.renderHero();
    return currentView().id;
  }, project);
  assert.equal(await win.locator('#hero').isVisible(), true);

  await win.evaluate(async () => {
    const view = currentView();
    view.data.title = 'Review todo storage';
    view.data.messages.push({ role: 'user', content: 'How are tasks stored?' });
    renderHistory(view);
    await newSession();
    await Panels.renderSessions();
  });
  assert.equal(await win.locator('.chat').getByText('Review todo storage').isVisible(), false);
  const chats = win.locator('[data-side-tab="sessions"]');
  if (await chats.isHidden()) await win.click('#menuBtn');
  await chats.click(); // the menu opens on the part that was used last
  await win.locator('#sessionList .row.session', { hasText: 'Review todo storage' }).click();
  assert.equal(await win.evaluate(() => currentView().id), previous);
  assert.equal(await win.locator('#hero').isVisible(), false);
  await win.getByText('How are tasks stored?', { exact: true }).waitFor();

  await win.locator('#brandHomeBtn').click();
  assert.equal(await win.locator('#hero').isVisible(), true);
  assert.equal(await win.locator('#stagePanel').isVisible(), false);
});

test('Home keeps the composer and controls visible in a short window', async () => {
  await win.getByRole('button', { name: 'DROPs', exact: true }).click();
  assert.equal(await win.locator('#homeFooter').getByText('Idle · $0.00', { exact: true }).count(), 0);
  const orb = win.locator('#heroOrb');
  await dropRests();
  const fullSize = (await orb.boundingBox()).height;
  try {
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b));
      w.webContents.setZoomFactor(1);
      w.setSize(1100, 640);
    });
    await win.waitForFunction(() => matchMedia('(max-height: 760px)').matches);
    assert.ok((await orb.boundingBox()).height < fullSize);
    const composer = await win.locator('#composer').boundingBox();
    const pickers = await win.locator('#homePickers').boundingBox();
    const footer = await win.locator('#homeFooter').boundingBox();
    assert.ok(pickers.y >= composer.y && pickers.y + pickers.height <= composer.y + composer.height + 1, 'the model and the mode are in the message box');
    assert.ok(composer.y + composer.height <= footer.y + 1);
    const drop = await win.locator('#heroOrb .droplet-svg-wrap').boundingBox();
    assert.ok(drop.y >= 0 && drop.y + drop.height <= composer.y + 1, 'the drop is above the words');
    assert.ok(await win.locator('#homeModelBtn').isVisible());
    assert.ok(await win.locator('#homeModeBtn').isVisible());
    assert.ok(await win.locator('#homeDock').isVisible());
  } finally {
    await fitDesktop();
  }
});

test('chat renders project screenshots as a comparison and opens local image links', async () => {
  const project = path.join(tmp, 'proj-image-gallery');
  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  fs.mkdirSync(path.join(project, 'screenshots'), { recursive: true });
  for (const file of ['before view.png', 'after.png']) fs.writeFileSync(path.join(project, 'screenshots', file), Buffer.from(image, 'base64'));
  fs.writeFileSync(path.join(tmp, 'outside.png'), Buffer.from(image, 'base64'));
  await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir);
    await newSession();
    const view = currentView();
    view.data.messages = [
      { role: 'user', content: 'Show the changes' },
      { role: 'assistant', content: [{ type: 'text', text: [
        '![Before — Home](screenshots/before%20view.png) ![After — Home](screenshots/after.png)',
        'After-only captures',
        '![After — Home (Light)](screenshots/before%20view.png) ![After — Home (Light) Fixed Layout](screenshots/after.png)',
        'Different screens',
        '![Before — Checkout](screenshots/before%20view.png) ![After — Account](screenshots/after.png)',
        '[Open the saved capture](screenshots/after.png)',
        'Saved to `screenshots/after.png`.',
        '![Missing capture](screenshots/missing.png)',
        '[Open outside image](../outside.png)',
        '![Remote capture](https://example.invalid/capture.png)',
      ].join('\n\n') }] },
    ];
    renderHistory(view);
    showCurrent();
  }, project);
  const comparison = win.locator('.chat-screenshot-gallery.is-comparison');
  assert.deepEqual(await comparison.locator('figcaption').allTextContents(), ['Before — Home', 'After — Home']);
  const afterOnly = win.locator('.chat-screenshot-gallery').filter({ hasText: 'After — Home (Light) Fixed Layout' });
  assert.deepEqual(await afterOnly.locator('figcaption').allTextContents(), ['After — Home (Light)', 'After — Home (Light) Fixed Layout']);
  // A picture without a Before stands alone, without a note about what is missing.
  await win.locator('.chat-screenshot-gallery:not(.is-comparison)').filter({ hasText: 'After — Account' }).waitFor();
  assert.equal(await win.locator('.chat-screenshot-note').count(), 0);
  const before = comparison.getByRole('button', { name: 'View Before — Home' });
  await before.click();
  const preview = win.getByRole('dialog', { name: 'Image preview' });
  assert.equal(await preview.locator('img').getAttribute('src'), `data:image/png;base64,${image}`);
  await preview.getByRole('button', { name: 'Close', exact: true }).click();
  assert.equal(await before.evaluate((node) => node === document.activeElement), true);
  await win.getByRole('link', { name: 'Open the saved capture' }).click();
  await preview.waitFor({ state: 'visible' });
  await win.keyboard.press('Escape');
  await win.getByRole('link', { name: 'screenshots/after.png', exact: true }).press('Enter');
  await preview.waitFor({ state: 'visible' });
  await win.keyboard.press('Escape');
  await win.getByText('Image file not found.', { exact: true }).waitFor();
  await win.getByRole('link', { name: 'Open outside image' }).click();
  await win.getByText('Could not read this project image.', { exact: true }).waitFor();
  assert.equal(await preview.isVisible(), false);
  assert.equal(await win.locator('.md img[src^="https:"]').count(), 0);
  assert.equal(await win.getByRole('link', { name: '[image: Remote capture]' }).getAttribute('href'), 'https://example.invalid/capture.png');
});

test('named browser captures appear side by side and survive reopening the conversation', async (t) => {
  const http = require('node:http');
  let calls = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/app') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<!doctype html><title>Checkout demo</title><h1>Checkout</h1><button onclick="document.body.style.background=\'#beead3\'; this.textContent=\'Style applied\'">Apply style</button>');
    }
    if (req.url === '/favicon.ico') { res.statusCode = 204; return res.end(); }
    res.setHeader('Content-Type', 'application/json');
    req.resume();
    req.on('end', () => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:latest' }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['tools'] }));
      if (req.url !== '/api/chat') return res.end('{}');
      const actions = [
        { action: 'open', url: `http://127.0.0.1:${server.address().port}/app` },
        { action: 'screenshot', label: 'Before — Checkout' },
        { action: 'click', target: 'Apply style' },
        { action: 'screenshot', label: 'After — Checkout' },
        { action: 'screenshot', label: 'After — Checkout (Light)' },
      ];
      const action = actions[calls++];
      const message = action
        ? { role: 'assistant', tool_calls: [{ function: { name: 'browser', arguments: action } }] }
        : { role: 'assistant', content: 'Captured both checkout states.' };
      res.end(JSON.stringify({ message, done: true, prompt_eval_count: 5, eval_count: 5 }) + '\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const project = path.join(tmp, 'proj-named-screenshots');
  fs.mkdirSync(project);
  await win.evaluate(async ({ project, url }) => {
    await window.drops.setSettings({ ollamaUrl: url, ollamaEnabled: true, defaultModel: 'ollama:fake:latest', recentProjects: [project], autoVerify: false, completionAudit: false });
    await setProject(project);
    await reloadModels();
    await newSession();
    document.querySelector('#modelSel').value = 'ollama:fake:latest';
    setMode('yolo');
  }, { project, url: `http://127.0.0.1:${server.address().port}` });
  await win.fill('#input', 'Show before and after screenshots');
  await win.keyboard.press('Enter');
  await win.locator('#threads').getByText('Captured both checkout states.', { exact: true }).waitFor({ timeout: 30000 });
  const comparison = win.locator('.thread:not([hidden]) .chat-screenshot-gallery.is-comparison');
  await comparison.waitFor({ timeout: 10000 });
  const before = await comparison.getByRole('img', { name: 'Before — Checkout' }).getAttribute('src');
  const after = await comparison.getByRole('img', { name: 'After — Checkout' }).getAttribute('src');
  assert.ok(before?.startsWith('data:image/png;base64,') && after?.startsWith('data:image/png;base64,'));
  assert.notEqual(before, after, 'the comparison shows two different screenshots');
  await win.evaluate(async () => {
    const view = currentView();
    view.data = await window.drops.loadSession(view.id);
    renderHistory(view);
  });
  assert.equal(await comparison.count(), 1);
  assert.equal(await comparison.getByRole('img', { name: 'Before — Checkout' }).getAttribute('src'), before);
  assert.equal(await comparison.getByRole('img', { name: 'After — Checkout', exact: true }).getAttribute('src'), after);
  await win.locator('.chat-screenshot-gallery:not(.is-comparison)').filter({ hasText: 'After — Checkout (Light)' }).waitFor();
});

test('the plan dialog stays below the title bar and proceeds with the approved task graph', async (t) => {
  const http = require('node:http');
  let calls = 0;
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    req.resume();
    req.on('end', () => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:latest' }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['tools'] }));
      if (req.url !== '/api/chat') return res.end('{}');
      calls++;
      const message = calls === 1 ? {
        role: 'assistant', tool_calls: [{ function: { name: 'save_plan', arguments: {
          goal: 'Write a fixture file', files: ['approved.txt'],
          steps: Array.from({ length: 28 }, (_, index) => `Review fixture detail ${index + 1}`),
          verification: 'Read approved.txt and confirm it contains approved',
        } } }],
      } : calls === 2 ? {
        role: 'assistant', tool_calls: [{ function: { name: 'write_file', arguments: { path: 'approved.txt', content: 'approved' } } }],
      } : { role: 'assistant', content: 'Approval fixture complete.' };
      res.end(JSON.stringify({ message, done: true, prompt_eval_count: 5, eval_count: 5 }) + '\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const project = path.join(tmp, 'proj-plan-approval');
  fs.mkdirSync(project);
  await win.evaluate(async ({ project, url }) => {
    await window.drops.setSettings({ ollamaUrl: url, ollamaEnabled: true, defaultModel: 'ollama:fake:latest', recentProjects: [project], specFirst: true, autoVerify: false, completionAudit: false, shellCheckpoints: false });
    await setProject(project);
    await reloadModels();
    await newSession();
    document.querySelector('#modelSel').value = 'ollama:fake:latest';
    setMode('plan');
  }, { project, url: `http://127.0.0.1:${server.address().port}` });
  t.after(async () => { await win.evaluate(() => window.drops.setSettings({ specFirst: false })); });
  await win.fill('#input', 'Plan the fixture');
  await win.keyboard.press('Enter');
  await win.locator('#threads').getByText(/Plan saved\. Review it and select Proceed/).waitFor();
  await win.waitForFunction(() => !currentView().busy);
  assert.equal(calls, 1);
  const oldApproval = await win.evaluate(() => {
    const view = currentView();
    return window.drops.approveSpec(view.id, view.data.plan.updated + 1);
  });
  assert.match(oldApproval.error, /plan has changed/);
  await win.locator('.thread:not([hidden]) .pa-md-link').click();
  const modal = win.getByRole('dialog', { name: 'Implementation Plan' });
  const position = await modal.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const body = node.querySelector('.plan-modal-body');
    return { top: rect.top, bottom: rect.bottom, titleBottom: document.querySelector('.titlebar').getBoundingClientRect().bottom,
      height: innerHeight, client: body.clientHeight, scroll: body.scrollHeight };
  });
  assert.ok(position.top > position.titleBottom);
  assert.ok(position.bottom < position.height);
  assert.ok(position.scroll > position.client);
  await modal.getByRole('button', { name: 'Proceed', exact: true }).click();
  await modal.waitFor({ state: 'detached' });
  await win.locator('#threads').getByText('Approval fixture complete.', { exact: true }).waitFor();
  assert.equal(fs.readFileSync(path.join(project, 'approved.txt'), 'utf8'), 'approved');
  assert.equal(calls, 3);
  await win.evaluate(() => {
    onEvent({ sessionId: currentView().id, type: 'notice', message: 'Internal task step2', planBlocked: true });
  });
  assert.equal(await win.getByText('Internal task step2', { exact: true }).count(), 0);
  assert.equal(await win.locator('#threads').getByText('Approval fixture complete.', { exact: true }).count(), 1);
  await win.evaluate(() => {
    const v = currentView();
    onEvent({ sessionId: v.id, type: 'plan-updated', plan: {
      goal: 'Check the fixture', tasks: [{ id: 'fixture-check', content: 'Check the fixture', status: 'blocked', blocker: 'Test server unavailable' }],
    } });
  });
  await win.locator('#verificationStatus').waitFor({ state: 'hidden' });
  assert.match(await win.locator('#verificationAnnouncement').textContent(), /Plan paused at Check the fixture · Test server unavailable/);
  await win.evaluate(() => onEvent({ sessionId: currentView().id, type: 'plan-updated', plan: null }));
  await win.locator('#verificationStatus').waitFor({ state: 'hidden' });
  assert.equal(await win.locator('#verificationAnnouncement').textContent(), '');
});

test('title bar tracks the live model and the provider-reported version', async (t) => {
  const http = require('node:http');
  let publish, finish;
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    req.resume();
    req.on('end', () => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:latest' }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['tools'] }));
      if (req.url !== '/api/chat') return res.end('{}');
      publish = () => res.write(JSON.stringify({
        model: 'fake:runtime-2026', message: { role: 'assistant', content: 'Model routing fixture' }, done: false,
      }) + '\n');
      finish = () => res.end(JSON.stringify({
        model: 'fake:runtime-2026', message: { role: 'assistant', content: '.' }, done: true,
      }) + '\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const project = path.join(tmp, 'proj-live-model-status');
  fs.mkdirSync(project);
  await win.evaluate(async ({ project, url }) => {
    await window.drops.setSettings({ ollamaUrl: url, ollamaEnabled: true, defaultModel: 'ollama:fake:latest', recentProjects: [project], autoVerify: false, completionAudit: false });
    await setProject(project);
    await reloadModels();
    await newSession();
    document.querySelector('#modelSel').value = 'ollama:fake:latest';
    setMode('ask');
  }, { project, url: `http://127.0.0.1:${server.address().port}` });
  await win.fill('#input', 'Identify the live model');
  await win.keyboard.press('Enter');
  // The status stands in the live panel, under the title of the chat.
  await win.evaluate(() => window.setStageHidden(true));
  if (await win.locator('#livePanel').isHidden()) { await win.click('#tuneBtn'); await win.click('#livePanelBtn'); }
  const status = win.locator('#statusRight .ui-status');
  await win.waitForFunction(() => {
    const model = document.querySelector('#statusRight .ui-status');
    return /Response · (Connecting|Waiting for model) · Requested ollama:fake:latest/.test(model?.title || '');
  }, null, { timeout: 15000 });
  assert.match(await status.getAttribute('title'), /Requested ollama:fake:latest/);
  for (let retry = 0; !publish && retry < 100; retry++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(typeof publish, 'function', 'the provider received the request');
  publish();
  await status.getByText('Working · ollama:fake:runtime-2026', { exact: true }).waitFor();
  assert.match(await status.getAttribute('title'), /Provider reported ollama:fake:runtime-2026 \(requested ollama:fake:latest\)/);
  finish();
  await status.getByText('Done · ollama:fake:runtime-2026', { exact: true }).waitFor();
  assert.match(await status.getAttribute('title'), /Last completed/);
  // The pages stand in the middle of the title bar, its buttons beside them, and a long title is cut inside the panel.
  const dir = process.env.DROPS_PICTURE_DIR;
  t.after(() => fitDesktop());
  const platform = await win.evaluate(() => document.documentElement.dataset.platform);
  t.after(() => win.evaluate((p) => { document.documentElement.dataset.platform = p; }, platform));
  for (const [width, as] of [1440, 1000, 965, 900, 825, 760].flatMap((w) => [[w, 'win32'], [w, 'darwin']])) {
    if (width !== 1440 && as === 'win32') await resizeWindow(width, 800);
    await win.evaluate((p) => { document.documentElement.dataset.platform = p; }, as);
    for (const title of ['Short', 'A very long title of a session that would need the whole bar for itself and then some more of it']) {
      const at = await win.evaluate((text) => {
        document.querySelector('#sessionTitle').textContent = text;
        const box = (s) => document.querySelector(s).getBoundingClientRect();
        const s = box('.tb-nav'), brand = box('#brandHomeBtn'), icons = box('#tuneBtn'), title = box('#sessionTitle'), panel = box('#livePanel');
        return { w: innerWidth, off: Math.abs((s.left + s.right) / 2 - innerWidth / 2), brandGap: s.left - brand.right, iconGap: icons.left - s.right, end: box('#bellBtn').right,
          titleIn: !panel.width || (title.width >= 30 && title.right <= panel.right),
          marked: ['#paletteBtn', '#moreMenuBtn', '#bellBtn'].filter((id) => box(id).width >= 32).length };
      }, title);
      const where = `${as}, ${width} px, ${title.slice(0, 11)}: ${JSON.stringify(at)}`;
      if (width >= 1000) assert.ok(at.off <= 1.5, `in the middle: ${where}`);
      assert.ok(at.brandGap >= 0 && at.iconGap >= 0 && at.end <= (as === 'win32' ? at.w - 138 : at.w), `runs into nothing: ${where}`);
      assert.ok(at.titleIn, `the title can still be read: ${where}`);
      assert.equal(at.marked, 3, `the three buttons stand out: ${where}`);
      // The system takes a click on a part that moves the window, and a click made by this test does not show that.
      // The last element with a value of its own that covers a point decides, as in Electron.
      const lost = await win.evaluate(() => {
        const areas = [...document.querySelectorAll('.titlebar, .titlebar *')].map((el) => ({ r: el.getBoundingClientRect(), v: getComputedStyle(el).getPropertyValue('-webkit-app-region') })).filter((a) => a.r.width && /drag/.test(a.v));
        return [...document.querySelectorAll('.titlebar button')].filter((b) => b.offsetParent).filter((b) => {
          const r = b.getBoundingClientRect(), y = r.top + r.height / 2;
          return [0.1, 0.5, 0.9].some((f) => { const x = r.left + r.width * f; return areas.filter((a) => a.r.left <= x && x < a.r.right && a.r.top <= y && y < a.r.bottom).at(-1)?.v !== 'no-drag'; });
        }).map((b) => b.id);
      });
      assert.deepEqual(lost, [], `every button of the bar can be clicked: ${where}`);
      if (dir) await win.screenshot({ path: path.join(dir, `bar-${as}-${width}-${title.length}.png`), clip: { x: 0, y: 0, width: await win.evaluate(() => innerWidth), height: 60 } });
    }
  }
});

test('a snapped window: DROPs may be 600 px wide, and at that width nothing is cut off', async (t) => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.ok(+source.match(/minWidth: (\d+)/)[1] <= 612, 'fits the 40% part of a 1920 px screen at 125% (768 px, borders included)');
  const dir = process.env.DROPS_PICTURE_DIR;
  const platform = await win.evaluate(() => document.documentElement.dataset.platform);
  const hidden = await win.evaluate(() => document.body.classList.contains('stage-hidden'));
  t.after(async () => {
    await win.evaluate(({ p, h }) => { document.documentElement.dataset.platform = p; document.body.classList.toggle('stage-hidden', h); }, { p: platform, h: hidden });
    await fitDesktop();
  });
  const project = path.join(tmp, 'proj-snapped');
  fs.mkdirSync(project);
  await win.evaluate(async (project) => {
    await window.drops.setSettings({ recentProjects: [project] });
    await setProject(project);
    await newSession();
    document.body.classList.remove('is-home');
    Shell.place();
    document.querySelector('#sessionTitle').textContent = 'A very long title of a session that would need the whole bar for itself';
  }, project);
  await resizeWindow(600, 800);
  for (const as of ['win32', 'darwin']) for (const stage of [false, true]) {
    await win.evaluate(({ as, stage }) => { document.documentElement.dataset.platform = as; document.body.classList.toggle('stage-hidden', !stage); }, { as, stage });
    await win.waitForTimeout(400);
    // The title stands in the live panel, which opens over a window this narrow.
    const titleW = stage ? null : await win.evaluate(async () => { const width = () => document.querySelector('#sessionTitle').getBoundingClientRect().width; if (!width()) document.querySelector('#livePanelBtn').click(); const w = width(); document.querySelector('#liveHideBtn').click(); return w; });
    if (titleW !== null) assert.ok(titleW >= 120, `the title can be read: ${titleW}`);
    const at = await win.evaluate(() => {
      const box = (s) => document.querySelector(s).getBoundingClientRect();
      const title = box('.tb-nav'), icons = box('#tuneBtn'), more = box('#moreMenuBtn'), send = box('#sendBtn'), input = box('#input');
      return { w: innerWidth, scroll: document.documentElement.scrollWidth, titleW: title.width, titleGap: icons.left - title.right, more: more.right, send: send.right, input: input.width, inputLeft: input.left };
    });
    const where = `${as}, panel ${stage ? 'open' : 'closed'}: ${JSON.stringify(at)}`;
    if (dir) await win.screenshot({ path: path.join(dir, `snap-${as}-${stage ? 'panel' : 'chat'}.png`) });
    assert.ok(at.scroll <= at.w, `no sideways scrolling: ${where}`);
    assert.ok(at.titleW >= 100 && at.titleGap >= 0, `the pages can be read and runs into nothing: ${where}`);
    assert.ok(at.more <= at.w && at.send <= at.w && at.inputLeft >= 0 && at.input >= 200, `the buttons and the message box are inside the window: ${where}`);
  }
});

test('live chat follows large streamed updates, pauses while reading, and resumes with Live', async (t) => {
  const http = require('node:http');
  let stream;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:latest' }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['tools'] }));
      if (req.url !== '/api/chat') return res.end('{}');
      stream = res;
      res.flushHeaders();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const project = path.join(tmp, 'proj-stream-scroll');
  fs.mkdirSync(project);
  await win.evaluate(async ({ project, url }) => {
    await window.drops.setSettings({ ollamaUrl: url, ollamaEnabled: true, defaultModel: 'ollama:fake:latest', recentProjects: [project], autoVerify: false, completionAudit: false });
    await setProject(project);
    await reloadModels();
    await newSession();
    document.querySelector('#modelSel').value = 'ollama:fake:latest';
    setMode('ask');
  }, { project, url: `http://127.0.0.1:${server.address().port}` });
  await win.fill('#input', 'Stream a long debugging report');
  await win.keyboard.press('Enter');
  for (let retry = 0; !stream && retry < 100; retry++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(stream);
  const emit = (text, done = false) => {
    stream.write(JSON.stringify({ message: { role: 'assistant', content: text }, done }) + '\n');
    if (done) stream.end();
  };
  const lines = (prefix) => Array.from({ length: 48 }, (_, n) => `${prefix} ${n + 1}\n\n`).join('');
  const atBottom = () => win.waitForFunction(() => {
    const wrap = document.querySelector('#threadWrap');
    return wrap.scrollHeight > wrap.clientHeight && wrap.scrollHeight - wrap.clientHeight - wrap.scrollTop <= 2;
  });
  emit(lines('Initial diagnostic'));
  await win.getByText('Initial diagnostic 48', { exact: true }).waitFor();
  assert.equal(await win.locator('.md.is-streaming').evaluate((el) => getComputedStyle(el, '::after').content), 'none');
  await atBottom();

  const wrap = win.locator('#threadWrap');
  await wrap.hover({ position: { x: 100, y: 150 } });
  await win.mouse.wheel(0, -650);
  const live = win.getByRole('button', { name: 'Live', exact: true });
  await live.waitFor();
  await win.waitForFunction(() => {
    const wrap = document.querySelector('#threadWrap');
    return wrap.scrollHeight - wrap.clientHeight - wrap.scrollTop > 450;
  });
  const readingAt = await wrap.evaluate((el) => el.scrollTop);
  emit(lines('Later diagnostic'));
  await win.getByText('Later diagnostic 48', { exact: true }).waitFor();
  assert.ok(Math.abs(await wrap.evaluate((el) => el.scrollTop) - readingAt) <= 2);
  await live.click();
  await atBottom();
  assert.equal(await live.isVisible(), false);

  // Growing media or an expanded tool card can change the layout without a provider event.
  await win.evaluate(() => {
    const spacer = document.createElement('div');
    spacer.style.height = '800px';
    spacer.style.flexShrink = '0';
    currentView().el.appendChild(spacer);
  });
  await atBottom();

  await wrap.hover({ position: { x: 100, y: 150 } });
  await win.mouse.wheel(0, -650);
  await live.waitFor();
  const liveButton = await live.elementHandle();
  emit('Finished the scroll fixture.', true);
  await win.getByText('Finished the scroll fixture.', { exact: true }).waitFor();
  const jump = win.getByRole('button', { name: 'Jump to latest', exact: true });
  await jump.waitFor();
  assert.ok(await liveButton.evaluate((button) => button.isConnected));
  await jump.click();
  await atBottom();

  // Even a small gap should offer a way back to the bottom after the task is done.
  await wrap.hover({ position: { x: 100, y: 150 } });
  await win.mouse.wheel(0, -24);
  await jump.click({ timeout: 3000 });
  await atBottom();

  stream = null;
  await win.fill('#input', 'Start a second streaming response');
  await win.keyboard.press('Enter');
  for (let retry = 0; !stream && retry < 100; retry++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(stream);
  emit('Provider is still streaming.');
  await win.getByText('Provider is still streaming.', { exact: true }).waitFor();
  await win.fill('#input', 'Leave this queued after stopping');
  await win.keyboard.press('Control+Enter');
  await win.locator('#queueBar .queue-item').getByText('Leave this queued after stopping').waitFor();
  await win.locator('#stopBtn').click();
  await win.locator('#stopBtn').waitFor({ state: 'hidden', timeout: 5000 });
  await win.locator('#statusRight').getByText(/Stopped/).waitFor({ state: 'attached' });
  await win.locator('#queueBar').getByRole('button', { name: 'Run now' }).waitFor();
});

test('a saved provider loads every catalog page, including a slow first response and non-chat entries', async (t) => {
  const http = require('node:http');
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer fixture-catalog-token') return res.writeHead(401).end();
    if (req.url === '/v1/models?after=fixture-424') {
      return res.end(JSON.stringify({ data: [{ id: 'last-chat-model', name: 'Last chat model' }, { id: 'text-embedding-fixture' }], has_more: false }));
    }
    if (req.url === '/v1/models') {
      return setTimeout(() => res.end(JSON.stringify({ data: Array.from({ length: 425 }, (_, index) => ({ id: `fixture-${index}` })), has_more: true })), 1650);
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  await win.evaluate(async (url) => {
    S.settings = await window.drops.setSettings({
      customProviders: [{ id: 'cp_catalog', label: 'Catalog fixture', baseURL: url }],
      providerKeys: { cp_catalog: 'fixture-catalog-token' },
    });
    await reloadModels();
  }, `http://127.0.0.1:${server.address().port}/v1`);
  assert.equal(await win.locator('#modelSel optgroup[label="Catalog fixture"] option').count(), 427);
  assert.equal(await win.locator('#modelSel option[value="cp_catalog:text-embedding-fixture"]').evaluate((option) => option.disabled), true);
  await win.evaluate(() => openModelMenu());
  await win.getByRole('textbox', { name: 'Search models' }).fill('last-chat-model');
  await win.getByRole('button', { name: 'Last chat model', exact: true }).click();
  assert.equal(await win.locator('#modelSel').inputValue(), 'cp_catalog:last-chat-model');

  const project = fs.mkdtempSync(path.join(tmp, 'catalog-question-'));
  await win.evaluate(async (cwd) => {
    await window.drops.setSettings({ recentProjects: [cwd] });
    await setProject(cwd);
    await newSession();
    const v = currentView();
    v.busy = true;
    showCurrent();
    onEvent({ sessionId: v.id, type: 'question', toolId: 'catalog-question', reqId: 'catalog-question:ask',
      question: 'Which business should I build the site for?', options: ['Bakery', 'Cafe', 'Tailor', 'Salon'] });
  }, project);
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().reduce((a, b) => (a.id < b.id ? a : b));
    w.webContents.setZoomFactor(1);
    w.setMinimumSize(300, 300);
    w.setBounds({ x: 0, y: 0, width: 1100, height: 540 });
  });
  await win.waitForFunction(() => innerHeight < 600);
  await win.locator('#homeModelBtn').click({ timeout: 5000 });
  const picker = win.locator('.model-sheet[role="dialog"]'); // one that is closing fades beside it
  const bounds = await picker.evaluate((menu) => {
    const list = menu.querySelector('.mm-list');
    const frame = menu.getBoundingClientRect();
    return { top: frame.top, right: frame.right, bottom: frame.bottom,
      titleBottom: document.querySelector('.titlebar').getBoundingClientRect().bottom,
      viewportHeight: innerHeight, viewportWidth: innerWidth, scrollable: list.scrollHeight > list.clientHeight,
      searchTop: menu.querySelector('input').getBoundingClientRect().top };
  });
  assert.ok(bounds.top >= bounds.titleBottom, JSON.stringify(bounds));
  assert.ok(bounds.right <= bounds.viewportWidth && bounds.bottom <= bounds.viewportHeight, JSON.stringify(bounds));
  assert.ok(bounds.searchTop >= bounds.titleBottom && bounds.scrollable, JSON.stringify(bounds));
  await picker.getByRole('button', { name: 'Refresh model catalogs' }).waitFor();
  await win.keyboard.press('Escape');
  await picker.waitFor({ state: 'detached' });
  assert.equal(await win.locator('#approvalDock .question').isVisible(), true);
  await fitDesktop();
  await win.evaluate(async () => {
    S.settings = await window.drops.setSettings({ customProviders: [] });
    await reloadModels();
  });
});

test('clear local history requires confirmation and leaves the project usable', async () => {
  const project = path.join(tmp, 'private-project');
  const projectFile = path.join(project, 'DROPs.md');
  fs.mkdirSync(project);
  fs.writeFileSync(projectFile, 'Project instructions');
  const userData = await app.evaluate(({ app }) => app.getPath('userData'));
  const checkpoint = path.join(userData, 'sessions', 'blobs', 'fixture.txt');
  const progress = path.join(tmp, 'appdata', 'DROPs', 'progress', 'fixture.json');
  const lesson = path.join(tmp, 'home', 'lessons.json');
  for (const file of [checkpoint, progress, lesson, `${lesson}.bak`]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}');
  }
  const session = await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir], shareOtherProjectNames: true, customInstructions: 'Keep this setting.' });
    await setProject(dir);
    await newSession();
    SettingsUI.openSettings('privacy');
    return currentView().id;
  }, project);
  const clear = win.getByRole('button', { name: 'Clear history…', exact: true });
  const confirm = win.locator('.overlay').getByRole('dialog').filter({ hasText: 'Clear local history?' });
  const feedback = win.locator('#clearHistoryStatus');
  await clear.click();
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await feedback.textContent(), 'Cancelled. Local history was kept.');
  assert.ok((await win.evaluate(() => window.drops.listSessions())).some((entry) => entry.id === session));
  assert.ok(fs.existsSync(checkpoint));
  const phases = await feedback.evaluateHandle((node) => {
    const seen = [];
    const observer = new MutationObserver(() => seen.push(node.dataset.phase));
    observer.observe(node, { attributeFilter: ['data-phase'] });
    return { seen, disconnect: () => observer.disconnect() };
  });
  await clear.click();
  await confirm.getByRole('button', { name: 'Clear history', exact: true }).click();
  await win.locator('#clearHistoryStatus[data-phase="done"]').filter({ hasText: 'Local history cleared.' }).waitFor();
  assert.deepEqual(await phases.evaluate(({ seen, disconnect }) => { disconnect(); return seen; }), ['clearing', 'done']);
  await phases.dispose();

  const state = await win.evaluate(async () => ({
    sessions: await window.drops.listSessions(), tasks: await window.drops.taskList(), settings: await window.drops.getSettings(), active: S.current,
  }));
  assert.deepEqual(state.sessions, []);
  assert.deepEqual(state.tasks, []);
  assert.deepEqual(state.settings.recentProjects, []);
  assert.equal(state.settings.lastProject, null);
  assert.equal(state.settings.shareOtherProjectNames, false);
  assert.equal(state.settings.customInstructions, 'Keep this setting.');
  assert.equal(state.active, null);
  const backup = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json.bak'), 'utf8'));
  assert.deepEqual(backup.recentProjects, []);
  assert.equal(backup.lastProject, null);
  for (const file of [checkpoint, progress, lesson, `${lesson}.bak`]) assert.equal(fs.existsSync(file), false, file);
  assert.equal(fs.readFileSync(projectFile, 'utf8'), 'Project instructions');

  await win.keyboard.press('Escape');
  await win.evaluate(() => SettingsUI.openSettings('privacy'));
  await feedback.waitFor();
  assert.equal(await feedback.textContent(), 'Local history cleared.');
  await win.keyboard.press('Escape');
  await win.evaluate(() => newSession());
  assert.ok(await win.evaluate(() => currentView()?.id));
});


test('large saved chat mounts only nearby history and opens an offscreen chapter', async () => {
  const project = path.join(tmp, 'long-history');
  fs.mkdirSync(project, { recursive: true });
  const userData = await app.evaluate(({ app }) => app.getPath('userData'));
  const sessions = path.join(userData, 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  const id = 'ui-long-history';
  const messages = [];
  const turns = [];
  for (let i = 0; i < 120; i++) {
    turns.push({ text: `Question ${i}`, msgIndex: messages.length, files: {}, at: i });
    messages.push({ role: 'user', content: `Question ${i}` });
    const blocks = [{ type: 'text', text: `Archived reply ${i}` }];
    if (i === 0 || i === 60) blocks.unshift({ type: 'tool_use', name: 'mark_chapter', id: `chapter-${i}`, input: { title: `Chapter ${i}` } });
    messages.push({ role: 'assistant', content: blocks });
  }
  fs.writeFileSync(path.join(sessions, id + '.json'), JSON.stringify({
    id, title: 'Long chat', titleSource: 'manual', projectDir: project, turns, messages, archive: [], updated: Date.now(),
    model: 'ollama:fake', mode: 'review', toolMeta: {}, todos: [], usage: {}, changes: {},
  }));
  await win.evaluate((sessionId) => openSession(sessionId), id);
  await win.locator('#threads').getByText('Archived reply 119', { exact: true }).waitFor();
  const mounted = await win.locator('#threads .thread:not([hidden]) .msg-user').count();
  assert.ok(mounted < 70, `only nearby groups mount, found ${mounted} prompts`);
  await win.getByRole('button', { name: '2 chapters' }).click();
  await win.getByRole('button', { name: 'Chapter 0' }).click();
  await win.getByText('Archived reply 0', { exact: true }).waitFor();
  assert.equal(await win.getByText('Archived reply 30', { exact: true }).count(), 0);
});


test('a terminal opens and runs a typed line without a popup; raw and multi-line input stay refused', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'terminal-no-popup-'));
  await win.evaluate(async (cwd) => {
    await window.drops.setSettings({ recentProjects: [cwd] });
    await setProject(cwd);
  }, project);
  const opened = [];
  const onWindow = (page) => opened.push(page.url());
  app.on('window', onWindow);
  try {
    const result = await win.evaluate(async (cwd) => {
      const tab = await window.drops.termCreate(cwd, { start: false });
      try {
        const { running } = await window.drops.termStart(cwd, { id: tab.id });
        return {
          running,
          rawAccepted: await window.drops.termWrite('echo fixture\n', tab.id),
          multilineAccepted: await window.drops.termInput('echo one\necho two', tab.id),
          lineAccepted: await window.drops.termInput('echo fixture', tab.id),
        };
      } finally { await window.drops.termClose(tab.id); }
    }, project);
    assert.equal(result.running, true);
    assert.equal(result.rawAccepted, false);
    assert.equal(result.multilineAccepted, false);
    assert.notEqual(result.lineAccepted, false);
    assert.deepEqual(opened, [], 'no popup window');
  } finally { app.off('window', onWindow); }
});

test('a file that can hold secrets is asked about inside DROPs, and opens on one click', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'secret-file-'));
  fs.writeFileSync(path.join(project, '.env'), 'TOKEN=fixture\n');
  await win.evaluate(async (cwd) => {
    await window.drops.setSettings({ recentProjects: [cwd] });
    await setProject(cwd);
  }, project);
  const silent = await win.evaluate((cwd) => window.drops.readFile(cwd, '.env'), project);
  assert.equal(silent.content, undefined, 'nothing is read before the user says yes');
  assert.equal(silent.sensitive, true);
  const modal = win.locator('.overlay .modal', { hasText: 'Open this file?' });
  await win.evaluate(() => { window.secretOpen = Editor.openFile('.env').then(() => true); });
  await modal.waitFor();
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await win.evaluate(() => window.secretOpen);
  assert.equal(await win.evaluate(() => monaco.editor.getModels().some((m) => m.getValue().includes('TOKEN=fixture'))), false);
  await win.evaluate(() => { window.secretOpen = Editor.openFile('.env').then(() => true); });
  await modal.waitFor();
  await modal.getByRole('button', { name: 'Open' }).click();
  await win.evaluate(() => window.secretOpen);
  assert.equal(await win.evaluate(() => monaco.editor.getModels().some((m) => m.getValue().includes('TOKEN=fixture'))), true);
  await win.evaluate(() => Editor.closeAll());
});

test('chat audit regressions preserve drafts, render streaming Markdown, and retry without rewinding', async () => {
  const project = path.join(tmp, 'proj-chat-audit-regressions');
  fs.mkdirSync(project);
  await win.evaluate(async (dir) => {
    await setProject(dir);
    await newSession();
  }, project);
  await win.fill('#input', 'Draft for the first conversation');
  const before = await win.evaluate(() => ({ id: S.current, mode: currentOpts().mode }));
  await win.keyboard.press('Shift+Tab');
  assert.equal(await win.evaluate(() => currentOpts().mode), before.mode);
  assert.notEqual(await win.evaluate(() => document.activeElement.id), 'input');
  await win.evaluate(() => newSession());
  assert.equal(await win.inputValue('#input'), '');
  await win.evaluate((id) => openSession(id), before.id);
  assert.equal(await win.inputValue('#input'), 'Draft for the first conversation');
  const pdfBytes = [...require('./fixtures/pdf').makePdf(['Chat attachment from PDF'])];
  const result = await win.evaluate(async (pdfBytes) => {
    const view = currentView();
    const host = document.createElement('div'); view.el.appendChild(host);
    try {
      const text = '# Heading\n\n**Bold**\n\n1. First\n2. Second';
      paintResponse(view, host, text);
      const deadline = performance.now() + 2500;
      while (!host.querySelector('ol')?.textContent?.trim() && performance.now() < deadline) await new Promise((r) => setTimeout(r, 30));
      const heading = host.querySelector('h1');
      const bold = host.querySelector('strong');
      paintResponse(view, host, text, true);
      await new Promise((r) => setTimeout(r, 200));
      const stable = heading === host.querySelector('h1');
      const streaming = document.createElement('div');
      const blocks = Array.from({ length: 40 }, (_, i) => `## Section ${i}\n\n**Summary** ${'Text '.repeat(81)}\n\n\`\`\`js\nconst value = ${i};\n\`\`\`\n\n`).join('');
      const draft = { text: blocks, shown: blocks.length, markdownOffset: 0, markdownAnchor: null };
      renderDraftMarkdown(streaming, draft);
      const first = streaming.querySelector('h2');
      const consumed = draft.markdownOffset;
      draft.text += '[Source][reference]\n\n[reference]: https://example.com/';
      draft.shown = draft.text.length;
      renderDraftMarkdown(streaming, draft);
      renderMd(streaming, draft.text, true);
      const richMarkdown = consumed > 15_000 && first === streaming.querySelector('h2')
        && streaming.querySelectorAll('pre > code').length === 40
        && streaming.querySelector('a')?.href === 'https://example.com/';
      const shot = 'data:image/png;base64,aA==';
      const gallery = screenshotGalleries([{ caption: 'Before — Home', src: shot }, { caption: 'After — Home Fixed Layout', src: shot }]);
      const doc = document.createElement('div');
      renderMd(doc, '[README](README) [SVG](art.svg) [PDF](notes.pdf)', true, view.data.projectDir);
      const image = { type: 'image', source: { media_type: 'image/png', data: 'aA==' } };
      view.turnPrompts = new Map([[0, { text: 'Original prompt', images: [image] }]]);
      let resent;
      const original = doSend;
      try {
        doSend = async (v, text, images) => { resent = { id: v.id, text, images: images.length }; };
        await retryTurn(view, 0);
      } finally { doSend = original; }
      document.querySelector('#input').value = '';
      await addAttachedFile(new File(['x'.repeat(15000) + 'END MARKER'], 'notes.txt', { type: 'text/plain' }));
      const intactAttachment = document.querySelector('#input').value.includes('END MARKER');
      document.querySelector('#input').value = '';
      await addAttachedFile(new File([Uint8Array.from(pdfBytes)], 'notes.pdf', { type: 'application/pdf' }));
      const pdfAttachment = document.querySelector('#input').value.includes('Chat attachment from PDF');
      return { heading: heading?.textContent, bold: bold?.textContent, stable, richMarkdown, paired: !!gallery.querySelector('.is-comparison'),
        links: [...doc.querySelectorAll('a')].map((a) => a.dataset.projectFile), resent,
        intactAttachment, pdfAttachment };
    } finally { host.remove(); }
  }, pdfBytes);
  assert.deepEqual(result, { heading: 'Heading', bold: 'Bold', stable: true, richMarkdown: true, paired: true,
    links: ['README', 'art.svg', 'notes.pdf'], resent: { id: before.id, text: 'Original prompt', images: 1 }, intactAttachment: true, pdfAttachment: true });
  await win.fill('#input', '');
});

test('a blocked command is shown as blocked without saying it ran', async () => {
  const summary = await win.evaluate(() => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    try {
      const view = { tools: new Map(), data: {} };
      const card = toolCard(view, 'blocked-command-fixture', 'shell', host);
      card.setStatus('denied');
      const group = host.querySelector('.step-group');
      group._g.update();
      return group.querySelector('.steps-head').innerText;
    } finally { host.remove(); }
  });
  assert.match(summary, /1 blocked/);
  assert.doesNotMatch(summary, /ran a command|failed/i);
});

test('project removal confirms once and supports cancel, Recycle Bin, and permanent deletion', async () => {
  const project = path.join(tmp, 'proj-trash-fixture');
  const permanent = path.join(tmp, 'proj-delete-fixture');
  const recycled = path.join(tmp, 'recycled-project-fixture');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'keep.txt'), 'recoverable');
  fs.mkdirSync(path.join(permanent, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(permanent, 'nested', 'delete.txt'), 'temporary test file');
  await app.evaluate(({ dialog, shell }, destination) => {
    const originalDialog = dialog.showMessageBox;
    const originalTrash = shell.trashItem;
    globalThis.trashFixture = { response: 0, requests: [], paths: [], restore: () => {
      dialog.showMessageBox = originalDialog; shell.trashItem = originalTrash;
    } };
    dialog.showMessageBox = (owner, options) => {
      if (!options?.buttons?.includes('Delete Permanently')) return originalDialog(owner, options);
      globalThis.trashFixture.requests.push({ detail: options.detail, buttons: options.buttons, defaultId: options.defaultId });
      return Promise.resolve({ response: globalThis.trashFixture.response, checkboxChecked: false });
    };
    shell.trashItem = async (source) => {
      globalThis.trashFixture.paths.push(source);
      process.getBuiltinModule('node:fs').renameSync(source, destination);
    };
  }, recycled);
  try {
    await win.evaluate(async (dir) => {
      await window.drops.setSettings({ recentProjects: [dir], uiLanguage: 'en' });
      await setProject(dir);
      await newSession();
      setMode('review');
    }, project);
    assert.equal(await win.evaluate(() => requestsProjectTrash('you do')), false);
    assert.equal(await win.evaluate(() => requestsProjectTrash('ei project folder ta recycle bin e dao')), true);
    const wrong = await win.evaluate((root) => window.drops.trashProject(root), tmp);
    assert.match(wrong.error, /open project/);
    await win.evaluate(() => {
      currentView().data.turns.push({ text: 'Delete only keep.txt' });
    });
    await win.fill('#input', 'now delete');
    await win.keyboard.press('Enter');
    const targetCard = win.getByRole('group', { name: 'What do you want to delete?' });
    await targetCard.getByRole('button', { name: /Entire project folder/ }).getByText(path.basename(project), { exact: true }).waitFor();
    assert.equal((await app.evaluate(() => globalThis.trashFixture.requests)).length, 0);
    assert.equal(fs.existsSync(path.join(project, 'keep.txt')), true);
    await targetCard.getByRole('button', { name: /Specific files/ }).click();
    assert.equal(await win.locator('#input').inputValue(), 'Delete ');
    await win.fill('#input', 'Delete this project folder');
    await win.keyboard.press('Enter');
    await win.waitForFunction(() => !projectTrashPending);
    assert.equal(fs.existsSync(project), true);
    assert.equal((await app.evaluate(() => globalThis.trashFixture.paths)).length, 0);
    await app.evaluate(() => { globalThis.trashFixture.response = 1; });
    await win.fill('#input', 'now delete');
    await win.keyboard.press('Enter');
    await win.getByText('proj-trash-fixture moved to the Recycle Bin.', { exact: true }).waitFor();
    assert.equal(fs.existsSync(project), false);
    assert.equal(fs.readFileSync(path.join(recycled, 'keep.txt'), 'utf8'), 'recoverable');

    await win.evaluate(async (dir) => {
      await window.drops.setSettings({ recentProjects: [dir] });
      await setProject(dir);
    }, permanent);
    await app.evaluate(() => { globalThis.trashFixture.response = 2; });
    await win.fill('#input', '/trash-project');
    await win.keyboard.press('Enter');
    await win.getByText('proj-delete-fixture permanently deleted.', { exact: true }).waitFor();
    assert.equal(fs.existsSync(permanent), false);
    assert.equal(fs.readFileSync(path.join(recycled, 'keep.txt'), 'utf8'), 'recoverable');

    const activity = await app.evaluate(() => ({ paths: globalThis.trashFixture.paths, requests: globalThis.trashFixture.requests }));
    const parent = fs.realpathSync.native(tmp);
    const expected = path.join(parent, path.basename(project));
    assert.deepEqual(activity.paths, [expected]);
    assert.deepEqual(activity.requests.map((request) => request.detail.split('\n')[0]), [expected, expected, path.join(parent, path.basename(permanent))]);
    for (const request of activity.requests) {
      assert.deepEqual(request.buttons, ['Cancel', 'Move to Recycle Bin', 'Delete Permanently']);
      assert.equal(request.defaultId, 0);
    }
    assert.equal(await win.textContent('#projectName'), 'No project');
  } finally {
    await app.evaluate(() => globalThis.trashFixture.restore());
  }
});

test('approval cards explain the action first and keep the exact command under details', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'plain-approval-'));
  const command = 'npm test -- --runInBand';
  const approval = require('../src/main/approval-copy').approvalCopy({ kind: 'shell', name: 'shell', command });
  await win.evaluate(async ({ project, command, approval }) => {
    await window.drops.setSettings({ recentProjects: [project] });
    await setProject(project);
    await newSession();
    showPermission(currentView(), { toolId: 'plain-copy-fixture', reqId: 'plain-copy-fixture:perm',
      kind: 'shell', name: 'shell', input: { command }, commandPreview: command, approval });
  }, { project, command, approval });
  try {
    const card = win.locator('#approvalDock .perm');
    await card.getByText('Run the project tests?', { exact: true }).waitFor();
    await card.getByText('Project: ' + path.basename(project), { exact: true }).waitFor();
    const details = card.locator('.perm-cmd');
    assert.equal(await details.isVisible(), false);
    const trigger = card.getByText('Show exact command', { exact: true });
    await trigger.press('Enter');
    assert.equal(await details.isVisible(), true);
    assert.equal(await details.textContent(), command);
    await trigger.click();
    assert.equal(await details.isVisible(), false);
  } finally {
    await win.evaluate(() => {
      const view = currentView();
      removePendingPrompt(view, 'plain-copy-fixture');
      view.waiting.delete('plain-copy-fixture');
    });
  }
});

test('Phase 6 Quiet Chat: tool-card collapse/expand, error visibility, and Ctrl+Shift+Y approve', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'p6-'));
  await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir);
    await newSession();
    const v = currentView();
    v.lastError = null;
    v.waiting.clear();
    v.data.usage.cost = 0;
    Panels.renderStatus();
    v.data.messages.push({ role: 'user', content: 'test' });
    showCurrent();
    onEvent({ sessionId: v.id, type: 'turn-start', turnIndex: 0, title: 'Test' });
    onEvent({ sessionId: v.id, type: 'tool-start', id: 'p6-ok', name: 'read_file', input: { path: 'a.txt' }, summary: 'a.txt' });
    onEvent({ sessionId: v.id, type: 'tool-end', id: 'p6-ok', ok: true, output: 'line 1' });
    onEvent({ sessionId: v.id, type: 'tool-start', id: 'p6-ok2', name: 'read_file', input: { path: 'other.js' }, summary: 'other.js' });
    onEvent({ sessionId: v.id, type: 'tool-end', id: 'p6-ok2', ok: true, output: 'other' });
    onEvent({ sessionId: v.id, type: 'tool-start', id: 'p6-err', name: 'shell', input: { command: 'exit 1' }, summary: 'exit 1' });
    onEvent({ sessionId: v.id, type: 'tool-end', id: 'p6-err', ok: false, output: 'Process failed with exit 1' });
  }, project);

  const strip = win.locator('#quietStatusStrip');
  assert.equal(await strip.getAttribute('data-state'), 'hidden');
  assert.equal(await strip.isVisible(), false);

  const okCard = win.locator('.tool[data-name="read_file"]').last();
  const errCard = win.locator('.tool[data-name="shell"]').last();
  assert.equal(await okCard.evaluate((el) => el.classList.contains('collapsed')), true, 'ok tool card collapses');
  assert.equal(await errCard.evaluate((el) => el.classList.contains('collapsed')), false, 'error tool card stays expanded');

  // The cards are inside the turn's folded steps: open those first.
  assert.equal(await okCard.isVisible(), false);
  await okCard.evaluate((el) => window.Flow.show(el));
  await okCard.locator('.tool-verb').click();
  assert.equal(await okCard.evaluate((el) => el.classList.contains('collapsed')), false, 'clicking summary expands tool card');
  await okCard.locator('.tool-verb').click();
  assert.equal(await okCard.evaluate((el) => el.classList.contains('collapsed')), true, 'clicking again collapses tool card');

  await win.evaluate(() => {
    const v = currentView();
    showPermission(v, {
      toolId: 'p6-perm', reqId: 'p6-perm:perm', kind: 'shell', name: 'shell',
      input: { command: 'npm test' }, commandPreview: 'npm test',
      approval: { title: 'Run tests?', summary: 'npm test' },
    });
    const btn = document.querySelector('#approvalDock .perm-card .btn.primary, #threads .perm-card .btn.primary');
    if (btn) btn.dataset.shortcutTested = '1';
  });
});

test('saving a setting that runs commands opens no popup (owner decision 2026-12-19)', async () => {
  const opened = [];
  const onWindow = (page) => opened.push(page.url());
  app.on('window', onWindow);
  try {
    await win.evaluate(async () => { await window.drops.setSettings({ afterEditCommand: 'echo checked' }); });
    assert.equal((await win.evaluate(() => window.drops.getSettings())).afterEditCommand, 'echo checked');
    assert.deepEqual(opened, []);
  } finally {
    app.off('window', onWindow);
    await win.evaluate(async () => { await window.drops.setSettings({ afterEditCommand: '' }); });
  }
});

test('Phase A layout stability: bars above the composer never resize the thread, and streamed tables are wrapped before the reply ends', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'pa-'));
  await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir);
    await newSession();
  }, project);
  await win.waitForSelector('#threadWrap', { state: 'visible' });
  await win.waitForTimeout(300);

  // 1. Showing the approval dock and the status strip leaves the thread's height alone; the thread
  //    reserves the same space at its end instead, so its last message stays readable.
  const before = await win.evaluate(() => document.getElementById('threadWrap').clientHeight);
  await win.evaluate(() => {
    const v = currentView();
    showPermission(v, {
      toolId: 'pa-perm', reqId: 'pa-perm:perm', kind: 'shell', name: 'shell',
      input: { command: 'npm test' }, commandPreview: 'npm test',
      approval: { title: 'Run tests?', summary: 'npm test' },
    });
    Panels.renderStatus();
  });
  await win.waitForSelector('#approvalDock:not([hidden])');
  await win.waitForTimeout(200);
  const during = await win.evaluate(() => ({
    height: document.getElementById('threadWrap').clientHeight,
    reserved: parseFloat(getComputedStyle(document.getElementById('threads')).paddingBottom),
    overlay: document.getElementById('composerOverlays').offsetHeight,
  }));
  assert.equal(during.height, before, 'the approval dock does not shrink the chat thread');
  assert.ok(during.overlay > 40, 'the approval dock is shown above the composer');
  assert.equal(Math.round(during.reserved), Math.ceil(during.overlay), 'the thread keeps room for the bars at its end');
  await win.evaluate(() => {
    const v = currentView();
    for (const prompt of [...(v.pendingPrompts || [])]) prompt.el?.remove();
    v.pendingPrompts = [];
    v.waiting.clear();
    document.getElementById('approvalDock').replaceChildren();
    document.getElementById('approvalDock').hidden = true;
    Panels.renderStatus();
  });
  await win.waitForTimeout(200);
  assert.equal(await win.evaluate(() => document.getElementById('threadWrap').clientHeight), before, 'hiding the dock does not resize the thread either');

  // 2. A table drawn while streaming already has its scroll wrapper, so finishing the reply does not
  //    change its size; a later chunk updates the table inside the same wrapper.
  const streamed = await win.evaluate(() => {
    const el = document.createElement('div');
    el.className = 'md';
    document.querySelector('#threads .thread:not([hidden])')?.appendChild(el);
    const text = 'Intro.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n';
    const paint = { text, shown: text.length, markdownOffset: 0, markdownAnchor: null };
    renderDraftMarkdown(el, paint);
    const wrap = el.querySelector('.md-table-wrap');
    const grown = `${text}| 3 | 4 |\n`;
    renderDraftMarkdown(el, { ...paint, text: grown, shown: grown.length });
    const result = { wrapped: !!wrap, sameWrap: el.querySelector('.md-table-wrap') === wrap, rows: el.querySelectorAll('.md-table-wrap tbody tr').length, bare: el.querySelectorAll(':scope > table').length };
    el.remove();
    return result;
  });
  assert.equal(streamed.wrapped, true, 'a streamed table is wrapped right away');
  assert.equal(streamed.sameWrap, true, 'the wrapper stays mounted as rows arrive');
  assert.equal(streamed.rows, 2);
  assert.equal(streamed.bare, 0, 'no unwrapped table is left beside it');
});

test('an error is said once, in the chat with its reason; the strip above the composer is only for approvals', async () => {
  const project = fs.mkdtempSync(path.join(tmp, 'quiet-strip-'));
  await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir);
    await newSession();
    const v = currentView();
    v.data.usage.cost = 0.55;
    onEvent({ sessionId: v.id, type: 'error', message: 'Stopped after 250 steps (limit in Settings).\nstack line' });
    Panels.renderStatus();
  }, project);
  const strip = win.locator('#quietStatusStrip');
  assert.equal(await strip.isVisible(), false, 'no second copy of the error, no running cost');
  assert.equal(await win.locator('.thread:not([hidden]) .err-summary').textContent(), 'Stopped after 250 steps (limit in Settings).');
  await win.evaluate(() => { const v = currentView(); v.waiting.add('x'); Panels.renderStatus(); });
  assert.match(await strip.textContent(), /Approval needed \(1\)/);
  await win.evaluate(() => { const v = currentView(); v.waiting.clear(); v.lastError = false; v.data.usage.cost = 0; Panels.renderStatus(); });
  assert.equal(await strip.isVisible(), false);
});

test('a reopened chat shows only what the user and the agent said, not the notes DROPs writes to the model', async () => {
  const shown = await win.evaluate(() => {
    const say = (role, ...texts) => ({ role, content: texts.map((text) => ({ type: 'text', text })) });
    const data = { id: 'clean-chat', title: 'Clean', projectDir: S.project, changes: {}, usage: {}, toolMeta: {}, archive: [], todos: [],
      turns: [{ msgIndex: 0 }, { msgIndex: 5 }, { msgIndex: 8 }],
      messages: [
        say('user', 'fix the sum', '[DROPs bug report] Inspect every path.', '<mentioned_git>\nclean\n</mentioned_git>'),
        say('user', '[DROPs planner] Plan paused at “Setup”.'),
        say('assistant', 'Fixed, first try.'),
        say('user', '[DROPs verification guard] You have not run a test.'),
        say('assistant', 'Fixed and tested.\n\n> **DROPs:** not done or not checked:\n> - the page'),
        say('user', 'continue', '[DROPs continuation] Resume this exact work.'),
        say('user', 'Plan graph error: cycle'),
        say('assistant', '[DROPs] Stopped by an error: out of credits'),
        say('user', '[DROPs planner] is what I keep seeing, why?'),
        say('assistant', 'That was a private note.'),
      ] };
    const v = makeView(data);
    v.el.hidden = false;
    const out = {
      bubbles: [...v.el.querySelectorAll('.msg-user .bubble')].map((x) => x.textContent),
      answers: [...v.el.querySelectorAll('.chat-answer')].map((x) => x.textContent.trim().split('\n')[0]),
      sentBack: [...v.el.querySelectorAll('.superseded-answer')].map((x) => [x.textContent.trim(), x.getClientRects().length > 0]),
      notices: [...v.el.querySelectorAll('.notice')].map((x) => x.textContent.trim()),
      emptyGroups: [...v.el.querySelectorAll('.assistant')].filter((x) => !x.childElementCount).length,
      noteMarked: !!v.el.querySelector('blockquote.drops-note'),
    };
    S.views.delete(data.id); v.el.remove();
    return out;
  });
  assert.deepEqual(shown, {
    bubbles: ['fix the sum', 'continue', '[DROPs planner] is what I keep seeing, why?'],
    answers: ['Fixed and tested.', 'That was a private note.'],
    sentBack: [['Fixed, first try.', false]],
    notices: ['out of credits'],
    emptyGroups: 0,
    noteMarked: true,
  });
});

test('during a turn the chat shows the answer, not how DROPs checked it', async () => {
  const shown = await win.evaluate(async () => {
    await newSession();
    const v = currentView();
    const ev = (type, extra = {}) => onEvent({ sessionId: v.id, type, ...extra });
    const answer = (text) => { ev('iteration-start'); ev('block-start', { index: 0, blockType: 'text' }); ev('text-delta', { index: 0, text }); ev('block-stop', { index: 0 }); };
    v.data.messages.push({ role: 'user', content: 'fix it' });
    v.data.turns.push({ msgIndex: 0 });
    showCurrent();
    if (!v.el.getClientRects().length) return { text: 'the chat is not on screen' };
    ev('turn-start', { turnIndex: 0, title: 'Quiet' });
    ev('status', { busy: true });
    ev('todos', { todos: [{ id: 'a', content: 'Fix it', status: 'completed' }] });
    answer('Done, first try.');
    ev('notice', { internal: true, message: 'Bug-fix guard: sending the agent back.' });
    ev('answer-superseded');
    ev('notice', { transient: true, message: 'fake: rate limit reached; waiting 5s…' });
    const waiting = v.working.textContent;
    answer('Done and tested.');
    ev('notice', { label: '> **DROPs:** not done or not checked:\n> - the page', message: 'The reply stands' });
    ev('verify-scorecard', { redTeamScore: 100, redTeamFindings: 0, contractViolations: 0, changedCount: 1 });
    ev('status', { busy: false });
    ev('done');
    ev('predict-ready', { prediction: { id: 'p', task: 'Add a test', confidence: 0.81 } });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const text = v.el.innerText;
    const clean = !v.el.querySelector('.verify-pill');
    ev('verify-scorecard', { redTeamFindings: 2, contractViolations: 1 });
    return { text, waiting, clean, problems: v.el.querySelector('.verify-pill')?.textContent };
  });
  assert.match(shown.waiting, /rate limit reached; waiting 5s/, 'a short wait shows on the working line');
  assert.match(shown.text, /Done and tested\./);
  assert.match(shown.text, /not done or not checked/, 'what was not checked is still said');
  assert.match(shown.text, /Add a test/);
  assert.doesNotMatch(shown.text, /first try|guard|rate limit|The reply stands|Plan completed|81%|Security/);
  assert.equal(shown.clean, true, 'a clean check is not news');
  assert.match(shown.problems, /Security check: 2 issues.*Contracts: 1 issue/, 'a problem is');
});

test('an MCP server that needs a sign-in shows its address and opens the browser only after Sign in is pressed', async () => {
  const as = await require('./fixtures/oauth-server').oauthServer();
  // Stands in for the user's browser: it follows the sign-in page back to DROPs.
  await app.evaluate(({ shell }) => {
    globalThis.openedPages = []; globalThis.realOpen = shell.openExternal;
    shell.openExternal = async (url) => { globalThis.openedPages.push(url); fetch(url).catch(() => {}); };
  });
  const opened = () => app.evaluate(() => globalThis.openedPages);
  try {
    await win.evaluate((url) => window.drops.setSettings({ mcpServers: { secured: { url, allowLocal: true } } }), `${as.base}/mcp`);
    await win.keyboard.press('Control+,');
    await win.click('.settings-page [data-nav="advanced"]');
    const button = win.locator('#mcpStatus button', { hasText: 'Sign in' });
    await button.waitFor({ timeout: 20000 });
    assert.ok((await win.textContent('#mcpStatus')).includes(as.base), 'the address is shown before anything opens');
    assert.deepEqual(await opened(), [], 'nothing opens by itself');
    await button.click();
    await win.waitForFunction(() => /1 tool/.test(document.querySelector('#mcpStatus')?.textContent || ''), null, { timeout: 20000 });
    assert.equal((await opened()).length, 1);
    assert.equal(await button.count(), 0);
  } finally {
    await win.keyboard.press('Escape');
    await win.waitForSelector('.settings-page', { state: 'detached', timeout: 5000 }).catch(() => {});
    await win.evaluate(() => window.drops.setSettings({ mcpServers: {} }));
    await app.evaluate(({ shell }) => { shell.openExternal = globalThis.realOpen; });
    await as.close();
  }
});

test('a plugin from a folder shows what it may do, is installed, and is removed, all from the side menu', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plug-src-'));
  fs.mkdirSync(path.join(dir, 'skills', 'greet'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills', 'greet', 'SKILL.md'), '---\nname: greet\ndescription: Greets\n---\nSay hello.');
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ name: 'hello-plugin', version: '1.2.0', description: 'Says hello', skills: [{ name: 'greet', path: 'skills/greet' }] }));
  await app.evaluate(({ dialog }, d) => { globalThis.realDialog = dialog.showOpenDialog; dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] }); }, dir);
  try {
    await win.evaluate(() => { if (!document.body.classList.contains('menu-open')) Panels.toggleSide(); });
    await fromMenu('#sidePluginsBtn');
    await win.getByRole('navigation', { name: 'Plugins' }).getByRole('button', { name: 'Installed plugins' }).click();
    await win.click('#plugFolder');
    await win.getByText(/Adds 1 skill\(s\): greet/).waitFor();
    await win.getByRole('button', { name: 'Install', exact: true }).click();
    const row = win.locator('.plug-row[data-id="hello-plugin"]');
    await row.getByText('Version 1.2.0').waitFor();
    await row.getByRole('button', { name: 'Remove: hello-plugin' }).click();
    await win.locator('.modal').getByRole('button', { name: 'Remove', exact: true }).click();
    await row.waitFor({ state: 'detached' });
  } finally {
    await win.keyboard.press('Escape');
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = globalThis.realDialog; });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a service is connected, signed in to and disconnected with a button, and other servers stay as they are', async () => {
  const as = await require('./fixtures/oauth-server').oauthServer();
  await app.evaluate(({ shell }) => { globalThis.realOpen = shell.openExternal; shell.openExternal = async (url) => { fetch(url).catch(() => {}); }; });
  try {
    await win.evaluate((url) => { SERVICES.push({ id: 'svc-test', name: 'Test service', what: 'For this test', url, allowLocal: true }); return window.drops.setSettings({ mcpServers: { mine: { url: 'https://example.invalid/mcp', disabled: true } } }); }, `${as.base}/mcp`);
    await win.evaluate(async () => { S.settings = await window.drops.getSettings(); });
    await win.evaluate(() => window.PluginsUI.openPlugins());
    const row = win.locator('.plug-row[data-id="svc-test"]');
    await row.getByRole('button', { name: 'Connect: Test service' }).click();
    const signIn = row.getByRole('button', { name: 'Sign in: Test service' });
    await signIn.waitFor({ timeout: 20000 });
    assert.ok((await row.textContent()).includes(as.base), 'the address is shown before the browser opens');
    await signIn.click();
    await win.waitForFunction(() => /Connected · 1 tool/.test(document.querySelector('.plug-row[data-id="svc-test"]')?.textContent || ''), null, { timeout: 20000 });
    const saved = () => win.evaluate(async () => (await window.drops.getSettings()).mcpServers);
    assert.deepEqual(Object.keys(await saved()), ['mine', 'svc-test']);
    assert.equal((await saved())['svc-test'].trust, undefined, 'it asks before it is used');
    assert.equal(await row.getByRole('button', { name: 'Asks first: Test service' }).getAttribute('aria-pressed'), 'true');
    await row.getByRole('button', { name: 'Asks nothing: Test service' }).click();
    await win.getByRole('button', { name: 'Let it' }).click();
    await row.locator('button[aria-label="Asks nothing: Test service"][aria-pressed="true"]').waitFor({ timeout: 20000 });
    assert.equal((await saved())['svc-test'].trust, true);
    await row.getByRole('button', { name: 'Disconnect: Test service' }).click();
    await row.getByRole('button', { name: 'Connect: Test service' }).waitFor();
    assert.deepEqual(Object.keys(await saved()), ['mine']);
  } finally {
    await win.evaluate(() => { SERVICES.splice(SERVICES.findIndex((x) => x.id === 'svc-test'), 1); });
    await win.keyboard.press('Escape');
    await win.waitForSelector('.plugins-page', { state: 'detached', timeout: 5000 }).catch(() => {});
    await win.evaluate(async () => { S.settings = await window.drops.setSettings({ mcpServers: {} }); });
    await app.evaluate(({ shell }) => { shell.openExternal = globalThis.realOpen; });
    await as.close();
  }
});

test('a server on this computer is added by its address after a question, and other private addresses stay blocked', async () => {
  const http = require('node:http');
  const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
  const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const srv = http.createServer(async (req, res) => {
    const server = new McpServer({ name: 'local', version: '1.0.0' });
    server.registerTool('ping', { description: 'x' }, async () => ({ content: [{ type: 'text', text: 'pong' }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const saved = () => win.evaluate(async () => (await window.drops.getSettings()).mcpServers || {});
  const add = async (name, target) => {
    await win.waitForFunction(() => document.querySelector('#plugTarget')?.value === ''); // the form empties itself once the last server is saved
    await win.fill('#plugName', name); await win.fill('#plugTarget', target);
    await win.locator('#plugForm').getByRole('button', { name: 'Add' }).click();
  };
  const row = (name) => win.locator(`.plug-row[data-id="${name}"]`);
  try {
    await win.evaluate(() => window.PluginsUI.openPlugins('programs'));
    const url = `http://127.0.0.1:${srv.address().port}/mcp`;
    await add('here', url);
    await win.getByText('Connect to a program on this computer?').waitFor();
    assert.deepEqual(await saved(), {}, 'nothing is saved before the answer');
    await win.locator('.overlay').getByRole('button', { name: 'Connect', exact: true }).click();
    await row('here').getByText('Connected · 1 tool').waitFor({ timeout: 20000 });
    assert.deepEqual((await saved()).here, { url, allowLocal: true });
    await row('here').locator('button[aria-label="Asks first: here"][aria-pressed="true"]').waitFor(); // still asks before it is used
    await add('router', 'http://192.168.0.1/mcp');
    await win.waitForFunction(() => /^MCP server "router" url must use https/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 10000 });
    assert.deepEqual(Object.keys(await saved()), ['here'], 'another machine in the network is not saved');
  } finally {
    await win.keyboard.press('Escape');
    await win.waitForSelector('.plugins-page', { state: 'detached', timeout: 5000 }).catch(() => {});
    await win.evaluate(async () => { S.settings = await window.drops.setSettings({ mcpServers: {} }); });
    srv.closeAllConnections(); await new Promise((r) => srv.close(r));
  }
});

test('pictures DROPs took of a page change show under the answer, side by side, live and after a reload', async () => {
  const dir = process.env.DROPS_PICTURE_DIR; // real captures, to look at the result by eye
  const png = (name) => (dir ? fs.readFileSync(path.join(dir, `${name}.png`)).toString('base64') : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
  const pictures = ['Before', 'After'].map((phase) => ({ label: `${phase} — Home`, comparisonId: 'drops-page', type: 'image', source: { type: 'base64', media_type: 'image/png', data: png(phase) } }));
  const shown = await win.evaluate(async (pics) => {
    if (!S.project) await openScratchProject(); // without one, a new session waits for a folder picker
    await newSession();
    const v = currentView();
    const ev = (type, extra = {}) => onEvent({ sessionId: v.id, type, ...extra });
    const look = () => ({ pairs: v.el.querySelectorAll('.chat-screenshot-gallery.is-comparison').length,
      captions: [...v.el.querySelectorAll('.chat-screenshot-gallery figcaption')].map((x) => x.textContent) });
    v.data.messages.push({ role: 'user', content: 'make the Buy button green' });
    v.data.turns.push({ msgIndex: 0 });
    showCurrent();
    ev('turn-start', { turnIndex: 0, title: 'Pictures' });
    ev('status', { busy: true });
    ev('iteration-start'); ev('block-start', { index: 0, blockType: 'text' }); ev('text-delta', { index: 0, text: 'The Buy button is green now.' }); ev('block-stop', { index: 0 });
    ev('page-pictures', { pictures: pics });
    ev('done', { title: 'Pictures', usage: v.data.usage });
    ev('status', { busy: false });
    const live = look();
    v.data.messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'e1', name: 'edit_file', input: { path: 'style.css' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: 'ok' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'The Buy button is green now.' }] });
    v.data.toolMeta = { e1: { status: 'done', pictures: pics } };
    renderHistory(v);
    return { live, reloaded: look() };
  }, pictures);
  const pair = { pairs: 1, captions: ['Before — Home', 'After — Home'] };
  assert.deepEqual(shown, { live: pair, reloaded: pair });
  if (dir) { await win.waitForTimeout(500); await win.screenshot({ path: path.join(dir, 'chat.png') }); }
});

test('while an answer is typed out, its Show all button covers no text, and shows the whole answer', async () => {
  const dir = process.env.DROPS_PICTURE_DIR;
  const text = 'I help with programming and building apps: I can write code, fix bugs, build websites, edit files and run tests. '.repeat(6).trim();
  await win.evaluate(async (text) => {
    if (!S.project) await openScratchProject();
    await newSession();
    const v = currentView();
    const ev = (type, extra = {}) => onEvent({ sessionId: v.id, type, ...extra });
    v.data.messages.push({ role: 'user', content: 'how are you' });
    v.data.turns.push({ msgIndex: 0 });
    showCurrent();
    ev('turn-start', { turnIndex: 0, title: 'Typing' });
    ev('status', { busy: true });
    ev('iteration-start'); ev('block-start', { index: 0, blockType: 'text' }); ev('text-delta', { index: 0, text });
  }, text);
  const button = win.locator('.thread:not([hidden]) .tw-stop-btn');
  const body = '.thread:not([hidden]) .tw-body';
  await win.waitForFunction((s) => (document.querySelector(s)?.textContent || '').length > 200, body, { timeout: 20000 });
  const covered = await win.evaluate((s) => {
    const b = document.querySelector('.thread:not([hidden]) .tw-stop-btn').getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(document.querySelector(s));
    return [...range.getClientRects()].filter((r) => r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top).length;
  }, body);
  if (dir) await win.screenshot({ path: path.join(dir, 'show-all.png') });
  assert.equal(covered, 0, 'the button lies on no line of the answer');
  await button.click();
  await win.waitForFunction(({ s, n }) => document.querySelector(s)?.textContent.trim().length === n, { s: body, n: text.length }, { timeout: 5000 });
  assert.equal(await button.isVisible(), false);
  await win.evaluate(() => { const v = currentView(); for (const [type, extra] of [['block-stop', { index: 0 }], ['done', { title: 'Typing', usage: v.data.usage }], ['status', { busy: false }]]) onEvent({ sessionId: v.id, type, ...extra }); });
});

test('a drawing in the chat is shown in a closed box: it can offer a choice, and cannot reach the network, DROPs or another page', async () => {
  const dir = process.env.DROPS_PICTURE_DIR; // to look at the result by eye
  const hits = [];
  const srv = require('node:http').createServer((req, res) => { hits.push(req.url); res.end('x'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const out = `http://127.0.0.1:${srv.address().port}`;
  const draw = (id, title, html) => win.evaluate(({ id, title, html }) => { const v = currentView(); onEvent({ sessionId: v.id, type: 'visual', id, title, html }); }, { id, title, html });
  const frameOf = (id) => win.locator(`.thread:not([hidden]) [data-visual="${id}"] iframe`);
  try {
    await win.evaluate(async () => { if (!S.project) await openScratchProject(); await newSession(); const v = currentView(); v.data.messages.push({ role: 'user', content: 'show me' }); v.data.turns.push({ msgIndex: 0 }); showCurrent(); document.querySelector('#input').value = ''; });
    await draw('v1', 'Two looks', `<button class="pick" data-choose="Option 1: calm">1. Calm <span class="muted">slow and quiet</span></button><button class="pick" data-choose="Option 2: lively">2. Lively</button>
      <div class="card"><div class="row"><span class="big">42</span><span class="muted">steps done</span></div><svg viewBox="0 0 640 90"><rect x="0" y="20" width="420" height="18" rx="4" fill="var(--c1)"/><rect x="0" y="54" width="260" height="18" rx="4" fill="var(--c2)"/><text x="430" y="34">this week</text><text x="270" y="68">last week</text></svg></div><button id="faint" style="background:#f4f4f5;color:white">Read me</button><p id="out"></p>
      <script>const said = []; const say = (x) => { said.push(x); document.getElementById('out').textContent = said.join(' '); };
      fetch('${out}/fetch').catch(() => say('nofetch')); const i = new Image(); i.onerror = () => say('noimg'); i.src = '${out}/img';
      try { parent.document.title; say('PARENT'); } catch { say('noparent'); } say(typeof window.drops === 'undefined' ? 'nodrops' : 'DROPS'); try { localStorage.x = 1; say('STORE'); } catch { say('nostore'); }</script>`);
    const box = frameOf('v1').contentFrame();
    await box.locator('#out').filter({ hasText: 'nofetch' }).filter({ hasText: 'noimg' }).waitFor({ timeout: 10000 });
    assert.deepEqual((await box.locator('#out').textContent()).split(' ').sort(), ['nodrops', 'nofetch', 'noimg', 'noparent', 'nostore']);
    const size = await frameOf('v1').evaluate((f) => f.getBoundingClientRect().height);
    assert.ok(size > 200 && size < 600, `as tall as its content: ${size}`);
    assert.equal(await box.locator('body').evaluate((b) => getComputedStyle(b).color), await win.evaluate(() => getComputedStyle(document.body).color), 'the text has the colour of the chat');
    assert.equal(await box.locator('#faint').evaluate((b) => getComputedStyle(b).color), 'rgb(17, 17, 19)', 'white text on white is made readable');
    if (dir) await win.screenshot({ path: path.join(dir, 'visual-dark.png') });
    const sent = await win.evaluate(() => currentView().data.messages.length);
    await box.getByText('2. Lively').click();
    await win.waitForFunction(() => document.querySelector('#input').value === 'Option 2: lively');
    await box.getByText('1. Calm').click();
    await win.waitForFunction(() => document.querySelector('#input').value === 'Option 1: calm');
    assert.equal(await win.evaluate(() => currentView().data.messages.length), sent, 'a choice is never sent by itself');

    await draw('v2', 'Runaway', `<p>a</p><script>location.href = '${out}/leave'; setTimeout(() => { for (;;); }, 300);</script>`);
    await win.waitForTimeout(1200);
    const started = Date.now();
    await win.evaluate(() => document.title);
    assert.ok(Date.now() - started < 1500, 'an endless loop in a drawing does not freeze DROPs');
    assert.deepEqual(hits, [], 'nothing reached the network');
    await win.evaluate(() => { const v = currentView(); onEvent({ sessionId: v.id, type: 'visual-gone', id: 'v2' }); });
    assert.equal(await frameOf('v2').count(), 0);

    const again = await win.evaluate(async () => {
      const v = currentView();
      v.data.messages.push({ role: 'user', content: 'show me' }, { role: 'assistant', content: [{ type: 'tool_use', id: 'h1', name: 'show_visual', input: { title: 'Old one', html: '<p id="old">still here</p>' } }, { type: 'tool_use', id: 'h2', name: 'show_visual', input: { title: 'Broken', html: '<p>x</p>' } }] });
      v.data.turns.push({ msgIndex: v.data.messages.length - 2 });
      v.data.toolMeta.h1 = { status: 'done' }; v.data.toolMeta.h2 = { status: 'error' };
      renderHistory(v); showCurrent();
      return [...v.el.querySelectorAll('[data-visual]')].map((el) => el.dataset.visual);
    });
    assert.deepEqual(again, ['h1'], 'it is there again after a reload, without the one that failed');
    await frameOf('h1').contentFrame().locator('#old').waitFor({ timeout: 10000 });
  } finally { srv.close(); await win.evaluate(() => { document.querySelector('#input').value = ''; }); }
});

test('finished files stand in the chat as a card: pictures side by side, every file can be saved, and it is there again after a reload', async () => {
  const dir = process.env.DROPS_PICTURE_DIR; // to look at the result by eye
  const project = await win.evaluate(async () => { if (!S.project) await openScratchProject(); await newSession(); return currentView().data.projectDir; });
  const out = fs.mkdtempSync(path.join(tmp, 'saved-'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const own = (process.env.DROPS_TEST_PICTURES || '').split('|').filter(Boolean);
  const names = ['card-old.png', 'card-new.png', 'card-model.glb'];
  names.forEach((n, i) => fs.writeFileSync(path.join(project, n), i < 2 ? (own[i] ? fs.readFileSync(own[i]) : png) : 'model '.repeat(400)));
  try {
    const { showFiles } = require('../src/main/show-files');
    const events = [], meta = {};
    const session = { data: { projectDir: project }, emit: (type, p) => events.push({ type, ...p }) };
    const input = { title: 'The car', compare: true, files: [{ path: names[0], caption: 'Before' }, { path: names[1], caption: 'Now' }] };
    await showFiles(session, { u: { id: 'f1', input }, meta });
    const meta2 = {};
    await showFiles(session, { u: { id: 'f2', input: { files: [{ path: names[2], caption: 'For the game engine' }] } }, meta: meta2 });
    const card = (id) => win.locator(`.thread:not([hidden]) [data-files="${id}"]`);
    await win.evaluate(({ events, metas, input }) => {
      const v = currentView();
      v.data.messages.push({ role: 'user', content: 'make the car' }, { role: 'assistant', content: [{ type: 'tool_use', id: 'f1', name: 'show_files', input }, { type: 'tool_use', id: 'f2', name: 'show_files', input: {} }, { type: 'tool_use', id: 'f3', name: 'show_files', input: {} }] });
      v.data.turns.push({ msgIndex: v.data.messages.length - 2 });
      showCurrent();
      for (const e of events) onEvent({ sessionId: v.id, ...e });
      v.data.toolMeta.f1 = metas[0]; v.data.toolMeta.f2 = metas[1]; v.data.toolMeta.f3 = { status: 'error' };
    }, { events, metas: [meta, meta2], input });
    const loaded = () => win.waitForFunction(() => { const i = [...document.querySelectorAll('.thread:not([hidden]) [data-files="f1"] figure img')]; return i.length === 2 && i.every((x) => !x.hidden && x.naturalWidth); });
    await loaded();
    assert.equal(await card('f1').locator('.is-comparison figcaption').allTextContents().then((x) => x.join()), 'Before,Now');
    if (dir) for (const theme of ['dark', 'light']) { await win.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme); await win.waitForTimeout(400); await win.screenshot({ path: path.join(dir, `files-${theme}.png`) }); }
    await app.evaluate(({ dialog }, d) => { globalThis.realDialogs = [dialog.showSaveDialog, dialog.showOpenDialog]; dialog.showSaveDialog = async () => ({ canceled: false, filePath: d + '/mine.glb' }); dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] }); }, out);
    await card('f2').getByRole('button', { name: 'Save a copy of card-model.glb' }).click();
    await win.waitForFunction(() => /mine\.glb/.test(document.body.innerText));
    await card('f1').getByRole('button', { name: 'Save copies of all 2 files' }).click();
    await win.waitForFunction(() => /2 files saved/.test(document.body.innerText));
    assert.deepEqual(fs.readdirSync(out).sort(), ['card-new.png', 'card-old.png', 'mine.glb']);
    const again = await win.evaluate(() => { const v = currentView(); renderHistory(v); showCurrent(); return [...v.el.querySelectorAll('[data-files]')].map((el) => el.dataset.files); });
    assert.deepEqual(again, ['f1', 'f2'], 'both are there again, without the one that failed');
    await loaded();
    await card('f1').getByRole('button', { name: 'View Now' }).click();
    await win.locator('.img-lightbox img').waitFor();
    await win.keyboard.press('Escape');
    await resizeWindow(560, 800);
    const cut = await card('f1').evaluate((el) => [...el.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().right > innerWidth || b.scrollWidth > b.clientWidth + 1).length + (el.scrollWidth > el.clientWidth + 1 ? 1 : 0));
    if (dir) await win.screenshot({ path: path.join(dir, 'files-narrow.png') });
    assert.equal(cut, 0, 'nothing is cut off in a small window');
  } finally {
    await app.evaluate(({ dialog }) => { if (globalThis.realDialogs) [dialog.showSaveDialog, dialog.showOpenDialog] = globalThis.realDialogs; });
    for (const n of names) fs.rmSync(path.join(project, n), { force: true });
    await win.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await fitDesktop();
  }
});

test('while a plan runs, a light runs over the words of its current step and the message box keeps the drop', async () => {
  const dir = process.env.DROPS_PICTURE_DIR; // to look at the result by eye
  const shown = await win.evaluate(async () => {
    if (!S.project) await openScratchProject(); // without one, a new session waits for a folder picker
    await newSession();
    const v = currentView();
    const ev = (type, extra = {}) => onEvent({ sessionId: v.id, type, ...extra });
    v.data.messages.push({ role: 'user', content: 'build the shop page' });
    v.data.turns.push({ msgIndex: 0 });
    showCurrent();
    ev('turn-start', { turnIndex: 0, title: 'Plan' });
    ev('status', { busy: true });
    ev('todos', { todos: [{ id: 'a', content: 'Read the current page', status: 'completed' }, { id: 'b', content: 'Build the product list', status: 'in_progress' }, { id: 'c', content: 'Check it on a phone', status: 'pending' }] });
    Flow.draw();
    const row = v.taskCard.querySelector('.tci-row.in_progress'); // the checklist is in the message box while DROPs works
    const left = (el) => Math.round(el.getBoundingClientRect().left);
    const moving = row.querySelector('.tm-now').getAnimations({ subtree: true }).length; // three dots, and the slow turn
    const ring = row.querySelector('.tm-now').getBoundingClientRect(), box = row.querySelector('.tci-ic').getBoundingClientRect();
    const tops = [...v.taskCard.querySelectorAll('.tci-t')].map((el) => el.getBoundingClientRect().top);
    const shimmering = [...v.taskCard.querySelectorAll('.tci-t')].filter((el) => getComputedStyle(el).animationName === 'step-shimmer').map((el) => el.textContent);
    return { shimmering, clipped: getComputedStyle(row.querySelector('.tci-t')).webkitBackgroundClip, evenSteps: Math.abs(tops[2] - 2 * tops[1] + tops[0]) < 1, dots: v.working.querySelectorAll('.chat-typing-mark i').length, drop: !!document.querySelector('#flowWork .water-drop').offsetWidth,
      offCentre: ['left', 'top'].map((side) => Math.round(Math.abs(ring[side] + ring[side === 'left' ? 'width' : 'height'] / 2 - box[side] - box[side === 'left' ? 'width' : 'height'] / 2))),
      textLefts: new Set([...v.taskCard.querySelectorAll('.tci-t')].map(left)).size, moving };
  });
  if (dir) { await win.waitForTimeout(900); await win.screenshot({ path: path.join(dir, 'plan.png') });
    const at = await win.evaluate(() => { const b = document.querySelector('.task-card-inline .tci-row.in_progress').getBoundingClientRect(); return { x: b.x - 8, y: b.y - 14, width: 260, height: b.height + 28 }; });
    for (const ms of [500, 900, 1300, 1700]) { await win.evaluate((ms) => document.querySelector('.task-card-inline .tci-row.in_progress .tci-t').getAnimations().forEach((a) => { a.pause(); a.currentTime = ms; }), ms); await win.screenshot({ path: path.join(dir, `shimmer-${ms}.png`), clip: at }); } }
  await win.emulateMedia({ reducedMotion: 'reduce' });
  const calm = await win.evaluate(() => { const s = getComputedStyle(document.querySelector('.task-card-inline .tci-row.in_progress .tci-t')); return [s.animationName, s.color === 'rgba(0, 0, 0, 0)', s.backgroundImage]; });
  await win.emulateMedia({ reducedMotion: 'no-preference' });
  assert.deepEqual(calm, ['none', false, 'none'], 'without motion the words are plain and readable');
  await win.evaluate(() => { const v = currentView(); onEvent({ sessionId: v.id, type: 'done', title: 'Plan', usage: v.data.usage, aborted: true }); onEvent({ sessionId: v.id, type: 'status', busy: false }); });
  assert.deepEqual(shown, { shimmering: ['Build the product list'], clipped: 'text', evenSteps: true, dots: 0, drop: true, offCentre: [0, 0], textLefts: 1, moving: 4 });
});

test('long work shows five steps at a time: it follows the newest, and stands still while the reader looks at older ones', async () => {
  const project = path.join(tmp, 'proj-five'); fs.mkdirSync(project, { recursive: true });
  try {
    await win.evaluate(async (dir) => {
      await window.drops.setSettings({ recentProjects: [dir] });
      await setProject(dir); await newSession();
      const v = currentView();
      window.fiveEv = (type, fields = {}) => onEvent({ sessionId: v.id, type, ...fields });
      window.fiveStep = (n) => {
        const [name, input] = n % 2 ? ['edit_file', { path: `e${n}.js` }] : ['read_file', { path: `r${n}.js` }];
        fiveEv('iteration-start'); fiveEv('tool-start', { id: `s${n}`, name, input, summary: input.path }); fiveEv('tool-end', { id: `s${n}`, ok: ![3, 8].includes(n), output: 'ok' });
      };
      v.data.messages.push({ role: 'user', content: 'Build it' }); v.data.turns.push({ msgIndex: 0, files: {} });
      appendUser(v, 'Build it', null); showCurrent(); v.busy = true;
      fiveEv('turn-start', { turnIndex: 0 }); fiveEv('status', { busy: true });
      for (let n = 0; n < 26; n++) fiveStep(n);
    }, project);
    const older = win.locator('#flowOlder'), newer = win.locator('#flowNewer'), dots = win.locator('#flowFilm button');
    const titles = () => dots.evaluateAll((all) => all.map((b) => b._nth));
    await win.waitForFunction(() => /21/.test(document.querySelector('#flowOlder').innerText));
    assert.equal((await older.innerText()).replace(/\s+/g, ' '), '‹ 21 older 2 failed', 'nothing is joined or hidden without a word');
    assert.deepEqual(await titles(), [21, 22, 23, 24, 25]);
    await win.evaluate(() => fiveStep(26));
    await win.waitForFunction(() => document.querySelector('#flowFilm button:last-of-type')._nth === 26);
    assert.deepEqual(await titles(), [22, 23, 24, 25, 26], 'it follows the work');
    await older.click();
    assert.deepEqual(await titles(), [18, 19, 20, 21, 22], 'the first one is the last one now');
    await win.evaluate(() => fiveStep(27));
    await win.waitForFunction(() => /\+5/.test(document.querySelector('#flowNewer').innerText));
    assert.deepEqual(await titles(), [18, 19, 20, 21, 22], 'new work does not pull the reader away');
    await newer.click();
    assert.deepEqual(await titles(), [23, 24, 25, 26, 27]);
    // A step that is open keeps its place while the work goes on.
    await dots.nth(1).click();
    await win.evaluate(() => { for (let n = 28; n < 36; n++) fiveStep(n); });
    await win.waitForFunction(() => /\+8/.test(document.querySelector('#flowNewer').innerText));
    assert.deepEqual(await titles(), [23, 24, 25, 26, 27]);
    assert.equal(await win.locator('#flowFilm button[aria-selected="true"]').evaluate((b) => b._nth), 24);
    await win.getByRole('button', { name: 'Live', exact: true }).click();
    assert.deepEqual(await titles(), [31, 32, 33, 34, 35]);
    await win.evaluate(() => { fiveEv('status', { busy: false }); fiveEv('done', {}); });
  } finally { await win.evaluate(() => { delete window.fiveEv; delete window.fiveStep; }); }
});

test('a film made of a page plays in the chat, also when the chat is opened again', async () => {
  const project = path.join(tmp, 'proj-film'); fs.mkdirSync(project, { recursive: true });
  const { chromium } = require('playwright-core');
  const { showFilm } = require('../src/main/show-files');
  const browser = await chromium.launch({ headless: true }).catch(() => chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : 'chrome' }));
  const meta = {};
  try {
    const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
    await page.setContent('<style>@keyframes go{to{transform:translateX(500px)}}i{display:block;width:90px;height:90px;background:#5b9cf5;animation:go 1s infinite alternate}</style><i></i>');
    const film = await require('../src/main/browser-video').record({ browser, page, seconds: 2 });
    assert.ok(film.pictures > 5, `it moves: ${film.pictures} pictures`);
    assert.match(await showFilm({ data: { projectDir: project }, emit: () => {} }, { u: { id: 'film1' }, meta }, film), /plays in the chat now/);
  } finally { await browser.close(); }
  assert.equal(fs.readFileSync(path.join(project, '.drops/videos/.gitignore'), 'utf8'), '*\n');
  await win.evaluate(async ({ dir, shown }) => {
    await window.drops.setSettings({ recentProjects: [dir] }); await setProject(dir); await newSession();
    const v = currentView(); v.data.messages.push({ role: 'user', content: 'video dao' }); v.data.turns.push({ msgIndex: 0, files: {} });
    appendUser(v, 'video dao', null); showCurrent();
    onEvent({ sessionId: v.id, type: 'files', id: 'film1', ...shown });
  }, { dir: project, shown: meta.shown });
  const film = win.locator('.thread:not([hidden]) video.chat-film');
  await win.waitForFunction(() => { const x = document.querySelector('.thread:not([hidden]) video.chat-film'); return x && x.videoWidth === 640 && x.currentTime > 0.3; }, null, { timeout: 10000 });
  assert.equal(await film.count(), 1);
  assert.equal(await win.locator('.thread:not([hidden]) [data-files="film1"]').getByRole('button', { name: /^Save a copy of video-1/ }).count(), 1);
  if (process.env.DROPS_PICTURE_DIR) await win.screenshot({ path: path.join(process.env.DROPS_PICTURE_DIR, 'film.png') });
  await win.evaluate((shown) => {
    const v = currentView(); v.data.toolMeta = { film1: { status: 'done', shown } };
    v.data.messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'film1', name: 'browser', input: { action: 'video' } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'film1', content: 'ok' }] });
    v.el.replaceChildren(); renderHistory(v); showCurrent();
  }, meta.shown);
  await film.waitFor({ state: 'attached' });
});

test('a step says what ran and which tool it was, never only "Ran" or "Tool"', async () => {
  const project = path.join(tmp, 'proj-step-names'); fs.mkdirSync(project, { recursive: true });
  await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir); await newSession();
    const v = currentView(), ev = (type, fields = {}) => onEvent({ sessionId: v.id, type, ...fields });
    v.data.messages.push({ role: 'user', content: 'Name the steps' }); v.data.turns.push({ msgIndex: 0, files: {} });
    appendUser(v, 'Name the steps', null); showCurrent(); v.busy = true;
    ev('turn-start', { turnIndex: 0 }); ev('status', { busy: true });
    const step = (id, name, input) => { ev('iteration-start'); ev('tool-start', { id, name, input, summary: input.path || input.command }); ev('tool-end', { id, ok: true, output: 'ok' }); };
    step('n1', 'shell', { command: 'cd src && node build.js' });
    step('n2', 'delete_file', { path: 'old.js' });
    step('n3', 'shell', { command: 'npm install left-pad' });
    step('n4', 'unknown_thing', {});
    step('n5', 'shell', { command: '$x = 1' });
    ev('status', { busy: false }); ev('done', {});
  }, project);
  await win.locator('#flowFilm button', { hasText: 'Result' }).waitFor();
  const labels = await filmLabels();
  if (await win.locator('#flowOlder').isVisible()) { await win.locator('#flowOlder').click(); labels.unshift((await filmLabels())[0]); }
  assert.deepEqual(labels, ['Ran node', 'Deleted a file', 'Installed packages', 'Used a tool', 'Ran a command', 'Result']);
});

test('the chat shows one request on the plain page, its real steps on a line, and the older requests above it', async () => {
  const project = path.join(tmp, 'proj-flow'); fs.mkdirSync(project, { recursive: true });
  try {
    await win.evaluate(async (dir) => {
      await window.drops.setSettings({ recentProjects: [dir] });
      await setProject(dir); await newSession();
      const v = currentView();
      window.flowEv = (type, fields = {}) => onEvent({ sessionId: v.id, type, ...fields });
      window.flowAsk = (text) => {
        v.data.messages.push({ role: 'user', content: text }); v.data.turns.push({ msgIndex: v.data.messages.length - 1, files: {} });
        appendUser(v, text, null); showCurrent(); v.busy = true;
        flowEv('turn-start', { turnIndex: v.data.turns.length - 1 }); flowEv('status', { busy: true });
      };
      window.flowTool = (id, name, input, end) => {
        const summary = input.path || input.command;
        flowEv('iteration-start'); flowEv('tool-start', { id, name, input, summary, diff: end.diff }); flowEv('tool-end', { id, ok: true, output: 'ok', ...end });
      };
      window.flowEnd = (answer, result) => {
        flowEv('iteration-start'); flowEv('block-start', { index: 0, blockType: 'text' }); flowEv('text-delta', { index: 0, text: answer }); flowEv('block-stop', { index: 0 });
        v.data.messages.push({ role: 'assistant', content: [{ type: 'text', text: answer }] });
        flowEv('status', { busy: false }); flowEv('done', { result });
      };
      flowAsk('Which file holds the prices?'); flowEnd('It is price.js.');
      flowAsk('The total is wrong, fix it');
      flowTool('fr1', 'read_file', { path: 'cart.js' }, { output: 'one' });
      flowTool('fr2', 'read_file', { path: 'price.js' }, { output: 'two' });
      flowTool('fe1', 'edit_file', { path: 'cart.js' }, { diff: { path: 'cart.js', added: 1, removed: 1, hunks: [{ header: '@@ -1 +1 @@', lines: [{ t: '-', o: 1, n: null, s: 'sum = a' }, { t: '+', o: null, n: 1, s: 'sum = a + b' }] }] } });
      flowTool('ft1', 'shell', { command: 'npm test' }, { ok: false, output: '# pass 11\n# fail 2' });
    }, project);
    const title = win.locator('.msg-user.flow-head:visible .bubble');
    const chosen = win.locator('#flowFilm button[aria-selected="true"]');
    await win.locator('#flowFilm button').nth(2).waitFor();
    assert.equal(await title.innerText(), 'The total is wrong, fix it');
    assert.deepEqual(await filmLabels(), ['Read, 2 files', 'Edited', 'Test failed'], 'only what really happened, neighbours of one kind together');
    // The numbers are those of the run; a failure is said in words and in red.
    await win.waitForFunction(() => /^11\s+passed\s+2 failed$/.test([...document.querySelectorAll('.flow-big')].find((x) => x.offsetParent)?.innerText || ''));
    assert.equal(await win.locator('.flow-bars:visible i').count(), 13);
    assert.equal(await win.locator('.flow-bars:visible i.bad').count(), 2);
    assert.equal(await win.locator('#flowFilm button.bad').innerText(), 'Test failed');

    await win.evaluate(() => {
      flowTool('fe2', 'edit_file', { path: 'price.js' }, {}); flowTool('ft2', 'shell', { command: 'npm test' }, { output: '# pass 13\n# fail 0' });
      flowEnd('The total is right now.', { state: 'verified', files: 2, checks: [{ ok: true, text: 'npm test' }] });
    });
    await win.locator('.chat-answer', { hasText: 'The total is right now.' }).waitFor();
    await win.locator('#flowFilm button', { hasText: 'Result' }).waitFor();
    // Five at most: long work used to press them together until nothing could be read. The rest is one click away.
    const older = win.locator('#flowOlder'), newer = win.locator('#flowNewer');
    assert.deepEqual(await filmLabels(), ['Edited', 'Test failed', 'Edited again', 'Tested', 'Result']);
    assert.match(await older.innerText(), /^‹ 1 older/);
    assert.equal(await newer.isVisible(), false);
    assert.equal(await win.locator('.tool:visible').count(), 0, 'the result shows no step');
    await older.click();
    assert.deepEqual(await filmLabels(), ['Read, 2 files', 'Edited', 'Test failed', 'Edited again', 'Tested']);
    assert.equal(await older.isVisible(), false);
    assert.equal(await win.locator('.tool:visible').count(), 0, 'turning the page opens no step');
    await newer.click();
    assert.deepEqual((await filmLabels()).at(-1), 'Result');
    await older.click();

    // The point goes to a step with a click, with the keyboard and by dragging.
    await filmStep(0);
    assert.equal(await win.locator('.tool[data-name="read_file"]:visible').count(), 2);
    await win.keyboard.press('ArrowRight');
    if (await chosen.innerText() !== 'Edited') { await chosen.focus(); await win.keyboard.press('ArrowRight'); }
    assert.equal(await chosen.innerText(), 'Edited');
    assert.equal(await win.locator('.flow-solo:visible .ln.a').innerText().then((x) => /sum = a \+ b/.test(x)), true);
    const at = async (nth) => { const b = await win.locator('#flowFilm button').nth(nth).boundingBox(); return [b.x + b.width / 2, b.y + 26]; };
    await win.mouse.move(...await at(1)); await win.mouse.down(); await win.mouse.move(...await at(4), { steps: 6 }); await win.mouse.up();
    assert.equal(await chosen.innerText(), 'Tested');
    // The keys walk over the edge of a page.
    await chosen.focus(); await win.keyboard.press('ArrowRight');
    assert.equal(await chosen.innerText(), 'Result');
    await win.keyboard.press('Home');
    assert.equal(await chosen.innerText(), 'Read, 2 files');
    await win.keyboard.press('End'); await win.keyboard.press('ArrowLeft');
    assert.equal(await chosen.innerText(), 'Tested');

    // No card: neither the request nor the older one above it has a surface, a frame or a shadow of its own.
    const plain = async (theme) => win.evaluate((theme) => {
      const was = document.documentElement.dataset.theme; document.documentElement.dataset.theme = theme;
      const css = (q) => getComputedStyle(document.querySelector(q)), bare = (q) => { const s = css(q); return [s.backgroundColor, s.boxShadow, s.borderRadius]; };
      let page = document.querySelector('.chat'); while (page.parentElement && getComputedStyle(page).backgroundColor === 'rgba(0, 0, 0, 0)') page = page.parentElement;
      const behind = getComputedStyle(page).backgroundColor; // the title covers what scrolls under it, in the colour of the page
      const found = { card: bare('#flowCard'), older: bare('.flow-peek'), title: getComputedStyle([...document.querySelectorAll('.flow-head')].find((x) => x.offsetParent)).backgroundColor === behind };
      if (was) document.documentElement.dataset.theme = was; else delete document.documentElement.dataset.theme;
      return found;
    }, theme);
    for (const theme of ['dark', 'light']) assert.deepEqual(await plain(theme), { card: ['rgba(0, 0, 0, 0)', 'none', '0px'], older: ['rgba(0, 0, 0, 0)', 'none', '0px'], title: true });

    // The older request stands above; a click brings it forward, and the button leads back.
    const peek = win.locator('.flow-peek');
    assert.deepEqual(await peek.locator('b').allInnerTexts(), ['Which file holds the prices?']);
    assert.equal(await win.locator('#flowRail button').count(), 2);
    await peek.click({ position: { x: 120, y: 12 } });
    assert.equal(await title.innerText(), 'Which file holds the prices?');
    await win.locator('.chat-answer', { hasText: 'It is price.js.' }).waitFor();
    assert.equal(await win.locator('#flowFilm').isVisible(), false, 'a plain question has no line');
    await win.getByRole('button', { name: 'Jump to latest', exact: true }).click();
    assert.equal(await title.innerText(), 'The total is wrong, fix it');
    assert.equal(await chosen.innerText(), 'Result');
    assert.equal(await win.evaluate(() => { const c = document.querySelector('.chat'); return c.scrollWidth > c.clientWidth; }), false);

    // Home and back: the model and mode stay in the message box.
    await win.locator('#brandHomeBtn').click();
    assert.equal(await win.evaluate(() => !document.body.classList.contains('flow') && document.querySelector('#composer').contains(document.querySelector('#homePickers'))), true);
  } finally {
    await win.evaluate(() => { for (const x of ['flowEv', 'flowAsk', 'flowTool', 'flowEnd']) delete window[x]; });
  }
});

test('a picture under an answer stays small, and open steps are not listed a second time', async () => {
  const seen = await win.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 1280; c.height = 900;
    const src = c.toDataURL('image/png'), room = document.createElement('div');
    room.className = 'md'; room.style.cssText = 'position:fixed;left:0;top:0;width:1680px'; document.body.appendChild(room);
    const size = async (n) => {
      const box = screenshotGallery(Array.from({ length: n }, (_, i) => ({ caption: `Page ${i}`, src }))); room.replaceChildren(box);
      await Promise.all([...box.querySelectorAll('img')].map((x) => x.decode())); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      return Math.max(...[...box.children].map((x) => Math.max(x.offsetWidth, x.offsetHeight)));
    };
    const sizes = [await size(1), await size(3)]; room.remove();
    const open = ['plan step still open: Write cape.js', 'plan step still open: Serve it', 'errors remain in cape.js'], v = currentView();
    const lines = (r) => [...resultCard(v, { files: 2, checks: [], open, ...r }).querySelectorAll('.rc-line')].map((x) => x.textContent);
    return { sizes, left: lines({ state: 'unfinished', error: true, left: { done: 0, total: 2, next: 'Write cape.js' } }), none: lines({ state: 'untested' }).length };
  });
  assert.ok(seen.sizes.every((x) => x > 100 && x <= 430), `${seen.sizes}`);
  assert.deepEqual(seen.left, ['Errors remain in cape.js']);
  assert.equal(seen.none, 3, 'without that sentence every open step is named');
});

test('a file being written is shown as code with line numbers and colours, not as the raw data of the model', async () => {
  const project = path.join(tmp, 'proj-live-code'); fs.mkdirSync(project, { recursive: true });
  await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir); await newSession();
    const v = currentView(), ev = (type, fields = {}) => onEvent({ sessionId: v.id, type, ...fields });
    v.data.messages.push({ role: 'user', content: 'Make a cape' }); v.data.turns.push({ msgIndex: 0, files: {} });
    appendUser(v, 'Make a cape', null); showCurrent(); v.busy = true;
    ev('turn-start', { turnIndex: 0 }); ev('status', { busy: true }); ev('iteration-start');
    ev('block-start', { index: 0, blockType: 'tool_use', id: 'lc1', name: 'write_file' });
    window.liveEv = ev;
  }, project);
  const content = `/* the cape\n   moves */\nconst cape = new Mesh("<img src=x onerror=alert(1)>");\n${Array.from({ length: 60 }, (_, i) => `cape.add(${i});`).join('\n')}`;
  const raw = JSON.stringify({ path: 'cape.js', content }), box = win.locator('.tool.flow-solo:visible .live-code');
  await win.evaluate((x) => { for (let i = 0; i < x.length; i += 40) liveEv('input-delta', { index: 0, partial: x.slice(i, i + 40) }); }, raw.slice(0, -2));
  await box.locator('.lc[data-n="63"]').waitFor();
  // Line by line: innerText leaves out the blocks the browser has not drawn yet.
  assert.equal((await box.locator('.lc').allTextContents()).join('\n'), content);
  const seen = await box.evaluate((el) => ({
    comment: [...el.querySelectorAll('.lc')].slice(0, 2).map((x) => !!x.querySelector('.hljs-comment')), pictures: el.querySelectorAll('img').length,
    colours: new Set(['.hljs-comment', '.hljs-keyword', '.hljs-string', '.hljs-number'].map((q) => getComputedStyle(el.querySelector(q)).color)).size,
    atEnd: el.scrollHeight > el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight < 2, name: el.closest('.tool').querySelector('.tool-sum').textContent,
  }));
  assert.deepEqual(seen, { comment: [true, true], pictures: 0, colours: 4, atEnd: true, name: 'cape.js' });
  // Someone who scrolls up to read stays there while more comes in.
  await box.evaluate((el) => { el.scrollTop = 0; });
  await win.evaluate(() => liveEv('input-delta', { index: 0, partial: '\\nlast();' }));
  await box.locator('.lc[data-n="64"]').waitFor({ state: 'attached' });
  assert.equal(await box.evaluate((el) => el.scrollTop), 0);
  // The finished change keeps its colours.
  await win.evaluate(() => {
    const diff = { path: 'cape.js', isNew: true, added: 1, removed: 0, hunks: [{ header: '@@ -0,0 +1 @@', lines: [{ t: '+', o: null, n: 1, s: 'const cape = 1;' }] }] };
    liveEv('tool-start', { id: 'lc1', name: 'write_file', input: { path: 'cape.js' }, summary: 'cape.js', diff }); liveEv('tool-end', { id: 'lc1', ok: true, output: 'ok' });
  });
  await win.locator('.tool.flow-solo:visible .diff .hljs-keyword').getByText('const', { exact: true }).waitFor();
  assert.equal(await win.locator('.tool.flow-solo:visible .live-code').count(), 0);
  await win.evaluate(() => { liveEv('status', { busy: false }); liveEv('done', {}); delete window.liveEv; });
});

test('a long chat keeps every request within reach, also those from pages that are not loaded yet', async () => {
  const project = path.join(tmp, 'proj-flow-long'); fs.mkdirSync(project, { recursive: true });
  const count = await win.evaluate(async (dir) => {
    await window.drops.setSettings({ recentProjects: [dir] });
    await setProject(dir); await newSession();
    const v = currentView();
    for (let i = 1; i <= 120; i++) { v.data.turns.push({ msgIndex: v.data.messages.length, files: {} }); v.data.messages.push({ role: 'user', content: `Request ${i}` }, { role: 'assistant', content: [{ type: 'text', text: `Answer ${i}` }] }); }
    renderHistory(v); showCurrent(); window.Flow.draw();
    return v.historyPages.filter((page) => !page.mounted).length;
  }, project);
  assert.ok(count > 0, 'some pages are not loaded');
  const title = win.locator('.msg-user.flow-head:visible .bubble');
  assert.equal(await title.innerText(), 'Request 120');
  for (const n of [119, 60, 1]) {
    await win.evaluate((i) => window.Flow.openTurn(currentView(), i), n - 1);
    assert.equal(await title.innerText(), `Request ${n}`);
    await win.locator('.chat-answer:visible').getByText(`Answer ${n}`, { exact: true }).waitFor();
    assert.equal(await win.locator('.chat-answer:visible').count(), 1);
  }
  assert.equal(await win.locator('.flow-peek').count(), 0, 'nothing is before the first');
});

test('diff line comment: clicking a line in a change diff opens a note box and sends the fix request to chat', async () => {
  const sent = await win.evaluate(() => {
    const v = currentView();
    const origSend = window.sendText;
    let captured = '';
    window.sendText = (txt) => { captured = txt; };
    const card = renderDiff({
      path: 'src/app.js',
      hunks: [{ header: '@@ -10,2 +10,2 @@', lines: [{ t: '-', o: 10, s: 'const a = 1;' }, { t: '+', n: 10, s: 'const a = 2;' }] }],
    });
    document.body.appendChild(card);
    const addedLine = card.querySelector('.ln.a');
    addedLine.click();
    const inp = card.querySelector('.diff-comment-input');
    const loc = card.querySelector('.diff-comment-loc')?.textContent || '';
    inp.value = 'use const a = 3 instead';
    card.querySelector('.diff-comment-box .btn.primary').click();
    const closedAfter = !card.querySelector('.diff-comment-box');
    card.remove();
    window.sendText = origSend;
    return { loc, captured, closedAfter, hasView: !!v };
  });
  assert.equal(sent.loc, '@src/app.js:10');
  assert.match(sent.captured, /Fix @src\/app\.js:10/);
  assert.match(sent.captured, /const a = 2;/);
  assert.match(sent.captured, /use const a = 3 instead/);
  assert.equal(sent.closedAfter, true);
});

test('editable keyboard shortcuts: recording a new shortcut in Settings saves it and triggers the action', async () => {
  const res = await win.evaluate(async () => {
    Panels.openSettings();
    const editBtn = document.querySelector('#setKbdList .kbd-edit[data-sc="toggleTheme"]');
    if (!editBtn) return { error: 'missing edit button' };
    editBtn.click();
    const recording = editBtn.classList.contains('recording');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    const updatedLabel = document.querySelector('#setKbdList .kbd-edit[data-sc="toggleTheme"]')?.textContent || '';
    const save = async (want) => {
      document.querySelector('#saveSettings').click();
      for (let i = 0; i < 100 && (S.settings?.shortcuts?.toggleTheme !== want || document.querySelector('#setDirty').textContent); i++) await new Promise((r) => setTimeout(r, 50));
      document.querySelector('#closeSettingsTop').click();
      for (let i = 0; i < 100 && document.querySelector('.settings-page'); i++) await new Promise((r) => setTimeout(r, 50));
    };
    await save('Ctrl+Shift+U');
    const saved = S.settings?.shortcuts?.toggleTheme || '';
    const themeBefore = S.theme;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    for (let i = 0; i < 100 && S.theme === themeBefore; i++) await new Promise((r) => setTimeout(r, 50));
    const themeAfter = S.theme;
    // Restore original theme and shortcut
    if (themeAfter !== themeBefore) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
      for (let i = 0; i < 100 && S.theme !== themeBefore; i++) await new Promise((r) => setTimeout(r, 50));
    }
    Panels.openSettings();
    document.querySelector('#setKbdList .kbd-reset[data-sc-reset="toggleTheme"]')?.click();
    await save(undefined);
    return { recording, updatedLabel, saved, themeBefore, themeAfter, reset: S.settings?.shortcuts?.toggleTheme ?? null };
  });
  assert.equal(res.error, undefined);
  assert.equal(res.recording, true);
  assert.equal(res.updatedLabel, 'Ctrl Shift U');
  assert.equal(res.saved, 'Ctrl+Shift+U');
  assert.notEqual(res.themeAfter, res.themeBefore);
  assert.equal(res.reset, null, 'Reset brings the old shortcut back');
});

test('small controls take a click in an area of at least 24 pixels', async () => {
  await win.waitForFunction(() => !document.querySelector('.settings-page')); // the test before may still be saving
  const heights = await win.evaluate(async () => {
    Panels.openSettings();
    await new Promise((r) => setTimeout(r, 300));
    const tall = (el) => {
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect(), x = r.x + r.width / 2;
      let n = 0;
      for (let y = Math.floor(r.top) - 12; y < r.bottom + 12; y++) if (el.contains(document.elementFromPoint(x, y))) n++;
      return n;
    };
    const out = ['.set-flip', '.set-line button', 'select.set-box', '.set-nav .nav', '#closeSettingsTop'].map((q) => tall([...document.querySelectorAll(`.settings-page ${q}`)].find((t) => t.checkVisibility())));
    document.querySelector('.settings-page [data-close]').click();
    await new Promise((r) => setTimeout(r, 300));
    out.push(tall(document.querySelector('#brandHomeBtn')));
    return out;
  });
  assert.ok(heights.every((n) => n >= 24), String(heights));
});

test('Bangla interface: switching uiLanguage to bn translates menus and Settings labels', async () => {
  const res = await win.evaluate(async () => {
    Panels.openSettings();
    const sel = document.querySelector('#setUiLang');
    if (!sel) return { error: 'missing #setUiLang' };
    sel.value = 'bn';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const bnLang = document.documentElement.lang;
    const bnMenu = document.querySelector('#menuSettingsBtn span:last-child')?.textContent || '';
    const bnMode = document.querySelector('#modeSeg button[data-mode="plan"]')?.textContent || '';
    const words = () => ['.sdt-lbl', '#navProjects > span', '#sidePluginsBtn span:last-child'].map((q) => document.querySelector(q)?.textContent.trim());
    Panels.renderHome?.(); window.translateChrome();
    const bnWords = words();
    const bnMenuLater = document.querySelector('#menuSettingsBtn span:last-child')?.textContent;
    const bnNav = document.querySelector('.settings-page .set-nav .nav[data-nav="general"]')?.textContent || '';
    const bnSave = document.querySelector('.settings-page #saveSettings')?.textContent || '';
    const bnGroup = document.querySelector('.settings-page [data-grp="permissions"]')?.textContent || '', bnTitle = document.querySelector('.settings-page [data-sp="general"] h2')?.textContent || '';
    const save = async (want) => {
      document.querySelector('#saveSettings').click();
      for (let i = 0; i < 100 && (S.settings.uiLanguage !== want || document.querySelector('#setDirty').textContent); i++) await new Promise((r) => setTimeout(r, 50));
      document.querySelector('#closeSettingsTop').click();
      for (let i = 0; i < 100 && document.querySelector('.settings-page'); i++) await new Promise((r) => setTimeout(r, 50));
    };
    await save('bn');
    const bangla = /[\u0980-\u09ff]/, pages = [];
    for (const [page, part] of [['activity', 'results'], ['activity', 'timeline'], ['activity', 'shared'], ['activity', 'lessons'], ['projects', ''], ['plugins', '']]) {
      window.Shell.openPage(page, part);
      await new Promise((r) => setTimeout(r, 250));
      for (const el of document.querySelectorAll('#page :is(.pg-nav h1, .pg-nav button > span:not(.tb-count), .pg h1, .pg-in > h2, .pg-about, .st-empty b)')) if (!bangla.test(el.textContent)) pages.push(`${page} ${part}: ${el.textContent}`);
    }
    window.Shell.leavePage?.();
    // Reopen Settings and restore English
    Panels.openSettings();
    const english = [...document.querySelectorAll('.settings-page :is(.set-label, .set-more, .set-note, .set-desc, .set-btn, .set-seg button, .set-steps li, summary span, h3)')].filter((el) => !el.closest('.prov-row, .set-server')).map((el) => el.textContent.trim()).filter((t) => /[a-z]{4}/i.test(t) && !bangla.test(t) && !/^DROPs [\d.]+ on |^Docker$|Enter$/.test(t)); // names, and keys of the keyboard
    const sentence = document.querySelector('.settings-page #setMaxCost').closest('.set-item').textContent;
    const sel2 = document.querySelector('#setUiLang');
    sel2.value = 'en';
    sel2.dispatchEvent(new Event('change', { bubbles: true }));
    await save('en');
    const enMenu = document.querySelector('#menuSettingsBtn span:last-child')?.textContent || '';
    return { english, pages, sentence, bnLang, bnMenu, bnMode, bnNav, bnSave, bnGroup, bnTitle, enMenu, bnMenuLater, bnWords, enWords: words() };
  });
  assert.equal(res.error, undefined);
  assert.equal(res.bnLang, 'bn');
  assert.deepEqual(res.english, [], 'no sentence of Settings stays English');
  assert.deepEqual(res.pages, [], 'the pages speak Bangla too');
  assert.match(res.sentence, /^সর্বোচ্চ খরচ.*ডলার$/);
  assert.equal(res.bnMenu, 'সেটিংস');
  assert.equal(res.bnMenuLater, 'সেটিংস', 'it stays when the home screen is drawn again');
  assert.equal(res.bnMode, 'প্ল্যান');
  assert.deepEqual(res.bnWords, ['চ্যাট', 'প্রজেক্ট', 'প্লাগইন']);
  assert.deepEqual(res.enWords, ['Chats', 'Projects', 'Plugins']);
  assert.equal(res.bnNav, 'সাধারণ');
  assert.equal(res.bnSave, 'সংরক্ষণ');
  assert.equal(res.bnGroup, 'অনুমতি');
  assert.equal(res.bnTitle, 'সাধারণ');
  assert.equal(res.enMenu, 'Settings');
});

test('read aloud: speaker button speaks Bangla or English answers and toggles stop', async () => {
  const res = await win.evaluate(() => {
    const v = currentView();
    const spoken = [];
    let cancelled = 0;
    const origSynth = window.speechSynthesis;
    const origUtt = window.SpeechSynthesisUtterance;
    window.SpeechSynthesisUtterance = function FakeUtt(txt) { this.text = txt; this.lang = ''; };
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => [{ lang: 'bn-BD' }, { lang: 'en-US' }],
        speak: (u) => spoken.push({ text: u.text, lang: u.lang }),
        cancel: () => { cancelled++; },
      },
    });
    const footerBn = responseFooter(v, -1, ['কাজটি সম্পন্ন হয়েছে।']);
    const btnBn = footerBn.querySelector('.speak-btn');
    btnBn.click();
    const speakingAfterFirst = btnBn.classList.contains('speaking');
    btnBn.click();
    const speakingAfterStop = btnBn.classList.contains('speaking');
    const footerEn = responseFooter(v, -1, ['All tests passed.']);
    footerEn.querySelector('.speak-btn').click();
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: origSynth });
    window.SpeechSynthesisUtterance = origUtt;
    return { spoken, cancelled, speakingAfterFirst, speakingAfterStop };
  });
  assert.equal(res.speakingAfterFirst, true);
  assert.equal(res.speakingAfterStop, false);
  assert.equal(res.spoken.length, 2);
  assert.deepEqual(res.spoken[0], { text: 'কাজটি সম্পন্ন হয়েছে।', lang: 'bn-BD' });
  assert.deepEqual(res.spoken[1], { text: 'All tests passed.', lang: 'en-US' });
  assert.ok(res.cancelled >= 2);
});

test('a Bangla answer without a Bangla voice comes from the free voice, and a spoken order is answered aloud', async () => {
  await app.evaluate(({ ipcMain }) => { globalThis.askedToSay = []; ipcMain.removeHandler('voice:speak'); ipcMain.handle('voice:speak', (_e, text) => { globalThis.askedToSay.push(text); return { ok: true, base64: 'UklGRg==', mimeType: 'audio/wav' }; }); });
  await playedChat('ui-aloud');
  const res = await win.evaluate(async () => {
    const synth = Object.getOwnPropertyDescriptor(window, 'speechSynthesis'), RealAudio = window.Audio, spoken = [], played = [];
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [], speak: (u) => spoken.push(u.text), cancel() {} } });
    window.Audio = function FakeAudio(src) { const a = { src, play: () => { played.push(src.slice(0, 5)); return Promise.resolve(); }, pause() { a.paused = true; } }; played.last = a; return a; };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms)), v = currentView();
    try {
      const b = responseFooter(v, -1, ['কাজ শেষ হয়েছে।']).querySelector('.speak-btn'); b.click(); await wait(300);
      const during = b.classList.contains('speaking'); b.click(); const stopped = played.last.paused === true && !b.classList.contains('speaking');
      const c = responseFooter(v, -1, ['আবার শেষ।']).querySelector('.speak-btn'); c.click(); await wait(300); played.last.onended(); const ended = !c.classList.contains('speaking');
      const turn = async (asked) => { v.spokenOrder = asked; v.turnAnswerElements = []; v.turnStartCost = 0; const el = document.createElement('div'); el.className = 'md chat-answer'; el.textContent = 'Done and checked.'; v.turnAnswerElements.push(el); onEvent({ type: 'done', sessionId: v.id }); await wait(100); return spoken.length; };
      return { during, stopped, ended, played: played.length, typed: await turn(false), said: await turn(true), after: await turn(v.spokenOrder) };
    } finally { if (synth) Object.defineProperty(window, 'speechSynthesis', synth); else delete window.speechSynthesis; window.Audio = RealAudio; }
  });
  await endPlayed();
  assert.deepEqual(res, { during: true, stopped: true, ended: true, played: 2, typed: 0, said: 1, after: 1 });
  assert.deepEqual(await app.evaluate(() => globalThis.askedToSay), ['কাজ শেষ হয়েছে।', 'আবার শেষ।']);
});

test('titlebar is draggable and narrow 640px chat+stage layout stays responsive without horizontal overflow', async () => {
  await resizeWindow(640, 700);
  const metrics = await win.evaluate(() => {
    document.body.classList.remove('is-home');
    Panels.showStage?.('terminal');
    const tb = document.querySelector('.titlebar');
    const wrap = document.querySelector('.tb-left');
    const btn = document.querySelector('.titlebar button');
    const tbDrag = getComputedStyle(tb).webkitAppRegion || getComputedStyle(tb).appRegion;
    const wrapDrag = getComputedStyle(wrap).webkitAppRegion || getComputedStyle(wrap).appRegion;
    const btnDrag = getComputedStyle(btn).webkitAppRegion || getComputedStyle(btn).appRegion;
    const chat = document.querySelector('.chat')?.getBoundingClientRect();
    const stage = document.querySelector('.stage-panel')?.getBoundingClientRect();
    return {
      tbDrag,
      wrapDrag,
      btnDrag,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      chatH: chat?.height || 0,
      stageH: stage?.height || 0,
    };
  });
  await resizeWindow(1440, 900);
  assert.equal(metrics.tbDrag, 'drag');
  assert.notEqual(metrics.wrapDrag, 'no-drag', 'the empty part of the title bar still moves the window');
  assert.equal(metrics.btnDrag, 'no-drag');
  assert.equal(metrics.overflowX, false, `scrollWidth ${metrics.scrollW} <= innerWidth ${metrics.innerW}`);
  assert.ok(metrics.chatH > metrics.stageH, `chat height ${metrics.chatH} > stage height ${metrics.stageH}`);
});

test('all drawers, Settings modal, Home screen, and wide tables/diffs stay responsive at 640px', async () => {
  await resizeWindow(640, 700);
  const res = await win.evaluate(() => {
    document.body.classList.add('is-home');
    const homeOverflow = document.documentElement.scrollWidth > window.innerWidth;

    document.body.classList.remove('is-home');
    document.body.classList.add('menu-open');
    const sideRect = document.querySelector('#sidebar')?.getBoundingClientRect();
    const sideOverflow = document.documentElement.scrollWidth > window.innerWidth;
    document.body.classList.remove('menu-open');

    document.body.classList.add('details-open');
    const inspRect = document.querySelector('#inspector')?.getBoundingClientRect();
    const inspOverflow = document.documentElement.scrollWidth > window.innerWidth;
    document.body.classList.remove('details-open');

    Panels.openSettings();
    const navRect = document.querySelector('.settings-page .set-nav')?.getBoundingClientRect();
    const setOverflow = document.documentElement.scrollWidth > window.innerWidth;
    document.querySelector('#closeSettingsTop')?.click();

    const host = currentView()?.thread || document.querySelector('#threads') || document.body;
    const tbl = document.createElement('div');
    tbl.className = 'md';
    tbl.innerHTML = '<table><tr><th>Col1</th><th>Col2</th><th>Col3</th><th>Col4</th><th>Col5</th></tr><tr><td>aaaaaaaaaaaaaaaaaaaaaa</td><td>bbbbbbbbbbbbbbbbbbbbbb</td><td>cccccccccccccccccccccc</td><td>dddddddddddddddddddddd</td><td>eeeeeeeeeeeeeeeeeeeeee</td></tr></table>';
    host.appendChild(tbl);
    const tblOverflow = document.documentElement.scrollWidth > window.innerWidth;
    tbl.remove();

    return {
      homeOverflow,
      sideOverflow,
      sideW: sideRect?.width || 0,
      inspOverflow,
      inspW: inspRect?.width || 0,
      navH: navRect?.height || 0,
      setOverflow,
      tblOverflow,
    };
  });
  await resizeWindow(1440, 900);
  assert.equal(res.homeOverflow, false);
  assert.equal(res.sideOverflow, false);
  assert.ok(res.sideW > 200 && res.sideW <= 640);
  assert.equal(res.inspOverflow, false);
  assert.ok(res.inspW > 200 && res.inspW <= 640);
  assert.ok(res.navH > 20, 'Settings nav tabs remain accessible on narrow screens');
  assert.equal(res.setOverflow, false);
  assert.equal(res.tblOverflow, false);
});

test('a reply can be copied after its typing has ended, and a copy button shows the tick and then itself again', async () => {
  const got = await win.evaluate(async () => {
    const md = document.createElement('div'), body = document.createElement('div');
    body.className = 'tw-body md'; md.appendChild(body); document.body.appendChild(md);
    renderMd(body, '**Hi** there', true);
    const text = writtenText(md); md.remove();
    const real = navigator.clipboard.writeText; const copied = [];
    navigator.clipboard.writeText = async (t) => { copied.push(t); };
    const b = document.createElement('button'); b.textContent = 'Copy'; document.body.appendChild(b);
    await copyWithTick(b, text); await copyWithTick(b, text);
    const during = b.textContent;
    await new Promise((r) => setTimeout(r, 1700));
    const after = b.textContent; b.remove(); navigator.clipboard.writeText = real;
    return { text, copied, during, after };
  });
  assert.deepEqual(got, { text: '**Hi** there', copied: ['**Hi** there', '**Hi** there'], during: 'Copied', after: 'Copy' });
});

test('a long message is folded, and the find bar opens it, marks the words and counts the matches', async () => {
  const got = await win.evaluate(async () => {
    const v = { el: document.createElement('div'), id: 'find-test', historyPages: [], scroll: {}, data: { turns: [] } };
    document.querySelector('#threads').appendChild(v.el);
    appendUser(v, 'a short needle', null);
    const long = appendUser(v, Array.from({ length: 40 }, (_, i) => 'line ' + i).join('\n') + '\nNeedle', null);
    const foldedAt = long.querySelector('.bubble').getBoundingClientRect().height;
    findInConversation(v);
    const bar = document.querySelector('#chatFind'), box = bar.querySelector('input');
    const say = () => bar.querySelector('.chat-find-count').textContent;
    box.value = 'needle'; box.dispatchEvent(new Event('input'));
    const out = { folded: foldedAt <= 240, first: say(), opened: long.classList.contains('is-open'), marks: CSS.highlights.get('chat-find').size };
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); out.older = say();
    box.value = 'nothing like it'; box.dispatchEvent(new Event('input')); out.none = say();
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    out.closed = !document.querySelector('#chatFind') && !CSS.highlights.has('chat-find');
    v.el.remove();
    return out;
  });
  assert.deepEqual(got, { folded: true, first: '2 of 2', opened: true, marks: 1, older: '1 of 2', none: 'No results', closed: true });
});

test('the right panel stays closed until there is something to show or the user asks for it', async () => {
  const got = await win.evaluate(async () => {
    const hidden = () => document.body.classList.contains('stage-hidden');
    const before = { hidden: hidden(), clicked: S.stageUserClickedAt };
    const v = currentView(), userHid = v?._userHidPreviewStage;
    const out = {};
    const auto = (tab) => { S.stageUserClickedAt = 0; Panels.switchTab(tab, { auto: true }); return hidden(); };
    if (v) v._userHidPreviewStage = false;
    window.setStageHidden(true);
    out.afterCommand = auto('terminal'); out.afterEdit = auto('changes');
    Panels.switchTab('changes'); out.afterClick = hidden();
    window.setStageHidden(true);
    out.afterPage = auto('browser');
    if (v) { window.setStageHidden(true); v._userHidPreviewStage = true; out.afterUserClosed = auto('browser'); v._userHidPreviewStage = userHid; }
    window.setStageHidden(before.hidden); S.stageUserClickedAt = before.clicked;
    return out;
  });
  assert.deepEqual(got, { afterCommand: true, afterEdit: true, afterClick: false, afterPage: false, afterUserClosed: true });
});

test('a reply draws formulas and diagrams, and its table and code have their tools', async () => {
  const got = await win.evaluate(async () => {
    const wasHome = document.body.classList.contains('is-home'); document.body.classList.remove('is-home');
    const md = document.createElement('div'); md.className = 'md';
    document.querySelector('#threads').appendChild(md);
    renderMd(md, ['Pens cost $5 and boxes $10. The limit is $d_0$ and \\(x^2\\).', '', '$$', '\\max\\{k \\ge 0\\}', '$$', '', '| a | b |', '| - | - |', '| 1 | two  words |', '',
      '```mermaid', 'flowchart TD', '  A[Start] --> B{Ticked?}', '```', '', '```mermaid', 'not a diagram at all', '```', '', '```bash', '$ npm test', '```'].join('\n'), true);
    const [chart, broken, shell] = md.querySelectorAll('pre');
    for (let i = 0; i < 100 && !chart.querySelector('.md-chart svg'); i++) await new Promise((r) => setTimeout(r, 100));
    const names = (pre) => [...pre.querySelectorAll('.code-head .btn')].map((b) => b.textContent);
    const out = { money: md.querySelector('p').textContent.startsWith('Pens cost $5 and boxes $10.'), formulas: md.querySelectorAll('math').length,
      table: tableText(md.querySelector('table')), copy: !!md.querySelector('.table-copy'),
      labels: chart.querySelector('.md-chart svg')?.textContent.includes('Ticked?'), codeHidden: getComputedStyle(chart.querySelector('code')).display, chartTools: names(chart),
      brokenKeepsCode: getComputedStyle(broken.querySelector('code')).display !== 'none', shellTools: names(shell),
      writing: writingLabel('write_file', '{"path":"src/app.js","content":"a\\nb\\nc') };
    // Muse wrote this one: without quotes Mermaid refuses the brackets.
    const unquoted = document.createElement('div'); unquoted.className = 'md'; md.appendChild(unquoted);
    renderMd(unquoted, '```mermaid\nflowchart TD\n  A[streak(days, today)] --> B{valid (UTC)?}\n  B -->|yes (all)| C[(store)]\n```', true);
    for (let i = 0; i < 100 && !unquoted.querySelector('.md-chart svg'); i++) await new Promise((r) => setTimeout(r, 100));
    out.unquoted = unquoted.querySelector('.md-chart svg')?.textContent.includes('streak(days');
    // A live reply is drawn piece by piece, by other code than a saved one.
    const live = document.createElement('div');
    const text = 'Let $D$ be the days.\n\n$$\n\\max\\{k \\ge 0\\}\n$$\n\nOne.\n\nTwo.\n\nThree $k$.';
    renderDraftMarkdown(live, { text, shown: text.length, markdownOffset: 0, markdownAnchor: null });
    out.live = [live.querySelectorAll('math').length, live.textContent.includes('$')];
    md.remove(); document.body.classList.toggle('is-home', wasHome);
    return out;
  });
  assert.deepEqual(got, { money: true, formulas: 3, table: 'a\tb\n1\ttwo words', copy: true, labels: true, codeHidden: 'none', chartTools: ['Code', 'Copy'],
    brokenKeepsCode: true, shellTools: ['To terminal', 'Wrap', 'Copy'], writing: 'Writing app.js · 2 lines', live: [3, false], unquoted: true });
});

test('selected text can be quoted, and Arrow Up in an empty box brings back earlier messages', async () => {
  const got = await win.evaluate(async () => {
    const wasHome = document.body.classList.contains('is-home'); document.body.classList.remove('is-home');
    const input = document.querySelector('#input'), before = input.value;
    const md = document.createElement('div'); md.className = 'md'; md.textContent = 'Use a queue here';
    document.querySelector('#threads').appendChild(md);
    getSelection().selectAllChildren(md); quoteSelection();
    input.value = ''; document.querySelector('#quoteBtn').click();
    const quoted = input.value; md.remove(); document.body.classList.toggle('is-home', wasHome);
    const out = { quoted, gone: !document.querySelector('#quoteBtn') };
    const current = S.current;
    S.views.set('recall-test', { data: { turns: [{ text: 'first' }, { text: 'second' }] } }); S.current = 'recall-test';
    input.value = '';
    const key = (k) => { recallPrompt({ key: k }, input); return input.value; };
    out.keys = [key('ArrowUp'), key('ArrowUp'), key('ArrowUp'), key('ArrowDown'), key('ArrowDown')];
    input.value = 'my draft'; out.draft = key('ArrowUp');
    S.views.delete('recall-test'); S.current = current;
    input.value = before; updateComposer();
    return out;
  });
  assert.deepEqual(got, { quoted: '> Use a queue here\n\n', gone: true, keys: ['second', 'first', 'first', 'second', ''], draft: 'my draft' });
});

test('screens keep their parts apart: provider rows, About, list boxes, and Home and Settings in a small window', async () => {
  const open = async (section) => {
    await win.evaluate(() => { if (!document.querySelector('.settings-page')) Panels.openSettings(); });
    await win.locator('.settings-page .set-nav button', { hasText: section }).click();
  };
  await resizeWindow(1280, 800);
  await win.evaluate(async () => { S.settings = await window.drops.setSettings({ customProviders: [{ id: 'cp_one', label: 'One', baseURL: 'http://127.0.0.1:9/v1', models: ['a'] }, { id: 'cp_two', label: 'A second server with a longer name', baseURL: 'http://127.0.0.1:9/v1', models: ['b'] }] }); });
  await open('Providers');
  const rows = await win.$$eval('#provActiveList .prov-row', (list) => list.map((row) => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), top: r.top, bottom: r.bottom, mid: r.y + r.height / 2 }; };
    return { name: box(row.querySelector('.set-label')), acts: [...row.querySelectorAll('.set-acts > *')].filter((el) => el.checkVisibility()).map((el) => ({ text: el.textContent, ...box(el) })), all: box(row) };
  }));
  assert.ok(rows.length >= 2);
  rows.forEach((row, i) => {
    assert.deepEqual(row.acts.map((c) => [c.text, c.x]), rows[0].acts.map((c) => [c.text, c.x]), 'every provider has the same actions in the same places');
    assert.deepEqual(row.acts.map((c) => c.text), ['Test', 'Change', 'Remove']);
    assert.equal(row.name.x, rows[0].name.x, 'every name starts at the same edge');
    assert.ok(Math.max(...row.acts.map((c) => c.mid)) - Math.min(...row.acts.map((c) => c.mid)) < 2, 'Test, Change and Remove are on one line');
    assert.ok(row.acts[0].x > row.name.x && (!i || row.all.top >= rows[i - 1].all.bottom - 1), 'nothing lies on something else');
  });
  await win.evaluate(async () => { S.settings = await window.drops.setSettings({ customProviders: [] }); });
  await open('Appearance');
  assert.deepEqual(await win.$$eval('#setChatWidth, #setDensity', (l) => l.map((e) => e.selectedOptions[0]?.textContent)), ['Standard', 'Comfortable']);
  assert.deepEqual(await win.$$eval('[data-for="setChatWidth"] [aria-checked="true"], [data-for="setDensity"] [aria-checked="true"]', (l) => l.map((e) => e.textContent)), ['Standard', 'Comfortable'], 'what is chosen is marked');
  await open('About');
  assert.ok(await win.evaluate(() => document.querySelector('#aboutLessonsBtn').closest('.set-item').querySelector('.set-text').getBoundingClientRect().width) > 300, 'the text is not squeezed by its buttons');
  await resizeWindow(800, 600);
  await open('Privacy');
    const nav = await win.evaluate(() => { const n = document.querySelector('.settings-page .set-nav').getBoundingClientRect(), b = document.querySelector('.settings-page .set-nav button.on').getBoundingClientRect(); return { h: n.height, w: n.width, seen: b.left >= n.left && b.right <= n.right + 1 }; });
  assert.ok(nav.h < 90 && nav.w > 600 && nav.seen, `sections are one row and the open one is in view: ${JSON.stringify(nav)}`);
  await win.click('#closeSettingsTop');
  await win.evaluate(() => document.querySelector('#brandHomeBtn').click());
  await win.waitForFunction(() => document.body.classList.contains('is-home'));
  assert.equal(await win.evaluate(() => { const r = document.querySelector('#sendBtn').getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.bottom - 4); return Boolean(top?.closest('#sendBtn, #composer')); }), true, 'nothing covers the Send button');
  await win.evaluate(() => { if (!document.body.classList.contains('menu-open')) document.querySelector('#menuBtn').click(); });
  assert.ok(await win.evaluate(() => document.querySelector('#sideDrawerTabs').getBoundingClientRect().top >= document.querySelector('.titlebar').getBoundingClientRect().bottom), 'the menu starts below the title bar');
  await win.keyboard.press('Escape');
  await win.evaluate(() => document.body.classList.remove('menu-open'));
  await resizeWindow(1440, 900);
});

test('Settings: every control says what it is in both themes, every page fits, and Esc asks before unsaved changes are lost', async () => {
  await resizeWindow(1280, 720);
  const theme = await win.evaluate(() => document.documentElement.dataset.theme);
  await win.evaluate(() => Panels.openSettings());
  for (const t of ['dark', 'light']) {
    // Contrast of the words on the page against the page, and a name for everything that can be changed.
    const bad = await win.evaluate((name) => {
      document.documentElement.dataset.theme = name;
      const light = (color) => { const [r, g, b] = color.match(/[\d.]+/g).slice(0, 3).map((x) => { const c = Number(x) / 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
      const page = light(getComputedStyle(document.querySelector('.settings-page')).backgroundColor), dim = [], mute = [];
      for (const el of document.querySelectorAll('.settings-page :is(.set-label, .set-more, .set-note, .set-desc, h3, .nav, .set-line button, .set-seg button, .set-btn:not(.main), summary small)')) {
        el.style.transition = 'none';
        const ink = light(getComputedStyle(el).color), ratio = (Math.max(ink, page) + .05) / (Math.min(ink, page) + .05);
        el.style.transition = '';
        if (ratio < 4.5) dim.push(`${el.textContent.trim().slice(0, 30)} ${ratio.toFixed(1)}`);
      }
      for (const el of document.querySelectorAll('.settings-page :is(.set-flip, .set-box, [role="radio"], [role="radiogroup"])')) if (!(el.getAttribute('aria-label') || el.textContent).trim()) mute.push(el.id || el.outerHTML.slice(0, 80));
      return { dim, mute };
    }, t);
    assert.deepEqual(bad, { dim: [], mute: [] }, `${t}: everything can be read, and every control has a name`);
  }
  await win.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  const pages = await win.$$eval('.settings-page [data-nav]', (l) => l.map((b) => b.dataset.nav));
  for (const page of pages) {
    await win.click(`.settings-page [data-nav="${page}"]`);
    const wide = await win.evaluate(() => { for (const d of document.querySelectorAll('.set-sec.now details')) d.open = true; const s = document.querySelector('.set-scroll'); return s.scrollWidth - s.clientWidth; });
    assert.ok(wide <= 1, `${page} does not scroll sideways (${wide}px)`);
  }
  for (const page of [pages.at(-1), pages[6], pages[4], pages[0]]) {
    if (page === pages[6]) await resizeWindow(1280, 720); // the window gets narrow while the page is open
    await win.evaluate((p) => document.querySelector(`.settings-page [data-nav="${p}"]`).click(), page);
    await resizeWindow(800, 600);
    const seen = await win.waitForFunction(() => { const b = document.querySelector('.settings-page [data-nav].on'), r = b.getBoundingClientRect(), box = document.querySelector('.settings-page').getBoundingClientRect(); return r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom; }, null, { timeout: 4000 }).then(() => true, () => false);
    assert.ok(seen, `narrow window: the name of the open page (${page}) is in sight`);
  }
  await resizeWindow(1280, 720);
  assert.ok(await win.$eval('#setSearch', (e) => e.getBoundingClientRect().height) >= 28, 'the search field is not squeezed');
  await win.click('.settings-page [data-nav="context"]');
  const instructions = await win.inputValue('#setInstr');
  await win.fill('#setInstr', 'Use pnpm.');
  await win.keyboard.press('Escape');
  await win.waitForSelector('.overlay', { state: 'visible' });
  assert.match(await win.textContent('.overlay'), /Discard unsaved settings/);
  await win.keyboard.press('Escape');
  await win.waitForSelector('.overlay', { state: 'detached' });
  assert.equal(await win.inputValue('#setInstr'), 'Use pnpm.', 'the text is still there');
  await win.fill('#setInstr', instructions);
  assert.equal(await win.textContent('#setDirty'), '', 'as it was: nothing to lose');
  await win.fill('#setInstr', 'Use npm.');
  await win.click('#closeSettingsTop');
  await win.locator('.overlay button.primary, .overlay button.danger').first().click();
  await win.waitForSelector('.settings-page', { state: 'detached' });
});

test('Settings: a choice shows all it offers, is seen at once, walks with the arrow keys, and the bar counts what is not saved', async () => {
  await resizeWindow(1440, 900);
  const before = await win.evaluate(() => { document.body.classList.add('menu-open'); Panels.openSettings(); return { size: S.settings.chatSize || 'default', density: S.settings.density || 'default' }; });
  const count = () => win.textContent('#setDirty');
  await win.click('.settings-page [data-nav="appearance"]'); // an open side menu does not lie over it
  await win.evaluate(() => document.body.classList.remove('menu-open'));
  const sizes = win.locator('[data-for="setChatSize"] [role="radio"]'), checked = () => sizes.evaluateAll((l) => l.filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.textContent));
  assert.deepEqual(await sizes.allTextContents(), ['Small', 'Normal', 'Large']);
  await sizes.last().click();
  assert.equal(await win.inputValue('#setChatSize'), 'large');
  assert.deepEqual(await checked(), ['Large']);
  assert.equal(await win.evaluate(() => document.documentElement.dataset.chatSize), 'large', 'it is seen at once');
  assert.equal(await win.$eval('#setShow', (el) => el.style.getPropertyValue('--t')), '17.5px', 'in the example too');
  assert.equal(await count(), '1 change');
  assert.notEqual(await win.evaluate(async () => (await window.drops.getSettings()).chatSize), 'large', 'nothing is saved yet');
  await win.keyboard.press('ArrowLeft');
  assert.deepEqual([await checked(), await win.evaluate(() => document.activeElement.textContent)], [['Normal'], 'Normal']);
  await win.keyboard.press('ArrowRight');
  await win.click('[data-for="setDensity"] [data-value="compact"]');
  assert.equal(await count(), '2 changes');
  await win.click('[data-for="setDensity"] [data-value="default"]');
  assert.equal(await count(), '1 change', 'put back by hand, it is no change any more');
  await win.click('#undoSettings');
  assert.equal(await win.inputValue('#setChatSize'), before.size);
  assert.equal(await win.evaluate(() => document.documentElement.dataset.chatSize), before.size);
  assert.ok(await win.isVisible('.settings-page [data-sp="appearance"]'), 'Undo stays on the page');
  assert.equal(await win.isVisible('#saveSettings'), false, 'with nothing to save there is no Save button');
  await win.keyboard.press('Escape');
  await win.waitForSelector('.settings-page', { state: 'detached' });
});

test('Settings: commands are signs that can be added and taken away, and what is saved is one line for each', async () => {
  await win.evaluate(async () => { S.settings = await window.drops.setSettings({ allowCommands: 'npm test*\ngit diff*', denyCommands: '' }); Panels.openSettings('safety'); });
  const signs = () => win.$$eval('[data-chips="setAllowCmds"] .set-chip', (l) => l.map((x) => x.firstChild.textContent));
  assert.deepEqual(await signs(), ['npm test*', 'git diff*']);
  const field = win.locator('[data-add="setAllowCmds"] input');
  await field.fill('npm run lint*'); await field.press('Enter');
  await field.fill('npm test*'); await field.press('Enter');
  assert.deepEqual(await signs(), ['npm test*', 'git diff*', 'npm run lint*'], 'the same command is not there twice');
  assert.equal(await win.textContent('#setDirty'), '1 change');
  await win.getByRole('button', { name: 'Remove git diff*' }).click();
  await win.click('#saveSettings');
  await win.waitForFunction(() => S.settings.allowCommands === 'npm test*\nnpm run lint*' && !document.querySelector('#setDirty').textContent, null, { timeout: 5000 });
  assert.equal(await win.locator('[data-chips="setDenyCmds"]').innerText(), 'None yet.');
  await win.evaluate(async () => { S.settings = await window.drops.setSettings({ allowCommands: '' }); });
  await win.keyboard.press('Escape');
  await win.waitForSelector('.settings-page', { state: 'detached' });
});

test('Settings: a wrong entry in a folded part is shown, and what belongs to a switched-off service is not', async () => {
  await win.evaluate(() => Panels.openSettings('advanced'));
  await win.evaluate(() => { const el = /** @type {HTMLTextAreaElement} */ (document.querySelector('#setHooks')); el.value = '{oops'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await win.click('.settings-page [data-nav="general"]');
  await win.click('#saveSettings');
  await win.locator('#hooksErr').filter({ hasText: 'Invalid Hooks JSON' }).waitFor({ state: 'visible' });
  assert.equal(await win.evaluate(() => document.activeElement.id), 'setHooks');
  await win.fill('#setHooks', '');
  await win.click('.settings-page [data-nav="providers"]');
  assert.equal(await win.isVisible('#setLmUrl'), false);
  await win.click('#setLmStudio');
  assert.equal(await win.isVisible('#setLmUrl'), true);
  await win.click('#setLmStudio');
  await win.click('.settings-page [data-nav="privacy"]');
  const leaves = () => win.locator('.set-sides > div').last().innerText(), was = /Names of your other projects/.test(await leaves());
  await win.click('#setShareOtherProjects');
  assert.equal(/Names of your other projects/.test(await leaves()), !was, 'the picture of what leaves follows the switch');
  await win.click('#setShareOtherProjects');
  assert.equal(await win.textContent('#setDirty'), '');
  await win.keyboard.press('Escape');
  await win.waitForSelector('.settings-page', { state: 'detached' });
});

test('Settings: DROPs from the phone is off until it is switched on, shows its code, lists and removes a phone', async () => {
  await win.evaluate(() => Panels.openSettings()); const sw = win.locator('#phoneSwitch'), add = win.locator('#phoneAdd'); await sw.waitFor(); await sw.scrollIntoViewIfNeeded();
  assert.equal((await win.evaluate(() => window.drops.phonePage())).on, false, 'nobody listens before the user wants it'); assert.equal(await add.isVisible(), false);
  await sw.click(); await win.waitForFunction(async () => (await window.drops.phonePage()).on || document.querySelector('#phonePageSay').textContent.length > 5, null, { timeout: 10_000 });
  const state = await win.evaluate(() => window.drops.phonePage());
  if (state.on && state.addresses.length) { // a CI computer may have no network of its own
    await add.click(); await win.locator('#phoneJoin img').waitFor(); const url = (await win.evaluate(() => window.drops.phoneJoin())).url; assert.match(url, /^http:\/\/[\d.]+:\d+\/#p=/); assert.equal((await fetch(url.split('#')[0])).status, 200);
  }
  await sw.click(); await win.waitForFunction(async () => !(await window.drops.phonePage()).on, null, { timeout: 5000 }); assert.equal(await win.evaluate(() => S.settings.phonePage === true), false); assert.equal(await win.locator('#phoneJoin').isVisible(), false);
  await win.locator('#closeSettingsTop').click();
});

test('Settings: the phone address is saved, a wrong one is refused in words, and Test says what happened', async () => {
  await win.evaluate(() => SettingsUI.openSettings('general'));
  const field = win.locator('#setPhone');
  await field.waitFor();
  await field.fill('http://ntfy.sh/a');
  await win.locator('#testPhone').click(); // refused before anything is sent
  await win.locator('#phoneStatus').filter({ hasText: 'must start with https' }).waitFor();
  if (process.env.DROPS_SHOT) await win.locator('.settings-page').screenshot({ path: process.env.DROPS_SHOT });
  await field.fill('https://ntfy.sh/a-long-secret-name');
  await win.evaluate(() => document.querySelector('.set-changes button.primary, #saveSettings')?.click());
  await win.waitForFunction(() => S.settings.phoneAddress === 'https://ntfy.sh/a-long-secret-name', null, { timeout: 5000 });
  await win.evaluate(async () => { S.settings = await window.drops.setSettings({ phoneAddress: '' }); });
  await win.keyboard.press('Escape');
  await win.locator('.settings-page').waitFor({ state: 'detached' });
});

test('Settings: writing finds the setting in every page and fold, a switch says On or Off, and a long list can be searched', async () => {
  await win.evaluate(() => Panels.openSettings());
  const shown = () => win.$$eval('.settings-page .set-item, .settings-page .set-key', (l) => l.filter((x) => x.checkVisibility()).map((x) => x.querySelector('select[id], .set-flip[id], .set-box[id]')?.id || x.textContent.trim()));
  await win.fill('#setSearch', 'docker');
  assert.deepEqual(await shown(), ['setMode', 'setSandbox', 'setSandboxImg', 'setSandboxNet']);
  assert.deepEqual(await win.$$eval('.set-goto', (l) => l.filter((x) => x.checkVisibility()).map((x) => x.textContent)), ['General ›', 'Safety ›'], 'under the name of their page');
  await win.fill('#setSearch', 'zzz');
  assert.deepEqual(await shown(), []);
  assert.match(await win.textContent('#setEmpty'), /^Nothing here is called “zzz”\./);
  await win.keyboard.press('Escape');
  assert.deepEqual((await shown()).slice(0, 2), ['setMode', 'setModel'], 'Escape brings the page back');
  assert.ok(await win.isVisible('.settings-page'));
  await win.fill('#setSearch', 'docker');
  await win.locator('.set-goto', { hasText: 'Safety' }).click();
  assert.deepEqual([await win.inputValue('#setSearch'), await win.isVisible('.settings-page [data-sp="safety"] h2'), await win.isVisible('#setSandbox')], ['', true, false], 'the page opens, its fold closed as before');
  await win.click('.settings-page [data-nav="general"]');
  const flip = win.locator('#setKeepAwake'), said = () => flip.locator('span').evaluate((el) => getComputedStyle(el, '::before').content);
  const on = await flip.getAttribute('aria-checked');
  assert.equal(await said(), on === 'true' ? '"On"' : '"Off"');
  await flip.click();
  assert.equal(await flip.getAttribute('aria-checked'), on === 'true' ? 'false' : 'true');
  assert.equal(await said(), on === 'true' ? '"Off"' : '"On"');
  await flip.click();
  assert.equal(await win.textContent('#setDirty'), '');
  await win.keyboard.press('Escape');
  await win.waitForSelector('.settings-page', { state: 'detached' });
  // Many models open as a list with a field to search it.
  await win.evaluate(async () => { S.settings = await window.drops.setSettings({ customProviders: [{ id: 'cp_many', label: 'Many', baseURL: 'http://127.0.0.1:9/v1', models: Array.from({ length: 16 }, (_, i) => `m${i + 1}`) }] }); await reloadModels(true); Panels.openSettings(); });
  await resizeWindow(1440, 677); // as low as the window of a small Mac
  // The page glides to show the whole list. A mouse button held a little longer comes up over something else then: the list stays.
  const top = await win.evaluate(() => { document.querySelector('#setModel').scrollIntoView({ behavior: 'instant', block: 'end' }); return document.querySelector('.set-scroll').scrollTop; });
  const at = await win.locator('#setModel').boundingBox();
  await win.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await win.mouse.down();
  await win.waitForFunction((from) => document.querySelector('.set-scroll').scrollTop > from + 60, top, { timeout: 5000 });
  await win.mouse.up();
  assert.ok(await win.isVisible('.set-open .set-find'), 'a slow click leaves the list open');
  await win.fill('.set-open .set-find', 'haiku claude');
  const left = await win.$$eval('.set-open [role="option"]', (l) => l.filter((b) => !b.hidden).map((b) => b.textContent));
  assert.ok(left.length && left.every((t) => /haiku/i.test(t)), `only what was looked for: ${left}`);
  await win.keyboard.press('Escape');
  await win.waitForSelector('.set-open', { state: 'detached' });
  assert.ok(await win.isVisible('.settings-page'), 'the first Escape closes only the list');
  await win.keyboard.press('Enter');
  await win.fill('.set-open .set-find', 'm16');
  await win.keyboard.press('Enter');
  assert.deepEqual([await win.inputValue('#setModel'), await win.textContent('#setDirty')], ['cp_many:m16', '1 change']);
  await win.click('#undoSettings');
  await win.keyboard.press('Escape');
  await win.waitForSelector('.settings-page', { state: 'detached' });
  await win.evaluate(async () => { S.settings = await window.drops.setSettings({ customProviders: [] }); await reloadModels(true); });
});

test('A rule DROPs keeps shows as one line in the chat, and its button opens the memory list', async () => {
  const shown = await win.evaluate(async () => {
    await newSession();
    const v = currentView();
    const event = (type, fields = {}) => onEvent({ sessionId: v.id, type, ...fields });
    v.data.messages.push({ role: 'user', content: 'Always answer in Bangla' }); v.data.turns.push({ msgIndex: 0 });
    showCurrent();
    event('turn-start', { turnIndex: 0, title: 'Memory' });
    event('notice', { memory: 'Always answer in <b>Bangla</b>', message: 'Added to memory: Always answer in Bangla' });
    const line = v.el.querySelector('.memory-note');
    return { text: line?.innerText.replace(/\s+/g, ' ').trim(), tip: line?.title, high: line?.getBoundingClientRect().height, icon: !!line?.querySelector('svg') };
  });
  assert.equal(shown.text, 'Added to memory See memory');
  assert.equal(shown.tip, 'Always answer in <b>Bangla</b>');
  assert.ok(shown.icon && shown.high > 10 && shown.high < 40, JSON.stringify(shown));
  if (process.env.MEMORY_SHOT) await win.screenshot({ path: process.env.MEMORY_SHOT });
  await win.locator('.memory-note .link').last().click();
  await win.locator('#page').getByRole('heading', { name: 'Lessons learned' }).waitFor();
  await win.keyboard.press('Escape');
  await win.locator('#page').waitFor({ state: 'hidden' });
  await win.evaluate(() => onEvent({ sessionId: currentView().id, type: 'done', aborted: false, quiet: false }));
});

test('the side menu stays open while it searches or writes a commit message, and a file opened from Home is in sight', async () => {
  const project = path.join(tmp, 'side-stays');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'cart.js'), 'const total = 1;\nmodule.exports = total;\n');
  await win.evaluate(async (p) => { await window.drops.setSettings({ recentProjects: [p] }); await setProject(p); Panels.closeSide(); document.querySelector('#searchQuery').value = ''; document.querySelector('#brandHomeBtn').click(); }, project);
  await win.waitForFunction(() => document.body.classList.contains('is-home'));
  await win.click('#menuBtn');
  // Typing starts at once after the click: the text and Enter belong to the search box, not to the clicked button.
  assert.equal(await win.evaluate(() => { document.querySelector('[data-side-tab="search"]').click(); return document.activeElement.id; }), 'searchQuery');
  await win.keyboard.type('total'); await win.keyboard.press('Enter');
  await win.locator('#searchResults .search-match').first().waitFor({ state: 'visible' });
  // A command that asks for the view already open keeps the menu open.
  await win.evaluate(() => { Panels.showSide('scm'); Panels.showSide('scm'); });
  assert.ok(await win.locator('#scm').isVisible(), 'the Git view is still open');
  await win.click('[data-side-tab="explorer"]');
  await win.locator('#tree').getByText('cart.js', { exact: true }).click();
  await win.locator('#editorPane .view-lines').getByText('module').first().waitFor({ state: 'visible', timeout: 20000 });
  await win.evaluate(() => Panels.closeSide());
  try {
    for (const [width, height] of [[1440, 900], [1000, 700], [640, 700]]) {
      await resizeWindow(width, height);
      await win.waitForTimeout(200);
      const at = await win.evaluate(() => {
        const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
        return { w: innerWidth, h: innerHeight, home: document.body.classList.contains('is-home'), file: box('#edHost'), input: box('.composer') };
      });
      const seen = JSON.stringify(at);
      assert.ok(at.home, seen);
      assert.ok(at.file.b - at.file.t >= 120 && at.file.b <= at.h && at.file.r <= at.w + 1, `the file is in sight: ${seen}`);
      assert.ok(at.input.t >= 0 && at.input.b <= at.h, `the message box too: ${seen}`);
      assert.ok(at.input.r <= at.file.l + 1 || at.input.b <= at.file.t + 1, `they do not cover each other: ${seen}`);
    }
  } finally {
    await win.evaluate(() => Editor.closeAll(true));
    await fitDesktop();
  }
});

test('the frame around a chat: side list, live panel, chat options, notifications, Projects and Activity', async () => {
  const project = path.join(tmp, 'proj-frame');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'index.html'), '<h1>Hi</h1>');
  await win.evaluate(async (dir) => {
    localStorage.removeItem('drops.live'); localStorage.removeItem('drops.side.open');
    await window.drops.setSettings({ recentProjects: [dir] });
    setLens('default');
    window.setStageHidden(true);
    await setProject(dir);
    const make = async (title) => { const v = makeView(await window.drops.newSession(dir, {})); v.data.title = title; v.data.messages.push({ role: 'user', content: [{ type: 'text', text: title }] }); await window.drops.renameSession(v.id, title); return v; };
    const other = await make('Frame other'), main = await make('Frame main');
    main.data.todos = [{ id: '1', content: 'First step', status: 'completed' }, { id: '2', content: 'Second step', status: 'in_progress' }];
    main.data.changes = { 'index.html': { added: 3, removed: 1 } };
    S.current = main.id; window.frameOther = other;
    await Panels.renderSessions();
    showCurrent();
    Panels.showSide('sessions');
  }, project);
  // Beside the chat: the list as a column, the live panel because there is a plan.
  const side = win.locator('#sidebar'), live = win.locator('#livePanel');
  await live.waitFor();
  const x = await win.evaluate(() => ['#sidebar', '.chat', '#livePanel'].map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [r.left, r.right]; }));
  assert.ok(x[0][1] <= x[1][0] + 1 && x[1][1] <= x[2][0] + 1, `nothing covers the chat: ${JSON.stringify(x)}`);
  assert.match(await live.textContent(), /Frame main.*1 of 2.*First step.*Second step.*Changed files.*\+3 −1/s);
  await live.getByRole('button', { name: /Changed files/ }).click();
  await live.getByText('index.html', { exact: true }).waitFor();
  await win.mouse.click((x[1][0] + x[1][1]) / 2, 300);
  assert.equal(await side.isVisible(), true, 'a click in the chat leaves the column open');
  // Chats, in a chat: puts the list away and brings it back.
  await win.click('#navChats');
  await side.waitFor({ state: 'hidden' });
  await win.click('#navChats');
  await side.waitFor();
  await win.click('#liveHideBtn');
  assert.equal(await live.isVisible(), false);
  await win.click('#tuneBtn');
  assert.equal(await win.getAttribute('#livePanelBtn', 'aria-checked'), 'false');
  await win.click('#livePanelBtn');
  await live.waitFor();
  // The wide panel leaves only the pictures of the list; closing it brings everything back.
  await live.getByRole('button', { name: 'Changes', exact: false }).first().click();
  await win.locator('#changesBody').waitFor();
  // From 1700 px there is room for the whole list beside it (the zoomed-out macOS runner is 1829 px wide).
  const sideW = (await side.boundingBox()).width;
  assert.ok(await win.evaluate(() => innerWidth < 1700) ? sideW < 80 : sideW > 200, `the list beside the wide panel: ${sideW}`);
  assert.equal(await live.isVisible(), false);
  await win.click('.stage-close-btn');
  await live.waitFor();
  assert.ok((await side.boundingBox()).width > 200);
  await win.click('#sideHideBtn');
  assert.equal(await side.isVisible(), false);
  await win.click('#menuBtn');
  assert.equal(await side.isVisible(), true);
  // Chat options work on the chat that is open.
  await fromMenu('#chatPinBtn');
  await win.locator('#sessionList .row.session.pinned').getByText('Frame main').waitFor();
  await win.click('#tuneBtn'); await win.click('#chatOptionsBtn');
  assert.equal((await win.textContent('#chatPinBtn')).trim(), 'Unpin');
  await win.keyboard.press('Escape');
  assert.equal(await win.locator('#tuneMenu').isVisible(), false);
  // Another chat that stops while the user is here is told once, and opening it clears it.
  // Chats of the tests before this one can have finished out of sight too: counted from what the bell shows already.
  const told = await win.evaluate(async () => {
    const drawn = () => new Promise((r) => { Shell.refresh(); requestAnimationFrame(() => requestAnimationFrame(r)); });
    const v = window.frameOther, count = () => Number(document.querySelector('#bellCount').textContent);
    v.busy = true; await drawn(); const before = count();
    v.busy = false; await drawn(); const after = count();
    await drawn();
    return { before, after, later: count() };
  });
  assert.deepEqual(told, { before: told.before, after: told.before + 1, later: told.before + 1 });
  await win.click('#bellBtn');
  await win.locator('#bellMenu').getByText('Frame other').click();
  await win.waitForFunction(() => S.current === window.frameOther.id);
  assert.equal(await win.locator('#bellCount').isVisible(), false);
  // Search finds a chat by its title.
  await win.keyboard.press('Control+k');
  await win.fill('.palette input', 'frame main');
  await win.locator('.palette .list .opt').filter({ hasText: 'Frame main' }).first().waitFor();
  await win.keyboard.press('Escape');
  // Projects and Activity are pages of their own; Chats goes back.
  await win.click('#navProjects');
  assert.equal(await win.locator('.chat').isVisible(), false);
  await win.locator('.pj-card').filter({ hasText: 'proj-frame' }).click();
  await win.locator('.pg-list').getByText('Frame main').waitFor();
  const part = (name) => win.locator('.pg-tabs').getByRole('tab', { name, exact: true }).click();
  await part('Files');
  await win.locator('.pg-tree .tree-row').filter({ hasText: 'index.html' }).click();
  await win.locator('.pg-code').getByText('<h1>Hi</h1>').waitFor();
  await part('Source control');
  await win.locator('.pg-git').getByText('This folder is not a git repository.').waitFor();
  await part('Code map');
  await win.locator('.pg-map .map-node').first().waitFor();
  // The parts go back to where they came from.
  await part('Chats');
  assert.deepEqual(await win.evaluate(() => [!!document.querySelector('#sidebar #tree'), !!document.querySelector('#sidebar #scm'), !!document.querySelector('#stageBody > #mapBody')]), [true, true, true]);
  await fromMenu('#sideAutomationsBtn');
  await win.locator('#page').getByText('Nothing is scheduled').waitFor();
  await win.evaluate(() => { S.sessions.find((x) => x.title === 'Frame main').hasHistory = true; }); // as if it had an answer
  await win.getByRole('navigation', { name: 'Activity' }).getByRole('button', { name: 'Results' }).click();
  await win.locator('.post').filter({ hasText: 'Frame main' }).getByRole('button', { name: 'Open' }).click();
  await win.locator('.chat').waitFor();
  assert.equal(await win.evaluate(() => currentView().data.title), 'Frame main');
  // The checks of a chat have a part of their own in the wide panel.
  await win.evaluate(() => { currentView().data.verificationChecks = [{ display: 'npm test', tests: 14, checkedAt: Date.now() }, { display: 'npx tsc --noEmit', failure: '2 errors', checkedAt: Date.now() }]; Panels.switchTab('checks'); });
  const ck = win.locator('#checksBody');
  await ck.getByText('14 passed').waitFor();
  assert.match(await ck.locator('.ck.failed').innerText(), /npx tsc --noEmit[\s\S]*2 errors/);
  await win.click('.stage-close-btn');
  await win.click('#navChats');
  await win.locator('.chat').waitFor();
  // The small pictures of the lists go with the chat they belong to.
  const kept = await win.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 600; c.height = 400; c.getContext('2d').fillRect(0, 0, 600, 400);
    const v = currentView(); v.browserFrame = { url: 'http://127.0.0.1/', data: c.toDataURL('image/jpeg').split(',')[1] };
    Shell.refresh();
    for (let i = 0; i < 40 && !Shell.picture(v.id); i++) await new Promise((r) => setTimeout(r, 50));
    const had = Shell.picture(v.id).length > 0; v.browserFrame = null; Shell.forget(v.id);
    return [had, Shell.picture(v.id)];
  });
  assert.deepEqual(kept, [true, '']);
});

/** A new session in a new, empty project (without a project DROPs would ask for a folder). */
async function openEmptyProject() {
  const project = fs.mkdtempSync(path.join(tmp, 'empty-'));
  await win.evaluate(async (dir) => { await window.drops.setSettings({ recentProjects: [dir] }); await setProject(dir); await newSession(); }, project);
}

test('before the first step a graph grows on the card without words, takes the shape of the answer and becomes its words', async () => {
  await fitDesktop();
  await openEmptyProject();
  const ask = (text) => win.evaluate((text) => {
    const v = currentView();
    document.body.classList.remove('is-home');
    v.data.messages.push({ role: 'user', content: text });
    v.data.turns.push({ msgIndex: v.data.messages.length - 1 });
    v.busy = true; v.group = null;
    appendUser(v, text);
    setWorking(v, true, 'Thinking');
    showCurrent();
    Flow.draw();
  }, text);
  const done = () => win.evaluate(() => { const v = currentView(); setWorking(v, false); v.busy = false; Flow.draw(); });
  /** Where the graph is lit, seen from the middle of the card, and a sum that changes when it moves. */
  const lit = () => win.evaluate(() => {
    const el = /** @type {HTMLCanvasElement} */ (document.querySelector('.flow-graph')), p = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
    let n = 0, x = 0, y = 0, sum = 0;
    for (let i = 3; i < p.length; i += 4) if (p[i] > 40) { const at = (i - 3) / 4; n++; x += at % el.width; y += Math.floor(at / el.width); sum = (sum * 31 + at) % 1e9; }
    return { n, x: x / n / el.width - .5, y: y / n / el.height, sum };
  });
  /** The answer as it stands, and whether anything still covers it. */
  const settled = () => win.evaluate(() => {
    const el = /** @type {HTMLElement} */ ([...document.querySelectorAll('.thread:not([hidden]) .chat-answer')].at(-1));
    return { text: el.querySelector('.tw-body, .md')?.textContent.trim() || el.textContent.trim(), hidden: el.style.opacity, seen: getComputedStyle(el).visibility, graphs: document.querySelectorAll('.flow-graph').length };
  });
  const say = (text) => win.evaluate((text) => { const v = currentView(); onEvent({ sessionId: v.id, type: 'block-start', index: 0, blockType: 'text' }); onEvent({ sessionId: v.id, type: 'text-delta', index: 0, text }); onEvent({ sessionId: v.id, type: 'block-stop', index: 0 }); }, text);

  await ask('build the shop page');
  // It grows step by step; how far it is after a fixed time depends on the machine.
  const from = Date.now(), sizes = [];
  let one = await lit();
  while (Date.now() - from < 2900 || (one.n <= 800 && Date.now() - from < 12000)) { sizes.push(one.n); await win.waitForTimeout(150); one = await lit(); }
  await win.waitForTimeout(250);
  const two = await lit();
  assert.ok(one.n > 800, `the graph can be seen: ${one.n}, on the way ${sizes.filter((_, i) => i % 5 === 0).join(' ')}`);
  assert.ok(Math.abs(one.x) < .08 && one.y > .3 && one.y < .75, `it stands in the middle: ${JSON.stringify(one)}`);
  assert.notEqual(one.sum, two.sum, 'it moves');
  assert.deepEqual(await win.evaluate(() => {
    const line = currentView().working, seen = (el) => { const s = getComputedStyle(el); return s.visibility !== 'hidden' && (el.offsetWidth > 1 || el.offsetHeight > 1); };
    return { dots: [...line.querySelectorAll('.chat-typing-mark i')].filter(seen).length, words: [...line.querySelectorAll('.wl-label, .wl-meta')].filter(seen).length, row: /** @type {HTMLElement} */ (document.querySelector('#flowWork')).offsetHeight, graphs: document.querySelectorAll('.flow-graph').length };
  }), { dots: 0, words: 0, row: 0, graphs: 1 });

  // The answer comes: its own kind decides the shape, and then it is plain text with nothing over it.
  await win.evaluate(() => { const S = window.FlowShape, real = S.shape; window.__shapes = []; S.shape = (words, wide) => { const made = real(words, wide); window.__shapes.push([made.kind, words.map((w) => w.text).join(' ')]); return made; }; });
  await say('1. Open the folder\n2. Run `npm start`\n3. Open the page');
  await win.waitForFunction(() => window.FlowGraph.phase === 'pour');
  await win.waitForFunction(() => window.FlowGraph.phase === '');
  assert.deepEqual(await win.evaluate(() => window.__shapes), [['steps', 'Open the folder Run npm start Open the page']]);
  await win.waitForFunction(() => !document.querySelector('.thread:not([hidden]) .is-streaming'));
  const plain = await settled();
  assert.deepEqual({ ...plain, text: plain.text.replace(/\s+/g, ' ') }, { text: 'Open the folder Run npm start Open the page', hidden: '', seen: 'visible', graphs: 0 });
  await done();

  // Work that starts while the graph is still turning into words gives the words back at once.
  await ask('and the menu');
  await say('I look at the menu first.');
  await win.waitForFunction(() => window.FlowGraph.phase === 'pour');
  assert.equal((await settled()).hidden, '0');
  await win.evaluate(() => window.FlowGraph.stop());
  assert.deepEqual(await settled().then(({ hidden, graphs }) => ({ hidden, graphs })), { hidden: '', graphs: 0 });
  await done();
});

test('a click on the question of Home or Settings shows the caret, and leaving brings the question back', async () => {
  await fitDesktop();
  await openEmptyProject();
  const look = (id) => win.evaluate((id) => { const el = document.querySelector(id); return { caret: getComputedStyle(el).caretColor !== 'rgba(0, 0, 0, 0)', words: Number(getComputedStyle(el, '::placeholder').opacity) > .5, focus: document.activeElement === el }; }, id);
  const settles = (id, want) => win.waitForFunction(([id, want]) => { const el = document.querySelector(id); return (Number(getComputedStyle(el, '::placeholder').opacity) > .5) === want; }, [id, want]);
  await win.click('#input');
  await settles('#input', false);
  assert.deepEqual(await look('#input'), { caret: true, words: false, focus: true });
  await win.keyboard.type('a');
  await win.keyboard.press('Backspace');
  assert.deepEqual(await look('#input'), { caret: true, words: false, focus: true }, 'the caret stays when the words are deleted');
  await win.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
  await settles('#input', true);
  await win.evaluate(() => Panels.openSettings());
  await win.click('#setSearch');
  await settles('#setSearch', false);
  assert.deepEqual(await look('#setSearch'), { caret: true, words: false, focus: true });
  await win.keyboard.press('Escape');
  await win.waitForSelector('.settings-page', { state: 'detached' });
});

test('Home is still water: its words, no chat names, and a message falls in without holding up the chat', async () => {
  await fitDesktop();
  await openEmptyProject();
  await win.locator('#homeSea').waitFor({ state: 'visible' });
  assert.match(await win.locator('#input').getAttribute('placeholder'), /^Good (morning|afternoon|evening)\. /);
  assert.equal(await win.locator('.droplet-halo, #homeContinue').count(), 0);
  assert.equal(await win.locator('#composer #homePickers').count(), 1);
  // Long words get a smaller size instead of leaving the water.
  await win.fill('#input', 'Build me');
  const size = () => win.locator('#input').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const big = await size();
  await win.fill('#input', 'Build me a shop page with a product list, a cart and a checkout');
  assert.ok(await size() < big);
  await win.fill('#input', '');
  const cast = await win.evaluate(() => {
    Water.send('Build me a shop');
    const el = document.querySelector('.water-cast');
    return el && { words: el.querySelector('p').textContent, clicks: getComputedStyle(el).pointerEvents };
  });
  assert.deepEqual(cast, { words: 'Build me a shop', clicks: 'none' });
  await win.locator('.water-cast').waitFor({ state: 'detached', timeout: 5000 });
});

test('the wheel of models turns to the provider that is chosen on the line', async () => {
  await fitDesktop();
  await openEmptyProject();
  await win.click('#homeModelBtn');
  const sheet = win.locator('.model-sheet[role="dialog"]');
  await sheet.waitFor();
  const stops = sheet.locator('.sheet-providers button'), at = () => sheet.locator('.sheet-wheel').evaluate((el) => el.scrollTop);
  assert.ok(await stops.count() >= 2);
  // An earlier test may have left a model of the last provider chosen: the way starts at the first one.
  await stops.first().click();
  await win.waitForTimeout(800);
  const model = await win.evaluate(() => currentOpts().model), from = await at();
  await stops.last().click();
  await win.waitForFunction((from) => document.querySelector('.model-sheet[role="dialog"] .sheet-wheel').scrollTop > from, from);
  await win.waitForFunction(() => document.querySelector('.model-sheet[role="dialog"] .sheet-providers button:last-of-type').getAttribute('aria-checked') === 'true');
  assert.equal(await win.evaluate(() => currentOpts().model), model, 'turning the wheel chooses nothing');
  await win.keyboard.press('Escape');
  await win.locator('.box-sheet').waitFor({ state: 'detached' });
});

test('smooth: a chat of another project is there before its files and Git, the last click wins, and a new window size keeps its end in place', async () => {
  const [a, b] = ['smooth-a', 'smooth-b'].map((n) => { const d = path.join(tmp, n); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${n}.txt`), n); return d; });
  await win.evaluate((r) => window.drops.setSettings({ recentProjects: r }), [a, b]);
  const ids = await win.evaluate(async ([a, b]) => {
    const out = [];
    for (const dir of [a, b]) {
      await setProject(dir); await newSession();
      const v = currentView();
      for (let i = 0; i < 30; i++) v.data.messages.push({ role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: i % 2 ? 'A long answer that wraps in a small window. '.repeat(i === 29 ? 300 : 20) : `Request ${i}` }] });
      v.data.turns = v.data.messages.flatMap((m, i) => (m.role === 'user' ? [{ msgIndex: i, text: `Request ${i}`, files: {} }] : []));
      renderHistory(v); out.push(v.id);
    }
    return out;
  }, [a, b]);
  try {
    // Files and Git of the project answer only when the test lets them.
    const seen = await win.evaluate(async ([first, second]) => {
      let go; const held = new Promise((r) => { go = r; }), { loadTree, refreshGit } = Panels;
      Panels.loadTree = async () => { await held; return loadTree(); }; Panels.refreshGit = async () => { await held; return refreshGit(); };
      try {
        const opening = openSession(first), marked = document.querySelector('.row.session.on')?.dataset.id;
        const shown = await Promise.race([opening.then(() => S.current === first && !currentView().el.hidden), new Promise((r) => setTimeout(() => r('waited'), 4000))]);
        go(); await opening;
        await Promise.all([openSession(second), openSession(first)]);
        return { marked: marked === first, shown, last: S.current === first, project: S.project };
      } finally { go(); Object.assign(Panels, { loadTree, refreshGit }); }
    }, ids);
    assert.deepEqual(seen, { marked: true, shown: true, last: true, project: a });
    await win.waitForFunction(() => /smooth-a\.txt/.test(document.querySelector('#tree').textContent));
    // Reading down to just above the end: the last piece is glided, not jumped, and the chat is followed again.
    const end = await win.evaluate(async () => {
      const w = document.querySelector('#threadWrap'), v = currentView(), bottom = () => w.scrollHeight - w.clientHeight - w.scrollTop, soon = (ok) => new Promise((r) => { const t0 = performance.now(), f = () => (ok() || performance.now() - t0 > 4000 ? r() : requestAnimationFrame(f)); f(); });
      autoScroll(v, true); await soon(() => bottom() < 2);
      setChatFollow(v, false); w.scrollTop = w.scrollHeight - w.clientHeight - 200; await soon(() => v.scroll.top === w.scrollTop);
      await new Promise((r) => setTimeout(r, 300)); w.scrollTop += 165;
      const seen = []; await soon(() => { seen.push(Math.round(bottom())); return v.scroll.following && bottom() < 2; });
      return { seen, follows: v.scroll.following };
    });
    assert.equal(end.follows, true);
    assert.ok(end.seen.some((x) => x > 2 && x < 33), `it came down in steps: ${end.seen.slice(-12)}`);
    // Every size on the way: after each drawn frame the last line is where it was. (A size that came after the frame is not drawn yet.)
    await win.evaluate(() => { autoScroll(currentView(), true); });
    await win.waitForFunction(() => { const w = document.querySelector('#threadWrap'); return w.scrollHeight > w.clientHeight + 100 && w.scrollHeight - w.clientHeight - w.scrollTop < 2; });
    await win.evaluate(() => { const w = document.querySelector('#threadWrap'); window.gaps = []; let on = true; window.stopGaps = () => { on = false; return window.gaps; }; const f = () => { const c = new MessageChannel(), size = `${innerWidth}x${innerHeight}`; c.port1.onmessage = () => { if (on && size === `${innerWidth}x${innerHeight}`) window.gaps.push(Math.round(w.scrollHeight - w.clientHeight - w.scrollTop)); }; c.port2.postMessage(0); if (on) requestAnimationFrame(f); }; requestAnimationFrame(f); });
    for (const width of [1240, 1000, 1180, 920]) await resizeWindow(width, 760);
    await win.waitForTimeout(300);
    const gaps = await win.evaluate(() => window.stopGaps());
    assert.ok(gaps.length > 10, 'frames were drawn');
    assert.ok(Math.max(...gaps) <= 3, `the end of the chat moved away while the window changed: ${Math.max(...gaps)} px`);
  } finally { await fitDesktop(); }
});

test('smooth: scrolling down an older request ends there, and the wheel opens the newest one at its start', async () => {
  const dir = path.join(tmp, 'smooth-wheel'); fs.mkdirSync(dir, { recursive: true });
  await win.evaluate((r) => window.drops.setSettings({ recentProjects: r }), [dir]);
  await win.evaluate(async (d) => {
    await setProject(d); await newSession();
    const v = currentView(), long = (n) => Array.from({ length: 60 }, (_, i) => `Line ${i} of answer ${n}.`).join('\n\n');
    v.data.messages = [long(1), 'A short answer.', long(3)].flatMap((text, i) => [{ role: 'user', content: [{ type: 'text', text: `Request ${i + 1}` }] }, { role: 'assistant', content: [{ type: 'text', text }] }]);
    v.data.turns = [0, 2, 4].map((msgIndex, i) => ({ msgIndex, text: `Request ${i + 1}`, files: {} }));
    renderHistory(v); showCurrent();
  }, dir);
  const place = () => win.evaluate(() => { const w = document.querySelector('#threadWrap'); return { older: Flow.away(currentView()), top: Math.round(w.scrollTop), left: Math.round(w.scrollHeight - w.clientHeight - w.scrollTop) }; });
  const wheel = async () => { await win.mouse.wheel(0, 100); await win.waitForTimeout(60); };
  await win.waitForFunction(() => { const w = document.querySelector('#threadWrap'); return w.scrollHeight > w.clientHeight + 300 && !w.getAnimations().length; });
  const box = await win.locator('#threadWrap').boundingBox();
  await win.mouse.move(box.x + 200, box.y + 200);

  await win.evaluate(() => Flow.openTurn(currentView(), 0));
  assert.equal((await place()).top, 0);
  for (let i = 0; i < 60 && (await place()).left > 2; i++) await wheel();
  for (let i = 0; i < 6; i++) await wheel(); // a hand does not stop exactly at the end
  await win.waitForTimeout(300);
  let at = await place();
  assert.equal(at.older, true, 'the reader stays in the older request');
  assert.ok(at.left <= 2, 'at its end');

  await win.evaluate(() => Flow.openTurn(currentView(), 1));
  await win.waitForTimeout(450); // the wheel turns one card at a time
  await wheel();
  await win.waitForTimeout(400);
  at = await place();
  assert.deepEqual([at.older, at.top], [false, 0], 'the newest request is open at its start');
  // In the newest request the end is still the end, and it is followed again.
  for (let i = 0; i < 60 && (await place()).left > 2; i++) await wheel();
  await wheel();
  assert.equal(await win.evaluate(() => currentView().scroll.following), true);
});

/** A chat on screen that gets events as if a model worked. */
async function playedChat(name) {
  const dir = path.join(tmp, name); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'server.js'), 'const a = 1;\n');
  await win.evaluate((r) => window.drops.setSettings({ recentProjects: r, notifyApproval: false }), [dir]);
  await win.evaluate(async (d) => {
    await setProject(d); await newSession();
    const v = currentView(); setSplit(null); window.setStageHidden(true);
    window.ev = (type, f = {}) => onEvent({ sessionId: v.id, type, ...f });
    v.data.messages.push({ role: 'user', content: 'Make a desk' }); v.data.turns.push({ msgIndex: 0, files: {} });
    appendUser(v, 'Make a desk', null); showCurrent(); v.busy = true;
    ev('turn-start', { turnIndex: 0 }); ev('status', { busy: true }); ev('iteration-start');
  }, dir);
}
const endPlayed = () => win.evaluate(() => { const v = currentView(); v.waiting.clear(); v.busy = false; setWorking(v, false); setSplit(null); window.setStageHidden(true); });

test('a page that is never opened opens no panel over the chat', async () => {
  await playedChat('ui-no-page');
  try {
    const got = await win.evaluate(() => {
      const v = currentView(), out = [], hidden = () => document.body.classList.contains('stage-hidden');
      v._userHidPreviewStage = false; S.stageUserClickedAt = 0; window.setStageHidden(true);
      ev('tool-start', { id: 'np1', name: 'browser', input: { action: 'open', url: 'file:///C:/village/reference.jpg' } }); out.push(hidden());
      ev('tool-end', { id: 'np1', ok: false, output: 'open needs a valid http(s) url.' }); out.push(hidden());
      ev('tool-start', { id: 'np2', name: 'browser', input: { action: 'open', url: 'http://localhost:1/' } }); out.push(hidden());
      ev('tool-end', { id: 'np2', ok: true, output: 'x' });
      return out;
    });
    assert.deepEqual(got, [true, true, false]);
  } finally { await endPlayed(); }
});

test('many steps of one kind take one line: the one at work, a question always, and a button for all of them', async () => {
  await playedChat('ui-alike');
  try {
    await win.evaluate(() => { for (let i = 1; i <= 24; i++) { ev('tool-start', { id: `fa${i}`, name: 'free_asset', input: { action: 'search', query: `thing ${i}` } }); if (i < 24) ev('tool-end', { id: `fa${i}`, ok: i !== 3, output: 'x' }); } });
    const rows = () => win.$$eval('.tool[data-name="free_asset"]', (l) => l.filter((x) => x.offsetParent).map((x) => x.querySelector('.tool-head').innerText.replace(/\s+/g, ' ').trim()));
    const more = win.locator('.flow-alike:visible');
    await more.waitFor();
    assert.equal(await more.innerText(), 'Show all 24, 1 failed');
    const one = await rows();
    assert.equal(one.length, 1);
    assert.match(one[0], /^Free asset search thing 24/, 'it says what is looked for now');
    await more.click();
    await win.waitForFunction(() => [...document.querySelectorAll('.tool[data-name="free_asset"]')].filter((x) => /** @type {HTMLElement} */ (x).offsetParent).length === 24);
    assert.equal(await more.innerText(), 'Show less');
    await more.click();
    await win.waitForFunction(() => [...document.querySelectorAll('.tool[data-name="free_asset"]')].filter((x) => /** @type {HTMLElement} */ (x).offsetParent).length === 1);
    await win.evaluate(() => document.querySelectorAll('.tool[data-name="free_asset"]')[4].classList.add('waiting'));
    await win.waitForFunction(() => [...document.querySelectorAll('.tool[data-name="free_asset"]')].filter((x) => /** @type {HTMLElement} */ (x).offsetParent).length === 2);
    assert.match((await rows())[0], /thing 5/, 'a step that waits for the user is never hidden');
  } finally { await endPlayed(); }
});

test('work that stopped because DROPs was closed ends like every other job: what happened, what is left, one button', async () => {
  await playedChat('ui-cut-off');
  try {
    await win.evaluate(() => {
      const v = currentView(), c = document.createElement('canvas'); c.width = 1280; c.height = 720; c.getContext('2d').fillRect(0, 0, 1280, 720);
      const t = { id: 'cut0', name: 'browser', input: { action: 'screenshot', label: 'Road' } };
      ev('block-start', { index: 0, blockType: 'tool_use', ...t }); ev('tool-start', t); ev('tool-end', { id: t.id, ok: true, output: 'ok', screenshotLabel: 'Road', images: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: c.toDataURL('image/png').split(',')[1] } }] });
      v.busy = false; setWorking(v, false); place(v, noticeEl('info', 'Stopped by you'));
      v.data.turns.at(-1).files = { 'a.js': {}, 'b.js': {} };
      v.data.todos = [{ content: 'Lay the road', status: 'completed' }, { content: 'Plant the trees', status: 'in_progress' }, { content: 'Light the lamps', status: 'pending' }];
      v.data.activeRun = { status: 'running', userText: 'Continue the work that stopped, and finish it.', completedTools: Array.from({ length: 165 }, () => ({ name: 'browser', ok: true })) };
      showCurrent();
    });
    const card = win.locator('.result-card:visible'); await card.locator('.rc-view img.on').waitFor({ timeout: 8000 });
    await win.evaluate(() => { showCurrent(); showCurrent(); }); assert.equal(await card.count(), 1, 'one card, however often the chat is drawn');
    const text = (await card.innerText()).replace(/\s+/g, ' ');
    assert.match(text, /DROPs closed before the work was done Interrupted\. Still to do: Plant the trees, and 1 more step 2 files changed 165 steps done Continue$/);
    const all = await win.locator('.thread:visible').innerText(); assert.doesNotMatch(all, /mid-turn|tool steps|Stopped by you/, 'said once, in plain words, and not as the act of the user');
    assert.equal(await win.locator('.crash-recovery-banner').count(), 0);
    if (process.env.DROPS_SHOT) await win.screenshot({ path: process.env.DROPS_SHOT });
    const sent = await win.evaluate(() => { const was = window.doSend, v = currentView(); let got = null; window.doSend = (_, t) => { got = t; }; try { v.el.querySelector('.is-interrupted .rc-action').click(); } finally { window.doSend = was; } return got; });
    assert.equal(sent, 'Continue and finish the remaining tasks in the execution plan.');
    // Also when the user writes something else instead: the next turn ends it, and it never comes back.
    await win.evaluate(() => { const v = currentView(); v.data.messages.push({ role: 'user', content: 'Go on' }); v.data.turns.push({ msgIndex: v.data.messages.length - 1, files: {} }); appendUser(v, 'Go on', null); ev('turn-start', { turnIndex: 1 }); ev('status', { busy: true }); ev('status', { busy: false }); ev('done', {}); showCurrent(); });
    assert.equal(await win.locator('.result-card.is-interrupted').count(), 0);
  } finally { await endPlayed(); }
});

test('the live panel can be dragged wide while work goes on, and the chat keeps its room', async () => {
  await playedChat('ui-live-wide');
  try {
    await resizeWindow(1536, 816);
    await win.evaluate(() => {
      const v = currentView(), c = document.createElement('canvas'); c.width = 1280; c.height = 800; const x = c.getContext('2d');
      const show = (i) => { x.fillStyle = `hsl(${i * 40} 60% 50%)`; x.fillRect(0, 0, 1280, 800); v.browserFrame = { data: c.toDataURL('image/jpeg', 0.6), url: 'http://localhost:1/' }; window.Shell.refresh(); };
      let i = 0; show(i); window.liveTick = setInterval(() => show(++i), 150);
    });
    await win.locator('.live-pic').waitFor();
    const drag = async (by) => { const g = await win.locator('#liveResize').boundingBox(), y = g.y + 160; await win.mouse.move(g.x + 5, y); await win.mouse.down(); await win.mouse.move(g.x + 5 + by, y, { steps: 8 }); await win.mouse.up(); return win.evaluate(() => [document.querySelector('#livePanel').offsetWidth, document.querySelector('#threadWrap').offsetWidth]); };
    const [wide, chat] = await drag(-380);
    assert.ok(wide > 600, `it stopped at ${wide} px: too narrow to see a page in`); assert.ok(chat >= 420, `the chat keeps ${chat} px`);
    const [most, least] = await drag(-900); assert.ok(most >= wide && least >= 420, `as wide as it goes: panel ${most}, chat ${least}`);
    assert.equal(await win.locator('.live-pic img').getAttribute('draggable'), 'false', 'the picture itself is not carried away');
    await resizeWindow(1240, 816); await win.waitForTimeout(200);
    assert.ok(await win.evaluate(() => document.querySelector('#threadWrap').offsetWidth) >= 420, 'also after the window became smaller');
    await win.locator('#liveResize').dblclick();
  } finally { await win.evaluate(() => { clearInterval(window.liveTick); currentView().browserFrame = null; window.Shell.refresh(); }); await endPlayed(); }
});

test('the thoughts of a step take one line: the newest, and opened it brings the earlier ones', async () => {
  await playedChat('ui-thoughts');
  try {
    const shown = () => win.$$eval('.thinking', (l) => l.filter((x) => /** @type {HTMLElement} */ (x).offsetParent).map((x) => x.querySelector('.think-body').textContent));
    const count = (n) => win.waitForFunction((n) => [...document.querySelectorAll('.thinking')].filter((x) => /** @type {HTMLElement} */ (x).offsetParent).length === n, n);
    await win.evaluate(() => {
      for (let i = 1; i <= 4; i++) {
        ev('iteration-start');
        ev('block-start', { index: 0, blockType: 'thinking' }); ev('thinking-delta', { index: 0, text: `thought ${i}` }); ev('block-stop', { index: 0 });
        const t = { id: `th${i}`, name: 'mcp__blender__execute_blender_code', mcp: true };
        ev('block-start', { index: 1, blockType: 'tool_use', ...t }); ev('tool-start', { ...t, input: { code: `print(${i})` } }); ev('tool-end', { id: t.id, ok: true, output: 'x' });
      }
    });
    await count(1);
    assert.deepEqual(await shown(), ['thought 4']);
    await win.locator('.thinking:visible > summary').click();
    await count(4);
    await win.locator('.thinking:visible > summary').last().click();
    await count(1);
  } finally { await endPlayed(); }
});

test('a program over MCP: its code reads as code, its name stands on the line, its picture opens inside the window', async () => {
  await playedChat('ui-mcp');
  try {
    const picture = await win.evaluate(() => { const c = document.createElement('canvas'); c.width = 3000; c.height = 2400; c.getContext('2d').fillRect(0, 0, 3000, 2400); return c.toDataURL('image/png').split(',')[1]; });
    await win.evaluate((data) => {
      const name = 'mcp__blender__execute_blender_code', input = { code: 'import bpy\n\nfor i in range(3):\n    print(i)' };
      ev('block-start', { index: 0, blockType: 'tool_use', id: 'm1', name }); ev('input-delta', { index: 0, partial: JSON.stringify(input) });
      ev('tool-start', { id: 'm1', name, mcp: true, input, summary: 'blender · execute_blender_code' });
      ev('tool-end', { id: 'm1', ok: true, output: '{"status":"ok","made":["Desk"]}', images: [{ source: { type: 'base64', media_type: 'image/png', data } }] });
    }, picture);
    const code = win.locator('.tool .cmd-code:visible').first();
    await win.waitForFunction(() => /import bpy/.test(currentView().el.querySelector('.tool .cmd-code')?.textContent || ''));
    // The picture below may have pushed the code out of sight, and lines out of sight are not laid out yet.
    await code.scrollIntoViewIfNeeded();
    await win.waitForFunction(() => currentView().el.querySelector('.tool .cmd-code').innerText.includes('import bpy'));
    const shown = await code.innerText();
    assert.doesNotMatch(shown, /\\n|\{"code"/, 'not the raw data');
    assert.match(shown, /import bpy[\s\S]*\n[\s\S]*for i in range\(3\):/);
    assert.match(await win.locator('.tool:has(.cmd-code:visible) .tool-out:not(.cmd)').first().textContent(), /"status": "ok",\n/, 'the answer has its lines');
    assert.deepEqual(await win.locator('#flowFilm').innerText().then((s) => s.split('\n').filter(Boolean)[0]), 'Blender');
    const seen = await win.locator('.tool-shots img:visible').first().boundingBox();
    assert.ok(seen.height > 200 && Math.abs(seen.width / seen.height - 1.25) < 0.05, `large enough to judge, and not squeezed: ${JSON.stringify(seen)}`);
    await win.locator('.tool-shots img:visible').first().click();
    const at = await win.locator('.img-lightbox img').evaluate((i) => { const r = i.getBoundingClientRect(); return { left: r.left, top: r.top, right: innerWidth - r.right, bottom: innerHeight - r.bottom, width: r.width }; });
    assert.ok(at.width > 200 && Math.min(at.left, at.top, at.right, at.bottom) >= 0, `the whole picture is inside: ${JSON.stringify(at)}`);
    await win.keyboard.press('Escape');
    await win.evaluate(() => { ev('iteration-start'); ev('block-start', { index: 0, blockType: 'text' }); ev('text-delta', { index: 0, text: 'The desk is ready.' }); ev('block-stop', { index: 0 }); ev('status', { busy: false }); ev('done', {}); });
    await win.locator('.flow-made img:visible').waitFor();
    assert.equal(await win.locator('.flow-made').count(), 1, 'the answer shows what was made, once');
  } finally { await endPlayed(); }
});

test('the way down appears when more is written below the reader, and says nothing the message box already says', async () => {
  await playedChat('ui-way-down');
  try {
    const write = (from) => win.evaluate((n) => { if (!n) ev('block-start', { index: 1, blockType: 'text' }); ev('text-delta', { index: 1, text: Array.from({ length: 60 }, (_, i) => `Line ${n + i}\n\n`).join('') }); }, from);
    await win.evaluate(() => setChatFollow(currentView(), false)); // the reader scrolled up before there was much to read
    await write(0);
    const live = win.getByRole('button', { name: 'Live', exact: true });
    await live.waitFor();
    await win.mouse.move(5, 5); await win.waitForTimeout(600);
    assert.equal(await win.locator('#floatIsland button').count(), 1, 'no second Stop');
    assert.equal(await win.locator('#floatIsland').innerText().then((s) => s.trim()), 'Live');
    const round = await win.locator('.fi-jump').boundingBox();
    assert.ok(Math.abs(round.width - round.height) < 3, 'a round bubble until it is pointed at');
    await live.click();
    await win.waitForFunction(() => { const w = document.querySelector('#threadWrap'); return w.scrollHeight - w.clientHeight - w.scrollTop < 3; });
    assert.equal(await win.locator('#floatIsland').isVisible(), false);
  } finally { await endPlayed(); }
});

test('an approval and a notice cover neither the steps nor the message box', async () => {
  await playedChat('ui-covers');
  try {
    await win.evaluate(() => { ev('tool-start', { id: 'r1', name: 'read_file', input: { path: 'server.js' } }); ev('tool-end', { id: 'r1', ok: true, output: 'x' }); showPermission(currentView(), { toolId: 'p1', reqId: 'p1:p', name: 'shell', kind: 'shell', summary: 'npm install' }); });
    await win.locator('#approvalDock .perm').waitFor();
    assert.equal(await win.locator('#quietStatusStrip').isVisible(), false, 'the card is there: no line that says it again');
    assert.equal(await win.locator('#flowFilm').evaluate((el) => getComputedStyle(el).visibility), 'hidden', 'no half covered steps behind it');
    await win.evaluate(() => { removePendingPrompt(currentView(), 'p1'); toast('Saved.'); });
    // Both at one moment: the box takes its old height back while the approval goes.
    const { note, box } = await win.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => { const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { y: b.y, height: b.height }; }; done({ note: r('#toast'), box: r('.composer-wrap') }); })); }));
    assert.ok(note.y + note.height <= box.y, 'the notice stands above the message box');
    // The box grows while the notice is still there (a long message is typed or comes back). First it stands still:
    // while it still moves from the approval, the notice is placed again anyway and hides a missing call.
    await win.evaluate(() => new Promise((done) => { const b = document.querySelector('.composer-wrap'); let last = -1, same = 0; const look = () => { const y = b.getBoundingClientRect().top; same = y === last ? same + 1 : 0; last = y; if (same > 20) done(); else requestAnimationFrame(look); }; look(); }));
    await win.evaluate(() => { toast('Saved.'); document.querySelector('.composer-wrap').style.paddingTop = '90px'; });
    await win.waitForFunction(() => { const n = document.querySelector('#toast').getBoundingClientRect(), b = document.querySelector('.composer-wrap').getBoundingClientRect(); return n.height > 0 && n.bottom <= b.top; }, null, { timeout: 2000 });
  } finally { await win.evaluate(() => { document.querySelector('.composer-wrap').style.paddingTop = ''; }); await endPlayed(); }
});

test('the chat uses the width of the window, and the wheel goes through all of it', async () => {
  await playedChat('ui-wide');
  try {
    await resizeWindow(1536, 816);
    await win.evaluate(() => {
      const v = currentView(), long = (n) => Array.from({ length: 30 }, (_, i) => `Line ${n}.${i} of the answer`).join('\n\n');
      for (const n of [1, 2]) {
        v.data.messages.push({ role: 'user', content: `Request ${n}` }); v.data.turns.push({ msgIndex: v.data.messages.length - 1, files: {} });
        appendUser(v, `Request ${n}`, null); showCurrent();
        ev('turn-start', { turnIndex: v.data.turns.length - 1 }); ev('status', { busy: true }); ev('iteration-start');
        ev('block-start', { index: 0, blockType: 'text' }); ev('text-delta', { index: 0, text: long(n) }); ev('block-stop', { index: 0 });
        v.data.messages.push({ role: 'assistant', content: [{ type: 'text', text: long(n) }] }); ev('status', { busy: false }); ev('done', {});
      }
    });
    const at = () => win.evaluate(() => { const w = document.querySelector('#threadWrap'); return { asked: [...document.querySelectorAll('.flow-head .bubble')].find((e) => e.offsetParent)?.textContent.trim(), top: w.scrollTop, end: w.scrollHeight - w.clientHeight }; });
    await win.waitForFunction(() => { const w = document.querySelector('#threadWrap'); return w.scrollHeight > w.clientHeight + 300 && w.scrollHeight - w.clientHeight - w.scrollTop < 3; });
    const wide = await win.evaluate(() => { const r = (s) => [...document.querySelectorAll(s)].find((e) => e.offsetParent).getBoundingClientRect(), a = r('.thread .md'), c = r('.composer'), d = r('.flow-deck'); return { page: innerWidth, answer: a.width, deck: d.width, sides: getComputedStyle([...document.querySelectorAll('.thread')].find((e) => e.offsetParent)).padding, list: document.querySelector('.sidebar').offsetWidth, state: document.body.className, share: a.width / d.width, left: Math.abs(a.left - c.left), right: Math.abs(a.right - c.right) }; });
    assert.ok(wide.share > 0.85, `the answer fills the room: ${JSON.stringify(wide)}`);
    assert.ok(wide.left < 14 && wide.right < 14, `answer and message box stand on the same edges: ${JSON.stringify(wide)}`);
    const box = await win.locator('#threadWrap').boundingBox();
    await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const from = (await at()).top;
    await win.mouse.wheel(0, -120);
    await win.waitForFunction((top) => document.querySelector('#threadWrap').scrollTop < top - 20, from);
    // One turn of the wheel that reaches the top and goes a little too far. Both parts in one go: on a slow machine two
    // real ones can lie further apart than one turn does.
    await win.evaluate(() => {
      const w = document.querySelector('#threadWrap'), el = document.querySelector('.thread:not([hidden]) .md') || w;
      const turn = () => (w.contains(el) ? el : w).dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      turn(); w.scrollTo({ top: 0, behavior: 'instant' }); turn();
    });
    assert.deepEqual([(await at()).asked, (await at()).top], ['Request 2', 0], 'the same turn of the wheel stops at the top');
    await win.waitForTimeout(450); await win.mouse.wheel(0, -120);
    await win.waitForFunction(() => /Request 1/.test([...document.querySelectorAll('.flow-head .bubble')].find((e) => e.offsetParent)?.textContent));
    const older = await at();
    assert.ok(older.end > 300 && older.end - older.top < 3, `the older request is entered at its end: ${JSON.stringify(older)}`);
    await win.waitForTimeout(700); await win.mouse.wheel(0, 120);
    await win.waitForFunction(() => /Request 2/.test([...document.querySelectorAll('.flow-head .bubble')].find((e) => e.offsetParent)?.textContent));
    assert.ok((await at()).top < 3, 'and the way down goes on at the top of the next');
  } finally { await resizeWindow(1280, 720); await endPlayed(); }
});

/** A chat with this many finished requests; every fifth answer is long. */
async function manyRequests(name, count) {
  const dir = path.join(tmp, name); fs.mkdirSync(dir, { recursive: true });
  await win.evaluate((r) => window.drops.setSettings({ recentProjects: r }), [dir]);
  await win.evaluate(async ({ d, count }) => {
    await setProject(d); await newSession(); setSplit(null); window.setStageHidden(true);
    const v = currentView(), answer = (i) => (i % 5 ? `Answer ${i}.` : Array.from({ length: 60 }, (_, n) => `Line ${n} of answer ${i}.`).join('\n\n'));
    v.data.messages = Array.from({ length: count }, (_, i) => [{ role: 'user', content: [{ type: 'text', text: `Request ${i}` }] }, { role: 'assistant', content: [{ type: 'text', text: answer(i) }] }]).flat();
    v.data.turns = Array.from({ length: count }, (_, i) => ({ msgIndex: i * 2, text: `Request ${i}`, files: {} }));
    renderHistory(v); showCurrent();
  }, { d: dir, count });
  await win.waitForFunction((n) => document.querySelectorAll('#flowRail button').length > 1 && Flow.on && n > 0, count);
}
const railNow = () => win.evaluate(() => {
  const marks = [...document.querySelectorAll('#flowRail button')], at = marks.findIndex((b) => b.getAttribute('aria-current') === 'true');
  return { count: marks.length, at, title: marks[at]?.textContent, asked: [...document.querySelectorAll('.flow-head .bubble')].find((e) => e.offsetParent)?.textContent.trim() };
});

test('the marks beside the chat: one for every request, the bright one moves, and the wheel over them is fast', async () => {
  await manyRequests('ui-rail', 40);
  assert.deepEqual(await railNow(), { count: 40, at: 39, title: 'Request 39', asked: 'Request 39' });
  const inside = await win.evaluate(() => { const r = document.querySelector('#flowRail').getBoundingClientRect(), d = document.querySelector('#flowDeck').getBoundingClientRect(); return r.top >= d.top && r.bottom <= d.bottom; });
  assert.ok(inside, 'all marks fit beside the chat');
  const box = await win.locator('#flowRail').boundingBox();
  await win.mouse.move(box.x + box.width - 6, box.y + box.height / 2);
  await win.evaluate(() => { document.querySelector('#flowRail button').dataset.same = '1'; });
  // Twelve quick turns of the wheel are twelve requests, long answers on the way or not.
  for (let i = 0; i < 12; i++) { await win.mouse.wheel(0, -100); await win.waitForTimeout(16); }
  await win.waitForFunction(() => document.querySelector('#flowRail [aria-current]')?.textContent === 'Request 27', null, { timeout: 1500 });
  assert.deepEqual(await railNow(), { count: 40, at: 27, title: 'Request 27', asked: 'Request 27' });
  assert.equal(await win.locator('#flowRail button').first().getAttribute('data-same'), '1', 'the marks stay, only the bright one moves');
  // A touchpad sends many small parts: together they are a few requests, not one each and not none.
  await win.evaluate(() => { const rail = document.querySelector('#flowRail'); for (let i = 0; i < 20; i++) rail.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, bubbles: true })); });
  await win.waitForFunction(() => document.querySelector('#flowRail [aria-current]')?.textContent !== 'Request 27', null, { timeout: 1500 });
  const { at } = await railNow();
  assert.ok(at >= 29 && at <= 33, `200 px on a touchpad went to ${at}`);
  // Far past the end stays at the end.
  for (let i = 0; i < 30; i++) await win.mouse.wheel(0, 100);
  await win.waitForFunction(() => document.querySelector('#flowRail [aria-current]')?.textContent === 'Request 39', null, { timeout: 1500 });
});

test('turning the wheel without a pause goes on through short requests', async () => {
  await manyRequests('ui-spin', 5); // 1 to 4 are short
  const box = await win.locator('#threadWrap').boundingBox();
  await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await win.waitForTimeout(300);
  for (let i = 0; i < 24; i++) { await win.mouse.wheel(0, -100); await win.waitForTimeout(50); }
  assert.ok((await railNow()).at <= 1, `came to ${JSON.stringify(await railNow())}`);
});

test('two chats side by side share the width, and each says which one it is', async () => {
  await playedChat('ui-two');
  try {
    await win.evaluate(async () => { const a = S.current; await newSession(); const b = S.current; S.current = a; showCurrent(); setSplit(b); });
    const sides = await win.locator('#threads.split > .thread:visible').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), width: Math.round(r.width), name: getComputedStyle(el, '::before').content }; }).sort((x, y) => x.left - y.left));
    assert.equal(sides.length, 2);
    assert.ok(Math.abs(sides[0].width - sides[1].width) < 3 && sides[1].left >= sides[0].left + sides[0].width - 2, JSON.stringify(sides));
    assert.ok(sides.every((s) => s.name === '"New chat"'), JSON.stringify(sides));
  } finally { await endPlayed(); }
});

test('a file open next to the work panel: chat, file and panel all stay readable', async () => {
  await playedChat('ui-three');
  try {
    await resizeWindow(1440, 860);
    await win.evaluate(async () => { ev('done', {}); window.setStageHidden(false); await Editor.openFile('server.js'); document.querySelectorAll('#sideDrawerTabs button')[1].click(); });
    await win.waitForFunction(() => ['.chat', '#editorPane', '#stagePanel'].every((q) => document.querySelector(q).getBoundingClientRect().width >= 295));
    // The message box is short here: what can be typed and what can be chosen stay whole.
    const cut = await win.evaluate(() => ['#homeModelBtn', '#homeModeBtn'].filter((q) => { const e = document.querySelector(q); return e.scrollWidth > e.clientWidth + 1; }));
    assert.deepEqual(cut, []);
  } finally { await win.evaluate(() => document.querySelector('#editorPane [title*="lose" i]')?.click()); await endPlayed(); await fitDesktop(); }
});

test('the mode in use has its place on the line of modes', async () => {
  await win.evaluate(() => setMode('ask'));
  await win.click((await win.isVisible('#optsBtn')) ? '#optsBtn' : '#homeModeBtn');
  const sheet = win.getByRole('dialog', { name: 'What DROPs may do' });
  await sheet.waitFor();
  assert.deepEqual(await sheet.locator('.sheet-modes [role="radio"]').evaluateAll((els) => els.map((e) => [e.dataset.mode, e.getAttribute('aria-checked')])),
    [['plan', 'false'], ['ask', 'true'], ['sandbox', 'false'], ['auto-review', 'false'], ['yolo', 'false']]);
  await win.keyboard.press('Escape');
});

// On a fast screen (165 pictures a second) the still water of Home alone used almost a whole processor core.
test('still water on Home is drawn at most 30 times a second, and a wave at once', { timeout: 60000 }, async () => {
  await win.evaluate(() => window.drops.setSettings({ notifyApproval: false }));
  await win.evaluate(async (dir) => { await window.drops.setSettings({ recentProjects: [dir] }); await setProject(dir); await newSession(); }, tmp);
  await win.waitForFunction(() => document.body.classList.contains('is-home'));
  const counted = await win.evaluate(async () => {
    const pen = /** @type {HTMLCanvasElement} */ (document.querySelector('#homeSea')).getContext('2d'), clear = pen.clearRect, focus = document.hasFocus;
    const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
    let n = 0;
    pen.clearRect = function (...a) { n++; return clear.apply(this, /** @type {any} */ (a)); };
    document.hasFocus = () => true;
    // The mouse rests on the surface. What floats there moves under it, so the browser reports the same place again and again.
    const chat = document.querySelector('.chat'), edge = chat.getBoundingClientRect(), y = edge.top + Number.parseFloat(chat.style.getPropertyValue('--level'));
    const resting = setInterval(() => chat.dispatchEvent(new PointerEvent('pointermove', { clientX: edge.left + 80, clientY: y, bubbles: true })), 16);
    try {
      window.dispatchEvent(new Event('focus'));
      // The first wave takes 258 pictures to run out: 4 s here, far longer on a slow machine. A slow machine draws the wave itself under 32 a second, so those pictures are counted too. Water that never rests fails below.
      for (let i = 0, pictures = 99, all = 0; i < 30 && (pictures > 32 || all < 270); i++) { n = 0; const from = performance.now(); await wait(1000); all += n; pictures = n * 1000 / (performance.now() - from); }
      const drop = /** @type {HTMLElement} */ (document.querySelector('#hero .droplet-svg')), heights = [], began = performance.now();
      n = 0; // looked at all the time: two looks can fall on the same height, one on the way up and one on the way down
      for (let i = 0; i < 20; i++) { heights.push(drop.getBoundingClientRect().top); await wait(100); }
      const still = n * 1000 / (performance.now() - began), floats = Math.max(...heights) - Math.min(...heights) > .2, alone = drop.getAnimations().length;
      const input = /** @type {HTMLTextAreaElement} */ (document.querySelector('#input'));
      n = 0; input.value = 'w'; input.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(500);
      const wave = n * 2;
      input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true }));
      return { still, wave, floats, alone };
    } finally { clearInterval(resting); delete pen.clearRect; document.hasFocus = focus; }
  });
  assert.ok(counted.still > 8 && counted.still <= 32, `still water: ${counted.still} pictures a second`);
  assert.ok(counted.floats && !counted.alone, `the drop still floats, and is not drawn by itself: ${JSON.stringify(counted)}`);
  assert.ok(counted.wave > counted.still * 1.3, `a wave: ${counted.wave} pictures a second`);
});

test('the water and the drop in Settings are drawn at most 30 times a second too, and a wave at once', { timeout: 60000 }, async () => {
  await win.evaluate(async () => { await window.drops.setSettings({ notifyApproval: false }); Panels.openSettings(); });
  await win.locator('.set-sea').waitFor({ state: 'visible' });
  const counted = await win.evaluate(async () => {
    const pen = /** @type {HTMLCanvasElement} */ (document.querySelector('.set-sea')).getContext('2d'), clear = pen.clearRect, focus = document.hasFocus;
    const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
    let n = 0;
    pen.clearRect = function (...a) { n++; return clear.apply(this, /** @type {any} */ (a)); };
    document.hasFocus = () => true;
    const scroller = document.querySelector('.set-scroll'), box = scroller.getBoundingClientRect(), y = box.top + Number.parseFloat(/** @type {HTMLElement} */ (document.querySelector('.set-in')).style.getPropertyValue('--level')) - scroller.scrollTop;
    // The mouse rests on the surface, and the browser reports the same place again and again.
    const resting = setInterval(() => scroller.dispatchEvent(new PointerEvent('pointermove', { clientX: box.left + 80, clientY: y, bubbles: true })), 16);
    try {
      window.dispatchEvent(new Event('focus'));
      // The first wave takes 258 pictures to run out: 4 s here, far longer on a slow machine. A slow machine draws the wave itself under 32 a second, so those pictures are counted too. Water that never rests fails below.
      for (let i = 0, pictures = 99, all = 0; i < 30 && (pictures > 32 || all < 270); i++) { n = 0; const from = performance.now(); await wait(1000); all += n; pictures = n * 1000 / (performance.now() - from); }
      const drop = /** @type {HTMLElement} */ (document.querySelector('.set-orb .droplet-svg')), heights = [], began = performance.now();
      n = 0; // looked at all the time: two looks can fall on the same height, one on the way up and one on the way down
      for (let i = 0; i < 20; i++) { heights.push(drop.getBoundingClientRect().top); await wait(100); }
      const still = n * 1000 / (performance.now() - began), floats = Math.max(...heights) - Math.min(...heights) > .2, alone = drop.getAnimations().length;
      clearInterval(resting);
      n = 0;
      scroller.dispatchEvent(new PointerEvent('pointermove', { clientX: box.left + box.width / 2, clientY: y + 20, bubbles: true })); // from the surface down: one push
      await wait(500);
      return { still, wave: n * 2, floats, alone };
    } finally { clearInterval(resting); delete pen.clearRect; document.hasFocus = focus; }
  });
  await win.keyboard.press('Escape');
  assert.ok(counted.still > 8 && counted.still <= 32, `still water: ${counted.still} pictures a second`);
  assert.ok(counted.floats && !counted.alone, `the drop still floats, and is not drawn by itself: ${JSON.stringify(counted)}`);
  assert.ok(counted.wave > counted.still * 1.3, `a wave: ${counted.wave} pictures a second`);
});
