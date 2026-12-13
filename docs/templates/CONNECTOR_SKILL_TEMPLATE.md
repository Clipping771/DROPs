---
name: <software-slug>-connector
description: Tier 2 connector for <Software Name> via <CLI / Python API / Windows COM / WebSocket>. Use when automating <Software Name> tasks when no verified Tier 1 MCP server is configured.
---

# <Software Name> Connector (Tier 2)

## 1. Interface & Detection
- **Mechanism:** `<CLI | Python API | COM | WebSocket>`
- **Availability check:** `<command or port check, e.g. blender --version>`
- **Working directory / scope:** Stay inside the active project or explicit output directory.

## 2. Allowed Operations (Least Privilege)
- **Read / Inspect:** `<safe read-only commands or queries>`
- **Create / Modify:** `<scoped build/export/transform commands>`

## 3. Destructive Actions (Require Human Approval)
Always ask the user before running any operation that:
- Overwrites or deletes existing user files outside the project output directory
- Modifies global application settings or installs global plugins
- Sends external network requests, publishes, or triggers irreversible batch jobs

## 4. Execution & Verification
1. Validate inputs and target paths before invoking `<Software Name>`.
2. Run the operation using `withCapturedStdio` (for Windows subprocesses) or scoped API calls.
3. Verify the generated output (exit code, output file existence/size, or render/log check) before reporting completion.
