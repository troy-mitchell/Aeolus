#!/usr/bin/env bash
# Build both archives in a fresh directory. No install scripts or checkout
# paths are needed when running them.
set -euo pipefail
export LC_ALL=C
umask 022
cd "$(dirname "$0")/../.."
src=$PWD
scripts=$src/scripts/distribution
fail() { echo "$*" >&2; exit 1; }
[[ $# == 1 && $1 == /* ]] || fail 'usage: build.sh /absolute/empty/output'
[[ $(uname -sm) == "Linux x86_64" ]] || fail 'Linux x86_64 required'
out=$(realpath -m "$1")
[[ $out != "$src" && $out != "$src"/* ]] || fail 'Build outside the checkout'
mkdir -p "$out"
[[ -z $(ls -A "$out") ]] || fail 'Output directory must be empty'
work=$(mktemp -d "$out/.work.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
commit=$(git rev-parse --verify HEAD)
epoch=$(git show -s --format=%ct HEAD)
version=$(node -p 'require("./package.json").version')
schema=$(node --input-type=module -e 'import {supportedSchema} from "./src/core/schema.ts";console.log(supportedSchema)')
pi=$(node -p 'require("./scripts/distribution/pi/package.json").dependencies["@earendil-works/pi-coding-agent"]')
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]
[[ $pi =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
target=x86_64-unknown-linux-musl
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$work/target}
cache=${AEOLUS_BUILD_CACHE:-$work/downloads}
mkdir -p "$cache"

while read -r sha file url; do
  [[ $sha != \#* && -n $sha ]] || continue
  if [[ ! -e "$cache/$file" ]]; then
    curl --proto '=https' --proto-redir '=https' --fail --show-error --silent \
      --location --retry 2 --max-time 600 -o "$work/$file" "$url"
    printf '%s  %s\n' "$sha" "$work/$file" | sha256sum --check -
    cp "$work/$file" "$cache/$file"
  fi
  printf '%s  %s\n' "$sha" "$cache/$file" | sha256sum --check -
done < "$scripts/inputs.tsv"

base=$work/base
lib=$base/runtime/lib
mkdir -p "$lib" "$base/bin" "$base/notices/rust"
cp LICENSE "$base"
cp "$scripts/inputs.tsv" "$cache"/{COPYING3,COPYING.RUNTIME,COPYING.musl} "$base/notices/"
rustdocs=$(rustc --print sysroot)/share/doc/rust
cp "$rustdocs"/licenses/* "$base/notices/rust/"
cp "$rustdocs/COPYRIGHT-library.html" "$base/notices/rust/"
rustc --edition=2024 --target "$target" -C opt-level=s -C strip=symbols \
  "$scripts/launcher.rs" -o "$base/runtime/node"
node_dist=node-v24.23.0-linux-x64-musl
tar -xOf "$cache/$node_dist.tar.xz" "$node_dist/bin/node" > "$base/runtime/node.bin"
tar -xOf "$cache/$node_dist.tar.xz" "$node_dist/LICENSE" > "$base/notices/node.LICENSE"
# APK v2 has several concatenated tar streams.
apk() { tar --warning=no-unknown-keyword -xiOzf "$cache/$1" "$2" > "$lib/$3"; }
apk musl-1.2.5-r24.apk lib/ld-musl-x86_64.so.1 ld-musl-x86_64.so.1
cp "$lib/ld-musl-x86_64.so.1" "$lib/libc.musl-x86_64.so.1"
apk libgcc-15.2.0-r2.apk usr/lib/libgcc_s.so.1 libgcc_s.so.1
apk libstdc++-15.2.0-r2.apk usr/lib/libstdc++.so.6.0.34 libstdc++.so.6
chmod 755 "$lib/ld-musl-x86_64.so.1" "$base/runtime/node.bin"
[[ $("$base/runtime/node" -p process.version) == v24.23.0 ]]
cargo metadata --locked --filter-platform "$target" --format-version 1 \
  --manifest-path tui/Cargo.toml > "$work/crates.json"
cargo build --release --locked --manifest-path tui/Cargo.toml --target "$target"

for component in aeolus pi; do
  dst=$work/$component
  cp -R "$base" "$dst"
  cp "$dst/runtime/node" "$dst/bin/$component"
  if [[ $component == aeolus ]]; then
    input=$src
    cp pnpm-workspace.yaml "$dst/"
    cp "$scripts/install.sh" "$dst/runtime/install.sh"
    node node_modules/typescript/bin/tsc -p "$scripts" --outDir "$dst/app"
    install -m755 "$CARGO_TARGET_DIR/$target/release/aeolus-tui" "$dst/runtime/"
    install -m644 tui/src/markdown/LICENSE "$dst/notices/markdown.LICENSE"
    # Start without the bundler's cache of other builds on this machine.
    mkdir "$work/tmp" "$dst/ui"
    TMPDIR=$work/tmp scripts/build-web.sh "$dst/web" "$work/bundled.json"
    cp ui/*.json "$dst/ui/"
    name=aeolus-linux-x86_64
  else
    input=$scripts/pi
    name=aeolus-pi-linux-x86_64
  fi
  cp "$input/package.json" "$input/pnpm-lock.yaml" "$dst/"
  (cd "$dst" && pnpm install --prod --frozen-lockfile --ignore-scripts \
    --os=linux --cpu=x64 --libc=musl --node-linker=hoisted)
  # Only the small, installed package manifest goes into the archive.
  rm -f "$dst/pnpm-lock.yaml" "$dst/pnpm-workspace.yaml"
  printf '{"name":"%s","version":"%s","type":"module","private":true}\n' \
    "$component" "$version" > "$dst/package.json"
  printf '{"component":"%s","version":"%s","commit":"%s","pi":"%s","target":"linux-x86_64","schema":%s}\n' \
    "$component" "$version" "$commit" "$pi" "$schema" > "$dst/build-info.json"
  python3 "$scripts/tree.py" "$dst" "$work/crates.json" "$work/bundled.json" > "$work/files"
  tar -C "$dst" --owner=0 --group=0 --numeric-owner --mtime="@$epoch" \
    --mode='u+rwX,go+rX,go-w' --hard-dereference --no-recursion --null \
    -cf - -T "$work/files" | gzip -n -3 > "$work/$name.tar.gz"
done
(
  cd "$work"
  core=aeolus-linux-x86_64.tar.gz
  addon=aeolus-pi-linux-x86_64.tar.gz
  digest() { sha256sum "$1" | cut -d' ' -f1; }
  usage() { du -sk "$1" "$2" | awk '{ sum += $1 } END { print sum }'; }
  printf '%s %s %s %s %s %s %s\n' "$version" "$commit" \
    "$(digest "$core")" "$(digest "$addon")" "$pi" \
    "$(usage aeolus "$core")" "$(usage pi "$addon")" > release.txt
  sed "s/@AEOLUS_RELEASE@/$(cat release.txt)/" "$scripts/install.sh" > install.sh
  sha256sum "$core" "$addon" release.txt install.sh > SHA256SUMS
  mv "$core" "$addon" install.sh release.txt SHA256SUMS "$out/"
)
