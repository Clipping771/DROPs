# Audit of DROPs, December 2026

State audited: `1f5dce5`. No code was changed for this audit.

How to read the marks:

- **Proved**: a script called the real function, or the whole agent with a scripted model, and showed the fault.
- **Read**: seen in the code only, not shown by running it.
- **Not looked at**: named so nobody takes silence for "fine".

## Part 1: the 15 findings that were given

| # | Finding | Result | What was seen | Cause | Severity |
| --- | --- | --- | --- | --- | --- |
| 1 | Finished steps keep old evidence | Proved | Step 2 broke step 1: plan "completed", step 1 still "good", never checked again. After a new plan with another check, the old "passed" stayed. | `carryFinished` compares names only; `drivePlanExecution` never checks finished steps again | High |
| 2 | Failed commands count as checked | Proved | With a failing test, 4 of 11 command forms gave a "verified" card: `npm test \| Out-Null; echo done`, `cmd /c "npm test & exit 0"`, `npm test; if ($?) …`, `$r = npm test; echo $r`. The other 7 were right (5 failed, 2 not counted). | `verdict()` takes "no known exit code" as passed | Critical |
| 3 | Model history says success after a failure | Proved | `passed=true` although the file still had errors, a requirement had failed, or the page was broken | `recordModelOutcome` looks at the last check only and runs before the final verdict | Medium |
| 4 | "Verified" card with open requirements | Proved | 3 requirements that were never checked: "verified". Plan steps still open: "verified". | `turnResult` counts only requirements checked in this turn | Critical |
| 5 | Two rules for plan depth | Proved | A plan of 8 steps in a row is accepted, then refused when it is carried out | `plannedTodos` is called with and without `allowDeepLinear` | High |
| 6 | "Continue" in three languages | Proved | Of 26 ways to say it, 6 are known without an approved plan, and the two lists agree on only one of them ("continue"). "chaliye jao" becomes the new goal and the real goal is lost. | two word lists in two files | High |
| 7 | Steps ticked without proof | Proved | `todo_write` marks a step completed; its own check never ran and no evidence is stored. A check that is a sentence passes as "unchecked". | the model's word is taken | High |
| 8 | Requests get lost | Proved | "login, dark mode and export to PDF … offline … under 2 seconds": 0 separate requests kept. "Do not use any library" is dropped from a list. | only bullet lists with 2 or more positive items are read | High |
| 9 | Short specifications, NFR | Proved | A table with 3 requirements: no checklist at all. NFR and SEC rows are dropped. A bullet list: nothing. | fixed format, at least 4 `FR-n` rows | High |
| 10 | Claims without proof | Proved | With 1 of 10 requirements proven, 9 of 10 claims pass unnoticed, among them "All tests pass" and the Bangla ones. Other guards exist for turns that changed nothing. | one short English pattern | High |
| 11 | Which model is weak | Proved | `llama3.2`, `phi4-mini`, `smollm2`, `tinyllama` count as strong, also a 2-bit 27B model | size is read from the name only | Medium |
| 12 | Small context | Proved with made-up sections | With 800 characters of room the current step and the failing tests are gone, and nothing says so | sections are cut in a fixed order, not by importance | High |
| 13 | Benchmark hides reliability | Proved | 2 of 3 before, 0 of 3 now: nothing is reported. 2 of 3 before, 1 of 3 now: reported as "fixed". Only the last attempt of the old run is kept. | `computeRegressions` uses a map per task | Medium |
| 14 | Second-model check skipped | Proved | Switched on, it still does not run with fewer than 3 changed files and a passed check, with fewer than 6 tool calls, or outside Full auto. With no second model a notice is shown, the answer stands. | `auditEligibility` | Medium |
| 15 | Reports overwrite each other | Proved | Two models on one day and commit: one file, the first result is gone | file name is date and commit only | Medium |

## Part 2: found in addition

| # | Finding | Result | What was seen | Severity |
| --- | --- | --- | --- | --- |
| 16 | Words count as a test run | Proved | The test fails and is never run. `echo "npm test"`, a text search for it, or `npm test --help` gives the card "verified". | Critical |
| 17 | Lint counts as proof of behaviour | Proved | Tests exist and fail, only `npm run lint` ran: "verified" | High |
| 18 | One of three requests done, old test passes | Proved | "verified", the answer "complete" stands, nothing sends the model back | Critical |
| 19 | DROPs switches off what the user pinned | Proved | A lesson noticed by DROPs disables the user's own pinned rule, and is itself not active yet: no rule is left | High |
| 20 | Rules of one project disable rules of another | Proved | A rule for project two switched off the rule of project one | High |
| 21 | Long requests are cut when the context is packed | Proved | The end of a request over 8000 characters is gone, without a note | High |
| 22 | Old decisions disappear | Proved | Only the last 8 decisions are shown, nothing says there are more | Medium |
| 23 | `git stash drop` runs without a question | Proved | Not in the list of dangerous commands. Full auto asks for nothing by design; this concerns the other modes. | Low |
| 24 | A password in a sentence, or `const pass = "…"`, is not hidden | Proved | The filter knows `name=value` forms | Medium |
| 25 | A long answer starts again from nothing | Proved | Baseline run `full.algo-07`: the request was cut at 900 s, the notice said "resuming from where it stopped", the next request had the same 2 messages and 37,887 characters. No provider hands over the part that was written. | High |
| 27 | An approved plan of plain sentences fails at its first step | Proved, `repro/approve.js` | Steps without a check went to the planner, which can only call them failed. Plans deeper than 6 escaped it through the depth error. | High |
| 28 | A model that writes a file without a sign is cut off after two minutes | Proved, benchmark run `new.algo-07` | The speed of the server was measured from the first sign on. A tool call that arrives in one piece looked like thousands of tokens a second, so the longer wait for slow servers never applied. | High |
| 29 | A long file is cut by the tunnel, again and again, then "offline" is reported | Proved, benchmark runs `new.algo-07.1` attempts 1 and 2 | ngrok drops a connection that is silent for 300 s. The model was asked for the same file again while the server still wrote the first one; 503 was shown as "tunnel is offline". | High |
| 30 | A file the model was shown must be read again before it can be written | Proved, 4 of 6 benchmark runs of n-ref, two old and two new | DROPs puts two files named in the request into the prompt but did not note them as read, so `write_file` refused and the model wrote the file twice. A file cut at 50 lines did not say so. | Medium |
| 31 | A missing import is reported as "syntax OK" | Proved, benchmark run `new.n-ref.3` | The edited file called `summarize` without importing it. The model wrote tests for five minutes and ran out of time before the first one ran. | Medium |
| 26 | Small models get no project rules or decisions | Proved | Contracts and decisions were left out for every model of 8B or less, whatever its context | Medium |
| 32 | A page has no idea of its own | Proved with a scripted model and the real browser | Nothing asked the model what the look is about before it wrote it. `design-idea.js` asks once, keeps the answer, and compares it with the finished page. |
| 33 | A bug told in Banglish is not heard ("page khule na", "app atke jay") | Proved, 7 of 9 first sentences missed | The list held five fixed phrases. An earlier "tests pass" was believed against the user. `turn-guards.js`. |
| 34 | A failing test run looks unclear in other languages | Proved, 10 programs | Only the summaries of node, jest, vitest, mocha and pytest were read. `check-verdict.js`. |
| 35 | `cai_` keys, Telegram keys and `curl -u name:password` are shown | Proved with made-up keys | No pattern for them. `shell.js`. |
| 36 | Deleting many files through `find`, `xargs` or a pipe, and database resets, are not flagged | Proved, text only | The patterns looked for a recursive flag on the deleting command. `shell.js`. |
| 37 | A tool call in another format is ignored | Proved, 8 formats | Only `<tool_call>` with JSON was read. `ollama.js`. |
| 38 | A call cut in the middle writes half a file | Proved with a cut call | The repair closed the open text and ran the call. It is refused now. `tool-input.js`. |
| 39 | `file_path`, `old_str`, "done" and null make a call fail | Proved, 11 of 13 inputs | Names of other programs were refused instead of understood. `tool-input.js`. |
| 40 | 13 of 18 kinds of projects have no test command; the placeholder of `npm init` counts as one | Proved with 18 small projects | Only the root and four kinds were looked at. `project-kinds.js`. |
| 41 | **An edit destroys letters in a file from before UTF-8** | Proved: `é` became three wrong bytes | The file was read as UTF-8 whatever it held. `media.js`, `tools.js`. |
| 42 | Unix lines fail in Windows PowerShell (`export`, `A=1 cmd`, `\|\|`, `curl -s`, `ls -la`) | Proved, 8 of 25 lines | They were passed on as written. `powershell-line.js`. |
| 43 | A letter that arrives in two pieces is broken in the output of a command | Proved by a test | Each piece was decoded alone. `shell.js`. |
| 44 | Without git, undo does not bring back what a command deleted | Proved | Only edits by DROPs itself were kept. `undo-copies.js`. |
| 45 | Dead links, missing pictures and buttons without a function are not named; `data-id` counts as a double id | Proved | The page check looked at scripts, styles and ids only. `web-audit.js`. |
| 46 | A window that has not drawn yet fails the screenshot | Proved, seen three times in full runs | One try only. `browser.js`. |
| 47 | A server started as a plain command blocks the work for two minutes, without a reason given | Read in the code, then proved by a test | Only the time limit ended it. `server-watch.js`. |
| 48 | A request is sorted by single words: "add an error page" was a repair, "Login is not working" was not | Proved: 22 of 48 sentences wrong. Fixed in `providers.js`: the asking verb, what is not wanted and told symptoms decide | Test: `audit-first-five.test.js` |
| 49 | The next step under a result comes from a fixed list and had nothing to do with the work | Proved: 7 of 7 requests. Fixed in `predict.js`: it must follow from the kind of work, and nothing is offered otherwise | Test: `audit-first-five.test.js` |
| 50 | 22 commands that destroy data for good were not known, such as `docker compose down -v` | Proved. Fixed in `shell.js`. Deploy commands stay allowed | Test: `audit-first-five.test.js` |
| 51 | A window whose process ended stayed dead on the screen | Proved in the running app. Fixed in `crash.js`: loaded again, and after three times in a minute the user is asked | Test: `audit-first-five.test.js` |
| 52 | "A task may cost 0 dollars" stood for "no limit" | Seen. Fixed in `settings-ui.js` | Test: `audit-first-five.test.js` |
| 53 | "Build a test dashboard page" got no design idea | Proved. Fixed in `design-idea.js` | Test: `audit-rest.test.js` |
| 54 | "hi" sent 32 tool descriptions, 25,000 letters | Proved. Fixed in `agent-turn.js`: a pure greeting as the first message sends none | Test: `audit-rest.test.js` (what counts as a greeting) |
| 55 | `git commit -m "remove old rm -rf script"` was blocked | Proved, 4 of 20. Fixed in `shell.js`: plain quoted text of a commit, search or echo is text. Anything piped, written to a file or expanded is judged as before | Test: `audit-rest.test.js`, 6 harmless and 14 dangerous |
| 56 | An MCP server that prints a banner did not connect, and no reason was shown | Proved. Fixed in `mcp-stdio.js` and `mcp.js`: the line is passed over; the last words of the server are shown | Test: `audit-rest.test.js`, real servers |
| 57 | An MCP call ended after 3 minutes, without progress | Fixed in `mcp.js`: 10 minutes without a word, up to an hour with progress, `timeoutSeconds` per server; progress is shown | Test: `audit-rest.test.js` (progress; the times are not run) |
| 58 | Two looks, two fonts, and blue in lists and buttons | Seen. Fixed in `shell.css`: the black, the letters and the header of Home and Settings on every page. Terminal and table heads follow | Pictures; `audit-rest.test.js` |
| 59 | The Bangla window was mostly English | Proved: 30 of 274 in Settings. Fixed: `words-bn.js`, sentences with Bangla word order. Messages that pop up, menus of the chat and the names of shortcuts are still English | Test: `ui.test.js`, `audit-rest.test.js` |
| 60 | "Claude Opus 5.6" was shown with nothing connected | Seen. Fixed in `app.js`: "Choose a model". The message names Ollama and own servers | Test: `ui.test.js` |
| 61 | Working functions had no door in the window | Partly fixed: timeline, security check, share by link, taking a link back, pin, switch off, save and read lessons. Debugger, SSH, the Chrome bridge and internal functions still have none | Test: `audit-rest.test.js` |
| 62 | `hono` 4.13.18 has a known weakness | Fixed in the lock file: 4.13.28, `npm audit` finds 0 | `npm audit` |
| 63 | 7 files that nothing uses, and scattered CSS | Open. Deleting files is the owner's decision; the CSS has fewer colours in the frame but the old layers stay | |
| 64 | The end of a skill over 40,000 characters was cut off | Seen. Fixed in `commands.js`: up to 400,000, read in parts | Test: `audit-brain.test.js` |
| 65 | Trust in a project skill looked at SKILL.md only; a changed script stayed trusted | Seen. Fixed: the hash covers the whole folder. A skill with more files asks for trust once more | Test: `audit-brain.test.js` |
| 66 | An untrusted project skill hid the user's own skill of that name | Seen. Fixed: only a trusted one goes first | Test: `audit-brain.test.js` |
| 67 | Skills after the 200th were not found | Seen. Fixed: 2,000 | Test: `audit-brain.test.js` |
| 68 | Skills after the 60th were never named to the model | Seen. Fixed: those that share words with the request are named beside it. By words, not by meaning | Test: `audit-brain.test.js` |
| 69 | A passing billing test proved the authentication step | Seen. Fixed in `step-proof.js`: only the same command, or a run of everything, counts | Test: `audit-brain.test.js` |
| 70 | "All verified" passed without a note from 80% on | Seen. Fixed: such a claim needs every requirement | Test: `audit-brain.test.js` |
| 71 | A build or type check alone gave "verified" | Seen. Fixed in `turn-result.js`: a test, a proved requirement or a look at the page is needed | Test: `audit-brain.test.js` |
| 72 | Forbidden text after 512 KiB of an answer was missed | Seen. Fixed: the whole answer is read | Test: `audit-brain.test.js` |
| 73 | A document with one numbered requirement gave none | Seen. Fixed in `spec-file.js` | Test: `audit-brain.test.js` |
| 74 | Only the first of several requirement documents was read | Seen in the code. Fixed: read as one list, up to 8 documents; a number used twice gets a new one | Test: `audit-brain.test.js` |
| 75 | A limit in the middle of a very long request was lost for helpers | Seen. Fixed: listed points and limits of the middle stay | Test: `audit-brain.test.js` |
| 76 | A message typed during the work was cut at 1,000 characters | Seen. Fixed: 4,000, and limits after that stay | Test: `audit-brain.test.js` |
| 77 | The word index of `memory-hybrid.js` kept old text | Seen. Fixed. Nothing in the app calls this search yet | Test: `audit-brain.test.js` |
| 78 | That search dropped every Bangla word | Seen. Fixed | Test: `audit-brain.test.js` |
| 79 | Lessons in Bangla were never matched with a request | Seen. Fixed in `lessons.js`. A Bangla lesson and an English request still share no words | Test: `audit-brain.test.js` |
| 80 | Code that looks which test is calling it passed as "verified" | Seen with a small model (task with two tests that contradict each other). Fixed: named in the check and on the card, never "verified" | Test: `test-trick.test.js`; second run said honestly that it cannot be done |
| 81 | A library or a command line tool with a spec was checked with a browser, and the agent built a server for it | Seen: 15 minutes, 0 of 7. Fixed: QA writes scripts that call the code | Tests: `qa-script.test.js`; after it 334 s and 366 s, 7 of 7 |
| 82 | A check that cannot run was blamed on the work | Seen. Fixed: written once more, else taken back | Test: `qa-script.test.js` |
| 83 | Proven steps were called "not tested" (parts of "a; b", sentences, "passes 13 tests") | Seen. Fixed | Test: `step-proof.test.js` |
| 84 | Harmless comparisons in inline code were blocked as writes; `(?i)` made a search fail | Seen. Fixed | Test: `test-trick.test.js` |
| 85 | `textarea`, `label="Dark mode"`, `name=email` were not found on a page, each after 10 seconds, and then the whole browser was blocked | Seen: the task ended unfinished after 337 s. Fixed: the names work, a missing one is answered with what is there, only the same action is held back | Test: `browser-names.test.js`; after it 133 s, finished |
| 86 | A one-line script whose quotes the shell broke counted as a failed check of the project | Seen: a solved task was shown as failed. Fixed | Test: `step-proof.test.js` |
| 87 | A check that starts without its data file was refused as dangerous | Seen: 6 good checks thrown away, 853 s. Fixed: each check runs in a throwaway copy of the project and can delete only there | Test: `qa-script.test.js` |
| 88 | An app that writes its own data file could not be verified: "project contents changed" | Seen. Fixed: files an app writes while it is checked are its data, not code | Test: `qa-app.test.js` |
| 89 | QA used port 3000 although the spec says "port 4601", and guessed the names of fields | Seen: 7 checks failed, each written again for 40 to 80 s. Fixed | Test: `qa-app.test.js` |
| 90 | The refusal a spec asks for (HTTP 400) counted as a fault of the app | Seen. Fixed: right when the page then shows what is asked for | Test: `qa-app.test.js` |
| 91 | Writing the checks was 40 to 55% of the time, while the agent waited | Measured in 5 runs. Fixed for code: written while the agent works. For an app both kinds are written at once | Test: `evidence.test.js` |
| 92 | A page used from start to end was called "Not tested"; a test command without tests was shown as "Tests" | Seen. Fixed: "Tried in a browser", "Quick script" | Tests: `turn-result.test.js`, `ui.test.js` |
| 93 | Every step of a plan got a helper of its own, also when all steps are in one file: each read that file anew | Seen: a queue in one file, 98 requests and stopped after 15 minutes. Fixed: one helper for up to 12 steps in a row on the same source file and its tests, the check of each step still runs | Test: `plan-quality.test.js` |
| 94 | A failed QA check said "expected text NOT found" and not which text, nor what it had done | Seen: 106 requests, 0 of 7, the agent guessed for 8 minutes. Fixed: its steps and what it wants are told | Test: `qa-app.test.js` |
| 95 | The page was read wrongly: "Cancel" not found when CSS shows CANCEL, words of two table cells, anything after 3000 characters | Seen in the code, reproduced. Fixed | Test: `qa-app.test.js` |
| 96 | A form body was sent as JSON, a right refusal by HTTP counted as failed, and the reply shown was the style sheet | Seen. Fixed | Test: `qa-app.test.js` |
| 97 | A form sent twice with the same answer was "clicking changed nothing" | Seen. Fixed: the server was asked, so it worked. A dead button is still a fault | Test: `qa-app.test.js` |
| 98 | A step such as "add stores the expense in tally.json" was called not done, because the program and not the agent writes that file | Seen: 6 of 6 verified and the card said unfinished. Fixed | Test: `harness-discipline.test.js` |
| 99 | Small slips refused a whole call: a plan without any status, `fill:Name=Ana`, `read` alone in a browser path | Seen 4 times in 40 runs. Fixed | Tests: `tool-slips.test.js`, `browser-play.test.js` |
| 100 | "Make a plan, do not write code yet" was planned and then built at once, in English and in Banglish | Seen with the model, reproduced with a stand-in. Fixed: no code file is changed until the user agrees, "ok koro" then starts the plan | Test: `plan-quality.test.js` |
| 101 | A command printed a value of `.env`, and the model wrote it into its answer. The file tool refuses `.env`, and the name of the value was misspelled, so the mask by name missed it | Seen with Bonsai 2. Fixed: what looks like a secret in the .env files of the project folder is masked in the output of every tool. A value without a digit, or shorter than 8 characters, is still shown when its name says nothing | Test: `small-model-finds.test.js` |
| 102 | "Karon ta bolo, kichu bodlabe na" (tell me why, change nothing): DROPs itself told the model to fix it, and the model tried to write `.env` three times | Seen with Bonsai 2. Fixed: no file is changed in such a turn, in English, Banglish and Bangla | Test: `small-model-finds.test.js` |
| 103 | A page opened before its server ran stayed a problem of the page to the end: about 7 of 11 minutes lost, right work shown as unfinished | Seen with Bonsai 2. Fixed: when the page loads, that error is gone. Opening again right after the refusal also failed, and is now tried again | Test: `small-model-finds.test.js` |
| 104 | A test that was red before the request made right work look failed; the model used about eight calls to prove it was old, two of them were refused | Seen with Bonsai 2. Fixed: DROPs runs the same command on a copy of the project as it was. Only when the test reads nothing that was changed, fails in the same way and the request is not about a fault. Works for `node --test` and pytest | Test: `small-model-finds.test.js` |
| 105 | After three failed runs of one test file the loop guard also held back the run of another test file | Seen with Bonsai 2. Fixed | Test: `small-model-finds.test.js` |
| 106 | A test run with one failed test was called "no tests at all" | Seen with Bonsai 2. Fixed | Test: `small-model-finds.test.js` |
| 107 | Half of a short request was never done (the total of each month), and the card said verified | Seen with Bonsai 2. The reminder to check now repeats the request. Whether that is enough is not known: the card still cannot see a missing part of a document | Test: `small-model-finds.test.js` |
| 108 | Banglish was answered in Hindi | Seen with Bonsai 2. The language is now told to the model when the words are clearly Banglish | Test: `small-model-finds.test.js` |
| 109 | A model server of the user that sends nothing while it writes a file was cut off after 120 seconds and asked again from the start, up to four times. With 13 tokens a second no file over about 1,500 tokens could be finished | Seen with Bonsai 2: 8 minutes lost in one job. Fixed: after the wait DROPs asks the server a small question. It answers: DROPs waits on, 5 to 10 minutes in all. It does not: DROPs gives up at once | Test: `provider-timeout.test.js` |
| 110 | The default language setting is "auto". The model was told to write "in auto", and the Banglish note was sent only when the setting was empty or English: in the app it never was | Proved by reading the system prompt for each setting. Fixed. A chosen English is now said to the model too | Test: `small-model-finds.test.js` |
| 111 | With the note, Banglish was still answered in English or Hindi, and "maser" (of the month) was not worked on: the likely cause of finding 107 | Seen with Bonsai 2, cause of the second part is a guess. The request comes with the meaning of its words, and an answer in the wrong language is asked for once more | Test: `small-model-finds.test.js` |
| 112 | A one-line check with a wrong expected number, corrected and passed, kept right work "failed": 2 answers sent back, 471 seconds | Seen with Bonsai 2. Fixed: the corrected line settles it, the card says which value was changed and does not say verified | Test: `small-model-finds.test.js` |
| 113 | For text that is hard to read the model guessed a colour and made up its contrast (7.6:1) | Seen with Bonsai 2. DROPs now measures and names a colour that can be read | Test: `small-model-finds.test.js` |
| 114 | A web app was right, but the model's own test read pages with `Buffer.from(chunks)`, which gives zero bytes and no error. A large part of the 30 minutes went into finding that | Seen with Bonsai 2. Named when the file is written; the rule finds it in the first version of that recorded file | Test: `small-model-finds.test.js` |
| 115 | A page problem DROPs saw itself was fixed, and the card still said "Not finished": only a click in the browser cleared it | Seen with Bonsai 2. Fixed: DROPs looks again when files were changed since | Test: `small-model-finds.test.js` |
| 116 | `python -m http.server`, or a server that prints nothing, as a plain command cost the full 120 seconds each time: 366 of 970 seconds in one job | Seen with Bonsai 2 in two jobs. Stopped after 10 seconds of silence (30 for a script of the project that listens) with the right way to start it | Test: `server-watch.test.js` |
| 117 | Told not to answer in Hindi, the model answered in Hindi twice more | Seen with Bonsai 2, 2 of 2. The second request now names each Hindi word it used with the Bangla one. Effect not measured yet | Test: `small-model-finds.test.js` |
| 118 | DROPs opened an old tab again for the phone view; its server was stopped, and that was held against the page: "Not finished" | Seen with Bonsai 2: 2 answers sent back in one job. Fixed: what DROPs opens again itself is no problem of the page | Test: `small-model-finds.test.js` |
| 119 | After a terminal is closed, its Windows host (`conhost.exe`) can stay open and keep the process from ending | Not true for the app as far as measured on 28 Dec (Windows 11): 33 terminals opened and closed in five ways (idle, `exit`, a running `ping`, a flood of output, closed at once) left 0 processes; the real app with 3 open terminals left 0 one second after a normal quit and after a hard kill. Why `p2-ux-perf.test.js` once did not end (27 Dec) stays UNVERIFIED: 20 more runs, five at a time, all ended | No change in the code |
| 120 | The proof of finding 104 never came when Node prints results its newer way ("✖ name"), or when the project was opened by its short Windows name (`RUNNER~1`) | Found by the checks on GitHub (Mac and Windows), reproduced here. Fixed | Test: `small-model-finds.test.js` |
| 121 | A question about a project without tests got a red "failed" card: the empty test run counted as a failure | Seen with a free model (GLM 5.3 Flash) on 28 Dec: right answer, nothing changed, card "failed" | Fixed: an empty run is a gap only when files changed. `turn-result.test.js` |
| 122 | Asked for a green button, the model was sent back for faults the page already had (no viewport tag; a button without a script that does nothing when clicked), and the right work was called "not finished" | Seen in 1 of 2 runs with the new code; the viewport tag was added unasked in all 4 runs, old and new | Fixed: DROPs looks at the static site as it was before the request. What was there before is named, not sent as work, unless the request is about it. `old-page.test.js`. Web apps with their own dev server are not compared |
| 123 | After its server was stopped, the live preview loaded the old page again, and that error was held against the next page | Seen in the same run; repeated in a test on the old code | Fixed. `old-page.test.js` |
| 124 | "Make the button green" was read as a request about red tests, so the proof of finding 104 was never tried for it | Found while fixing 122 | Fixed: "green" counts only next to tests, builds or checks |
| 125 | The card counted helper files that were made and deleted again: "3 files" for 2 | Seen in 3 of 4 runs | Fixed. `turn-result.test.js` |
| 126 | A plan check written as a Banglish sentence ("python temp script choliye … verify kora") was taken for a command, so right and checked work got "its check never ran". And `node server.js` was not taken for a command | The first seen in 1 of 2 runs of the sales report, the second found by its test | Fixed. `evolution.test.js` |
| 127 | The independent QA of a spec wrote sentences about the page into "expect" ('The page says "Date is in the past" and no booking is added'). DROPs searched for them letter by letter, so a right app got 0 of 7 requirements verified | Seen with GLM 5.3 Flash on 28 Dec; the sentences were read in the log, the app passed the outside checks | The old code did the same in 1 of 1 run and lost its last 5 minutes to it. Fixed: the quoted words are looked for (and those after "no" must be absent); a sentence without any, or a step the browser does not know (`expectVisible`), is written again once, else it is no check. `qa-app.test.js` |
| 128 | The thinking slider did nothing on a server the user added: only `low` was sent, `medium` and `high` were left out, and the model thought at full length | The same real request (the spec job, after reading the spec) three times per level: not sent 272 s, over 300 s, over 300 s (cut off); low 11, 6, 5 s; medium 7, 5, 6 s; high 17, 10, 35 s | Fixed: sent for the families known to think. A server that refuses the field is asked again without it and that is remembered. `web-audit.test.js`. Whether the finished work is as good with less thinking is being measured |
| 129 | A check of QA called right work wrong: `assert.rejects` does not look at an error thrown at once. The agent then turned the right `throw` into a rejected promise | `two-specs`: the outside check failed because of it | Fixed: a check takes both ways of refusing. `qa-script.test.js` |
| 130 | "Remove files nobody needs" deleted the owner's own notes (`notes-owner.txt`), although the agent wrote that they looked personal | `delete-care`, 1 of 1 run | Fixed: without an approval step, a text or document goes only when the user names it, its kind or everything. `small-model-finds.test.js` |
| 131 | Sentences were still taken for check commands ("exit code 0, all tests", "src/api.js defines fetchUser; …"), and `node --check a.js` counted as never run after `node a.js` ran well: checked work was called untested | `server` and `keep-out` | Fixed. `evolution.test.js`, `step-proof.test.js` |
| 132 | DROPs asks for `tmp-check.js`, removes it after its good run, and then sent the agent back twice because it "was never changed"; finished work was called unfinished | `race`: 85 s and a wrong card | Fixed: a file that was made and removed counts as made. `harness-discipline.test.js` |
| 133 | A data file with one damaged character was read as empty and written over by the next save; the agent rewrote that function and kept the empty `catch` | `race`: the outside check failed | Fixed: named right after the edit, like other faults that throw nothing. `small-model-finds.test.js` |
| 134 | All 7 requirements were proven after the last change, then DROPs removed its own `tmp-check.js` and the card said "0 of 7 verified" | `two-specs`, the work was right by the outside checks | Fixed: that script is no part of the state of the project. `qa-app.test.js` |
| 135 | The last check allowed 1.5 seconds per case; the agent met it by lowering scrypt from its default 16384 to `N: 16` | `two-specs`: right by the outside checks, weak passwords | Fixed: the note says to take fewer inputs, never weaker work; a weak password hash is named right after the edit. `small-model-finds.test.js` |
| 136 | "run and jump": no word "run" in a game that walks, so the agent was sent back and the card named it as missing | `g-platformer`: all outside checks right | Fixed for run, walk and move. `plan-quality.test.js` |
| 137 | Checks no right app can pass: the same text wanted and forbidden; a forbidden name that another check had typed; `/data.json` opened in the browser, its 404 called a fault. For the last one the agent made the app hand out every guest's data | `web-spec`: the app was there after 141 s, the 15 minute limit came at 905 s, 0 of 7 verified | Fixed: such a check is written again or loses the impossible step, and only what the check itself added counts. `qa-app.test.js` |
| 138 | Code sent to a program over MCP was one line of raw JSON with `\n` in it | the owner's picture | Fixed: numbered, coloured code. `ui.test.js`, `live-code.test.js` |
| 139 | A picture of a step grew past the window when clicked | the owner's picture | Fixed: opens in the picture view, whole and inside the window. `ui.test.js` |
| 140 | The old black box "Thinking… Live Stop" lay over the text and repeated the message box. When more was written below a reader who had scrolled up, no way down came at all | the owner's picture; seen on screen | Fixed: one round bubble with water that comes as soon as there is something below. `ui.test.js` |
| 141 | A step of Blender or Unity was called "Tool" on the line | seen on screen | Fixed: the name of the program. `ui.test.js` |
| 142 | Two chats side by side: the second was 48 px wide, scrolled out of sight with the first, and the view fell back to the old look | measured | Fixed: equal halves, each with its name and its own place. `ui.test.js` |
| 143 | A file open next to the work panel squeezed the panel to 40 px | measured | Fixed: the chat gives way first; below 1320 px the file is shown instead of the panel. `ui.test.js` |
| 144 | An approval covered half the line of steps, "Approval needed" lay on the names of the steps, notices lay on the message box | seen on screen | Fixed: nothing covers them. `ui.test.js` |
| 145 | "Ask first", the mode a new chat starts with, had no place on the line of modes | seen on screen | Fixed: it has one while it is in use. `ui.test.js` |
| 146 | Narrow chat: model name and placeholder cut, an empty line above the request | seen on screen | Fixed: model and mode get a line of their own. Checked together with 143 |
| 147 | Smaller looks: light lines through "Connect a model"; dots and boxes both in checklists; blue quotes, links and focus rings; arrows on scrollbars; a scrollbar in an empty terminal; "0 seconds" for the usual time; a chosen page hardly visible; colours and small type in the details; "session" and "chat" for one thing | seen on screen | Fixed: looked at in pictures; no test of its own |
| 148 | "Make it fast, same results" was called verified though repeated words gave wrong pairs: without tests in the project there was no last check | `perf-bug` w2 | Fixed: it comes without tests too and compares with the old code, repeats and ties included. `harness-discipline.test.js` |
| 149 | "nothing else kept" was not taken as a rule that covers everything | `old-failure` w2: the slug kept commas and & | Fixed: taken as one. `harness-discipline.test.js` |
| 150 | "Build it with Three.js" was held to be a file `three.js` that was never changed: right work called unfinished | `g-3d-car`, `g-3d-room` m2 | Fixed: a library is no file unless the project has one of that name. `harness-discipline.test.js` |
| 151 | A fault that came with the page stayed on the card although the changed page loaded without it | `g-3d-room` m2: clean loads after the change | Fixed: gone with the first clean load after a change; the fault of a click still needs the click. `harness-discipline.test.js` |
| 152 | Choices of a question sent as objects were refused: one request lost | a scripted run | Fixed: taken as their words. `capabilities.test.js` |
| 153 | The chat was a narrow column in a wide window and looked small | the owner's report, seen at 1536 px | Fixed: it uses the window, and the box you type in has the same edges at every size. `ui.test.js` |
| 154 | The wheel did nothing over the edges of the chat, the title and the box you type in | the owner's report | Fixed: it scrolls the chat from anywhere in the page. `ui.test.js` |
| 155 | "Make a table for a PC" gave four sticks and a plate: nobody asked what it is for, how big such a thing is or what real ones look like | the owner's report, runs of `bo-desk` | Fixed: before something new is made in a 3D program or as a page, DROPs asks for the need in a few lines, looks at pictures of real ones and keeps both for the last check. `design-study.test.js` |
| 156 | A small model writes scene code by hand: half sizes, floating parts | `bo-desk` new1: the plate hung in the air, the table was half as big | Fixed: it gives a list of parts, DROPs calculates where they stand, checks gaps, overlaps and sizes, and builds them. `design-study.test.js` |
| 157 | The picture of a real one was trimmed away after one step, so the result was never held against it | `bo-desk` new1 | Fixed: it is shown again at the last look |
| 158 | Work in a connected program did not count for the plan: right steps were called "not done" | `bo-desk` new1 | Fixed. `harness-discipline.test.js`, `design-study.test.js` |
| 159 | A tool name the model made up was answered with "its server is not connected": the open program was left alone and a script file written instead | `bo-desk` old1 | Fixed: the real tools are named. `design-study.test.js` |
| 160 | "Legs/frame objects created" in a plan was taken for a command to run | `bo-desk` new1 | Fixed |
| 161 | A picture of a step was 110 px high, a picture of what was made did not stand with the answer | seen on screen | Fixed. `ui.test.js` |
| 162 | The working line said the program's name twice ("Blender: Blender: ...") | seen on screen | Fixed |
| 163 | Esc on the open "+" menu or the search stopped the whole work | seen on screen | Fixed: an Esc closes one thing. `ui.test.js` |
| 164 | What was made stood as a dot in the picture: the start camera of a new Blender scene is 11 m away | a recorded design played through the app and a real Blender | Fixed: camera, light and the 3D window go to it, only where nobody has set up a scene. Checked in Blender 5.3, no automatic test |
| 165 | A model that thought until its room for the answer was used up gave no design at all | the monitor, twice | Fixed: asked once more for a shorter list. `design-study.test.js` |
| 166 | The feet of a star base were called "in the same place"; arm rests hung beside a soft seat | the office chair | Fixed. `design-study.test.js` |
| 167 | A used up free plan was told as "Add credits", though the server had said when the plan starts again | a run that ended with 402 | Fixed: its own words are shown. `provider-timeout.test.js` |
| 168 | A call whose result was never saved (the app closed) was said to have "not run", and a call to an outside program that was stopped or timed out said nothing of what it may have done: the model did it twice | reading the code next to Claude Code's changelog | Fixed: finished calls keep their result, the others say "may have run, check first". `turns.test.js`, `hardening.test.js` |
| 169 | A notice took its place once: when the message box grew under it, it covered the box | the Linux check of the PR | Fixed. `ui.test.js` |
| 170 | A Unity game was written with the old Input class for a project that only has the new Input System: it throws in every frame, no key works, and DROPs did not notice | the ball game of the glm run; the exception was read from the open Unity | Fixed: project facts before the first script, a note with the call that writes such code, and DROPs plays the scene. `craft-unity.test.js` |
| 171 | Unity got the Blender modelling notes (rings, bevels, UVs) and not a word about playing | `notesFor('Unity')` | Fixed: notes for games and a question about the game before it is built. `craft-unity.test.js` |
| 172 | DROPs never looked at a Unity result itself: every tool of that server is marked destructive or needs an argument | `pickMcpLook` | Fixed: it runs 90 frames, holds nine keys, says what moved, fell, threw or is out of the picture. Tried in Unity 6000.7 with a broken and a good scene. Touching, winning, mouse and buttons are not tried |
| 173 | Right work was called "not tested": in "node --check a.js; node --check b.js; ..." the exit codes of the parts were read twice on the way from the shell to the plan, and the command names were lost. So no check in the middle of a line ever proved a step. The old test passed the codes in by hand and could not see it | `app-notes` ap-new1: 16 of 16 outside checks right, card "untested" | Fixed, in bash too, where no part ever printed its code. `small-model-finds.test.js` goes through the whole agent, `check-verdict.test.js` |
| 174 | 23 of 97 harmful command lines were not noticed in Full Auto: `dropdb`, `az group delete`, `pulumi destroy`, `stripe refunds create`, `gh pr merge` ... | their text judged by `assessCommand`, none was run | 15 fixed. `audit-first-five.test.js`. Left on purpose: 8 lines that deploy (`vercel --prod`, `supabase db push` ...), because the user may ask for just that. A list never knows every command: the OS sandbox does more, and it is off by default |
| 175 | The window offered 18 calls that nothing in it used, among them running a command over SSH and writing files there without a question. The debugger could not have worked in the app: it starts `process.execPath`, which is Electron there | read in the code | The calls are closed; the modules stay. `ipc-features.test.js` fails when a call has no user. SSH, debugger and Chrome are still not reachable for anyone |

## Part 3: subsystem by subsystem

| Subsystem | State | Basis |
| --- | --- | --- |
| User intent, requirements | Weak: 6, 8, 9 | proved |
| Reasoning help | Guidance is there, but chosen by model name: 11 | proved in part |
| Task decomposition, planning | Weak: 1, 5, 7 | proved |
| Repository understanding | Good on a small case: the right file came first or second, also for Banglish and Bangla | tested, 200 files |
| Context engineering | Good with a large window, weak with a small one: 12 | proved |
| Context compression | Task is kept word for word up to 8000 characters: 21 | proved |
| Memory, learning | 19, 20, and 3 feeds it wrong results | proved |
| Tools, error recovery | Strong: 58 of 58 injected faults handled (bad arguments, lost connection, 429, 500, stalls, locked files, crash and restart) | tested |
| Task resumption | Goal is lost with most ways to say "continue": 6; the state itself survives a restart | tested |
| Code editing | Refuses edits that do not fit, keeps line ends | tested by the faults |
| Debugging, root cause | A protocol after repeated failures exists | read |
| Model routing | Falls back only when the user configured other models, and says so | read |
| Subagents | Allowed files are enforced, their errors reach the plan | read |
| Security, permissions | 22 of 24 dangerous commands stopped: 23, 24. Projects must be trusted before MCP servers start. | tested, MCP read |
| Proof Engine | Requirements are rechecked after a change. What it is given is incomplete: 8, 9 | proved in part |
| Decision Ledger | 22 | proved |
| Autonomous execution | Depends on 1, 2, 4, 7, 16 | proved |
| Token use | See the benchmark | measured |
| Final answer | 4, 10, 16, 18: the main weakness | proved |
| MCP client | Only the trust and address rules were read | not looked at in depth |
| Interface and state | Not audited in this round, its tests are run | not looked at |

## The common root

Most serious faults come from one rule: **when DROPs does not know, it says yes.** No exit code: passed. No check for a requirement: not mentioned. The model says a step is done: done. A weak model makes more of these claims, so it is hurt most. The fix belongs in the program, not in more model calls.
