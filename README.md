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

Use `npm run headless:desktop -- [options]` on a desktop with saved OS-keyring credentials. To start work without a repository, choose **New scratch project** in the desktop command palette.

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
| Blind spots & linear plans | **Plan DAG scheduler** (executes dependency-aware plans, runs disjoint-file steps in parallel, verifies per-task acceptance, retries/re-plans on failure; toggle via **Parallel plan execution** in Settings) and **Cross-model gate** (checks edited work with a different model family before finishing, capped at 8,000 input tokens, showing `Checked by <critic model>`; toggle via **Cross-model gate** in Settings). |

## Safety
- **Desktop permission profiles** offer Read only for inspection, Sandbox for Docker-isolated commands with standard approvals, Auto review for automatic approval of standard verification inside Docker, and Full auto for work without questions, including apps on this computer. Sandbox and Auto review require Docker and disable container network access. Risky commands are declined by Auto review. Legacy sessions keep their saved permissions.
- **Docker sandbox** (optional): shell commands and dev servers run in a container with only the project mounted. Network can be turned off.
- Long-running processes can run alongside foreground commands for the same project. If a dev server or watcher writes generated files, stop it before running a build or Git operation that also writes those paths.
- **Secret shield**: API keys, tokens, private keys and JWTs in tool output are masked before they reach the model or the UI.
- Keys are stored with the OS key store (DPAPI on Windows).

## Tools and integrations
- **Code Intelligence & Editing:** True **LSP client** (`lsp_query` for TypeScript, Python, Go, Rust), semantic `rename_symbol`, `impact`, `type_check`, and atomic multi-file **`apply_patch`** alongside `edit_file` / `multi_edit`.
- **Interactive Browser & IDE:** Shared **Playwright Interactive Browser** (user + AI control the same tab with live frame sync, URL bar, Back/Forward/Refresh), **Monaco editor** with inline `Ctrl+K` AI edit, and embedded terminal.
- **Orchestration:** Scoped `task` sub-agents, `swarm` shared message board, `run_workflow` staged pipelines and tasks that keep running in the background.
- **MCP servers** (stdio and HTTP/SSE), using the same JSON format as Claude Desktop and VS Code. Optional project `.mcp.json`. Per-server trust.
  A trusted stdio server runs as local code. Set `"sandbox": true` to require isolation. Linux uses Bubblewrap with read-only access to system runtimes and the optional `cwd` workspace. Windows and macOS use the local Docker engine. Set `sandboxImage` to select a locally installed Docker image on any platform. Docker defaults to `node:22-bookworm`, uses `/workspace` for the optional read-only project mount, and runs the command from inside the image. Both isolated modes disable networking and refuse the launch if isolation is unavailable.
  See [MCP sign-in, prompts and elicitation](#mcp-sign-in-prompts-and-elicitation) below.
- **Git:** source control panel, AI-written commit messages, and **worktrees**: run several agents in parallel, each on its own branch, then merge with one click.
- **SDK:** use the agent in your own Node program, with your own tools: `query`, `run` and `tool` from `src/sdk.js` ([docs/SDK.md](docs/SDK.md)).
- **Headless CLI & GitHub PR Agent:** `src/cli.js` with `--json`, `--jsonl` real-time event streaming, `--save` / `--resume <file>`, and exit codes for CI. See `.github/workflows/drops-agent.yml` for automated issue-to-PR workflows.

### MCP sign-in, prompts and elicitation
- **OAuth (HTTP/SSE servers).** Hosted servers that answer `401` are signed in with OAuth 2.1 (discovery, dynamic client registration, PKCE). The server shows a **Sign in** button in Settings → Tools & MCP with the address it wants to open; DROPs opens that page only after you press it, then catches the redirect on a one-time listener at `http://127.0.0.1:<port>/callback`. Tokens and the client registration are encrypted with the OS key store in `mcp-oauth.json` in the DROPs data folder, never in `settings.json`, and are refreshed automatically. Every discovery, registration and token request goes through the same SSRF guard as the server itself. If the server changes the address, DROPs shows the new one and asks again.
  ```json
  { "mcpServers": { "linear": { "url": "https://mcp.linear.app/mcp", "oauth": { "scope": "read write" } } } }
  ```
  `"oauth"` is optional (on by default for HTTP servers). Set `"oauth": false` to turn it off, or send your own `Authorization` header in `headers`, which also turns it off.
- **Prompts.** Prompts from connected servers appear as slash commands named `/mcp__<server>__<prompt>`. Arguments go after the command as `name=value` pairs (quote values with spaces). A prompt with one argument takes the whole text, and words otherwise fill the arguments in order. The prompt text is fetched when you send it and marked as coming from an untrusted server. Use `allowPrompts` / `denyPrompts` (globs) to choose which prompts are offered.
- **Elicitation.** When a server asks you for input during a tool call (`elicitation/create`, form mode), DROPs asks one question per field in the conversation. Skip to decline. Answers are checked against the server's schema before they are sent. Full auto (yolo) and scheduled runs decline without asking.

## Team and learning
- Nested `AGENTS.md` hierarchy (`~/.drops/AGENTS.md` → root `DROPs.md` / `AGENTS.md` / `CLAUDE.md` / `.cursorrules` → subfolder `**/AGENTS.md`), plus team rules in `.drops/rules/*.md`.
- Share a session as an **HTML review report** or a **.drops.json** file that teammates can import.
- **Explanations language** (বাংলা, Hindi and more) and **Teaching mode**, which explains each change and the concept behind it.

## Platforms
Windows (tested, NSIS installer + Portable `.exe`), macOS & Linux (`electron-builder` + cross-platform Desktop Use backends in `src/main/desktop.js`, verified via `.github/workflows/ci.yml`).

## CLI verification
Run the same checks before and after changing a package, without a model call.

```sh
npm run headless -- --verify --file packages/core/src/index.js --check test --json
```

For a new task without a repository, run `npm run headless -- --scratch "Build a starter app"`. DROPs keeps the new local project and prints its path. To use keys saved in the desktop keyring, use `npm run headless:desktop` with the same arguments.

For automated editing tasks, add `--require-verification` to exit with status 2 when changes lack a fresh check. JSON and JSONL output include the verification status and outstanding checks. Time limits exit with status 3 and user interrupts exit with status 130.

Use `npm run headless -- --never-again ./rule.json` to protect a source file against a known text regression. Supply a project-relative `filePath`, a regular expression in `pattern`, a `reason`, and an optional `failingSnippet` the pattern must match. The command prints the generated Node test path. Run that test directly or include it in your verification suite. The Proof Engine also checks registered files.

## VS Code
After installing the DROPs checkout dependencies, start VS Code with `code --extensionDevelopmentPath=/absolute/path/to/DROPs/extensions/vscode`. Set **DROPs: Cli Path** to the checkout's `src/cli.js` in User Settings. **DROPs: Run Task** opens the local CLI in the task terminal with Ask mode. **DROPs: Verify Workspace** runs local checks for the workspace and the active file's package.

## Hosted review
The repository owner can dispatch **DROPs Hosted Review** in GitHub Actions with an issue or pull request number and a configured model key. It reviews from the base checkout, supplies PR changes as text and publishes the result as a workflow artifact.

## Benchmark
`bench/` includes bug fixes, refactors, TypeScript integration and other tasks. Grading copies held-out tests from the fixture after the coding run. Use `--jsonl-dataset` for SWE-bench or Terminal-Bench input. Live runs accept `--timeout`, `--max-tokens`, and `--max-cost`. Their scorecards include tool failures, approval requests, and costs where the provider reports them.

New reports record the source and fixture fingerprints, model, effort, runtime, limits, and planned attempt count. Use `--resume <report.json>` with the same inputs to keep completed attempts and retry provider outages. `--compare <report.json>` pairs identical fixtures that completed all attempts under the same effort, runtime, and limits. Reports created before these inputs were recorded remain historical scorecards.

To compare two sets of trusted patches offline, give each agent the same fixture from `bench/tasks/<task>/repo/`, prompt from `task.json`, and agreed time and usage limits. Use `npm run bench -- --tasks js-cross-module-bug,refactor-options-compat --prepare-comparison /path/to/new-folder` once per agent to export the starting files and prompts. Save each diff as `<task>.patch` in its agent's directory. An empty patch represents an unchanged submission. Grade both submissions against the same fixture and held-out tests.

```sh
npm run bench -- --tasks js-cross-module-bug,refactor-options-compat --patches drops-patches --against-patches codex-patches --report comparison.json
```

The comparison records fixture hashes, paired pass counts, improvements and regressions. It reports missing or invalid patches separately. Use the agents' run logs to compare time, token usage, costs and human interventions for an offline patch comparison.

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

## Dream Mode

`node src/cli.js --dream --project /path/to/project` writes the due Morning Brief without opening the app. Dream skips when an agent is busy or a cycle finished in the last six hours.

Use `--dream-config /path/to/probes.json` with the same `--project` to save local probe settings. A probe file can contain a `flakeCommand`, `flakeRuns` from 1 to 5, and a `mutation` object with `relFile`, `target`, `replacement`, and `verifyCommand`. Configure commands you trust. Probes run on temporary project copies that exclude links, credentials, and generated directories. Without configured probes, the brief reports lessons and contracts.

Use `--dream-schedule enable` and `--dream-schedule disable` with the same project to manage its OS background schedule. The CLI uses the current user's Task Scheduler, LaunchAgent, or systemd user timer.

## Bit maintenance

In the desktop app, choose **Enable Bit** from the title bar’s **More actions (⋯)** menu. Bit then watches the project's log and says in one plain sentence when something breaks. **Fix it** writes a fix in a copy of the project and runs the project's own checks on it. The project changes only after **Use this fix**. This needs Git on the computer, but the project itself needs no Git repository, and uncommitted changes are fine. In a project without tests, Bit says that the fix is not tested. **Details** shows where the problem is, the original message, and the changed lines.

Projects with a `maintenance` section in `bit.config.json` also have a **Bit setup** page. It shows the test command, the monitoring configuration, the handover receipt, and the standalone worker. Prepare a handover in the CLI and accept it from this page when its committed checks are ready.

Bit can retain a verified fix for review while DROPs desktop and CLI remain independently usable. Configure this optional workflow in a trusted project's `bit.config.json`:

- Add `maintenance.reproCommand` and `maintenance.smokeCommand`. These are trusted, repeatable test commands. The reproduction must consistently fail on the base commit and pass on the candidate with the same case count. Bit runs the reproduction twice on each. Set `maintenance.reproRuns` to an integer from 2 to 5 to increase this. The smoke command must report at least one passing test.
- Configure `host.testCommand`, `host.logFiles`, and `drops.cliPath`. Allow `drops-code-change` and `run-tests` in `allowedActions`. Use a Git checkout with the expected reproduction test committed.
- Run `node /path/to/DROPs/src/bit/cli.js check` from the project to collect incidents, including with DROPs closed. A scheduled check uses the same command. Run `node /path/to/DROPs/src/bit/cli.js maintain <approver>` as a trusted operator named in `approvers` to verify pending incidents within the configured budgets. For standalone repair, set `DROPS_BIT_TRUSTED_CLI` in the operator's environment to the absolute path of the trusted CLI configured for the project.
- Run `node /path/to/DROPs/src/bit/cli.js incidents` to see verification evidence and the candidate's base commit, patch path, hash, and PR review text. Use `maintain <approver> <incident-id>` to explicitly retry a blocked or interrupted attempt.

Verified patches are retained under `.bit/incidents/` for review. The workflow keeps the main checkout intact and has no deploy step.

For a deployment check, optionally set `maintenance.healthUrl` and have that endpoint return its deployed full Git SHA in the `X-DROPs-Revision` header. From a checkout that contains the deployment commit, run `node /path/to/DROPs/src/bit/cli.js deploy-check <incident-id> <deployed-sha>`. Bit matches the deployed Git tree to the tested candidate and records the health response. The endpoint must support HEAD and return a 2xx status when healthy. HTTP loopback endpoints support local fixtures.

To publish a verified incident as a **draft** PR, set `maintenance.github.repository` to an `owner/repository` value and `maintenance.github.base` to its review branch. The project's HTTPS `origin` must match that repository, Git must have a commit identity, and `gh` must be authenticated as a GitHub login listed in Bit's `approvers`. Run `node /path/to/DROPs/src/bit/cli.js open-pr <incident-id>` from that project. Bit verifies the patch hash and candidate Git tree, pushes a dedicated branch, and records or recovers the existing draft PR. If the base advanced, update the local checkout and explicitly re-verify the unpublished incident before publishing. Bit publishes check counts and keeps raw incident logs local. Repairs must be verified under the current Bit policy. Re-run verification for unpublished incidents recorded before this policy binding was introduced or after changing the policy.

Set `maintenance.watchDeployment` to `true` if Bit should recheck an operator-registered deployment on later wakes. The first check must still identify the deployed commit explicitly. Bit records a regression if that revision later returns an unhealthy status. It checks the registered endpoint at most once per wake interval and requires a fresh explicit check if the endpoint changes.

### Standalone worker and SQLite recovery

**Enable Bit** in DROPs installs Bit into the project and starts a separate observation worker. For an existing installation, open Bit and choose **Start Bit**. Bit can collect incidents before repair is configured. Use the configured repair workflow when you are ready to approve and verify a fix.

Bit installed from a persistent DROPs desktop installation uses the bundled repair CLI. For an existing Bit project with an unconfigured or moved repair CLI, open **Bit setup** and choose **Connect DROPs**. Bit keeps the configured test command and monitoring settings. Re-verify pending repairs if the policy changed. Portable DROPs installations need a separately configured `drops.cliPath`. Standalone repairs can use a provider key from the operator's environment or a local Ollama server.

Run `node /path/to/DROPs/src/bit/cli.js worker` from the project to monitor without DROPs desktop or a model. Set `host.logFiles` and `wakeIntervalMinutes` in `bit.config.json`. The worker records observations and any configured deployment checks. Set `maintenance.monitorHealth` and `maintenance.healthUrl` to check an application's HTTP health even before a deployment has been registered. This read-only HEAD check records failed responses or an unreachable endpoint as incidents. For continuous service across reboots, run it in the foreground under the host service manager with the project as its working directory. Use `worker-status` for the heartbeat, last result, next check, and local host memory and filesystem readings. An external supervisor can run `worker-health` from the same project. It returns exit 1 if the worker is stale, disabled, retrying, or missing a successful observation within its configured time budget. Bit observes its kill switch and stops scheduling new passes on SIGTERM or SIGINT.

With Node.js 22.16 or later, run `sqlite-backup <project-relative-database>` to take a consistent SQLite snapshot under `.bit/backups/sqlite/`. Run `sqlite-restore-drill <backup-id>` to check the snapshot's SHA-256 and SQLite integrity on an isolated copy. Keep the backup directory private. Store a copy on separate storage when the recovery plan needs to cover host loss.

Bit's verification profile runs commands in order by default. In `verify.steps`, give adjacent, independent checks the same `parallelGroup` string to run up to three together. Group checks only when they can run against the same checkout without sharing generated files or mutable services. Later steps wait for the group, and every required check must pass.

Bit gives each model repair a share of the daily token and cost limits based on `budget.maxFixesPerDay`, bounded by the day's remaining allowance. It records reported usage and charges the attempt's allowance when usage is missing or incomplete. A confirmed preflight failure with zero requests consumes no model budget.

Desktop Bit uses the middle tier for known tiered models and gives each attempt up to 10 agent steps. If a completed required check fails, Bit can retry once with the stronger model in a fresh worktree using the original repair's remaining allowance. The verified patch still needs separate approval to apply.

### Verified Brain-to-Bit handover

Set `maintenance.requireHandover` in the project's committed Bit configuration to require independent acceptance before Bit can run a repair or publish a patch. Keep `.bit/` in the project's Git ignore rules.

1. With a clean checkout, provide a JSON plan such as `{"requirements":[{"id":"health","text":"The health endpoint responds","test":"health.test.js"}],"runbook":"docs/runbook.md"}`. Optional `architecture`, `decisions`, and `runbook` fields point to committed files. Each requirement maps to a committed Node test file.
2. Run `node /path/to/DROPs/src/cli.js --project . --handover /path/to/plan.json`. DROPs runs the mapped Proof Engine tests and records the requirements, passing test counts, revision, and policy digest in `.bit/handover.json`.
3. In a separate process, run `node /path/to/DROPs/src/bit/cli.js accept-handover` from the same project. Bit independently runs those tests and the configured project and smoke suites before recording acceptance. This step uses local tools and needs no model.

Bit checks the accepted Git history and policy before a gated repair or PR. A changed policy or an unrelated Git history requires a new handover. The receipt records local verification. Mapped Node tests use structured runner evidence and every test in a mapped file must run without failures, skips, cancellations or todos.

For reviewer-owned acceptance, set both `maintenance.requireHandover` and `maintenance.requireIndependentAcceptance` to `true`. Set `DROPS_ACCEPTANCE_DIR` to an absolute directory outside the checkout in the trusted operator environment used for handover, acceptance and repairs. Give each handover requirement an additional `"acceptance": "shipping-boundary.test.cjs"` field. The test is a standalone Node test and can use `process.cwd()` to load the application under verification. Keep reviewer tests under separate ownership. The repair CLI does not receive the directory setting. Running project code in a worktree on the same host provides no isolation from files readable by the execution account.

DROPs records the SHA-256 of each reviewer test and requires it to pass alongside the mapped project test. Bit repeats these checks during handover acceptance and against the repair candidate. Changed tests require a fresh handover. Publication and rollout require reviewer evidence tied to the accepted manifest. This gate verifies the cases the reviewer supplies, including boundary cases and business invariants.

### Incident alerts and operational metrics

Set `notifications.incidentAlerts.channel` to `slack`, `pagerduty`, or `webhook`. Use `urlEnv` to name the environment variable containing the Slack or relay URL. For PagerDuty, use `routingKeyEnv` to name its routing key variable. A generic webhook can relay to email. Delivery runs on Bit wakes, retries failed sends with backoff, and stores delivery state with the incident. The relay receives the idempotency key, incident ID, and state. Keep destination credentials in the worker's environment.

Run `node src/bit/cli.js metrics` from a project using an installed Bit, or invoke the DROPs checkout's Bit CLI from that project. The verified share is the number of currently verified incidents divided by completed repair incidents in the local ledger. The output includes the denominator, waiting incidents and healthy registered deployments. Publish aggregate output separately if needed.

Configure `maintenance.prometheus` with `url` pointing to `/api/v1/query`, an optional `tokenEnv`, and one to five checks containing `name`, `query`, and `above`. Each query should produce one current numeric sample. Use a PromQL expression for application latency, memory growth or slow queries. Bit records threshold breaches and unavailable samples as incidents. Configure a Prometheus exporter for databases or third-party telemetry.

### Verified rollout and rollback

Set `maintenance.rollout.adapterEnv` to the name of an environment variable containing the absolute path to an operator-owned Node script outside the target checkout. The adapter receives two arguments, the expected active Git revision and the desired Git revision. It must atomically decline a revision change when the active revision differs from the expected value and must return only when the release operation has settled. Equal revisions request confirmation that the revision is still active and no pending release can replace it. Configure the health endpoint to report its actual active Git SHA.

Run `rollout <approver> <incident-id> <full-candidate-sha>` after verification under the current Bit policy. Bit captures a healthy previous release, invokes the adapter, and verifies the candidate's revision and health. If that check fails, Bit invokes rollback and checks the old release. The command records its state in `.bit/rollout.json`. After interruption, use `rollout-recover <approver>` to verify or restore the earlier release. Test the adapter with a staging environment before enabling it on any production service. Vercel, Kubernetes and GitHub Actions can be integrated behind this adapter contract.

### PostgreSQL and MySQL recovery

The `db-backup <postgres|mysql>` command takes a local logical snapshot and records its SHA-256. `db-restore-drill <postgres|mysql> <backup-id>` verifies the checksum before restoring into a dedicated, empty database named `bit_drill_*`. It then checks that the target contains relational tables. Use a fresh drill database for each run and credentials that cannot write anywhere else. Scheduled backups, off-site copies, retention, and business-level data checks need separate configuration.

- PostgreSQL requires `pg_dump`, `pg_restore`, and `psql` on PATH. Use `BIT_POSTGRES_SOURCE_DATABASE`, `BIT_POSTGRES_SOURCE_SERVICE`, `BIT_POSTGRES_DRILL_DATABASE`, and `BIT_POSTGRES_DRILL_SERVICE`. Define services with `PGSERVICEFILE` and configure credentials using `PGPASSFILE` or your standard client configuration.
- MySQL requires compatible MySQL `mysql` and `mysqldump` clients on PATH. Use `BIT_MYSQL_SOURCE_DATABASE`, `BIT_MYSQL_DRILL_DATABASE`, and the absolute paths in `BIT_MYSQL_SOURCE_OPTIONS_FILE` and `BIT_MYSQL_DRILL_OPTIONS_FILE` for client connection settings. The transaction-consistent dump requires transactional tables.

### Off-site backup and observation history

Configure `offsite.bucket` and optionally `offsite.prefix` for an S3 bucket you control. With AWS CLI v2 authenticated, run `backup-upload <sqlite|postgres|mysql> <backup-id>` from the target project. Upload uses server-side encryption and conditional writes. A retry may reuse objects with identical bytes. On a recovery host with the same Bit config, run `backup-download <engine> <backup-id>`. Bit verifies the snapshot and receipt before importing it. Run the database's restore drill separately to verify the restored data.

The worker records successful and unsuccessful passes per UTC day in `.bit/observation-history.json`. Use `monitoring-history` to inspect up to 90 recorded days and the longest interval between successful passes. Keep this file on durable storage and supervise the worker externally when running a production soak.

Optional `observability.sentry` uses `org`, `project`, and `tokenEnv` to check unresolved errors. `observability.datadog` uses a US Datadog monitor ID in `monitor` plus `apiKeyEnv` and `appKeyEnv`. `observability.cloudwatch.alarm` uses the configured AWS CLI region and credentials to read a named alarm. Connector results record state, with credentials and raw provider payloads excluded.

For Kubernetes, use `scripts/bit-kubernetes-rollout.js` as the external rollout adapter. Set `BIT_KUBE_CONTEXT`, `BIT_KUBE_NAMESPACE`, `BIT_KUBE_DEPLOYMENT`, `BIT_KUBE_CONTAINER` and the absolute `BIT_KUBE_ARTIFACTS` JSON path. The trusted build pipeline supplies a Git revision to immutable image digest map for the candidate and rollback releases. Set the deployment pod template's `drops.dev/revision` annotation to the active revision. The adapter checks that annotation and the Kubernetes resource version before swapping the image, then waits for rollout readiness.

An approved operator can run `dependency-patch <approver>` in a trusted npm project that allows `dependency-patch` and `run-tests` in its Bit policy. Bit audits production dependencies, asks npm for a compatible lockfile-only update, installs with lifecycle scripts disabled, checks advisories again, and runs the configured project tests. A successful candidate is saved as a patch and verification receipt under `.bit/dependency-repairs/`. Review and publish that patch through your regular release process.
