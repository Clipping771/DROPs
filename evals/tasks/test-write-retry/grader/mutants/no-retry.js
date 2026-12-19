async function withRetry(fn) {
  return fn(0);
}
module.exports = { withRetry };
