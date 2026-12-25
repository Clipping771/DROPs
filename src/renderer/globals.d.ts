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
  Shell: Record<string, (...args: any[]) => any>;
  Flow: Record<string, any>;
  PluginsUI: { openPlugins(part?: string): void; fill(o: HTMLElement, part: string): () => void; PARTS: any[] };
  UI_STRINGS: typeof UI_STRINGS;
  uiText: typeof uiText;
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
