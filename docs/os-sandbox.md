# OS sandbox for agent shell commands

Status: implemented behind the `osSandbox` setting (default `off`).

## Why

In Full Auto (`yolo`) the agent runs shell commands, edits files and starts processes with no prompts,
directly on the host. The only guard was a list of regular expressions in `src/main/shell.js`
(`DANGEROUS`, `writesOutsideRoot`). Regexes can be bypassed with a script file, an interpreter, or any
spelling they do not know. Docker isolation (`sandbox` / `auto-review` profiles, or the `sandbox`
setting) is real isolation but needs Docker, so most people run without it.

The OS sandbox puts every agent shell command inside an operating-system boundary that needs nothing
installed beyond what the OS ships (plus bubblewrap on Linux):

| Rule | Effect |
| --- | --- |
| Writes | Only the project folder, the system temp folder and a private per-project temp folder. Everything else (home, other projects, system folders) is read-only. |
| Network | Off. On when `osSandboxNetwork` is true. |
| Secrets | `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.docker` and the DROPs data folder are hidden (Linux, macOS); on Windows the user profile is unreadable except where granted. |
| Process lifetime | Every process the command starts dies with it (bwrap `--die-with-parent`, Windows job object). |

The regex checks stay in front of the sandbox (defense in depth); the sandbox is what makes a miss harmless.

## When it is used

`osSandbox` setting:

- `off` (default): never.
- `auto`: on in Full Auto (`yolo`), off in the prompting modes.
- `always`: on in every mode that runs commands on the host (`ask`, `auto-edit`, `plan`, `spec`, `review`, `yolo`).

Why it is off by default: with it on, package installs fail until network is allowed, a dev server started
inside it may not open in the browser, and on Windows tools in folders an AppContainer cannot read (a Node.js
MSI install, for example) do not run until an administrator grants access once.

Where: Settings → Safety & sandbox → OS sandbox (`osSandbox`, `osSandboxNetwork`), or for the
headless CLI `--os-sandbox auto|always|off` and `--os-sandbox-network`. A caller that passes no
`osSandbox` setting at all (the CLI without the flag, embedders, the test suite) falls back to the
`DROPS_OS_SANDBOX` environment variable, then to `off`.

Docker wins: when the session uses the Docker sandbox (`sandbox`/`auto-review` profiles or the `sandbox`
setting) the OS sandbox is not used, and Docker behaves exactly as before.

When the OS sandbox is wanted but cannot start (for example bubblewrap is missing, or user namespaces
are disabled), the turn stops with an error that says how to fix it or to set `osSandbox` to `off`.
It fails closed: Full Auto never silently falls back to unsandboxed host execution.

Covered: the `shell` tool, `start_process` (dev servers, watchers), project checks (`verify`), requirement
checks, the after-edit command and best-of-N checks. Not covered (unchanged): the
`fetch_url`/browser tools, MCP servers (which have their own isolation in `mcp-sandbox.js`), hooks
(disabled for project hooks in Full Auto already) and DROPs' own git operations.

## Per OS

Code: `src/main/os-sandbox.js` (`HostSandbox`), wired through `shell.spawnShell({ hostSandbox })`.

### Linux: bubblewrap

```
bwrap --ro-bind / / --dev /dev --proc /proc
      --bind /tmp /tmp --bind <tmpdir> <tmpdir> --bind <project> <project>
      --tmpfs ~/.ssh --tmpfs ~/.aws ...            # hide secrets that exist
      --unshare-net                                 # unless network is allowed
      --unshare-pid
      --die-with-parent --new-session --chdir <cwd>
      -- /bin/bash -lc <command>
```

The whole filesystem is visible read-only so toolchains (node, python, compilers, nvm) work as on the
host. `--unshare-net` gives the command an empty network namespace (not even loopback to the host).
`--new-session` blocks terminal injection (TIOCSTI).

Needs `bwrap` (package `bubblewrap`) and unprivileged user namespaces. Ubuntu 23.10+ restricts these
through AppArmor; allow them with `sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0` or an
AppArmor profile for bwrap. CI does the former.

### macOS: Seatbelt (`sandbox-exec`)

```
(version 1)
(allow default)
(deny file-write*)
(allow file-write* (subpath "<project>") (subpath "<tmpdir>") (subpath "/private/tmp")
                   (subpath "/private/var/folders") (subpath "/dev"))
(deny file-read* (subpath "~/.ssh") ...)
(deny network*)            ; unless network is allowed
```

Paths are resolved with `realpath` because Seatbelt matches real paths (`/var` → `/private/var`).
`sandbox-exec` is deprecated by Apple but still ships and is what Chromium, Bazel and Codex CLI use.

### Windows: AppContainer

A small C# launcher (`src/main/os-sandbox-win.cs`) is compiled once with the .NET Framework that ships
with Windows (same mechanism as the desktop helper) and cached with a SHA-256 check in the DROPs data
folder. For each command it:

1. creates (or reuses) an AppContainer profile named after the project (`drops.sbx.<hash>`), so one
   project's container cannot write into another project;
2. grants that container Modify on the project folder and the per-project temp folder (an inherited
   ACE, added once; the first run on a large folder takes a while because Windows writes it to every
   file below);
3. starts PowerShell in the container with no capabilities, so it has no network access at all, inside
   a job object that kills every child when the launcher exits.

An AppContainer can read only folders that grant `ALL APPLICATION PACKAGES` (Windows, most of
Program Files) plus what was granted. Consequences:

- PowerShell cannot resolve the project path by walking `C:\Users\<you>`, so the command runs from a
  `DROPS:` drive mapped to the project (`Set-Location DROPS:\`). Absolute paths inside the project work.
- Toolchains installed in folders that do not grant `ALL APPLICATION PACKAGES` are not found. The
  Node.js MSI is one (`C:\Program Files\nodejs`). Fix once, as administrator:
  `icacls "C:\Program Files\nodejs" /grant "*S-1-15-2-1:(OI)(CI)RX"`. When the sandbox starts, DROPs
  checks which of node, git, python, dotnet, cargo and go on PATH the container cannot read and shows
  this command for those folders; it also adds the hint to the output when a command is "not
  recognized" inside the sandbox. Commands stay sandboxed either way.
- PowerShell gets the script through `-Command` (quoted with Windows argument rules), not
  `-EncodedCommand`, which turns error output into CLIXML when it is redirected.
- With `osSandboxNetwork` the container gets `internetClient` and `privateNetworkClientServer`, but
  Windows still blocks loopback to and from an AppContainer, so a browser on the host cannot open a dev
  server started with `start_process`. Use the Docker sandbox or turn `osSandbox` off for that.

Why not a restricted token or low integrity level: both leave the network open, and blocking network for
a non-elevated process on Windows needs an AppContainer (Windows Firewall rules need administrator).

## Known limits

- Dev servers on Linux and Windows are not reachable from the host browser while network is off.
- Package installs need `osSandboxNetwork: true`. npm/pip caches under the home folder are not
  writable, so the sandbox points `npm_config_cache`, `XDG_CACHE_HOME` and `PIP_CACHE_DIR` at the
  per-project temp folder.
- Reads are not restricted on Linux/macOS beyond the hidden secret folders.

## Tests

`tests/os-sandbox.test.js` (in `test:ci`, so it runs on ubuntu, macos and windows in CI):

- a write inside the project succeeds; a write to a file in the home folder is blocked and the file
  does not exist afterwards;
- a TCP connection to a server the test runs on `127.0.0.1` succeeds outside the sandbox and is
  blocked inside it, and the server sees no connection;
- the mode/setting resolution and the generated bwrap arguments and Seatbelt profile.

- the Full Auto agent end to end: it announces the sandbox, a write inside the project lands, and a
  write to the home folder spelled so the regex check misses it is still stopped by the sandbox.

When `CI` is set and the sandbox is unavailable, the test fails instead of skipping. The rest of the
suite sets `DROPS_OS_SANDBOX=off` (in `tests/setup.js`) so tests about other features keep running their
commands on the host. CI installs bubblewrap and allows unprivileged user namespaces on Linux.
