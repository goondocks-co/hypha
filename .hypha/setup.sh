#!/bin/bash
# What a machine needs to work on Hypha and check it, beyond git and Node: run once on a cloud machine, in the
# repository's folder, by a user who may use sudo. Run again when it changes.
set -eo pipefail
bun=$(node -p 'require("./package.json").packageManager.split("@")[1]')
if [ "$(bun --version 2>/dev/null)" != "$bun" ]; then
  curl -fsSL https://bun.sh/install | bash -s "bun-v$bun"
  # Where every program finds it, whatever shell it was started from.
  sudo ln -sf ~/.bun/bin/bun ~/.bun/bin/bunx /usr/local/bin/
fi
sudo apt-get update -qq
# The host's tests run the sandbox; the website is looked at in a browser.
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq bubblewrap shellcheck chromium >/dev/null
# Fills the package cache, so that a task's own copy installs in seconds.
bun install --frozen-lockfile
