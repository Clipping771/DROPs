async function withRetry(fn, maxRetries = 2) {
  for (let i = 0; i <= maxRetries; i++) {
    try { return await fn(i); } catch { /* keep trying */ }
  }
  return undefined;
}
module.exports = { withRetry };
