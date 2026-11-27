class OrderFSM {
  constructor() { this.state = 'NEW'; this.hooks = []; }
  onTransition(fn) { this.hooks.push(fn); }
  transition(next, ctx = {}) {
    const prev = this.state;
    this.state = next;
    for (const h of this.hooks) h(prev, next, ctx);
  }
}
module.exports = { OrderFSM };
