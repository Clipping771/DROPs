// Tool schemas registered by the agent session (kept separate from agent.js to keep the loop readable).
const tools = require('./tools');

const TASK_DEF = {
  name: 'task',
  description: 'Delegate a self-contained task to a sub-agent with fresh context; returns a concise report and its file dumps stay out of your context. mode "research" (default): read-only tools for exploring or investigating in parallel. mode "edit": can edit files and run commands under your permissions and checkpoints; give each edit sub-agent its own files. Give a complete brief: goal, files, constraints, how to verify, what to report. Check edit sub-agents\' work yourself before finishing.',
  input_schema: {
    type: 'object',
    properties: {
      description: { type: 'string', description: '3-6 word label' },
      prompt: { type: 'string', description: 'Full brief for the sub-agent' },
      mode: { type: 'string', enum: ['research', 'edit'], description: 'research (default, read-only) or edit (can change files and run commands)' },
      agent: { type: 'string', description: 'Named custom agent' },
    },
    required: ['description', 'prompt'],
  },
};

const WEB_SEARCH_DEF = {
  name: 'web_search',
  description: 'Search the web and get results with sources. Use for current library versions, API changes, error messages and docs. Follow up with fetch_url to read a result in full.',
  input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
};

const ASK_USER_DEF = {
  name: 'ask_user',
  description: 'Ask the user a question and wait for the answer. Use only when you are blocked on a decision that is genuinely theirs (choice between approaches, a missing requirement, an ambiguous goal) and it cannot be settled from the code or a sensible default. Offer 2-4 short concrete options when possible; the user can also type their own answer. Do not use it for permission to run tools: the app asks for that itself.',
  input_schema: {
    type: 'object',
    properties: {
      question: { type: 'string', description: 'One clear question' },
      options: { type: 'array', items: { type: 'string' }, description: '2-4 short choices (optional)' },
      multi_select: { type: 'boolean', description: 'Allow selecting multiple options (default false)' },
    },
    required: ['question'],
  },
};

const IMPACT_DEF = {
  name: 'impact',
  description: 'Before changing something shared, see what depends on it: target is a file path (relative to the project), a function/component/class name, a database model name (Prisma), or "cycles" for import cycles. Returns the files that import it (directly and through others), where a name is used, the API route callers, and the tests to run afterwards. A static map from imports and names, not proof: still run those tests.',
  input_schema: { type: 'object', properties: { target: { type: 'string', description: 'File path, symbol name, model name, or "cycles"' } }, required: ['target'] },
};

const CODE_SEARCH_DEF = {
  name: 'code_search',
  description: 'Ranked keyword search across the codebase when exact grep is not enough: splits camelCase/snake_case names and ranks files by how many of your words appear in file paths, function/class/type names, comments and code (e.g. "user authentication middleware", "stripe webhook invoice"). It matches words, not meaning: searching "login" does not find a function named signIn, so try two or three wordings when the first finds nothing.',
  input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Natural-language concepts or keywords' }, limit: { type: 'integer', description: 'Max files to return (default 12)' } }, required: ['query'] },
};

const AUDIT_DEF = {
  name: 'audit',
  description: 'Static security and performance audit of the project, by fixed rules (not guesses): secrets in code, SQL built from strings, eval, raw HTML from data, shell commands from request data, open CORS, cookies without httpOnly, plain passwords, TLS turned off, open redirects; database calls inside loops (N+1), blocking file calls in request code, unpaginated queries, very large files. Each finding has file:line, severity and a fix hint. Run it before finishing work that adds logins, forms, APIs or database code; fix every high finding. area: "security", "performance" or "all".',
  input_schema: { type: 'object', properties: { area: { type: 'string', enum: ['all', 'security', 'performance'] } } },
};

const FIND_BREAK_DEF = {
  name: 'find_breaking_change',
  description: 'When a check (tests, build, a script) fails after your changes in this request, find which changed file causes it: DROPs puts each changed file back to its state before this request, one at a time, runs the command, and then restores every file exactly as it is now. Use it before reverting anything, so you undo only the culprit. Give the failing command.',
  input_schema: { type: 'object', properties: { command: { type: 'string', description: 'The failing check, e.g. npm test' } }, required: ['command'] },
};

const CHAPTER_DEF = {
  name: 'mark_chapter',
  description: 'Start a new chapter in the conversation when the work moves to a clearly different phase (for example from investigating to building, or from building to verifying). The user sees a divider and a table of contents to jump between chapters. Use it sparingly: two to six times in a long task, never for every step, and not in short answers. title: a short noun phrase.',
  input_schema: { type: 'object', properties: { title: { type: 'string', description: 'Under 40 characters, e.g. "Checkout fix"' }, summary: { type: 'string', description: 'Optional one line' } }, required: ['title'] },
};

const APP_DEF = {
  name: 'app',
  description: 'Test a desktop app you are building (Electron) the way a user would: launch it, click, type, read what its window shows, take a screenshot, close it. It runs with its own empty data folder, so it never touches the user\'s real settings, and it is closed at the end of every request. Each step reports the window\'s text, interactive elements, messages, console errors and clicks that changed nothing, like the browser tool. Actions: launch {path?: the app folder, default the project}; click {target}; double_click {target}; hover {target}; drag {target, to}; fill {target, value}; select {target, value}; check {target}; press {key, target?}; wait {target? | seconds}; read; screenshot; close. target = visible text or label, "testid=<id>", or a CSS selector.',
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['launch', 'click', 'double_click', 'hover', 'drag', 'fill', 'select', 'check', 'press', 'wait', 'read', 'screenshot', 'close'] },
      path: { type: 'string', description: 'For launch: the app folder relative to the project (default ".")' },
      target: { type: 'string' }, value: { type: 'string' }, key: { type: 'string' }, seconds: { type: 'number' }, full: { type: 'boolean' },
      to: { type: 'string', description: 'For drag: where to drop it; or dx, dy in pixels' }, dx: { type: 'number' }, dy: { type: 'number' },
      width: { type: 'integer' }, height: { type: 'integer' },
      label: { type: 'string', description: 'For screenshot: a short caption to show the capture in the final chat gallery, such as Before — Home or After — Home.' },
      comparison_id: { type: 'string', description: 'For screenshot: reuse the same stable ID on Before and After captures of the same screen, theme and device.' },
    },
    required: ['action'],
  },
};

const COMPUTER_DEF = {
  name: 'computer',
  description: 'Use the apps on the user\'s Windows computer (Notepad, Excel, Paint, any desktop program) with the mouse and keyboard, when the user asks for something done in an app. Use the separate browser tool for public or local pages. Use the real signed-in browser only if the user asks to work in it or explicitly offers it for the site. Use app for an Electron app you are building. The user approves each desktop app first; system programs (Explorer, terminals, Settings, Task Manager, password managers) can never be used. DROPs never types passwords, card numbers or keys, asks the user before clicking anything like delete, send, pay or confirm, and stops if the user moves the mouse or presses Esc. Work like this: open or focus the app; read it (its controls with numbers and exact names: works with any model and does not move the mouse); click/type by element number or name; take a screenshot only when you need to see layout or the app has no readable controls, then use x,y in that screenshot\'s pixels. Check the result after each step. Actions: windows; open {app: name like "notepad" or a full path}; focus {app?, title?}; read; screenshot; click {element | target | x,y, button?, double?}; type {text, element? | target?, append?}; key {keys: e.g. "ctrl+s", "enter", "alt+f4"}; scroll {x, y, amount}; drag {x, y, x2, y2}; zoom {x, y, x2, y2}: a part of the latest screenshot in full size, for small text; wait {seconds, or target: a name to wait for, gone?: true}; steps {steps: [actions in order]}: several in one call, for when you know what comes next; it stops at the first that fails.',
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['windows', 'open', 'focus', 'read', 'screenshot', 'click', 'type', 'key', 'scroll', 'drag', 'zoom', 'wait', 'steps'] },
      steps: { type: 'array', items: { type: 'object' }, description: 'For steps: up to 20 actions, e.g. [{"action":"click","target":"Search"},{"action":"type","text":"cats"},{"action":"key","keys":"enter"}]' },
      gone: { type: 'boolean' },
      app: { type: 'string' }, title: { type: 'string' }, args: { type: 'string' },
      element: { type: 'integer', description: 'An element number from the latest read' },
      target: { type: 'string', description: 'An element\'s visible name, e.g. "Save"' },
      x: { type: 'number' }, y: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' },
      button: { type: 'string', enum: ['left', 'right', 'middle'] }, double: { type: 'boolean' },
      text: { type: 'string' }, append: { type: 'boolean', description: 'Type at the cursor instead of replacing the field' },
      keys: { type: 'string' }, amount: { type: 'number' }, seconds: { type: 'number' },
    },
    required: ['action'],
  },
};

const SKILL_DEF = {
  name: 'skill',
  description: 'Load a skill: written instructions for a kind of task (a house style, a release process, a checklist), listed under "Skills" in your instructions. Call it with the skill name before starting a task that matches its description, then follow it. A skill may point to its own files (templates, scripts): read them with {name, file}. A long one comes in parts: {name, part: 2} is the next.',
  input_schema: { type: 'object', properties: { name: { type: 'string' }, file: { type: 'string', description: 'A file inside the skill folder, e.g. "template.md"' }, part: { type: 'integer', description: 'Next part of a long skill or file' } }, required: ['name'] },
};

/** `skill` where skills may also come from the web (session.skillSearchOn). One tool, so the default set stays small. */
const SKILL_WEB_DEF = {
  ...SKILL_DEF,
  description: `${SKILL_DEF.description} It also gets skills from the web: {find: "two to five general words"} lists matches, then {install: "an id"} adds one after the user agrees. {install} also takes any link the user wants installed (skill, plugin, MCP server). Never put project names, code or private data in find.`,
  input_schema: { type: 'object', properties: { ...SKILL_DEF.input_schema.properties,
    find: { type: 'string', description: 'General words, e.g. "three.js animation"' },
    install: { type: 'string', description: '"owner/repo/skill" or a link' } } },
};

const DROPS_SETTINGS_DEF = {
  name: 'drops_settings',
  description: 'Show or change a setting of DROPs itself when the user asks for it (theme, language, text size, effort, notifications, checks, ...). Without name: every setting with its value and choices. Never change one the user did not ask about.',
  input_schema: { type: 'object', properties: { name: { type: 'string' }, value: { type: 'string', description: 'The new value; leave out to read it' } } },
};

const SCHEDULE_DEF = {
  name: 'schedule',
  description: 'Scheduled tasks: a prompt DROPs runs by itself later, in a new session of this project or in this chat ("every weekday at 9 run the tests and tell me what broke"). Use it only when the user asks for something to happen later or on a repeat. Creating, changing or deleting asks the user. Actions: list; create {name, prompt, repeat: once|minutes|hourly|daily|weekdays|weekly, every: 10-720 (minutes), time: "HH:MM", weekday: 0-6 (weekly, 0 = Sunday), at: "YYYY-MM-DDTHH:MM" (once), mode: ask|auto-edit, chat: "this" to go on in this chat with all it knows (long work in several rounds), "new" (default) for a fresh one}; change {id, and only the fields that become different, enabled: false to pause it}; delete {id}. For a new chat write the prompt so it stands alone: that session has none of this conversation.',
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'create', 'change', 'delete'] },
      enabled: { type: 'boolean' }, id: { type: 'string' }, name: { type: 'string' }, prompt: { type: 'string' },
      repeat: { type: 'string', enum: ['once', 'minutes', 'hourly', 'daily', 'weekdays', 'weekly'] }, every: { type: 'integer' },
      time: { type: 'string' }, weekday: { type: 'integer' }, at: { type: 'string' },
      mode: { type: 'string', enum: ['ask', 'auto-edit', 'spec'] },
      chat: { type: 'string', enum: ['new', 'this'] },
    },
    required: ['action'],
  },
};

const WRAP_UP_DEF = {
  name: 'wrap_up',
  description: 'Fill the optional "next step" box when a genuine user decision or branching choice is needed at the end of your turn; skip it for routine edits, short answers, or when your final message already wraps up. recap: one or two short sentences in the user\'s language saying what is now true and what is not done or not verified. ask: optional short question when a decision is needed. options: 2-3 context-aware choices in the user\'s language (1-5 words each, best choice first). After calling it, write your final message as usual.',
  input_schema: {
    type: 'object',
    properties: {
      recap: { type: 'string', description: 'Two or three short sentences: what is now true, what is not done or not verified.' },
      ask: { type: 'string', description: 'Optional short question or prompt for the next step.' },
      options: { type: 'array', items: { type: 'string' }, description: '2-3 plausible, reasonable follow-up recommendations (1-5 words each, in the user\'s language), best recommendation first. Clicking a button sends it as the user\'s reply.' },
    },
    required: ['recap', 'options'],
  },
};

const SAVE_PLAN_DEF = {
  name: 'save_plan',
  description: 'Record a complete, senior-engineer implementation plan with full analysis. Before calling this, inspect the codebase with read_file / code_search / find_references / impact so every file path, symbol name, data flow, and verification check is concrete and accurate. Include why this plan is chosen (rationale & trade-offs) and explicitly verify whether the plan meets every user goal (goalAlignment).',
  input_schema: {
    type: 'object',
    properties: {
      goal: { type: 'string', description: 'Clear summary of the target outcome, scope, and constraints' },
      rationale: { type: 'string', description: 'Why this plan: root problem being solved, motivation, alternatives considered, and why this approach was chosen' },
      goalAlignment: { type: 'string', description: 'Completeness & goal-coverage analysis: map each user requirement/goal to the planned steps and files, confirming whether the plan fully meets all goals and noting any assumptions or out-of-scope items' },
      architecture: { type: 'string', description: 'Concrete architecture: data/DB schema, API endpoints/contracts, state & auth flow, module boundaries, and dependency/impact analysis' },
      files: { type: 'array', items: { type: 'string' }, description: 'Exact relative file paths to create or modify' },
      steps: {
        type: 'array',
        items: {
          oneOf: [
            { type: 'string' },
            {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Stable task ID (1-40 chars: letters, digits, underscores, hyphens)' },
                content: { type: 'string', description: 'Short, scannable step title (5-12 words, max ~80 chars; avoid long comma-separated lists — put file/function details in files and architecture)' },
                dependsOn: { type: 'array', items: { type: 'string' }, description: 'IDs of prerequisite steps that must complete before this step' },
                acceptance: { type: 'string', description: 'Shell command or "Run check_requirement for <id>" that proves this step done' },
                files: { type: 'array', items: { type: 'string' }, description: 'Relative file paths this step will create or modify' },
              },
              required: ['content'],
            },
          ],
        },
        description: 'Ordered or dependency-aware steps (strings or objects with id, content, dependsOn, acceptance, files) — keep each step title concise (5-12 words) and put detailed file/function specifics in files and architecture',
      },
      risks: { type: 'array', items: { type: 'string' }, description: 'Key edge cases, security/concurrency/regression risks, and concrete mitigations' },
      verification: { type: 'string', description: 'Exact test/lint/typecheck commands, API assertions, and browser UI flows to verify everything works' },
    },
    required: ['goal', 'files', 'steps', 'verification'],
  },
};

const FIND_REFS_DEF = {
  name: 'find_references',
  description: 'IDE-grade Go-to-Definition and Find All References across the project: returns exact file:line locations where a function, class, type or variable is defined and used (AST-powered for TypeScript/JS).',
  input_schema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Exact symbol name' },
      file: { type: 'string', description: 'Optional relative path where the symbol is defined' },
    },
    required: ['name'],
  },
};

const TYPE_CHECK_DEF = {
  name: 'type_check',
  description: 'Fast in-memory TypeScript/JS project type & syntax check using the TypeScript LanguageService (no slow tsc spawn). Returns exact file:line diagnostics across the project or specific files.',
  input_schema: {
    type: 'object',
    properties: {
      files: { type: 'array', items: { type: 'string' }, description: 'Optional list of relative file paths to check (default: whole project)' },
    },
  },
};

const SWARM_DEF = {
  name: 'swarm',
  description: 'Shared peer-to-peer message board for coordinating multiple parallel agents/workers. Post updates, read messages from other workers, or check active board status.',
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['post', 'read', 'status'], description: 'Board action' },
      from: { type: 'string', description: 'Sender agent name (e.g. "lead" or "worker-1")' },
      to: { type: 'string', description: 'Optional recipient ("all" or specific worker)' },
      message: { type: 'string', description: 'Message content for action="post"' },
    },
    required: ['action'],
  },
};

const WORKFLOW_DEF = {
  name: 'run_workflow',
  description: 'Execute a staged multi-agent workflow: stages run sequentially, while tasks inside each stage run in parallel (with per-file locking for edit tasks).',
  input_schema: {
    type: 'object',
    properties: {
      stages: {
        type: 'array',
        maxItems: 10,
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            tasks: {
              type: 'array',
              maxItems: 20,
              items: {
                type: 'object',
                properties: {
                  description: { type: 'string' },
                  prompt: { type: 'string' },
                  mode: { type: 'string', enum: ['research', 'edit'] },
                },
                required: ['description', 'prompt'],
              },
            },
          },
          required: ['tasks'],
        },
      },
    },
    required: ['stages'],
  },
};

const IMAGE_GEN_DEF = {
  name: 'generate_image',
  description: 'Generate a PNG image from a text prompt (Gemini, OpenAI, or local OpenAI-compatible) and save it inside the project folder.',
  input_schema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Detailed visual prompt' },
      path: { type: 'string', description: 'Relative output path inside the project (e.g. "assets/hero.png")' },
      aspect_ratio: { type: 'string', description: 'Optional aspect ratio (e.g. "16:9", "1:1", "4:3")' },
      provider: { type: 'string', enum: ['auto', 'gemini', 'openai', 'local'], description: 'Optional image provider (default: auto)' },
    },
    required: ['prompt', 'path'],
  },
};

const LSP_QUERY_DEF = {
  name: 'lsp_query',
  description: 'Query a Language Server (TypeScript, Python, Go, Rust) for compiler-exact definition, references, hover type, or diagnostics at a file position.',
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['definition', 'references', 'hover', 'diagnostics', 'status'], description: 'LSP query type' },
      file: { type: 'string', description: 'Relative path to the source file' },
      line: { type: 'integer', description: '1-based line number (for definition, references, hover)' },
      character: { type: 'integer', description: '1-based column number (for definition, references, hover)' },
    },
    required: ['action'],
  },
};

const SHIP_CHECK_DEF = {
  name: 'ship_check',
  description: 'Is this branch ready to merge? Checks git branch/conflicts, leftover conflict markers, diff size, sensitive paths, test updates, security findings in changed files, `.drops/ship-policy.json`, and GitHub PR/CI checks (`gh`). Returns a verdict (`BLOCKED`, `NEEDS_FIX`, `NEEDS_HUMAN_REVIEW`, `READY_TO_APPROVE`), Risk (`LOW`/`MEDIUM`/`HIGH`), and exact blockers/warnings.',
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['check', 'comments', 'reply', 'watch', 'unwatch'], description: 'check (default), comments (read PR review comments), reply (post reply after approval), watch (only when the user asks: DROPs starts you again in this chat when a CI check of `pr` fails, it conflicts, or a project member comments; at most 3 times), unwatch' },
      base: { type: 'string', description: 'Optional base git ref to compare against (default: origin/main or main)' },
      include_ci: { type: 'boolean', description: 'Check open GitHub PR and CI status via `gh` (default true)' },
      pr: { type: 'number', description: 'PR number for comments/reply (optional) and watch/unwatch (required)' },
      comment_id: { type: 'number', description: 'Inline review comment ID for reply' },
      reply_body: { type: 'string', description: 'Reply text for reply' },
    },
  },
};

const OTHER_CHATS_DEF = {
  name: 'other_chats',
  description: 'Other chats of this project. search {query}: find an earlier chat by a word used in it ("we fixed this last week"). read {id}: what was asked and answered there. start {title, prompt}: give one large, separate piece of work to a new chat that works at the same time and reports back here; only for work on other files than yours, with a prompt that stands alone. tell {id, prompt}: go on in a chat you started, after its report: it still knows its work.',
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['search', 'read', 'start', 'tell'] },
      query: { type: 'string' }, id: { type: 'string' },
      title: { type: 'string' }, prompt: { type: 'string', description: 'Files, what to do, how to see that it is done' },
    },
    required: ['action'],
  },
};

const WATCH_WORK_DEF = {
  name: 'watch_work',
  description: 'Look after the work of another agent or program (Antigravity, Codex, a render, a long download): DROPs watches its log file or its folder without using you and starts you again when the work stands still, shows it is done, or takes too long. Then you check the result yourself.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'The log it writes, or the folder it works in' },
      name: { type: 'string', description: 'Short label' },
      quiet_minutes: { type: 'number', description: 'Nothing new for so long means it stands still (default 20)' },
      done_when: { type: 'string', description: 'Words in the log, or part of a file name in the folder, that show it is done' },
      max_hours: { type: 'number', description: 'Default 8' },
      stop: { type: 'boolean', description: 'End watching this path, or everything without a path' },
    },
  },
};

const USER_TERMINAL_DEF = {
  name: 'user_terminal',
  description: 'Read what is on screen in the terminals of the DROPs window, where the user types commands ("this error", "the command I just ran"). With command: type it there for them, when they ask for that; your own commands go to shell.',
  input_schema: { type: 'object', properties: { lines: { type: 'integer', description: 'Last N lines (default 80)' }, command: { type: 'string' }, title: { type: 'string', description: 'Which terminal' }, seconds: { type: 'integer', description: 'Wait for the end, default 10' } } },
};

const WIKI_DEF = {
  name: 'generate_wiki',
  description: 'Generate or update `.drops/wiki/ARCHITECTURE.md` automatically from the project codegraph, package manifests, dependency hubs, and linked workspace repositories.',
  input_schema: {
    type: 'object',
    properties: {},
  },
};

const VERIFY_BUILD_DEF = {
  name: 'verify_build',
  description: 'Auto-detect project verification scripts (lint, typecheck, check, test, build) at the project root and in affected nested packages. Run the same checks before and after a bug fix. Supports `runs > 1` for multi-run reliability / flake detection.',
  input_schema: {
    type: 'object',
    properties: {
      runs: { type: 'integer', description: 'Number of verification iterations (1-5, default 1; use 2-3 to detect flaky tests)' },
      files: { type: 'array', items: { type: 'string' }, description: 'Project-relative files to include in verification. Pass suspected files before editing to reproduce in their packages.' },
      stages: { type: 'array', items: { type: 'string' }, description: 'Optional subset of stages to run (e.g. ["lint", "typecheck", "test"])' },
    },
  },
};

const INSTALL_BIT_DEF = {
  name: 'install_bit',
  description: 'Install Bit Manager (the in-app resident maintainer under src/bit/ and bit.config.json) into this DROPs-built project. NEVER install automatically: this tool always asks the user for explicit approval first.',
  input_schema: {
    type: 'object',
    properties: {
      testCommand: { type: 'string', description: 'Host app test command (auto-detected if omitted)' },
      logFiles: { type: 'array', items: { type: 'string' }, description: 'Optional relative log file paths to watch' },
    },
  },
};

const RECORD_DECISION_DEF = {
  name: 'record_decision',
  description: 'Record an architectural or design decision in the project\'s Engineering Decision Ledger (.drops/decisions.jsonl). Call this whenever choosing a library, database, major pattern, or making a trade-off that future sessions must respect.',
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Short imperative title, e.g. "Use SQLite for local metadata"' },
      context: { type: 'string', description: 'Problem statement and context' },
      chosen: { type: 'string', description: 'Solution chosen and implemented' },
      rejected: { type: 'array', items: { type: 'string' }, description: 'Alternative options considered and rejected' },
      reasoning: { type: 'string', description: 'Why this option was chosen over alternatives' },
      affectedFiles: { type: 'array', items: { type: 'string' }, description: 'Relative paths of files/modules impacted' },
      supersedes: { type: 'string', description: 'Optional ID of an older ADR this replaces (e.g. "ADR-001")' },
    },
    required: ['title', 'context', 'chosen', 'reasoning'],
  },
};

const { VISUAL_DEF } = require('./visual');
const { SHOW_FILES_DEF } = require('./show-files');
const ALL = [VISUAL_DEF, SHOW_FILES_DEF, TASK_DEF, WEB_SEARCH_DEF, ASK_USER_DEF, IMPACT_DEF, CODE_SEARCH_DEF, FIND_REFS_DEF, TYPE_CHECK_DEF, LSP_QUERY_DEF, AUDIT_DEF, SHIP_CHECK_DEF, OTHER_CHATS_DEF, WATCH_WORK_DEF, USER_TERMINAL_DEF, WIKI_DEF, VERIFY_BUILD_DEF, FIND_BREAK_DEF, CHAPTER_DEF, APP_DEF, COMPUTER_DEF, SKILL_WEB_DEF, SCHEDULE_DEF, DROPS_SETTINGS_DEF, WRAP_UP_DEF, SAVE_PLAN_DEF, SWARM_DEF, WORKFLOW_DEF, IMAGE_GEN_DEF, INSTALL_BIT_DEF, RECORD_DECISION_DEF];
for (const d of ALL) tools.registerDef(d);

module.exports = { VISUAL_DEF, SHOW_FILES_DEF, TASK_DEF, WEB_SEARCH_DEF, ASK_USER_DEF, IMPACT_DEF, CODE_SEARCH_DEF, FIND_REFS_DEF, TYPE_CHECK_DEF, LSP_QUERY_DEF, AUDIT_DEF, SHIP_CHECK_DEF, OTHER_CHATS_DEF, WATCH_WORK_DEF, USER_TERMINAL_DEF, WIKI_DEF, VERIFY_BUILD_DEF, FIND_BREAK_DEF, CHAPTER_DEF, APP_DEF, COMPUTER_DEF, SKILL_DEF, SKILL_WEB_DEF, SCHEDULE_DEF, DROPS_SETTINGS_DEF, WRAP_UP_DEF, SAVE_PLAN_DEF, SWARM_DEF, WORKFLOW_DEF, IMAGE_GEN_DEF, INSTALL_BIT_DEF, RECORD_DECISION_DEF };
