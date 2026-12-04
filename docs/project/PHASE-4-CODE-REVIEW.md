# Phase 4 — Code Review

Phase 4 adds a local, read-only Code Review workflow to the existing shared ChatWindow. It composes the Phase 1 Project Intelligence/index/context retrieval, the Phase 2 evidence-integrity verifier, the Phase 3 build/test recommendations, and the existing Git/native workspace adapters. It does not create a second index, database service, web frontend, native bridge, or provider-specific review implementation.

## User experience

The shared ChatWindow has a **Code Review** toolbar entry. It opens a workspace with:

- Local review history for the selected canonical workspace.
- A start action for the current local Git working tree.
- Review summary and changed-file metrics.
- Severity, evidence-state, and text filters.
- Finding list and detail/evidence panel.
- Recommended test, quality, and build targets.
- Coverage/limitation disclosure.
- Markdown export and an **Ask Agent** follow-up that discusses the saved report without editing files.

The modal uses the current theme tokens, safe text-node rendering, keyboard Escape handling, focus restoration, and a focus trap. Starting a review closes the modal before sending the workflow request, so the user can see normal Agent progress and approval prompts in ChatWindow.

The UI is part of `Shared/ChatWindow.html` and shared ChatWindow assets. It is not implemented separately in Standalone, Runner, PowerToys Run, or Command Palette.

## Workflow

1. The user selects a project workspace and starts Code Review.
2. The built-in `review-changes` workflow calls `project_code_review_context`.
3. RunMind checks the selected native workspace identity and requests fresh Git-read approval.
4. The existing native Git adapter captures the current branch, staged and unstaged diffs, changed/untracked paths, conflict status and whitespace checks. No Git state is modified.
5. The existing Project Intelligence index is incrementally refreshed. The existing Git-snapshot analyzer supplies change/symbol/dependency impact. Context Retrieval supplies a small ranked evidence dossier. Phase 3 supplies test, quality and build recommendations.
6. The Agent reads changed source and relevant neighbors with the existing `read_file` tool, analyzes concrete correctness/security/regression/performance/compatibility/error-handling/concurrency/test risks, and prepares structured findings.
7. The Agent calls `submit_project_code_review` once with the exact current `review_id`.
8. RunMind validates the session/workspace/index revision, normalizes and deduplicates findings, asks Phase 2 to assess evidence/rule references, and stores the result in local workspace history.
9. The UI loads the saved record. The user can filter findings, inspect evidence, review test recommendations, ask a follow-up question, or export Markdown.

If no changes are found, the workflow reports that there is nothing to review and does not create a misleading empty review. If the Git snapshot or index is partial, the review reports that limitation.

## Agent tools and contracts

### `project_code_review_context`

- Workspace-scoped and requires a selected canonical native workspace.
- Requires fresh `gitRead` approval inside the tool.
- Captures the current local working tree only; this is not remote pull-request review or an entire branch-history audit.
- Incrementally refreshes the existing project index before preparing context.
- Returns a bounded diff preview (default 8,000 characters, accepted range 5,000–10,000), up to 50 changed-file/path entries, up to 50 untracked path names, up to 20 changed symbols, up to four ranked evidence files / 750 context tokens, and compact architecture/test/build recommendations.
- Returns total counts and omitted-item/character metadata where applicable. Larger source files are read with `read_file` on demand rather than inflating the initial tool result.
- Stores up to 10 pending review sessions per workspace for three hours. Each session captures a unique review ID, workspace fingerprint, Git branch, index revision and change metadata.
- Does not execute commands, edit files, stage/unstage, commit, stash, switch branches, install dependencies, or create findings.

### `submit_project_code_review`

- Accepts only a `review_id` returned for the same selected workspace and a non-expired session.
- Rejects a submission if the project index revision changed after the dossier was captured; the user must start a fresh review.
- Accepts up to 50 findings and up to 12 evidence references per finding; excess findings/evidence are explicitly counted and cause an incomplete/truncated assessment.
- Normalizes workspace-relative paths, line ranges, text sizes, severity, confidence and supported fields. Absolute paths, drive-qualified paths, UNC paths and traversal paths are rejected as evidence.
- Deduplicates by source location and normalized title; duplicate impact/recommendations/evidence are merged and the strongest severity is retained.
- Stores at most 20 review records per workspace and caps serialized review history at 3 MiB. Pending sessions are removed after successful persistence.
- Does not modify project files or Git state.

## Trust and verification semantics

The review record intentionally separates three concepts:

1. **Natural-language claim status:** remains `unverified`. A model-generated statement such as “this code is vulnerable to SQL injection” is not proven by a matching path, line range or source quote.
2. **Supported deterministic rule assessment:** only an exact registered Phase 2 diagnostic rule ID can receive a separate static rule status. The result applies to that rule's precise semantics; it does not automatically prove a broader Code Review claim.
3. **Evidence integrity:** reports whether referenced workspace-relative paths, ranges and exact quotes match the current index. Matching references establish that the evidence exists, not causation, runtime behavior, exploitability or correctness.

The UI and Markdown export show these statuses separately. The review uses `verified`, `partially-verified`, `rejected`, `unverified`, `matched`, `partial`, `mismatch`, `missing` and `not-assessed` only for their respective dimensions; claim status is never upgraded to verified by this workflow.

Findings include severity, category, title, claim, impact, recommendation, primary path/line, confidence and bounded evidence references. Severity and confidence are separate: a potentially critical hypothesis can have low confidence.

## Review history and export

Review history is stored using the existing workspace-scoped local database API, keyed by the canonical workspace fingerprint. It is not written into the Git repository. The history is bounded to 20 records and 3 MiB serialized storage per workspace. Markdown export includes summary, findings, claim/rule/evidence status and validation limitations. The user can continue discussion with **Ask Agent**, which explicitly requests analysis without file modification.

The local history is scoped to the current WebView/workspace storage profile. It is not cloud-synchronized and is not shared across providers or devices.

## Deliberate Phase 4 boundaries

- Local Git working-tree review only. No GitHub/GitLab PR/MR API, webhook server, OAuth application, or remote comment publishing.
- No automatic fixes, file edits, staging, commits, stashes, branch changes, build/test execution, package installation, or CI execution.
- Test/quality/build recommendations are not proof of test coverage and are not executed by Code Review. Execution is a separate user-approved Phase 3 workflow.
- The review inspects changed and relevant indexed source, not every possible runtime behavior. Ignored, excluded, binary, unindexed or truncated files may be omitted.
- Untracked file contents come from the bounded Project Intelligence index and/or explicit `read_file` calls; Git unified diffs do not contain untracked file content.
- Static import/dependency relationships are heuristic and may miss dynamic imports, reflection, dependency injection, generated source, plugins and runtime behavior.
- Git snapshot, diff previews, changed-path lists, symbols, retrieved evidence, recommendations, findings and history are deliberately bounded. Omission/truncation is reported; results must not be presented as exhaustive when a limit is reached.
- Build/test commands and repository code are untrusted project content. The Code Review workflow does not execute them.

## Shared host impact

The feature is implemented only in the canonical shared ChatWindow (`Shared/ChatWindow.html`, `Shared/ChatWindow/scripts`, `Shared/ChatWindow/styles`). All full Agent hosts consume that shared UI through their existing ChatWindow asset deployment. PowerToys Run's inline-answer surface remains unchanged; the user can open the same full ChatWindow for deeper work. No separate host-specific Code Review implementation is added.

## Regression coverage

`tests/p7-code-review.test.cjs` covers the shared module API, unsafe path rejection, bounded normalization, duplicate merging/severity ordering, separate claim/rule/evidence statuses, incomplete evidence, Markdown export, bounded tool schemas, current-session/workspace/index checks, local history, Phase 3 recommendation groups, Git-read approval, the built-in read-only workflow, shared ChatWindow script/style loading, safe text rendering, focus handling and prohibition of build/test execution in this workflow.

## Windows acceptance still required

Portable tests and source inspection cannot validate the actual .NET host build, PowerShell/native Git adapter, WebView2 layout/focus behavior, folder permission prompts, workspace IndexedDB persistence or Windows downloads. On Windows with Node.js 24+ and the .NET 10 SDK:

1. Run `node --test tests/*.test.cjs` and `Validate-RunMind-Windows.ps1`.
2. Build all four hosts and open the shared ChatWindow in Standalone, Runner, Command Palette and PowerToys Run.
3. Select a disposable Git repository with staged, unstaged, untracked, renamed and conflicted examples; start Code Review and verify fresh Git-read approval.
4. Confirm the review inspects changed files, records exact relative evidence, and displays incomplete coverage when the index or diff is truncated.
5. Submit an intentionally false security claim with a real source quote; confirm the quote can match while the natural-language claim remains unverified.
6. Confirm unsupported or invented rule IDs cannot make a natural-language claim appear verified.
7. Confirm review history is isolated per workspace and persists across ChatWindow reopen/restart within the same WebView profile.
8. Confirm Markdown export, filters, keyboard focus, Escape/close behavior and Ask Agent work.
9. Confirm no Code Review action edits files, runs tests, changes Git state or publishes remote comments.
