// @ts-check
// Reusable Fail-Closed TTL Flag Store Contract & Server/Edge Heal-Watchdog Template.
// Supports single-clock relative TTL leases (Dead-Man's Switch): if the watchdog stops renewing
// within 60s, the flag fails closed (OFF) automatically even when the user's laptop is offline.

/**
 * Reference single-clock TTL flag store (mirrors Redis `SET key 1 EX ttlSec` semantics).
 * Uses `nowFn` (store-local clock) so expiration never depends on external client clocks.
 */
class TtlFlagStore {
  constructor(nowFn = () => Date.now()) {
    this.now = nowFn;
    this.flags = new Map(); // key -> { enabled: boolean, expiresAt: number, lockedOff: boolean, reason: string }
  }

  /** Enables a canary flag with a strict TTL lease in seconds (default 60s). */
  setCanary(key, ttlSec = 60) {
    const k = String(key || '');
    const cur = this.flags.get(k);
    if (cur?.lockedOff) {
      throw new Error(`Flag "${k}" was rolled back and is locked OFF until human approval.`);
    }
    const ttlMs = Math.max(5, Math.min(300, Number(ttlSec) || 60)) * 1000;
    this.flags.set(k, { enabled: true, expiresAt: this.now() + ttlMs, lockedOff: false, reason: 'canary_active' });
    return { key: k, enabled: true, ttlSec: ttlMs / 1000 };
  }

  /** Renews an active canary lease (called every ~15s by heal-watchdog while healthy). */
  renewLease(key, ttlSec = 60) {
    const k = String(key || '');
    const cur = this.flags.get(k);
    if (!cur || !cur.enabled || cur.lockedOff) return { ok: false, enabled: false };
    if (this.now() > cur.expiresAt) {
      // Already expired: fail closed!
      cur.enabled = false;
      cur.lockedOff = true;
      cur.reason = 'lease_expired';
      return { ok: false, enabled: false, reason: 'lease_expired' };
    }
    const ttlMs = Math.max(5, Math.min(300, Number(ttlSec) || 60)) * 1000;
    cur.expiresAt = this.now() + ttlMs;
    return { ok: true, enabled: true, expiresAt: cur.expiresAt };
  }

  /** Instant Kill-Switch (< 1s): flips flag OFF and locks it against Auto-ON. */
  kill(key, reason = 'rollback_triggered') {
    const k = String(key || '');
    this.flags.set(k, { enabled: false, expiresAt: 0, lockedOff: true, reason: String(reason) });
    return { key: k, enabled: false, lockedOff: true, reason };
  }

  /** Human-only unlock after investigating a rollback. */
  humanReset(key) {
    this.flags.delete(String(key || ''));
    return { ok: true };
  }

  /** Fail-closed evaluation: expired or missing flags always evaluate to false. */
  isEnabled(key) {
    const cur = this.flags.get(String(key || ''));
    if (!cur || cur.lockedOff || !cur.enabled) return false;
    if (this.now() > cur.expiresAt) {
      cur.enabled = false;
      cur.lockedOff = true;
      cur.reason = 'lease_expired';
      return false;
    }
    return true;
  }
}

/**
 * Generates a drop-in server/edge watchdog module so canary health monitoring & 60s TTL lease
 * renewal run autonomously on the target app host even when the developer's laptop is closed.
 * @param {{ flagKey?: string, healthPath?: string, pollMs?: number, ttlSec?: number }} [opts]
 */
function generateWatchdogTemplate(opts = {}) {
  const flagKey = String(opts.flagKey || 'heal_fix_canary').replace(/[^a-zA-Z0-9_-]/g, '_');
  const healthPath = String(opts.healthPath || '/health');
  const pollMs = Math.max(5000, Number(opts.pollMs) || 15000);
  const ttlSec = Math.max(30, Number(opts.ttlSec) || 60);

  return `// Auto-generated DROPs heal-watchdog (runs on app/edge host, independent of developer laptop)
// Requires a TTL-capable flag store (e.g. Redis SET EX ${ttlSec}) for fail-closed Dead-Man's Switch.
'use strict';

function startHealWatchdog({ flagStore, getMetrics, checkHealth, flagKey = '${flagKey}' }) {
  let consecutiveFails = 0;
  const timer = setInterval(async () => {
    try {
      const m = await getMetrics(); // { errorRate, baselineErrorRate, p95Ms, baselineP95Ms, latencySourceAvailable }
      const healthy = await checkHealth('${healthPath}');
      consecutiveFails = healthy ? 0 : consecutiveFails + 1;
      const errSpike = (m.baselineErrorRate > 0 && m.errorRate >= m.baselineErrorRate * 2) || (m.errorRate - m.baselineErrorRate >= 1.0);
      const latSpike = m.latencySourceAvailable !== false && m.baselineP95Ms > 0 && m.p95Ms > m.baselineP95Ms * 1.3;
      if (errSpike || latSpike || consecutiveFails >= 3) {
        await flagStore.kill(flagKey, 'watchdog_trigger');
        clearInterval(timer);
        return;
      }
      await flagStore.renewLease(flagKey, ${ttlSec});
    } catch {
      // If watchdog errors out, failing to renew expires the ${ttlSec}s TTL lease automatically (fail-closed).
    }
  }, ${pollMs});
  return () => clearInterval(timer);
}

module.exports = { startHealWatchdog };
`;
}

module.exports = { TtlFlagStore, generateWatchdogTemplate };
