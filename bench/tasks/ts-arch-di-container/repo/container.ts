import type { Lifetime, Token } from './tokens.ts';
export class Container {
  private bindings = new Map<string, { factory: (c: Container) => any; lifetime: Lifetime; instance?: any }>();
  register<T>(token: Token<T>, factory: (c: Container) => T, lifetime: Lifetime = 'transient'): void {
    this.bindings.set(token.name, { factory, lifetime });
  }
  resolve<T>(token: Token<T>): T {
    const b = this.bindings.get(token.name);
    if (!b) return undefined as T;
    return b.factory(this);
  }
  createScope(): Container { return this; }
}
