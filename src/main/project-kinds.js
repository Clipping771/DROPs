// @ts-check
// Which project stands in a folder and how it is checked. A small model runs the command it is given; without one it
// invents one, or calls the work finished unseen.
const fs = require('fs');
const path = require('path');

const IS_WIN = process.platform === 'win32';
const read = (file) => { try { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { return null; } };
const names = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const SKIP = /^(?:\.|node_modules$|dist$|build$|out$|target$|vendor$|venv$|env$|coverage$|__pycache__$|bin$|obj$)/;
const FRAMEWORKS = ['next', 'react', 'vue', 'svelte', '@angular/core', 'electron', 'express', 'fastify', 'nestjs', 'vite', 'typescript', 'jest', 'vitest', 'mocha', 'playwright', 'tailwindcss', 'prisma'];

/** A script that can pass or fail by itself: not the placeholder of "npm init", and none that waits for changes. */
const ends = (script) => !/no test specified/i.test(script) && !/(?:^|\s)--?watch(?:All)?(?!=false)(?=\s|=|$)|\bnodemon\b/i.test(script);

function nodeProject(root, at) {
  const raw = read(path.join(root, 'package.json'));
  if (raw === null) return null;
  let pkg;
  try { pkg = JSON.parse(raw); } catch { return { text: ['- Node.js project; its package.json is not valid JSON, so npm cannot run'], verify: [] }; }
  const has = (file) => fs.existsSync(path.join(root, file));
  const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lockb') || has('bun.lock') ? 'bun' : 'npm';
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }), scripts = pkg.scripts || {}, verify = [];
  const fw = FRAMEWORKS.filter((x) => deps.includes(x));
  const text = [`- Node.js project "${pkg.name || ''}" (package manager: ${pm})${fw.length ? `; uses ${fw.join(', ')}` : ''}`];
  if (Object.keys(scripts).length) text.push(`- package.json scripts: ${Object.keys(scripts).join(', ')}`);
  const run = !at ? `${pm} run` : pm === 'yarn' ? `yarn --cwd ${at} run` : pm === 'pnpm' ? `pnpm --dir ${at} run` : pm === 'bun' ? `bun --cwd ${at} run` : `npm --prefix ${at} run`;
  for (const name of ['typecheck', 'lint', 'test', 'build']) if (typeof scripts[name] === 'string' && ends(scripts[name])) verify.push(`${run} ${name}`);
  if (scripts.test && !ends(scripts.test)) text.push(/no test specified/i.test(scripts.test) ? '- The "test" script is only the placeholder of npm init: it always fails and says nothing about the code' : '- The "test" script waits for changes and never ends: run the test program once without watching');
  if (!at && !scripts.test) {
    // Tests for Node's own runner without a script that starts them.
    const tests = ['', 'test', 'tests'].flatMap((d) => names(path.join(root, d)).filter((e) => e.isFile() && /\.test\.[cm]?js$/.test(e.name)).map((e) => path.join(root, d, e.name))).slice(0, 5);
    if (tests.some((file) => /['"]node:test['"]/.test(read(file) || ''))) verify.push('node --test');
  }
  if (!at && !scripts.typecheck && deps.includes('typescript') && has('tsconfig.json')) verify.push('npx tsc --noEmit');
  return { text, verify, workspaces: !!pkg.workspaces || has('pnpm-workspace.yaml') };
}

/** Everything that is not Node.js. `at` is the folder below the project root, '' for the root itself. */
function otherProjects(root, at) {
  const entries = names(root), files = new Set(entries.filter((e) => e.isFile()).map((e) => e.name)), dirs = new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name));
  const has = (...some) => some.some((name) => files.has(name)), text = [], verify = [];
  // Commands that take no folder are only given for the root.
  const say = (line, ...commands) => { text.push(line); if (!at) verify.push(...commands); };
  if (has('pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile') || [...files].some((f) => /^(?:test_.+|.+_test|main|app|manage)\.py$/.test(f))) {
    text.push(`- Python project${has('pyproject.toml') ? ' (pyproject.toml)' : ''}`);
    const testDir = ['tests', 'test'].find((d) => dirs.has(d)), testFile = (dir) => names(dir).filter((e) => e.isFile() && /^(?:test_.+|.+_test)\.py$/.test(e.name)).map((e) => path.join(dir, e.name));
    const tests = [...testFile(root), ...(testDir ? testFile(path.join(root, testDir)) : [])].slice(0, 5).map((f) => read(f) || '');
    const needs = ['pyproject.toml', 'requirements.txt', 'requirements-dev.txt', 'setup.py', 'Pipfile'].map((f) => read(path.join(root, f)) || '').join('\n');
    // unittest comes with Python; pytest may not be installed, but it runs both kinds.
    const plain = tests.length > 0 && tests.every((t) => /\bunittest\b/.test(t)) && !/pytest/.test(needs + tests.join('\n')) && !has('pytest.ini', 'conftest.py');
    if (has('manage.py') && !/pytest/.test(needs)) verify.push(`python ${at ? `${at}/` : ''}manage.py test`);
    else if (plain && (!at || testDir)) verify.push(`python -m unittest discover${testDir ? ` -s ${at ? `${at}/` : ''}${testDir}` : ''}`);
    else if (tests.length || testDir || has('pytest.ini')) verify.push(`python -m pytest -q${at ? ` ${at}` : ''}`);
  }
  if (has('Cargo.toml')) { text.push('- Rust project (Cargo)'); const where = at ? ` --manifest-path ${at}/Cargo.toml` : ''; verify.push(`cargo check${where}`, `cargo test${where}`); }
  if (has('go.mod')) { text.push('- Go module'); const go = at ? `go -C ${at}` : 'go'; verify.push(`${go} build ./...`, `${go} test ./...`); }
  if (has('composer.json')) {
    const composer = read(path.join(root, 'composer.json')) || '', bin = IS_WIN ? '.\\vendor\\bin\\' : './vendor/bin/';
    let scripts = {}; try { scripts = JSON.parse(composer).scripts || {}; } catch { /* the line below still helps */ }
    say('- PHP project (Composer)', ...(files.has('artisan') ? ['php artisan test'] : scripts.test ? ['composer test'] : /pestphp\/pest"/.test(composer) ? [`${bin}pest`] : /phpunit/.test(composer) ? [`${bin}phpunit`] : []));
  }
  if (has('pom.xml')) { const mvn = has('mvnw.cmd') && IS_WIN ? '.\\mvnw.cmd' : has('mvnw') && !IS_WIN ? './mvnw' : 'mvn'; text.push('- Java project (Maven)'); verify.push(at ? `mvn -f ${at}/pom.xml test` : `${mvn} test`); }
  if (has('build.gradle', 'build.gradle.kts')) say(`- ${/com\.android\.|kotlin/.test((read(path.join(root, 'build.gradle')) || '') + (read(path.join(root, 'build.gradle.kts')) || '')) ? 'Kotlin or Android' : 'Java'} project (Gradle)`, `${has('gradlew.bat') && IS_WIN ? '.\\gradlew.bat' : has('gradlew') && !IS_WIN ? './gradlew' : 'gradle'} test`);
  if (has('deno.json', 'deno.jsonc')) say('- Deno project', 'deno test');
  if (has('Gemfile')) say('- Ruby project (Bundler)', ...(dirs.has('spec') ? ['bundle exec rspec'] : has('Rakefile') && dirs.has('test') ? ['bundle exec rake test'] : []));
  if (has('pubspec.yaml')) { const flutter = /^\s+sdk:\s*flutter\b/m.test(read(path.join(root, 'pubspec.yaml')) || '') ? 'flutter' : 'dart'; say(`- ${flutter === 'flutter' ? 'Flutter' : 'Dart'} project`, `${flutter} analyze`, ...(dirs.has('test') ? [`${flutter} test`] : [])); }
  if (has('mix.exs')) say('- Elixir project (Mix)', 'mix test');
  if (has('Package.swift')) say('- Swift package', 'swift build', ...(dirs.has('Tests') ? ['swift test'] : []));
  if (has('CMakeLists.txt')) say('- C or C++ project (CMake)', 'cmake -S . -B build', 'cmake --build build');
  return { text, verify };
}

/**
 * The projects of a folder: its own, and where that has no check, those one level below ("frontend", "backend", "packages/a").
 * @returns {{ lines: string[], verify: string[] }}
 */
function findProjects(root) {
  const node = nodeProject(root, ''), other = otherProjects(root, '');
  const lines = [...(node?.text || []), ...other.text], verify = [...(node?.verify || []), ...other.verify];
  if (verify.length) return { lines, verify };
  const below = (dir) => names(path.join(root, dir)).filter((e) => e.isDirectory() && !SKIP.test(e.name) && /^[\w.@-]+$/.test(e.name)).map((e) => (dir ? `${dir}/${e.name}` : e.name)).slice(0, 40);
  const folders = below('').flatMap((dir) => [dir, ...(/^(?:packages|apps|services|libs|modules)$/.test(dir) ? below(dir) : [])]);
  let found = 0;
  for (const at of folders) {
    if (found >= 4) break;
    const dir = path.join(root, at), sub = nodeProject(dir, at), more = otherProjects(dir, at);
    // Loose Python files in a subfolder make no project of their own.
    if (!sub && !more.text.length) continue;
    const kind = [...(sub ? [sub.text[0]] : []), ...more.text].map((line) => line.replace(/^- /, '')).join(', ');
    lines.push(`- In \`${at}\`: ${kind}`);
    verify.push(...(sub?.verify || []).filter((v) => / (?:test|build|typecheck)$/.test(v)), ...more.verify);
    found++;
  }
  return { lines, verify: verify.slice(0, 6) };
}

module.exports = { findProjects };
