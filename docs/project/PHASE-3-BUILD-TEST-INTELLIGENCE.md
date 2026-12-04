# Phase 3 — Build & Test Intelligence

Phase 3 extends the Phase 1 schema-v8 Project Understanding index and the existing Phase 2 trust/verification foundations with change-aware build/test recommendations and a constrained execution path. It does not create a second index, database, service, process bridge, or provider-specific execution system.

## User-facing workflow

1. Run the existing **Build & Test Intelligence** workflow or call `project_build_test_intelligence`.
2. RunMind incrementally refreshes the current project index before producing a target catalog and recommendations.
3. Supply workspace-relative `changed_paths`, or allow the tool to request read-only Git permission to obtain staged, unstaged, untracked and related change paths.
4. Review the recommended test, quality and build targets, their source manifests, project scope, confidence, reasons and linked CI workflow evidence.
5. If execution is wanted, select an exact `target_id` from that current result and call `project_run_build_test_target`.
6. RunMind refreshes the index again, resolves the exact target against the refreshed catalog, checks the selected native workspace, displays the command/working directory/timeout/side effects, and requests fresh approval.
7. The result reports the exit code, bounded output, truncation metadata and a redacted local history summary.

No build, test, quality command, CI job or dependency installation runs during recommendation. Every target execution requires fresh approval. Declining approval leaves the workspace unchanged by that target action.

## Project topology and recommendations

The existing index's `buildTopology` remains the source of truth for discovered targets and workflow relationships. Phase 3 adds a catalog with deterministic IDs formed from target kind, normalized source path and target name. Execution accepts only IDs from the current catalog; it never accepts an arbitrary command string.

Recommendations use:

- Workspace-relative changed paths that are present in the current index.
- Deepest package scope for Node monorepos, avoiding unrelated root package scripts when a nested package owns the change.
- Ecosystem/file-type compatibility, so a JavaScript change does not automatically recommend unrelated root-level Go, Rust, Python or Maven targets.
- Exact indexed workflow-to-target relationships when a CI workflow file itself changes.
- The existing reverse-import Test Impact Analysis for JavaScript/TypeScript tests.
- Conventional test filenames and directories for other languages as low-confidence candidates only.

Documentation-only changes do not trigger build/test recommendations. Unknown paths and truncated index coverage remain visible. Recommendations are evidence-based heuristics, not proof that a target covers every affected behavior.

## Supported fixed executors

The catalog may include more targets than RunMind can safely execute. The following fixed invocation strategies are currently registered:

| Ecosystem | Executable strategy | Boundary |
|---|---|---|
| Node.js | Exact declared `package.json` script through npm, pnpm, Yarn or Bun | Requires a supported, scoped, unambiguous package-manager selection; reuses `project_run_script` and its approval prompt. |
| .NET | `dotnet build` / `dotnet test` | Uses indexed `.csproj`, `.fsproj`, `.vbproj`, `.sln` or `.slnx` targets. |
| Go | `go build ./...` / `go test ./...` | Uses a `go.mod` module. `go.work` remains recommendation-only because the correct set of module patterns is not inferred. |
| Rust | `cargo build` / `cargo test` | Uses indexed `Cargo.toml` project scope. |
| Python | `python -m build` / `python -m pytest` | Uses indexed `pyproject.toml`; a missing executable or unconfigured test/build backend fails visibly. |
| Maven | `mvn package` / `mvn test` | Uses indexed `pom.xml`. |
| Gradle | `gradlew.bat build` / `gradlew.bat test` | Requires an indexed Windows wrapper in the target directory; RunMind does not guess or invoke a global Gradle installation. |
| Make | `make <exact-target-name>` | Only a bounded simple target name from the indexed Makefile is accepted. `make` must be available on PATH. |

CMake targets and any other target without a fixed, reviewed invocation remain recommendation-only. Build-directory selection, arbitrary configuration arguments, custom build orchestration and unknown ecosystem-specific behavior are not guessed.

## Execution and safety contract

- `project_run_build_test_target` accepts `target_id` and optional `timeout_seconds`; it does not accept a command, executable, argument list or working-directory override from the model.
- Every run re-refreshes the index and resolves the ID again. A target that disappeared or became unsupported is rejected before approval.
- Native execution uses the existing path-contained `process.powershell` bridge and selected native workspace. No new native operation or dispatcher is added.
- Native invocations are built from fixed executable allowlists and PowerShell-quoted argument arrays. Package scripts are delegated to the existing exact-script runner.
- Fresh approval is always required. Approval is not a sandbox: build systems, test code, plugins, Make recipes and package scripts run as the current Windows user and may write build artifacts, access the network, download dependencies or execute project-defined code.
- RunMind does not install or update tools or project dependencies as part of this feature.
- Per-target timeout is bounded to 1–900 seconds.
- The native process bridge captures at most 512 KiB per output stream. The ChatWindow returns at most 30,000 stdout and 12,000 stderr characters. `outputLimits` reports capture truncation, display truncation and omitted character counts; output is never silently described as complete.
- Local project memory stores only the existing redacted run summary and excerpt, not the complete build log.
- Exit code 0 means the command completed successfully according to its process exit code. It does not prove complete test coverage, correctness, deployment readiness or absence of defects.

## CI and test coverage boundaries

CI workflow files and workflow-to-target references are statically indexed. A changed workflow can recommend its linked target, but RunMind does not query GitHub, GitLab, Azure Pipelines, CircleCI, Bitbucket or Jenkins for remote run status. The `ci_results` input remains caller-supplied evidence.

JavaScript/TypeScript test impact uses the existing static import graph. For non-JavaScript ecosystems, conventional test file discovery is a low-confidence filename/directory hint; the implementation does not parse every language, resolve every test framework, or prove that a test file is executed by a configured test runner.

Dynamic build inclusion, generated source, custom MSBuild imports, Gradle convention plugins, Makefile-generated dependencies, multi-module Go workspace semantics and custom runner configuration can require user review. If the index or target catalog is truncated, RunMind reports the limitation rather than claiming that recommendations are exhaustive.

## Regression coverage

`tests/p6-build-test-phase3.test.cjs` covers stable target IDs, scoped recommendations, cross-ecosystem isolation, monorepo package selection, CI workflow changes, documentation-only changes, unmatched paths, test-file heuristics, manager conflicts, unsupported CMake/Go workspace targets, Gradle wrapper requirements, safe fixed argument construction, oversized IDs, provider tool schemas, fresh approvals, index refreshes and explicit output truncation.

## Windows acceptance still required

Portable tests and source inspection cannot validate the actual .NET build, PowerShell semantics on Windows, installed tool discovery, wrapper startup, native workspace path resolution, cancellation/timeout behavior or WebView approval dialogs. On the Windows build machine:

1. Use Node.js 24+ and the .NET 10 SDK.
2. Run `node --test tests/*.test.cjs`.
3. Run `Validate-RunMind-Windows.ps1` and build all four hosts.
4. Open a representative Node monorepo and check that a changed file recommends only its owning package and relevant root workspace orchestrators.
5. Change a `.cs` file and confirm the matching .NET project/test targets are suggested; inspect low-confidence non-JS test candidates separately.
6. Change an indexed CI workflow and confirm only its linked target is recommended.
7. Try each supported fixed executor on a disposable project. Verify that every run asks for fresh approval, displays the actual command and working directory, respects timeout, records exit status, and reports output truncation.
8. Confirm `go.work`, CMake placeholders, missing Gradle wrappers, conflicting package-manager metadata and non-indexed/stale target IDs are refused or clearly marked recommendation-only.

The Phase 3 validation report records the portable checks run in the current environment and must not be interpreted as Windows/.NET certification.
