export interface Plugin<TConfig = Record<string, unknown>> {
  name: string;
  deps?: string[];
  init(config: TConfig): void;
}
