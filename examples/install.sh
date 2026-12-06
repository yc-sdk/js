#!/bin/sh
# Usage: install.sh <dir>. Makes <dir> a consumer project: the examples plus every package under
# packages/ installed from `npm pack` tarballs, so it sees exactly what npm publishes. <dir> must be
# outside the repository: otherwise resolution walks up to the workspace symlinks in node_modules.
# Run `npm run build` first.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
dir=$1
mkdir -p "$dir"
dir=$(cd "$dir" && pwd)
case "$dir/" in "$root"/*) echo "install.sh: $dir is inside the repository" >&2; exit 1 ;; esac
cp "$root"/examples/package.json "$root"/examples/*.ts "$root"/examples/tsconfig*.json "$dir"/
npm pack -w packages --pack-destination "$dir" --silent >/dev/null
ver() { node -p "require('$root/package.json').devDependencies['$1']"; }
cd "$dir"
npm install --no-save --ignore-scripts --no-audit --no-fund --no-package-lock ./*.tgz \
  "typescript@$(ver typescript)" "@types/node@$(ver @types/node)"
rm ./*.tgz
