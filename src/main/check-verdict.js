// @ts-check
// What a check command really proved. One shell line often holds several commands ("npm run test; echo $LASTEXITCODE;
// git status"), and its exit code belongs to the last one only: failing tests can end with 0, passing tests with 1.
// So the test runner's own summary decides where there is one, and a failure is settled by a later pass of the same
// check, whatever stood around it on the line.

const plain = (text) => String(text || '').replace(/\u001b\[[0-9;]*m/g, '');

const num = (text, re) => Number(text.match(re)?.[1] || 0);
/** The summary lines of runners outside the JavaScript world. Each one reads only its own wording. */
const OTHER_RUNNERS = [
  (t, add) => { for (const m of t.matchAll(/^test result: \w+\. (\d+) passed; (\d+) failed;/gm)) add(m[1], m[2]); }, // cargo
  (t, add) => { for (const m of t.matchAll(/^(?:=+ )?((?:\d+ (?:passed|failed|errors?|skipped|warnings?|xfailed|xpassed|deselected)(?:, )?)+) in [\d.]+s/gm)) add(num(m[1], /(\d+) passed/), num(m[1], /(\d+) failed/) + num(m[1], /(\d+) errors?/)); }, // pytest -q
  (t, add) => { // unittest
    const all = t.match(/^Ran (\d+) tests? in [\d.]+s\s+(OK|FAILED)\b(.*)$/m);
    if (!all) return;
    const bad = num(all[3], /failures=(\d+)/) + num(all[3], /errors=(\d+)/);
    add(Number(all[1]) - bad - num(all[3], /skipped=(\d+)/), all[2] === 'FAILED' ? Math.max(1, bad) : 0);
  },
  (t, add) => { for (const m of t.matchAll(/^\s*(?:Passed|Failed)!\s+- Failed:\s*(\d+), Passed:\s*(\d+)/gm)) add(m[2], m[1]); }, // dotnet
  (t, add) => { const m = t.match(/^\s*(\d+) pass\s*\n\s*(\d+) fail\s*$/m); if (m) add(m[1], m[2]); }, // bun
  (t, add) => { const m = t.match(/^(?:ok|FAILED) \| (\d+) passed(?: \([^)]*\))? \| (\d+) failed/m); if (m) add(m[1], m[2]); }, // deno
  (t, add) => { const m = t.match(/^(\d+) examples?, (\d+) failures?/m); if (m) add(m[1] - m[2], m[2]); }, // rspec
  (t, add) => { // phpunit
    const good = t.match(/^OK \((\d+) tests?, \d+ assertions?\)/m), all = t.match(/^Tests: (\d+), Assertions: \d+(.*)$/m);
    if (good) add(good[1], 0);
    else if (all) { const bad = num(all[2], /Failures: (\d+)/) + num(all[2], /Errors: (\d+)/); add(all[1] - bad - num(all[2], /Skipped: (\d+)/), bad); }
  },
  (t, add) => { // Maven prints a line for each class and one for all, the last
    const m = [...t.matchAll(/Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)/g)].at(-1);
    if (m) add(m[1] - m[2] - m[3] - m[4], Number(m[2]) + Number(m[3]));
  },
  (t, add) => { // go: one line for each package, no totals without -v
    const bad = (t.match(/^--- FAIL: /gm) || []).length || (t.match(/^FAIL\t\S+/gm) || []).length, good = (t.match(/^ok\s+\S+\s+(?:[\d.]+s|\(cached\))/gm) || []).length;
    if (bad || good) add(good, bad);
  },
];

/** Passed and failed tests as the common runners report them (all summaries of the output added up), or null. */
function testCounts(output) {
  const text = plain(output);
  let pass = 0, fail = 0, seen = false;
  const add = (p, f) => { seen = true; pass += Number(p || 0); fail += Number(f || 0); };
  for (const m of text.matchAll(/^[#ℹ]\s*(pass|fail)\s+(\d+)\s*$/gm)) add(m[1] === 'pass' ? m[2] : 0, m[1] === 'fail' ? m[2] : 0); // node --test
  for (const m of text.matchAll(/^\s*Tests:?\s+((?:\d+ \w+(?:\s*[,|]\s*)?)+)/gm)) add(m[1].match(/(\d+) passed/)?.[1], m[1].match(/(\d+) failed/)?.[1]); // jest, vitest
  if (!seen) for (const m of text.matchAll(/^=+ (.*\b\d+ (?:passed|failed)\b.*) in [\d.]+/gm)) add(m[1].match(/(\d+) passed/)?.[1], m[1].match(/(\d+) failed/)?.[1]); // pytest
  if (!seen) { const p = text.match(/^\s*(\d+) passing\b/m), f = text.match(/^\s*(\d+) failing\b/m); if (p || f) add(p?.[1], f?.[1]); } // mocha
  if (!seen) for (const read of OTHER_RUNNERS) { read(text, add); if (seen) break; }
  return seen ? { pass, fail } : null;
}

const TEST_RUNNER = /\b(?:npm|pnpm|yarn|bun)\s+(?:--(?:prefix|dir|cwd)[\s=]\S+\s+)?(?:run\s+)?(?:test|t)\b(?!:)|\bnode\s+(?:-\S+\s+)*--test\b|\b(?:vitest|jest|mocha|pytest)\b|\b(?:cargo|go|dotnet|deno)\s+test\b|\b(?:rspec|phpunit)\b|\bmvnw?(?:\.cmd)?(?:\s+-f\s+\S+|\s+-\S+)*\s+(?:test|verify)\b|\b(?:composer|flutter|dart|mix|swift|gradlew?(?:\.bat)?)\s+test\b|-m\s+(?:pytest|unittest)\b/i;
const NAMED_TEST = /[\w./\\*-]*(?:test|spec)[\w./\\*-]*\.(?:[cm]?[jt]sx?|py|rb|go)\b/gi;

// Commands that only look at something or tidy up: when one of these fails behind the tests, the tests still passed.
// Anything else (a script, a deploy, "exit 1") may mean the failure, so it counts.
const LOOKS_ONLY = /^(?:git\s+(?:status|diff|log|show|ls-files|ls-tree|rev-parse|branch)|echo|write-(?:host|output)|findstr|grep|rg|select-string|ls|dir|cat|type|head|tail|get-(?:content|childitem|item|filehash|location)|test-path|rm|del|remove-item)\b/i;

/** The commands of one shell line without quotes being split: [{ text, chained }], chained when "&&" follows. */
function commandParts(command) {
  const out = []; let quote = '', text = '';
  const end = (chained) => { if (text.trim()) out.push({ text: text.trim(), chained }); text = ''; };
  const s = String(command || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === quote) quote = ''; text += c; continue; }
    if (c === '"' || c === "'") { quote = c; text += c; continue; }
    if (c === ';' || c === '\n') { end(false); continue; }
    if ((c === '&' || c === '|') && s[i + 1] === c) { end(c === '&'); i++; continue; }
    text += c;
  }
  end(false);
  return out;
}

const tidy = (part) => part.replace(/\s+\d?>(?:&\d|\s*\S+)/g, '').split(/\s\|\s/)[0].replace(/\\/g, '/').replace(/\s+/g, ' ').trim().toLowerCase()
  .replace(/^(npm|pnpm|yarn|bun) (?:run )?(?:test|t)\b/, '$1 run test');

const PROGRAM = /^(?:node|npm|npx|pnpm|yarn|bun|deno|python3?|py|pytest|cargo|go|dotnet|php|ruby|tsc|tsx|vitest|jest)(?:\.cmd|\.exe)?\s/i;
const SHOWS_CODE = /^(?:echo|write-(?:host|output)|\$LASTEXITCODE\b)/i;
const STEP_CODE = /^\[step (\d+): exit code (-?\d+)\]\s*$/gm;

/**
 * "node check.js; npm test" in PowerShell: only the last exit code comes back, so nobody knows whether the first part passed.
 * Each program in the middle of a plain line prints its own code. Lines with anything unusual stay as they are.
 * The same in bash, where a pipe or "&" inside a part would show the code of something else.
 * @returns {{ command: string, steps: string[] }}
 */
function withStepCodes(command, kind = 'powershell') {
  const bash = kind === 'bash';
  const same = { command, steps: [] }, s = String(command || '');
  if (/[\n\r`#]|\$\?|@['"({]|<<|--%/.test(s) || (bash && /\\;|;;|(?:^|;)\s*(?:for|while|until|if|case|do|then|else|elif|done|fi|function|set|trap|exec)\b/.test(s))) return same;
  const parts = []; let quote = '', depth = 0, from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === quote) quote = ''; else if (c === '\\' && s[i + 1] === quote) return same; continue; }
    if (c === '"' || c === "'") quote = c;
    else if ('({['.includes(c)) depth++;
    else if (')}]'.includes(c)) depth--;
    else if (c === ';' && depth === 0) { parts.push(s.slice(from, i)); from = i + 1; }
  }
  if (quote || depth) return same;
  parts.push(s.slice(from));
  const steps = [];
  const out = parts.map((p, i) => {
    if (i === parts.length - 1 || !PROGRAM.test(p.trim()) || (bash ? /[&|]/ : /&&|\|\|/).test(p) || (!bash && SHOWS_CODE.test(parts[i + 1].trim()))) return p;
    steps.push(p.trim());
    if (bash) return `${p}; printf '\\n[step ${steps.length}: exit code %s]\\n' "$?"`;
    // Set back first: a program that is not there leaves the old code behind.
    return ` $global:LASTEXITCODE=$null;${p}; Write-Host ('[step ${steps.length}: exit code ' + $LASTEXITCODE + ']')`;
  });
  return steps.length ? { command: out.join(';').trim(), steps } : same;
}

/** The codes those steps printed: [{ text, code }] */
const stepCodes = (steps, output) => [...plain(output).matchAll(STEP_CODE)].map((m) => ({ text: steps[Number(m[1]) - 1], code: Number(m[2]) })).filter((x) => x.text);

/** The exit codes a line printed itself ("npm test; echo exit:$LASTEXITCODE"): part index -> code of the part before it. */
function printedCodes(parts, output) {
  const text = plain(output), out = new Map(); let from = 0;
  parts.forEach((p, i) => {
    const m = i > 0 && /^(?:(?:echo|write-(?:host|output))\s+(.*)|(\$LASTEXITCODE))$/i.exec(p.text);
    const said = m ? m[1] || m[2] : '';
    if (!/\$(?:LASTEXITCODE|\?)/i.test(said)) return;
    const shown = said.replace(/["']/g, '').replace(/\$\(?(?:LASTEXITCODE|\?)\)?/i, '\u0000');
    const re = new RegExp(`^${shown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+').replace('\u0000', '(-?\\d+)').split('$')[0]}${/\u0000$/.test(shown.trim()) ? '\\s*$' : '(?!\\d)'}`, 'm');
    const hit = re.exec(text.slice(from));
    if (hit) { from += hit.index + hit[0].length; out.set(i - 1, Number(hit[1])); }
  });
  return out;
}

const OWN_PROGRAM = /^(?:node|deno run|bun|tsx|python3?|py|php|ruby)(?:\.exe)?\s+([\w./\\:$-]+\.(?:[cm]?[jt]s|py|php|rb))\s+\S/i;
const CHECK_SCRIPT = /check|test|verif|spec|assert|probe|debug|valid|smoke|tmp/i;
const CRASH = /^\s+at .*:\d+:\d+\)?\s*$|\b(?:Assertion|Type|Reference|Syntax|Range)Error\b|Cannot find module|Traceback \(|\bFAIL(?:ED|URE)?\b|^not ok|[✖✗]/m;
/**
 * "node cli.js remove 99" ends with 1 and "No note 99": the program refused that input in its own words. Whether that was
 * wanted only the model knows. It counted as a failed check: right work was sent back again and again and got a warning.
 */
function refusedInput(part, output) {
  const m = OWN_PROGRAM.exec(part);
  if (!m || CHECK_SCRIPT.test(m[1].split(/[\\/]/).pop() || '') || CRASH.test(plain(output)) || /^\[command (?:stopped|timed out)/m.test(plain(output))) return false;
  return plain(output).split('\n').some((l) => /\p{L}{2}/u.test(l) && !/^\s*(?:[#ℹ✔]|ok \d|\[step |>|TAP |duration_ms|type:)|(?:exit|code)\w*\W*\d+\s*$/iu.test(l));
}

// In PowerShell a cmdlet at the end of a pipe keeps the exit code of the program before it; another program replaces it.
const PROGRAM_AT_END = /^(?:findstr|more|e?grep|rg|tail|head|sed|awk|node|python3?|py)(?:\.(?:exe|com))?(?=\s|$)/i;

/**
 * Whether the exit code of this part can belong to another command than the check in it: cmd /c "npm test & exit 0",
 * bash -c "npm test; true", { npm test; echo x }. In a Unix shell a pipe also ends with the code of its last command.
 * @param {string} part @param {(part: string) => boolean} runs @param {boolean} pipesHide
 */
function hidesCode(part, runs, pipesHide) {
  const inner = /^(?:cmd|bash|sh|zsh|powershell|pwsh)(?:\.exe)?\s[^"']*(["'])([\s\S]*)\1\s*$/i.exec(part)?.[2];
  if (inner !== undefined) {
    const own = pipesHide || /^(?:bash|sh|zsh)/i.test(part);
    // A single "&" also separates commands inside cmd.
    const list = commandParts(inner.replace(/([^&>])&(?![&\d])/g, '$1;'));
    return list.some((p, i) => runs(p.text) && (hidesCode(p.text, runs, own) || !list.slice(i, -1).every((x) => x.chained)));
  }
  const pipe = part.replace(/"[^"]*"|'[^']*'/g, '""').split('|');
  const end = (pipe.at(-1) || '').trim();
  return pipe.length > 1 && (pipesHide || PROGRAM_AT_END.test(end)) && !runs(end);
}

/**
 * The verdict on a finished check command.
 * @param {{ command: string, output: string, isError: boolean, empty?: boolean, steps?: { text: string, code: number }[], pipesHide?: boolean, isCheck: (part: string) => boolean }} run
 *   empty: the test command of the line found no tests at all: it says nothing, the other checks of the line do
 *   pipesHide: the line ran in a Unix shell, where "npm test | tail" ends with the exit code of tail
 * @returns {{ passed: boolean, counts: { pass: number, fail: number } | null, checks: string[], hiddenFail: boolean, shown?: string, unknown?: string, known?: boolean }}
 *   known: every failing test of the line failed before this request too (old-failure.js)
 *   unknown: the line ended well, but nobody saw how this check in it ended: neither passed nor failed
 *   shown: a program refused an input and nothing else was proven: neither passed nor failed
 *   checks: the parts of the line that are proven to have passed (or, for a failure, that must pass again)
 */
function verdict({ command, output, isError, isCheck, empty = false, steps = [], pipesHide = false }) {
  const counts = testCounts(output);
  const parts = commandParts(command), codes = printedCodes(parts, output);
  const checks = parts.map((p, i) => ({ ...p, last: i === parts.length - 1, runner: TEST_RUNNER.test(p.text), asked: codes.get(i), code: codes.get(i) ?? steps.find((x) => x.text === p.text)?.code,
    chainedToEnd: parts.slice(i, -1).every((x) => x.chained) })).filter((p) => p.runner || isCheck(p.text));
  if (empty) {
    const others = checks.filter((p) => !p.runner);
    const fine = !isError && others.length > 0 && others.every((p) => p.code === 0 || p.chainedToEnd);
    return { passed: fine, counts, checks: [...new Set((fine ? others : checks).map((p) => tidy(p.text)))], hiddenFail: others.some((p) => p.code) && !isError };
  }
  const testsFine = !!counts && counts.fail === 0 && counts.pass > 0;
  const testsFail = !!counts && counts.fail > 0 && checks.some((p) => p.runner);
  // A code the model asked to see counts. One that DROPs added may be meant ("node cli.js remove 99" shows the error for an
  // unknown id): the model sees it, that part is not proven, but it does not undo tests that passed.
  const refused = checks.filter((p) => !p.runner && (p.code || (isError && p.last)) && refusedInput(p.text, output));
  const codeFail = checks.some((p) => !refused.includes(p) && (p.asked || (p.code && !testsFine)));
  const endRefused = isError && refused.some((p) => p.last);
  const silent = checks.some((p) => p.runner && !counts && p.code !== 0); // a test run that gave no result is no small thing
  if (refused.length && !silent && !testsFine && !testsFail && !codeFail && (!isError || endRefused)) return { passed: false, counts, checks: [], hiddenFail: false, shown: tidy(refused[0].text) };
  const fine = (p) => (p.runner && counts ? testsFine : p.code === 0);
  // The checks are fine and a part behind them that only looks or tidies up failed (git show, findstr, del).
  const behind = parts.slice(parts.map((p) => TEST_RUNNER.test(p.text) || isCheck(p.text)).lastIndexOf(true) + 1);
  const otherFailed = isError && checks.length > 0 && checks.every(fine) && behind.length > 0 && behind.every((p) => LOOKS_ONLY.test(p.text));
  const passed = !testsFail && !codeFail && (!isError || otherFailed || (endRefused && testsFine));
  // A check in the middle of a line, with neither "&&" behind it nor a test summary, proved nothing by itself.
  const bad = checks.filter((p) => !fine(p)); // what is known to be fine need not pass again
  const seen = (p) => (p.runner && counts) || p.code !== undefined || (p.chainedToEnd && !hidesCode(p.text, (x) => TEST_RUNNER.test(x) || isCheck(x), pipesHide));
  const proven = checks.filter((p) => seen(p) && ((p.runner && counts) || !p.code));
  // A test run whose result nobody saw is not covered by a lint that passed beside it.
  const unseen = passed && checks.find((p) => !seen(p) && (p.runner || !proven.length));
  if (unseen) return { passed: false, counts, checks: [], hiddenFail: false, unknown: tidy(unseen.text) };
  return { passed, counts, checks: [...new Set((passed ? proven : bad.length ? bad : checks).map((p) => tidy(p.text)))], hiddenFail: (testsFail || codeFail) && !isError };
}

/** Whether everything a failed check asked for has passed since: the same parts, or a whole test run for a single test file. */
function settledBy(failed, passed) {
  if (!failed?.length || !passed?.length) return false;
  const whole = passed.some((p) => TEST_RUNNER.test(p) && !(p.match(NAMED_TEST) || []).length && !/\s-(?:t|k|g)\b|--(?:grep|filter|test-name-pattern)/.test(p));
  return failed.every((f) => passed.includes(f) || (whole && TEST_RUNNER.test(f)));
}

module.exports = { TEST_RUNNER, withStepCodes, stepCodes, testCounts, commandParts, verdict, settledBy };
