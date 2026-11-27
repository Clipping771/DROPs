import type { Plugin } from './types.ts';
export class PluginRegistry {
  private plugins = new Map<string, Plugin<any>>();
  register<T>(plugin: Plugin<T>): void {
    this.plugins.set(plugin.name, plugin);
  }
  get<T>(name: string): Plugin<T> | undefined {
    return this.plugins.get(name);
  }
  resolveOrder(): string[] {
    return [...this.plugins.keys()];
  }
}
