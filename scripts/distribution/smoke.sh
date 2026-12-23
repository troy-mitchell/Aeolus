#!/usr/bin/env bash
set -euo pipefail
out=$(realpath "$1")
cd "$(dirname "$0")/../.."
case $(uname -sm) in
  'Linux x86_64') arch=x86_64 ;;
  'Linux aarch64'|'Linux arm64') arch=arm64 ;;
  *) echo 'Expected Linux x86_64 or ARM64' >&2; exit 1 ;;
esac
work=$(mktemp -d)
image=
cleanup() {
  [[ -z $image ]] || docker image rm "$image" >/dev/null
  rm -rf -- "$work"
}
trap cleanup EXIT
(cd "$out" && sha256sum -c SHA256SUMS)
# The archive carries the installer for updates and offline computers.
installer=$work/install.sh
tar -xOzf "$out/aeolus-linux-$arch.tar.gz" runtime/install.sh > "$installer"
cmp install.sh "$installer"
if grep -Eq '^# version [0-9]+\.[0-9]+\.[0-9]+$' "$out/SHA256SUMS"; then
  # A real offline install with a blank home and no system Pi or daemon.
  (
    export HOME="$work/user home" PATH=/usr/bin:/bin
    export AEOLUS_HOME="$HOME/state" AEOLUS_CONFIG="$HOME/config.json"
    sh "$installer" --from "$out"
    app=$HOME/.local/bin/aeolus
    "$app" -V
    test ! -e "$HOME/.local/lib/aeolus/pi"
    "$app" install pi --from "$out"
    "$app" pi status --json | grep -q '"managed"'
    test ! -e "$HOME/.local/bin/pi"
    test ! -e "$AEOLUS_HOME"
    test ! -e "$AEOLUS_CONFIG"
  )
fi
mkdir -m755 "$work/aeolus" "$work/pi"
tar -xzf "$out/aeolus-linux-$arch.tar.gz" -C "$work/aeolus"
tar -xzf "$out/aeolus-pi-linux-$arch.tar.gz" -C "$work/pi"
for bin in bin/aeolus runtime/node runtime/aeolus-tui; do
  if readelf -lW "$work/aeolus/$bin" | grep ' INTERP '; then
    echo "Unexpected ELF interpreter in $bin" >&2
    exit 1
  fi
done
PYTHONPATH=tui/tests python3 -B - "$work" <<'PY'
from pathlib import Path
import sys
import terminal
home = Path(sys.argv[1])
terminal.BIN = home / "aeolus/runtime/aeolus-tui"
terminal.disconnected(home)
PY
# Only Linux kernel mounts, a fresh home, and the read-only packages.
image=$(tar -cf - -T /dev/null | docker import -)
docker run --rm --network none --read-only --user 12001:12001 \
  --tmpfs /tmp:exec,nosuid,nodev,mode=1777 \
  -v "$work/aeolus:/aeolus:ro,z" -v "$work/pi:/pi:ro,z" \
  -w /aeolus -e PATH=/empty -e HOME=/tmp/home -e AEOLUS_HOME=/tmp/state \
  -e AEOLUS_CONFIG=/tmp/home/config.json -e EXPECTED_COMMIT="$(git rev-parse HEAD)" \
  -e EXPECTED_VERSION="$(node -p 'require("./package.json").version')" \
  -i "$image" /aeolus/runtime/node --input-type=module <scripts/distribution/smoke.mjs
