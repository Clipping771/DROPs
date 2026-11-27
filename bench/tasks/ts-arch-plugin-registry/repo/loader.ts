import { PluginRegistry } from './registry.ts';
export function bootPlugins(reg: PluginRegistry, configs: Record<string, Record<string, unknown>>): string[] {
  const order = reg.resolveOrder();
  for (const name of order) reg.get(name)?.init(configs[name] || {});
  return order;
}
