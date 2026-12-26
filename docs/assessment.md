# Final assessment, 26 December 2026

Compared: `1f5dce5` (before) and the head of the branch (after; the benchmark ran on `b28eaef`), branch `feat/brain-mission`, local only. The findings and their proofs are in `audit.md`, the steps in `progress.md`.

**The new version did not solve more tasks than the old one.** With Bonsai 2 27B both passed 10 of 12 runs; a simple tool loop passed 6 of 11. The benchmark is small and has only easy and medium tasks, so a small difference either way would not show. The other improvements below are proved with scripted models.

## Benchmark with Bonsai 2 27B

4 tasks, 3 runs each, same limits, one slow server (11 to 16 tokens a second). 35 of 36 runs done.

| Task | Simple loop | Before | After |
| --- | --- | --- | --- |
| prog-01, small program | 3 of 3 | 3 of 3 | 3 of 3 |
| bug-02, small bug | 3 of 3 | 3 of 3 | 3 of 3 |
| n-ref, refactoring | 0 of 3 | 2 of 3 | 1 of 3 |
| multi-02, several files | 0 of 2 | 2 of 3 | 3 of 3 |
| **All** | **6 of 11** | **10 of 12** | **10 of 12** |
| As first graded, with the fault below | 6 of 11 | 8 of 12 | 7 of 12 |
| Ended by the time limit | 4 of 11 | 8 of 12 | 6 of 12 |
| Average time per run | 341 s | 482 s | 440 s |
| Said "done" when it was not | 0 | 0 | 0 |

- **Fault in the checker.** It put the original test file back before looking for new tests, so all six DROPs runs of multi-02 lost the tests they had written. The corrected checker runs the original tests in a copy; no check was changed. The old checker gives the stored score for all 35 runs, so the second grading is comparable.
- **Lost time.** One request each was cut or refused for 300 s in n-ref: run 2 of the new version (failed), run 3 of the old one (passed). One run of the old version was repeated because the server went away. The simple loop has no retry; its third n-ref run was cut by the end of the server and counts as failed here.
- **The simple loop is at a disadvantage** on this server for that reason. Part of its distance to DROPs is the connection.
- **Not measured:** hard and expert tasks. An earlier start of the benchmark was given up; in it algo-07 (expert) failed once with the new version, with an outage inside, and had no result for the old one.
- n-ref and multi-02 were read after the runs, so they are no longer unseen.

## Weaknesses, causes and what changed

| Weakness | Severity | Cause | Now |
| --- | --- | --- | --- |
| "Verified" without proof (2, 4, 10, 16, 17, 18) | Critical | Not knowing counted as yes | Only a check that ran, and whose result was seen, counts. Open points are named on the card. |
| Finished steps rest on old or no evidence (1, 5, 7, 27) | High | The model's word was taken; a step was never checked twice | Steps are checked again after later changes. A tick is compared with the commands that ran. |
| Requests and limits get lost (6, 8, 9, 21) | High | Fixed formats, two word lists, cutting at a length | One list for "continue" in three languages; parts, limits and short specifications are kept |
| Long answers start from nothing or are cut (25, 28, 29) | High | No provider handed over what was written; the speed of a silent server was measured wrongly | The next request carries the text or the end of the thoughts; circles are stopped; slow writing gets its time |
| Memory works against the user (3, 19, 20, 22, 26) | High | Rules without owner or project; history written before the verdict | Rules of the user win, projects are separate, history follows the card |
| Small context, model size (11, 12) | High | Fixed order; size read from the name | Cut by importance and said so; size comes from the server first |
| Time lost on files already shown (30, 31) | Medium | A file DROPs put into the prompt did not count as read; "syntax OK" was said about a missing import | A file shown whole can be written at once; a file shown in part says so; a missing import is named after the edit. Found by the benchmark, not measured in it. |
| Reports, second check, safety (13, 14, 15, 23, 24) | Low to medium | One value per task; one file name per day | Rates per task, own files, two more commands and more passwords recognised |

No change adds a model call as a routine step. A failed proof can send the model back; that is limited in number.

## Before and after

| Measure | Before | After |
| --- | --- | --- |
| Findings open | 31 | 0 known open, limits below |
| Core tests | 985 passed, 0 failed, 5 skipped | 1024 passed, 0 failed, 5 skipped (112 files) |
| UI tests in the real app | not run in this round | 111 passed, 0 failed, 1 skipped (on the last commit) |
| Injected faults handled | 58 of 58 | 58 of 58 |
| Types, lint, file check | clean | clean |
| Known problems in packages | 1 low (`hono`) | the same one; not changed |
| Tasks solved by Bonsai 2 27B | 10 of 12 | 10 of 12 |

Two UI tests failed in the first full run. One showed a real fault of this branch, finding 27, and was fixed in the program. The other timed out under load; it passed alone and in the next full run. No test was weakened.

The runs on the first server are not counted: that model was thinking unasked, the one on the second server does not.

## Remaining limits

- A step or requirement whose check is only a sentence cannot be proved by a program. It is shown as not checked.
- Parts of a request named in passing are found from three short ones up.
- A 2-bit 27B model gets the full tool list. Whether a shorter one helps is not measured.
- A server that is cut off loses its internal state; only the last 3,000 characters of the thoughts are handed on.
- The stop for thinking in circles finds word for word repetition only.
- Stricter proof can cost time when a model never runs a check. The benchmark shows no extra time on average, but it is small.

## Not tested

- Any cloud model, macOS and Linux (only CI does that), the installed and signed program, real mouse control, phone access.
- The MCP client and the interface were not audited in depth.
- The hidden test set of the owner.

## Readiness

- As a program: ready for review. All local tests pass; the 10 CI checks have not run, because nothing was pushed.
- As proof that small models solve harder tasks: **no**. The benchmark shows no gain over the old version, and hard tasks are not measured.

## Roadmap

1. Measure the hard and expert tasks on a faster server that does not cut silent connections, with findings 30 and 31 included.
2. Measure the tool list and the thinking effort for heavily compressed models; the first baseline runs mostly ended at the time limit.
3. Turn checks written as sentences into commands where the project allows it.
4. Update `hono`.
5. Audit the MCP client and the interface.
