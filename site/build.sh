#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p _site
cp index.html site.css CNAME ../docs/assets/icon.svg _site/
