# Changelog

## 3.5.0 — Agent Toolsets and host-specific GitHub release archives

- Add editable Agent Toolset profiles, group-level preferences, individual tool overrides, and a live inventory view of tool configuration and exposure.
- Preserve System Manager's existing native master/capability settings and workspace access conditions as authoritative availability gates.
- Apply one shared tool-eligibility policy to model-facing tool definitions and execution dispatch; disabled tools are not exposed and cannot be invoked through the Agent executor.
- Extend `list_available_tools` with provider-neutral toolset reporting, per-tool execution counts and last outcomes while preserving its existing pagination and exact exposed-tools list. Accepted-but-unverified application handoffs remain distinct from failures.
- Keep provider-specific tool-call schemas and streaming behavior inside the existing adapters.
- Extend `Build-Release-x64.bat` to create `standalone-3.5.0.zip`, `runner-3.5.0.zip`, `powertoysrun-3.5.0.zip`, and `commandpalette-3.5.0.zip` under `Release\GitHub-Releases`.
- Include the corresponding installers and required deployment scripts in the PowerToys Run, Command Palette, and Runner release archives.
- Align all four host versions, PowerToys Run metadata, Runner installer metadata, MCP client identification, and Command Palette MSIX identity at `3.5.0` (`3.5.0.0` for MSIX).
- Extend the existing Project Understanding index to schema v8 with static build, test, quality-command, and CI workflow topology across recognized Node, .NET, Python, Go, Rust, Maven, Gradle, CMake, Make, and CI manifest conventions.
- Add relevance-ranked project context retrieval with related dependency/test evidence, bounded line-numbered excerpts, explicit partial-coverage reporting, and compact build/test/CI evidence.
- Reserve a bounded project-evidence budget before conversation-history selection and expose the actual selected evidence and estimated token use in Context Manager.
- Capture credential-free Agent execution snapshots for provider/model, generation settings, context budgets, workspace/index identity, and selected evidence metadata; persist snapshots with task checkpoints and reject execution-identity drift.
- Document Phase 1 behavior, index migration, retrieval bounds, static-topology limitations, snapshot privacy, and remaining Windows validation in `docs/project/PHASE-1-PROJECT-INTELLIGENCE.md`.
- Add a shared, read-only Independent Verification Engine that rechecks registered Project Diagnostics rules against indexed project facts and validates evidence path/line/quote integrity without treating reference matches as proof of natural-language claims.
- Add the workspace-scoped `verify_project_findings` tool, per-check verification status/confidence in Project Diagnostics, and verification summaries in Project Mission Control.
- Surface file/manifest-level truncation as `index-truncated` and skip malformed-JSON conclusions when the manifest text itself is marked truncated.
- Register every currently emitted Project Diagnostics rule with a deterministic verifier and add regression coverage for unsupported claims, incomplete indexes, truncated evidence, mismatched quotes, traversal paths, explicit omitted-item counts, and rule-registry drift.
- Document verification semantics, supported rules, safety boundaries, and remaining Windows acceptance in `docs/project/PHASE-2-INDEPENDENT-VERIFICATION.md`.
- Add Phase 3 Build & Test Intelligence on the existing project topology: scoped target catalogs, changed-file and CI-workflow recommendations, monorepo-aware package selection, and cross-ecosystem test-file candidates with explicit confidence.
- Add `project_run_build_test_target`, which accepts only a current indexed target ID, refreshes the index before execution, uses fixed reviewed invocation plans, and always requires fresh approval through the existing native process bridge. CMake placeholders, ambiguous Go workspaces, missing Gradle wrappers, and unregistered executors remain recommendation-only.
- Report native 512-KB-per-stream capture limits and ChatWindow stdout/stderr response limits with explicit omitted-character counts; retain only redacted run summaries in local project memory.
- Document supported executors, recommendation scope, CI/test discovery limitations, approval risks, and Windows acceptance in `docs/project/PHASE-3-BUILD-TEST-INTELLIGENCE.md`.
- Add a shared, read-only Code Review workspace to the canonical ChatWindow, backed by the existing Git snapshot, Project Intelligence context retrieval, Phase 2 evidence assessment, and Phase 3 test/build recommendations.
- Add bounded `project_code_review_context` and `submit_project_code_review` Agent tools; capture a workspace-scoped Git/index snapshot, require fresh Git-read approval, inspect relevant source with existing file tools, normalize/deduplicate/severity-sort findings, and persist up to 20 local review records per workspace.
- Keep natural-language code/security claims explicitly unverified; separate supported deterministic rule results from evidence-reference integrity and expose partial/truncated coverage.
- Add severity/evidence/search filters, finding details, test recommendations, coverage limitations, Ask Agent follow-up, and Markdown export. The first release is local and read-only: it does not edit files, run tests, stage/commit changes, or publish remote pull-request comments.
- Document Code Review scope, evidence semantics, workflow, bounded result payloads, local history and Windows acceptance in `docs/project/PHASE-4-CODE-REVIEW.md`.

This file records product-level milestones, not every implementation patch. Detailed historical entries are retained in [the archived changelog](docs/archive/historical-changelog/CHANGELOG-DETAILED-HISTORY.md).

## 3.4.1 — Release metadata alignment and repository front page

- Unified the four host project versions at `3.4.1`, the PowerToys Run plugin and Runner installer metadata at `3.4.1`, and the Command Palette MSIX project/package identity at `3.4.1.0`.
- Updated the MCP client identification version to `3.4.1` so remote MCP servers receive the current client version.
- Expanded the host-version regression check to cover all four projects, plugin manifest, MSIX identity, MCP client identification and Runner uninstall display metadata.
- Rebuilt the GitHub README as the repository front page, restoring all bundled screenshots with clear historical-capture labels and adding practical product, host, integration, security, build and documentation guidance.
- No new application feature or behavioral change is intended in this release; native Windows build and acceptance remain required before binary-release certification.

## 3.4.0 — Runner and intelligence expansion

- Added the optional Runner Quick Host with unified launcher search, inline model answers, configurable activation/ranking, dynamic sizing and Full Chat handoff.
- Expanded Change Impact Explorer with Git-aware changesets, symbol/dependency/asset impact, test candidates, coverage evidence and confidence-aware risk reporting.
- Added Live Resource Intelligence with bounded CPU, memory, GPU, network and process-I/O monitoring.
- Added Process Intelligence: on-demand process inspection and confirmed close/terminate/restart actions with process identity and service/protected-process safeguards.
- Refreshed repository front-page documentation and consolidated current build/security guidance.

## 3.3.x — Developer intelligence and stabilization

- Added Node Inspector debugging/profiling, Playwright browser workflows, API/backend testing and development-server management.
- Hardened shared WebView/native bridge boundaries, bounded diagnostic process output and improved WebView2 startup coordination.
- Identified credential-at-rest protection and Windows certification as open release gates; portable tests are not production sign-off.

## 3.2.x — System Manager health intelligence

- Added event/crash correlation, finite resource sampling, storage/reliability reporting, security posture and targeted network diagnostics.
- Expanded application/service/process and adapter management with native permission checks and confirmations.

## 3.1.x — Agent capabilities

- Added bounded orchestration, task checkpoints/recovery review, MCP resource discovery and expanded Skills/project context.
- Added artifact verification and evidence-aware Agent workflows.

## 3.0.x — Developer infrastructure

- Added Node.js debugger/profiling foundations, Playwright integrations, API testing, development-server lifecycle management, SQLite and container workflows.

## 2.8.x — Project intelligence

- Added project understanding/diagnostics, dependency and test impact analysis, and Project Mission Control.

## 2.7.x — Workspace foundation

- Established unified workspace selection and bounded native file operations shared by the Full Agent hosts.
