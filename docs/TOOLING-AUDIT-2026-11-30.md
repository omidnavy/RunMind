# RunMind 3.5.0 — Tooling Audit and Correction Report

**Audit date:** 2026-11-30  
**Source baseline:** `RunMind-3.5.0-Source-Release-2026-11-27-Runner-Fix.zip`  
**Result:** portable source checks passed; Windows build and runtime acceptance remain pending.

## Executive summary

The earlier audit archive was incomplete and did not contain the corrections described in its report. This audit was restarted from the intact Runner-Fix source archive. The corrected source and its tests are included in this release archive.

The most consequential defect was in the path from a tool result to the model. The old compactor clipped every string to 1,600 characters, limited arrays to 18 entries, and summarized tool output to 9,000 characters. The runtime then sliced the tool message sent to the model to 6,000 characters. The Windows service listing returned `sc.exe` output as one string, so the model could receive only the beginning of the alphabetically ordered service list. There was no page cursor to recover the rest.

The dedicated Windows service-list action is now a structured, paginated inventory. Tool-result compaction no longer silently hides omissions, and the 6,000-character tool-message slice has been removed. The other known bounded summaries remain bounded, but their truncation or scope is made visible where applicable.

## Audit scope and static coverage

The source review covered the provider tool catalog, Agent tool dispatch, provider/host adapters, tool-result handling, Agent workflow/orchestration, MCP and Git integrations, the native WebView bridge, Windows System Manager, workspace filesystem operations, process execution, debugger and developer-infrastructure bridges, and release packaging.

Static inventory from the source:

| Area | Result |
|---|---:|
| Literal provider tool definitions in the base catalog | 115 |
| Conditional System Manager tool definitions | 25 |
| Statically named provider/System Manager tool definitions | 140 |
| Native AgentHostBridge dispatch routes | 80 |
| Native routes with production-source call sites | 80 / 80 |
| Native dispatch handler identifiers found in C# source | 80 / 80 |

Additional tool families are assembled conditionally at runtime, including provider search, Git, and MCP tools. The number of tools exposed in a particular Agent session therefore depends on the selected provider, configured endpoint, enabled toolsets/capabilities, and available host features. The static count above is not a claim that every session exposes exactly 140 tools.

The route scan includes UI-driven calls from `core.js`, `application.js`, and `workspace-native.js`, not just the Agent tool dispatcher. This matters because a direct scan of `tools.js` alone would incorrectly label UI-only native routes as unused.

## Corrections

### 1. Tool-result compaction and model context

The previous pipeline had multiple independent limits that compounded:

- Strings were clipped at 1,600 characters.
- Arrays were compacted to their first 18 entries.
- A tool summary defaulted to 9,000 characters.
- The runtime sent at most 6,000 characters of that summary to the model.

The shared compactor now uses explicit bounds (24,000 characters per serialized result, 12,000 characters per string, 200 array items, 48 object properties, depth 6, and a 2,400-node budget). These are still safety/performance bounds, not unlimited payloads. Redaction remains in place. Arrays, strings, properties, and depth now carry visible omission markers. When the serialized result exceeds the context budget, the compactor emits a valid JSON envelope with `contextTruncated=true`, `completeResultIncluded=false`, and preserved pagination metadata where present.

The runtime now sends the complete summarized tool message to the model rather than slicing it again at 6,000 characters. The 5,000-character assistant transcript excerpt remains a presentation preview only; it is not the tool message sent to the model. The workflow's 1,200-character operation-history preview is also a timeline/storage summary, not the model's tool result.

The deterministic fallback task report keeps the latest 24 displayed outcomes and states when older outcomes were omitted. The in-memory operation ledger remains bounded to 64 records.

### 2. Windows service inventory

`system_manager_service_action` with `action=list` now returns structured pages sourced from `Win32_Service`.

Each service row includes service name, display name, state, startup mode, process ID, service account, executable/ServiceDll path, publisher classification, Authenticode status, and signer subject where available. Rows are ordered by display name and service name.

Supported arguments:

- `limit`: 1–100, default 50.
- `offset`: 0–100000, default 0.
- `query`: optional case-insensitive match against service name, display name, executable path, or signer subject.
- `publisher`: optional `microsoft`, `non_microsoft`, or `unknown` filter.

The PowerShell inventory now filters, sorts, counts, and selects the requested page before serializing the result. It returns `count`, `totalCount`, `sourceCount`, `offset`, `limit`, `hasMore`, `nextOffset`, and publisher counts. The C# bridge validates the paging metadata and rejects inconsistent pages rather than presenting them as complete.

Publisher classification is deliberately conservative:

- `microsoft`: valid Authenticode signature with the Microsoft Corporation organization in the signer subject.
- `non_microsoft`: valid Authenticode signature from a non-Microsoft signer.
- `unknown`: unsigned, invalid, missing, inaccessible, or otherwise unverifiable executable/signature information.

For `svchost.exe` services, RunMind attempts to resolve the service's registered `ServiceDll`. If it cannot resolve the DLL, the publisher remains unknown. The reported publisher is the signer of the service executable or resolved service DLL; it does not prove which vendor originally installed or configured the service.

The Agent's service-inventory instructions now require it to follow `nextOffset` until `hasMore=false`, retain the same filters, report the total count, and keep unknown publishers separate from third-party publishers. It must not claim completeness when a page fails or the result reports context truncation.

### 3. Other inventory and output boundaries

The broad Windows diagnostics path remains a summary, not a complete service-list endpoint. Its service parser is capped at 250 records and reports `truncated` when that bound or the process-output bound is reached. The health report also uses bounded evidence summaries. Agent instructions direct complete service-list requests to the dedicated paginated service action.

The native process-output reader retains its 512 KB per-stream safety boundary. Native process tools report `outputTruncated`. The PowerShell JSON wrapper now detects the truncation marker and throws an explicit error, discarding the partial JSON rather than passing it into the application as if it were a valid inventory.

Other bounded behaviors found during the audit are intentional and remain in place. Examples include:

| Area | Bound | How it is surfaced / why retained |
|---|---:|---|
| Agent model/tool loop | Default 8 steps; configurable up to 20 | A task-step safety budget; the fallback report identifies the limit instead of claiming full completion. |
| Tool result context | 24,000 characters per summarized result | Explicit truncation envelope, omission markers, and pagination metadata. |
| MCP discovery | Up to 20 pages per discovery pass | Repeated cursors and incomplete discovery are detected and reported. |
| Windows service list | 50 rows by default; maximum 100 per page | Explicit `hasMore` and `nextOffset`; not a total-result cap. |
| Broad System Manager service summary | 250 rows | `truncated` is returned; not used for full inventory. |
| Event Log read | Maximum 200 events; event message excerpt 1,200 characters | Exposed in tool schema and result notes. |
| Service dependency traversal | 50 nodes; depth 5 | Cycle-safe and returns a truncation flag. |
| Native process output | 512 KB per stream | Explicit truncation status for process tools; PowerShell JSON is rejected if truncated. |
| Agent outcome ledger | 64 stored; latest 24 in fallback report | Fallback report now states how many older outcomes were omitted. |

These are not all the numeric bounds in the codebase; this table records the relevant execution, inventory, and result-transport limits inspected for this pass. File-size, download-size, database-inspection, and other domain-specific limits remain in their corresponding tools and are not intended as inventory pagination.

### 4. Runner, Command Palette, and PowerToys packaging

The Runner GitHub ZIP builder contained two copies of the Standalone companion: one nested under the Runner publish directory and a second at the archive root. The root-level duplicate copy has been removed. The source packaging contract now places the companion once at the nested path expected by the Runner installer and locator.

The PowerToys Run plugin metadata and Command Palette settings now use `https://omid.navy/runmind`.

The Command Palette release packaging uses `Package.appxmanifest` for package identity and does not copy the development `.csproj` into the release ZIP. The project file remains in source for building.

## Regression coverage added

New tests cover:

- Large service-like results, visible omission markers, pagination metadata, and the model-context truncation envelope.
- The runtime passing the summarized tool result to the model without the old 6,000-character slice.
- Structured, publisher-filtered, PowerShell-paged Windows service results and validated continuation metadata.
- Every native dispatch route having a production source call site.
- Exactly one Standalone companion copy in the Runner packaging block at the installer-expected nested path.
- The PowerToys Run and Command Palette website values.

## Validation performed

The following checks passed in the available Linux/container environment:

| Check | Result |
|---|---:|
| Node test suite | 351 passed, 0 failed |
| JavaScript/CommonJS syntax checks | 64 files passed |
| XML project/manifest parsing | 10 files valid |
| JSON configuration parsing | 4 files valid |
| Native dispatch route source coverage | 80 / 80 |
| Native dispatch handler identifier scan | 80 / 80 |
| Focused packaging, service, and result-compaction regression tests | 48 passed, 0 failed |

The tests ran under Node.js `v22.16.0`. This is the runtime available in the audit environment; it is not a claim that the Windows release uses or requires this version.

## Not validated in this environment

The environment did not contain `dotnet`, `csc`, `pwsh`, or Windows PowerShell. Consequently this pass did **not** compile the four .NET projects, parse or execute the PowerShell inventory script with Windows PowerShell, query a real `Win32_Service` inventory, verify real Authenticode publisher classifications, build the Windows release binaries, or execute the Windows installers.

The source-level tests cannot prove the runtime behavior of CIM, the Windows registry, Authenticode trust, WebView2, PowerToys Run, or Command Palette. Those require the Windows acceptance script and the actual Windows machine. In particular, the `non_microsoft` result should be checked against known signed third-party services on the target machine; unknown/unsigned services are intentionally kept separate.

## Recommended Windows acceptance sequence

1. Extract this source archive into a fresh directory.
2. Run `Build-Release-x64.bat` to compile and regenerate the four host release packages.
3. Run `Validate-RunMind-Windows.ps1` and retain its output.
4. In RunMind, ask for all services. Confirm the Agent pages through every result and reports `totalCount` only after `hasMore=false`.
5. Ask separately for Microsoft, non-Microsoft, and unknown-publisher services. Compare a few results with the executable's Digital Signatures tab or `Get-AuthenticodeSignature`.
6. Inspect `runner-3.5.0.zip`: there should be one `Standalone\win-x64\publish` companion nested under Runner's publish tree and none at the archive root. Run the installer on a clean Windows user profile and open chat.
7. Verify PowerToys Run and Command Palette display `https://omid.navy/runmind` in their settings.

---

**Audit status:** source-level corrections and portable regression tests complete; Windows build and native acceptance pending.
