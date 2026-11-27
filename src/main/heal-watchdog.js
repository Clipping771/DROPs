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

  /** Atomically claims a canary slot with a strict TTL lease in seconds (default 60s). */
  setCanary(key, ttlSec = 60) {
    const k = String(key || '');
    const cur = this.flags.get(k);
    if (cur?.lockedOff) {
      throw new Error(`Flag "${k}" was rolled back and is locked OFF until human approval.`);
    }
    if (cur && cur.enabled && this.now() <= cur.expiresAt) {
      throw new Error(`Canary "${k}" is already active.`);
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
  constructor({ host = '127.0.0.1', port = 6379, password = '', tls = false, timeoutMs = 2000 } = {}) {
    if (!host || typeof host !== 'string') throw new Error('Redis host is required.');
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error(`Invalid Redis port: ${port}`);
    this.host = host;
    this.port = p;
    this.password = password ? String(password) : '';
    this.tls = !!tls;
    this.timeoutMs = Math.max(200, Number(timeoutMs) || 2000);
  }

  _encode(args) {
    return `*${args.length}\r\n` + args.map((a) => {
      const s = String(a);
      return `$${Buffer.byteLength(s)}\r\n${s}\r\n`;
    }).join('');
  }

  _parseResp(buf) {
    const str = buf.toString('utf8');
    const idx = str.indexOf('\r\n');
    if (idx < 0) return { done: false };
    const head = str.slice(0, idx);
    const kind = head[0];
    const rest = str.slice(idx + 2);
    if (kind === '+') return { done: true, ok: true, type: 'status', value: head.slice(1) };
    if (kind === '-') return { done: true, ok: false, type: 'error', error: head.slice(1) };
    if (kind === ':') return { done: true, ok: true, type: 'int', value: Number(head.slice(1)) };
    if (kind === '$') {
      const len = Number(head.slice(1));
      if (len === -1) return { done: true, ok: true, type: 'null', value: null };
      const byteLen = Buffer.byteLength(str.slice(0, idx + 2));
      if (buf.length < byteLen + len + 2) return { done: false };
      return { done: true, ok: true, type: 'bulk', value: buf.subarray(byteLen, byteLen + len).toString('utf8') };
    }
    if (kind === '*') return { done: true, ok: true, type: 'array', value: rest };
    return { done: false };
  }

  async _cmd(args) {
    const net = require('net');
    const tlsMod = require('tls');
    const runSingle = (cmdArgs) => new Promise((resolve, reject) => {
      const sock = this.tls
        ? tlsMod.connect({ host: this.host, port: this.port })
        : net.createConnection({ host: this.host, port: this.port });
      let chunks = Buffer.alloc(0);
      let settled = false;
      const finish = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { sock.destroy(); } catch { /* ignore */ }
        if (err) reject(err); else resolve(val);
      };
      const timer = setTimeout(() => finish(new Error('Redis timeout')), this.timeoutMs);
      sock.on('connect', () => sock.write(this._encode(cmdArgs)));
      sock.on('data', (chunk) => {
        chunks = Buffer.concat([chunks, chunk]);
        const parsed = this._parseResp(chunks);
        if (!parsed.done) return;
        if (!parsed.ok) finish(new Error(`Redis error: ${parsed.error}`));
        else finish(null, parsed);
      });
      sock.on('error', (err) => finish(err));
      sock.on('close', () => finish(new Error('Redis connection closed before reply')));
    });

    if (this.password && args[0] !== 'AUTH') {
      await runSingle(['AUTH', this.password]);
    }
    return runSingle(args);
  }

  async setCanary(key, ttlSec = 60) {
    const k = String(key || '');
    const sec = Math.max(5, Math.min(300, Number(ttlSec) || 60));
    const lua = "if redis.call('GET', KEYS[2]) == '1' then return '-LOCKED' end return redis.call('SET', KEYS[1], '1', 'EX', ARGV[1], 'NX')";
    try {
      const res = await this._cmd(['EVAL', lua, '2', k, `${k}:locked`, String(sec)]);
      if (res.value === '-LOCKED') throw new Error(`Flag "${k}" was rolled back and is locked OFF until human approval.`);
      if (res.value === null) throw new Error(`Canary "${k}" is already active.`);
      return { key: k, enabled: true, ttlSec: sec };
    } catch (e) {
      if (/locked OFF|already active/i.test(e.message)) throw e;
      // Atomic NX fallback for Redis servers/mocks without EVAL
      const locked = await this._cmd(['GET', `${k}:locked`]);
      if (locked.value === '1') throw new Error(`Flag "${k}" was rolled back and is locked OFF until human approval.`);
      const setRes = await this._cmd(['SET', k, '1', 'EX', String(sec), 'NX']);
      if (setRes.value === null) throw new Error(`Canary "${k}" is already active.`);
      if (setRes.value !== 'OK') throw new Error(`Redis SET failed for "${k}"`);
      return { key: k, enabled: true, ttlSec: sec };
    }
  }

  async renewLease(key, ttlSec = 60) {
    const k = String(key || '');
    const sec = Math.max(5, Math.min(300, Number(ttlSec) || 60));
    try {
      const res = await this._cmd(['EXPIRE', k, String(sec)]);
      const ok = res.type === 'int' && res.value === 1;
      return { ok, enabled: ok };
    } catch {
      return { ok: false, enabled: false };
    }
  }

  async kill(key, reason = 'rollback_triggered') {
    const k = String(key || '');
    const lua = "redis.call('DEL', KEYS[1]); return redis.call('SET', KEYS[2], '1', 'EX', '86400')";
    try {
      await this._cmd(['EVAL', lua, '2', k, `${k}:locked`]);
    } catch {
      await this._cmd(['DEL', k]);
      await this._cmd(['SET', `${k}:locked`, '1', 'EX', '86400']);
    }
    return { key: k, enabled: false, lockedOff: true, reason };
  }

  async isEnabled(key) {
    try {
      const res = await this._cmd(['GET', String(key || '')]);
      return res.value === '1';
    } catch {
      return false; // fail closed if Redis errors or is unreachable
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
  const healthPath = String(opts.healthPath || '/health').replace(/['"\\`\r\n]/g, '');
  const pollMs = Math.max(5000, Number(opts.pollMs) || 15000);
  const ttlSec = Math.max(30, Number(opts.ttlSec) || 60);

  return `// Auto-generated DROPs heal-watchdog (runs on app/edge host, independent of developer laptop)
// Requires a TTL-capable flag store (e.g. Redis SET EX ${ttlSec}) for fail-closed Dead-Man's Switch.
'use strict';

function startHealWatchdog({ flagStore, getMetrics, checkHealth, flagKey = '${flagKey}' }) {
  let consecutiveFails = 0;
  const timer = setInterval(async () => {
    try {
      const m = await getMetrics(); // { errorRate (percent 0-100), baselineErrorRate (percent), p95Ms, baselineP95Ms, latencySourceAvailable }
      let healthy = false;
      try { healthy = !!(await checkHealth('${healthPath}')); } catch { healthy = false; }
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
