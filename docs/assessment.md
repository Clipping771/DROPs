# Final assessment, 26 December 2026

Compared: `1f5dce5` (before) and `3f45461` (after), branch `feat/brain-mission`, local only. The findings and their proofs are in `audit.md`, the steps in `progress.md`.

**The main question is still open.** Whether small models solve more tasks with the new version is not measured: the first model server went offline after 7 runs, and the benchmark was started again from zero on another one. Everything below is proved with scripted models, not with Bonsai.

## Weaknesses, causes and what changed

| Weakness | Severity | Cause | Now |
| --- | --- | --- | --- |
| "Verified" without proof (2, 4, 10, 16, 17, 18) | Critical | Not knowing counted as yes | Only a check that ran, and whose result was seen, counts. Open points are named on the card. |
| Finished steps rest on old or no evidence (1, 5, 7, 27) | High | The model's word was taken; a step was never checked twice | Steps are checked again after later changes. A tick is compared with the commands that ran. |
| Requests and limits get lost (6, 8, 9, 21) | High | Fixed formats, two word lists, cutting at a length | One list for "continue" in three languages; parts, limits and short specifications are kept |
| Long answers start from nothing or are cut (25, 28, 29) | High | No provider handed over what was written; the speed of a silent server was measured wrongly | The next request carries the text or the end of the thoughts; circles are stopped; slow writing gets its time |
| Memory works against the user (3, 19, 20, 22, 26) | High | Rules without owner or project; history written before the verdict | Rules of the user win, projects are separate, history follows the card |
| Small context, model size (11, 12) | High | Fixed order; size read from the name | Cut by importance and said so; size comes from the server first |
| Reports, second check, safety (13, 14, 15, 23, 24) | Low to medium | One value per task; one file name per day | Rates per task, own files, two more commands and more passwords recognised |

No change adds a model call as a routine step. A failed proof can send the model back; that is limited in number.

## Before and after

| Measure | Before | After |
| --- | --- | --- |
| Findings open | 29 | 0 known open, limits below |
| Core tests | 985 passed, 0 failed, 5 skipped | 1018 passed, 0 failed, 5 skipped (111 files) |
| UI tests in the real app | not run in this round | 111 passed, 0 failed, 1 skipped (on `dddbb42`, before finding 28) |
| Injected faults handled | 58 of 58 | 58 of 58 |
| Types, lint, file check | clean | clean |
| Known problems in packages | 1 low (`hono`) | the same one; not changed |
| Tasks solved by Bonsai 2 27B | too few runs to say | **not measured** |

Two UI tests failed in the first full run. One showed a real fault of this branch, finding 27, and was fixed in the program. The other timed out under load; it passed alone and in the next full run. No test was weakened.

The runs on the first server are not counted: that model was thinking unasked, the one on the second server does not.

## Remaining limits

- A step or requirement whose check is only a sentence cannot be proved by a program. It is shown as not checked.
- Parts of a request named in passing are found from three short ones up.
- A 2-bit 27B model gets the full tool list. Whether a shorter one helps is not measured.
- A server that is cut off loses its internal state; only the last 3,000 characters of the thoughts are handed on.
- The stop for thinking in circles finds word for word repetition only.
- Stricter proof can cost time when a model never runs a check. The benchmark has to show how much.

## Not tested

- Any cloud model, macOS and Linux (only CI does that), the installed and signed program, real mouse control, phone access.
- The MCP client and the interface were not audited in depth.
- The hidden test set of the owner.

## Readiness

- As a program: ready for review. All local tests pass; the 10 CI checks have not run, because nothing was pushed.
- As proof that small models solve harder tasks: **not ready**. That needs the benchmark.

## Roadmap

1. Finish the benchmark: 13 tasks, 3 rounds, simple loop, old and new. If the new version is worse anywhere, find the change responsible before merging.
2. Measure the tool list and the thinking effort for heavily compressed models; the first baseline runs mostly ended at the time limit.
3. Turn checks written as sentences into commands where the project allows it.
4. Update `hono`.
5. Audit the MCP client and the interface.
