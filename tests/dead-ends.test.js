// What a visitor runs into on a plain page, found before the work is called finished.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { auditWebFiles } = require('../src/main/web-audit');

function audit(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-page-'));
  try {
    for (const [name, content] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), content); }
    return auditWebFiles(root, new Set(Object.keys(files)));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('dead links, missing pictures, buttons without a function and filler text are named', () => {
  const found = audit({ 'index.html': '<a href="about.html">About</a><a href="#menu">Menu</a><img alt="" src="img/tea.jpg"><button onclick="order()">Order</button><p>Lorem ipsum dolor</p><script>document.getElementById("cart").hidden = true;</script>' }).join('\n');
  for (const part of [/links to about\.html, which does not exist/, /links to #menu, but nothing/, /shows img\/tea\.jpg, which does not exist/, /calls order\(\), which no script/, /looks for #cart, which is not on the page/, /lorem ipsum/]) assert.match(found, part);
});

test('a page where everything leads somewhere gives nothing', () => {
  assert.deepEqual(audit({
    'index.html': `<!-- <a href="old.html">old</a> --><nav id="menu"><a href="about.html#team">About</a><a href="/about">About</a><a href="#menu">Menu</a><a href="#top">Up</a><a href="#/route">R</a><a href="#made">M</a>
      <a href="https://example.com/x.html">Out</a><a href="mailto:a@example.com">Mail</a><a href="{{ url }}.html">T</a><a href="#">Up</a></nav><img alt="" src="img/a%20b.png"><img alt="" src="data:image/png;base64,AA"><img alt="" src="\${x}.png">
      <article data-id="1"></article><article data-id="1"></article><button onclick="order(1)">Order</button><button onclick="alert('x')">x</button><button onclick="this.remove()">y</button><button onclick="window.print()">p</button>
      <script src="app.js"></script><script>list.innerHTML = '<b id="late"></b><b id="late"></b>'; document.getElementById('late'); document.getElementById('menu'); frame.contentWindow.document.getElementById('inside');</script>`,
    'about.html': '<section id="team"></section>', 'img/a b.png': 'x', 'app.js': "function order(n) {} const s = document.createElement('div'); s.id = 'made';",
  }), []);
  // A library may bring the function.
  assert.deepEqual(audit({ 'index.html': '<button onclick="gtagOrder()">x</button><script src="https://cdn.example.com/lib.js"></script>' }), []);
});

test('two elements with the same id are still named', () => {
  assert.match(audit({ 'index.html': '<p id="a"></p><p id="a"></p>' }).join(), /duplicate id="a" \(2 times\)/);
});
