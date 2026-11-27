class HistoryStore {
  constructor(initial, maxHistory = 50) { this.stack = [initial]; this.idx = 0; this.maxHistory = maxHistory; }
  current() { return this.stack[this.idx]; }
  push(state) { this.stack.push(state); this.idx++; }
  undo() { if (this.idx > 0) this.idx--; return this.current(); }
  redo() { if (this.idx < this.stack.length - 1) this.idx++; return this.current(); }
}
module.exports = { HistoryStore };
