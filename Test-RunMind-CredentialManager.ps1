[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:OS -ne 'Windows_NT') { throw 'Windows Credential Manager smoke test can run only on Windows.' }

if (-not ('RunMindCredentialSmoke' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class RunMindCredentialSmoke
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct CREDENTIAL
    {
        public UInt32 Flags;
        public UInt32 Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public UInt32 CredentialBlobSize;
        public IntPtr CredentialBlob;
        public UInt32 Persist;
        public UInt32 AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWrite(ref CREDENTIAL credential, UInt32 flags);
    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, UInt32 type, UInt32 flags, out IntPtr credential);
    [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDelete(string target, UInt32 type, UInt32 flags);
    [DllImport("advapi32.dll", EntryPoint = "CredFree")]
    private static extern void CredFree(IntPtr buffer);

    public static bool RoundTrip(string target, string value, out string readValue, out string error)
    {
        readValue = null;
        error = null;
        byte[] bytes = Encoding.Unicode.GetBytes(value);
        IntPtr blob = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, blob, bytes.Length);
            CREDENTIAL credential = new CREDENTIAL {
                Type = 1,
                TargetName = target,
                CredentialBlobSize = (UInt32)bytes.Length,
                CredentialBlob = blob,
                Persist = 2,
                UserName = Environment.UserName
            };
            if (!CredWrite(ref credential, 0)) { error = "CredWriteW failed: " + Marshal.GetLastWin32Error(); return false; }
            IntPtr result;
            if (!CredRead(target, 1, 0, out result)) { error = "CredReadW failed: " + Marshal.GetLastWin32Error(); return false; }
            try
            {
                CREDENTIAL read = Marshal.PtrToStructure<CREDENTIAL>(result);
                byte[] readBytes = new byte[checked((int)read.CredentialBlobSize)];
                if (readBytes.Length > 0) Marshal.Copy(read.CredentialBlob, readBytes, 0, readBytes.Length);
                readValue = Encoding.Unicode.GetString(readBytes);
            }
            finally { CredFree(result); }
            return readValue == value;
        }
        finally
        {
            Array.Clear(bytes, 0, bytes.Length);
            Marshal.FreeHGlobal(blob);
            CredDelete(target, 1, 0);
        }
    }
}
'@
}

$target = 'RunMind-Tooling-Certification-' + [Guid]::NewGuid().ToString('N')
$value = [Guid]::NewGuid().ToString('N') + '-' + [Guid]::NewGuid().ToString('N')
$readBack = $null
$errorMessage = $null
$passed = [RunMindCredentialSmoke]::RoundTrip($target, $value, [ref]$readBack, [ref]$errorMessage)
if (-not $passed) { throw "Credential Manager round-trip failed. $errorMessage" }
if ($readBack -ne $value) { throw 'Credential Manager returned a value different from the temporary canary.' }
[pscustomobject]@{ test = 'Windows Credential Manager generic credential write/read/delete'; result = 'passed'; target = $target; valuePrinted = $false } | ConvertTo-Json -Depth 4
