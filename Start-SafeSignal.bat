@echo off
cd /d "%~dp0"
echo.
echo ============================================
echo   SafeSignal Prototype - Test ^& Launch
echo ============================================
echo.

where node >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
  echo Node.js was not found in PATH.
  echo Please finish the Node.js installer, then double-click this file again.
  pause
  exit /b 1
)

echo [1/3] Running automated tests...
call npm test
if %ERRORLEVEL% NEQ 0 (
  echo.
  echo Tests failed! See output above.
  pause
  exit /b 1
)

echo.
echo [2/3] Launching SafeSignal server and opening http://localhost:3000 ...
start "" /min cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:3000"

echo [3/3] Server running below (keep this window open while testing):
node server.js
pause
