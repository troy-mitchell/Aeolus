#!/usr/bin/env bash
# Build an unsigned IPA for a device, or an app for the simulator.
# Usage: build-ios.sh device|simulator /absolute/output
#
# UNTESTED: no workflow runs this script and no release contains its output.
#
# The person who installs the IPA signs it with their own Apple ID. The
# simulator build keeps Xcode's local ad hoc signature, because the keychain
# refuses an app without one.
set -euo pipefail
export LC_ALL=en_US.UTF-8
umask 022
cd "$(dirname "$0")/.."
fail() { echo "$*" >&2; exit 1; }
[[ $# == 2 && $2 == /* && ($1 == device || $1 == simulator) ]] ||
  fail 'usage: build-ios.sh device|simulator /absolute/output'
[[ $(uname -s) == Darwin ]] || fail 'macOS with Xcode required'
# Devices use arm64. A simulator runs the architecture of its host.
arch=arm64
[[ $1 == device ]] || arch=$(uname -m)
[[ -d node_modules/expo ]] || fail 'Install the dependencies in app/ first'
target=$1
out=$2
xcode=$(xcodebuild -version | awk 'NR == 1 { print $2 }')
[[ $(printf '26.4\n%s\n' "$xcode" | sort -V | head -n 1) == 26.4 ]] ||
  fail "Expo SDK 58 needs Xcode 26.4 or newer, found $xcode"

export CI=1 EXPO_NO_TELEMETRY=1 NODE_ENV=production
export COCOAPODS_DISABLE_STATS=true
work=$(mktemp -d "${TMPDIR:-/tmp}/aeolus-ios.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$out"

node_modules/.bin/expo prebuild --platform ios --clean --no-install
(cd ios && pod install)

version=$(node -p 'require("../package.json").version')
expected() { node -p "require('./version.js').mobileVersion('$version').$1"; }

# Both builds must contain the same identity, network permission and bundle.
verify() {
  local app=$1 plist=$1/Info.plist
  read_plist() { plutil -extract "$1" raw -o - "$plist"; }
  [[ -x $app/Aeolus ]] || fail 'Missing executable'
  [[ $(lipo -archs "$app/Aeolus") == "$arch" ]] ||
    fail "Expected an $arch binary, found $(lipo -archs "$app/Aeolus")"
  [[ -s $app/main.jsbundle ]] || fail 'Missing JavaScript bundle'
  [[ $(read_plist CFBundleIdentifier) == io.github.troymitchell911.aeolus ]] ||
    fail 'Unexpected bundle identifier'
  [[ $(read_plist CFBundleShortVersionString) == "$(expected release)" ]] ||
    fail 'Unexpected version'
  [[ $(read_plist CFBundleVersion) == "$(expected code)" ]] ||
    fail 'Unexpected build number'
  [[ $(read_plist NSAppTransportSecurity.NSAllowsArbitraryLoads) == true ]] ||
    fail 'Cleartext HTTP is not permitted'
  # iOS ignores the permission above when this key exists.
  ! read_plist NSAppTransportSecurity.NSAllowsLocalNetworking >/dev/null 2>&1 ||
    fail 'NSAllowsLocalNetworking disables NSAllowsArbitraryLoads'
}

build() {
  xcodebuild -workspace ios/Aeolus.xcworkspace -scheme Aeolus \
    -configuration Release -derivedDataPath "$work/derived" \
    -quiet ARCHS="$arch" ONLY_ACTIVE_ARCH=YES "$@"
}

if [[ $target == device ]]; then
  build -sdk iphoneos -destination 'generic/platform=iOS' \
    -archivePath "$work/Aeolus.xcarchive" CODE_SIGNING_ALLOWED=NO archive
  mkdir "$work/ipa" "$work/check"
  mkdir "$work/ipa/Payload"
  cp -R "$work/Aeolus.xcarchive/Products/Applications/Aeolus.app" "$work/ipa/Payload/"
  ipa=$out/aeolus-ios-unsigned.ipa
  rm -f "$ipa"
  (cd "$work/ipa" && zip -qry "$ipa" Payload)
  # Check what a person will install, not the directory it came from.
  unzip -q "$ipa" -d "$work/check"
  app=$work/check/Payload/Aeolus.app
  verify "$app"
  [[ $(plutil -extract CFBundleSupportedPlatforms.0 raw -o - "$app/Info.plist") == iPhoneOS ]] ||
    fail 'Not a device build'
  [[ ! -e $app/embedded.mobileprovision ]] || fail 'Contains a provisioning profile'
  echo "$ipa $(stat -f%z "$ipa") bytes, version $version, Xcode $xcode"
else
  build -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' build
  app=$work/derived/Build/Products/Release-iphonesimulator/Aeolus.app
  verify "$app"
  codesign --verify "$app" || fail 'The simulator build is not signed'
  rm -rf "$out/Aeolus.app"
  cp -R "$app" "$out/"
  echo "$out/Aeolus.app, version $version, Xcode $xcode"
fi
