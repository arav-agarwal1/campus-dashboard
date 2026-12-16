#!/usr/bin/env bash
set -euo pipefail
LABEL="com.example.college-dashboard"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "Removed the always-on service. Your data in data/ is untouched."
