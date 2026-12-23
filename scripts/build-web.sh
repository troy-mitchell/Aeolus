#!/usr/bin/env bash
# Export the app for the browser. The daemon reads the result when it starts.
# Usage: build-web.sh [/absolute/output [/absolute/packages.json]]
#
# The output is web/ in this checkout unless another directory is given. A
# failed build leaves the previous one in place. The second file lists the
# packages inside the bundle, for the notices of a release.
set -euo pipefail
export LC_ALL=C
cd "$(dirname "$0")/.."
fail() { echo "$*" >&2; exit 1; }
out=${1:-$PWD/web}
packages=${2:-}
[[ $# -le 2 && $out == /* && (-z $packages || $packages == /*) ]] ||
  fail 'usage: build-web.sh [/absolute/output [/absolute/packages.json]]'
[[ ! -e $out || -f $out/build.json || -z $(ls -A "$out") ]] ||
  fail "$out holds files that no build created. Move them first."

mkdir -p "$(dirname "$out")"
work=$(mktemp -d "$(dirname "$out")/.web.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
# The digest names every input. Keep a development switch or a local .env file
# from changing the result behind it.
for name in "${!EXPO_PUBLIC_@}"; do unset "$name"; done
export CI=1 EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1
# Read the sources first. A change during the build must make it outdated.
inputs=$(node --input-type=module -e \
  'import { inputDigest } from "./src/core/web-client.ts"; console.log(inputDigest("."))')

cd app
pnpm install --frozen-lockfile --ignore-scripts
export_web() { node_modules/.bin/expo export --platform web "$@"; }
export_web --output-dir "$work/web"
# It describes updates over the air. Nothing here uses them.
rm "$work/web/metadata.json"
printf '{"inputs":"%s"}\n' "$inputs" > "$work/web/build.json"

if [[ -n $packages ]]; then
  export_web --source-maps --output-dir "$work/maps"
  # Scripts are named after their content, so equal names are equal bundles.
  scripts() { (cd "$1" && find _expo -name '*.js' | sort); }
  [[ $(scripts "$work/web") == "$(scripts "$work/maps")" ]] ||
    fail 'Two exports of the same sources differ'
  find "$work/maps" -name '*.map' -exec node scripts/packages.mjs {} + \
    > "$work/packages.json"
  mv "$work/packages.json" "$packages"
fi

rm -rf -- "$out"
mv "$work/web" "$out"
echo "Built $out"
