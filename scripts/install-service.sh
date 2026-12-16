#!/usr/bin/env bash
# Installs a per-user launchd agent that starts the dashboard at login and restarts it if it exits.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.example.college-dashboard"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
BUN="$(command -v bun)"
mkdir -p "$ROOT/data/logs" "$HOME/Library/LaunchAgents"

echo "Building UI…"
(cd "$ROOT" && "$BUN" run build >/dev/null)

cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$BUN</string><string>server/index.ts</string></array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$ROOT/data/logs/server.log</string>
  <key>StandardErrorPath</key><string>$ROOT/data/logs/server.err.log</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$(dirname "$BUN"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string></dict>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed. Dashboard: http://localhost:4321  (logs: data/logs/)"
echo "In Chrome: ⋮ → Cast, save and share → Install page as app"
