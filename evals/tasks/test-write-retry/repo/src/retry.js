async function withRetry(fn, maxRetries = 2) {
  let last;
  for (let i = 0; i <= maxRetries; i++) {
    try { return await fn(i); } catch (e) { last = e; }
  }
  throw last;
}
module.exports = { withRetry };
