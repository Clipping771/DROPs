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

## In progress
- Baseline, 78 runs with Bonsai 2 27B (2 bit), one at a time.

## Next
- Group 2, requests that get lost: 6, 8, 9, 21. Group 3, the plan: 1, 5, 7. Group 4, memory and history: 3, 19, 20, 22. Then 11, 12 and the rest.
- Show the baseline to the owner. Push or open a pull request only after their yes.
