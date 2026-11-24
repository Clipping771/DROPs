# DROPs UI Redesign — Feature-Parity Checklist

Produced before removing or restructuring any DOM in `src/renderer/`. Every existing feature must remain reachable and functional.

| Existing Feature / Route | Old Location | New Location (Target) | Verified |
|---|---|---|---|
| **New Conversation (`Ctrl+N`)** | Sidebar CTA `#newSessionBtn` | Top-left Menu Drawer + `Ctrl+N` shortcut | [ ] |
| **Automations (Scheduled Tasks)** | Sidebar `#sideAutomationsBtn` | Menu Drawer → Automations (`openSettings('schedule')`) | [ ] |
| **Customizations (Skills, Rules, MCP)** | Sidebar `#sideCustomizationsBtn` | Menu Drawer → Customizations (`openSettings('tools')`) | [ ] |
| **Worktree Session** | Sidebar `#newWorktreeBtn` | Menu Drawer → Worktree Session + Home Dock Git Worktree | [ ] |
| **Projects List & Session Filter/Search** | Sidebar `#sessionList`, `#sessionSearch`, `#sessionFilterPills` | Menu Drawer (`300px` glass) + Command Palette (`Ctrl+K`) | [ ] |
| **Open Project (`Ctrl+O`)** | Titlebar `#projectBtn` | Top-left breadcrumb project button + Menu Drawer + `Ctrl+O` | [ ] |
| **Explorer & File Search/Replace** | Rail `explorer`, `search` | Menu Drawer tabs (`Sessions` / `Explorer` / `Search` / `Git`) | [ ] |
| **Source Control (Git)** | Rail `scm` | Menu Drawer `Git` + Home Dock Git Worktree | [ ] |
| **Code Map** | Inspector tab `map` (`#mapBody`) | Home Dock icon + Stage SegmentedControl (`Code map`) | [ ] |
| **Live Browser** | Inspector tab `browser` (`#browserBody`) | Home Dock icon + Stage SegmentedControl (`Preview`) | [ ] |
| **Terminal / Processes** | Inspector tab `terminal` (`#termBody`) | Home Dock icon + Stage SegmentedControl (`Terminal`) | [ ] |
| **Changes / Diffs** | Inspector tab `changes` (`#changesBody`) | Stage SegmentedControl (`Changes`) with `220px` file list + monochrome `DiffView` | [ ] |
| **Overview / Session Stats / Context** | Inspector tab `plan` (`#planBody`) | Top-right Session Details Drawer (`360px` glass, preserves `#planBody`) | [ ] |
| **Tasks / Guardrails (Verify + QA)** | Inspector tab `tasks` (`#tasksBody`) | Session Details Drawer + inline `StepItem` timeline | [ ] |
| **Providers, Keys & Settings (`Ctrl+,`)** | Rail `#railSettings` (`openSettings()`) | Menu Drawer → Settings + Session Details Drawer → Providers link + `Ctrl+,` | [ ] |
| **Command Palette (`Ctrl+K`)** | Titlebar `#paletteBtn` | Top-right Search icon + `Ctrl+K` centred glass modal | [ ] |
| **Model & Mode / Effort Pickers** | Composer `#modelSel`, `#optsBtn`, `#modeSeg`, `#effortSel` | Home below-composer text buttons + Project composer popovers | [ ] |
| **Undo / Rewind to Checkpoint** | Turn `#rewind` button | Done screen `Undo to checkpoint` text button + turn rewind | [ ] |
| **Monaco Editor (`Ctrl+K` inline AI)** | `#editorPane` | Opens on file click from Changes / Explorer / Code Map | [ ] |
