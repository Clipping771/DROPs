// @ts-check
// Synthetic User Swarm: exercises a live web app using 5 distinct adversarial/UX personas
// and produces a structured friction & bug heat report.

const PERSONAS = [
  {
    id: 'impatient-clicker',
    label: 'Impatient Double-Clicker',
    goal: 'Rapidly triggers primary buttons and submits before async work settles.',
    actions: [
      { kind: 'open' },
      { kind: 'double-click-primary' },
      { kind: 'click-primary' },
    ],
  },
  {
    id: 'keyboard-a11y',
    label: 'Keyboard-Only / Accessibility User',
    goal: 'Navigates using Tab, Enter, and Escape without a mouse.',
    actions: [
      { kind: 'open' },
      { kind: 'press', key: 'Tab' },
      { kind: 'press', key: 'Enter' },
      { kind: 'press', key: 'Escape' },
    ],
  },
  {
    id: 'chaos-unicode',
    label: 'Chaos Unicode & Boundary Input User',
    goal: 'Fills inputs with RTL/emoji/long/special strings to test validation and layout.',
    actions: [
      { kind: 'open' },
      { kind: 'fill-chaos', value: '🚀 বাংলা Test \'"<script>alert(1)</script> ' + 'x'.repeat(200) },
      { kind: 'submit' },
    ],
  },
  {
    id: 'slow-network',
    label: 'Slow / Flaky Network User',
    goal: 'Tests loading states and error recovery under constrained network.',
    actions: [
      { kind: 'open', slowMs: 300 },
      { kind: 'click-primary' },
    ],
  },
  {
    id: 'security-prober',
    label: 'Client Security Prober',
    goal: 'Checks for reflected XSS, unescaped error dumps, or open console secrets.',
    actions: [
      { kind: 'open' },
      { kind: 'fill-chaos', value: '<img src=x onerror=window.__xss=1>' },
      { kind: 'check-security' },
    ],
  },
];

/**
 * Runs a Synthetic User Swarm against `url`.
 * `driver` is an optional async adapter: `async (persona, action, url) => ({ ok, consoleErrors, failedRequests, deadClick, keyboardTrap, xssTriggered, detail })`.
 * If omitted, uses `browser.js` when Playwright is available.
 */
async function runUserSwarm(url, { driver = null, personas = null, projectDir = '' } = {}) {
  const targetUrl = String(url || '').trim();
  if (!/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(targetUrl)) {
    throw new Error('Synthetic User Swarm only targets local http://localhost or http://127.0.0.1 URLs.');
  }

  const chosen = Array.isArray(personas) && personas.length
    ? PERSONAS.filter((p) => personas.includes(p.id))
    : PERSONAS;

  const execDriver = driver || (async (_persona, action, u) => {
    const browser = require('./browser');
    if (!browser.available()) {
      return { ok: false, consoleErrors: [], failedRequests: [], detail: 'Playwright browser unavailable' };
    }
    if (action.kind === 'open') {
      const out = await browser.act(projectDir || process.cwd(), { action: 'open', url: u }).then((r) => (typeof r === 'string' ? r : JSON.stringify(r)));
      const errMatch = String(out || '').match(/Console errors?:\s*(.+)/i);
      return { ok: !/Could not open/i.test(String(out)), consoleErrors: errMatch ? [errMatch[1]] : [], failedRequests: [] };
    }
    if (action.kind === 'press') {
      await browser.act(projectDir || process.cwd(), { action: 'press', key: action.key || 'Tab' });
      return { ok: true, consoleErrors: [], failedRequests: [] };
    }
    return { skipped: true, detail: `Not done: DROPs cannot do "${action.kind}" by itself.` };
  });

  const reports = [];
  let totalConsoleErrors = 0;
  let totalFailedRequests = 0;
  let totalDeadClicks = 0;
  let totalKeyboardTraps = 0;
  let totalSecurityAlerts = 0;

  for (const persona of chosen) {
    const pRes = {
      id: persona.id,
      label: persona.label,
      /** @type {boolean | null} null: nothing went wrong, but not every action was carried out */
      passed: true,
      skipped: 0,
      consoleErrors: [],
      failedRequests: [],
      deadClicks: 0,
      keyboardTraps: 0,
      securityAlerts: 0,
      notes: [],
    };

    for (const action of persona.actions) {
      try {
        const r = await execDriver(persona, action, targetUrl);
        const cErrs = Array.isArray(r?.consoleErrors) ? r.consoleErrors : [];
        const fReqs = Array.isArray(r?.failedRequests) ? r.failedRequests : [];
        pRes.consoleErrors.push(...cErrs);
        pRes.failedRequests.push(...fReqs);
        if (r?.skipped) pRes.skipped += 1;
        if (r?.deadClick) pRes.deadClicks += 1;
        if (r?.keyboardTrap) pRes.keyboardTraps += 1;
        if (r?.xssTriggered) pRes.securityAlerts += 1;
        if (r?.detail) pRes.notes.push(String(r.detail).slice(0, 200));
        if (r?.ok === false || cErrs.length || fReqs.length || r?.deadClick || r?.keyboardTrap || r?.xssTriggered) {
          pRes.passed = false;
        }
      } catch (e) {
        pRes.passed = false;
        pRes.notes.push(e?.message || String(e));
      }
    }

    if (pRes.passed && pRes.skipped) pRes.passed = null;
    totalConsoleErrors += pRes.consoleErrors.length;
    totalFailedRequests += pRes.failedRequests.length;
    totalDeadClicks += pRes.deadClicks;
    totalKeyboardTraps += pRes.keyboardTraps;
    totalSecurityAlerts += pRes.securityAlerts;
    reports.push(pRes);
  }

  return {
    url: targetUrl,
    personasRun: reports.length,
    passedCount: reports.filter((r) => r.passed).length,
    failedCount: reports.filter((r) => r.passed === false).length,
    inconclusiveCount: reports.filter((r) => r.passed === null).length,
    totals: {
      consoleErrors: totalConsoleErrors,
      failedRequests: totalFailedRequests,
      deadClicks: totalDeadClicks,
      keyboardTraps: totalKeyboardTraps,
      securityAlerts: totalSecurityAlerts,
    },
    reports,
  };
}

module.exports = {
  PERSONAS,
  runUserSwarm,
};
