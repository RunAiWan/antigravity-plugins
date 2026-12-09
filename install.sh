#!/bin/sh
set -e

REPO="https://github.com/RunAiWan/antigravity-plugins.git"
DIR="$HOME/.antigravity-plugins"

if [ -f "./install.mjs" ] && [ -d "./git-branches" ]; then
  exec node "./install.mjs" "$@"
fi

if [ -d "$DIR/.git" ]; then
  git -C "$DIR" pull --ff-only
else
  rm -rf "$DIR"
  git clone --depth 1 "$REPO" "$DIR"
fi

exec node "$DIR/install.mjs" "$@"
