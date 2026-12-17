class EventBus {
  constructor() { this.listeners = new Map(); }
  on(ev, fn) { (this.listeners.get(ev) || this.listeners.set(ev, new Set()).get(ev)).add(fn); }
  emit(ev, data) { for (const fn of this.listeners.get(ev) || []) fn(data); }
}
module.exports = { EventBus };
