@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0VellumOS" || goto missing
if not exist "packages\server\config.json" goto missing
if not exist "node_modules\ts-node" goto missing
if not exist "packages\server\dist\packages\server\src\index.js" goto missing
call "%~dp0Tools.cmd"
if errorlevel 1 goto failed
node scripts\windows-run.cjs
if errorlevel 1 goto failed
exit /b 0

:missing
echo No completed installation found. Run Install.cmd first.
:failed
pause
exit /b 1
