@echo off
rem Double-click to start Moresic. This opens the installed app, or its installer if it is not installed yet.
rem Without either, it runs from the source in the browser: the first start sets up a Python folder (.venv) and takes a minute.
setlocal
cd /d "%~dp0"
if /i "%~1"=="--source" goto source
if exist "%LOCALAPPDATA%\Programs\Moresic\Moresic.exe" (start "" "%LOCALAPPDATA%\Programs\Moresic\Moresic.exe" & exit /b)
if exist "dist\Moresic-Setup-5.0.0.exe" (start "" "dist\Moresic-Setup-5.0.0.exe" & exit /b)
:source
title Moresic

set "PY="
where py >nul 2>nul && set "PY=py -3"
if not defined PY where python >nul 2>nul && set "PY=python"

if not exist ".venv\Scripts\python.exe" (
  if not defined PY (
    echo Moresic needs Python. Install it from https://www.python.org/downloads/ and start Moresic again.
    start "" "https://www.python.org/downloads/"
    pause
    exit /b 1
  )
  echo Setting up Moresic for the first time. This takes about a minute.
  %PY% -m venv .venv || goto :failed
)

fc /b requirements.txt ".venv\installed.txt" >nul 2>nul
if errorlevel 1 (
  echo Installing what Moresic needs.
  ".venv\Scripts\python.exe" -m pip install --quiet --disable-pip-version-check -r requirements.txt || goto :failed
  copy /y requirements.txt ".venv\installed.txt" >nul
)

".venv\Scripts\python.exe" app.py
if errorlevel 1 pause
exit /b

:failed
echo.
echo Setup did not finish. Check your internet connection and start Moresic again.
pause
exit /b 1
