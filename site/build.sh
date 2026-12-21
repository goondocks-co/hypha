#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p _site
cp index.html 404.html site.css CNAME thread.png ../docs/assets/icon.svg _site/
bun guides.ts "${1:-$(git describe --tags --abbrev=0 --match 'v*' --exclude '*-*')}"
