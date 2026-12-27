declare const marked: typeof import('marked').marked;
declare const temml: { renderToString(tex: string, options?: object): string };
declare const DOMPurify: typeof import('dompurify').default;
declare const hljs: typeof import('@highlightjs/cdn-assets/es/highlight.min.js').default;

interface MonacoLoader {
  config(options: { baseUrl?: string; paths?: Record<string, string> }): void;
  (modules: string[], onLoad: () => void, onError?: (error: unknown) => void): void;
}

interface Dictation {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: () => void;
  onend: () => void;
  start(): void;
  stop(): void;
}

interface Window {
  drops: Record<string, (...args: any[]) => any>;
  DROPsUI: Record<string, (...args: any[]) => any>;
  SettingsUI: { openSettings(...args: any[]): void };
  SettingsView: { pick(id: string, name: string, opts?: any[]): string; flip(id: string, name: string, on: string, off: string): string; field(id: string, name: string, attrs?: string): string; say(text: string, more?: string, extra?: { acts?: string; below?: string; find?: string }): string; mount(page: any, onSection: (section: string) => void): { paint(): void; go(section: string, smooth?: boolean): void; shut(focus?: boolean): boolean; back(): boolean; stop(): void } };
  Shell: Record<string, (...args: any[]) => any>;
  Flow: Record<string, any>;
  Water: Record<string, any>;
  FlowShape: typeof import('./flow-shape');
  LiveCode: typeof import('./live-code');
  FlowGraph: { think(card: HTMLElement, line: HTMLElement | null, question?: string): void; pour(answer: HTMLElement, more?: ((letters: number) => void) | null): void; stop(quick?: boolean): void; readonly phase: string };
  BitWords: { explain(finding: any, fallback?: string): { name: string, broken: string, why: string, where: string, message: string, away: boolean } };
  BitWater: { open(canvas: HTMLElement, on: Record<string, (item?: any) => void>): Record<string, (...args: any[]) => void> };
  PluginsUI: { openPlugins(part?: string): void; fill(o: HTMLElement, part: string): () => void; PARTS: any[] };
  UI_STRINGS: typeof UI_STRINGS;
  uiText: typeof uiText;
  WORDS_BN: Record<string, string>;
  translatePage: typeof translatePage;
  translateChrome: typeof translateChrome;
  Panels: typeof Panels;
  DiffHunks: typeof import('../shared/diff-hunks');
  MidRunIntent: typeof import('../shared/mid-run-intent');
  setStageHidden?: (hidden: boolean, persist?: boolean) => void;
  monaco: typeof import('monaco-editor');
  MonacoEnvironment: { getWorker: () => Worker };
  Terminal: typeof import('@xterm/xterm').Terminal;
  FitAddon: typeof import('@xterm/addon-fit');
  SpeechRecognition?: new () => Dictation;
  webkitSpeechRecognition?: new () => Dictation;
  _edMenuDocClick?: (event: MouseEvent) => void;
  __dropsFocusTreeWired?: boolean;
  __recordingShortcut?: boolean;
  DROPS_SHORTCUTS?: {
    DEFAULT_SHORTCUTS: { id: string; label: string; combo: string }[];
    formatShortcutEvent(e: KeyboardEvent): string;
    getShortcutCombo(id: string): string;
    matchesShortcut(e: KeyboardEvent, combo: string): boolean;
  };
}
