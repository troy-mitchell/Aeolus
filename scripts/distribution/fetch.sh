#!/usr/bin/env bash
# Put locked inputs into a cache. Each line of standard input has a SHA-256, a
# file name and a URL. A file under licenses/ needs no download.
# Usage: fetch.sh /absolute/cache < inputs
set -euo pipefail
licenses=$(dirname "$(realpath "$0")")/licenses
cache=$1
work=$(mktemp -d "$cache/.fetch.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
check() { printf '%s  %s\n' "$1" "$2" | sha256sum --check -; }
while read -r sha file url; do
  if [[ ! -e "$cache/$file" ]]; then
    if [[ -e "$licenses/$file" ]]; then
      cp "$licenses/$file" "$work/$file"
    else
      # A server can refuse for a while or end a transfer halfway. The pauses
      # double from one second, so the last attempt begins after four minutes.
      # A server that asks for a longer pause than the limit ends this at once.
      curl --proto '=https' --proto-redir '=https' --fail --show-error --silent \
        --location --retry 8 --retry-all-errors --retry-max-time 600 \
        --connect-timeout 20 --max-time 600 -o "$work/$file" "$url"
    fi
    check "$sha" "$work/$file"
    mv "$work/$file" "$cache/$file"
  fi
  check "$sha" "$cache/$file"
done
