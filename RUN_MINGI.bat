@echo off
setlocal EnableExtensions

rem Msingi Accounting v0.14.6 - run the development version on Windows.
set "PROJECT_DIR=%~dp0Msingi_Accounting"

title Msingi Accounting - Development Launcher

echo.
echo ================================================
echo   MSINGI ACCOUNTING v0.14.6 - DEV LAUNCHER
echo ================================================
echo.

if not exist "%PROJECT_DIR%\package.json" (
  echo ERROR: Msingi_Accounting source folder was not found.
  echo Extract the complete ZIP and keep this BAT beside the Msingi_Accounting folder.
  pause
  exit /b 1
)
where node >nul 2>nul || goto :missing_node
where npm >nul 2>nul || goto :missing_node
where cargo >nul 2>nul || goto :missing_rust
where rustc >nul 2>nul || goto :missing_rust

for /f "tokens=1 delims=." %%V in ('node -p "process.versions.node.split('.')[0]"') do set "NODE_MAJOR=%%V"
if %NODE_MAJOR% LSS 20 (
  echo ERROR: Node.js 20 or newer is required.
  node --version
  pause
  exit /b 1
)

node -e "process.exit(process.argv[1].length>80?1:0)" "%PROJECT_DIR%" 2>nul
if errorlevel 1 (
  echo.
  echo WARNING: this folder path is long. Windows can fail on very long paths while Rust builds.
  echo Move the whole folder to a short path such as C:\Msingi and run this again.
  echo Continuing in 8 seconds. Press Ctrl+C to stop.
  timeout /t 8 >nul
)

cd /d "%PROJECT_DIR%" || exit /b 1
if not exist node_modules\ (
  echo Installing project dependencies for the first run...
  if exist package-lock.json (
    call npm ci --no-audit --no-fund
  ) else (
    call npm install --no-audit --no-fund
  )
  if errorlevel 1 goto :failed
)

echo Starting Msingi Accounting in development mode...
echo Keep this window open while using the development version.
echo Close the Msingi window, then press any key here to finish.
echo.
call npm run tauri -- dev
if errorlevel 1 goto :failed
exit /b 0

:missing_node
echo ERROR: Node.js 20 or newer and npm are required.
echo Install from https://nodejs.org/ and reopen this window.
pause
exit /b 1

:missing_rust
echo ERROR: Rust stable and Cargo are required.
echo Install from https://rustup.rs/ and reopen this window.
pause
exit /b 1

:failed
echo.
echo Msingi could not start. Check the error messages above.
pause
exit /b 1
