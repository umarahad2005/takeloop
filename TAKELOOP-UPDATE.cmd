@echo off
setlocal
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 22 or newer is required. Install Node.js, then run this file again.
  pause
  exit /b 1
)
rem TakeLoop self-update for a git clone: fetches the latest TakeLoop and updates this folder in place.
node "%~dp0scripts\install.mjs" self-update %*
set "TAKELOOP_EXIT=%ERRORLEVEL%"
echo.
pause
exit /b %TAKELOOP_EXIT%
