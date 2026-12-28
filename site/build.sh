#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p _site
# Never carry the preview-only reference into a release build.
if [ "${1:-}" != "--preview" ]; then rm -f _site/implementation/index.html; fi
cp site.css CNAME thread.png ../docs/assets/icon.svg _site/
bun guides.ts "${1:-$(git describe --tags --abbrev=0 --match 'v*' --exclude '*-*')}"
bun check.ts "${1:-}"
