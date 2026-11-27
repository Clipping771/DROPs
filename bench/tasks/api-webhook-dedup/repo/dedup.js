class WebhookProcessor {
  constructor(handler, { maxKeys = 100 } = {}) { this.handler = handler; this.seen = new Set(); this.maxKeys = maxKeys; }
  async process(event) {
    if (this.seen.has(event.id)) return { duplicate: true };
    const res = await this.handler(event);
    this.seen.add(event.id);
    return { duplicate: false, res };
  }
}
module.exports = { WebhookProcessor };
