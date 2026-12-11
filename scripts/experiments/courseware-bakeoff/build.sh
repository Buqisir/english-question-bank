#!/usr/bin/env bash
# 打包浏览器入口并量包体积（gzip -9）。先 npm i。
set -euo pipefail
cd "$(dirname "$0")"
node build-deck-json.mjs
mkdir -p dist && cp index.html dist/
b() { npx esbuild "$1.mjs" --bundle --minify --format=esm --platform=browser --external:'node:*' --loader:.json=json --outfile="dist/$1.js" --log-level=error; printf '%-22s raw %8d  gzip %8d\n' "$1" "$(stat -c%s dist/$1.js)" "$(gzip -9c dist/$1.js | wc -c)"; }
for e in route-a-browser route-a-plus-browser route-b-page lib-a lib-a-plus lib-b-only blank-test; do b "$e"; done
