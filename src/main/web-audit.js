const fs = require('fs');
const path = require('path');

/**
 * Audits edited static web files (.html/.js) for broken local asset links,
 * duplicate HTML element IDs, and JS DOM ID lookups missing from sibling HTML.
 * Returns a short list of actionable issue strings (empty when clean).
 */
function auditWebFiles(projectDir, editedFiles) {
  if (!projectDir || !editedFiles || !editedFiles.size) return [];
  const files = [...editedFiles].map((f) => path.resolve(projectDir, f));
  const htmlFiles = files.filter((f) => /\.html?$/i.test(f) && fs.existsSync(f));
  const jsFiles = files.filter((f) => /\.(m?js)$/i.test(f) && !/\.test\.m?js$/i.test(f) && fs.existsSync(f));

  // Include sibling index.html when only .js/.css was edited in a static web folder.
  const htmlSet = new Set(htmlFiles);
  for (const jf of jsFiles) {
    const sib = path.join(path.dirname(jf), 'index.html');
    if (fs.existsSync(sib)) htmlSet.add(sib);
  }
  if (!htmlSet.size) return [];

  const issues = [];
  const idsByDir = new Map();

  for (const hf of htmlSet) {
    let html = '';
    try { html = fs.readFileSync(hf, 'utf8'); } catch { continue; }
    const dir = path.dirname(hf);
    const relHtml = path.relative(projectDir, hf).replace(/\\/g, '/');
    const idCounts = new Map();

    // 1. Duplicate id="..." in HTML
    for (const m of html.matchAll(/\bid\s*=\s*(['"])([^'"\s]+)\1/gi)) {
      const id = m[2];
      idCounts.set(id, (idCounts.get(id) || 0) + 1);
    }
    if (!idsByDir.has(dir)) idsByDir.set(dir, new Set());
    for (const [id, count] of idCounts) {
      idsByDir.get(dir).add(id);
      if (count > 1 && files.includes(hf)) {
        issues.push(`${relHtml}: duplicate id="${id}" (${count} times)`);
      }
    }

    // 2. Missing local <script src> / <link rel="stylesheet" href>
    if (files.includes(hf)) {
      const refRe = /<(?:script\b[^>]*\bsrc|link\b[^>]*\bhref)\s*=\s*(['"])([^'"]+)\1/gi;
      for (const m of html.matchAll(refRe)) {
        const ref = m[2].split(/[?#]/)[0].trim();
        if (!ref || /^(https?:|data:|blob:|mailto:|#|\/\/)/i.test(ref)) continue;
        if (m[0].toLowerCase().startsWith('<link') && !/rel\s*=\s*(['"]?)stylesheet\1/i.test(m[0])) continue;
        const target = path.resolve(dir, ref.replace(/^\//, ''));
        if (!fs.existsSync(target) && !fs.existsSync(path.resolve(projectDir, ref.replace(/^\//, '')))) {
          issues.push(`${relHtml}: referenced asset "${ref}" does not exist on disk`);
        }
      }
    }
  }

  // 3. JS #id lookups missing from sibling HTML (and not dynamically assigned in the JS file)
  for (const jf of jsFiles) {
    const dir = path.dirname(jf);
    const knownIds = idsByDir.get(dir);
    if (!knownIds || !knownIds.size) continue;
    let js = '';
    try { js = fs.readFileSync(jf, 'utf8'); } catch { continue; }
    const relJs = path.relative(projectDir, jf).replace(/\\/g, '/');
    const dynamicIds = new Set();
    for (const m of js.matchAll(/(?:\.id\s*=\s*|setAttribute\(\s*['"]id['"]\s*,\s*)['"]([A-Za-z0-9_-]+)['"]/g)) {
      dynamicIds.add(m[1]);
    }
    const missing = new Set();
    for (const m of js.matchAll(/(?:getElementById\(\s*['"]([A-Za-z0-9_-]+)['"]\s*\)|querySelector(?:All)?\(\s*['"]#([A-Za-z0-9_-]+)['"]\s*\))/g)) {
      const id = m[1] || m[2];
      if (id && !knownIds.has(id) && !dynamicIds.has(id)) missing.add(id);
    }
    if (missing.size) {
      issues.push(`${relJs}: references #${[...missing].slice(0, 6).join(', #')} which ${missing.size === 1 ? 'is' : 'are'} missing from ${path.basename(dir)}/index.html`);
    }
  }

  return issues.slice(0, 10);
}

module.exports = { auditWebFiles };
