# RunMind 3.6.0 — Tooling Certification Acceptance

This checklist closes the remaining environment-dependent certification gates. The automated source suite does not replace these Windows and live-provider checks.

## 1. Build and portable tests on Windows

Use Node.js 24+ and the .NET 10 SDK. From an elevated or ordinary PowerShell window as appropriate for the action under test:

```powershell
.\Validate-RunMind-Windows.ps1
```

This runs the Node regression suite, builds all four hosts, and checks their release artifacts. It does not install or launch the hosts.

## 2. Windows Credential Manager

Run the OS-level Credential Manager write/read/delete canary:

```powershell
.\Test-RunMind-CredentialManager.ps1
```

This uses a temporary random generic credential, never prints its value, and deletes the target in `finally`. It proves that the current Windows user can access Credential Manager; it does not by itself prove the RunMind-specific credential target binding. Also test in the actual application:

1. Connect an MCP server with a test bearer token over HTTPS or loopback HTTP.
2. Restart RunMind and reconnect without re-entering the token.
3. Remove the server and verify its RunMind credential is deleted.
4. Open a copy of a legacy profile containing a token and verify migration to Credential Manager before plaintext removal.
5. Verify non-loopback HTTP and credential-like URL query parameters are rejected.

## 3. Provider/model tool-call capability

The endpoint protocol and schema preflight cannot prove that a particular loaded model will emit valid tool calls. Run this active, non-mutating model probe:

```powershell
$env:RUNMIND_OLLAMA_MODEL = 'your-ollama-model'
$env:RUNMIND_LMSTUDIO_MODEL = 'your-lm-studio-model-id'
.\Test-RunMind-ProviderCapabilities.ps1 -Provider Both
```

Optional endpoint overrides:

- `RUNMIND_OLLAMA_BASE_URL` (default `http://127.0.0.1:11434`)
- `RUNMIND_LMSTUDIO_BASE_URL` (default `http://127.0.0.1:1234/v1`)
- `RUNMIND_OLLAMA_API_KEY` and `RUNMIND_LMSTUDIO_API_KEY` if configured

The probe accepts HTTP only for loopback endpoints (`localhost`, loopback IPv4/IPv6). Non-loopback endpoints must use HTTPS before an optional API key can be sent. Probe-count values must be unique and between 1 and 512.

The test uses synthetic functions and probes tool-definition counts of 1, 32, 64, 128 and 216 by default. It checks model discovery and whether the model returns the selected function call with valid arguments at each count. It never executes a real system or MCP operation. You can override the ladder with `-ToolDefinitionCounts @(1,32,128,216)`. Run it for each model you intend to support, not just one model per provider.

The supported endpoint shapes are documented by the providers: Ollama accepts `tools` on `POST /api/chat` and returns `message.tool_calls`; LM Studio supports function tools through its OpenAI-compatible `POST /v1/chat/completions` endpoint. These endpoint contracts do not guarantee that every model loaded in either server can reliably emit tool calls.

## 4. GitHub and GitLab authenticated read tests

Create a disposable test repository/PR and project/MR. Supply credentials through process environment variables; never place tokens in command-line arguments or a checked-in file:

```powershell
$env:RUNMIND_GITHUB_TOKEN = '...'
$env:RUNMIND_GITHUB_TEST_REPOSITORY = 'owner/repository'
$env:RUNMIND_GITHUB_TEST_PR = '123'
$env:RUNMIND_GITLAB_TOKEN = '...'
$env:RUNMIND_GITLAB_TEST_PROJECT_ID = 'group/project'
$env:RUNMIND_GITLAB_TEST_MR = '456'
.\Test-RunMind-RemoteReviewProviders.ps1
```

The script performs read-only metadata and paginated changed-file/diff retrieval. It does not create review comments or change PR/MR state. It uses GitHub REST API version `2026-03-10` and GitLab.com's paginated `/diffs` endpoint. The test target is deliberately fixed to `gitlab.com`, matching the application's current API-host allowlist; it does not forward a token to an arbitrary configured domain.

## 5. RunMind application-level remote publishing test

Use the actual RunMind Code Review UI and the same disposable PR/MR:

1. Retrieve the change set and capture the head SHA.
2. Start a review and verify the review record retains the provider, repository/project, PR/MR identity and reviewed head SHA.
3. Change the PR/MR head after review, then request publishing. RunMind must reject the stale review.
4. Restore the reviewed head or create a fresh review.
5. Request publishing and verify that a fresh, explicit approval displays the destination and exact comment content.
6. Deny once and confirm no remote write occurred; approve on a fresh request and verify the comment exists.
7. Check rate-limit, insufficient-scope, 401/403, 404, pagination and network-failure handling.

The adapter performs a head-SHA preflight immediately before publishing. The remote API does not provide an atomic compare-and-publish transaction in this implementation; a small race remains between the preflight and write.

## 6. MCP aggregate exposure acceptance

The model-facing MCP tool schema budget is now provider-neutral:

- Maximum 32 dynamic MCP schemas directly exposed per Agent request.
- Maximum 8,192 characters for one directly exposed input schema.
- Maximum 65,536 aggregate characters across directly exposed MCP schemas.
- Selection is round-robin across enabled servers so one server cannot monopolize the direct subset.

No discovered tool is removed from the MCP runtime catalogue by these direct-exposure limits. Tools beyond the direct subset are discovered using `mcp_search_knowledge` or paginated `mcp_list_knowledge`, inspected with `mcp_get_tool_schema`, and invoked through `mcp_execute_tool`. Generic invocation checks that the exact tool was advertised by the selected enabled server, limits serialized arguments to 128,000 characters, and always requires fresh approval.

Test with at least two MCP test servers and a synthetic catalogue larger than 32 tools:

1. Confirm `list_available_tools` reports `mcpExposure.totalDiscovered`, `directlyExposed`, and `availableOnDemand`.
2. Confirm direct schemas never exceed the count or character budgets.
3. Confirm each server receives direct slots under round-robin selection.
4. Search for a deferred tool; retrieve every schema page until `schemaComplete=true` where supported.
5. Execute a deferred read-only test tool and verify fresh approval appears.
6. Try an unadvertised tool name, malformed arguments and an oversized argument payload; all must be rejected before the remote `tools/call` request.
7. Confirm toolset profiles can disable the integrations group and that generic MCP wrappers disappear when all MCP servers are disabled.
8. Confirm MCP server discovery truncation remains explicitly visible (2,000 entries / 20 pages per catalogue per server).

Large composition-based schemas and oversized individual properties may be returned as explicitly incomplete/unavailable schema sections. They remain discoverable and technically callable through the generic route, but the Agent must not claim it knows missing argument constraints.

## 7. Native tool acceptance

Use `NATIVE-OPERATION-INVENTORY.csv` as the route list. Execute read-only tests first, then test each state-changing operation with both approval and denial. At minimum include:

- Empty, one-page and multi-page result sets for every inventory tool.
- Source truncation, timeout, cancellation and unavailable dependencies.
- Invalid IDs, paths outside the selected workspace and malformed parameters.
- Large stdout/stderr and explicit output truncation reporting.
- Approval denial and post-operation verification for mutation tools.
- Credential save/read/delete and MCP endpoint policy at the native boundary.

Record host, OS build, Node version, .NET SDK, test date, exact operation, result, and any warnings. Do not mark a native operation certified merely because its route exists.

## 8. Provider/tool schema matrix

For each Ollama and LM Studio model used in production, run the provider probe and a short in-app Agent test with:

- No MCP servers.
- One MCP server with a small tool catalogue.
- Multiple MCP servers with more than 32 combined tools.
- A large paginated MCP schema.
- A disabled MCP server and disabled integrations toolset.
- A model that does not support tool calling (expected clear failure, no false completion).
- A malformed tool-call argument response and a provider-side tool-schema rejection.

Save the resulting provider/model matrix with the release acceptance evidence.

## Certification outcome

Portable tests and source checks can pass before this checklist. Final Windows/provider certification remains pending until the relevant commands and application-level tests above have been run and their logs reviewed.
