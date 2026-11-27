class KeyedMutex {
  constructor() { this.locks = new Map(); }
  async withLock(key, fn) {
    while (this.locks.get(key)) await this.locks.get(key);
    let rel; const p = new Promise((r) => (rel = r));
    this.locks.set(key, p);
    const res = await fn();
    this.locks.delete(key); rel();
    return res;
  }
  async lockMany(keys, fn) {
    const [a, b] = keys;
    return this.withLock(a, () => this.withLock(b, fn));
  }
}
module.exports = { KeyedMutex };
