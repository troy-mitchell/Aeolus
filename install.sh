#!/bin/sh
# Install Aeolus for one user. This is the only installer. It runs from a
# pipe, from a file and as the copy inside an installed release.
# Run the complete script inside a function so a truncated pipe cannot install.
# Its body is no subshell, which would continue after a signal to this process.
install_aeolus() {
  set -eu
  set -f
  umask 077
  fail() { printf '%s\n' "Aeolus: $*" >&2; exit 1; }
  usage='usage: sh install.sh [--with-pi] [--prefix /path] [--version X.Y.Z] [--from /offline/directory]'
  repo=https://github.com/troy-mitchell/Aeolus/releases
  sums=SHA256SUMS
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
  case $(uname -sm) in
    'Linux x86_64') platform=linux-x86_64 ;;
    'Linux aarch64'|'Linux arm64') platform=linux-arm64 ;;
    *) fail 'Expected Linux x86_64 or ARM64.' ;;
  esac
  core=aeolus-$platform.tar.gz
  addon=aeolus-pi-$platform.tar.gz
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
  # Only the first files come from "latest". They name the version, and the
  # archives then come from its tag even if another release appears meanwhile.
  source=$repo/latest/download
  if [ -n "$requested" ]; then source=$repo/download/v$requested; fi
  fetch() {
    if [ -z "$offline" ]; then
      download "$source/$1" "$stage/$1"
    else
      [ -f "$offline/$1" ] || fail "Missing $1 in $offline."
      cp "$offline/$1" "$stage/$1"
    fi
  }

  # The comments of SHA256SUMS describe the release, and sha256sum skips
  # them. Read everything as data and stop at the first doubt. Unknown keys
  # and archives for other platforms are fine. The result is the line that
  # each installed version keeps: version, commit, both hashes, Pi version
  # and two space estimates in KiB.
  describe() {
    LC_ALL=C awk -v core="$core" -v addon="$addon" '
      function reject() { bad = 1; exit 1 }
      NR == 1 { next }
      /^#/ {
        if ($1 != "#") next
        id = $2
        fields = 3
        if (id == "size") { id = "size " $3; fields = 4 }
        else if (id != "version" && id != "commit" && id != "pi") next
        if (NF != fields || (id in value)) reject()
        value[id] = $NF
        next
      }
      {
        hash = substr($0, 1, 64)
        name = substr($0, 67)
        if (length(hash) != 64 || hash ~ /[^0-9a-f]/ || substr($0, 65, 2) != "  ") reject()
        if (name !~ /^[A-Za-z0-9][A-Za-z0-9._-]*$/ || (name in digest)) reject()
        digest[name] = hash
      }
      END {
        if (bad) exit 1
        for (id in value) if (id ~ /^size / && !(substr(id, 6) in digest)) exit 1
        if (!(core in digest) && !(addon in digest)) exit 3
        if (!(core in digest) || !(addon in digest)) exit 1
        print value["version"], value["commit"], digest[core], digest[addon], \
          value["pi"], value["size " core], value["size " addon]
      }' "$stage/$sums"
  }
  absent() { fail "This release has no $platform packages. Choose another one or build from source."; }
  # v0.1.6 described itself in release.txt, and SHA256SUMS had no comments.
  # It had packages for x86_64 only.
  legacy() {
    [ "$platform" = linux-x86_64 ] || absent
    fetch release.txt
    [ -f "$stage/$sums" ] || return 0
    listed=$(LC_ALL=C awk '$2 == "release.txt"' "$stage/$sums")
    (cd "$stage" && printf '%s\n' "$listed" | sha256sum -c - >/dev/null 2>&1) ||
      fail 'The release description does not match its checksum.'
  }

  # Installed updates read data only, never a replacement shell script.
  if [ -n "$offline" ] && [ ! -e "$offline/$sums" ] && [ -e "$offline/release.txt" ]; then
    legacy
  else
    fetch "$sums"
    format=
    IFS= read -r format < "$stage/$sums" || fail "Invalid $sums."
    case $format in
      '# aeolus-release 1')
        describe > "$stage/release.txt" || case $? in
          3) absent ;;
          *) fail "Invalid $sums." ;;
        esac ;;
      '# aeolus-release '*) fail 'This release needs a newer installer. Use the command in the Aeolus README.' ;;
      *) legacy ;;
    esac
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

  source=$repo/download/v$version
  unpack() {
    file=$1
    archive=$stage/$file
    fetch "$file"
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
  if [ "$mode" != pi ]; then unpack "$core" "$core_sha" core; fi
  if [ "$mode" != core ]; then unpack "$addon" "$pi_sha" pi; fi
  runtime=$stage/core
  if [ "$mode" = pi ]; then runtime=$root/current; fi
  "$runtime/runtime/node" "$runtime/app/cli/installation.js" "$prefix" "$stage" "$mode" "$platform"
}
# The braces keep a cut inside this last command from dropping an option.
{
  install_aeolus "$@"
}
