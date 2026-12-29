#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MONITOR_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_DIR="$MONITOR_DIR/dist/Hazel-Monitor.app"
CONFIG="release"

swift build -c "$CONFIG" --package-path "$MONITOR_DIR"
BIN_DIR="$(swift build -c "$CONFIG" --package-path "$MONITOR_DIR" --show-bin-path)"

rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"
cp "$BIN_DIR/HazelMonitor" "$APP_DIR/Contents/MacOS/HazelMonitor"
cp "$MONITOR_DIR/Resources/Info.plist" "$APP_DIR/Contents/Info.plist"
cp "$MONITOR_DIR/Resources/AppIcon.icns" "$APP_DIR/Contents/Resources/AppIcon.icns"
cp "$MONITOR_DIR/Resources/MenuBarIcon.png" "$APP_DIR/Contents/Resources/MenuBarIcon.png"
codesign --force --deep --sign - "$APP_DIR"

echo "Built $APP_DIR"
