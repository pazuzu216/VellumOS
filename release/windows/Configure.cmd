@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
call "%~dp0Tools.cmd" || goto failed
node VellumOS\scripts\setup-tsim.cjs --menu=yes
if errorlevel 1 goto failed
pause
exit /b 0
:failed
pause
exit /b 1
