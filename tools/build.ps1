# Builds dist\Moresic-Setup-<version>.exe. Needs Python, but only for building: the result needs nothing.
#   powershell -ExecutionPolicy Bypass -File tools\build.ps1                everything
#   powershell -ExecutionPolicy Bypass -File tools\build.ps1 -Only brain    one step: brain (the Python part), shell (Moresic.exe), setup (the installer)
#   powershell -ExecutionPolicy Bypass -File tools\build.ps1 -Only test     build\test\Moresic.exe: always silent, and takes test scripts (shell\Test.cs)
param([ValidateSet("all", "brain", "shell", "setup", "test")][string]$Only = "all")
$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue"
$root = Split-Path $PSScriptRoot; $version = "5.0.0"; $get = "$root\build\tools"
Push-Location $root

# Build tools come from their makers' own servers, in fixed versions, and stay in build\tools.
function Get-Part($name, $url, $probe) {
  if (Test-Path "$get\$probe") { return }
  New-Item -ItemType Directory -Force $get | Out-Null
  Invoke-WebRequest $url -OutFile "$get\$name.zip" -UseBasicParsing
  Expand-Archive "$get\$name.zip" "$get\$name" -Force; Remove-Item "$get\$name.zip"
}
function Build-Shell($to, $flags) {
  Get-Part "compiler" "https://api.nuget.org/v3-flatcontainer/microsoft.net.compilers.toolset/5.13.0/microsoft.net.compilers.toolset.5.13.0.nupkg" "compiler\tasks\net472\csc.exe"
  Get-Part "webview2" "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4443.33/microsoft.web.webview2.1.0.4443.33.nupkg" "webview2\lib\net462\Microsoft.Web.WebView2.Core.dll"
  New-Item -ItemType Directory -Force $to | Out-Null
  Copy-Item "$get\webview2\lib\net462\Microsoft.Web.WebView2.Core.dll", "$get\webview2\runtimes\win-x64\native\WebView2Loader.dll" $to
  $net = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
  $refs = "mscorlib", "System", "System.Core", "System.Drawing", "System.Windows.Forms", "System.Web.Extensions", "System.Net.Http" | ForEach-Object { "/r:$net\$_.dll" }
  $icons = Get-ChildItem shell\icons\icon.ico, shell\icons\play.png, shell\icons\pause.png, shell\icons\next.png, shell\icons\prev.png | ForEach-Object { "/resource:$($_.FullName),$($_.Name)" }
  & "$get\compiler\tasks\net472\csc.exe" /nologo /noconfig /nostdlib /langversion:latest /target:winexe /platform:x64 /optimize+ /warn:3 $flags "/out:$to\Moresic.exe" /win32icon:shell\icons\icon.ico /win32manifest:shell\app.manifest $refs "/r:$to\Microsoft.Web.WebView2.Core.dll" $icons (Get-ChildItem shell\*.cs).FullName
  if ($LASTEXITCODE) { throw "Moresic.exe could not be built." }
}

try {
  if ($Only -in "all", "brain") {
    $py = "$root\.venv\Scripts\python.exe"
    if (-not (Test-Path $py)) { py -3 -m venv .venv; if ($LASTEXITCODE) { throw "Python could not make its folder." } }
    & $py -m pip install --quiet --disable-pip-version-check -r requirements.txt "pyinstaller>=6.22" tzdata
    if ($LASTEXITCODE) { throw "The Python packages could not be installed." }
    # A console program, because the app talks to it through stdin and stdout. The app starts it without a window.
    & $py -m PyInstaller app.py --name moresic-brain --onedir --console --noconfirm --log-level WARN `
      --distpath build --workpath build\work --specpath build\work --icon "$root\shell\icons\icon.ico" --add-data "$root\static;static" `
      --collect-data ytmusicapi --copy-metadata ytmusicapi --exclude-module numpy --exclude-module PIL --exclude-module tkinter
    if ($LASTEXITCODE) { throw "The Python part could not be built." }
  }
  if ($Only -in "all", "shell") { Build-Shell "build\app" @() }
  if ($Only -eq "test") { Build-Shell "build\test" "/define:TEST" }
  if ($Only -in "all", "setup") {
    if (-not (Test-Path "build\moresic-brain\moresic-brain.exe")) { throw "Build the Python part first." }
    $nsis = @("$get\nsis\makensis.exe", "$get\nsis\nsis-3.11\makensis.exe") + (Get-ChildItem "$env:LOCALAPPDATA\electron-builder\Cache" -Recurse -Filter makensis.exe -ErrorAction SilentlyContinue | ForEach-Object FullName) | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $nsis) { Get-Part "nsis" "https://downloads.sourceforge.net/project/nsis/NSIS%203/3.11/nsis-3.11.zip" "nsis\nsis-3.11\makensis.exe"; $nsis = "$get\nsis\nsis-3.11\makensis.exe" }
    New-Item -ItemType Directory -Force dist | Out-Null
    & $nsis /V2 "/DVERSION=$version" "/DROOT=$root" tools\setup.nsi
    if ($LASTEXITCODE) { throw "The installer could not be built." }
    Get-Item "dist\Moresic-Setup-$version.exe" | ForEach-Object { "{0}  {1:n0} MB" -f $_.FullName, ($_.Length / 1MB) }
  }
} finally { Pop-Location }
