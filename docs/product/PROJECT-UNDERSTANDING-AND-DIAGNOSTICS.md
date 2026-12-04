# Project understanding and diagnostics

These are separate developer capabilities built on the same persistent project index.

## Project Understanding

Project Understanding is the codebase intelligence layer. It maps architecture, entry points, modules, dependency direction, exports, symbols, references, calls, and important execution paths. It uses the persistent index, JavaScript AST analysis, TypeScript compiler/checker analysis where supported, module-resolution evidence, source inspection, and a bounded SVG asset-reference graph. SVG is indexed as a first-class vector asset; local `href`/`xlink:href` links and references from HTML/CSS are normalized relative to their owning files. SVG is not treated as a programming language. It is intended to be reused by implementation, debugging, code review, and impact analysis.

It does not run build commands, install dependencies, or change project files. Import-graph heuristics are discovery hints; important relationships must be checked in source.

## Project Diagnostics

Project Diagnostics is the operational health/readiness layer. It checks manifest validity, dependency and lockfile consistency, configured toolchains, project scripts, build/test/lint configuration, JavaScript/TypeScript test discovery, environment requirements, and—when explicitly approved—installed runtime/tool versions and actual build/test/audit results.

Static observations, live environment probes, and executed commands must be reported separately. The workflow is read-only by default. It does not install, upgrade, repair, format, or modify source/configuration files. Supported static checks are independently re-evaluated by the Phase 2 Verification Engine; unsupported checks and incomplete scopes remain explicitly unverified.

## Independent Verification

The shared `RunMindVerification` module deterministically rechecks registered Project Diagnostics rules against the indexed project snapshot and validates evidence-reference integrity (workspace-relative path, line range and exact quote). Verification status (`verified`, `partially-verified`, `rejected`, or `unverified`) and confidence are reported separately from severity. A path, line range or quote match does not prove a natural-language claim. The read-only `verify_project_findings` tool leaves unsupported claims unverified and reports submitted/processed/omitted counts when bounded inputs are exceeded. See [Phase 2 — Independent Verification Engine](../project/PHASE-2-INDEPENDENT-VERIFICATION.md) for supported rules and limitations.

## Project Mission Control

Project Mission Control is the read-only structured control center over the same persistent index. It reports index freshness/completeness, architecture coverage and examples, full static diagnostic checks, release criteria, prioritized evidence-backed next actions and optional test-impact results for explicitly supplied changed paths. If the index is older than five minutes, it attempts an incremental refresh and discloses a failed refresh rather than silently presenting stale data as current. Its Settings dashboard is rendered with safe DOM APIs and the Agent tool returns the same versioned report. It does not become a second index or execute commands. Its diagnostics section includes the independent Phase 2 verification summary; verification metadata does not change the underlying release-readiness calculations.

## Test Impact Analysis

Test Impact Analysis accepts explicit workspace-relative changed paths and follows reverse static import dependencies for JavaScript/TypeScript changes to find direct and transitive JavaScript/TypeScript test candidates. Other indexed file types are reported as unanalysed. Filename-only matches are low-confidence suggestions. It never infers a Git diff, runs tests, or treats heuristic relationships as proof; dynamic imports and external test harnesses remain limitations.

## Release Readiness

Release Readiness checks static release hygiene: version metadata, changelog/README presence, CI configuration, test discovery, package-manager/lockfile consistency, build/test scripts, and diagnostic errors. Git cleanliness, live vulnerability results, builds/tests, signatures, SBOMs, package artifacts and publication are separate verification gates and are not claimed by static checks.

## Build & Test Intelligence

Phase 3 extends the same index with scoped build/test/quality target catalogs and change-aware recommendations. `project_build_test_intelligence` incrementally refreshes the index and can use explicit changed paths or approved Git status to recommend the most relevant project targets. JavaScript/TypeScript test impact reuses the existing reverse-import graph; other ecosystems receive project-level target recommendations and low-confidence conventional test-file candidates. A changed CI workflow can recommend only targets linked by the indexed workflow relation. Remote CI status is not queried.

`project_run_build_test_target` accepts only an exact target ID from the current catalog, refreshes and resolves it again, and always requires fresh approval. Supported fixed executors cover declared Node package scripts, .NET projects/solutions, Go `go.mod` modules, Cargo, Python `pyproject.toml`, Maven, Gradle with an indexed Windows wrapper, and simple Make targets. CMake placeholders, ambiguous Go workspaces, absent Gradle wrappers, and unknown executors remain recommendation-only. Native build/test operations may execute project code, modify build artifacts, use the network or download dependencies; approval does not sandbox them. Output capture/display limits are reported explicitly. See [Phase 3 — Build & Test Intelligence](../project/PHASE-3-BUILD-TEST-INTELLIGENCE.md) for all executor and coverage boundaries.

## Relationship to Build & Test and Debugging

Project Diagnostics reports static configuration and readiness observations. Build & Test Intelligence recommends and—only after fresh approval—executes exact indexed targets. Debugging investigates runtime behavior using the relevant runtime debugger, logs, and reproduction steps.

All three consume Project Understanding rather than duplicating its index or symbol graph.

## Workspace behavior

The selected conversation workspace is now native-host-owned and shared with Agent file operations through a path-contained file bridge. Project Understanding, Project Diagnostics, Project Mission Control, Test Impact Analysis and static Release Readiness use this same workspace. Live environment probes and build/test commands use relative paths inside it and require fresh approval. Browser-only contexts without a native host retain the browser directory-picker fallback.
