#!/usr/bin/env bash
# Build a signed release APK with the JavaScript bundle inside.
# Usage: build-android.sh /absolute/output
#
# A production key (AEOLUS_ANDROID_KEYSTORE, _KEYSTORE_PASSWORD, _KEY_ALIAS,
# _KEY_PASSWORD) produces aeolus-android.apk. Otherwise the same variables
# with AEOLUS_ANDROID_TEST_ select a disposable key, and the file name says
# so. Android refuses an update signed with a different key, so nothing here
# falls back from one to the other.
set -euo pipefail
export LC_ALL=C
umask 022
cd "$(dirname "$0")/.."
fail() { echo "$*" >&2; exit 1; }
[[ $# == 1 && $1 == /* ]] || fail 'usage: build-android.sh /absolute/output'
[[ -n ${ANDROID_HOME:-} && -d ${ANDROID_HOME:-} ]] || fail 'Set ANDROID_HOME'
[[ -d node_modules/expo ]] || fail 'Install the dependencies in app/ first'
out=$1

prefix=AEOLUS_ANDROID_TEST
name=aeolus-android-test.apk
for part in KEYSTORE KEYSTORE_PASSWORD KEY_ALIAS KEY_PASSWORD; do
  production=AEOLUS_ANDROID_$part
  [[ -z ${!production:-} ]] || { prefix=AEOLUS_ANDROID; name=aeolus-android.apk; }
done
for part in KEYSTORE KEYSTORE_PASSWORD KEY_ALIAS KEY_PASSWORD; do
  value=${prefix}_$part
  [[ -n ${!value:-} ]] || fail "Set $value"
  export "AEOLUS_$part=${!value}"
done
[[ -f $AEOLUS_KEYSTORE ]] || fail "Missing ${prefix}_KEYSTORE file"

export CI=1 EXPO_NO_TELEMETRY=1 NODE_ENV=production
node_modules/.bin/expo prebuild --platform android --clean --no-install
cd android
# The wrapper downloads Gradle and gives up at the first refusal. Gradle asks a
# repository three times within three seconds. Eight times take two minutes.
../../.github/retry.sh ./gradlew --no-daemon --version
./gradlew --no-daemon --max-workers="${AEOLUS_GRADLE_WORKERS:-4}" \
  -Dorg.gradle.internal.repository.max.tentatives=8 assembleRelease
cd ..

apk=android/app/build/outputs/apk/release/app-release.apk
[[ -s $apk ]] || fail 'Gradle produced no signed release APK'
tools=$(printf '%s\n' "$ANDROID_HOME"/build-tools/* | sort -V | tail -n 1)
"$tools/apksigner" verify --min-sdk-version 24 "$apk" || fail 'Invalid signature'
certificate() { sed -n 's/^.*SHA-256 digest: \([0-9a-f]*\)$/\1/p' | head -n 1; }
signed=$("$tools/apksigner" verify --print-certs "$apk" | certificate)
expected=$(keytool -exportcert -keystore "$AEOLUS_KEYSTORE" \
  -storepass:env AEOLUS_KEYSTORE_PASSWORD -alias "$AEOLUS_KEY_ALIAS" 2>/dev/null |
  sha256sum | cut -d' ' -f1)
[[ -n $signed && $signed == "$expected" ]] || fail 'Signed with an unexpected key'

badging=$("$tools/aapt2" dump badging "$apk")
expect() { grep -q "$1" <<<"$badging" || fail "Unexpected APK: $2"; }
version=$(node -p 'require("../package.json").version')
code=$(node -p 'require("./version.js").mobileVersion(require("../package.json").version).code')
expect "^package: name='io.github.troymitchell.aeolus' versionCode='$code' versionName='$version'" identity
expect "^native-code: 'arm64-v8a'" architecture
! grep -q "^application-debuggable" <<<"$badging" || fail 'Unexpected APK: debuggable'
manifest=$("$tools/aapt2" dump xmltree --file AndroidManifest.xml "$apk")
grep -q 'usesCleartextTraffic.*=true' <<<"$manifest" || fail 'Cleartext is not permitted'
grep -q 'allowBackup.*=false' <<<"$manifest" || fail 'Backup is not disabled'
files=$(jar tf "$apk")
grep -qx assets/index.android.bundle <<<"$files" || fail 'Missing JavaScript bundle'
for font in InstrumentSans.ttf instrument-license.txt; do
  grep -qxF "assets/fonts/$font" <<<"$files" || fail "Missing display font asset $font"
done
# Expo ships one, and only package.json keeps it out. Anything that creates or
# extends a web view refers to this type, which the minifier cannot rename.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
(cd "$work" && jar xf "$OLDPWD/$apk")
! grep -qa 'Landroid/webkit/WebView;' "$work"/classes*.dex || fail 'Contains a web view'

mkdir -p "$out"
install -m644 "$apk" "$out/$name"
echo "$out/$name $(stat -c%s "$out/$name") bytes, version $version ($code), certificate $signed"
