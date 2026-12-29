# Run offline checks from a source checkout after the setup in CONTRIBUTING.md.
#   tools\verify.ps1                              everything, several parts at a time
#   tools\verify.ps1 -Suite browser -Jobs 1       one kind of check, one part after another
#   tools\verify.ps1 -Only search,now             just these browser suites
# Every part has its own browser and its own scratch profile, so they can run side by side. All parts run even when one fails.
[CmdletBinding()]
param(
    [ValidateSet("all", "python", "browser", "audit")]
    [string]$Suite = "all",
    [string[]]$Only = @(),
    [ValidateRange(0, 16)]
    [int]$Jobs = 0
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$python = Join-Path $root ".venv\Scripts\python.exe"
# The longest ones first, so none of them is left to run alone at the end.
$browserSuites = @(
    "now", "acoustics", "search", "shell", "panels", "listening", "controls", "discovery",
    "import", "for-you", "integration", "library", "listening-playback"
)
$audits = @(
    @{ Size = "1440x900" }, @{ Size = "320x700"; Guest = "1" },
    @{ Size = "375x812"; Night = "1" }, @{ Size = "1024x650"; Night = "1" }
)
$Only = @($Only | ForEach-Object { $_ -split "," } | Where-Object { $_ })
foreach ($name in $Only) { if ($name -notin $browserSuites) { throw "There is no browser suite called $name." } }
if ($Only) { $Suite = "browser" }
if ($Suite -ne "audit" -and !(Test-Path -LiteralPath $python)) {
    throw "Set up the Python environment as described in CONTRIBUTING.md."
}
if (!$Jobs) {
    # 3D scenes are drawn by the processor here. Each part needs a few threads and up to a gigabyte to keep its timings honest.
    $freeGB = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB
    $Jobs = [int][Math]::Max(1, [Math]::Min(5, [Math]::Min([Math]::Floor([Environment]::ProcessorCount / 4), [Math]::Floor($freeGB - 1))))
}

$waiting = New-Object System.Collections.Queue
if ($Suite -in "all", "browser") {
    foreach ($name in $browserSuites) {
        if ($Only -and $name -notin $Only) { continue }
        $waiting.Enqueue(@{ Name = $name; Program = "node"; Arguments = "tests/ui/$name.cjs"; Set = @{ MORESIC_TEST_SCENES = "1"; MORESIC_TEST_PYTHON = $python } })
    }
}
if ($Suite -in "all", "audit") {
    foreach ($a in $audits) {
        $waiting.Enqueue(@{ Name = "audit $($a.Size)"; Program = "node"; Arguments = "tests/ui/audit.cjs $($a.Size)"; Set = @{ MORESIC_AUDIT_STRICT = "1"; MORESIC_AUDIT_GUEST = $a.Guest; MORESIC_AUDIT_NIGHT = $a.Night } })
    }
}
if ($Suite -in "all", "python") {
    $waiting.Enqueue(@{ Name = "python"; Program = "`"$python`""; Arguments = "-m unittest discover -s tests/python -b"; Set = @{} })
}

# The fixtures select temporary profiles only when MORESIC_HOME is unset.
$environment = @{}
foreach ($key in "MORESIC_HOME", "MORESIC_TEST_SCENES", "MORESIC_TEST_PYTHON", "MORESIC_AUDIT_STRICT", "MORESIC_AUDIT_GUEST", "MORESIC_AUDIT_NIGHT") {
    $environment[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
}
$logs = Join-Path ([IO.Path]::GetTempPath()) ("moresic-verify-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $logs | Out-Null
$running = New-Object System.Collections.ArrayList
$failed = @(); $total = $waiting.Count; $clock = [Diagnostics.Stopwatch]::StartNew()
Write-Host "Running $total parts, $Jobs at a time."
try {
    while ($waiting.Count -or $running.Count) {
        while ($waiting.Count -and $running.Count -lt $Jobs) {
            $part = $waiting.Dequeue()
            foreach ($key in $environment.Keys) { [Environment]::SetEnvironmentVariable($key, $part.Set[$key], "Process") }
            $part.Log = Join-Path $logs ($part.Name -replace "\W", "-")
            $part.Since = $clock.Elapsed
            $part.Process = Start-Process $part.Program $part.Arguments -WorkingDirectory $root -NoNewWindow -PassThru -RedirectStandardOutput "$($part.Log).out" -RedirectStandardError "$($part.Log).err"
            $null = $part.Process.Handle   # without this, Windows PowerShell forgets the exit code
            $null = $running.Add($part)
        }
        foreach ($part in @($running)) {
            if (!$part.Process.HasExited) { continue }
            $part.Process.WaitForExit(); $running.Remove($part)
            $good = $part.Process.ExitCode -eq 0
            if (!$good) { $failed += $part.Name }
            Write-Host ("{0}  {1}, {2:n0} s" -f $(if ($good) { "passed" } else { "FAILED" }), $part.Name, ($clock.Elapsed - $part.Since).TotalSeconds)
            foreach ($file in "$($part.Log).out", "$($part.Log).err") {
                Get-Content -LiteralPath $file -Encoding UTF8 | Where-Object { $_ -and (!$good -or $_ -notmatch "^[.s]+$") } | ForEach-Object { Write-Host "        $_" }
            }
        }
        Start-Sleep -Milliseconds 150
    }
} finally {
    foreach ($part in $running) { if (!$part.Process.HasExited) { & taskkill.exe /T /F /PID $part.Process.Id | Out-Null } }   # stopped halfway: take the browsers along
    foreach ($key in $environment.Keys) { [Environment]::SetEnvironmentVariable($key, $environment[$key], "Process") }
    Remove-Item -LiteralPath $logs -Recurse -Force -ErrorAction SilentlyContinue
}
if ($failed) { throw "Failed: $($failed -join ', ')." }
Write-Host ("Moresic checks passed ({0} parts, {1:n0} s)." -f $total, $clock.Elapsed.TotalSeconds)
