@echo off
setlocal EnableExtensions

rem Msingi Accounting v0.14.6 - Windows installer builder
rem Run from the extracted source ZIP on Windows 10/11 (64-bit).

set "SCRIPT_DIR=%~dp0"
set "PROJECT_DIR=%SCRIPT_DIR%Msingi_Accounting"
set "LOG_DIR=%SCRIPT_DIR%build-logs"
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%"
rem Only the time stamp is cleaned. Cleaning the whole path would break folders whose names contain a space (for example a Windows user called THE WORKSHOP).
set "STAMP=%DATE:/=-%-%TIME::=-%"
set "STAMP=%STAMP: =0%"
set "LOG_FILE=%LOG_DIR%\windows-build-%STAMP%.log"

 title Msingi Accounting - Windows Builder
 echo.
 echo ====================================================
 echo   MSINGI ACCOUNTING v0.14.6 - WINDOWS BUILDER
 echo ====================================================
 echo.

if not exist "%PROJECT_DIR%\package.json" (
  echo ERROR: Msingi_Accounting source folder was not found.
  echo Extract the complete ZIP and keep this BAT beside the Msingi_Accounting folder.
  pause
  exit /b 1
)

where node >nul 2>nul || goto :missing_node
where npm >nul 2>nul || goto :missing_node
where rustc >nul 2>nul || goto :missing_rust
where cargo >nul 2>nul || goto :missing_rust

for /f "tokens=1 delims=." %%V in ('node -p "process.versions.node.split('.')[0]"') do set "NODE_MAJOR=%%V"
if %NODE_MAJOR% LSS 20 (
  echo ERROR: Node.js 20 or newer is required. Found:
  node --version
  pause
  exit /b 1
)

rem Load the Visual Studio C++ x64 build environment when available.
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
if exist "%VSWHERE%" (
  for /f "usebackq delims=" %%I in (`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VS_PATH=%%I"
  if defined VS_PATH if exist "%VS_PATH%\Common7\Tools\VsDevCmd.bat" (
    call "%VS_PATH%\Common7\Tools\VsDevCmd.bat" -arch=x64 -host_arch=x64 >nul
  )
)
where cl >nul 2>nul || goto :missing_cpp

node -e "process.exit(process.argv[1].length>80?1:0)" "%PROJECT_DIR%" 2>nul
if errorlevel 1 (
  echo.
  echo WARNING: this folder path is long. Windows can fail on very long paths while Rust builds.
  echo Move the whole folder to a short path such as C:\Msingi and run this again.
  echo Continuing in 8 seconds. Press Ctrl+C to stop.
  timeout /t 8 >nul
)

cd /d "%PROJECT_DIR%" || exit /b 1
(
  echo Msingi Accounting v0.14.6 Windows build
  echo Started: %DATE% %TIME%
  echo Node: 
  node --version
  echo npm:
  npm --version
  echo Rust:
  rustc --version
  echo.
) > "%LOG_FILE%" 2>&1

 echo Detected Node.js, npm, Rust and Microsoft C++ Build Tools.
 echo.
 echo This build downloads npm and Rust dependencies and requires internet access.
 echo It does not change Windows security settings.
 echo.
 set /p "CONFIRM=Type BUILD to create the Windows installer, or press Enter to cancel: "
 if /I not "%CONFIRM%"=="BUILD" (
   echo Build cancelled.
   exit /b 0
 )

 echo.
 echo [1/4] Preparing Rust Windows target...
 rustup target add x86_64-pc-windows-msvc >> "%LOG_FILE%" 2>&1
 if errorlevel 1 goto :build_failed

 echo [2/4] Installing project dependencies...
 echo       Creating or syncing package-lock.json so every build uses the same dependency versions. Keep this file.
 call npm install --package-lock-only --ignore-scripts --no-audit --no-fund >> "%LOG_FILE%" 2>&1
 if errorlevel 1 goto :build_failed
 call npm ci --no-audit --no-fund >> "%LOG_FILE%" 2>&1
 if errorlevel 1 goto :build_failed

 set "SIGN_ARGS="
 set "SIGN_CONF=%PROJECT_DIR%\src-tauri\tauri.sign.conf.json"
 if exist "%SIGN_CONF%" del "%SIGN_CONF%"
 set "SIGN_STATE=UNSIGNED"
 for /f "delims=" %%S in ('node scripts\make-sign-config.mjs "%SIGN_CONF%" 2^>^&1') do set "SIGN_STATE=%%S"
 if /I "%SIGN_STATE%"=="SIGNED" set "SIGN_ARGS=--config "%SIGN_CONF%""
 if /I not "%SIGN_STATE%"=="SIGNED" if /I not "%SIGN_STATE%"=="UNSIGNED" (
   echo ERROR: %SIGN_STATE%
   pause
   exit /b 1
 )
 if /I "%SIGN_STATE%"=="SIGNED" (echo       Code signing is ON for this build.) else (echo       Code signing is OFF: no MSINGI_SIGN_THUMBPRINT or MSINGI_SIGN_COMMAND is set.)

 if exist src-tauri\Cargo.lock (
   rem Sync an older lockfile with Cargo.toml without moving versions that are already locked.
   cargo metadata --format-version 1 >> "%LOG_FILE%" 2>&1
   if errorlevel 1 goto :build_failed
 )

 echo [3/4] Building frontend and Windows application...
 call npm run tauri -- build --target x86_64-pc-windows-msvc %SIGN_ARGS% >> "%LOG_FILE%" 2>&1
 if errorlevel 1 goto :build_failed
 if exist "%SIGN_CONF%" del "%SIGN_CONF%"

 echo [4/4] Checking installer output...
 set "BUNDLE_DIR=%PROJECT_DIR%\src-tauri\target\x86_64-pc-windows-msvc\release\bundle"
 if not exist "%BUNDLE_DIR%" goto :no_installer
 dir /s /b "%BUNDLE_DIR%\*-setup.exe" "%BUNDLE_DIR%\*.msi" > "%LOG_DIR%\installer-files.txt" 2>nul
 for %%F in ("%BUNDLE_DIR%\nsis\*-setup.exe" "%BUNDLE_DIR%\msi\*.msi") do if exist "%%~fF" echo %%~fF
 if not exist "%BUNDLE_DIR%\nsis\*-setup.exe" if not exist "%BUNDLE_DIR%\msi\*.msi" goto :no_installer

 set "REQ="
 if /I "%SIGN_STATE%"=="SIGNED" set "REQ=-RequireSigned"
 powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-installer.ps1 -Bundle "%BUNDLE_DIR%" -Out "%LOG_DIR%\installer-report.txt" %REQ% >> "%LOG_FILE%" 2>&1
 if errorlevel 1 goto :sign_failed

 echo.
 echo ====================================================
 echo   BUILD COMPLETED
 echo ====================================================
 echo Installer files are in:
 echo %BUNDLE_DIR%
 echo.
 echo Build log: %LOG_FILE%
 echo Review the log if you encounter a problem.
 if /I "%SIGN_STATE%"=="SIGNED" (echo The installer was signed and the signature was checked.) else (echo The installer is NOT code-signed; Windows SmartScreen will warn. See WINDOWS_INSTALLER_AND_SIGNING.md.)
 echo Installer checksums and signature status: %LOG_DIR%\installer-report.txt
 echo Back up your existing Msingi database before installing an update.
 echo KEEP package-lock.json and src-tauri\Cargo.lock with the source: they pin every dependency version.
 echo.
 explorer "%BUNDLE_DIR%"
 pause
 exit /b 0

:missing_node
 echo ERROR: Node.js 20 or newer and npm are required.
 echo Install the LTS version from https://nodejs.org/ and reopen this window.
 pause
 exit /b 1

:missing_rust
 echo ERROR: Rust stable and Cargo are required.
 echo Install from https://rustup.rs/ and reopen this window.
 pause
 exit /b 1

:missing_cpp
 echo ERROR: Microsoft C++ Build Tools were not detected.
 echo Install Visual Studio Build Tools with the "Desktop development with C++" workload.
 echo Then run this file again.
 pause
 exit /b 1

:no_installer
 echo ERROR: Build finished but no .exe or .msi installer was found.
 echo Check the build log: %LOG_FILE%
 pause
 exit /b 1

:sign_failed
 echo.
 echo The installer was built but its signature check FAILED. Do not distribute it.
 echo See %LOG_DIR%\installer-report.txt and %LOG_FILE%
 pause
 exit /b 1

:build_failed
 echo.
 echo BUILD FAILED. Review the log:
 echo %LOG_FILE%
 echo.
 pause
 exit /b 1
