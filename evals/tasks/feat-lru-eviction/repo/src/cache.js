class MiniCache {
  constructor(maxSize = 2) { this.maxSize = maxSize; this.map = new Map(); }
  get(k) { return this.map.get(k); }
  set(k, v) { this.map.set(k, v); }
}
module.exports = { MiniCache };
