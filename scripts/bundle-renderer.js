// Build classic-script bundles in the exact order of the development HTML.
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');

const sourceDir = path.join(__dirname, '..', 'src', 'renderer');

function compactJavaScript(source) {
  const tokens = acorn.tokenizer(source, { ecmaVersion: 'latest' });
  const code = [];
  let end = 0;
  for (const token of tokens) {
    if (token.start > end) {
      // Retain line terminators for automatic semicolon insertion and keep token boundaries.
      code.push(/[\r\n\u2028\u2029]/.test(source.slice(end, token.start)) ? '\n' : ' ');
    }
    code.push(source.slice(token.start, token.end));
    end = token.end;
  }
  return code.join('');
}

function bundleRenderer() {
  let html = fs.readFileSync(path.join(sourceDir, 'index.html'), 'utf8');
  const scripts = [];
  const styles = [];
  const scriptTag = /<script defer src="((?:\.\.\/shared\/)?[\w-]+\.js)"><\/script>/g;
  const styleTag = /<link rel="stylesheet" href="([\w-]+\.css)" \/>/g;
  const collect = (tag, files, replacement) => html.replace(tag, (_tag, file) => {
    files.push(file);
    return files.length === 1 ? replacement : '';
  });
  html = collect(scriptTag, scripts, '<script defer src="renderer.bundle.js"></script>');
  html = collect(styleTag, styles, '<link rel="stylesheet" href="renderer.bundle.css" />');
  if (scripts.at(-1) !== 'boot.js' || !styles.length) throw new Error('The renderer entry points were not found in index.html');

  const read = (file) => fs.readFileSync(path.join(sourceDir, file), 'utf8');
  const js = scripts.map((file) => `/* ${file} */\n${compactJavaScript(read(file))}\n`).join('\n;\n');
  // The app loads the diagram library only when a reply holds a diagram.
  fs.copyFileSync(path.join(__dirname, '..', 'node_modules', 'mermaid', 'dist', 'mermaid.min.js'), path.join(sourceDir, 'mermaid.bundle.js'));
  // Reject syntax errors and cross-file declaration conflicts during packaging.
  new (require('node:vm').Script)(js, { filename: 'renderer.bundle.js' });
  for (const [file, contents] of [
    ['renderer.bundle.js', js],
    ['renderer.bundle.css', styles.map(read).join('\n')],
    ['index.bundle.html', html],
  ]) fs.writeFileSync(path.join(sourceDir, file), contents);
}

if (require.main === module) bundleRenderer();
module.exports = bundleRenderer;
