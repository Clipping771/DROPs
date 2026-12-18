// Lint rules that catch real bugs (undefined names, unreachable code, bad comparisons), not style.
// Run: npm run lint
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/**', 'dist/**', 'bench/tasks/**', 'bench/results/**', 'evals/tasks/**', 'evals/results/**', 'tests/fixtures/**', 'src/renderer/renderer.bundle.js'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'commonjs', globals: { ...globals.node } },
    rules: {
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true, varsIgnorePattern: '^_' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-control-regex': 'off', // ANSI and NUL handling on purpose
      'no-useless-escape': 'off',
      'no-cond-assign': ['error', 'except-parens'],
      'no-constant-condition': ['error', { checkLoops: false }],
    },
  },
  {
    // The window's scripts are classic scripts that share top-level names with each other.
    // Cross-file globals are listed explicitly so `no-undef` and `no-redeclare` catch real bugs.
    files: ['src/renderer/**/*.js', 'src/shared/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...globals.node,
        marked: 'readonly', DOMPurify: 'readonly', hljs: 'readonly', monaco: 'readonly', Terminal: 'readonly', FitAddon: 'readonly', DiffHunks: 'readonly', require: 'readonly', importScripts: 'readonly',
        // Cross-file renderer globals (app.js, boot.js, components.js, editor.js, i18n.js, icons.js, project-map.js, terminals.js, bit-panel.js, panels.js, settings-ui.js)
        $: 'readonly', $$: 'readonly', h: 'readonly', S: 'readonly', api: 'readonly', esc: 'readonly', toast: 'readonly', confirmBox: 'readonly', trapFocus: 'readonly', clickable: 'readonly', labelControls: 'readonly',
        icon: 'readonly', hydrateIcons: 'readonly', Editor: 'readonly', Panels: 'readonly', ProjectMap: 'readonly', Terminals: 'readonly', BitPanel: 'readonly', SettingsUI: 'readonly', I18n: 'readonly',
        addAttachedFile: 'readonly', addImageFile: 'readonly', allSlash: 'readonly', applyAppearance: 'readonly', applySendKey: 'readonly', applyThemeAttr: 'readonly', autosize: 'readonly', baseName: 'readonly',
        checkForUpdatesNow: 'readonly', closePop: 'readonly', compactNow: 'readonly', contextMax: 'readonly', currentOpts: 'readonly', currentView: 'readonly',
        exportSession: 'readonly', fillModelSelect: 'readonly', fmtCost: 'readonly', fmtTok: 'readonly', importSession: 'readonly', insertAtCursor: 'readonly',
        lessonsBox: 'readonly', dreamBox: 'readonly', loadCustomCommands: 'readonly', makeView: 'readonly', modelUsable: 'readonly', newSession: 'readonly', newWorktreeSession: 'readonly',
        'ensureBrowserStageOpen': 'readonly', 'onBrowserStream': 'readonly', onEvent: 'readonly', openOptsMenu: 'readonly', 'updateBrowserFrameUi': 'readonly', openSession: 'readonly', openSplitPicker: 'readonly', persistOpts: 'readonly', pickProject: 'readonly', openScratchProject: 'readonly', promptText: 'readonly',
        notifyDesktop: 'readonly', reloadModels: 'readonly', renderBrowserPane: 'readonly', renderMd: 'readonly', send: 'readonly', doSend: 'readonly', sendText: 'readonly', approveAndRunPlan: 'readonly', sendWithCtrl: 'readonly',
        beginBrowserAction: 'readonly', recordBrowserActivity: 'readonly', renderBrowserActivity: 'readonly', renderPreviewStatus: 'readonly', updatePreviewLaunchAction: 'readonly',
        focusToolCard: 'readonly', setLens: 'readonly', setMode: 'readonly', setProject: 'readonly', setSplit: 'readonly', setTheme: 'readonly', setWorking: 'readonly', stopCurrentRun: 'readonly', toolInfo: 'readonly',
        showCurrent: 'readonly', syncPills: 'readonly', taskMark: 'readonly', timeAgo: 'readonly', toggleInspector: 'readonly', toggleTheme: 'readonly',
        updateComposer: 'readonly', updateCtx: 'readonly', updateFloatIsland: 'readonly', initChatScroll: 'readonly', usableModel: 'readonly', waterOrbSVG: 'readonly', DROPsTypewriter: 'readonly',
        clearComposerDrafts: 'readonly', findInConversation: 'readonly',
      },
    },
    rules: {
      'no-undef': 'error',
      'no-redeclare': ['error', { builtinGlobals: false }],
      'no-unused-vars': 'off',
    },
  },
  {
    // These pass functions to a web page (page.evaluate), where browser names exist.
    files: ['src/main/preload.js', 'src/main/browser.js', 'tests/ui.test.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // The UI test calls the window's own functions inside the page.
    files: ['tests/ui.test.js'],
    rules: { 'no-undef': 'off' },
  },
];
