const fs = require('fs');
const path = require('path');

const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const some = (list) => [...new Set(list)].slice(0, 4).join(', ') + (new Set(list).size > 4 ? ', …' : '');

/**
 * What a visitor would run into on a plain page: a link to a page that is not there, a picture that is missing, a button
 * whose function nobody wrote. The page loads without an error, so a look at it does not show them.
 */
function deadEnds(projectDir, file, html) {
  const issues = [], name = path.relative(projectDir, file).replace(/\\/g, '/'), dir = path.dirname(file);
  const page = html.replace(/<!--[\s\S]*?-->/g, '');
  const inline = [...page.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const srcs = [...page.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1].split(/[?#]/)[0]);
  const foreign = srcs.some((src) => /^(?:https?:)?\/\//i.test(src)); // a library may define anything
  const local = srcs.filter((src) => !/^(?:[a-z]+:|\/\/)/i.test(src)).map((src) => read(path.resolve(dir, src.replace(/^\//, ''))) ?? read(path.resolve(projectDir, src.replace(/^\//, ''))));
  const scripts = [...inline, ...local.map((x) => x || '')].join('\n');
  const tags = page.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
  // Templates of another program ("{{ url }}", "<%= x %>", "<?php") are filled in later.
  const later = (ref) => /[{}$%<>]|^\s*$/.test(ref);
  const there = (ref) => {
    let clean = ref.split(/[?#]/)[0]; try { clean = decodeURIComponent(clean); } catch { /* as it is */ }
    const bare = clean.replace(/^\//, '');
    return [path.resolve(dir, bare), path.resolve(projectDir, bare), path.resolve(projectDir, 'public', bare)].some((abs) => fs.existsSync(abs) || fs.existsSync(`${abs}.html`));
  };
  const pages = [], anchors = [], pictures = [];
  for (const m of tags.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']*)["']/gi)) {
    const ref = m[1].trim();
    if (later(ref) || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(ref)) continue;
    if (ref.startsWith('#')) {
      const id = ref.slice(1), known = new RegExp(`(?<![\\w-])(?:id|name)\\s*=\\s*["']${id.replace(/[^\w-]/g, '\\$&')}["']`);
      // "#/about" is a route of a script; an id the scripts mention may be made there.
      if (id && id !== 'top' && !id.startsWith('/') && !known.test(page) && !scripts.includes(id)) anchors.push(ref);
    } else if (/\.html?(?:[?#]|$)/i.test(ref) && !there(ref)) pages.push(ref);
  }
  for (const m of tags.matchAll(/<(?:img|source|video|audio)\b[^>]*?\ssrc\s*=\s*["']([^"']*)["']/gi)) {
    const ref = m[1].trim();
    if (!later(ref) && !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(ref) && !there(ref)) pictures.push(ref);
  }
  if (pages.length) issues.push(`${name}: links to ${some(pages)}, which ${new Set(pages).size === 1 ? 'does' : 'do'} not exist`);
  if (anchors.length) issues.push(`${name}: links to ${some(anchors)}, but nothing on the page has that id`);
  if (pictures.length) issues.push(`${name}: shows ${some(pictures)}, which ${new Set(pictures).size === 1 ? 'does' : 'do'} not exist`);
  if (!foreign && !local.includes(null)) {
    const missing = [];
    for (const m of tags.matchAll(/\son[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const call = (m[1] ?? m[2]).trim().match(/^(?:return\s+)?([A-Za-z_$][\w$]*)\s*\(/)?.[1];
      if (call && typeof globalThis[call] !== 'function' && !/^(?:alert|confirm|prompt|open|print|close|scrollTo|scrollBy|if|for|while|switch|function|submit|focus|history|requestAnimationFrame)$/.test(call) && !new RegExp(`(?<![\\w$])${call.replace(/\$/g, '\\$')}(?![\\w$])`).test(scripts)) missing.push(`${call}()`);
    }
    if (missing.length) issues.push(`${name}: a control calls ${some(missing)}, which no script of the page defines: it does nothing when used`);
    const ids = [...inline.join('\n').matchAll(/(?<![\w$.])document\.getElementById\(\s*['"]([\w-]+)['"]\s*\)/g)].map((m) => m[1]).filter((id) => !new RegExp(`(?<![\\w-])id\\s*=\\s*\\\\?["'\`]?${id}(?![\\w-])|\\.id\\s*=\\s*["'\`]${id}["'\`]|['"]id['"]\\s*,\\s*["']${id}["']`).test(page + scripts));
    if (ids.length) issues.push(`${name}: its script looks for #${some(ids).replace(/, (?!…)/g, ', #')}, which is not on the page`);
  }
  if (/\blorem ipsum\b/i.test(tags)) issues.push(`${name}: still holds "lorem ipsum" filler instead of real text`);
  return issues;
}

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
    for (const m of html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[\s\S]*?<\/\1>/gi, '').matchAll(/(?<![\w-])id\s*=\s*(['"])([^'"\s]+)\1/gi)) {
      const id = m[2];
      idCounts.set(id, (idCounts.get(id) || 0) + 1);
    }
    if (!idsByDir.has(dir)) idsByDir.set(dir, new Set());
    for (const m of html.matchAll(/(?<![\w-])id\s*=\s*(['"])([^'"\s]+)\1/gi)) idsByDir.get(dir).add(m[2]); // also those a script on the page writes
    for (const [id, count] of idCounts) {
      idsByDir.get(dir).add(id);
      if (count > 1 && files.includes(hf)) {
        issues.push(`${relHtml}: duplicate id="${id}" (${count} times)`);
      }
    }

    if (files.includes(hf)) issues.push(...deadEnds(projectDir, hf, html));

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

    // 4. Hyphenated component classes assigned in JS that are missing from sibling CSS files
    const cssFiles = fs.readdirSync(dir).filter((f) => /\.css$/i.test(f)).map((f) => path.join(dir, f));
    if (cssFiles.length) {
      const definedClasses = new Set();
      for (const cf of cssFiles) {
        try {
          const css = fs.readFileSync(cf, 'utf8');
          for (const m of css.matchAll(/\.([A-Za-z_][A-Za-z0-9_-]*)/g)) definedClasses.add(m[1]);
        } catch { /* ignore */ }
      }
      const missingClasses = new Set();
      const ignoreRe = /^(?:is-|has-|js-|no-|sr-only$|btn-|text-|bg-|flex-|grid-)/;
      for (const m of js.matchAll(/(?:\.className\s*=\s*|classList\.add\(\s*)['"`]([^'"`]+)['"`]/g)) {
        for (const cls of m[1].trim().split(/\s+/)) {
          if (!cls || cls.includes('${') || cls.endsWith('-')) continue;
          if (/^[a-z0-9_-]+$/i.test(cls) && cls.includes('-') && !ignoreRe.test(cls) && !definedClasses.has(cls)) {
            missingClasses.add(cls);
          }
        }
      }
      if (missingClasses.size) {
        issues.push(`${relJs}: uses component class(es) .${[...missingClasses].slice(0, 6).join(', .')} not defined in ${path.basename(dir)}/*.css`);
      }
    }
  }

  return issues.slice(0, 10);
}

module.exports = { auditWebFiles };
