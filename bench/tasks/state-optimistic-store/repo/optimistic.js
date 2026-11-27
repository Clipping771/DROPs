class OptimisticStore {
  constructor(initial) { this.state = { ...initial }; }
  async mutate(patch, remoteFn) {
    const snap = { ...this.state };
    this.state = { ...this.state, ...patch };
    try { await remoteFn(); } catch (e) { this.state = snap; throw e; }
  }
}
module.exports = { OptimisticStore };
