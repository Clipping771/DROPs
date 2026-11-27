class AsyncBatcher {
  constructor(onFlush, { maxSize = 5, maxWaitMs = 40 } = {}) {
    this.onFlush = onFlush; this.maxSize = maxSize; this.maxWaitMs = maxWaitMs;
    this.buf = []; this.timer = null;
  }
  push(item) {
    this.buf.push(item);
    if (!this.timer) this.timer = setTimeout(() => this.flush(), this.maxWaitMs);
    if (this.buf.length >= this.maxSize) this.flush();
  }
  async flush() {
    if (!this.buf.length) return;
    const batch = this.buf; this.buf = [];
    await this.onFlush(batch);
  }
  async close() { await this.flush(); }
}
module.exports = { AsyncBatcher };
