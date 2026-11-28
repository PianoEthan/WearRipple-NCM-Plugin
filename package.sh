#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p dist
name=dist/netease.wrplugin
rm -f "$name"
node build.cjs
(cd dist/package && zip -q -X ../netease.wrplugin manifest.json index.js menu-icon.svg icon.svg LICENSE NOTICE)
printf '%s\n' "$PWD/$name"
