# Progress of the brain mission

Read this first in every new session.

## Done
- Branch `feat/brain-mission` from `1f5dce5`. No DROPs code changed.
- The 15 given findings: 14 proved, 1 (number 13) in part. 9 more found. See `audit.md`.
- Fault injection against `1f5dce5`: 58 of 58 handled.
- Benchmark built and frozen outside the repository. 13 tasks, conditions A (small loop) and B (DROPs at `1f5dce5`), 3 runs each. Every hidden check fails on the untouched project and passes on a reference answer.

## In progress
- Baseline, 78 runs with Bonsai 2 27B (2 bit), one at a time.

## Next
- Show the audit and the baseline to the owner and wait for the go-ahead.
- Only then: fixes, one at a time, starting with 2, 4, 16 and 18.
