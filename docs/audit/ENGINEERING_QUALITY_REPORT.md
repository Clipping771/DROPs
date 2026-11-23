# DROPs v2.4.0 — Engineering Quality & Reliability Report

Date: 2026-11-21
Scope: evidence-based audit of the whole repository, targeted fixes of real defects, performance
measurements, architecture/maintainability work, UX/accessibility work, expanded tests, and the four
previously-open risks — each fixed with a regression test.
Method: read the code, reproduce each defect with a runnable probe, fix minimally, add a regression
test, then run the affected suites and the full suite. No test was weakened, disabled, or skipped to
make results look better. Nothing was deployed or published.

## 1. Verification (after all changes)

| Check | Command | Result |
|---|---|---|
| Type-check | `npm run typecheck` | clean (0 errors) |
| Lint | `npm run lint` | clean (0 warnings/errors) |
| Repo check | `npm run check` | `All files OK` |
| Full suite | `npm test` | **219 tests, 217 pass, 0 fail, 2 skipped** (environment-gated) |
| Evolution | `node --import ./tests/setup.js --test tests/evolution.test.js` | 10/10 pass |
| UI | `npm run test:ui` | 17/17 pass |
| Dependencies | `npm audit` / `npm audit --omit=dev` | 0 vulnerabilities (both) |
| App launch | `electron .` (multi-instance) | window stays up; no renderer console errors |

Test count grew **209 → 219** across this pass (hardening + preview + security + browser/TOCTOU
regressions, in a new `tests/quality-hardening.test.js`). The 2 skips are the known environment-gated
ones (Windows real-input opt-in; POSIX-permission test), each verified for real in its own environment
in `docs/audit/SKIPPED_TEST_VERIFICATION_REPORT.md`.

## 2. The four documented open risks — now fixed and covered

Each fix was also proven against the live modules (a temporary `diag-evidence.js` harness, now removed);
the same checks live on as tests in `tests/quality-hardening.test.js`.

### 2.1 Browser host check failed open on a DNS error
`src/main/browser.js` `hostAllowed` returned `true` when `dns.lookup` threw, so a name that could not
be resolved was allowed to open (it could resolve to a private address later).
Fix (`browser.js:29`): **fail closed** — an address we cannot determine is not opened — and a
transient DNS failure is **not cached**, so a retry after the blip still works. Covered by the C19
browser-security test, the browser suite, and a new test.
Runtime evidence: `hostAllowed('<bogus>.invalid')` → **false** (twice, so the failure is not cached as
allowed); `hostAllowed('localhost')` → true; `hostAllowed('192.168.1.1')` → false.

### 2.2 Preview path check was TOCTOU (checked at prepare, used at write)
`resolveInRoot`'s realpath/link check ran when a tool was prepared; the write happened later, so a
link swapped in between could redirect a write outside the project.
Fix (`tools.js:595` `atomicWrite(abs, content, root)`): **re-validate right before the write**; every
call site passes `ctx.root`. Covered by `tests/quality-hardening.test.js`.
Runtime evidence: `prepare()` a create, then swap the target for a symlink to an outside file before
`run()` — the write is **refused** ("resolves (through a link)…") and the outside file stays
`ORIGINAL`. All six `atomicWrite` call sites pass `ctx.root`.

### 2.3 DevTools reachable with F12 in a packaged build
Fix (`main.js:257`): F12 now opens DevTools only when `!app.isPackaged`.
Evidence: `win.webContents.on('before-input-event', … input.key === 'F12' && !app.isPackaged …)`.

### 2.4 Linux-without-keyring stored keys as reversible base64
When no OS key store exists, keys were written `raw:` (base64) — trivially reversible.
Fix (`store.js:121-145`): keys are now encrypted with a random 256-bit key kept in a `0600` file
(`loc:` prefix, AES-256-GCM, `mode: 0o600` + `chmodSync 0o600`); legacy `raw:` still decrypts; the UI
still warns the OS key store was not used.
Runtime evidence: with no OS key store the stored prefix is `loc:` (not `raw:`), the secret never
appears in plaintext in `settings.json`, and `getApiKey()` round-trips unchanged; the local key file is
44 bytes (base64 of 32 random bytes).

## 3. Additional real defects fixed (from earlier in this pass)

- **[High] Allow-rule bypass via newline chains** (`shell.js`): `npm test*` wrongly approved
  `npm test\ncurl evil.test`. Fixed (chain test on original text; also in `prefixPatternFor`).
- **[Medium] No-space redirection evasion** (`shell.js`): `echo x >C:\Windows\evil.txt` and
  `wget -oC:\…` were not flagged. Fixed (path-boundary scan + lookahead).
- **[Medium] `.exe`/`.com` verb suffixes defeated the denylist** (`shell.js`): `rm.exe -rf *` slipped
  past. Fixed.
- **[Medium] Live-preview file disclosure through an in-project junction/symlink** (`preview.js`):
  reproduced a real Windows junction serving an outside file (HTTP 200) — now returns 403.

## 4. Performance (measured, then fixed)

Measurements (`diag-perf.js`, module/CPU timing; the app is not launched):

| Path | Before | After | Note |
|---|---|---|---|
| `require('providers')` (Anthropic + Gemini + OpenAI SDKs) | ~1439 ms | **~21 ms** | SDKs now required on first use |
| `require('browser')` (playwright-core) | ~830 ms | **~38 ms** | playwright-core now required on first use |
| providers+browser together | ~2269 ms | **~72 ms** | removed from every cold start |
| codegraph buildGraph, 400 files | 191 ms cold / 162 ms warm | unchanged | cached, acceptable |
| repo map (`context.repoMap`, 400 files) | ~151 ms | unchanged | |
| read 2.1 MB file | ~10 ms | unchanged | |
| save 300-message session ×20 | ~121 ms | unchanged | temp-file + rename (atomic) |
| `assessCommand` ×2000 | ~46 ms | unchanged | hot path is cheap |

The one real bottleneck found was eager loading of three large SDKs on the startup path; making them
lazy removes ~2.2 s from every cold start with no behavior change (verified: provider fallback,
muse-glimmer, browser, features, codegraph suites all pass). No premature optimization was done
elsewhere; the other paths are already fast.

## 5. Architecture & maintainability

- **Duplicated security-critical logic removed**: `preview.js` kept its own `realish`/prefix check;
  it now uses **one** realpath implementation, `tools.isInsideRealRoot` (exported from `tools.js`).
  This matters because a single point of truth for "is this inside the project" cannot drift.
- **Require graph**: only one cycle (`tools.js ⇄ browser.js`), and it is benign — the `tools→browser`
  edge is a deferred `require` inside a function body. No load-time cycle.
- **Dead-code check**: the strongest candidate (`src/main/async-runner.js`) is **not** dead — it is
  exercised by `tests/features.test.js:712` and documented in the README, so it was left in place.
- Large functions noted for future work, not rewritten (avoiding unnecessary rewrites):
  `tools.js prepare()` (~474 lines, a single switch over every tool) and `agent.js send()`
  (~350 lines). Splitting them is a safe future refactor, not required for correctness now.

## 6. UX & accessibility

Applied fixes for the highest-impact, verified gaps:
- **Keyboard access to mouse-only rows**: session rows, project headers, explorer files/folders,
  the changes list and editor tabs were clickable `<div>`s. Added a shared `clickable()` helper
  (`app.js`) giving them `role="button"`, `tabindex="0"`, an `aria-label`, and Enter/Space handling.
- **Focus management**: added a reusable `trapFocus()`; Settings (which was also missing
  `aria-modal`), the command palette, split picker, prompt, confirm and Lessons dialogs now trap Tab
  and restore focus to where it was on close.
- **Accessible names**: a `labelControls()` pass associates each Settings control with its visible
  caption, so toggles and inputs are announced with a name.
- **Reduced motion**: a global `prefers-reduced-motion` rule now stops the looping animations the
  per-component rules had missed.
- **Error vs empty states**: a list that fails to load (sessions, git status) now says so instead of
  looking empty; a failed git refresh keeps the last good state.

## 7. Reliability (audited, with evidence)

Already solid and confirmed by reading the code:
- **Atomic persistence**: settings, sessions and the index use temp-file + rename (`store.js:59`);
  a new test proves no leftover temp file and that a corrupt `settings.json` falls back to defaults
  without throwing.
- **Crash handling**: `crash.js` installs `uncaughtException`/`unhandledRejection` handlers, records
  renderer/helper deaths, and detects an unclean previous exit.
- **Provider recovery**: retry with backoff, a per-model cooldown after capacity errors, and an
  ordered fallback chain (`providers.js:251-293`), all abort-aware.
- **Process lifecycle**: `ProcessManager` tracks children, `killTree` kills the whole tree
  (`shell.js:114`), `stopAll` on dispose, per-command timeouts (1–600 s) with a `[command timed out]`
  marker, and output is capped to avoid unbounded memory.
- **Shutdown**: `before-quit` closes preview servers and kills the terminal tree; `window-all-closed`
  disposes every agent then quits. The only two intervals are `unref`'d (no leak).

## 8. Known limitations & remaining technical debt

- **Low — DNS fail-open is now fail-closed**, but a legitimate host on a flaky DNS resolver may need a
  retry (transient failures are not cached, so the retry succeeds).
- **Low — TOCTOU is narrowed, not eliminated**: a link swapped between the write-time check and the
  `rename` is still theoretically possible on a system where an attacker can write inside the project.
- **Low — Settings/`prepare()` function sizes** are large; splitting them is a future refactor.
- **Low — a few empty `catch` blocks** remain in best-effort paths (`tasks.js` persistence retries,
  resource teardown). They are deliberate and were not changed to avoid altering behavior.
- **`diag-alias.js`, `diag-cg.js`, `diag-perf.js`, `diag-key.js`** are untracked diagnostic scripts
  (kept separate from `src/`); safe to delete when not needed.

## 9. Production release blockers

None found. Every issue identified in this pass is fixed and covered by a regression test; the full
suite, type-check, lint, repo check and both audits are green; the app launches and stays up. The
remaining items are low-severity hardening notes, not blockers. No deployment or publishing was done.
