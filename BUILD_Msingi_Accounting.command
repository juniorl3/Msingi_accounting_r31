#!/bin/bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR/Msingi_Accounting"
OUTPUT_DIR="$HOME/Desktop/Msingi-Accounting-Installer"
LOG_DIR="$OUTPUT_DIR/logs"
mkdir -p "$OUTPUT_DIR" "$LOG_DIR"
LOG_FILE="$LOG_DIR/build-$(date +%Y%m%d-%H%M%S).log"
exec > >(tee -a "$LOG_FILE") 2>&1

fail() { echo; echo "BUILD STOPPED: $1"; echo "Log: $LOG_FILE"; echo "No macOS security settings were changed."; exit 1; }
trap 'status=$?; if [[ $status -ne 0 ]]; then echo; echo "Build failed (exit $status). See: $LOG_FILE"; fi' EXIT

printf '\n====================================================\n'
printf ' MSINGI ACCOUNTING — UNIVERSAL POS — INTEL MAC BUILDER\n'
printf '====================================================\n\n'

[[ "$(uname -s)" == "Darwin" ]] || fail "This builder must run on macOS."
[[ "$(uname -m)" == "x86_64" ]] || fail "Intel Mac required. Detected: $(uname -m)."
[[ -d "$PROJECT_DIR/src-tauri" && -f "$PROJECT_DIR/package.json" ]] || fail "Application source folder is missing. Extract the complete ZIP again."

xcode-select -p >/dev/null 2>&1 || fail "Apple Command Line Tools missing. Run xcode-select --install, finish installation, then retry."
command -v node >/dev/null 2>&1 || fail "Node.js 20+ for macOS Intel is required: https://nodejs.org/"
command -v npm >/dev/null 2>&1 || fail "npm is missing. Reinstall Node.js LTS for macOS Intel."
command -v rustc >/dev/null 2>&1 || fail "Rust stable is required: https://rustup.rs/"
command -v cargo >/dev/null 2>&1 || fail "Cargo is missing. Restart Terminal after installing Rust."

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
(( NODE_MAJOR >= 20 )) || fail "Node.js 20 or newer required; found $(node -v)."

printf 'Architecture: %s\nNode: %s\nnpm: %s\nRust: %s\n' "$(uname -m)" "$(node -v)" "$(npm -v)" "$(rustc --version)"
printf '\nThis build downloads packages from the npm and Rust registries.\n'
printf 'It does not use sudo, disable Gatekeeper, or modify macOS security settings.\n'
printf 'Review the source and package manifests before continuing.\n\n'
read -r -p 'Type BUILD to continue, or anything else to cancel: ' CONFIRM
[[ "$CONFIRM" == "BUILD" ]] || fail "Cancelled by user."

cd "$PROJECT_DIR"

printf '\n[1/6] Preparing Intel Rust target...\n'
rustup target add x86_64-apple-darwin

printf '\n[2/6] Creating or syncing the npm lockfile (keeps versions already locked; only adds or removes what package.json changed)...\n'
npm install --package-lock-only --ignore-scripts --no-audit --no-fund
[[ -s package-lock.json ]] || fail "npm lockfile was not created."
printf 'npm lockfile SHA-256: '
shasum -a 256 package-lock.json

printf '\n[3/6] Installing exact locked npm dependency versions without running package scripts...\n'
npm ci --ignore-scripts --no-audit --no-fund

printf '\n[4/6] Enabling only the Tauri CLI package setup step...\n'
npm rebuild @tauri-apps/cli --no-audit --no-fund

printf '\n[5/6] Preparing Rust dependency lockfile...\n'
cd "$PROJECT_DIR/src-tauri"
if [[ ! -f Cargo.lock ]]; then
  cargo generate-lockfile
else
  # Sync an older lockfile with Cargo.toml without moving versions that are already locked (v0.14.6 swapped the SQL plugin for rusqlite).
  cargo metadata --format-version 1 > /dev/null
fi
[[ -s Cargo.lock ]] || fail "Cargo.lock was not created."
printf 'Cargo lockfile SHA-256: '
shasum -a 256 Cargo.lock
cargo fetch --locked --target x86_64-apple-darwin
cd "$PROJECT_DIR"

printf '\n[6/6] Building Intel macOS app and DMG...\n'
npm run tauri build -- --target x86_64-apple-darwin
printf '\nKEEP these two files with the source, they pin every dependency version: package-lock.json and src-tauri/Cargo.lock\n'

DMG_DIR="$PROJECT_DIR/src-tauri/target/x86_64-apple-darwin/release/bundle/dmg"
DMG_FILE="$(find "$DMG_DIR" -maxdepth 1 -type f -name '*.dmg' -print -quit 2>/dev/null || true)"
[[ -n "$DMG_FILE" && -s "$DMG_FILE" ]] || fail "Build completed without a DMG at the expected location."

APP_VERSION="$(node -p "require('./package.json').version")"
DEST="$OUTPUT_DIR/Msingi-Accounting-v${APP_VERSION}-Intel-Mac.dmg"
mkdir -p "$OUTPUT_DIR"
cp "$DMG_FILE" "$DEST"
shasum -a 256 "$DEST" | tee "$DEST.sha256"

printf '\n====================================================\n'
printf ' BUILD COMPLETE\n'
printf ' Installer: %s\n' "$DEST"
printf ' SHA-256:   %s.sha256\n' "$DEST"
printf ' Log:       %s\n' "$LOG_FILE"
printf '====================================================\n'
printf '\nOpen the DMG and drag Msingi Accounting to Applications.\n'
printf 'The app uses local SQLite storage. This prototype still has limited accounting features.\n'
printf 'The first build requires internet; normal core data entry is intended to work offline.\n\n'
open "$OUTPUT_DIR"
