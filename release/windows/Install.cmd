@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
set "SOURCE_ROOT=%CD%"
set "SOURCE_HASH=__HASH__"
call "%~dp0Tools.cmd" || goto failed
node windows.cjs install
if errorlevel 1 goto failed
pause
exit /b 0
:failed
echo Installation stopped. See READ-ME.txt.
pause
exit /b 1
