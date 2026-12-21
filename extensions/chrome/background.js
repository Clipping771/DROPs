/* global chrome, document */
/* DROPs Chrome Extension Bridge (A4): polls local DROPs bridge for actions on user-allowed sites only. */
async function getBridgeConfig() {
  const { dropsBridgePort, dropsBridgeToken, dropsAllowedOrigins } = await chrome.storage.local.get([
    'dropsBridgePort', 'dropsBridgeToken', 'dropsAllowedOrigins',
  ]);
  return { port: Number(dropsBridgePort || 0), token: String(dropsBridgeToken || ''), allowed: Array.isArray(dropsAllowedOrigins) ? dropsAllowedOrigins : [] };
}

async function runTabAction(cmd, allowed) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url) return { ok: false, error: 'No active Chrome tab.' };
  const origin = new URL(tab.url).origin;
  if (!allowed.includes(origin)) return { ok: false, error: `Site not allowed in Chrome extension: ${origin}` };
  if (cmd.action === 'screenshot') {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    return { ok: true, origin, screenshot: dataUrl };
  }
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (c) => {
      if (c.action === 'read') return { ok: true, title: document.title, text: (document.body?.innerText || '').slice(0, 12000) };
      if (c.action === 'click') {
        const el = document.querySelector(c.selector);
        if (!el) return { ok: false, error: `Element not found: ${c.selector}` };
        el.click();
        return { ok: true };
      }
      if (c.action === 'fill') {
        const el = document.querySelector(c.selector);
        if (!el) return { ok: false, error: `Element not found: ${c.selector}` };
        el.value = String(c.value ?? '');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true };
      }
      return { ok: false, error: `Unsupported action: ${c.action}` };
    },
    args: [cmd],
  });
  return { ...(result || { ok: false }), origin };
}

async function pollOnce() {
  const cfg = await getBridgeConfig();
  if (!cfg.port || !cfg.token) return;
  try {
    const resp = await fetch(`http://127.0.0.1:${cfg.port}/poll`, { headers: { 'x-drops-token': cfg.token } });
    if (!resp.ok) return;
    const cmd = await resp.json();
    if (!cmd?.id) return;
    const result = await runTabAction(cmd, cfg.allowed).catch((e) => ({ ok: false, error: e.message }));
    await fetch(`http://127.0.0.1:${cfg.port}/result`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-drops-token': cfg.token },
      body: JSON.stringify({ id: cmd.id, result }),
    });
  } catch { /* bridge offline */ }
}

setInterval(pollOnce, 1000);
