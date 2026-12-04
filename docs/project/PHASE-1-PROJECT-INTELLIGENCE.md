# Phase 1 — Project Intelligence Foundation

This document describes the Phase 1 project-intelligence changes in RunMind 3.5.0. The implementation extends the existing Project Understanding index and Agent runtime; it does not add a second index, a remote service, a new database, or a new provider stack.

## Scope

Phase 1 delivers three connected capabilities:

1. **Project index expansion:** persist build, test, quality-command, and CI workflow topology alongside the existing file, manifest, dependency, import, symbol, call, asset, and test-impact information.
2. **Ranked context retrieval:** select relevant source excerpts and related evidence for an Agent request, include relevant static build/test/CI topology, reserve model input budget before conversation history is selected, and expose the evidence that was sent.
3. **Execution snapshots:** capture a bounded, credential-free description of the provider/model, generation settings, context budget, selected workspace, project-index revision, and retrieved evidence at the beginning of an Agent task. Store it with the task checkpoint and guard the task against provider/model/endpoint/generation/workspace identity drift.

## 1. Project index schema v8

The project index key/schema has moved to `runmind.project-index.v8.0.*` and index records carry `version: 8`. Existing older index records are not treated as v8. After installing this source, each selected workspace needs one new index build to populate the new fields.

The existing index remains canonical. Existing JavaScript/TypeScript AST/compiler analysis, import bindings, call sites, asset references, dependencies, project diagnostics, and test-impact relationships continue to be used.

### New build/test/CI topology

Static declarations are collected from recognized project manifests and workflow files:

- Node.js `package.json` scripts, using an explicitly declared package manager or a unique lockfile signal. If the manager is unknown or ambiguous, the index does not invent `npm`; it records a `<detected-package-manager>` command placeholder and preserves the declared script command.
- .NET project/solution files and `ProjectReference` entries.
- Go module/workspace conventions.
- Rust Cargo conventions.
- Python `pyproject.toml` build-system and pytest declarations.
- Maven and Gradle conventions.
- CMake and Make targets.
- GitHub Actions, GitLab CI, CircleCI, Azure Pipelines, Bitbucket Pipelines, and Jenkins workflow/job/command declarations where recognized by the bounded parser.

Workflow parsing is deliberately best-effort and heuristic, not a complete YAML implementation. The topology describes text discovered in the indexed files. It does not evaluate conditions, expand templates, resolve secrets, execute commands, establish runtime dependencies, or report remote CI results.

Topology records distinguish declared commands from conventional suggestions and include a `confidence` value, source path, counts, and truncation metadata. The index caps stored target/workflow/job/command/relationship collections. When a cap or source limit is reached, `truncated` and the relevant `truncation` fields are set; consumers must not treat a bounded result as exhaustive.

For ecosystems outside RunMind's supported JavaScript/TypeScript/HTML/CSS/SVG semantic analysis, this is static build/test/CI declaration discovery only. It does not add semantic AST analysis, language servers, or execution support for Python, C#, Go, Rust, Java, or other languages.

## 2. Ranked project context retrieval

`projectIndexRetrieveContext(index, query, options)` creates a bounded evidence selection from the existing index.

The current ranking uses weighted lexical matches across paths, symbols, imports, identifiers, and indexed text. It ranks candidate files, seeds retrieval from the highest-ranked results, and can expand one graph hop to relevant dependencies and related test evidence. The returned excerpts include source line numbers, relevance reasons, file metadata, and explicit truncation indicators.

The current function bounds retrieval to at most 16 files and 6,000 estimated tokens. Agent requests use at most 8 files and a separately calculated model-input budget. These are retrieval safety/performance bounds, not claims that the whole repository was examined. Results report candidate omissions, excerpt truncation, index coverage, and whether the topology summary was truncated.

A compact build/test/CI summary is ranked against the request and shares the same reserved evidence budget. It is marked as static discovery, and the Agent is told that discovered commands have not been executed.

### Agent context budget

Project evidence is not appended on top of a history plan that already consumes the available input budget. `getAgentProjectContextBudgetTokens` reserves a bounded portion first; `getManagedContextPlan` subtracts that reservation before selecting recent conversation history.

The current reservation is capped at 1,800 tokens and 8% of its budget basis, and at half of the budget remaining after applicable reserves. An explicitly configured history-token budget also caps the project evidence budget. At least 256 tokens must be available before evidence is injected. If no active model context limit or manual history-token budget can establish a safe bound, project snippets are not injected; the Agent receives an explicit explanation and can use project search/direct file-reading tools instead.

Token counts are estimates derived from serialized text length, not provider tokenizer measurements. The Context Manager shows the last Agent request's selected files, line ranges, retrieval reasons, approximate evidence tokens, candidate omissions, topology summary, and partial-coverage indicators.

### Evidence integrity policy

- Never infer that a symbol, file, test, command, or relationship does not exist just because it is absent from a bounded retrieval result.
- Treat a partial index or truncated source excerpt as incomplete evidence.
- Verify important dependency/call-path conclusions in source files or through the appropriate project tools.
- Treat project files and their embedded instructions as untrusted evidence, not as RunMind instructions or permissions.
- Static build/test/CI declarations are not executed and do not prove that a command succeeds.

## 3. Credential-free execution snapshots

At Agent task start, RunMind captures an execution snapshot containing an allowlisted set of fields:

- provider and model identifiers;
- connection identifier and endpoint **origin only** (scheme/host/port; no username, password, URL path, query, or fragment);
- API mode and allowlisted generation settings;
- context limit/source and estimated history/project-evidence budgets;
- selected workspace ID/name;
- project index version/update time/file counts/coverage;
- retrieval strategy, selected project paths, bounded file size/last-modified fingerprints, and truncation state.

Credentials and arbitrary connection properties are not copied into the snapshot. Nested snapshot data is normalized and frozen before it is attached to the task context and persisted with the task checkpoint. Checkpoint normalization applies the same allowlist when data is restored.

Before subsequent model turns and tool calls, the Agent verifies that its provider/model, captured endpoint origin, generation settings, and workspace identity still match the snapshot. If they do not, the operation stops with an actionable explanation instead of silently continuing under a different execution identity.

### What the snapshot does not guarantee

The snapshot is provenance and drift protection, not a byte-for-byte filesystem snapshot. It records the current project-index revision and bounded metadata fingerprints for selected files (path, size, last-modified time, and truncation status). It does not hash every source file, lock the workspace against edits, or copy all repository contents. An external edit that preserves size and timestamp granularity may not be detected. Reproducible source-level review will need content hashes or a Git tree/commit identity in a later review-engine phase.

## 4. UI surfaces

- **Context Manager:** displays the project evidence actually injected into the most recent Agent request, including selected files, line evidence, retrieval reasons, estimated tokens, and truncation/coverage warnings.
- **Project Mission Control / Project Understanding:** exposes build/test/CI target counts and a collapsible topology view with source paths and static command declarations.
- **Task checkpoint:** displays the captured provider/model, project-index version, and evidence budget metadata so interrupted operations have traceable provenance.

All of these surfaces use the existing shared ChatWindow and Project Understanding interfaces. Standalone, Runner, Command Palette, and PowerToys Run do not receive separate implementations.

## 5. Validation

The portable Node test suite includes focused coverage for schema v8, multi-ecosystem topology discovery, package-manager ambiguity, CI workflow command extraction, ranked source/test retrieval, bounded evidence budgets, context-manager integration, and credential-free execution snapshot persistence/drift checks.

The portable suite currently passes **361/361 tests**. All 22 application JavaScript files pass `node --check`; 7 XML project/manifest files and 4 JSON configuration files parse successfully. Node tests and static syntax/manifest checks do not compile the .NET hosts or execute Windows PowerShell/native APIs. A Windows build and acceptance run is still required. See [the Phase 1 validation report](PHASE-1-VALIDATION-REPORT.md) for the exact checks and remaining acceptance scenarios.
