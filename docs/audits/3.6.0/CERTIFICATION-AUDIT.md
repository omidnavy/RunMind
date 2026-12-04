# RunMind 3.6.0 — Tooling Certification Audit

**Audit date:** 2026-12-01  
**Scope:** 3.6.0 source snapshot, shared ChatWindow Agent tools, Deep Research tools, MCP integration, Windows AgentHostBridge operations, System Manager, Git/workspace/build/test/review paths, result transport, permissions and documented safety limits.  
**Outcome:** **SOURCE AUDIT PASS WITH OPEN CONDITIONS — NOT WINDOWS CERTIFIED**

## Executive summary

The 3.6.0 source has a complete static inventory of the built-in Agent tool definitions and native bridge routes. Every statically inventoried built-in tool has a source dispatch path. Every inventoried native operation has at least one production source call site. The updated portable regression suite passes 454 tests, and source-level syntax/configuration/archive checks pass. The aggregate MCP schema exposure finding from the previous audit is fixed in source with bounded direct exposure plus provider-neutral on-demand schema retrieval and execution.

This does **not** prove that every tool has been executed end-to-end on Windows. The available environment did not contain .NET 10/MSBuild, Windows PowerShell, WebView2, or Windows Credential Manager. Native C# compilation, PowerShell execution, actual Windows API behavior, installation, and authenticated GitHub/GitLab calls remain external acceptance gates.

The previously open aggregate MCP schema exposure finding is closed in source. The direct model-facing subset is bounded and fairly allocated across enabled servers; every deferred advertised tool remains discoverable and callable through generic wrappers with fresh approval. Windows/native and live provider acceptance remain open, so this remains a source-audit pass rather than full environment certification.

## Inventory

| Inventory | Count | Interpretation |
|---|---:|---|
| Built-in Agent tool definitions | 173 | Unique static core definitions in `providers.js` |
| Deep Research tools | 4 | Dedicated research task definitions/handlers |
| MCP wrapper tools | 7 | Static list/search/schema/execute/resource/template/prompt wrappers |
| Dynamic MCP pattern | 1 | Pattern for server-advertised tools; actual count varies at runtime |
| Tool inventory rows | 185 | 173 + 4 + 7 + 1 pattern row; not a count of connected MCP tools |
| Maximum normal Agent tool exposure | 216 | 173 built-in + 4 Deep Research + 7 MCP wrappers + 32 direct MCP schemas; runtime availability remains profile/capability dependent |
| Native AgentHostBridge operations | 89 | Unique named native dispatch routes |
| Literal production call-site references | 141 | References found across production source files; multiple callers may share a route |

**Mapping result:** zero unmapped static tool definitions; zero native routes with no production call site. The native call-site count is a count of unique production source lines containing an operation literal, not a count of runtime invocations. These are source-reference checks, not proof of successful runtime execution.

The detailed inventories are in:

- `TOOL-INVENTORY.csv`
- `NATIVE-OPERATION-INVENTORY.csv`

## Findings fixed in this audit

### F-01 — MCP bearer credentials persisted in WebView storage

**Severity:** High  
**Status:** Fixed in source; Windows acceptance pending.

MCP bearer tokens were previously stored with server metadata in WebView `localStorage`. The updated native host adds `mcp.credentials.save`, `mcp.credentials.read`, and `mcp.credentials.clear`, backed by the current Windows user's Credential Manager. The credential target is bound to the MCP server ID and normalized endpoint origin/path/query. The native Credential Manager boundary independently rejects non-loopback HTTP and credential-like query parameters, even if a caller bypasses the JavaScript settings validator. WebView persistence retains only non-secret server metadata and a `tokenSaved` indicator. Legacy tokens are migrated before plaintext removal; Browser Preview keeps legacy tokens in memory only for the current session, keyed by the normalized endpoint. If native migration fails, plaintext is removed from the profile and the user is asked to re-enter the affected token.

**Remaining proof required:** run credential save/read/clear and legacy-token migration on Windows; verify credentials are scoped to the current user and removed when a server is removed.

### F-02 — Agent project-language policy contradicted Build & Test Intelligence

**Severity:** Medium  
**Status:** Fixed in source.

The Agent instructions previously said project tooling was supported only for a narrow JavaScript/TypeScript/web source-analysis set, even though Phase 3 indexed build/test topology for .NET, Go, Rust, Python, Maven and Gradle. The instructions now distinguish source-analysis language scope from cross-ecosystem build/test discovery and require an exact indexed `target_id` plus fresh approval for execution.

### F-03 — Visible tool-result preview silently clipped

**Severity:** Medium  
**Status:** Fixed in source.

The intermediate visible tool-result excerpt used a raw 5,000-character slice. It now uses redaction-aware truncation that marks omitted content. The Agent's separate compacted tool-result path remains bounded and preserves omission/pagination metadata.

### F-04 — Tool inventory pagination could not pass offset 10,000

**Severity:** Medium  
**Status:** Fixed in source.

`list_available_tools` reported `hasMore` but clamped offsets to 10,000. Larger inventories could repeat the same page. Offsets now clamp to the actual in-memory inventory length, and the schema no longer advertises the arbitrary 10,000 ceiling. Page size remains bounded to 200.

### F-05 — System Manager page completion could be confused with inventory completion

**Severity:** Medium  
**Status:** Fixed in source.

A successful native page request could carry `completed=true` even when `hasMore=true`. The normalizer now keeps operation/page completion separate from `resultSetComplete`; truncation and `hasMore` produce explicit partial-result messaging. This prevents a successfully retrieved page from being mistaken for a complete inventory.

### F-06 — MCP knowledge listing returned all discovered metadata at once

**Severity:** Medium  
**Status:** Fixed in source.

`mcp_list_knowledge` previously returned every tool/resource/template/prompt for every enabled server in one response. It now returns pages of up to 100 entries with `total`, `offset`, `hasMore`, `nextOffset`, `discoveryComplete`, and an explicit list of servers whose discovery was incomplete. Prompt argument declarations are retained in bounded form.

### F-07 — MCP server persistence cap was silent

**Severity:** Medium  
**Status:** Fixed in source.

The WebView profile stored only 50 active MCP server configurations without notifying the user. RunMind now rejects a 51st active server and visibly reports any overflow configurations that were preserved but not restored. The cap is explicit and no longer silently drops active settings.

### F-08 — Documented localhost MCP endpoint was rejected by the HTTP allowlist

**Severity:** Low  
**Status:** Fixed in source.

The settings placeholder used `http://localhost`, but the HTTP loopback allowlist omitted the hostname `localhost`. It is now recognized alongside IPv4 and IPv6 loopback, while other non-loopback HTTP endpoints remain blocked.

### F-09 — Aggregate MCP tool-schema exposure exceeded provider-friendly bounds

**Severity:** Medium  
**Status:** Fixed in source; provider/model acceptance pending.

The previous implementation exposed every discovered MCP tool schema as an individual model tool. The updated implementation directly exposes at most **32** dynamic MCP tools, with a maximum of **8,192 characters per schema** and **65,536 aggregate schema characters**. Selection is deterministic and round-robin across enabled servers so one large server cannot monopolize the direct subset.

The other advertised tools are not removed from the runtime catalogue. They remain discoverable through paginated `mcp_list_knowledge` and `mcp_search_knowledge`, their schemas are retrieved using `mcp_get_tool_schema`, and they can be invoked using `mcp_execute_tool`. Generic invocation verifies the exact server is enabled and the exact tool name was advertised by that server, requires an object argument payload, enforces a 128,000-character argument limit, and requests fresh user approval for every execution. Large/composition-based schemas that cannot be safely paginated are explicitly marked incomplete/unavailable; the generic route remains callable, but the Agent must not claim to know missing schema constraints.

**Validation:** synthetic tests cover 20,000 discovered tools across ten servers, fair allocation, per-tool and aggregate character budgets, deferred discovery, schema paging, exact-name validation, argument boundaries and fresh approval. Provider/model acceptance remains in O-04.

## Acceptance gates still open

### O-02 — Native Windows execution has not been run

**Severity:** Release blocker for Windows certification  
**Status:** External acceptance required.

The source audit cannot establish that all 89 C# bridge operations compile and run correctly, that PowerShell scripts parse/execute, or that Windows services/processes/registry/firewall/Defender/Credential Manager/WebView2 APIs behave as expected on a real machine.

**Required:** build all four hosts with the target .NET 10 SDK on Windows; run `Validate-RunMind-Windows.ps1`; execute the Windows acceptance matrix; retain logs and exact host versions.

### O-03 — External provider operations have not been exercised against live accounts

**Severity:** Release acceptance required  
**Status:** External acceptance required.

GitHub.com and GitLab.com API logic has source-level contracts, bounds, allowlists and mocked tests, but no real authenticated reads or publishing occurred in this environment. Credential Manager persistence, API permissions/scopes, rate limits, pagination and stale-head rejection need live-account acceptance. Publishing is explicitly approved and performs a head-SHA preflight, but it is not an atomic compare-and-publish transaction; a race remains possible after the preflight.

### O-04 — Provider/model tool-call behavior is not certified across the supported matrix

**Severity:** Medium  
**Status:** External/provider matrix required.

A local compatibility preflight now checks endpoint transport selection, function-name uniqueness, schema structure/serializability and payload sizes. `Test-RunMind-ProviderCapabilities.ps1` provides an active, harmless model probe for Ollama and LM Studio OpenAI-compatible Chat Completions, including a 216-definition tier matching the maximum normal RunMind exposure. However, no live model probes were run here, and actual tool-definition limits, supported schema subsets, parallel tool-call behavior, refusal behavior and provider rejection/truncation responses have not been tested for every production provider/model. Run the acceptance matrix for each intended model. This is now independent of the closed aggregate MCP exposure defect (F-09).

## Permission and execution boundaries reviewed

- Tool definitions are filtered through Agent Toolsets and runtime eligibility; executor checks reject tools not enabled or not exposed to the current task.
- System Manager remains gated by its native master setting and operation-specific confirmations.
- Read-only tools follow the configured read-approval policy. State-changing, destructive and external actions require fresh approval; write operations cannot be made permanently trusted through the read-only allowlist.
- Build/test targets are resolved from the current index and executed through fixed invocation strategies after fresh approval. They are **not sandboxed** and run with the current Windows user's rights; project scripts may access files/network or run arbitrary project-defined code.
- Direct and deferred MCP tool calls, resource reads, resource-template reads and prompt retrieval require separate fresh approval. Deferred calls must match an exact tool name advertised by the selected enabled server. Remote non-loopback MCP transport requires HTTPS.
- Remote Code Review reads and publishing require explicit approval. Provider hosts and API origins are allowlisted; redirects are rejected; responses and patches are bounded.
- Native AgentHostBridge accepts messages only from trusted WebView sources, enforces a 1 MiB request-message boundary, and exposes named operations rather than arbitrary native method invocation.
- PowerShell and native process execution run in the current user context and are not an OS sandbox. Their approval and output caps are safety boundaries, not isolation boundaries.

## Intentional limits register

These limits are deliberate safety/performance bounds. They are not defects when the corresponding omitted/truncated/partial state is preserved and reported.

| Area | Bound | Completeness behavior |
|---|---|---|
| Agent turn | Default 8 tool steps; configurable range 1–20 | Agent must disclose when its step budget prevents full pagination |
| Tool-result compaction | 24,000 total characters; 12,000 per string; arrays 200; object properties 48; depth 6; 2,400 nodes; stack text 4,000 | Compactor adds omission markers and preserves selected pagination metadata |
| Visible tool-result excerpt | 5,000 characters | Redacted excerpt reports omitted content |
| Native bridge request | 1 MiB | Oversized request is rejected |
| Native process output | 512 Ki characters per stdout/stderr stream | Native result identifies truncation and omitted characters |
| Project index | 10,000 files; 50,000 directory entries; depth 10; 256 KiB ordinary source file; 1 MiB coverage file; 24 MiB source total; 4 MiB coverage total | Index reports truncation/coverage and skips configured secret/binary/build folders |
| Workspace scan | Default 2,500 files/10 MiB read; maximum 10,000 files/100 MiB read; default 10,000 and maximum 50,000 directory entries; per-file default 512 KiB, max 2 MiB | Scan returns truncation/stop reason |
| MCP servers | 50 active configurations per WebView profile | 51st add is rejected; preserved overflow is shown |
| MCP discovery, per catalog/server | 2,000 entries and at most 20 pages; 30-second request timeout; 4 MiB response limit | Per-catalog discovery flags are retained |
| MCP direct model exposure | 32 dynamic schemas; 8,192 characters each; 65,536 aggregate characters | Deferred tools remain discoverable via paginated metadata + on-demand schema and generic execution; omissions are reported in `mcpExposure` |
| MCP generic invocation | 128,000 serialized argument characters | Exact advertised server/tool required; object-only arguments; fresh approval per call |
| MCP knowledge listing | 100 entries per page | `total`, `hasMore`, `nextOffset`, and discovery completeness are returned |
| MCP metadata search | Scans at most 10,000 catalog rows per query; result count bounded to 50 | `catalogueTruncated` is set when scan cap is reached |
| Workspace file operations | Text reads/edits generally 2 MiB/file; multi-file edits 8 MiB total; backup retention 20 files/500 MiB | Operations fail or report bounded results; backup/rollback paths are retained where designed |
| Archive inspection | 50 MiB input archive; 25 MiB per expanded file; 100 MiB total expanded | Oversized inputs/entries are rejected |
| Remote review API | 2 MiB response, 40,000 diff characters, 250 files, 35-second request timeout | Omitted files/diff coverage is explicit and blocks completeness claims |

## Validation performed

| Check | Result |
|---|---:|
| Full Node test suite | **454 passed, 0 failed** |
| New tooling-certification regressions | Includes aggregate MCP, generic execution, provider preflight and Windows acceptance-harness contracts |
| JavaScript/CommonJS syntax | 76 files passed |
| JSON configuration | 4 files parsed |
| XML/XAML/project/manifest files | 11 files parsed |
| Built-in tool dispatch mapping | 173/173 mapped |
| Deep Research handlers | 4/4 mapped |
| MCP wrapper handlers | 7/7 mapped; dynamic tool names are runtime-derived and bounded in direct schema exposure |
| MCP aggregate exposure | 20,000 synthetic tools; direct exposure remains within 32 / 65,536-character budgets |
| Provider compatibility preflight | Local transport and schema checks present; active model probe harness added but not run here |
| Windows acceptance harness | Credential Manager, provider-tool and read-only remote-review smoke tests added; not executed here |
| Native bridge route mapping | 89/89 routes have production call-site references |
| Native operation literal references | 141 unique production source lines |

The tests include contract checks, pagination/completeness checks, aggregate MCP exposure and on-demand execution tests, provider compatibility preflight checks, tool-definition/dispatch mapping, credential persistence policy checks, URL allowlist checks and regression fixtures. They are not an individual Windows execution test for every tool.

### Environment limitation

The available environment used Node.js 22.16.0 while RunMind targets Node.js 24+. All 76 JavaScript/CommonJS files in the release tree passed `node --check`. It did not provide .NET 10/MSBuild, Windows PowerShell, WebView2 or Windows Credential Manager. PowerShell acceptance scripts were statically reviewed but not executed or parsed by PowerShell in this environment. This report does not claim C# compilation, PowerShell runtime validation, Windows host installation, live provider operations, or end-to-end execution of all native tools.

## Windows acceptance checklist

1. Build all four hosts using the supported Node.js 24+ and .NET 10 toolchain.
2. Run `Validate-RunMind-Windows.ps1` and retain its full output. Optional switches run Credential Manager, provider tool-call and read-only GitHub/GitLab probes.
3. Verify MCP token save/read/clear, migration from an older profile, removal, and HTTPS/localhost policy.
4. Exercise every native route family: workspace/files, Git, process/PowerShell, System Manager, debugger, Playwright, API/OpenAPI, SQLite, containers, development server, downloads, skills/themes and review integrations.
5. For every state-changing tool, test approval, denial, cancellation, failure and post-operation state verification.
6. For every inventory/list tool, test empty, one-page, multi-page, truncated-source, oversized-response and cancellation cases.
7. Run GitHub and GitLab reads with test credentials; test rate-limit, missing scope, pagination, stale head SHA, redirect/error and explicitly approved publishing behavior.
8. Test the Agent with a provider matrix: no tools, small toolset, large toolset, large MCP catalog, malformed tool arguments, tool error, parallel calls, output truncation and provider rejection.
9. Re-run `node --test` under Node.js 24+ and archive the Windows acceptance logs with the release.

## Final determination

**Source-level result:** Pass; aggregate MCP schema scaling finding F-09 is fixed in source.  
**Portable regression result:** 454/454 passed on the available Node.js runtime.  
**Windows/native certification:** Not performed.  
**External provider certification:** Not performed.

RunMind 3.6.0 has a fully mapped static tool/native-route inventory and bounded aggregate MCP schema exposure with a generic deferred-tool path. It should not be described as fully certified until the Windows/native and live provider/model acceptance matrix (O-02 through O-04) is completed.
