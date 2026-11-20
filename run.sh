#!/usr/bin/env bash
# Install (or update) the Claude Hub desktop app on this system, then open it.
#   ./run.sh            install/update the app if needed and open it
#   ./run.sh --browser  old behaviour: run the server and open it in a browser window
set -euo pipefail
cd "$(dirname "$0")"

if [ "${1:-}" = "--browser" ]; then
  PORT="${PORT:-4777}"
  URL="http://localhost:$PORT"
  if ! curl -s -o /dev/null "$URL"; then
    nohup node server.js > /tmp/claude-hub.log 2>&1 &
    for _ in $(seq 1 30); do curl -s -o /dev/null "$URL" && break; sleep 0.2; done
  fi
  for b in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge brave-browser; do
    if command -v "$b" >/dev/null; then exec "$b" --app="$URL" >/dev/null 2>&1; fi
  done
  exec xdg-open "$URL"
fi

# Everything else (checks, dependencies, build, install, test launch, open) is the installer's job.
exec bash ./install.sh --source . "$@"
