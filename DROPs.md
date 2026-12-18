# Project notes for DROPs

## Memory
- tests/desktop.test.js "real mouse and keyboard" test is skipped unless DROPS_DESKTOP_INPUT=1. Run it (needs an interactive Windows desktop session) with: $env:DROPS_DESKTOP_INPUT='1'; node --import ./tests/setup.js --test tests/desktop.test.js
- tests/guards.test.js "unreadable folder" test is skipped on Windows because chmod 0o000 is a no-op there. It only passes on POSIX. Run it for real in Linux via Docker: docker run --rm -v "<project>:/work" -w /work node:22-bookworm sh -c "node --import ./tests/setup.js --test --test-name-pattern 'unreadable folder' tests/guards.test.js". The full guards.test.js inside that container fails one browser test (#17) only because the image lacks Chromium.

## Decisions
- 2026-12-18: Full Auto (yolo) switches on with no confirmation prompt, from the mode menu or as the default mode. (why: owner's decision; asking every session after every restart was constant friction, and tools like Claude Code do not. Other approvals — executable settings, Bit, git push, MCP trust — still ask.)
- 2026-12-18: Merge rule is only: a branch, a pull request, and all 10 required CI checks green. No eval run or eval score is required to merge, and evals are not run unless the owner explicitly asks. The eval suite (evals/, .github/workflows/evals.yml, manual only) stays in the repo for on-demand use and blocks nothing. (why: owner's decision; live evals cost model quota and were never a defined gate.)
- 2026-11-21: Large AI/browser SDKs (@anthropic-ai/sdk, openai, @google/genai, playwright-core) are loaded lazily (on first use) in providers.js/oai.js/gemini.js/browser.js, not at module top-level. (why: Eager loading added ~2.2s to every cold app start; lazy loading dropped providers+browser module load from ~2269ms to ~72ms.)
- 2026-11-21: One realpath/symlink "inside project root" check lives in tools.js: tools.isInsideRealRoot(root, target) (and resolveInRoot). preview.js and any other module must use it, not keep a local copy. (why: A duplicated path-safety check in preview.js had drifted and leaked files outside the root through a junction; a single implementation cannot drift.)
