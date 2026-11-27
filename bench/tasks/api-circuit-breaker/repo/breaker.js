class CircuitBreaker {
  constructor({ failureThreshold = 3, cooldownMs = 50 } = {}) {
    this.failureThreshold = failureThreshold; this.cooldownMs = cooldownMs;
    this.state = 'CLOSED'; this.failures = 0;
  }
  async exec(fn) {
    if (this.state === 'OPEN') throw new Error('Circuit OPEN');
    try { const r = await fn(); this.failures = 0; return r; } catch (e) { this.failures++; if (this.failures >= this.failureThreshold) this.state = 'OPEN'; throw e; }
  }
}
module.exports = { CircuitBreaker };
