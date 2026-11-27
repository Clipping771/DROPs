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
 * Zero-dependency Redis RESP TTL Flag Store adapter (`SET key 1 EX ttl`, `GET key`, `DEL key`).
 * Uses Redis's own single-clock relative TTL for fail-closed Dead-Man's Switch across hosts.
 */
class RedisTtlFlagStore {
  constructor({ host = '127.0.0.1', port = 6379, timeoutMs = 2000 } = {}) {
    this.host = host;
    this.port = port;
    this.timeoutMs = timeoutMs;
  }

  _cmd(args) {
    const net = require('net');
    const payload = `*${args.length}\r\n` + args.map((a) => {
      const s = String(a);
      return `$${Buffer.byteLength(s)}\r\n${s}\r\n`;
    }).join('');
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: this.host, port: this.port });
      let buf = '';
      const timer = setTimeout(() => { sock.destroy(); reject(new Error('Redis timeout')); }, this.timeoutMs);
      sock.on('connect', () => sock.write(payload));
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        if (buf.includes('\r\n')) {
          clearTimeout(timer);
          sock.end();
          resolve(buf.trim());
        }
      });
      sock.on('error', (err) => { clearTimeout(timer); reject(err); });
    });
  }

  async setCanary(key, ttlSec = 60) {
    const locked = await this._cmd(['GET', `${key}:locked`]).catch(() => '');
    if (locked.includes('\n1')) throw new Error(`Flag "${key}" was rolled back and is locked OFF until human approval.`);
    const sec = Math.max(5, Math.min(300, Number(ttlSec) || 60));
    await this._cmd(['SET', String(key), '1', 'EX', String(sec)]);
    return { key, enabled: true, ttlSec: sec };
  }

  async renewLease(key, ttlSec = 60) {
    const cur = await this.isEnabled(key);
    if (!cur) return { ok: false, enabled: false };
    const sec = Math.max(5, Math.min(300, Number(ttlSec) || 60));
    await this._cmd(['EXPIRE', String(key), String(sec)]);
    return { ok: true, enabled: true };
  }

  async kill(key, reason = 'rollback_triggered') {
    await this._cmd(['DEL', String(key)]);
    await this._cmd(['SET', `${key}:locked`, '1', 'EX', '86400']);
    return { key, enabled: false, lockedOff: true, reason };
  }

  async isEnabled(key) {
    try {
      const res = await this._cmd(['GET', String(key)]);
      return res.includes('\n1');
    } catch {
      return false; // fail closed if Redis is unreachable
    }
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

module.exports = { TtlFlagStore, RedisTtlFlagStore, generateWatchdogTemplate };
