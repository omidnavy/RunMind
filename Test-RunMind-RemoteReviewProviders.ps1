[CmdletBinding()]
param(
    [string]$GitHubRepository = $env:RUNMIND_GITHUB_TEST_REPOSITORY,
    [int]$GitHubPullRequest = $(if ($env:RUNMIND_GITHUB_TEST_PR) { [int]$env:RUNMIND_GITHUB_TEST_PR } else { 0 }),
    [string]$GitLabProjectId = $env:RUNMIND_GITLAB_TEST_PROJECT_ID,
    [int]$GitLabMergeRequest = $(if ($env:RUNMIND_GITLAB_TEST_MR) { [int]$env:RUNMIND_GITLAB_TEST_MR } else { 0 })
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$results = [System.Collections.Generic.List[object]]::new()

function Invoke-GitHubGet([string]$Uri) {
    $headers = @{ Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2026-03-10'; 'User-Agent' = 'RunMind-Provider-Acceptance' }
    if ($env:RUNMIND_GITHUB_TOKEN) { $headers.Authorization = "Bearer $env:RUNMIND_GITHUB_TOKEN" }
    return Invoke-RestMethod -Uri $Uri -Headers $headers -Method Get -TimeoutSec 45 -ErrorAction Stop
}

function Test-GitHubRead {
    if (-not $GitHubRepository -or $GitHubPullRequest -lt 1) { return }
    if ($GitHubRepository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { throw 'RUNMIND_GITHUB_TEST_REPOSITORY must be owner/repository.' }
    if (-not $env:RUNMIND_GITHUB_TOKEN) { throw 'RUNMIND_GITHUB_TOKEN is required for the authenticated GitHub acceptance test.' }
    $root = "https://api.github.com/repos/$GitHubRepository/pulls/$GitHubPullRequest"
    $pr = Invoke-GitHubGet $root
    $files = [System.Collections.Generic.List[object]]::new()
    $page = 1
    while ($page -le 100) {
        $batch = @(Invoke-GitHubGet "$root/files?per_page=100&page=$page")
        foreach ($item in $batch) { $files.Add($item) }
        if ($batch.Count -lt 100) { break }
        $page++
    }
    if ($page -gt 100) { throw 'GitHub changed-file pagination exceeded the 100-page acceptance bound.' }
    $results.Add([pscustomobject]@{ provider = 'GitHub'; repository = $GitHubRepository; request = $GitHubPullRequest; read = 'passed'; numberOfFiles = $files.Count; headSha = [string]$pr.head.sha; baseSha = [string]$pr.base.sha; state = [string]$pr.state; publishingTest = 'not-run-read-only-harness' })
}

function Test-GitLabRead {
    if (-not $GitLabProjectId -or $GitLabMergeRequest -lt 1) { return }
    if (-not $env:RUNMIND_GITLAB_TOKEN) { throw 'RUNMIND_GITLAB_TOKEN is required for the authenticated GitLab acceptance test.' }
    $base = [Uri]'https://gitlab.com'
    $project = [Uri]::EscapeDataString($GitLabProjectId)
    $root = "$($base.AbsoluteUri.TrimEnd('/'))/api/v4/projects/$project/merge_requests/$GitLabMergeRequest"
    $headers = @{ 'PRIVATE-TOKEN' = $env:RUNMIND_GITLAB_TOKEN; Accept = 'application/json' }
    $mr = Invoke-RestMethod -Uri $root -Headers $headers -Method Get -TimeoutSec 45 -ErrorAction Stop
    $diffs = [System.Collections.Generic.List[object]]::new()
    $page = 1
    while ($page -le 100) {
        $response = Invoke-WebRequest -Uri "$root/diffs?per_page=100&page=$page" -Headers $headers -Method Get -TimeoutSec 45 -UseBasicParsing -ErrorAction Stop
        $batch = @($response.Content | ConvertFrom-Json -ErrorAction Stop)
        foreach ($item in $batch) { $diffs.Add($item) }
        $next = [string]$response.Headers['X-Next-Page']
        if (-not $next) { break }
        $page = [int]$next
    }
    if ($page -gt 100) { throw 'GitLab diff pagination exceeded the 100-page acceptance bound.' }
    $results.Add([pscustomobject]@{ provider = 'GitLab'; project = $GitLabProjectId; request = $GitLabMergeRequest; read = 'passed'; numberOfDiffs = $diffs.Count; headSha = [string]$mr.sha; targetSha = [string]$mr.diff_refs.head_sha; state = [string]$mr.state; publishingTest = 'not-run-read-only-harness' })
}

try { Test-GitHubRead } catch { $results.Add([pscustomobject]@{ provider = 'GitHub'; read = 'failed'; error = $_.Exception.Message; publishingTest = 'not-run' }) }
try { Test-GitLabRead } catch { $results.Add([pscustomobject]@{ provider = 'GitLab'; read = 'failed'; error = $_.Exception.Message; publishingTest = 'not-run' }) }
if (-not $results.Count) { throw 'No remote review test target was configured. Set GitHub and/or GitLab test repository/PR or project/MR environment variables.' }
$results | ConvertTo-Json -Depth 8
if (@($results | Where-Object { $_.read -ne 'passed' }).Count -gt 0) { throw 'One or more authenticated remote review read probes failed.' }
