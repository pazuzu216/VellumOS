@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
call "%~dp0Tools.cmd" || exit /b 1
if not exist "VellumOS\packages\server\config.json" exit /b 1
echo Stop the server. Only migrate a separate copy with private data directories.
echo Provide a new backup directory outside the installation on the command line.
if "%~1"=="" exit /b 1
node VellumOS\scripts\setup-tsim.cjs "--migrate-to=%~f1"
exit /b %errorlevel%
