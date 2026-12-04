[CmdletBinding()]
param(
    [ValidateSet('Ollama', 'LMStudio', 'Both')]
    [string]$Provider = 'Both',
    [string]$OllamaBaseUrl = $(if ($env:RUNMIND_OLLAMA_BASE_URL) { $env:RUNMIND_OLLAMA_BASE_URL } else { 'http://127.0.0.1:11434' }),
    [string]$OllamaModel = $env:RUNMIND_OLLAMA_MODEL,
    [string]$LmStudioBaseUrl = $(if ($env:RUNMIND_LMSTUDIO_BASE_URL) { $env:RUNMIND_LMSTUDIO_BASE_URL } else { 'http://127.0.0.1:1234/v1' }),
    [string]$LmStudioModel = $env:RUNMIND_LMSTUDIO_MODEL,
    [int[]]$ToolDefinitionCounts = @(1, 32, 64, 128, 216)
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$results = [System.Collections.Generic.List[object]]::new()

function Normalize-BaseUrl([string]$Value) {
    $uri = $null
    if (-not [Uri]::TryCreate($Value, [UriKind]::Absolute, [ref]$uri) -or
        $uri.Scheme -notin @('http', 'https') -or
        $uri.UserInfo -or $uri.Query -or $uri.Fragment) {
        throw 'Provider base URL must be an absolute HTTP(S) URL, without user-info, query or fragment.'
    }
    if ($uri.Scheme -eq 'http' -and -not $uri.IsLoopback) {
        throw 'Non-loopback provider endpoints must use HTTPS. API keys are never sent to remote plain-HTTP endpoints.'
    }
    return $uri.AbsoluteUri.TrimEnd('/')
}

if (-not $ToolDefinitionCounts -or @($ToolDefinitionCounts).Count -eq 0) {
    throw 'At least one ToolDefinitionCounts value is required.'
}
if (@($ToolDefinitionCounts | Where-Object { $_ -lt 1 -or $_ -gt 512 }).Count -gt 0) {
    throw 'ToolDefinitionCounts values must be between 1 and 512.'
}
if (@($ToolDefinitionCounts | Sort-Object -Unique).Count -ne @($ToolDefinitionCounts).Count) {
    throw 'ToolDefinitionCounts values must be unique so each probe tier is reported exactly once.'
}

function Invoke-Json([string]$Uri, [string]$Method = 'GET', [hashtable]$Body = $null, [hashtable]$Headers = @{}) {
    $params = @{ Uri = $Uri; Method = $Method; Headers = $Headers; TimeoutSec = 90; ErrorAction = 'Stop' }
    if ($null -ne $Body) {
        $params.ContentType = 'application/json'
        $params.Body = ConvertTo-Json -InputObject $Body -Depth 30 -Compress
    }
    return Invoke-RestMethod @params
}

function Get-ToolCall([string]$ProviderName, [string]$BaseUrl, [string]$Model, [string]$ApiKey, [int]$ToolCount) {
    if ($ToolCount -lt 1 -or $ToolCount -gt 512) { throw 'ToolDefinitionCounts must contain values between 1 and 512.' }
    $toolName = 'runmind_probe_{0:D3}' -f $ToolCount
    $tools = @(
        for ($index = 1; $index -le $ToolCount; $index++) {
            $name = if ($index -eq $ToolCount) { $toolName } else { 'runmind_probe_{0:D3}' -f $index }
            @{
                type = 'function'
                function = @{
                    name = $name
                    description = 'A harmless capability probe. Return the required status argument; no action is performed.'
                    parameters = @{
                        type = 'object'
                        properties = @{ status = @{ type = 'string'; enum = @('ok') } }
                        required = @('status')
                        additionalProperties = $false
                    }
                }
            }
        }
    )
    $headers = @{ Accept = 'application/json' }
    if ($ApiKey) { $headers.Authorization = "Bearer $ApiKey" }

    if ($ProviderName -eq 'Ollama') {
        $body = @{
            model = $Model
            messages = @(@{ role = 'user'; content = "Call the function named $toolName with status set to ok. Do not answer with ordinary text." })
            tools = $tools
            stream = $false
            options = @{ temperature = 0 }
        }
        $response = Invoke-Json -Uri "$BaseUrl/api/chat" -Method 'POST' -Body $body -Headers $headers
        $calls = @($response.message.tool_calls)
        $call = $calls | Where-Object { $_.function.name -eq $toolName } | Select-Object -First 1
    }
    else {
        $body = @{
            model = $Model
            messages = @(@{ role = 'user'; content = "Call the function named $toolName with status set to ok. Do not answer with ordinary text." })
            tools = $tools
            tool_choice = @{ type = 'function'; function = @{ name = $toolName } }
            stream = $false
            temperature = 0
        }
        $response = Invoke-Json -Uri "$BaseUrl/chat/completions" -Method 'POST' -Body $body -Headers $headers
        $calls = @($response.choices[0].message.tool_calls)
        $call = $calls | Where-Object { $_.function.name -eq $toolName } | Select-Object -First 1
    }

    if ($null -eq $call) {
        $finishReason = if ($ProviderName -eq 'Ollama') { $response.done_reason } else { $response.choices[0].finish_reason }
        throw "Endpoint accepted $ToolCount tool definition(s), but model '$Model' did not return the required tool call (finish reason: $finishReason)."
    }
    $arguments = $call.function.arguments
    if ($arguments -is [string]) { $arguments = $arguments | ConvertFrom-Json -ErrorAction Stop }
    if ([string]$arguments.status -ne 'ok') { throw 'The model emitted the probe tool call, but its arguments did not match the required schema.' }
    return @{ toolCallReturned = $true; toolName = $toolName; toolDefinitionCount = $ToolCount; argumentsValid = $true }
}

function Test-Ollama {
    $base = Normalize-BaseUrl $OllamaBaseUrl
    $headers = @{ Accept = 'application/json' }
    if ($env:RUNMIND_OLLAMA_API_KEY) { $headers.Authorization = "Bearer $env:RUNMIND_OLLAMA_API_KEY" }
    try {
        $modelsResponse = Invoke-Json -Uri "$base/api/tags" -Headers $headers
        $models = @($modelsResponse.models | ForEach-Object { if ($_.name) { [string]$_.name } else { [string]$_.model } } | Where-Object { $_ })
        if (-not $models.Count) { throw 'Ollama model discovery returned no models.' }
        $model = if ($OllamaModel) { $OllamaModel } else { $models[0] }
        if ($models -notcontains $model) { throw "Configured Ollama model '$model' was not found in /api/tags." }
        foreach ($toolCount in $ToolDefinitionCounts) {
            try {
                $probe = Get-ToolCall -ProviderName 'Ollama' -BaseUrl $base -Model $model -ApiKey $env:RUNMIND_OLLAMA_API_KEY -ToolCount $toolCount
                $results.Add([pscustomobject]@{ provider = 'Ollama'; model = $model; endpoint = $base; modelDiscovered = $true; toolCalling = 'passed'; details = $probe })
            }
            catch {
                $results.Add([pscustomobject]@{ provider = 'Ollama'; model = $model; endpoint = $base; modelDiscovered = $true; toolCalling = 'failed'; toolDefinitionCount = $toolCount; error = $_.Exception.Message })
            }
        }
    }
    catch {
        $results.Add([pscustomobject]@{ provider = 'Ollama'; model = $OllamaModel; endpoint = $base; modelDiscovered = $false; toolCalling = 'failed'; error = $_.Exception.Message })
    }
}

function Test-LmStudio {
    $base = Normalize-BaseUrl $LmStudioBaseUrl
    $headers = @{ Accept = 'application/json' }
    if ($env:RUNMIND_LMSTUDIO_API_KEY) { $headers.Authorization = "Bearer $env:RUNMIND_LMSTUDIO_API_KEY" }
    try {
        $modelsResponse = Invoke-Json -Uri "$base/models" -Headers $headers
        $models = @($modelsResponse.data | ForEach-Object { [string]$_.id } | Where-Object { $_ })
        if (-not $models.Count) { throw 'LM Studio model discovery returned no models from /v1/models.' }
        $model = if ($LmStudioModel) { $LmStudioModel } else { $models[0] }
        if ($models -notcontains $model) { throw "Configured LM Studio model '$model' was not found in /v1/models." }
        foreach ($toolCount in $ToolDefinitionCounts) {
            try {
                $probe = Get-ToolCall -ProviderName 'LMStudio' -BaseUrl $base -Model $model -ApiKey $env:RUNMIND_LMSTUDIO_API_KEY -ToolCount $toolCount
                $results.Add([pscustomobject]@{ provider = 'LM Studio'; model = $model; endpoint = $base; modelDiscovered = $true; toolCalling = 'passed'; details = $probe })
            }
            catch {
                $results.Add([pscustomobject]@{ provider = 'LM Studio'; model = $model; endpoint = $base; modelDiscovered = $true; toolCalling = 'failed'; toolDefinitionCount = $toolCount; error = $_.Exception.Message })
            }
        }
    }
    catch {
        $results.Add([pscustomobject]@{ provider = 'LM Studio'; model = $LmStudioModel; endpoint = $base; modelDiscovered = $false; toolCalling = 'failed'; error = $_.Exception.Message })
    }
}

if ($Provider -in @('Ollama', 'Both')) { Test-Ollama }
if ($Provider -in @('LMStudio', 'Both')) { Test-LmStudio }
$results | ConvertTo-Json -Depth 8
if (@($results | Where-Object { $_.toolCalling -ne 'passed' }).Count -gt 0) { throw 'One or more provider/model tool-call probes failed.' }
