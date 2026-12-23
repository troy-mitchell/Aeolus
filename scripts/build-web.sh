#!/usr/bin/env bash
# Export the app for the browser. The daemon reads the result when it starts.
# Usage: build-web.sh [--if-needed | /absolute/output [/absolute/packages.json]]
#
# The output is web/ in this checkout unless another directory is given. A
# failed or interrupted build leaves the previous one in place. With
# --if-needed nothing happens while web/ matches its sources. The second file
# lists the packages inside the bundle, for the notices of a release.
#
# Standard output has one line for each step, the last one after a finished
# build. The output of the tools goes to standard error, and the reason of a
# failure is its last line. Status 75 means that the sources changed meanwhile.
# src/cli/web-build.ts depends on all of this.
set -euo pipefail
export LC_ALL=C
unset CDPATH
cd "$(dirname "$0")/.."
fail() { echo "$1" >&2; exit "${2:-1}"; }
if_needed=
if [[ $# == 1 && $1 == --if-needed ]]; then if_needed=1; shift; fi
out=${1:-$PWD/web}
out=${out%/}
packages=${2:-}
[[ $# -le 2 && $out == /* && (-z $packages || $packages == /*) ]] ||
  fail 'usage: build-web.sh [--if-needed | /absolute/output [/absolute/packages.json]]'

# Only an earlier build or an empty directory may be replaced. An older version
# keeps the sources of its client in web/.
replaceable() {
  [[ ! -e $out && ! -L $out ]] || [[ -f $out/build.json ]] ||
    [[ -d $out && -z $(ls -A "$out") ]] ||
    fail "$out holds files that no build created. Move them first."
}
# Undo an exchange that stopped after its first step.
restore() {
  if [[ -e $1/previous && ! -e $out && ! -L $out ]]; then
    mv -T -- "$1/previous" "$out"
  fi
}
work=
cleanup() {
  trap '' HUP INT TERM
  # Without the earlier build in its place, this is the only copy.
  [[ -n $work ]] || return 0
  if restore "$work"; then
    rm -rf -- "$work" 2>/dev/null || true
  else
    echo "The earlier browser client is in $work/previous" >&2
  fi
}
trap cleanup EXIT
child=
stop() {
  if [[ -n $child ]]; then
    kill "$child" 2>/dev/null || true
    wait "$child" || true
  fi
  exit "$1"
}
trap 'stop 129' HUP
trap 'stop 130' INT
trap 'stop 143' TERM
# Bash handles a signal while it waits, but not during a command. The tools
# do not get the lock, so a server that one leaves behind cannot keep it. They
# end with this script even if it is killed, where the system supports that.
bound=()
if setpriv --pdeathsig KILL true 2>/dev/null; then
  bound=(setpriv --pdeathsig KILL)
fi
in_app() {
  (cd app && exec "${bound[@]}" "$@") >&2 9>&- &
  child=$!
  local status=0
  wait "$child" || status=$?
  child=
  return "$status"
}
client() {
  node --input-type=module -e \
    "import * as client from './src/core/web-client.ts'; $1" "${@:2}"
}
digest() { client 'console.log(client.inputDigest("."))'; }

# The kernel drops this lock with its last holder, so none is ever stale. It
# covers app/node_modules too, whatever the output is.
command -v flock >/dev/null ||
  fail 'flock is not installed. It is part of util-linux.'
{ exec 9>>.web.lock; } 2>/dev/null || fail "Cannot write to $PWD"
if ! flock -n 9; then
  echo 'Waiting for another build of the browser client'
  flock 9 &
  child=$!
  wait "$child" || fail "Cannot lock $PWD/.web.lock"
  child=
fi
# Nothing else creates these names here, and no other build runs now. Another
# output directory can belong to someone else.
if [[ $out == "$PWD/web" ]]; then
  for left in .web.????????; do
    [[ -d $left && ! -L $left ]] || continue
    restore "$left" || fail "Cannot restore $PWD/$left/previous"
    rm -rf -- "$left" 2>/dev/null || true
  done
fi
if [[ -n $if_needed ]] &&
  client 'process.exit(client.clientIssue(".") ? 1 : 0)'; then
  exit
fi
replaceable
command -v pnpm >/dev/null ||
  fail 'pnpm is not installed. The browser client needs it to build.'

mkdir -p "$(dirname "$out")"
work=$(mktemp -d "$(dirname "$out")/.web.XXXXXXXX")
# The digest names every input. Keep a development switch or a local .env file
# from changing the result behind it.
for name in NODE_ENV "${!EXPO_@}" "${!__EXPO_@}" "${!EAS_@}" "${!BABEL_@}" \
  "${!BROWSERSLIST@}" "${!METRO_@}" "${!RCT_@}" "${!REACT_NATIVE_@}"; do
  unset "$name"
done
export CI=1 EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1
# Read the sources first and again after the export. A result that mixes two
# states of them must not pass for a build of either.
inputs=$(digest) || fail 'Cannot read the sources of the browser client'
changed() {
  fail 'The sources of the browser client changed during the build' 75
}
# They can also be why a tool failed.
unchanged() { [[ $(digest) == "$inputs" ]] || changed; }

echo 'Installing the dependencies of the browser client'
in_app pnpm install --frozen-lockfile --ignore-scripts --prod=false || {
  unchanged
  fail 'Cannot install the dependencies of the browser client'
}
export_web() {
  in_app node_modules/.bin/expo export --platform web "$@" || {
    unchanged
    fail 'Cannot export the browser client'
  }
}
echo 'Exporting the browser client'
export_web --output-dir "$work/web"
# It describes updates over the air. Nothing here uses them.
rm -f "$work/web/metadata.json"

if [[ -n $packages ]]; then
  export_web --source-maps --output-dir "$work/maps"
  # Scripts are named after their content, so equal names are equal bundles.
  scripts() { (cd "$1" && find _expo -name '*.js' | sort); }
  [[ $(scripts "$work/web") == "$(scripts "$work/maps")" ]] || {
    unchanged
    fail 'Two exports of the same sources differ'
  }
  (cd app && find "$work/maps" -name '*.map' \
    -exec node scripts/packages.mjs {} +) > "$work/packages.json"
fi

problem=$(client \
  'console.log(client.recordBuild(".", ...process.argv.slice(1)) ?? "")' \
  "$work/web" "$inputs") || fail 'Cannot check the export of the browser client'
[[ $problem != changed ]] || changed
[[ -z $problem ]] || fail "The export of the browser client is $problem"
replaceable
if [[ -n $packages ]]; then mv "$work/packages.json" "$packages"; fi
if [[ -e $out || -L $out ]]; then mv -T -- "$out" "$work/previous"; fi
mv -T -- "$work/web" "$out"
echo "Built $out"
