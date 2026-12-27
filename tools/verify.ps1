# Run offline checks from a source checkout after the setup in CONTRIBUTING.md.
[CmdletBinding()]
param(
    [ValidateSet("all", "python", "browser", "audit")]
    [string]$Suite = "all"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$python = Join-Path $root ".venv\Scripts\python.exe"
$browserSuites = @(
    "shell", "library", "search", "discovery", "for-you", "import",
    "listening", "listening-playback", "panels", "now", "acoustics", "integration"
)
function Invoke-MoresicCheck {
    param([string]$Program, [string[]]$Arguments)
    Write-Host "Running $Program $Arguments"
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Check failed with exit code $LASTEXITCODE for $Program $Arguments" }
}

# The fixtures select temporary profiles only when MORESIC_HOME is unset.
$environment = @{}
foreach ($key in "MORESIC_HOME", "MORESIC_TEST_SCENES", "MORESIC_TEST_PYTHON", "MORESIC_AUDIT_STRICT", "MORESIC_AUDIT_GUEST", "MORESIC_AUDIT_NIGHT") {
    $environment[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
}
Push-Location -LiteralPath $root
try {
    foreach ($key in $environment.Keys) { [Environment]::SetEnvironmentVariable($key, $null, "Process") }
    if ($Suite -ne "audit" -and !(Test-Path -LiteralPath $python)) {
        throw "Set up the Python environment as described in CONTRIBUTING.md."
    }
    if ($Suite -in "all", "python") {
        Invoke-MoresicCheck $python @("-m", "unittest", "discover", "-s", "tests/python", "-b")
    }
    if ($Suite -in "all", "browser") {
        $env:MORESIC_TEST_SCENES = "1"
        $env:MORESIC_TEST_PYTHON = $python
        foreach ($name in $browserSuites) {
            Invoke-MoresicCheck "node" @("tests/ui/$name.cjs")
        }
    }
    if ($Suite -in "all", "audit") {
        $env:MORESIC_AUDIT_STRICT = "1"
        foreach ($size in "1440x900", "320x700", "375x812", "1024x650") {
            [Environment]::SetEnvironmentVariable("MORESIC_AUDIT_GUEST", $null, "Process")
            [Environment]::SetEnvironmentVariable("MORESIC_AUDIT_NIGHT", $null, "Process")
            if ($size -eq "320x700") { $env:MORESIC_AUDIT_GUEST = "1" }
            if ($size -in "375x812", "1024x650") { $env:MORESIC_AUDIT_NIGHT = "1" }
            Invoke-MoresicCheck "node" @("tests/ui/audit.cjs", $size)
        }
    }
    Write-Host "Moresic checks passed ($Suite)."
} finally {
    foreach ($key in $environment.Keys) { [Environment]::SetEnvironmentVariable($key, $environment[$key], "Process") }
    Pop-Location
}
