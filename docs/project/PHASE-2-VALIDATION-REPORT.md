# RunMind 3.5.0 — Phase 2 Validation Report

## Scope

Source-level validation of the Phase 2 Independent Verification Engine, built on the Phase 1 Project Intelligence source.

## Automated tests

- Node.js test suite: **387 passed, 0 failed**.
- Test runtime: Node.js `v22.16.0`; RunMind targets Node.js 24+, so repeat the portable suite under Node.js 24+ on the Windows build machine before certification.
- Verification-specific regression tests: **24 passed**.
- JavaScript syntax checks: all **23** application JavaScript files under `Shared/ChatWindow/scripts` passed `node --check`.
- Repository configuration parsing: **4 JSON** files and **6 XML** project/manifest files parsed successfully.
- The final source archive was extracted into a clean directory and the complete Node.js suite was run from that extracted copy.
- ZIP CRC/integrity and SHA-256 checksum were checked after packaging.

## Verification coverage

- All **24** registered Project Diagnostics rule IDs reach a deterministic evaluator; a regression guard compares the emitted diagnostics IDs against that registry.
- Evidence path traversal and absolute-path references are rejected.
- Finding/evidence processing caps report submitted, processed and omitted counts; omitted evidence downgrades otherwise reproduced findings to partially verified.
- Line ranges and exact quotes are checked against indexed source text.
- Truncated or incomplete scopes do not produce confident absence-based rejections.
- Generic natural-language claims remain unverified even when a file, line range, or exact quote matches.
- A supplied registered `rule_id` is assessed separately and does not upgrade the submitted natural-language claim to verified.
- Reproduced diagnostics with malformed or mismatched evidence are downgraded to partially verified.
- The verification tool is exposed as read-only and does not execute project code.

## Environment limitations

This validation environment does not provide the Windows .NET SDK/MSBuild toolchain or PowerShell. Consequently, this report does not claim that Windows projects compiled or that native PowerShell/runtime paths were executed. WebView rendering and Windows host acceptance still require validation on the target Windows environment.

## Acceptance checks for Windows

1. Build the solution using the repository's Windows build instructions.
2. Open each full ChatWindow host and confirm the verification script loads without browser-console errors.
3. Run Project Diagnostics and confirm every check has a verification status and the report has an aggregate summary.
4. Open Project Mission Control and confirm its diagnostics section includes the same verification summary without changing raw readiness values.
5. Call `verify_project_findings` with a known supported rule ID and confirm the rule assessment is reported separately from the natural-language claim.
6. Call it with a made-up security claim and a matching quote; confirm the quote is marked as matched while the claim remains `unverified`.
7. Supply a traversal path and confirm it is rejected.
8. Confirm the tool cannot modify workspace files or execute native commands.
