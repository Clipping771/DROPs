# Branch Protection for `main`

To keep `main` green across Ubuntu, macOS, and Windows and prevent stacking unverified commits:

## Required GitHub Repository Settings

1. Open **GitHub → Repository → Settings → Branches → Add branch ruleset** (or **Add classic branch protection rule**).
2. Target branch: `main`.
3. Enable **Require a pull request before merging** (so direct pushes to `main` are blocked).
4. Enable **Require status checks to pass before merging** and **Require branches to be up to date before merging**.
5. Add all CI matrix jobs from `.github/workflows/ci.yml` (`DROPs Cross-Platform CI`) as required status checks:
   - `Quality (lint, typecheck, audit, smoke)`
   - `test (ubuntu-latest, core-1)`
   - `test (ubuntu-latest, core-2)`
   - `test (ubuntu-latest, electron)`
   - `test (macos-latest, core-1)`
   - `test (macos-latest, core-2)`
   - `test (macos-latest, electron)`
   - `test (windows-latest, core-1)`
   - `test (windows-latest, core-2)`
   - `test (windows-latest, electron)`
   - `test-desktop`
6. Enable **Do not allow bypassing the above settings** (recommended even for admins).

## Local Pre-Push Discipline

Run locally before pushing any branch or PR:

```bash
npm run lint
npm run typecheck
npm run test:ci
```
