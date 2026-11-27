class KvStorage {
  constructor() { this.map = new Map(); }
  setItem(key, val, cb) {
    this.map.set(key, val);
    cb(null, true);
  }
  getItem(key, cb) {
    if (!this.map.has(key)) return cb(new Error('Not found'));
    cb(null, this.map.get(key));
  }
}
module.exports = { KvStorage };
