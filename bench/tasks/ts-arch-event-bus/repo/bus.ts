import type { Handler, Subscription } from './events.ts';
export class EventBus {
  private map = new Map<string, Handler[]>();
  on<T>(event: string, fn: Handler<T>): Subscription {
    const list = this.map.get(event) || [];
    list.push(fn as Handler);
    this.map.set(event, list);
    return { unsubscribe: () => { const i = list.indexOf(fn as Handler); if (i >= 0) list.splice(i, 1); } };
  }
  once<T>(event: string, fn: Handler<T>): Subscription {
    return this.on<T>(event, (p, ev) => fn(p, ev));
  }
  emit<T>(event: string, payload: T): void {
    const list = this.map.get(event) || [];
    for (const fn of list) fn(payload, event);
  }
}
