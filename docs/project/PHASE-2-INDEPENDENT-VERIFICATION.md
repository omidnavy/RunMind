# Phase 2 — Independent Verification Engine

## Purpose

Phase 2 adds a read-only verification stage that operates independently of model-generated wording on top of the Phase 1 Project Intelligence index. It is designed to reduce unsupported Project Diagnostics and Agent findings without treating the presence of a file, line range, or source quote as proof that a natural-language allegation is true.

The verifier re-evaluates registered deterministic static diagnostics against the indexed project snapshot. Manifest and lockfile facts are parsed/recomputed in the verifier; parser errors and import/cycle relationships are rechecked from the facts already recorded by the Phase 1 indexer. This is independent of the model's conclusions, but it is not a second source parser or a separately constructed import graph. For arbitrary submitted findings, it checks evidence-reference integrity and deliberately leaves the natural-language claim unverified unless a future claim-specific validator is implemented.

## Architecture

The implementation is the shared browser-side module:

- `Shared/ChatWindow/scripts/agent/verification.js`
- Global API: `RunMindVerification`

It reuses the Phase 1 project index and adds no database, service, graph store, native process, or provider-specific implementation.

Public methods:

- `auditEvidence(index, evidence)` — validates workspace-relative paths, indexed-file presence, line ranges, exact quotes, and whether source text is truncated.
- `assessFinding(index, finding, options)` — runs a registered deterministic rule evaluator, audits evidence, and derives status/confidence. The result method is `deterministic-index-fact-recheck` to make its data boundary explicit.
- `verifyProjectDiagnostics(index, report)` — independently rechecks every Project Diagnostics check and adds per-check and aggregate verification metadata.
- `verifySubmittedFindings(index, findings)` — checks generic Agent-submitted findings and optional registered rule IDs. Natural-language claims remain unverified.

The script is loaded after `project-index.js` and before Agent tool execution in `Shared/ChatWindow.html`.

## Verification semantics

Finding status and confidence are separate from diagnostic severity.

| Status | Meaning |
|---|---|
| `verified` | The registered deterministic static condition was reproduced against a sufficiently complete indexed scope and evidence references are consistent. |
| `partially-verified` | A supported condition was reproduced, but an evidence reference or source/index coverage is incomplete. |
| `rejected` | The supported condition was not reproduced within a complete verification scope. |
| `unverified` | No supported verifier exists, the required facts are unavailable, or incomplete coverage prevents a reliable conclusion. |

Confidence is currently `high`, `medium`, or `low` and communicates the strength/completeness of the deterministic result. It is not a probability that a vulnerability exists.

A rejected diagnostic means that the exact registered static condition was not reproduced. It does not prove that the project has no related issue. Absence-based conclusions are downgraded to `unverified` when their relevant verification scope is incomplete.

### Evidence integrity is not claim verification

Evidence checks establish only that:

- a supplied path is a safe workspace-relative path;
- that path is present in the current index;
- a supplied line range fits the available indexed text; and/or
- an exact supplied quote appears in the indexed text.

These checks do **not** prove causation, runtime behavior, exploitability, data flow, or the truth of an arbitrary natural-language claim. A matching quote can still be irrelevant to the allegation.

When a submitted finding includes `rule_id`, the rule result applies only to the exact documented semantics of that registered rule. It does not prove that the user's separately worded claim is true. `verifySubmittedFindings` therefore keeps `claimStatus` as `unverified` and reports the rule assessment separately.

## Supported Project Diagnostics rule IDs

The current deterministic evaluator registers:

- `invalid-package-json`
- `invalid-json-manifest`
- `invalid-package-scripts`
- `invalid-package-script`
- `invalid-package-dependencies`
- `package-lock-name-mismatch`
- `package-lock-version-mismatch`
- `multiple-lockfile-managers`
- `package-manager-conflict`
- `package-manager-ambiguous`
- `lockfile-missing`
- `package-scripts-missing`
- `script-build`
- `script-test`
- `tests-not-discovered`
- `tests-discovered`
- `source-parse-errors`
- `unresolved-imports`
- `circular-dependencies`
- `index-truncated`
- `tooling-configurations`
- `typescript-config-missing`
- `node-engine-declared`
- `unsupported-package-manager-declaration`

A regression test compares rule IDs emitted by `projectIndexBuildDiagnostics` with the verifier's registry. A future Project Diagnostics rule cannot silently ship without being added to the registry or an explicit test/update to the supported-rule contract.

The checks are re-evaluated from indexed project facts (manifest contents, lockfile signals, source parse metadata, discovered test files, import graph and index coverage). For parser/import-graph rules, the verifier checks Phase 1 index metadata; it does not rerun an independent parser or module resolver. It does not execute compilers, package managers, tests, security scanners or arbitrary project commands.

## Agent and product integration

### `project_diagnostics`

The existing read-only tool now returns the original diagnostics with an additional `verification` object on each check and a report-level verification summary. Raw diagnostic readiness and severity calculations remain based on the original diagnostics; verification metadata is additive.

### `verify_project_findings`

A new read-only workspace tool accepts 1–50 findings, with at most 12 evidence references per finding. It accepts an optional registered `rule_id`, a natural-language claim, and workspace-relative evidence paths/line ranges/quotes. Its summary distinguishes rule-verified, rule-partially-verified, rule-rejected, rule-unverified, evidence-only, and claim-unverified counts. Unsupported rule IDs remain unverified. It does not modify files or execute code.

### Project Mission Control

Mission Control's diagnostics section includes the same independent verification summary. Its existing readiness inputs continue to use the original diagnostic report so verification metadata does not silently change project health calculations.

### Agent instructions and workflows

The Project Diagnostics and Mission Control workflows now distinguish rule rechecks from evidence-reference checks. They must not call a generic finding verified simply because its source path, line range or quote exists. The new tool is classified as read-only and available to the relevant workspace workflow.

## Limits and safety boundaries

- Verification is scoped to the current indexed project snapshot; it does not read arbitrary paths outside the workspace index.
- Evidence paths are workspace-relative. Absolute paths and traversal segments are rejected.
- Findings and evidence inputs are bounded (50 findings, 12 evidence items per finding, bounded text lengths). The result reports submitted, processed, and omitted counts; evidence omission downgrades a deterministic result to `partially-verified` rather than silently treating it as complete.
- Truncated source or index coverage is surfaced and can downgrade conclusions.
- A registered static rule verifies only the exact condition encoded by that rule.
- Parser/import/cycle findings are checked against Phase 1 index metadata, not reconstructed by a second parser/resolver.
- Generic security, correctness, performance, causation and runtime allegations remain unverified until claim-specific validators exist.
- No compiler, test runner, native PowerShell command, operating-system probe, remote service, dependency audit or exploitability test is performed.
- This engine is not a security certification or substitute for human review.

## Compatibility

The feature uses the existing ChatWindow, Agent tool catalog, project index, workspace gate and provider-neutral tool dispatch. Standalone, Runner, PowerToys Run and Command Palette continue to use the shared ChatWindow implementation. No host-specific verifier implementation is introduced.

## Validation

The Phase 2 portable validation report is maintained at `docs/project/PHASE-2-VALIDATION-REPORT.md`. Windows/.NET compilation, PowerShell execution and native-host acceptance remain separate validation gates and must be run on a Windows build machine.
