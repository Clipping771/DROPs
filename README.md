# DROPs — autonomous coding agent

A desktop coding agent that plans, edits, runs and verifies code in your projects. It works with **Claude**, **Gemini** and **local models (Ollama)**, has a headless CLI for CI, and connects to tools via **MCP**.

```bash
npm install
npm start                # desktop app from source
npm test                 # offline test suite (guards, MCP, security, worktrees, CLI, type-checks)
npm run dist             # Windows installer + zip   (dist:mac / dist:linux on those systems)
node src/cli.js --help   # headless agent for scripts and CI
npm run bench -- --model auto   # benchmark (needs an API key with quota)
```

The CLI defaults to Ask mode. Actions requiring approval prompt in an interactive terminal and are denied in unattended runs. A CLI Docker sandbox has no network access unless you pass `--sandbox-network`.

## Models and cost
- **Auto (cost-optimized):** each request starts on the cheapest tier that fits:
  - quick question → Haiku / Flash Lite
  - normal task → Sonnet / Flash
  - complex task → Opus / Gemini 4

  It **escalates** to a stronger model when a check fails, it loops, or tools keep erroring. Research sub-agents always use the cheapest model.
- **Budgets:** max cost and/or max tokens per task. The agent stops cleanly and you can send "continue".
- **Local models:** any Ollama model with tool support. Private, offline, free.
- **Gemini fallback:** an overloaded or over-quota model hands off to the next one mid-task. Claude uses server-side fallback.

## Reliability guards
| Problem | What DROPs does |
|---|---|
| "Done" without testing | **Verification guard**: after editing, only a real test, build, type-check or lint (or running the edited file) counts, and it must pass, or the agent must prove the failure was already there. |
| Broken code goes unnoticed | **Instant diagnostics** after every edit: JSON, JS and Python syntax, plus **TypeScript type errors (tsc, incremental)**, ruff, `php -l`, `gofmt`. |
| Overwriting unseen changes | Read-before-write, and stale-file protection. |
| Loops | **Loop guard** catches identical repeats *and* repeated failures with varied arguments (same file, same command family). Real progress resets it. |
| Long sessions lose track | Auto-compaction into a structured handoff. Full history stays visible. |
| Context bloat | Parallel **sub-agents** with their own context. |

## Safety
- **4 permission modes** (Plan, Ask, Auto-edit, Full auto). Destructive commands always ask, and so do commands that write outside the project or send secrets over the network.
- **Docker sandbox** (optional): shell commands and dev servers run in a container with only the project mounted. Network can be turned off.
- **Secret shield**: API keys, tokens, private keys and JWTs in tool output are masked before they reach the model or the UI.
- Keys are stored with the OS key store (DPAPI on Windows).

## Tools and integrations
- **Code Intelligence & Editing:** True **LSP client** (`lsp_query` for TypeScript, Python, Go, Rust), semantic `rename_symbol`, `impact`, `type_check`, and atomic multi-file **`apply_patch`** alongside `edit_file` / `multi_edit`.
- **Interactive Browser & IDE:** Shared **Playwright Interactive Browser** (user + AI control the same tab with live frame sync, URL bar, Back/Forward/Refresh), **Monaco editor** with inline `Ctrl+K` AI edit, and embedded terminal.
- **Orchestration:** Scoped `task` sub-agents, `swarm` shared message board, `run_workflow` staged pipelines, and `AsyncTaskQueue` background runner.
- **MCP servers** (stdio and HTTP/SSE), using the same JSON format as Claude Desktop and VS Code. Optional project `.mcp.json`. Per-server trust.
- **Git:** source control panel, AI-written commit messages, and **worktrees**: run several agents in parallel, each on its own branch, then merge with one click.
- **Headless CLI & GitHub PR Agent:** `src/cli.js` with `--json`, `--jsonl` real-time event streaming, `--save` / `--resume <file>`, and exit codes for CI. See `.github/workflows/drops-agent.yml` for automated issue-to-PR workflows.

## Team and learning
- Nested `AGENTS.md` hierarchy (`~/.drops/AGENTS.md` → root `DROPs.md` / `AGENTS.md` / `CLAUDE.md` / `.cursorrules` → subfolder `**/AGENTS.md`), plus team rules in `.drops/rules/*.md`.
- Share a session as an **HTML review report** or a **.drops.json** file that teammates can import.
- **Explanations language** (বাংলা, Hindi and more) and **Teaching mode**, which explains each change and the concept behind it.

## Platforms
Windows (tested, NSIS installer + Portable `.exe`), macOS & Linux (`electron-builder` + cross-platform Desktop Use backends in `src/main/desktop.js`, verified via `.github/workflows/ci.yml`).

## Benchmark
`bench/` holds 12 tasks (bug fixes, features, refactor, diagnosis; JS and Python) plus `--jsonl-dataset` (SWE-bench/Terminal-Bench format) and `--report <out.md>` scorecard generation. Each task has **hidden tests** copied in only for grading, so an agent can't pass by editing tests.

### Verified Live Scorecards (`effort: medium`)
| Model (via OpenRouter) | Pass Rate | Avg Time | Total Tokens (In / Out) | Total Cost |
|---|---:|---:|---:|---:|
| `anthropic/claude-haiku-5.5` | **11/12 (91.7%)** | **27s/task** | 1,605,221 / 42,795 | **$0.182** |
| `deepseek/deepseek-v4-flash` | **11/12 (91.7%)** | 42s/task | 1,747,516 / 41,398 | ~$0.165 (est.) |

## Code layout
- `src/main/agent.js`, `agent-defs.js`, `agent-instructions.js`: agent loop, tool schemas, nested `AGENTS.md` hierarchy
- `src/main/lsp.js`, `codegraph.js`: JSON-RPC stdio LSP client & project symbol graph
- `src/main/providers.js`, `gemini.js`, `oai.js`, `ollama.js`: model providers, Auto routing, OpenRouter cost tracking
- `src/main/tools.js`, `shell.js`, `guards.js`: tools (`apply_patch`, etc.), shell, sandbox, security, prefix approvals
- `src/main/async-runner.js`, `mcp.js`, `git.js`, `context.js`, `report.js`: async job queue, MCP client, git/worktrees, repo map, exports
- `src/cli.js`: headless CLI (`--jsonl`, `--resume`) · `bench/`: benchmark + SWE-bench adapter · `tests/`: test suite
- `src/renderer/`: UI (Monaco `Ctrl+K`, Interactive Browser, Terminal, Plan Cards)

## Bit maintenance

Bit can retain a verified fix for review while DROPs desktop and CLI remain independently usable. Configure this optional workflow in a trusted project's `bit.config.json`:

- Add `maintenance.reproCommand` and `maintenance.smokeCommand`. These are trusted, repeatable test commands. The reproduction must report a failing test on the base commit and passing tests on the candidate. The smoke command must report at least one passing test.
- Configure `host.testCommand`, `host.logFiles`, and `drops.cliPath`. Allow `drops-code-change` and `run-tests` in `allowedActions`. Use a Git checkout with the expected reproduction test committed.
- Run `node /path/to/DROPs/src/bit/cli.js check` from the project to collect incidents. Run `node /path/to/DROPs/src/bit/cli.js maintain <approver>` to verify one pending incident with the configured CLI. That local command is for a trusted operator named in `approvers`.
- Run `node /path/to/DROPs/src/bit/cli.js incidents` to see verification evidence and the candidate's base commit, patch path, hash, and PR review text. Use `maintain <approver> <incident-id>` to explicitly retry a blocked or interrupted attempt.

Verified patches are retained under `.bit/incidents/` for review. The workflow keeps the main checkout intact and has no deploy step.

For a deployment check, optionally set `maintenance.healthUrl` and have that endpoint return its deployed full Git SHA in the `X-DROPs-Revision` header. From a checkout that contains the deployment commit, run `node /path/to/DROPs/src/bit/cli.js deploy-check <incident-id> <deployed-sha>`. Bit matches the deployed Git tree to the tested candidate and records the health response. The endpoint must support HEAD and return a 2xx status when healthy. HTTP loopback endpoints support local fixtures.

To publish a verified incident as a **draft** PR, set `maintenance.github.repository` to an `owner/repository` value and `maintenance.github.base` to its review branch. The project's HTTPS `origin` must match that repository, Git must have a commit identity, and `gh` must be authenticated as a GitHub login listed in Bit's `approvers`. Run `node /path/to/DROPs/src/bit/cli.js open-pr <incident-id>` from that project. Bit verifies the patch hash and candidate Git tree, pushes a dedicated branch, and records or recovers the existing draft PR. If the base advanced, update the local checkout and explicitly re-verify the unpublished incident before publishing. Bit publishes check counts without uploading raw incident logs.

Set `maintenance.watchDeployment` to `true` if Bit should recheck an operator-registered deployment on later wakes. The first check must still identify the deployed commit explicitly. Bit records a regression if that revision later returns an unhealthy status. It checks the registered endpoint at most once per wake interval and requires a fresh explicit check if the endpoint changes.

### Standalone worker and SQLite recovery

When Bit is installed by the packaged desktop app, set `drops.cliPath` to the standalone DROPs CLI before using model-assisted repair.

Run `node /path/to/DROPs/src/bit/cli.js worker` from the project to monitor without DROPs desktop or a model. Set `host.logFiles` and `wakeIntervalMinutes` in `bit.config.json`. The worker records observations and any configured deployment checks. Set `maintenance.monitorHealth` and `maintenance.healthUrl` to check an application's HTTP health even before a deployment has been registered. This read-only HEAD check records failed responses or an unreachable endpoint as incidents. For continuous service across reboots, run it in the foreground under the host service manager with the project as its working directory. Use `worker-status` for the heartbeat, last result, next check, and local host memory and filesystem readings. Bit observes its kill switch and stops scheduling new passes on SIGTERM or SIGINT.

With Node.js 22.16 or later, run `sqlite-backup <project-relative-database>` to take a consistent SQLite snapshot under `.bit/backups/sqlite/`. Run `sqlite-restore-drill <backup-id>` to check the snapshot's SHA-256 and SQLite integrity on an isolated copy. Keep the backup directory private. Store a copy on separate storage when the recovery plan needs to cover host loss.

### Verified Brain-to-Bit handover

Set `maintenance.requireHandover` in the project's committed Bit configuration to require independent acceptance before Bit can run a repair or publish a patch. Keep `.bit/` in the project's Git ignore rules.

1. With a clean checkout, provide a JSON plan such as `{"requirements":[{"id":"health","text":"The health endpoint responds","test":"health.test.js"}],"runbook":"docs/runbook.md"}`. Optional `architecture`, `decisions`, and `runbook` fields point to committed files. Each requirement maps to a committed Node test file.
2. Run `node /path/to/DROPs/src/cli.js --project . --handover /path/to/plan.json`. DROPs runs the mapped Proof Engine tests and records the requirements, passing test counts, revision, and policy digest in `.bit/handover.json`.
3. In a separate process, run `node /path/to/DROPs/src/bit/cli.js accept-handover` from the same project. Bit independently runs those tests and the configured project and smoke suites before recording acceptance. This step uses local tools and needs no model.

Bit checks the accepted Git history and policy before a gated repair or PR. A changed policy or an unrelated Git history requires a new handover. The receipt records local verification and does not attest to a live deployment.
