#!/bin/sh
# Compile the host into one file that needs no Bun and no checkout: what a release publishes.
#   scripts/build-host.sh <version> <outfile> [target]
# target: linux-x64, linux-arm64, darwin-arm64 or darwin-x64. Left out: this machine.
# Run `bun install --frozen-lockfile` first. The version is written into the file, which then says it for
# `--version` and compares it with later releases for `update`.
set -eu
[ $# -ge 2 ] || { echo "usage: scripts/build-host.sh <version> <outfile> [target]" >&2; exit 2; }
version=$1 out=$2 target=${3:-}
case $0 in */*) dir=${0%/*} ;; *) dir=. ;; esac
root=$(cd "$dir/.." && pwd)
# The host carries the hub, built: what `hypha-host hub install` and `hub update` deploy. A compile does not
# fail for a file that is not there, so it is built first and looked for.
# A release must use the exact bytes built for the tag, even if an artifact download went wrong.
if [ "${HYPHA_HUB_SHA256+x}" ]; then
  bun "$root/scripts/check-hub.ts" "$version" "$HYPHA_HUB_SHA256"
else
  bun "$root/scripts/build-hub.ts" "$version"
fi
[ -s "$root/packages/hub/dist/hub.bundle" ] || { echo "the hub was not built" >&2; exit 1; }
# The two --no-compile flags: the file must not read a .env or a bunfig.toml from whatever folder it is run in.
exec bun build --compile --minify --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  ${target:+"--target=bun-$target"} --define "HYPHA_BUILD_VERSION=\"$version\"" \
  "$root/packages/host/src/main.ts" --outfile "$out"
