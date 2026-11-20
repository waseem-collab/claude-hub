#!/usr/bin/env bash
# Claude Hub installer. Checks this computer, installs whatever is missing, builds the desktop app,
# adds it to the app launcher, test-launches it, and opens it.
#
#   curl -fsSL https://raw.githubusercontent.com/waseem-collab/claude-hub/main/install.sh | bash
#   ./install.sh                 (from a checkout; ./run.sh calls this)
#
# Options:
#   --yes        don't ask before installing system packages or Claude Code
#   --no-open    don't open the app at the end
#   --force      rebuild even if nothing changed
#   --source D   build from folder D instead of downloading
set -euo pipefail

REPO="waseem-collab/claude-hub"
BRANCH="main"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}/claude-hub"
APP_DIR="$HOME/.local/opt/claude-hub"
APP="$APP_DIR/claude-hub"
LOG="$DATA/install.log"
NODE_MIN=18
NEED_MB=1500

YES=0; OPEN=1; FORCE=0; SRC=""
while [ $# -gt 0 ]; do
  case "$1" in
    --yes|-y) YES=1 ;;
    --no-open) OPEN=0 ;;
    --open) OPEN=1 ;;
    --force) FORCE=1 ;;
    --source) SRC="$2"; shift ;;
    *) echo "Unknown option: $1"; exit 2 ;;
  esac
  shift
done

mkdir -p "$DATA"
: > "$LOG"

# ------------------------------------------------------------------ output helpers

if [ -t 1 ]; then B=$'\e[1m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; D=$'\e[2m'; N=$'\e[0m'; else B=; G=; Y=; R=; D=; N=; fi
step() { printf '\n%s%s%s\n' "$B" "$*" "$N"; }
ok()   { printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*"; }
info() { printf '  %s→%s %s\n' "$D" "$N" "$*"; }
die()  { printf '\n%s✗ %s%s\n' "$R" "$*" "$N" >&2; [ -s "$LOG" ] && printf '%sLast lines of %s:%s\n' "$D" "$LOG" "$N" >&2 && tail -15 "$LOG" >&2; exit 1; }

# Ask a yes/no question on the terminal (works under `curl | bash`). Default yes.
TTY=""
if [ -r /dev/tty ] && { : < /dev/tty; } 2>/dev/null; then TTY=/dev/tty; fi
ask() {
  [ "$YES" = 1 ] && return 0
  [ -z "$TTY" ] && return 1
  local reply
  printf '  %s?%s %s [Y/n] ' "$Y" "$N" "$1" > "$TTY"
  read -r reply < "$TTY" || return 1
  case "$reply" in [nN]*) return 1 ;; *) return 0 ;; esac
}

# Run a command, retrying network hiccups (e.g. HTTP 504 from a download mirror).
retry() {
  local n=1
  until "$@" >> "$LOG" 2>&1; do
    [ "$n" -ge 3 ] && return 1
    info "retrying ($n/2)…"
    sleep $((n * 5)); n=$((n + 1))
  done
}

download() { # url dest
  if command -v curl >/dev/null; then curl -fsSL --retry 3 -o "$2" "$1"
  else wget -q --tries=3 -O "$2" "$1"; fi
}

run_root() { # run a command as root (sudo when needed)
  if [ "$(id -u)" = 0 ]; then "$@"
  elif command -v sudo >/dev/null; then
    if [ -n "$TTY" ]; then sudo "$@" < "$TTY"; else sudo -n "$@"; fi
  else return 1; fi
}

printf '%sClaude Hub installer%s\n' "$B" "$N"

# ------------------------------------------------------------------ 1. this computer

step "Checking this computer"
OS="$(uname -s)"; ARCH="$(uname -m)"
[ "$OS" = "Linux" ] || die "Claude Hub's installer currently supports Linux only (found $OS)."
case "$ARCH" in
  x86_64|amd64) NODE_ARCH=x64 ;;
  aarch64|arm64) NODE_ARCH=arm64 ;;
  armv7l) NODE_ARCH=armv7l ;;
  *) die "Unsupported processor: $ARCH (needs x86-64 or ARM64)." ;;
esac
DISTRO="Linux"
[ -r /etc/os-release ] && DISTRO="$(. /etc/os-release && echo "${PRETTY_NAME:-$NAME}")"
ok "$DISTRO on $ARCH"

command -v curl >/dev/null || command -v wget >/dev/null || die "Needs curl or wget to download. Install one (e.g. sudo apt install curl) and run again."
for t in tar gzip; do command -v "$t" >/dev/null || die "Needs '$t'. Install it with your package manager and run again."; done
ok "download tools available"

FREE_MB=$(df -Pm "$HOME" | awk 'NR==2 {print $4}')
[ "${FREE_MB:-0}" -ge "$NEED_MB" ] || die "Needs about $NEED_MB MB free in your home folder; only ${FREE_MB} MB available."
ok "disk space: $((FREE_MB / 1024)) GB free"

HAS_DISPLAY=0
if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then HAS_DISPLAY=1; ok "desktop session found (${XDG_SESSION_TYPE:-x11})"
else warn "no desktop session found: the app can be installed, but needs a desktop to open (or use ./run.sh --browser)"; fi

# ------------------------------------------------------------------ 2. Node.js

step "Node.js"
node_major() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
NODE_BIN=""
for cand in "$(command -v node 2>/dev/null || true)" "$DATA/node/bin/node" "$HOME"/.nvm/versions/node/*/bin/node /usr/local/bin/node; do
  [ -n "$cand" ] && [ -x "$cand" ] || continue
  if [ "$(node_major "$cand")" -ge "$NODE_MIN" ]; then NODE_BIN="$cand"; fi
done
if [ -z "$NODE_BIN" ]; then
  info "Node.js $NODE_MIN+ not found: downloading a private copy for Claude Hub (no admin rights needed)"
  command -v xz >/dev/null || die "Needs 'xz' to unpack Node.js. Install it (e.g. sudo apt install xz-utils) and run again."
  TMPD="$(mktemp -d)"
  download "https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt" "$TMPD/SUMS" || die "Couldn't reach nodejs.org"
  FILE="$(grep -o "node-v[0-9.]*-linux-$NODE_ARCH.tar.xz" "$TMPD/SUMS" | head -1)"
  [ -n "$FILE" ] || die "No Node.js build for linux-$NODE_ARCH"
  retry download "https://nodejs.org/dist/latest-v22.x/$FILE" "$TMPD/$FILE" || die "Node.js download failed"
  (cd "$TMPD" && grep " $FILE\$" SUMS | sha256sum -c - >> "$LOG" 2>&1) || die "Node.js download was corrupted (checksum mismatch)"
  rm -rf "$DATA/node" && mkdir -p "$DATA/node"
  tar -xJf "$TMPD/$FILE" -C "$DATA/node" --strip-components=1
  rm -rf "$TMPD"
  NODE_BIN="$DATA/node/bin/node"
fi
export PATH="$(dirname "$NODE_BIN"):$PATH"
ok "Node.js $("$NODE_BIN" -v) ($NODE_BIN)"

# ------------------------------------------------------------------ 3. Claude Code

step "Claude Code"
find_claude() { command -v claude 2>/dev/null || { [ -x "$HOME/.local/bin/claude" ] && echo "$HOME/.local/bin/claude"; } || true; }
CLAUDE="$(find_claude)"
if [ -z "$CLAUDE" ]; then
  warn "Claude Code is not installed (Claude Hub runs your chats through it)"
  if ask "Install Claude Code now with Anthropic's official installer?"; then
    TMPF="$(mktemp)"
    retry download "https://claude.ai/install.sh" "$TMPF" || die "Couldn't download the Claude Code installer"
    bash "$TMPF" >> "$LOG" 2>&1 || die "Claude Code installation failed"
    rm -f "$TMPF"
    CLAUDE="$(find_claude)"
    [ -n "$CLAUDE" ] || die "Claude Code was installed but can't be found; open a new terminal and run this again"
  else
    warn "skipped: install it later from https://claude.com/claude-code"
  fi
fi
if [ -n "$CLAUDE" ]; then
  ok "Claude Code $("$CLAUDE" --version 2>/dev/null | head -1)"
  if "$CLAUDE" auth status 2>/dev/null | grep -q '"loggedIn": *true'; then ok "signed in"
  else
    warn "Claude Code isn't signed in yet"
    if [ -n "$TTY" ] && ask "Sign in now? (opens your browser)"; then
      "$CLAUDE" auth login < "$TTY" > "$TTY" 2>&1 || warn "sign-in didn't finish: run 'claude' in a terminal later"
    else info "run 'claude' once in a terminal to sign in"; fi
  fi
fi

# ------------------------------------------------------------------ 4. the app's source

step "Getting Claude Hub"
if [ -z "$SRC" ]; then
  HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || true)"
  if [ -n "$HERE" ] && [ -f "$HERE/server.js" ] && grep -q '"name": "claude-hub"' "$HERE/package.json" 2>/dev/null; then SRC="$HERE"; fi
fi
if [ -n "$SRC" ]; then
  SRC="$(cd "$SRC" && pwd)"
  ok "using $SRC"
else
  SRC="$DATA/src"
  if command -v git >/dev/null; then
    if [ -d "$SRC/.git" ]; then retry git -C "$SRC" pull --ff-only || die "Couldn't update from GitHub"
    else rm -rf "$SRC"; retry git clone --depth 1 -b "$BRANCH" "https://github.com/$REPO.git" "$SRC" || die "Couldn't download from GitHub"; fi
  else
    TMPD="$(mktemp -d)"
    retry download "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" "$TMPD/src.tgz" || die "Couldn't download from GitHub"
    mkdir -p "$TMPD/src" && tar -xzf "$TMPD/src.tgz" -C "$TMPD/src" --strip-components=1
    [ -d "$SRC/node_modules" ] && mv "$SRC/node_modules" "$TMPD/src/"   # keep downloaded dependencies
    rm -rf "$SRC" && mv "$TMPD/src" "$SRC" && rm -rf "$TMPD"
  fi
  ok "latest version from github.com/$REPO"
fi
cd "$SRC"

# ------------------------------------------------------------------ 5. build and install

step "Building the app"
HASH=$(cat package.json server.js install-desktop.sh $(find public electron -type f | sort) | sha256sum | cut -d' ' -f1)
STAMP="$APP_DIR/.source-hash"
if [ "$FORCE" = 0 ] && [ -x "$APP" ] && [ "$(cat "$STAMP" 2>/dev/null)" = "$HASH" ]; then
  ok "already installed and up to date"
else
  if [ ! -d node_modules/electron ] || [ ! -d node_modules/electron-builder ]; then
    info "installing build tools (first time only, ~300 MB)…"
    if [ -f package-lock.json ]; then retry npm ci --no-audit --no-fund || die "npm install failed"
    else retry npm install --no-audit --no-fund || die "npm install failed"; fi
  fi
  info "building…"
  retry npm run --silent build || die "Build failed"
  FLAGS="$(cat "$APP_DIR/.flags" 2>/dev/null || true)"
  CLAUDE_HUB_FLAGS="$FLAGS" ./install-desktop.sh >> "$LOG" 2>&1 || die "Installing the app failed"
  echo "$HASH" > "$STAMP"
  ok "installed to $APP_DIR and added to your app launcher"
fi

# ------------------------------------------------------------------ 6. system libraries the window needs

step "Checking system libraries"
MISSING="$(ldd "$APP" 2>/dev/null | awk '/not found/ {print $1}' | sort -u | tr '\n' ' ' || true)"
if [ -z "$MISSING" ]; then ok "all libraries present"
else
  warn "missing: $MISSING"
  PKGS=""; PM=""
  if command -v apt-get >/dev/null; then PM="apt-get install -y"; PKGS="libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libgtk-3-0 libgbm1 libasound2 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libxfixes3 libpango-1.0-0 libcairo2 libatspi2.0-0 libxshmfence1 libsecret-1-0 xdg-utils"
  elif command -v dnf >/dev/null; then PM="dnf install -y"; PKGS="nss nspr atk at-spi2-atk cups-libs libdrm gtk3 mesa-libgbm alsa-lib libxkbcommon libXcomposite libXdamage libXrandr libXfixes pango cairo at-spi2-core libxshmfence libsecret xdg-utils"
  elif command -v pacman >/dev/null; then PM="pacman -S --needed --noconfirm"; PKGS="nss atk at-spi2-core libcups libdrm gtk3 mesa alsa-lib libxkbcommon libxcomposite libxdamage libxrandr libxfixes pango cairo libxshmfence libsecret xdg-utils"
  elif command -v zypper >/dev/null; then PM="zypper --non-interactive install"; PKGS="mozilla-nss libatk-1_0-0 libatk-bridge-2_0-0 libcups2 libdrm2 libgtk-3-0 libgbm1 libasound2 libxkbcommon0 libXcomposite1 libXdamage1 libXrandr2 libXfixes3 libpango-1_0-0 libcairo2 libsecret-1-0 xdg-utils"
  fi
  [ -n "$PM" ] || die "Install the missing libraries above with your package manager, then run this again."
  if ask "Install them now? (needs your password)"; then
    [ "${PM%% *}" = "apt-get" ] && { run_root apt-get update >> "$LOG" 2>&1 || true; }
    # shellcheck disable=SC2086
    run_root $PM $PKGS >> "$LOG" 2>&1 || die "Installing system libraries failed. Run: sudo $PM $PKGS"
    STILL="$(ldd "$APP" 2>/dev/null | awk '/not found/ {print $1}' | tr '\n' ' ' || true)"
    [ -z "$STILL" ] || die "Still missing after install: $STILL"
    ok "libraries installed"
  else
    die "Run: sudo $PM $PKGS   (then run this installer again)"
  fi
fi

# ------------------------------------------------------------------ 7. sandbox

step "Checking the security sandbox"
RESTRICTED=0
[ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ] && RESTRICTED=1
[ "$(sysctl -n kernel.unprivileged_userns_clone 2>/dev/null || echo 1)" = 0 ] && RESTRICTED=1
FLAGS="$(cat "$APP_DIR/.flags" 2>/dev/null || true)"
SANDBOX="$APP_DIR/chrome-sandbox"
if [ "$RESTRICTED" = 0 ]; then ok "sandbox available"
elif [ "$(stat -c '%u %a' "$SANDBOX" 2>/dev/null)" = "0 4755" ]; then ok "sandbox helper already set up"
else
  warn "this system restricts the sandbox Electron apps use (common on Ubuntu 23.10+)"
  if ask "Set up the sandbox helper? (needs your password)" && run_root chown root:root "$SANDBOX" && run_root chmod 4755 "$SANDBOX"; then
    ok "sandbox helper set up"; FLAGS=""
  else
    FLAGS="--no-sandbox"
    warn "running the app with --no-sandbox instead (it only shows Claude Hub's own local page)"
  fi
fi
if [ "$FLAGS" != "$(cat "$APP_DIR/.flags" 2>/dev/null || true)" ]; then
  printf '%s' "$FLAGS" > "$APP_DIR/.flags"
  CLAUDE_HUB_FLAGS="$FLAGS" ./install-desktop.sh >> "$LOG" 2>&1 || die "Updating the launcher failed"
fi

# ------------------------------------------------------------------ 8. test launch

step "Test-launching the app"
if [ "$HAS_DISPLAY" = 1 ]; then
  T="$(mktemp -d)"
  PORT_T=$(( 47000 + RANDOM % 1000 ))
  # separate settings and port so this doesn't touch a running Claude Hub; renders once, saves a screenshot, quits
  # shellcheck disable=SC2086
  if PORT=$PORT_T HUB_CAPTURE="$T/shot.png" HUB_NO_TITLE_BACKFILL=1 XDG_CONFIG_HOME="$T/cfg" XDG_CACHE_HOME="$T/cache" \
      timeout 90 "$APP" $FLAGS >> "$LOG" 2>&1 && [ -s "$T/shot.png" ]; then
    ok "the app starts and shows its window"
  elif [ -z "$FLAGS" ] && grep -q -i "sandbox" "$LOG"; then
    warn "sandbox problem: switching to --no-sandbox"
    printf '%s' "--no-sandbox" > "$APP_DIR/.flags"; FLAGS="--no-sandbox"
    CLAUDE_HUB_FLAGS="$FLAGS" ./install-desktop.sh >> "$LOG" 2>&1
    PORT=$PORT_T HUB_CAPTURE="$T/shot.png" HUB_NO_TITLE_BACKFILL=1 XDG_CONFIG_HOME="$T/cfg" XDG_CACHE_HOME="$T/cache" \
      timeout 90 "$APP" $FLAGS >> "$LOG" 2>&1 && [ -s "$T/shot.png" ] && ok "the app starts and shows its window" || die "The app didn't start"
  else
    die "The app didn't start"
  fi
  rm -rf "$T"
else
  info "skipped: no desktop session"
fi

# ------------------------------------------------------------------ done

step "Done"
ok "Claude Hub is installed. Open it any time from your app launcher."
[ -n "$CLAUDE" ] || warn "install Claude Code before using it: https://claude.com/claude-code"
if [ "$OPEN" = 1 ] && [ "$HAS_DISPLAY" = 1 ]; then
  # shellcheck disable=SC2086
  nohup "$APP" $FLAGS > /dev/null 2>&1 &
  disown || true
  ok "opened Claude Hub (if it was already open, it came to the front)"
fi
printf '%sFull log: %s%s\n' "$D" "$LOG" "$N"
