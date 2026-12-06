#!/bin/sh
# Usage: check.sh <dir>, after install.sh <dir>. Consumer checks (release design §4): types of the
# examples and of every exports entry in three moduleResolution modes.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$1"
node "$root/examples/exports.mjs"
for config in tsconfig.json tsconfig.node16.json tsconfig.bundler.json; do
  echo "tsc -p $config"
  ./node_modules/.bin/tsc -p "$config"
done
