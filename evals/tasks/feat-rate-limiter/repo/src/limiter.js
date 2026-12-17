class RateLimiter {
  constructor(maxRequests, windowMs) { this.maxRequests = maxRequests; this.windowMs = windowMs; }
  allow() { return true; }
}
module.exports = { RateLimiter };
