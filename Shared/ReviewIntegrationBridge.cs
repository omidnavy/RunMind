#nullable enable

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace RunMind.Shared;

/// <summary>
/// Provider-neutral native boundary for remote Code Review integrations.
/// Tokens are stored in the current Windows user's Credential Manager and are never returned to WebView.
/// The first adapters support GitHub.com and GitLab.com only; the adapter contract remains host-neutral.
/// </summary>
public sealed partial class AgentHostBridge
{
    private const int MaximumReviewApiResponseBytes = 2 * 1024 * 1024;
    private const int MaximumReviewDiffCharacters = 40000;
    private const int MaximumReviewFiles = 250;
    private static readonly TimeSpan ReviewApiTimeout = TimeSpan.FromSeconds(35);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NativeCredential
    {
        public uint Flags;
        public uint Type;
        [MarshalAs(UnmanagedType.LPWStr)] public string TargetName;
        [MarshalAs(UnmanagedType.LPWStr)] public string Comment;
        public long LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        [MarshalAs(UnmanagedType.LPWStr)] public string TargetAlias;
        [MarshalAs(UnmanagedType.LPWStr)] public string UserName;
    }

    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWrite(ref NativeCredential credential, uint flags);

    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);

    [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDelete(string target, uint type, uint flags);

    [DllImport("advapi32.dll", EntryPoint = "CredFree")]
    private static extern void CredFree(IntPtr buffer);

    private sealed record ReviewRemoteReference(string Provider, string Host, string Repository, int Number, Uri OriginalUrl);

    private static ReviewRemoteReference ParseRemoteReviewReference(string raw)
    {
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var uri)
            || uri.Scheme != Uri.UriSchemeHttps
            || !string.IsNullOrEmpty(uri.UserInfo)
            || !string.IsNullOrEmpty(uri.Query)
            || !string.IsNullOrEmpty(uri.Fragment)
            || !uri.IsDefaultPort)
            throw new InvalidDataException("Use a direct HTTPS GitHub pull-request or GitLab merge-request URL without credentials, query parameters, or fragments.");

        var host = uri.IdnHost.ToLowerInvariant();
        var segments = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries).Select(Uri.UnescapeDataString).ToArray();
        if (segments.Any(part => part is "." or ".." || part.Contains('/') || part.Contains('\\') || part.Any(char.IsControl)))
            throw new InvalidDataException("The remote review URL contains an unsafe path segment.");

        if (host == "github.com")
        {
            if (segments.Length != 4 || !segments[2].Equals("pull", StringComparison.OrdinalIgnoreCase)
                || !int.TryParse(segments[3], out var number) || number < 1
                || !IsSafeRepositorySegment(segments[0]) || !IsSafeRepositorySegment(segments[1]))
                throw new InvalidDataException("GitHub URLs must have the form https://github.com/owner/repository/pull/number.");
            var repositoryName = segments[1];
            if (repositoryName.EndsWith(".git", StringComparison.OrdinalIgnoreCase)) repositoryName = repositoryName[..^4];
            var repository = $"{segments[0]}/{repositoryName}";
            return new ReviewRemoteReference("github", host, repository, number, uri);
        }

        if (host == "gitlab.com")
        {
            var marker = Array.FindIndex(segments, part => part == "-");
            if (marker < 2 || marker != segments.Length - 3 || !segments[marker + 1].Equals("merge_requests", StringComparison.OrdinalIgnoreCase)
                || !int.TryParse(segments[marker + 2], out var number) || number < 1
                || segments.Take(marker).Any(part => !IsSafeRepositorySegment(part)))
                throw new InvalidDataException("GitLab URLs must have the form https://gitlab.com/group/project/-/merge_requests/number.");
            return new ReviewRemoteReference("gitlab", host, string.Join('/', segments.Take(marker)), number, uri);
        }

        throw new InvalidDataException("The first remote review adapters support GitHub.com and GitLab.com. Other hosts are not enabled in this release.");
    }

    private static bool IsSafeRepositorySegment(string value)
    {
        return value.Length is > 0 and <= 200
            && value != "." && value != ".."
            && value.All(character => char.IsLetterOrDigit(character) || character is '-' or '_' or '.');
    }

    private static string ReviewCredentialTarget(string provider, string host)
    {
        var expectedHost = provider switch { "github" => "github.com", "gitlab" => "gitlab.com", _ => throw new InvalidDataException("Unsupported review provider.") };
        if (!host.Equals(expectedHost, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("The credential host does not match the selected provider.");
        return $"RunMind.ReviewIntegrations.v1/{provider}/{expectedHost}";
    }

    private object ReviewIntegrationStatus(JsonElement args)
    {
        var provider = ReadString(args, "provider", 20).ToLowerInvariant();
        var host = ReadString(args, "host", 120).ToLowerInvariant();
        var target = ReviewCredentialTarget(provider, host);
        var configured = TryReadReviewCredential(target, out _);
        return new { provider, host, configured, storage = "Windows Credential Manager", tokenReturned = false };
    }

    private object ReviewIntegrationSaveCredential(JsonElement args)
    {
        var provider = ReadString(args, "provider", 20).ToLowerInvariant();
        var host = ReadString(args, "host", 120).ToLowerInvariant();
        var token = ReadBoundedExactString(args, "token", 2048);
        if (token.Length is < 1 or > 2048) throw new InvalidDataException("A provider token between 1 and 2,048 characters is required.");
        var target = ReviewCredentialTarget(provider, host);
        var bytes = Encoding.UTF8.GetBytes(token);
        if (bytes.Length > 2560) throw new InvalidDataException("The provider token exceeds the Windows Credential Manager limit.");
        var blob = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, blob, bytes.Length);
            var credential = new NativeCredential
            {
                Type = 1,
                TargetName = target,
                Comment = "RunMind remote Code Review provider token",
                CredentialBlobSize = (uint)bytes.Length,
                CredentialBlob = blob,
                Persist = 2,
                AttributeCount = 0,
                Attributes = IntPtr.Zero,
                TargetAlias = string.Empty,
                UserName = provider
            };
            if (!CredWrite(ref credential, 0)) throw new InvalidOperationException($"Windows Credential Manager could not save the token (Win32 error {Marshal.GetLastWin32Error()}).");
        }
        finally
        {
            Array.Clear(bytes, 0, bytes.Length);
            Marshal.ZeroFreeHGlobal(blob);
        }
        return new { saved = true, provider, host, storage = "Windows Credential Manager", tokenReturned = false };
    }

    private object ReviewIntegrationClearCredential(JsonElement args)
    {
        var provider = ReadString(args, "provider", 20).ToLowerInvariant();
        var host = ReadString(args, "host", 120).ToLowerInvariant();
        var target = ReviewCredentialTarget(provider, host);
        var removed = CredDelete(target, 1, 0);
        var error = removed ? 0 : Marshal.GetLastWin32Error();
        if (!removed && error != 1168) throw new InvalidOperationException($"Windows Credential Manager could not remove the token (Win32 error {error}).");
        return new { removed, provider, host, notFound = !removed };
    }

    private static string McpCredentialTarget(JsonElement args)
    {
        var serverId = ReadString(args, "serverId", 80);
        if (serverId.Length is < 4 or > 80 || !serverId.StartsWith("mcp", StringComparison.Ordinal)
            || serverId.Any(character => !(char.IsAsciiLetterOrDigit(character) || character is '-' or '_')))
            throw new InvalidDataException("The MCP server ID is invalid for credential storage.");
        var endpointText = ReadString(args, "endpoint", 2048);
        if (!Uri.TryCreate(endpointText, UriKind.Absolute, out var endpoint)
            || (!endpoint.Scheme.Equals(Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase)
                && !endpoint.Scheme.Equals(Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
            || !string.IsNullOrEmpty(endpoint.UserInfo) || !string.IsNullOrEmpty(endpoint.Fragment))
            throw new InvalidDataException("The MCP credential endpoint must be an absolute HTTP(S) URL without credentials or fragment.");
        if (endpoint.Scheme.Equals(Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase) && !endpoint.IsLoopback)
            throw new InvalidDataException("MCP bearer credentials may only be stored for HTTPS endpoints or loopback HTTP endpoints.");
        foreach (var queryPart in endpoint.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var rawKey = queryPart.Split('=', 2)[0].Replace('+', ' ');
            var queryKey = Uri.UnescapeDataString(rawKey);
            if (Regex.IsMatch(queryKey, "(?:token|api[_-]?key|secret|password|passwd|auth|session|signature|access[_-]?key|access[_-]?token|client[_-]?secret|code)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
                throw new InvalidDataException("MCP endpoint URLs must not contain credential-like query parameters.");
        }
        var origin = $"{endpoint.Scheme.ToLowerInvariant()}://{endpoint.IdnHost.ToLowerInvariant()}{(endpoint.IsDefaultPort ? string.Empty : $":{endpoint.Port}")}";
        var binding = Encoding.UTF8.GetBytes(origin + endpoint.AbsolutePath + endpoint.Query);
        var digest = Convert.ToHexString(SHA256.HashData(binding));
        Array.Clear(binding, 0, binding.Length);
        return $"RunMind.MCP.v1/{serverId}/{digest}";
    }

    private object McpCredentialSave(JsonElement args)
    {
        var target = McpCredentialTarget(args);
        var token = ReadBoundedExactString(args, "token", 2048);
        if (token.Length is < 1 or > 2048) throw new InvalidDataException("An MCP bearer token between 1 and 2,048 characters is required.");
        var bytes = Encoding.UTF8.GetBytes(token);
        if (bytes.Length > 2560) throw new InvalidDataException("The MCP bearer token exceeds the Windows Credential Manager limit.");
        var blob = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, blob, bytes.Length);
            var credential = new NativeCredential
            {
                Type = 1,
                TargetName = target,
                Comment = "RunMind MCP server bearer token",
                CredentialBlobSize = (uint)bytes.Length,
                CredentialBlob = blob,
                Persist = 2,
                AttributeCount = 0,
                Attributes = IntPtr.Zero,
                TargetAlias = string.Empty,
                UserName = "MCP"
            };
            if (!CredWrite(ref credential, 0)) throw new InvalidOperationException($"Windows Credential Manager could not save the MCP token (Win32 error {Marshal.GetLastWin32Error()}).");
        }
        finally
        {
            Array.Clear(bytes, 0, bytes.Length);
            Marshal.ZeroFreeHGlobal(blob);
        }
        return new { saved = true, storage = "Windows Credential Manager", tokenReturned = false };
    }

    private object McpCredentialRead(JsonElement args)
    {
        var target = McpCredentialTarget(args);
        var found = TryReadReviewCredential(target, out var token);
        return new { found, token = found ? token : string.Empty, storage = "Windows Credential Manager" };
    }

    private object McpCredentialClear(JsonElement args)
    {
        var target = McpCredentialTarget(args);
        var removed = CredDelete(target, 1, 0);
        var error = removed ? 0 : Marshal.GetLastWin32Error();
        if (!removed && error != 1168) throw new InvalidOperationException($"Windows Credential Manager could not remove the MCP token (Win32 error {error}).");
        return new { removed, notFound = !removed, storage = "Windows Credential Manager" };
    }

    private static bool TryReadReviewCredential(string target, out string token)
    {
        token = string.Empty;
        if (!CredRead(target, 1, 0, out var pointer))
        {
            var error = Marshal.GetLastWin32Error();
            if (error == 1168) return false;
            throw new InvalidOperationException($"Windows Credential Manager could not read the configured token (Win32 error {error}).");
        }
        try
        {
            var credential = Marshal.PtrToStructure<NativeCredential>(pointer);
            if (credential.CredentialBlob == IntPtr.Zero || credential.CredentialBlobSize is 0 or > 2560) return false;
            var bytes = new byte[(int)credential.CredentialBlobSize];
            try
            {
                Marshal.Copy(credential.CredentialBlob, bytes, 0, bytes.Length);
                token = Encoding.UTF8.GetString(bytes);
                return token.Length > 0;
            }
            finally { Array.Clear(bytes, 0, bytes.Length); }
        }
        finally { CredFree(pointer); }
    }

    private async Task<(JsonDocument Json, string Body)> SendReviewApiRequestAsync(string provider, Uri uri, string token, HttpMethod method, object? body, CancellationToken cancellationToken)
    {
        var apiHostAllowed = provider == "github" ? uri.Host.Equals("api.github.com", StringComparison.OrdinalIgnoreCase)
            : provider == "gitlab" && uri.Host.Equals("gitlab.com", StringComparison.OrdinalIgnoreCase);
        if (!apiHostAllowed || uri.Scheme != Uri.UriSchemeHttps || !string.IsNullOrEmpty(uri.UserInfo))
            throw new InvalidDataException("The review adapter attempted to access an unapproved API origin.");

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(ReviewApiTimeout);
        using var request = new HttpRequestMessage(method, uri);
        request.Headers.UserAgent.ParseAdd("RunMind/3.6.0");
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue(provider == "github" ? "application/vnd.github+json" : "application/json"));
        if (provider == "github") request.Headers.TryAddWithoutValidation("X-GitHub-Api-Version", "2026-03-10");
        request.Headers.Authorization = provider == "github" ? new AuthenticationHeaderValue("Bearer", token) : null;
        if (provider == "gitlab") request.Headers.TryAddWithoutValidation("PRIVATE-TOKEN", token);
        if (body is not null) request.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");

        using var response = await DownloadClient.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token).ConfigureAwait(false);
        if ((int)response.StatusCode is >= 300 and < 400) throw new HttpRequestException("The remote provider redirected the API request; redirects are disabled to prevent credential forwarding.");
        if (response.Content.Headers.ContentLength is > MaximumReviewApiResponseBytes) throw new InvalidDataException("The remote review API response exceeded the 2 MiB safety limit.");
        await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token).ConfigureAwait(false);
        using var output = new MemoryStream();
        var buffer = new byte[32 * 1024];
        while (true)
        {
            var read = await stream.ReadAsync(buffer.AsMemory(0, buffer.Length), timeout.Token).ConfigureAwait(false);
            if (read == 0) break;
            if (output.Length + read > MaximumReviewApiResponseBytes) throw new InvalidDataException("The remote review API response exceeded the 2 MiB safety limit.");
            output.Write(buffer, 0, read);
        }
        var responseBody = Encoding.UTF8.GetString(output.ToArray());
        if (!response.IsSuccessStatusCode)
        {
            var providerMessage = "";
            try { using var errorJson = JsonDocument.Parse(responseBody); providerMessage = ReadJsonString(errorJson.RootElement, "message", 400); } catch { }
            throw new HttpRequestException($"{provider} API returned HTTP {(int)response.StatusCode}{(providerMessage.Length > 0 ? $": {providerMessage}" : string.Empty)}.");
        }
        return (JsonDocument.Parse(responseBody), responseBody);
    }

    private static string ReadJsonString(JsonElement element, string property, int maximum = 1000)
    {
        return element.ValueKind == JsonValueKind.Object && element.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.String
            ? Limit(value.GetString() ?? string.Empty, maximum) : string.Empty;
    }

    private static int ReadJsonInt(JsonElement element, string property)
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(property, out var value)) return 0;
        int number;
        if (value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out number)) return Math.Max(0, number);
        if (value.ValueKind == JsonValueKind.String && int.TryParse(value.GetString(), out number)) return Math.Max(0, number);
        return 0;
    }

    private static string NestedJsonString(JsonElement element, string parent, string property)
    {
        return element.ValueKind == JsonValueKind.Object && element.TryGetProperty(parent, out var nested) ? ReadJsonString(nested, property, 500) : string.Empty;
    }

    private static bool ReadJsonBool(JsonElement element, string property)
    {
        return element.ValueKind == JsonValueKind.Object && element.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.True;
    }

    private static (int Value, bool IsLowerBound, string Label) ReadJsonCount(JsonElement element, string property)
    {
        if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(property, out var value)) return (0, false, "0");
        if (value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var numeric))
        {
            var safe = Math.Max(0, numeric);
            return (safe, false, safe.ToString(System.Globalization.CultureInfo.InvariantCulture));
        }
        if (value.ValueKind == JsonValueKind.String)
        {
            var raw = value.GetString()?.Trim() ?? string.Empty;
            var lowerBound = raw.EndsWith('+');
            var numberText = lowerBound ? raw[..^1] : raw;
            if (int.TryParse(numberText, out var parsed)) return (Math.Max(0, parsed), lowerBound, raw.Length == 0 ? "0" : raw);
        }
        return (0, false, "unknown");
    }

    private static int CountPatchLines(string patch, char marker)
    {
        if (string.IsNullOrEmpty(patch)) return 0;
        return patch.Split('\n').Count(line => line.Length > 0 && line[0] == marker && !line.StartsWith(new string(marker, 3), StringComparison.Ordinal));
    }

    private async Task<object> ReviewIntegrationFetchAsync(JsonElement args, CancellationToken cancellationToken)
    {
        var reference = ParseRemoteReviewReference(ReadString(args, "url", 2048));
        var target = ReviewCredentialTarget(reference.Provider, reference.Host);
        if (!TryReadReviewCredential(target, out var token)) throw new InvalidOperationException($"No {reference.Provider} token is configured for {reference.Host}. Open Code Review integrations and save a token first.");

        JsonDocument metadata;
        if (reference.Provider == "github")
        {
            var parts = reference.Repository.Split('/');
            var api = $"https://api.github.com/repos/{Uri.EscapeDataString(parts[0])}/{Uri.EscapeDataString(parts[1])}/pulls/{reference.Number}";
            var response = await SendReviewApiRequestAsync(reference.Provider, new Uri(api), token, HttpMethod.Get, null, cancellationToken).ConfigureAwait(false);
            metadata = response.Json;
        }
        else
        {
            var project = Uri.EscapeDataString(reference.Repository);
            var api = $"https://gitlab.com/api/v4/projects/{project}/merge_requests/{reference.Number}";
            var response = await SendReviewApiRequestAsync(reference.Provider, new Uri(api), token, HttpMethod.Get, null, cancellationToken).ConfigureAwait(false);
            metadata = response.Json;
        }

        using (metadata)
        {
            var root = metadata.RootElement;
            var title = ReadJsonString(root, "title", 500);
            var state = ReadJsonString(root, "state", 60);
            var author = reference.Provider == "github" ? NestedJsonString(root, "user", "login") : NestedJsonString(root, "author", "username");
            var url = ReadJsonString(root, reference.Provider == "github" ? "html_url" : "web_url", 2048);
            var baseRef = reference.Provider == "github" ? NestedJsonString(root, "base", "ref") : ReadJsonString(root, "target_branch", 240);
            var headRef = reference.Provider == "github" ? NestedJsonString(root, "head", "ref") : ReadJsonString(root, "source_branch", 240);
            var baseSha = reference.Provider == "github" ? NestedJsonString(root, "base", "sha") : NestedJsonString(root, "diff_refs", "base_sha");
            var headSha = reference.Provider == "github" ? NestedJsonString(root, "head", "sha") : NestedJsonString(root, "diff_refs", "head_sha");
            var changeRows = new List<JsonElement>();
            var providerFilesPageLimitReached = false;
            if (reference.Provider == "github")
            {
                var parts = reference.Repository.Split('/');
                for (var page = 1; page <= 3; page++)
                {
                    var api = $"https://api.github.com/repos/{Uri.EscapeDataString(parts[0])}/{Uri.EscapeDataString(parts[1])}/pulls/{reference.Number}/files?per_page=100&page={page}";
                    var pageResponse = await SendReviewApiRequestAsync(reference.Provider, new Uri(api), token, HttpMethod.Get, null, cancellationToken).ConfigureAwait(false);
                    using var filesJson = pageResponse.Json;
                    if (filesJson.RootElement.ValueKind != JsonValueKind.Array) throw new InvalidDataException("GitHub returned an unexpected pull-request files response.");
                    var pageRows = filesJson.RootElement.EnumerateArray().Select(item => item.Clone()).ToArray();
                    changeRows.AddRange(pageRows);
                    if (pageRows.Length < 100) break;
                    if (page == 3) providerFilesPageLimitReached = true;
                }
            }
            else
            {
                // GitLab's older /changes endpoint is deprecated. Read metadata separately and use the paginated /diffs endpoint.
                var project = Uri.EscapeDataString(reference.Repository);
                for (var page = 1; page <= 3; page++)
                {
                    var api = $"https://gitlab.com/api/v4/projects/{project}/merge_requests/{reference.Number}/diffs?page={page}&per_page=100&unidiff=true";
                    var pageResponse = await SendReviewApiRequestAsync(reference.Provider, new Uri(api), token, HttpMethod.Get, null, cancellationToken).ConfigureAwait(false);
                    using var filesJson = pageResponse.Json;
                    if (filesJson.RootElement.ValueKind != JsonValueKind.Array) throw new InvalidDataException("GitLab returned an unexpected merge-request diffs response.");
                    var pageRows = filesJson.RootElement.EnumerateArray().Select(item => item.Clone()).ToArray();
                    changeRows.AddRange(pageRows);
                    if (pageRows.Length < 100) break;
                    if (page == 3) providerFilesPageLimitReached = true;
                }
            }

            var files = new List<object>();
            var paths = new List<string>();
            var diff = new StringBuilder();
            var countField = reference.Provider == "github" ? "changed_files" : "changes_count";
            var changeCount = ReadJsonCount(root, countField);
            var reportedChangedFiles = changeCount.Value;
            var omittedFiles = Math.Max(0, reportedChangedFiles - Math.Min(changeRows.Count, MaximumReviewFiles));
            var omittedDiffCharacters = 0;
            var filesWithoutPatch = 0;
            foreach (var item in changeRows.Take(MaximumReviewFiles))
            {
                var path = reference.Provider == "github" ? ReadJsonString(item, "filename", 1000) : ReadJsonString(item, "new_path", 1000);
                if (path.Length == 0) continue;
                if (files.Count >= MaximumReviewFiles) { omittedFiles++; continue; }
                var oldPath = reference.Provider == "github" ? string.Empty : ReadJsonString(item, "old_path", 1000);
                var status = reference.Provider == "github" ? ReadJsonString(item, "status", 60) :
                    ReadJsonBool(item, "deleted_file") ? "removed" :
                    ReadJsonBool(item, "new_file") ? "added" :
                    ReadJsonBool(item, "renamed_file") ? "renamed" : "modified";
                var patch = ReadJsonString(item, reference.Provider == "github" ? "patch" : "diff", 1000000);
                var collapsed = ReadJsonBool(item, "collapsed");
                var tooLarge = ReadJsonBool(item, "too_large");
                if (patch.Length == 0 || collapsed || tooLarge) filesWithoutPatch++;
                var remaining = Math.Max(0, MaximumReviewDiffCharacters - diff.Length);
                var includedPatch = patch.Length > remaining ? patch[..remaining] : patch;
                if (includedPatch.Length > 0) diff.Append("\n--- ").Append(path).Append(" (").Append(status).Append(") ---\n").Append(includedPatch).Append('\n');
                if (includedPatch.Length < patch.Length) omittedDiffCharacters += patch.Length - includedPatch.Length;
                var additions = reference.Provider == "github" ? ReadJsonInt(item, "additions") : CountPatchLines(patch, '+');
                var deletions = reference.Provider == "github" ? ReadJsonInt(item, "deletions") : CountPatchLines(patch, '-');
                files.Add(new { path, oldPath = oldPath.Length == 0 ? null : oldPath, status, additions, deletions, collapsed, tooLarge, patch = includedPatch });
                paths.Add(path);
            }
            omittedFiles = Math.Max(omittedFiles, Math.Max(0, reportedChangedFiles - files.Count));
            var fileListTruncated = omittedFiles > 0 || providerFilesPageLimitReached;
            var diffTruncated = omittedDiffCharacters > 0 || fileListTruncated || filesWithoutPatch > 0;
            var stateText = $"{reference.Provider} {state}".Trim();
            return new
            {
                available = true, provider = reference.Provider, host = reference.Host, repository = reference.Repository, number = reference.Number,
                title, author, state = stateText, url = url.Length > 0 ? url : reference.OriginalUrl.ToString(), baseRef, headRef, baseSha, headSha,
                changedFileCount = reportedChangedFiles,
                changedFileCountLabel = changeCount.Label,
                changedFileCountIsLowerBound = changeCount.IsLowerBound,
                changedFiles = files, changedPaths = paths, changedFilesOmitted = omittedFiles,
                diffPreview = diff.ToString(), diffTruncated, omittedDiffCharacters, filesWithoutPatch,
                limitations = new[] { "Remote review context is read-only. The local checkout may not match the remote head SHA; use the remote diff as the authoritative change set.", "The provider API may omit patches for binary or very large files.", "The adapter retrieves at most 250 changed-file records and 40,000 patch characters; omitted items are counted when provider metadata supplies a total.", "Only the first 3 pages of GitHub changed-file metadata are requested.", "No remote CI result is inferred from branch or pull-request metadata.", "This release supports github.com and gitlab.com only; self-hosted GitHub/GitLab instances are not enabled." }
            };
        }
    }

    private async Task<object> ReviewIntegrationPublishAsync(JsonElement args, CancellationToken cancellationToken)
    {
        var reference = ParseRemoteReviewReference(ReadString(args, "url", 2048));
        var expectedHeadSha = ReadString(args, "expected_head_sha", 100);
        if (!System.Text.RegularExpressions.Regex.IsMatch(expectedHeadSha, "^[a-fA-F0-9]{40,64}$"))
            throw new InvalidDataException("The saved review has no usable remote head SHA. Publishing is blocked because the target revision cannot be revalidated.");
        var body = ReadBoundedExactString(args, "body", 60000);
        if (body.Length is < 1 or > 60000) throw new InvalidDataException("A review comment between 1 and 60,000 characters is required.");
        var target = ReviewCredentialTarget(reference.Provider, reference.Host);
        if (!TryReadReviewCredential(target, out var token)) throw new InvalidOperationException($"No {reference.Provider} token is configured for {reference.Host}.");

        // Re-read the remote source revision immediately before any external write.
        JsonDocument currentSource;
        if (reference.Provider == "github")
        {
            var parts = reference.Repository.Split('/');
            var sourceEndpoint = new Uri($"https://api.github.com/repos/{Uri.EscapeDataString(parts[0])}/{Uri.EscapeDataString(parts[1])}/pulls/{reference.Number}");
            var sourceResponse = await SendReviewApiRequestAsync(reference.Provider, sourceEndpoint, token, HttpMethod.Get, null, cancellationToken).ConfigureAwait(false);
            currentSource = sourceResponse.Json;
        }
        else
        {
            var project = Uri.EscapeDataString(reference.Repository);
            var sourceEndpoint = new Uri($"https://gitlab.com/api/v4/projects/{project}/merge_requests/{reference.Number}");
            var sourceResponse = await SendReviewApiRequestAsync(reference.Provider, sourceEndpoint, token, HttpMethod.Get, null, cancellationToken).ConfigureAwait(false);
            currentSource = sourceResponse.Json;
        }
        using (currentSource)
        {
            var actualHeadSha = reference.Provider == "github"
                ? NestedJsonString(currentSource.RootElement, "head", "sha")
                : NestedJsonString(currentSource.RootElement, "diff_refs", "head_sha");
            if (actualHeadSha.Length == 0 || !actualHeadSha.Equals(expectedHeadSha, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("The remote pull/merge request head changed or could not be verified after this review was prepared. No comment was published. Re-fetch and review the current revision first.");
        }

        Uri endpoint;
        object payload;
        if (reference.Provider == "github")
        {
            var parts = reference.Repository.Split('/');
            endpoint = new Uri($"https://api.github.com/repos/{Uri.EscapeDataString(parts[0])}/{Uri.EscapeDataString(parts[1])}/issues/{reference.Number}/comments");
            payload = new { body };
        }
        else
        {
            var project = Uri.EscapeDataString(reference.Repository);
            endpoint = new Uri($"https://gitlab.com/api/v4/projects/{project}/merge_requests/{reference.Number}/notes");
            payload = new { body };
        }
        var response = await SendReviewApiRequestAsync(reference.Provider, endpoint, token, HttpMethod.Post, payload, cancellationToken).ConfigureAwait(false);
        using (response.Json)
        {
            var root = response.Json.RootElement;
            var id = ReadJsonString(root, "id", 80);
            var commentUrl = reference.Provider == "github" ? ReadJsonString(root, "html_url", 2048) : ReadJsonString(root, "web_url", 2048);
            return new { published = true, provider = reference.Provider, host = reference.Host, repository = reference.Repository, number = reference.Number, id, url = commentUrl, message = "The review comment was published." };
        }
    }
}
