class RateLimiter {
  constructor(limit, windowMs) { this.limit = limit; this.windowMs = windowMs; this.count = 0; }
  async acquire() {
    this.count++;
    if (this.count > this.limit) await new Promise((r) => setTimeout(r, 5));
  }
}
module.exports = { RateLimiter };
