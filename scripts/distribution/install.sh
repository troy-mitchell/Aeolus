#!/bin/sh
# The downloadable copy has a release descriptor embedded by the build.
# Run the complete script inside a function so a truncated pipe cannot install.
install_aeolus() (
  set -eu
  set -f
  umask 077
  fail() { printf '%s\n' "Aeolus: $*" >&2; exit 1; }
  usage='usage: sh install.sh [--with-pi] [--prefix /path] [--version X.Y.Z] [--from /offline/directory]'
  pinned='@AEOLUS_RELEASE@'
  repo=https://github.com/TroyMitchell911/Aeolus/releases
  prefix=$HOME/.local
  requested=
  offline=
  mode=core
  while [ "$#" -gt 0 ]; do
    case $1 in
      --help|-h) printf '%s\n' "$usage"; exit 0 ;;
      --with-pi) mode=both ;;
      --pi-only) mode=pi ;;
      --prefix|--version|--from)
        [ "$#" -ge 2 ] && [ -n "$2" ] || fail "$usage"
        case $1 in
          --prefix) prefix=$2 ;;
          --version) requested=${2#v} ;;
          --from) offline=$2 ;;
        esac
        shift ;;
      *) fail "$usage" ;;
    esac
    shift
  done
  [ "$(uname -sm)" = 'Linux x86_64' ] || fail 'Only Linux x86_64 is supported.'
  case $prefix in /*:*) fail 'A prefix cannot contain a colon.' ;; /*) ;; *) fail "$usage" ;; esac
  case $offline in /*|'') ;; *) fail "$usage" ;; esac
  for tool in awk cp df grep gzip mkdir mktemp rm sha256sum tar; do
    command -v "$tool" >/dev/null || fail "Install $tool and try again."
  done
  if [ -z "$offline" ]; then command -v curl >/dev/null || fail 'Install curl first.'; fi
  stable() {
    case $1 in ''|*[!0-9.]*) return 1 ;; esac
    printf '%s\n' "$1" | LC_ALL=C grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
  }
  [ -z "$requested" ] || stable "$requested" || fail 'Expected a stable version.'
  root="$prefix/lib/aeolus"
  [ ! -L "$root" ] || fail 'The installation directory is a symlink.'
  [ ! -e "$prefix/bin/aeolus" ] || [ -L "$prefix/bin/aeolus" ] || fail 'Existing aeolus command. Choose a separate --prefix.'
  mkdir -p "$root"
  stage=$(mktemp -d "$root/.install.XXXXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  trap 'exit 1' HUP INT TERM
  download() {
    curl -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 20 \
      --max-time 1200 "$1" -o "$2" || fail 'Download failed. No version was switched.'
  }

  # A pinned bootstrap and its archives all name the same immutable tag.
  # Installed updates read data only, never a replacement shell script.
  case $pinned in
    @*) pinned='' ;;
  esac
  if [ -n "$pinned" ] && { [ -z "$requested" ] || [ "$requested" = "${pinned%% *}" ]; }; then
    printf '%s\n' "$pinned" > "$stage/release.txt"
  elif [ -n "$offline" ]; then
    cp "$offline/release.txt" "$stage/release.txt"
  elif [ -n "$requested" ]; then
    download "$repo/download/v$requested/release.txt" "$stage/release.txt"
  else
    download "$repo/latest/download/release.txt" "$stage/release.txt"
  fi
  IFS=' ' read -r version commit core_sha pi_sha pi_version core_kb pi_kb extra < "$stage/release.txt" || fail 'Invalid release descriptor.'
  awk 'NR != 1 || NF != 7 {exit 1}' "$stage/release.txt" || fail 'Invalid release descriptor.'
  stable "$version" && stable "$pi_version" && [ -z "$extra" ] || fail 'Invalid release version.'
  [ -z "$requested" ] || [ "$version" = "$requested" ] || fail 'Unexpected release version.'
  case "$commit$core_sha$pi_sha" in *[!a-f0-9]*) fail 'Invalid release digest.' ;; esac
  [ "${#commit}" = 40 ] && [ "${#core_sha}" = 64 ] && [ "${#pi_sha}" = 64 ] || fail 'Invalid release digest.'
  for size in "$core_kb" "$pi_kb"; do
    case $size in ''|0*|*[!0-9]*) fail 'Invalid release size.' ;; esac
    [ "$size" -lt 10000000 ] || fail 'Invalid release size.'
  done
  case $mode in
    pi) need=$pi_kb ;;
    both) need=$((core_kb + pi_kb)) ;;
    *) need=$core_kb ;;
  esac
  free=$(df -Pk "$stage" | awk 'END { print $4 }')
  [ "$free" -gt "$((need + 16384))" ] || fail 'Insufficient space on the installation filesystem.'

  unpack() {
    file=$1-linux-x86_64.tar.gz
    archive=$stage/$file
    if [ -n "$offline" ]; then
      cp "$offline/$file" "$archive"
    else
      download "$repo/download/v$version/$file" "$archive"
    fi
    (cd "$stage" && printf '%s  %s\n' "$2" "$file" | sha256sum -c -) || fail 'Checksum mismatch.'
    # The release format contains only regular files. Reject links,
    # duplicate names, absolute paths and traversal before extraction.
    LC_ALL=C tar -tzf "$archive" > "$stage/names"
    awk '/^\// || /(^|\/)\.\.?($|\/)/ || seen[$0]++ {exit 1}' "$stage/names" || fail 'Unsafe archive paths.'
    LC_ALL=C tar -tvzf "$archive" > "$stage/types"
    awk 'substr($0,1,1) != "-" {exit 1}' "$stage/types" || fail 'Unsupported archive member.'
    mkdir "$stage/$3"
    tar --no-same-owner --no-same-permissions -xzf "$archive" -C "$stage/$3"
  }
  if [ "$mode" != pi ]; then unpack aeolus "$core_sha" core; fi
  if [ "$mode" != core ]; then unpack aeolus-pi "$pi_sha" pi; fi
  runtime=$stage/core
  if [ "$mode" = pi ]; then runtime=$root/current; fi
  "$runtime/runtime/node" "$runtime/app/cli/installation.js" "$prefix" "$stage" "$mode"
)
install_aeolus "$@"
