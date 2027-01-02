// Lint rules that catch real bugs (undefined names, unreachable code, bad comparisons), not style.
// Run: npm run lint
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');
const js = require('@eslint/js');
const globals = require('globals');

// Every top-level name of the window's scripts (as loaded by index.html), and those they put on `window`.
const rendererGlobals = (() => {
  const dir = path.join(__dirname, 'src', 'renderer');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const names = {};
  for (const [, file] of html.matchAll(/<script defer src="((?:\.\.\/shared\/)?[\w-]+\.js)"/g)) {
    for (const node of acorn.parse(fs.readFileSync(path.join(dir, file), 'utf8'), { ecmaVersion: 'latest' }).body) {
      if (node.id) names[node.id.name] = 'readonly';
      for (const d of node.type === 'VariableDeclaration' ? node.declarations : []) if (d.id.type === 'Identifier') names[d.id.name] = node.kind === 'let' ? 'writable' : 'readonly';
      const left = node.type === 'ExpressionStatement' && node.expression.type === 'AssignmentExpression' && node.expression.left;
      if (left && left.type === 'MemberExpression' && left.object.name === 'window' && !left.computed) names[left.property.name] = 'readonly';
    }
  }
  return names;
})();

module.exports = [
  { ignores: ['node_modules/**', '.claude/worktrees/**', 'dist/**', 'bench/tasks/**', 'bench/results/**', 'evals/tasks/**', 'evals/results/**', 'tests/fixtures/**', 'src/renderer/*.bundle.js', 'src/web3d/scene3d.js'] },
  js.configs.recommended,
  { files: ['src/web3d/*.mjs', 'src/phone/phone.js'], languageOptions: { globals: globals.browser } },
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
    // Those names are read from the files, so `no-undef` also catches one that was renamed or removed.
    files: ['src/renderer/**/*.js', 'src/shared/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...globals.node,
        marked: 'readonly', temml: 'readonly', DOMPurify: 'readonly', hljs: 'readonly', monaco: 'readonly', Terminal: 'readonly', FitAddon: 'readonly', DiffHunks: 'readonly', require: 'readonly', importScripts: 'readonly',
        ...rendererGlobals,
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
    files: ['src/main/preload.js', 'src/main/browser.js', 'src/toast/*.js', 'tests/ui.test.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // The UI test calls the window's own functions inside the page.
    files: ['tests/ui.test.js'],
    rules: { 'no-undef': 'off' },
  },
];
