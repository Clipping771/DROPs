# DROPs External Software Connectors

DROPs connects to external software using a **4-tier, safety-first architecture**. Prefer the lowest-friction, safest interface that already exists before building custom bridges or falling back to UI automation.

## 1. The 4-Tier Structure

| Tier | Mechanism | When to Use | Requirements |
| :--- | :--- | :--- | :--- |
| **Tier 1** | **Verified MCP Server** (`stdio` or `Streamable HTTP` / `SSE`) | A ready-made, maintained MCP server already exists (e.g., Blender, Figma, Notion, Postgres, Playwright). | Inspect source, transport, and permission scope (`allowTools` / `denyTools` / `readOnlyTools`) before trusting or enabling. |
| **Tier 2** | **Native CLI / Python API / COM / WebSocket + `SKILL.md`** | No trusted Tier 1 MCP exists, but the software exposes a CLI, scripting API (`bpy`, `godot --headless`), Windows COM, or local WebSocket/HTTP API. | Create a per-software `SKILL.md` (see [CONNECTOR_SKILL_TEMPLATE.md](templates/CONNECTOR_SKILL_TEMPLATE.md)) documenting safe commands, inputs, and verification. |
| **Tier 3** | **Shared `drops-bridge` + Thin Adapter** | **Deferred until Phase 2.** Build only after the same integration pattern repeats across 3–4 separate applications. | Single shared bridge MCP inside DROPs + minimal per-app adapter speaking a versioned schema. |
| **Tier 4** | **Computer Use (`computer` / `desktop`)** | **Last resort only**, when no MCP, CLI, API, COM, or WebSocket exists. | Always inspect the **Accessibility Tree** (`desktop_snapshot`) first; take a window-scoped screenshot only when needed. |

## 2. Day-1 Safety Controls (Mandatory)

1. **Sandbox & Limited Permissions:**
   - Restrict MCP servers with `allowTools` / `denyTools` and `readOnlyTools` in configuration (`src/main/mcp.js`), and use Linux Bubblewrap/Docker isolation (`src/main/mcp-sandbox.js`) when running untrusted local `stdio` servers.
   - Project `.mcp.json` servers are never started until explicitly trusted by the user (`isProjectTrusted`).
   - Run `inspectMcpServerConfig` (`src/main/connector-policy.js`) to flag unpinned `npx -y` packages, missing tool allowlists, or non-localhost plain HTTP URLs.
2. **Human Approval for Destructive Actions:**
   - Any MCP tool marked with `annotations.destructiveHint` requires explicit human approval (`askPermission` in `src/main/agent.js`), even if the server is trusted or `alwaysAllow` was granted for read/normal calls.
   - Tier 4 (`src/main/desktop.js`) blocks system/security/password-manager apps and requires confirmation on destructive UI labels (`DANGER_RE`).
3. **Audit Log:**
   - Connector actions (tool calls, approvals, denials, errors) are recorded in `connector-audit.jsonl` via `recordConnectorAudit` (`src/main/connector-policy.js`) with redacted payloads and private file permissions (`0o600`).

## 3. Phase 2 Roadmap (Future)

When 3–4 Tier 2/custom integrations reveal a repeated pattern:
- **`drops-bridge` + Typed SDK & Code Mode:** One built-in MCP host in DROPs instead of per-app MCP servers.
- **Versioned `list_actions` with JSON Schema:** Apps declare capabilities, parameter schemas, and `destructive` flags dynamically.
- **Test-Verified Adapter Cache:** Cache adapters only after passing automated contract/smoke tests.
