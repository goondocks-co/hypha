#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p _site
# The implementation reference lives on GitHub and is only rendered in previews.
if [ "${1:-}" != "--preview" ]; then rm -f _site/implementation/index.html; fi
cp site.css CNAME thread.png ../docs/assets/icon.svg _site/
bun guides.ts "$@"
bun check.ts "$@"
