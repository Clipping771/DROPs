# DROPs and Bit worktree audit

**5 December 2026.** The review started from `c84ada9` plus the local Full auto, notification, permission-menu, and Windows shell changes. The baseline was 496 of 497 CI tests passing. The failure was a session titled “run it” even though it had no substantive request. The Linux desktop baseline was 51 passing and five skipped.

## Verification results

| Check | Result |
| --- | --- |
| `npm run test:ci` under Linux/Xvfb | 501 passed, zero failed |
| Linux Electron app, desktop, and UI suites | 51 passed, zero failed, five Windows-dependent skips |
| Unpacked Linux package | Smoke boot, bundled CLI startup, and standalone Bit fixture edit passed |
| `npm run check`, lint, typecheck, and packaging configuration | Passed |
| `npm run bench -- --baseline` | All 50 deliberately broken fixtures failed their grader as expected |
| Bit Bench | 102 of 102 deterministic scenarios passed |
| Bit reliability reruns | Worker crash recovery, rollback preserving local changes, and desktop monitoring setup passed |

## Findings and fixes

| Area | Finding | Change and evidence |
| --- | --- | --- |
| Never-Again | Generated tests contained an unconditional passing assertion. Rule registration had no CLI entry point. | `--never-again` registers a rule for an explicit project-relative file. The generated Node test fails on the forbidden pattern and passes on the corrected file. The proof runner checks registered files even when the caller supplies no changed-file list. The agent reports relevant violations after edits. See [the rule implementation](../../src/main/never-again.js) and [the failing and passing fixture](../../tests/p4-p6-innovation.test.js). |
| Verification evidence | Requirements extraction and Living Contracts could follow project links outside the root. Invalid Never-Again rules disappeared from verification. | Requirement documents and contract inputs resolve within the workspace and have bounded reads. Proof reports malformed Never-Again configuration and failures to run contract checks. See [Proof Engine](../../src/main/proof-engine.js) and [Living Contracts](../../src/main/contracts.js). |
| Verification subprocesses | Proof typechecks, Node tests, and Bit host tests inherited provider credentials and unrelated Node runtime overrides. | All three use the same filtered verification environment. These commands still execute repository code with the permissions of the caller. See [the test runner](../../src/bit/test-runner.js) and [the typecheck regression](../../tests/proof-engine.test.js). |
| Bit installation | On a project with no test target, installation could prescribe `npm test` or label a build command as its test command. Copy and log setup accepted linked destinations. | Bit remains report-only until a real test command is configured. Setup preflights linked destinations before it copies files or creates state. The test fixture verifies that an external directory stays untouched. See [the installer](../../src/bit/installer.js) and [the installer test](../../tests/bit/phase4-7-e2e.test.js). |
| Packaged Bit repair | The installed app left its standalone repair CLI unconfigured. The packaged CLI also assumed Electron's API was present when launched as Node. | Persistent desktop installations pair the executable with its bundled CLI. Setup can reconnect an existing Bit project without changing its test command. A Linux package test installed Bit, migrated an old configuration, and used the standalone Node adapter to edit a disposable file through a simulated local model. See [the adapter](../../src/bit/drops-adapter.js) and [release smoke checks](../../scripts/smoke-packaged.js). |
| Sessions | Low-information requests could become permanent titles. Worktree prefixes prevented repair of legacy titles, and title search could use the older raw value. | The title resolver waits for a substantive request. Worktree titles and saved indexes use the same resolver as search. See [session titles](../../src/main/session-title.js), [the session store](../../src/main/store.js), and [the reproduced baseline failure](../../tests/perf.test.js). |
| CLI resume | The CLI constructed saved options and then ran the agent with command-line defaults. A saved read-only session could resume in Ask mode. A missing saved project silently fell back to the working directory. | Resume uses the saved model, effort and permission mode unless the operator gives an explicit override. A missing workspace requires an explicit location, and another workspace starts without the saved verification evidence. See [headless execution](../../src/cli.js) and [the resume regression](../../tests/features.test.js). |
| Headless model routing | CLI Auto could demand Ollama even when there was a configured OpenAI-compatible model. Headless runs also missed the saved custom endpoints and provider timeout policies. | Auto and Fusion use eligible compatible models. The CLI reads saved endpoint definitions and timeout policies. A loopback streaming integration test verifies the complete path with Claude, Gemini, and Ollama absent. See [headless execution](../../src/cli.js), [model routing](../../src/main/providers.js), and [the CLI tests](../../tests/features.test.js). |
| Bit verification policy | A Bit template could get past the tests gate with a positive pass count even if the runner was incomplete, cancelled, or exited unsuccessfully. Some wrapper summaries lost skips and cancellations. | The template gate requires a completed zero-exit run with no failed, skipped, or cancelled cases. The fallback parser preserves those outcomes in Node, TAP, Jest, pytest, and Rust summaries where reported. The desktop check records why a run was inconclusive. [Bit policy](../../src/bit/policy.js) · [test runner](../../src/bit/test-runner.js) |

## Subsystem coverage

- **Desktop and interaction.** The Electron checks cover workspace startup, session navigation, terminal tabs, live preview, approval overlays, chat scrolling, native notification click routing, and Bit setup. They use an isolated application profile. Windows UI automation and hardware input are environment-dependent. The agent entry point still limits computer-use automation to Windows despite partial macOS and Linux helper code. [UI suite](../../tests/ui.test.js) · [desktop suite](../../tests/desktop.test.js) · [agent entry point](../../src/main/agent.js)
- **Agent and providers.** The CI suite covers queue recovery, steering, cancellation, provider fallbacks, model catalog handling, streaming timeouts, compaction, and evidence freshness. Provider behavior in these tests typically uses scripted responses or local servers. [Provider timeouts](../../tests/provider-timeout.test.js) · [task lifecycle](../../tests/tasks.test.js) · [turn handling](../../tests/turns.test.js)
- **Project boundaries and settings.** The current code already locks session writes, settings migration, and logger writes. The audit rechecked these historical findings rather than reopening them. Project-local verification now uses the same path boundary for proof documentation and contract inputs. [Store](../../src/main/store.js) · [logger](../../src/main/logger.js)
- **Bit lifecycle.** The CI suite exercises report-only setup, verified candidates, stale policy rejection, interrupted worktree recovery, deployment health records, and the worker heartbeat. Persistent desktop installations can supply their own repair CLI. Portable installations still need a separate CLI path. [Bit instructions](../../README.md#bit-maintenance) · [Bit integration tests](../../tests/bit/phase9-full-plan.test.js)
- **Benchmarks.** The local calibration exercised all 50 built-in fixtures. Every unchanged fixture failed its check as expected. This tests the grader and fixture separation. A competitive claim would require fresh matched runs with the same tasks, model budget, and acceptance checks. [Benchmark runner](../../bench/run.js) · [comparison instructions](../../README.md#benchmark)

## Reliability assessment

- **DROPs is a capable local coding workbench.** Review, edit, run, and verify workflows have automated coverage. The historical DeepSeek V4 Flash run passed 11 of 12 tasks, including one refactor, and failed one of five bug fixes. That sample leaves large refactors, general coding success, and a claim of superiority unmeasured. A fresh comparison should report held-out acceptance, time, cost, and operator interventions across the same tasks. [Historical scorecard](../../bench/scorecard.md)
- **Bit is strongest as a supervised maintainer with a reproducible test.** Bit Bench passed 102 of 102 deterministic cases in this worktree. The packaged Linux test and crash recovery fixtures support its local operation. Production reliability still needs staging incidents, verified rollback on the deployed platform, and multi-day observation with counts for missed incidents, false positives, and repairs that required intervention. [Bit Bench](../../src/bit/bench.js) · [worker and recovery integration tests](../../tests/bit/phase9-full-plan.test.js)

## Use the Never-Again check

Create a rule file containing the project-relative path, the forbidden regular expression, a short reason, and optionally a known failing snippet. Use patterns you trust.

```json
{
  "filePath": "src/state.js",
  "pattern": "previousValue",
  "reason": "Read the current state after the refresh.",
  "failingSnippet": "return previousValue"
}
```

```sh
node src/cli.js --project /path/to/project --never-again /path/to/rule.json
node --test /path/to/project/.drops/never-again/nar-001.test.cjs
```

## Open evidence and capability gaps

- Fresh interactive Windows and macOS runs, live paid-provider behavior, and unattended multi-day Bit operation need their respective environments. The Linux results cover the workflows exercised by the listed fixtures.
- Private hosted preview links and managed remote VM workspaces require a hosting service and an access model. The reviewed product provides a local workbench.
- Automatic approval review rejected the npm advisory request because it would send dependency metadata to the external npm registry. Local lockfile and packaging validation do not establish current vulnerability status.
