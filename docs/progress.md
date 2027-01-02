# Progress of the brain mission

Read this first in every new session.

## Done
- Branch `feat/brain-mission` from `1f5dce5`. The baseline runs on a separate frozen copy.
- The 15 given findings: all proved. 9 more found. See `audit.md`.
- Fault injection against `1f5dce5`: 58 of 58 handled.
- Benchmark built and frozen outside the repository. 13 tasks, conditions A (small loop) and B (DROPs at `1f5dce5`), 3 runs each. Every hidden check fails on the untouched project and passes on a reference answer.

- Fixes, group 1, false "verified" (owner said go on 26 December, before the baseline ended):
  - 2 and 16: only a check that ran and whose result was seen counts.
  - 4, 17 and 18: open requirements, open plan steps, listed requests without a trace, or a lint alone give no "verified".
  - 10: claims that everything is done are recognised in English, Banglish and Bangla.
  - Evidence: `tests/honest-card.test.js` (whole agent, scripted model) fails on `1f5dce5` for 5 of 5 command forms and passes now. Core 993 passed, 0 failed. Faults 58 of 58. Types and lint clean.
  - Not proved yet: the effect with the real model. That is condition C of the benchmark.

- Fixes, group 2, requests that get lost:
  - 6: one list decides what "continue" means in English, Banglish and Bangla, for the request and for the plan.
  - 8: parts named in passing and `a)` lists are kept and checked on the card; prohibitions are kept as limits.
  - 9: `spec-file.js` reads short tables, lists, SEC, REQ and NFR ids, and plain bullet points.
  - 21: a long request keeps both ends and its listed points when old messages are packed; a note says what is left out.
  - Evidence: `plan-quality`, `spec-file` and `honest-card` tests. Core (CI list, 105 files) 985 passed, 0 failed, 4 skipped. The `app` and `desktop` files ran apart. Faults 58 of 58. UI tests not run yet.
  - Limit: parts named in passing are found from three short ones up. The effect with the real model is not measured.

- Fixes, group 3, the plan:
  - 1: before the end every finished step whose check has not passed since the last change is checked again; one that broke is repaired, at most twice. A new plan with another check runs that check before trusting old work.
  - 5: the depth of a plan is judged once, when it is saved. A long chain keeps its steps, files and checks.
  - 7: `step-proof.js` compares a tick with the commands that ran. A missing or failed check is told to the model and named on the card. A plan step that names files of which none exists is not finished.
  - Evidence: 5 new whole-agent tests fail on `1f5dce5` and pass now. Core (all 108 files) 1004 passed, 0 failed, 5 skipped. Faults 58 of 58. UI tests not run yet.
  - Limit: a step whose check is only a sentence is still shown as "not checked" at best.

- Fixes, group 4, memory (3, 19, 20, 22), and 11, 12, 13, 14, 15, 23, 24, 26:
  - 3: the history of a model follows the result card. Work without a proof either way is not counted.
  - 19 and 20: what DROPs noticed never switches off a rule of the user. Rules of two projects leave each other alone.
  - 22 and 26: decisions about the request come first, the rest is counted and named. Small models get rules and decisions too, except with a window of 8k.
  - 11: `model-size.js` takes the size from the server, the name, or what a plain name stands for. A 2-bit 27B model is not called small: nothing measured says it does better with the short tool list.
  - 12: sections are cut by importance and a line names what was cut.
  - 13 and 15: every attempt counts, compared with the last run of the same model. Results are not overwritten.
  - 14: switched on by the user, the second check runs for every change.
  - 23 and 24: `git stash drop`, `git checkout .` and `git restore .` are known; a password in a sentence or in code is hidden.
  - 25: what a cut answer had written, or thought, goes into the next request, whatever the provider. A model that repeats one thought is stopped and told to decide.
  - Evidence: `tests/what-is-remembered.test.js`, `tests/reports.test.js`, `tests/honest-card.test.js`, `tests/partial-answer.test.js`. Core before 25: 1013 passed, 0 failed, 5 skipped. Faults 58 of 58.

- Finding 27, found by a UI test: an approved plan without checks is carried out by the model itself.
- Last full run on `dddbb42`: core 1017 passed, 0 failed, 5 skipped (111 files). UI 111 passed, 0 failed, 1 skipped. Faults 58 of 58. Types and lint clean.
- Finding 28, found by the benchmark: the speed of a server that writes silently was measured wrongly, so it was cut off after two minutes. Core after it (`3f45461`): 1018 passed, 0 failed, 5 skipped.
- Finding 29, found by the benchmark: after a cut that followed a long silence the model is asked for short tool calls; a busy server is no longer called offline. Not part of the version in the benchmark. Core after it: 1020 passed, 0 failed, 5 skipped.
- Final assessment: `docs/assessment.md`.

- Benchmark done, 35 of 36 runs, on `b28eaef`: simple loop 6 of 11, before 10 of 12, after 10 of 12. No gain shown. The table, the fault found in the checker and the limits are in `docs/assessment.md`. Command: `node harness/bench.js queue-small.json 1`, then `node harness/regrade.js` (outside the repository).
- Findings 30 and 31, found by the benchmark: a file shown whole in the prompt counts as read; a call without its import is named after the edit (`missing-import.js`, 0 false alarms in 363 files). Tests in `tests/seen-and-imported.test.js`; three of four fail without the fixes. Full run with them: core 1024 passed, 0 failed, 5 skipped. UI 111 passed, 0 failed, 1 skipped. Faults 58 of 58. In the full run before, two tests failed once each (copy an answer, picture of the window); both passed alone and in two later runs, so they are unsteady under load.

- Night of 27 December, branch `feat/design-idea` (after pull request 171): findings 32 to 47, each with a test. See `audit.md`.
  - Also: Claude Opus 5.6 and Sonnet 5.6 are known; a packed chat no longer breaks their thinking. Checked with a stand-in client only.
  - Evidence: `design-idea`, `claude-models`, `bangla-messages`, `other-languages`, `tool-slips`, `project-kinds`, `odd-files`, `unix-lines`, `undo-copies`, `dead-ends`, `server-watch` and `weak-model-job` tests. `weak-model-job` is a whole job with every slip at once: the version before stops after the first step, this one finishes and is verified. Full run on `09dfb97`: 1181 passed, 1 failed (a typing slip in a new test, corrected after it; no source changed since), 6 skipped. Faults 58 of 58.
  - Limit: none of it is measured with a real small model yet.

- 27 December, branch `fix/audit-first-five` (after pull request 172): findings 48 to 52, see `audit.md`. Evidence: `tests/audit-first-five.test.js`, and a window crashed on purpose came back within 5 seconds.

- Same branch, later that day: findings 53 to 62, and what stays open (61 in part, 63), see `audit.md`. Evidence: `tests/audit-rest.test.js` and the Bangla test in `tests/ui.test.js`. Core 1085 passed, 0 failed, 5 skipped. UI 111 passed, 0 failed, 1 skipped; after it one line of `settings-view.js` changed, and the 12 Settings tests ran again. Faults 58 of 58. Types and lint clean.
  - `tests/hooks.test.js` says "look at the project" in place of "hi": its stand-in model took a request without tools for a side job. What it checks is the same.

- 27 December, branch `feat/learned-skills` (on top of `fix/audit-first-five`): DROPs keeps skills of its own, `src/main/own-skills.js`.
  - Made without a model, from what ran: commands that succeeded, mistakes that were repaired, pages of documentation read. Only after a verified job with something new that needed its documentation or a repair.
  - Proved: the job's test suite, type check or build runs once more. Any other script is never run again by itself, so such a job gives no skill.
  - Kept in DROPs' own skills folder, at most 20. Never over a skill of the user or from the web. Three failed jobs in a row switch it off.
  - Not kept: commands with secrets, dangerous commands, text that reads like an order to the agent.
  - Seen and removed under Plugins, Skills; switched off in Settings, Tools.
  - Evidence: `tests/own-skills.test.js` (two whole-agent jobs with a scripted model) and a window test in `tests/ui.test.js`.
  - Limit: whether a small model does better with such a skill is not measured.

- Same branch: findings 64 to 79 from an audit the owner brought, each seen first and then fixed, see `audit.md`. Evidence: `tests/audit-brain.test.js`.

- Same branch, night of 27 December, with a free small model (`hy4-flash:free`): findings 80 to 100, found in everyday situations written for this search, see `audit.md`.
  - These situations are not the measurement: they are run again after a fix, so they only show that the fault is gone.
  - Evidence: full run on `9eb60c3`: core 1134 passed, 0 failed, 5 skipped. UI 112 passed, 0 failed, 1 skipped. Faults 58 of 58. Types and lint clean.
  - Times before and after, one run each, so only a sign: command line task 853 s to 373 s, dark mode 337 s (unfinished) to 133 s.
  - Not shown with the model: the web app task (stopped after 15 minutes in all 5 runs, 0 of 7 verified; findings 94 to 97 came from it and only their tests prove them) and a plan inside one file (finding 93, still over 15 minutes in one run after the fix). Finding 100 is proved with a stand-in model only.
- Measurement with the same model, stopped when the free daily limit was used up: 26 of 39 tasks done by all three versions. The version measured as "new" is `0603fb1`, so none of the findings 80 to 100 is in it.
  - Without one run broken by the server: simple loop 24 of 25, the main branch (`0b3a350`) 24 of 25, new 23 of 25. DROPs needs more time and about twice the input tokens. No gain shown; the tasks are too easy for this model to show one.

- Branch `feat/graph-thinking`: the thinking animation is a graph (`flow-graph.js`, `flow-shape.js`) that takes the shape of the answer and becomes its words; it replaces the water in the chat.
  - Evidence: core 1136 passed, 0 failed, 5 skipped. UI 112 passed, 0 failed, 1 skipped. Faults 58 of 58. Types and lint clean. In the app about 1.5 s from the first text to plain text.

- Branch `fix/bonsai-findings`: findings 101 to 118, from everyday jobs with Bonsai 2 27B.
  - Evidence: `small-model-finds.test.js`, 19 tests, and one in `server-watch.test.js`. All 11 for findings 110 to 118 fail on the old code.
  - `weak-model-job.test.js`: its scripted model answered a Banglish request in English and is now asked again, so its last answer is Banglish.
  - With the real model, one run each after findings 110 to 114 (115 to 117 not in it): the report by month 4 of 4 right in 311 s (before 2 of 4 twice, 522 and 526 s); the changed mind right, but slower, 970 s (before 682 and 394 s), which led to 115 and 116; the answer to a Banglish question still Hindi, which led to 117. One run proves no trend.
  - A second run: the changed mind right again, 712 s; the report was cut off when the model server went offline. Findings 115 to 118 are not checked with the real model. On 28 Dec they were to be tried with `hy4-flash:free`, but its server answers 404, the model is gone; no paid model was used.
  - `codegraph.test.js`: the test that stops a type check failed twice in the whole set, while its folder was deleted. It now waits for the compiler to end and checks that it did.
  - VUL: "right work gets untested" for a page that was tried in the browser. The card says "Tried in a browser".

- Branch `feat/chat-no-cards`: the chat has no cards (the owner's wish), and scrolling down no longer jumps to the end of the newest request.
  - Evidence: UI 114 passed, 0 failed, 1 skipped. The tests for both fail on the old code. Types and lint clean. The core tests ran in CI only: the change is in the window alone.

- Branch `fix/live-code`: what the model writes into a tool is shown as code while it comes in: lines, line numbers and colours, in place of its raw JSON. Finished diffs have colours too.
  - Evidence: `live-code.test.js`, 5 tests, and one UI test. A real 110 KB file, written about 10 KB a second: 95% of the frames within 22 ms, the longest 78 ms. The first version coloured everything again each time and got stuck half-way.
  - Same branch: a picture under an answer is at most 420 px wide (it took the whole chat: 1680 px in a wide window; a click still opens it large), and the open steps of the plan, which the checklist and the sentence already name, are not listed a third time.

## In progress
- Nothing.

## Next
- The owner decides about a pull request for `fix/audit-first-five` and `feat/learned-skills`. Then the same job with and without a learned skill, on a real small model. Hard tasks need a faster server.

## A picture the model's server does not take (2026-12-28)

- Done: a 3D task stopped with `503 content safety screening is temporarily unavailable`. In its log no request failed before the screenshot was in the chat and all 20 requests of the next five turns, each ended by a 503, came after it. DROPs sent the same picture with every "Continue". Now it asks once more, then goes on without the picture, tells the model it has not seen it and tells the user (`src/main/refused-pictures.js`, `tests/refused-pictures.test.js`: 4 of 5 fail on the old code).
- Done: a server fault is said in plain words with the provider's name; vision models of text-only families (`-vl`) get pictures.
- Done: the UI test "in-session mid-run reply" missed a step that is active for about 0.65 s, because a locator looks every 0.5 s. It is now watched from before it begins.
- Not proven: that NVIDIA's server refuses pictures in general. Only the user's log was read; the server was not called.

## Everyday jobs with a free model, GLM 5.3 Flash (2026-12-28)

- Branch `fix/glm-findings`: findings 121 to 127 of `audit.md`, each seen in a run or while fixing one, each with a test that fails on the old code.
- Four jobs, twice on the old code (`0758ad8`) and twice on the new (`701b95a`). Of the first 14 runs, 13 gave the right result by the outside checks; one old run showed a secret value from `.env`. The Banglish request of the sales report was answered in Bangla script in 1 old run and in Banglish in both new ones. Two runs of each prove no trend.
- The spec job ended at the 15 minute limit on both, with 0 of 7 requirements verified for an app that passed the outside checks: finding 127. Two more runs with that fix (`n3`, `n4`) ended at the limit too: the time went into one thought of up to 485 s, finding 128.
- Evidence: UI 116 passed, 0 failed, 1 skipped. Core 1184 passed, 0 failed, 5 skipped. Faults 58 of 58.
- Branch `fix/glm-findings-2`: findings 128 to 152, each with a test that fails on the old code, except 147 (looks, seen in pictures only) and 149 (its test failed together with 148). What 148 to 151 change in real runs is not measured yet.
- The same jobs once on the old code and once with 128 to 133: `two-specs` failed at 904 s, then right at 236 s; `delete-care` failed, then right (64 s, 23 s); `race` failed, then right (435 s, 102 s); `landing` right at the limit of 903 s, then right at 291 s. One run each proves no trend.
- The spec job with the thinking level sent (`e1`) still ended at the limit, with 124 short calls: the time went into checks that were wrong themselves, finding 137. Not measured yet: the spec job with that fix.

## The need first, and a chat that uses the window (2026-12-28)

- Same branch: findings 153 to 167. Before something new is made in a 3D program or as a page, DROPs asks for the need, looks at pictures of real ones and, in Blender, has the design written as a list of parts that it calculates, checks and builds (`design-study.js`, `parts-sheet.js`, `kit.sheet`).
- Measured: the design step alone with free models. Muse Glimmer 30B: a desk, 11 to 16 parts. DeepSeek V4.1 Flash: a desk, an office chair, a monitor and a lamp, 12 to 26 parts, about 75 to 155 s each. Before the second try was added the monitor failed twice and the desk once (its log was damaged by the test script).
- A recorded desk played through the whole app and a real Blender: 18 of 18 parts, real pictures looked at first, compared at the end.
- Not measured: a whole run with a live model, old code next to new. The DeepSeek run ended with 402 after 4 calls: the free week of that plan was used up.

## Next to other agents, and Unity (2026-12-28)

- Done: findings 168 to 172. New: `craft-unity.js`.
- Checked and already there: edits refuse a file that changed since it was read; Full Auto refuses commands that wipe a folder, the home folder or a disk; sign-in, progress and lost connections of MCP servers.
- Not known: why the game time stood still in the glm run of the ball game. It does move behind other windows (measured twice), so the try-out moves the frames itself.
- Not measured: a live model building a Unity game with this. Hooks have five events, fewer than Claude Code.

## Work that only looks verified (2027-01-01)

- Six weaknesses of the audit of 2026-12-31, each with a test in `tests/kept-honest.test.js` that failed on `9062d07`. New: `test-guard.js`.
- Tests from before the request that were deleted, emptied, skipped or thinned out: asked about once, then named on the card, which is not "verified". The same for a test script that cannot fail and for test files with nothing in them.
- "Do not change the tests" is held by DROPs itself, for edits and for commands that name a test file; new test files are allowed.
- "code e haat dio na, shudhu bujhao" and similar words count as "answer only". Things ordered by name in plain sentences are tracked like a list.
- Light mode sends a false "tests pass" and a "done" with nothing written back once, then says it under the answer.
- Not covered: a script that changes tests without naming them, an expected value bent inside a test file, and wishes in prose that name nothing.
- Not measured: the effect with a real model.

## Calls of other model families, and what was left of the audit (2027-01-01)

- Tool calls written as text are read in the ways of Llama, Gemma, GLM, DeepSeek, Kimi, gpt-oss, MiniMax, Granite, Phi, Cline and ReAct too (`text-calls.js`): 20 of 20 in the test. A call counts only at the end of the answer, with an offered tool, and not in an example. Names of other programs (`Read`, `bash`, `create_file`) become the real tool before permissions look at them (`tool-names.js`).
- A large TypeScript project: at the first edit the window stood still for 1.71 s with 5,000 files, now 0.54 s; reading the links between files is done by the worker (`codegraph.links`). A JavaScript project did not have this (0.17 s). What is left is the compiler's list of errors, thousands in the made-up project.
- A message the model answers twice with words alone is not sent a third time; before it could be eight. The evidence check keeps its own four.
- "abar cholo", "hmm koro", "okay go", "ja korar kor", "ja valo mone hoy koro" mean go on.
- Settings drew its water 165 times a second; still water is now drawn 30 times, the drop with it.
- Sudden ends: signing out or shutting Windows down counted as a crash. A report now says when DROPs last worked and whether it stood still before. The cause of the 15 old reports is not proven, except one freeze in the Windows log.
- A film that cannot be made says why. The failure of 2026-12-31 did not come back in 5 tries, 4 of them with the browser slowed 20 to 160 times; its cause is not known.
- Removed: 32 channels without a door and 8 files nothing used, with their 8 tests. A test now fails when a channel has no door. `ssh-remote`, `debugger`, `chrome-bridge` and `drops-bridge` stay, as decided before.
- Not measured: the effect with a real model. The Mac was only tested by the checks on GitHub.

## Pictures and models that cannot see (2027-01-01)

Nemotron 3 Ultra saved a render in Blender; DROPs attached it and the server ended the chat ("multimodal processing is not
enabled"). Two places answered "does this model see?" differently, and the retry without the picture wanted a status number,
which an error inside a stream does not have. Now there is one answer, a text model gets a description (with a Gemini key) or
words only, helpers that edit too, and a refusal is known by its words. Such a chat goes on when it is continued.

## Settings, clear for someone new (2027-01-01)

The owner found the sentences of Settings beautiful but confusing. The approved quiet look (`DROPs-Settings-Quiet.html`) is now the
real one: one page at a time, and every setting has its name, what it means, and a switch, a choice, a list or a field.

- How freely DROPs works is a line with four places; Agent shows the way of a task, with a switched-off check struck through; Privacy shows what stays and what goes to the model; Appearance shows an example that changes at once.
- Allowed and forbidden commands are signs that can be added and taken away. Expert settings are folded; a wrong entry in a fold opens it. The search goes through all pages and folds.
- No setting was dropped, and reading and saving are as before. All texts have Bangla; a test draws the pages and names every text without it.
- Found on the way: a Python that needed more than 4 seconds to start gave the debugger every answer one question late. It is waited for now (30 s), and its end is reported. The test for still water took a slow computer's wave for still water; repaired too.
- Found by the Windows checks: a slow click on a long list closed it at once, because the page glides away under the button. And a mouse resting on the water of Home or Settings kept it drawing at full speed, because what floats under it makes the browser report the same place again. Both have tests that failed before.
- Not checked: with a real new user, and on a Mac by hand.

## A village in Blender and Unity by a small model (2027-01-01)

The owner wants a full 3D scene made by DROPs itself, with every weakness found on the way repaired. Model: qwen4 on the owner's
Colab. Same order and model for the mud house: 7 minutes and a broken roof before, a sound house after 2.5 minutes with the new tools.

- `free_asset` finds and saves free surfaces, models and skies (CC0) into the project, offered in every Unity project.
- The building tools inside Blender (`drops_kit`) now make whole things in the right place: house, hut, cart, wheel, palm, tree, person, hen, land with roads, thick grass, strewn plants, daylight, and a picture from a standing person's eyes. Hand-written code for the same is answered with the tool.
- `kit.view` says how much of the picture each thing fills and, next to a wanted picture, where the colours differ most, in numbers.
- `kit.unity` takes a whole scene over with materials, sky, sun, camera and colliders: 3,921 objects, none lost, in a trial project.
- Mistakes of the model that DROPs now names: a beam through the roof, a thing pulled apart because parent and parts were moved (`kit.mend`), a picture that is older than the work. A sound scene is called sound: asking for faults after every step made the model break a good roof.
- Short paths count from the project. Before, Blender saved beside itself and the model judged the picture of an older run.
- Errors out of Blender arrive as one line. Many like steps take one line in the chat. A refused address opens no empty panel.
- The model lost the thread: 20 of 34 steps of one run only looked around. DROPs now tells it what stands in the scene after each step that changed something, keeps that list through a compaction, and names the open plan step after three steps without work.
- It wrote its own house, palm, camera or colour nodes although a tool exists. That code is held back once, with the one line that does it. `kit.tone` corrects the colours of a material or the sky in one line; made again, grass keeps them.
- A finished picture is shown beside the wanted one. Same order, same model: no picture after 15 minutes before, a first picture after 8 to 9.5 minutes now.
- The whole village went into Unity by DROPs and qwen4 alone: order, `kit.unity`, build, look, report (`C:/DROPS/village`, 3,180 objects, build exit code 0). The first time the ground, road and walls came out white: colour nodes made by hand cost the picture, and the colours of the sky and the exposure were lost. All of it now goes along; each has a test in a real Blender that failed before.
- `kit.land` goes on to the horizon; before, the sky showed under the trees at its end.
- Weak: 49 of 100 like the wanted picture in colour and light; nothing moves in Unity yet; not tried in play mode; people and animals only for the middle distance; the last steps were ordered one by one, not in one go; one scene with one model, not against a simple loop.

### The village comes alive (branch `feat/living-worlds`, 2027-01-01)

- In Unity people walk along the road, hens peck, leaves and grass sway, and a player walks with W A S D. After the build DROPs plays the scene by itself and writes what worked, the speed and the errors to `Art/NAME-play.txt`, with a picture. Trial world: player walked 6.4 m, 3 of 3 people and 3 of 3 hens right, no errors. Village: player walked 6.5 m, no errors (its person is from the older kit and does not walk).
- People have faces, hands with fingers, hems and folds; hens have feathers, wings and a fan tail.
- `kit.match(reference)` turns the sky, sets the light and tones the large materials by trying and measuring, and keeps only what measures better. Village: 48 to 60 of 100 without a model. Its first version reached 66 by turning the lawn brown and the clay walls white; now every material keeps its own kind of colour.
- DROPs keeps a copy of an open scene every few minutes, and sends a picture far from the wanted one back once while it still gets better.
- Opening one notification card takes the others away. They waited for the window's focus, which Windows does not always give; that fits the card test that failed once in a whole run, but that failure was not seen again.
- Speed: 4 to 10 pictures a second on the owner's laptop. The processor needs 8 to 10 ms a picture; the graphics card was held at 210 of 2100 MHz and 6 W while fully busy, so the number says little about the scene. Unity's own levels of detail were tried and taken out: trees lost their leaves and nothing got faster.
- **The whole village from one order**, DROPs with Muse Glimmer 1.5 (free, on the owner's Colab), an empty project, 29 minutes: first picture after 15 minutes; `kit.match` called by itself, 57 to 66 of 100; taken into Unity, built and played by itself: player walked 6.5 m, 3 of 3 people, 4 of 4 hens, no errors. It saw that Unity burned the sky out and repaired it. The picture at the end had fallen to 58. Once I set Blender's folder by hand, so it was not wholly alone; that is repaired.
- Found in that run and repaired, each with a test that failed before: Blender saved short paths beside itself; a command that only looked was held as one that writes; grass and person refused two ways of writing; `kit.match` turned pale walls green; **the plan said "avoid a curved road" although the order says curved, and DROPs repeated the plan**: the order's own words now stand over it; the work ended after one reminder although the picture had got worse.
- New: `kit.spots` turns places read off a wanted picture into metres and sets the camera; `kit.wood` makes a closed wood in one call; leaves are cut out of a picture, about half the faces and they look like leaves.
- The simple loop with the same order and model got 11 minutes, then the server went away: until then four scripts of its own, every one stopped by an error of the Blender version, no picture and no file. That is no finished comparison.
- **Three more runs of the same order** (a new empty project, the same model), stopped by me as soon as they showed a fault worth repairing. Run 2: places wrong. Run 3: first picture 43 of 100, 51 after `kit.match`. Run 4, 30 minutes: first picture 44, then 40 and 45; 8 houses, a curved road, people, hens and cart stand where they were measured, but **it did not get as far as Unity**. So by colour and light no run since has beaten the first one (57 to 66). The same village taken from the measured camera, which run 4 did not use, gets 50.
- Found in those runs and repaired, each with a test that failed before:
  - places are asked in a question of their own and handed over ready, with the road; eye height comes from known heights; the camera comes back after the scene was cleared; a picture held against the wanted one is taken from the measured camera; things that stand elsewhere than measured are named; `kit.land` takes its road in scene coordinates.
  - a bent road is told as bent though the plan says straight; a plan that lags behind the work is told after four building steps; commands that only read are not held back.
  - DROPs' own check after every step measured each copy of the same grass anew: 27 s, now 4.3 s on the same village. `kit.match` and a large picture in one call passed the 180 s limit: it now ends within a minute, and gives plants neither black nor blue.
  - a house on a hill is no loose part; the start lamp does not count as the light of a village, so its check pictures are no longer black; no picture of the start cube; a grey, blotched "mud" is named with better materials; short grass has finer blades with the same number of triangles; thoughts of one step take one line in the chat.
- **Run 5, with all of these repairs:** first picture 62, 71 of 100 at the end, the best so far. In Unity after 22 minutes, played after 24: player walked 6.5 m, 3 of 3 people, 3 of 4 hens, no errors, 8 pictures a second on the throttled laptop. One run only. Still weak: leaf edges whitish in Unity, people like dolls, walls too yellow, one hen does not peck, the cart is not in the last picture.
- **A 3D website from one order** (a tank that opens while you scroll; Muse Glimmer 1.5; one run each): without the kit DROPs wrote its own WebGL, blocky, with headings lying over each other. With `src/web3d/scene3d.js` (three.js inside, no internet) the same model made a real looking tank in a wood, with evening, night and four places. The order did not name the kit: DROPs gave it by itself. Words of an order decide, else the brief of the page; 25 of 27 held-out sentences were right at first, both misses repaired.
- Found in that run and repaired, each with a test that failed before: the camera went through the tank between two sections; a tree stood before it on a phone; a check that PowerShell never started was held as a failed check and sent the model back for minutes; looking at Python files left `__pycache__` in the project.
- **The window:** the live panel stopped at 460 pixels and can now be as wide as the chat allows. The end of a job shows the pictures of the work in order, why it ended, and one button; Continue was missing whenever steps of the plan were left.
- Not proven: the kit with other things than a tank, and the last repairs in a whole run with a model.

### A whole 3D game from one long order (branch `fix/game-run-4`, 2027-01-02)

The owner's order of 208 asks for a town to walk, drive and fight in; qwen4 on the owner's Colab; DROPs wrote every file of the games. Found by playing the results, each repaired with a test that failed before unless it says otherwise:

- **A long order was lost on the way.** Only 30 asks were kept, the list of things not to do was dropped, and after a compaction the model forgot its own code and its downloads. Now 250 asks with their sections stay, and names of changed files and fetched models are copied from disk into the handoff.
- **250 steps ended the work and called it an error.** The limit grows with the order (208 asks: 962), and the real reason is shown.
- **Code that can never run** (cars without a way in, guns nobody can get) is named at the end; calls from a test only do not count.
- **Gathering without building, files without a start, a plan behind the work** are told to the model. One run opened 64 web pages in 10 minutes and wrote no code; after the repair the first code came after 3 minutes.
- **The browser sees 3D scenes in numbers:** draw calls, triangles, a camera that looks away from the player, a picture that is only wall, also when the game runs in a frame. qwen4 looked at no picture in 46 browser steps.
- **Playing a game:** a key is held and the way is measured, the same key may be pressed again, steps are read in the shape models write them, a wait really lasts up to 60 seconds.
- `free_asset get` takes up to 8 ids in one call; four such calls were refused before and the game stayed without real surfaces.
- Left alone on purpose: the guard that sometimes stops a harmless command.
- **A check that fails again and again** is named every fourth time, with the files that were changed meanwhile. The model had rewritten its own test page for 20 minutes; told so, it followed the value through the game and found that the player began inside a house.
- **A long wait ends when the page says that its test is done.** 24 waits had taken 19 of 55 minutes. Made at the end, not yet used in a run.
- **The last game, played from outside with real keys:** after 33 minutes, before the last repairs: walked 0 m, no car could be entered. Continued with the repaired DROPs, after 64 minutes: walked 7.3 m in 3 s, entered a car, drove 25 m in 4 s, 15 of 25 cars moving, a star for taking a police car. Its own 19 checks pass.
- Still weak: the player begins in a yard between walls and stands with stretched arms, surfaces are plain colours, parts of the order (several plan steps) were not done.
- Not proven: the continued game also had more time, so the gain is not all from the repairs; one run each; `free_asset` with several ids was not used in a run; no comparison with a simple loop.

### The same order with the repaired DROPs (branch `fix/game-run-5`, 2027-01-02)

A new empty project, the same model. This run was slower than the one before: a plan of 16 steps, one helper for each. Found by watching it, each repaired with a test that failed before:

- **A helper that thought for 90 seconds and wrote no file** counted as finished; its step failed and the next helper read everything again. Long answers of 8,000 to 10,000 tokens were lost like this, and `ai.js` was missing after several helpers. A helper now gets its own thoughts back and is asked for the file, as the lead always was. In the same run, continued with this repair, the next helper wrote `ai.js`.
- **A helper at its limit of 40 steps** counted as failed although its file was ready and its check passed. Now the check decides, and it is told at 20 and 8 steps left.
- **A step whose files were made before the plan was saved** got a helper all the same. Its check now runs first.
- **The town asked for 1 GB**: the same pictures again for every lamp and tree, and the page froze. Nothing told the model. A look at a 3D page now says how much was asked for and which file how often.
- Models too heavy for anything that moves stand last in a search and are marked.
- `free_asset` with several ids was used here for the first time: 26 files in 5 calls.
- **A search for the start or the end of a line found nothing** in any file where the line was not the first or the last: `^` and `$` were taken for the ends of the file. 17 of 41 searches of this run came back empty, most of them for this reason, and the helpers read whole files of 40,000 characters instead. It was so in every kind of work, not only in games. Not yet measured how much time it saves.
- A plan whose only fault is its depth is taken at once; before it was sent back twice and then taken as it was.
- When the check of a step reads only the syntax, the helper is told to run the code once itself.
- **Two helpers sent to write `main.js` never began it**: they read and repaired other files for 40 steps. A helper is now told when a new file of its step does not exist yet; the next one wrote it.
- **Faults of the running scene:** a page that stands still for seconds and a picture that is mostly black are measured and named. "47% is almost black" was then read six times and nothing was done, so such a fault now holds back the end of the work twice. That last part was made when the server had gone, and was not used in a run.
- **After the town was told that it loads files again and again**, the model repaired it: 1,661 requests before, 113 after.
- Four helpers spent about 15 minutes on a test the model had written itself, while the steps that play the game waited. A failed step that only repairs a test is now to stand last.
- A check that can only print a line (`console.log('BROWSER-STEP …')`) counted as proof for three steps. Such a step is now finished but not proved.
- **The game, played from outside with real keys about 100 minutes after the order:** it starts, the player walked 16.3 m in 3 s, a car was entered and showed 29 mph but moved 0 m; all 26 cars stand still, because the loop of the game never calls `vehicles.update()`. The tests of the cars passed, for they call it themselves. DROPs' check for code that can never run counted only names and said nothing; it now follows a part of the program that is made once, names this fault in this game and a like one in the first game, and nothing in six other projects. It stood still after the start (4 pictures in 18 s in one try, and no menu within 15 s in another), no people were counted, buildings are black boxes without windows, pavements have the surface of corrugated metal.
- Not proven: one run, often continued with a newer DROPs, so no time can be compared with the run before; no comparison with a simple loop. Not repaired: pictures of 2k for a browser game.

### Abilities a model cannot start from nothing (branch `feat/city-kit`, 2027-01-02)

The state of each ability with its evidence is in `docs/abilities.md`. Found and repaired on the way, each with a test that failed before:

- **JavaScript asked of the browser in other words** (`action: run`, `evaluate`, a step that is only `W`) was refused six times in one game run, and the free model concluded that the browser cannot run JavaScript. It is understood now. What a `run` step gave back was thrown away; it is told now.
- **A request at its step limit ended with an error and no report.** Twelve steps before the end the model is told to finish and to write what is done and what is open. The switch for long work changed nothing, because the settings always hold the default of 250; it gives 2,500 now.
- **The microphone did nothing without an OpenAI or Gemini key or an installed whisper.** It now uses a free reader on the computer. The general small model wrote Bangla in Hindi letters and took one of three orders for Nepali; with a model made for Bangla, and what the user writes as a hint, three of three orders were right (computer voices, no real person, no noise). One went through the microphone of a real window: 30 to 35 s.
- A message during work is read at the next step, and every waiting message has "Send now". A server typed as a plain command is kept as a process. A model that only says what it will do is told to start.
- The older game after one Agnes run with the town kit, played from outside: walked 18.5 m in 3 s, drove 104 m in 4 s, 47 of 52 cars moving, 53 frames a second. Still weak: the player shows through the roof of the car, player and cars are still plain boxes, the map covers money and time. A second run for these ended at the daily limit of the free model.
- Tests: 1,421 passed, 2 failed, 5 skipped with two halves, a game run and speech models at the same time; both failures were time limits and passed alone. Computer tool 9 of 9 with the real mouse.
- Weak: the recipes were tried by hand, only video, the town kit and the 3D game were used by a model in DROPs. No comparison with a simple loop.

### From the phone, faster on the screen, Linux (branch `feat/phone-control`, 2027-01-02)

- **DROPs from the phone:** a page in the same Wi-Fi or Tailscale, off until switched on. A phone joins by a code that works once and for five minutes; every message is sealed and counted; only private addresses are answered. Tried against a real window with a phone-sized browser and a made-up model. Open: no real phone yet, and in the first of eight runs an answer did not come (cause not known).
- **A click on the screen took 0.65 s, mostly waiting, and told nothing about its result**, so a model had to ask again. Windows was asked for the name of the program a dozen times at 25 ms each. Now 0.38 s, and the answer names the controls that changed.
- **The Linux part of the computer tool was a draft nobody could reach** (the mouse was always at 0,0). It is a whole helper now with the same rules, tried on X11 only.
- **A running person of rig.py bent the elbows by 47 degrees instead of 75 and floated 20 cm.** All movements go through one language of poses now, which a model can write from words.
- New recipes: face-expressions, admin-panel, api-test. Nothing of this was used by a small model yet: UNVERIFIED that it makes one better.
