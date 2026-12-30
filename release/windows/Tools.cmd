@echo off
if exist "%~dp0tools\node\node.exe" set "PATH=%~dp0tools\node;%PATH%"
if exist "%~dp0tools\npm\node_modules\.bin\npm.cmd" set "PATH=%~dp0tools\npm\node_modules\.bin;%PATH%"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Required: Node.js 22 x64 and npm 10.8.1. See READ-ME.txt.
  exit /b 1
)
node "%~dp0windows.cjs" check
exit /b %errorlevel%
