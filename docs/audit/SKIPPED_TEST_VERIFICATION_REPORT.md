# DROPs v2.4.0 — Skipped Test Verification Report

Date: 2026-11-21
Project: `drops-agent` v2.4.0
Host: Windows 10.0.26200, Node v22.12.0, interactive desktop session (explorer in session 13)
Helper: Docker Desktop engine v29.9.2, image `node:22-bookworm`

This report verifies the two tests that were previously skipped, plus the full
236-case regression suite, with raw terminal output.

## 1. Test count reconciliation (209 vs 236)

`npm test` runs only the **28 files** listed in the `package.json` `test` script.
Two more test files exist and are run by their own scripts.

| Group | Command | Files | Tests | Pass | Fail | Skip |
|---|---|---|---|---|---|---|
| Main suite | `npm test` | 28 | 209 | 207 | 0 | 2 |
| Evolution | `node --import ./tests/setup.js --test tests/evolution.test.js` | 1 | 10 | 10 | 0 | 0 |
| UI | `npm run test:ui` | 1 | 17 | 17 | 0 | 0 |
| **Total** | | **30** | **236** | **234** | **0** | **2** |

209 + 10 + 17 = **236**. `evolution.test.js` and `ui.test.js` are intentionally
not in the `npm test` script, so `npm test` alone reports 209.

## 2. The two skips (root cause)

### 2.1 `tests/desktop.test.js:96` — "computer use: real mouse and keyboard"

```js
test('computer use: real mouse and keyboard (moves the pointer; DROPS_DESKTOP_INPUT=1)',
  { skip: !WIN || process.env.DROPS_DESKTOP_INPUT !== '1', timeout: 180_000 }, ...)
```

Not a missing-hardware skip. It is an **opt-in** flag: the test moves the real
mouse pointer and sends real keystrokes, so it is off unless
`DROPS_DESKTOP_INPUT=1`, to avoid taking over the user's cursor. It needs an
interactive Windows desktop session, which this host has.

### 2.2 `tests/guards.test.js:428` — "project profile: an unreadable folder"

```js
test('project profile: an unreadable folder in the project does not crash the request',
  { skip: process.platform === 'win32' && 'needs POSIX permissions' }, ...)
```

The test does `fs.chmodSync(folder, 0o000)` and expects the folder to become
unreadable. Measured on this host: after `chmod 0o000` on Windows the folder is
**still readable** (`readable: true`, `err: null`, `reported mode: 40444`).
Windows ignores POSIX mode bits, so the test is meaningless there. Platform
limitation, not a code bug.

## 3. Raw verification output

### 3.1 desktop.test.js — real hardware input (Windows)

Command:
```
$env:DROPS_DESKTOP_INPUT='1'; node --import ./tests/setup.js --test tests/desktop.test.js
```
Raw output:
```
# Subtest: computer use: never types card numbers or keys; Windows-key and app-switching combos are blocked
ok 1 - computer use: never types card numbers or keys; Windows-key and app-switching combos are blocked
# Subtest: computer use: open an approved app, read it, click and fill by name, refuse passwords and blocked apps, ask before Delete
ok 2 - computer use: open an approved app, read it, click and fill by name, refuse passwords and blocked apps, ask before Delete
# Subtest: computer use: the user can say no to an app
ok 3 - computer use: the user can say no to an app
# Subtest: computer use: real mouse and keyboard (moves the pointer; DROPS_DESKTOP_INPUT=1)
ok 4 - computer use: real mouse and keyboard (moves the pointer; DROPS_DESKTOP_INPUT=1)
# Subtest: computer tool: asks for each app even in full auto, then reads and clicks; off in Settings means off
ok 5 - computer tool: asks for each app even in full auto, then reads and clicks; off in Settings means off
1..5
# tests 5
# pass 5
# fail 0
# skipped 0
```
Result: **5/5 pass, 0 skipped** — the previously-skipped test #4 ran for real.

### 3.2 guards.test.js POSIX test — real Linux (Docker `node:22-bookworm`)

Command:
```
docker run --rm -v "C:\Innovation\Coding Agent:/work" -w /work node:22-bookworm \
  sh -c "node --import ./tests/setup.js --test --test-name-pattern 'unreadable folder' tests/guards.test.js"
```
Raw output:
```
# Subtest: project profile: an unreadable folder in the project does not crash the request
ok 1 - project profile: an unreadable folder in the project does not crash the request
1..1
# tests 1
# pass 1
# fail 0
# skipped 0
```
Result: **1/1 pass, 0 skipped** — the previously-skipped test ran for real on POSIX.

### 3.3 evolution.test.js (10 tests)

Command:
```
node --import ./tests/setup.js --test tests/evolution.test.js
```
Raw output:
```
ok 1 - Phase 2: summarizeResults & formatScorecard compute cost/success, escalations, and unverified claims
ok 2 - Phase 3: buildExecutionLedger preserves completed, pending, blocked subtasks and decisions
ok 3 - Phase 4: LoopGuard signals escalation, safe stop, and structured recovery advice with project frames
ok 4 - Phase 5: selectOptimalModel prefers cheapest reliable model over expensive model
ok 5 - Phase 6: evaluation dashboard computes regressions and generates HTML from real JSON runs
ok 6 - Phase 7 fix: stream-stall timeout error triggers capacity fallback
ok 7 - Step 2: store.recordModelOutcome persists global & category stats and ignores auto/fake
ok 8 - Step 2: inferTaskCategory + AgentSession auto-routing uses historical stats and records outcome
ok 9 - Step 1: cli.runHeadless aborts cleanly on timeoutMs and external AbortSignal
ok 10 - Step 3: AgentSession preserves QA delegation methods after agent-qa.js extraction
# tests 10
# pass 10
# fail 0
# skipped 0
```

### 3.4 npm run test:ui (17 tests)

Command:
```
npm run test:ui
```
Raw output:
```
ok 1 - a first run with no API key opens Settings, and Escape closes it
ok 2 - the window opens with the DROPs title and the home screen
ok 3 - the sidebar is shown and Ctrl+B hides and shows it
ok 4 - the right panel opens on the Overview tab and every tab switches
ok 5 - Ctrl+K opens the command palette, filters it, and Escape closes it
ok 6 - the palette opens the Lessons window, which shows an empty list on a fresh install
ok 7 - Ctrl+, opens Settings, each section can be shown, and the Independent QA agent switch saves
ok 8 - a full chat turn with a fake model runs a tool and renders the reply in the window
ok 9 - while the agent works: Ctrl+Enter queues (Send now, Cancel), Enter tells it now; the sidebar and a live line show it working
ok 10 - a turn shows a live task list, ends with a next-step box whose button replies, and offers Retry and Fork
ok 11 - typing / lists the GitHub commands /pr and /ci
ok 12 - chapters with a table of contents, the live browser pane, and split view
ok 13 - skills show up as / commands, a scheduled task can be made, paused and deleted, and a session can be pinned
ok 14 - Ctrl+Shift+L switches between light and dark themes
ok 15 - workspace lenses (Focus/Studio/Mission), Codebase Impact Map, and @ context chips work together
ok 16 - the user data stays in the test folder, and the page logged no errors
ok 17 - in a narrow window (sidebar and Settings menu hidden), Escape still closes Settings
# tests 17
# pass 17
# fail 0
# skipped 0
```

### 3.5 default npm test — the 2 skips shown verbatim

Command:
```
npm test
```
Raw output (skip lines + totals):
```
ok 52 - computer use: real mouse and keyboard (moves the pointer; DROPS_DESKTOP_INPUT=1) # SKIP
ok 116 - project profile: an unreadable folder in the project does not crash the request # SKIP needs POSIX permissions
# tests 209
# pass 207
# fail 0
# skipped 2
```

### 3.6 npm test with the desktop flag — skips drop to 1

Command:
```
$env:DROPS_DESKTOP_INPUT='1'; npm test
```
Raw output:
```
ok 116 - project profile: an unreadable folder in the project does not crash the request # SKIP needs POSIX permissions
# tests 209
# pass 208
# fail 0
# skipped 1
```
The desktop real-input test now runs; the only remaining skip is the POSIX-only
test, verified in Linux (§3.2).

## 4. Proof the desktop test used real mouse/keyboard (not a mock)

The helper `src/main/desktop-helper.cs` drives the OS directly through Win32
`user32.dll` — there is no synthetic/mock path:

```csharp
[DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] i, int size);
...
case "click": { SetCursorPos(x, y); ... Mouse(down, 0); Mouse(up, 0); }
static void Mouse(uint flags, uint data) { ... SendInput(1, i, Marshal.SizeOf(typeof(INPUT))); }
static void TypeText(string text) { ... SendInput(2, i, Marshal.SizeOf(typeof(INPUT))); }
```

`Desktop.beforeInput()` / `afterInput()` read the live cursor via the helper's
`state` op, and the test asserts `Clicked Button "Add". The window changed.` after
moving the pointer to the button's on-screen rectangle. So the run moved the real
cursor and sent real key events. (A separate, non-skipped code path uses UI
Automation `InvokePattern` to click "without moving the mouse"; that is a
different test and is reported as `(invoke, without moving the mouse)`.)

## 5. Browser-dependent test in the bare Linux container

Running the entire `guards.test.js` inside `node:22-bookworm` gives 26 pass / 1
fail. The failure is test #17, and the error is a missing browser:

```
not ok 17 - agent: UI check refuses a "verified" claim while the browser shows a dead login button
  ... "No browser could be started (browserType.launch: Chromium distribution 'chrome'
       is not found at /opt/google/chrome/chrome). Install Chrome or Edge, or run
       `npx playwright install chromium`."
# tests 27
# pass 26
# fail 1
# skipped 0
```

This is a container limitation (the image has no Chromium), not a product bug.
The same test passes on Windows, which has a browser:

Command:
```
node --import ./tests/setup.js --test --test-name-pattern "dead login button" tests/guards.test.js
```
Raw output:
```
ok 1 - agent: UI check refuses a "verified" claim while the browser shows a dead login button
# tests 1
# pass 1
# fail 0
# skipped 0
```
`require('./src/main/browser').available()` → `true` on Windows.

**Marked unverified in that environment:** the browser-dependent tests cannot be
run inside the bare Linux container (no Chromium). They are verified on Windows
instead.

## 6. Environment limitations

- The Linux container image (`node:22-bookworm`) has **no Chromium**, so
  browser-dependent tests are unverified there and are run on Windows.
- Docker Desktop was installed but stopped; its engine was started (v29.9.2) to
  obtain a real POSIX environment.
- The desktop real-input test needs an interactive Windows session and the
  `DROPS_DESKTOP_INPUT=1` opt-in.

## 7. Remaining unverified functionality

- Among the 236 cases: none, in a suitable environment. Every case has run and
  passed at least once, including both former skips.
- In the bare Linux container only: browser-dependent tests are unverified
  (no Chromium installed); covered on Windows.

## 8. No test was changed

`git status --porcelain -- tests/` returns nothing. No test file was modified,
disabled, or weakened.

## 9. Verdict

All 236 test cases verified with reproducible evidence. Zero failures.
