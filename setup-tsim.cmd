@echo off
setlocal

set "REPO=%~dp0"
if "%REPO:~-1%"=="\" set "REPO=%REPO:~0,-1%"

where node.exe >nul 2>nul
if errorlevel 1 (
  echo ERROR: node.exe was not found in PATH.
  pause
  exit /b 1
)

node "%REPO%\scripts\setup-tsim.cjs" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" pause
exit /b %EXIT_CODE%
