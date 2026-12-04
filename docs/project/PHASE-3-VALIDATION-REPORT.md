# RunMind 3.5.0 — Phase 3 Validation Report

## Scope

Phase 3 Build & Test Intelligence is built on the Phase 1 Project Understanding schema-v8 build topology and existing Phase 2 verification architecture. It adds target cataloging, change-aware recommendations, fixed invocation strategies, approval-gated execution through the current native bridge, and explicit process/display output truncation metadata.

## Portable checks

- `node --test tests/*.test.cjs` — **403 passed, 0 failed** in the working source and again from a separate clean extraction of the final archive.
- Phase 3 focused regression tests — **16 passed, 0 failed** (`tests/p6-build-test-phase3.test.cjs`).
- JavaScript syntax — all **23** files under `Shared/ChatWindow/scripts` passed `node --check`.
- Configuration parsing — all **4 JSON** files and **12 XML** project/UI/manifest files parsed successfully.
- ZIP integrity — the completed source archive passed `unzip -t` and was separately extracted.
- SHA-256 — the archive digest was recomputed and verified against its adjacent `.sha256` file.

## Phase 3 regression areas

- Target catalog uses deterministic IDs based on kind, source path and target name.
- Changed-file recommendations are workspace-relative, deepest-package-aware and ecosystem-filtered.
- CI workflow changes map only to the workflow-to-target relations present in the current index.
- JS/TS test impact reuses the existing import graph; other-language test candidates are heuristic only.
- Package-manager/lockfile conflicts block unsafe package-script targets.
- CMake placeholders, ambiguous Go workspaces and Gradle targets without indexed Windows wrappers remain recommendation-only.
- Native commands use fixed executable/argument plans and PowerShell literal quoting; arbitrary command strings are not accepted.
- Every target is re-resolved against an incrementally refreshed index and requires fresh approval.
- Native process capture and ChatWindow response limits are reported explicitly, including omitted character counts.

## Environment and acceptance boundary

The available environment uses Node.js **22.16.0**, while RunMind's project guidance targets Node.js 24+. The portable checks passed here, but they must be repeated with Node.js 24+ on the Windows build machine. No .NET SDK or Windows PowerShell is available in this environment, so no Windows host compilation, native PowerShell execution, actual build/test runner invocation, installer execution or WebView2 runtime acceptance is claimed.

## Windows acceptance

Follow the checklist in `PHASE-3-BUILD-TEST-INTELLIGENCE.md` after running `Validate-RunMind-Windows.ps1`. Record actual tool versions, representative project types, approvals, exit codes, working directories, timeouts and output truncation from the Windows run.
