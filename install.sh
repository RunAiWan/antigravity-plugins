#!/bin/sh
set -e

REPO="https://github.com/RunAiWan/antigravity-plugins.git"
MIRROR="https://ghfast.top/$REPO"
DIR="$HOME/.antigravity-plugins"

if [ -f "./install.mjs" ] && [ -d "./git-branches" ]; then
  if [ ! -t 0 ] && [ -r /dev/tty ]; then
    exec node "./install.mjs" "$@" </dev/tty
  fi
  exec node "./install.mjs" "$@"
fi

if ! command -v git >/dev/null 2>&1; then
  echo "git not found, falling back to update.js..."
  curl -fsSL "https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/update.js" | node - "$@"
  exit $?
fi

if [ -d "$DIR/.git" ]; then
  if ! git -C "$DIR" pull --ff-only; then
    echo "Direct git pull failed, retrying via mirror..."
    git -C "$DIR" fetch --depth 1 "$MIRROR" main
    git -C "$DIR" reset --hard FETCH_HEAD
  fi
else
  rm -rf "$DIR"
  if ! git clone --depth 1 "$REPO" "$DIR"; then
    echo "Direct git clone failed, retrying via mirror..."
    rm -rf "$DIR"
    git clone --depth 1 "$MIRROR" "$DIR"
  fi
fi

if [ ! -t 0 ] && [ -r /dev/tty ]; then
  exec node "$DIR/install.mjs" "$@" </dev/tty
fi
exec node "$DIR/install.mjs" "$@"
