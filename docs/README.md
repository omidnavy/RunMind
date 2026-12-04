# RunMind documentation

This index is the map for the maintained RunMind guides. Start with the [repository front page](../README.md) for the product overview, or use the [Build and Setup guide](getting-started/BUILD-AND-SETUP.md) to build and install the Windows hosts.

## Getting started

- [Build and setup](getting-started/BUILD-AND-SETUP.md) — prerequisites, release build, host installation, model-server configuration, and validation.

## Product and Agent

- [Feature matrix](product/FEATURE-MATRIX.md) — current host/capability map and explicit limits.
- [Agent capabilities](product/AGENT-CAPABILITIES.md) — Agent tools, policies, and capability boundaries.
- [Advanced intelligence and extensibility](product/ADVANCED-INTELLIGENCE-AND-EXTENSIBILITY.md) — Change Impact Explorer, Development Session Timeline, System Intelligence, orchestration, MCP, Skills, adapters, and Runner plugins.
- [Project understanding and diagnostics](product/PROJECT-UNDERSTANDING-AND-DIAGNOSTICS.md) — project indexing, architecture, and diagnostic summaries.
- [Project Mission Control](product/PROJECT-MISSION-CONTROL.md) — project health and workflow context.
- [Phase 2 — Independent Verification Engine](project/PHASE-2-INDEPENDENT-VERIFICATION.md) — deterministic diagnostics rechecks, evidence integrity, verification status semantics, and limits.
- [Phase 3 — Build & Test Intelligence](project/PHASE-3-BUILD-TEST-INTELLIGENCE.md) — change-aware target recommendations, fixed executors, approval boundaries, and validation limits.
- [Phase 4 — Code Review](project/PHASE-4-CODE-REVIEW.md) — local and remote Git review workflows, evidence integrity, saved findings, progress recovery, provider credentials and publishing boundaries.
- [Change Impact Explorer v2](product/CHANGE-IMPACT-EXPLORER-V2.md) — Git-aware change analysis, evidence, and confidence semantics.
- [Unified workspace selection](product/UNIFIED-WORKSPACE-SELECTION.md) — workspace identity and shared-host behavior.

## Developer workflows

- [Development intelligence](developer/DEVELOPMENT-INTELLIGENCE.md) — Git review, build/test intelligence, dependencies, environment checks, and recovery evidence.
- [Developer infrastructure](developer/DEVELOPER-INFRASTRUCTURE.md) — shared developer-tool architecture and operating contract.
- [API and backend testing](developer/API-BACKEND-TESTING.md)
- [Development server management](developer/DEVELOPMENT-SERVER-MANAGEMENT.md)
- [Node.js debugger](developer/NODE-DEBUGGER.md)
- [Node.js runtime diagnostics and profiling](developer/NODE-RUNTIME-DIAGNOSTICS-PROFILING.md)
- [Playwright browser integration](developer/PLAYWRIGHT-BROWSER-INTEGRATION.md)

## Windows System Manager

- [System Manager operations](system/SYSTEM-MANAGER-OPERATIONS.md)
- [System Manager health intelligence](system/SYSTEM-MANAGER-HEALTH-INTELLIGENCE.md)
- [System Manager application adapters](system/SYSTEM-MANAGER-ADAPTERS.md)
- [Live Resource Intelligence](LIVE-RESOURCE-INTELLIGENCE.md)
- [Process Intelligence](system/PROCESS-INTELLIGENCE.md)
- [Process Intelligence Windows acceptance](system/PROCESS-INTELLIGENCE-WINDOWS-ACCEPTANCE.md)
- [P7 implementation audit](P7-IMPLEMENTATION-AUDIT.md)
- [P7 Windows acceptance](P7-WINDOWS-ACCEPTANCE.md)

## RunMind Runner

- [Runner implementation](runner/RUNNER-IMPLEMENTATION.md)
- [Runner unified search](runner/RUNNER-UNIFIED-SEARCH.md)
- [Runner window UX and ranking](runner/RUNNER-WINDOW-UX-AND-RANKING.md)

## Security and privacy

- [Security and privacy](security/SECURITY-AND-PRIVACY.md) — credential storage, data flows, execution boundaries, and untrusted content.

## Project status and releases

- [3.6.0 validation report](project/3.6.0-VALIDATION-REPORT.md) — full portable-test, version and clean-archive validation results.
- [Build and validation status](project/BUILD-STATUS.md) — current source-level checks, Windows certification status, and open release gates.
- [Phase 2 validation report](project/PHASE-2-VALIDATION-REPORT.md) — portable tests and remaining Windows acceptance requirements.
- [Phase 3 validation report](project/PHASE-3-VALIDATION-REPORT.md) — build/test recommendation and execution regression checks, plus Windows acceptance requirements.
- [Phase 4 validation report](project/PHASE-4-VALIDATION-REPORT.md) — Code Review UI/tool contracts and remaining Windows acceptance requirements.
- [Roadmap](../ROADMAP.md) — remaining priorities and future candidates.
- [RunMind 3.6.0 release notes](releases/3.6.0-RELEASE-NOTES.md)
- [RunMind 3.4.1 release notes](releases/3.4.1-RELEASE-NOTES.md)
- [RunMind 3.4.0 release notes](releases/3.4.0-RELEASE-NOTES.md) — previous feature release.
- [Changelog](../CHANGELOG.md) — product-level milestone history.

## Historical records

- [Archive index](archive/README.md) — milestone implementation audits, Windows acceptance checklists, validation reports, old release notes, and intermediate build notes.
- [Validation report index](archive/validation-reports/README.md) — archived validation snapshots grouped by project phase and capability.

Historical documents describe the code and behavior at the time they were written. They are retained for context and are not current setup instructions or proof that the current source has passed Windows validation.
