#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p dist
name=dist/netease.wrplugin
rm -f "$name"
zip -q -X "$name" manifest.json index.js
printf '%s\n' "$PWD/$name"
