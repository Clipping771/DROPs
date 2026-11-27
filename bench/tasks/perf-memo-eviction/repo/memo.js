function memoize(fn) {
  const cache = new Map();
  return (...args) => {
    const k = String(args[0]);
    if (!cache.has(k)) cache.set(k, fn(...args));
    return cache.get(k);
  };
}
module.exports = { memoize };
