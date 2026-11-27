class TopicStore {
  constructor() { this.subs = []; }
  subscribe(topic, fn) {
    this.subs.push({ topic, fn });
    return () => {};
  }
  publish(topic, data) {
    for (const s of this.subs) if (s.topic === topic) s.fn(data);
  }
  listenerCount(topic) { return this.subs.filter((s) => s.topic === topic).length; }
}
module.exports = { TopicStore };
