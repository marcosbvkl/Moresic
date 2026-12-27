; The installer: one click, for this user only, no administrator rights. Built by tools\build.ps1.
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"

!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Moresic"
Name "Moresic"
OutFile "${ROOT}\dist\Moresic-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\Moresic"
InstallDirRegKey HKCU "${KEY}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ManifestDPIAware true
BrandingText "Moresic ${VERSION}"
AutoCloseWindow true
ShowInstDetails nevershow
ShowUninstDetails nevershow

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Moresic"
VIAddVersionKey "FileDescription" "Moresic setup"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Moresic"

!define MUI_ICON "${ROOT}\shell\icons\icon.ico"
!define MUI_UNICON "${ROOT}\shell\icons\icon.ico"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${If} ${RunningX64}
  ${Else}
    MessageBox MB_ICONSTOP "Moresic needs a 64-bit Windows."
    Abort
  ${EndIf}
FunctionEnd

Section "Moresic"
  ; an open copy is asked to close, which also saves what was playing
  IfFileExists "$INSTDIR\Moresic.exe" 0 +2
    ExecWait '"$INSTDIR\Moresic.exe" --quit'
  RMDir /r "$INSTDIR\brain"
  SetOutPath "$INSTDIR"
  File "${ROOT}\build\app\Moresic.exe"
  File "${ROOT}\build\app\Microsoft.Web.WebView2.Core.dll"
  File "${ROOT}\build\app\WebView2Loader.dll"
  SetOutPath "$INSTDIR\brain"
  File /r "${ROOT}\build\moresic-brain\*.*"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/BARE" $1     ; for trying the installer without touching the desktop or the list of programs
  IfErrors 0 done
  CreateShortCut "$SMPROGRAMS\Moresic.lnk" "$INSTDIR\Moresic.exe"
  CreateShortCut "$DESKTOP\Moresic.lnk" "$INSTDIR\Moresic.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "Moresic"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Moresic.exe"
  WriteRegStr HKCU "${KEY}" "Publisher" "Moresic"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $2 $3 $4
  WriteRegDWORD HKCU "${KEY}" "EstimatedSize" $2
  IfSilent done
  Exec '"$INSTDIR\Moresic.exe"'
  done:
SectionEnd

; Settings, history and the sign-in stay in %APPDATA%\Moresic, so installing again finds everything as it was.
Section "Uninstall"
  ExecWait '"$INSTDIR\Moresic.exe" --quit'
  RMDir /r "$INSTDIR\brain"
  Delete "$INSTDIR\Moresic.exe"
  Delete "$INSTDIR\Microsoft.Web.WebView2.Core.dll"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  StrCmp $0 "$INSTDIR" 0 +5
    Delete "$SMPROGRAMS\Moresic.lnk"
    Delete "$DESKTOP\Moresic.lnk"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Moresic"
    DeleteRegKey HKCU "${KEY}"
SectionEnd
