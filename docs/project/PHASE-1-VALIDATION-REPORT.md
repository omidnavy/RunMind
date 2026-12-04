# Phase 1 Project Intelligence — Validation Report

Date: 2026-11-30  
Source version: RunMind 3.5.0  
Validation type: portable source and regression checks; not Windows certification

## Result

The complete portable Node test suite passed **361/361 tests** with no failures, cancellations, skips, or todos.

Additional source checks:

- **22** application JavaScript files passed `node --check`.
- **7** XML project/manifest files parsed successfully.
- **4** JSON configuration files parsed successfully.
- No temporary workflow debug marker remained in the source.

The full test suite covers existing functionality and the Phase 1 regressions for:

- Project-index schema v8 and cross-ecosystem build/test/CI topology discovery.
- Node package-manager ambiguity handling.
- GitHub Actions and GitLab CI command extraction, including multiline declarations.
- Static topology declaration versus actual command execution.
- Relevance ranking, related dependency/test evidence, line-numbered snippets, and bounded retrieval.
- Explicit candidate/source/topology omissions and partial index coverage.
- Agent context injection and evidence-budget reservation before history selection.
- Manual history-token ceilings when the detected model context window is larger.
- Credential-free execution snapshot normalization, checkpoint persistence, and provider/model/endpoint/generation/workspace drift checks.

## Important limitations

This environment did not provide `dotnet`, `msbuild`, `pwsh`, or Windows PowerShell. Consequently:

- The C# host projects were not compiled.
- PowerShell scripts and Windows native bridge operations were not executed.
- The actual WebView UI was not launched in any of the four Windows hosts.
- No live provider request was performed to measure real tokenizer usage or validate a model-specific context window.
- Static build/test/CI commands were not executed, and remote CI status was not queried.

The execution snapshot captures provider/model configuration, endpoint origin, generation settings, context budgets, workspace/index identity, and metadata fingerprints for selected evidence files. It does **not** hash or lock the entire repository. External source edits that preserve the recorded file size and last-modified timestamp may not be detected.

The project-index schema moved to v8. Existing v7 records are not treated as v8; each workspace must be indexed once after installing this source to populate the new topology fields.

## Windows acceptance still required

On a Windows development machine:

1. Build all RunMind hosts using the repository's normal build process.
2. Select a test workspace and verify that the v8 index is rebuilt once and then reused incrementally.
3. Check Project Understanding / Mission Control for target counts and static workflow declarations.
4. Ask the Agent to explain a project subsystem and inspect the Context Manager to confirm selected source files, lines, topology evidence, approximate evidence tokens, and truncation/coverage warnings.
5. Set a small manual history-token budget with a model that advertises a larger active context window; confirm project evidence respects the smaller configured budget.
6. Start an Agent task, then change the selected provider/model or workspace before the next operation; confirm the task refuses to continue under a mismatched execution identity.
7. Verify credentials and full endpoint paths are absent from stored execution snapshots/checkpoints.

Do not treat this report as a successful .NET build or Windows runtime certification.
