#!/usr/bin/env bash
# Repeat a download whose tool gives up within seconds. The last of five
# attempts begins after two and a half minutes.
# Usage: retry.sh command [argument...]
for pause in 5 15 45 85; do
  "$@" && exit
  echo "Attempt failed, the next one is in $pause s: $*" >&2
  sleep "$pause"
done
exec "$@"
