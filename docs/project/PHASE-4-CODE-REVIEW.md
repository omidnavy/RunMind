# Phase 4 — Code Review

Phase 4 adds a shared Code Review workflow with local read-only review and explicitly approved remote GitHub/GitLab review integrations to the existing shared ChatWindow. It composes the Phase 1 Project Intelligence/index/context retrieval, the Phase 2 evidence-integrity verifier, the Phase 3 build/test recommendations, and the existing Git/native workspace adapters. It does not create a second index, database service, web frontend, native bridge, or provider-specific review implementation.

## User experience

The shared ChatWindow has a **Code Review** toolbar entry. It opens a workspace with:

- Local review history for the selected canonical workspace.
- A start action for the current local Git working tree.
- A remote PR/MR URL field for supported GitHub.com pull requests and GitLab.com merge requests.
- Provider-token status and save/remove controls backed by the current Windows user's Credential Manager.
- Live stage/progress display and interrupted-session resume/discard actions.
- A separate explicit publish action for a saved remote review; publishing is never automatic.
- Review summary and changed-file metrics.
- Severity, evidence-state, and text filters.
- Finding list and detail/evidence panel.
- Recommended test, quality, and build targets.
- Coverage/limitation disclosure.
- Markdown export and an **Ask Agent** follow-up that discusses the saved report without editing files.

The modal uses the current theme tokens, safe text-node rendering, keyboard Escape handling, focus restoration, and a focus trap. Starting a review closes the modal before sending the workflow request, so the user can see normal Agent progress and approval prompts in ChatWindow.

The UI is part of `Shared/ChatWindow.html` and shared ChatWindow assets. It is not implemented separately in Standalone, Runner, PowerToys Run, or Command Palette.

## Workflow

1. The user selects a project workspace and starts a local review or supplies an exact supported remote PR/MR URL.
2. For local work, the built-in `review-changes` workflow calls `project_code_review_context`. For remote work, `review-remote-request` calls `project_remote_code_review_context` after fresh Git-remote read approval.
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
- Stores up to 10 pending review sessions per workspace for three hours, with at most 30 progress events. Each session captures a unique review ID, workspace fingerprint, Git branch, index revision, content-aware snapshot fingerprint and change metadata.
- `update_project_code_review_progress` persists context, analysis, verification, saving, retrying and interrupted stages. Resume is a whole-review retry and is allowed only when the complete local SHA-256 snapshot and index revision match (or, for remote reviews, the remote head SHA and local index revision match). It is not an individual-stage replay engine.
- Does not execute commands, edit files, stage/unstage, commit, stash, switch branches, install dependencies, or create findings.

### `project_remote_code_review_context`, credentials and publication

- The first provider adapters support `github.com` pull-request URLs and `gitlab.com` merge-request URLs. The internal review contract is provider-neutral, but only these two hosted providers have concrete adapters in 3.6.0. Self-hosted instances are deliberately unsupported in this release.
- The user supplies a provider token in the Code Review UI. The token is sent directly to the native host and stored in the current Windows user's Credential Manager. It is not saved in browser storage, project history, review records or model context, and native status responses never return token values.
- Remote reads require fresh approval. URLs are restricted to direct HTTPS PR/MR paths on the exact supported hosts; redirects are disabled, API destinations are host-allowlisted and public-IP checked, responses are bounded to 2 MiB, file metadata to 250 records and diff patches to 40,000 characters. GitHub requests use REST API version `2026-03-10`. GitLab metadata is read from the MR endpoint and patches from the current paginated `/diffs` endpoint (not the deprecated `/changes` endpoint); GitLab `collapsed`/`too_large` files and lower-bound `1000+` change counts are surfaced as incomplete evidence.
- Remote review records retain provider, repository, request number, base/head refs and SHAs. The remote patch is authoritative; local project graph/evidence is explicitly auxiliary and is never represented as exact source at the remote head.
- Remote natural-language findings and remote patch references are not assessed against a potentially different local checkout. They remain unverified/not-assessed.
- `publish_project_code_review` is a separate explicit request and obtains fresh risky-write approval. Before POSTing a comment/note, the native adapter re-fetches the PR/MR source and compares the live head SHA with the recorded reviewed SHA. A mismatch or unavailable SHA blocks publication. This is a preflight freshness check, not an atomic server-side transaction; a race remains possible if the remote head changes after the check and before the provider accepts the comment. Duplicate publication from the same saved record is blocked.
- Initial publishing creates one pull-request issue comment on GitHub or one merge-request note on GitLab. Inline review threads/suggestions, remote CI/check ingestion, webhooks, OAuth app flows and self-hosted endpoints are not included.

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

Review history and lifecycle sessions are scoped to the current WebView/workspace storage profile. They are not cloud-synchronized and are not shared across providers or devices. Remote provider credentials are separately stored by the native host in the current Windows user Credential Manager.

## Deliberate Phase 4 boundaries

- Remote support is limited to GitHub.com and GitLab.com; no self-hosted provider URLs, webhook server or OAuth application is included. Remote review fetch and comment publication are direct token-backed API calls with explicit approvals.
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
9. Confirm local Code Review remains read-only. For remote publishing, explicitly request a comment, approve the separate risky-write prompt, and confirm the native adapter re-fetches the live PR/MR head SHA and refuses publication if it differs from the reviewed SHA.
10. Interrupt a review, restart the host, and resume only when the complete local file-hash snapshot (or remote head SHA) and index revision still match. Confirm changed or unhashable evidence blocks resume rather than being treated as unchanged.
11. Verify progress events persist through the context, analysis, verification, saving and interrupted stages; verify a retry increments its attempt count and preserves the prior attempt history.
