# Build and validation status

**Source snapshot:** RunMind 3.6.0.  
**Target platform:** Windows 11 x64, `net10.0-windows10.0.22621.0`.  
**Status:** Portable JavaScript regression tests and static version/link checks pass in the available environment. Native Windows release certification remains open.

This page records the RunMind 3.6.0 source line, including all eight original Project Intelligence/Code Review roadmap capabilities: project topology and ranked retrieval; content-aware execution snapshots; independent verification; Build & Test Intelligence; first-class local and remote Code Review; resumable progress/history; and initial GitHub.com/GitLab.com adapters with explicitly approved, reviewed-head-checked publishing. It deliberately separates portable source checks from Windows/.NET build and runtime acceptance.

## Host layout

| Host | Role | Expected build output |
|---|---|---|
| Standalone | Full Agent workspace | `Release\Standalone\win-x64\publish\RunMind.exe` |
| PowerToys Run | Full Agent host | `Community.PowerToys.Run.Plugin.RunMind\bin\x64\Release\` |
| Command Palette | Full Agent host / MSIX | `Release\CommandPalette\x64\RunMind.CommandPalette.msix` |
| Runner | Restricted Quick Host | `Release\Runner\win-x64\publish\RunMind.Runner.exe` |

The release script builds all four projects, packages/signs the Command Palette extension, and creates the four host-specific ZIPs under `Release\GitHub-Releases`. Building and installing are separate operations.

## Checks performed for this update

- **Portable regression suite:** 431 tests passed, 0 failed (`node --test tests/*.test.cjs`) in the current 3.6.0 source workspace. The 3.6.0 full-source archive is validated by the accompanying release validation report, including a clean-extract rerun.
- **Test runtime:** Node.js `v22.16.0`. Project guidance targets Node.js 24+; repeat the suite under Node.js 24+ on the target Windows toolchain before certification.
- **Phase 1 Project Intelligence:** schema-v8 topology, ranked context retrieval, reserved evidence budgeting and credential-free execution snapshots are covered by the portable suite.
- **Phase 2 Independent Verification:** 24 focused tests cover deterministic diagnostic rechecks, evidence integrity, incomplete scopes, unsupported natural-language claims, explicit processing caps and verifier coverage for all current Project Diagnostics rules.
- **Phase 3 Build & Test Intelligence:** 16 focused tests cover ecosystem-aware recommendations, monorepo scoping, CI workflow links, fixed executors, package-manager conflicts, approval/tool contracts, target freshness and explicit output truncation.
- **Phase 4 Code Review and 3.6.0 remote review/lifecycle integration:** 16 focused Phase 4 UI/tool tests plus 12 new 3.6.0 integration/lifecycle tests cover safe finding normalization, path traversal rejection, deduplication/severity handling, separate claim/rule/evidence statuses, omitted evidence, bounded tool schemas, workspace-scoped review sessions/history, read-only workflow constraints, shared ChatWindow loading, text-only rendering and Markdown export.
- **Static file checks:** 25 JavaScript files under `Shared/ChatWindow/scripts` passed `node --check`; four JSON files and ten XML/XAML/project/manifest files parsed successfully; all 31 local script/stylesheet references in `Shared/ChatWindow.html` resolve. A repository-wide scan checked 143 local Markdown links across 112 documents with no missing targets.
- **Archive validation:** the complete 3.6.0 source ZIP passed CRC/integrity, SHA-256 sidecar verification, clean extraction and all 431 tests from the extracted copy; see `3.6.0-VALIDATION-REPORT.md`.
- **Version metadata:** Standalone, Runner, PowerToys Run and Command Palette are statically aligned at `3.6.0`; the PowerToys Run plugin manifest, Command Palette MSIX project/manifest identity, MCP client identification, and Runner uninstall display version match (`3.6.0.0` for MSIX).
- **README references:** 27 local Markdown/HTML link and image references in the repository front page resolve from the repository root, including all four bundled screenshots.
- **Agent Toolsets:** regression tests cover profile/group/individual filtering, System Manager master-switch gating, tool reporting, provider-neutral integration and execution-time rejection of disabled tools.
- **Code Review lifecycle/integrations:** portable tests cover persisted stage transitions, safe resume fingerprint comparisons, remote URL allowlists, provider metadata normalization, token-handling boundaries, explicit approval for remote reads/writes, and publication guards. Live GitHub/GitLab API behavior, GitLab pagination, token persistence in Windows Credential Manager, native source hashing, and publishing-time head preflight checks require target-machine acceptance.
- **Release archives:** static regression tests verify the builder invokes the packager after build completion and that the four host ZIP definitions include their required outputs and installer/deployment scripts. The PowerShell packager and Windows build were not executed in this environment.

## Not verified here

The complete 3.6.0 source ZIP was created and verified. No Windows/.NET host release build, MSIX packaging/signing, host-specific binary ZIP creation, PowerToys deployment or WebView2 runtime acceptance is claimed here. The `.bat` and `.ps1` operational scripts were not executed because this environment has no Windows PowerShell or .NET SDK.

See the [3.6.0 validation report](3.6.0-VALIDATION-REPORT.md), [Phase 2 verification design](PHASE-2-INDEPENDENT-VERIFICATION.md), [Phase 3 Build & Test design](PHASE-3-BUILD-TEST-INTELLIGENCE.md), [Phase 4 Code Review design](PHASE-4-CODE-REVIEW.md), and the corresponding validation reports for semantics and acceptance cases. On Windows with Node.js 24+ and the .NET 10 SDK, run [`Validate-RunMind-Windows.ps1`](../../Validate-RunMind-Windows.ps1). It runs the portable suite, builds Release x64, and verifies host outputs; it does not install hosts. Then complete the [P7 Windows acceptance checklist](../P7-WINDOWS-ACCEPTANCE.md), the [Process Intelligence Windows checklist](../system/PROCESS-INTELLIGENCE-WINDOWS-ACCEPTANCE.md), and applicable [Runner acceptance checks](../runner/RUNNER-IMPLEMENTATION.md).

## Release gates still open

1. **Windows certification:** build all four hosts, package and install Command Palette, deploy PowerToys Run, install Runner, verify generated `3.6.0` assembly/package versions, and complete current acceptance checklists on the target Windows installation. Validate local review cancellation/recovery and content-hash comparisons, configure test GitHub/GitLab credentials, fetch a PR/MR, verify saved history, and test the explicit publish flow against a disposable PR/MR.
2. **Credential protection at rest:** Full Chat provider API keys/custom headers, Jina/Reader credentials, and MCP bearer tokens are stored in WebView2 `localStorage`; PowerToys Run and Command Palette inline credentials are stored in `%LOCALAPPDATA%\RunMind\Shared\inline-model-settings.json`. These stores are not DPAPI-encrypted. Runner inline provider credentials use a separate DPAPI CurrentUser store. A native DPAPI vault with transactional migration and rollback remains an important security task.
3. **Dependency assurance:** perform NuGet restore and vulnerability/license review on Windows, inspect the transitive dependency graph, and produce an SBOM. No current vulnerability scan or SBOM result is claimed here.
4. **OCR resource reproducibility:** the npm tarball URLs use fixed versions but are not checked against committed SHA-512 integrity values; English/Persian trained data follows the mutable `tessdata_fast/main` branch and is not checksum-pinned.

## Evidence and reporting rules

- Keep generated build/test logs and release evidence outside the source tree; do not commit transient `.log` transcripts.
- Distinguish a passing source-level test from native build/runtime verification.
- Distinguish an accepted action request from a verified state change.
- Report unavailable Windows counters or metadata as unavailable, never as a zero or a healthy result.
- Historical reports are indexed in [`docs/archive/validation-reports/`](../archive/validation-reports/README.md); they are snapshots, not current certification.
