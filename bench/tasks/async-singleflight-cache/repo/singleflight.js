class SingleflightCache {
  constructor() { this.cache = new Map(); }
  async getOrLoad(key, loader) {
    if (this.cache.has(key)) return this.cache.get(key);
    const val = await loader();
    this.cache.set(key, val);
    return val;
  }
}
module.exports = { SingleflightCache };
