#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
destination="$PWD/node_modules/@honua/studio-agent-sdk"
if [[ -f "$destination/package.json" ]]; then
  exit 0
fi

sdk_commit=5ce4747d6b7b6f3d56a80780b05e9bd46c884dab
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT

git init -q "$scratch/source"
git -C "$scratch/source" fetch --quiet --depth 1 https://github.com/honua-io/honua-sdk-js.git "$sdk_commit"
git -C "$scratch/source" checkout --quiet --detach FETCH_HEAD
test "$(git -C "$scratch/source" rev-parse HEAD)" = "$sdk_commit"
(
  cd -- "$scratch/source"
  npm ci
  npm run build
  npm pack --ignore-scripts --quiet --pack-destination "$scratch"
)

mkdir -p -- "$destination"
tar -xzf "$scratch"/honua-sdk-js-*.tgz --strip-components=1 -C "$destination"
