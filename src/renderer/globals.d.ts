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

/** What a setting may have besides its name, its meaning and its control. */
interface SettingMore { wide?: boolean; find?: string; when?: string; status?: string; cls?: string }
interface Window {
  drops: Record<string, (...args: any[]) => any>;
  DROPsUI: Record<string, (...args: any[]) => any>;
  SettingsUI: { openSettings(...args: any[]): void };
  SettingsView: {
    row(title: string, text: string, control: string, more?: SettingMore): string; flip(id: string, title: string, text?: string, more?: SettingMore): string;
    pick(id: string, title: string, text: string, opts: string[][], more?: SettingMore): string; seg(id: string, title: string, text: string, opts: string[][], more?: SettingMore): string; dots(id: string, title: string, text: string, opts: string[][], more?: SettingMore): string;
    line(id: string, title: string, opts: string[][]): string; list(id: string, title: string, opts?: string[][]): string; input(id: string, title: string, attrs?: string): string;
    field(id: string, title: string, text: string, attrs?: string, more?: SettingMore & { end?: string }): string; num(id: string, title: string, text: string, attrs: string, unit: string, more?: SettingMore): string;
    area(id: string, title: string, text: string, placeholder: string, more?: SettingMore & { mono?: boolean; rows?: number; after?: string }): string; chips(id: string, title: string, text: string, placeholder: string, more?: SettingMore): string;
    btn(id: string, text: string, cls?: string): string; does(title: string, text: string, buttons: string, more?: SettingMore): string; fold(id: string, title: string, note: string, inside: string): string; part(title: string): string;
    mount(page: any, onSection: (section: string) => void): { paint(): void; go(section: string, move?: boolean): void; reveal(el: any): void; shut(focus?: boolean): boolean; back(): boolean; stop(): void };
  };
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
