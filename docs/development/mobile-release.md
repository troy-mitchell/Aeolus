# Mobile release

A stable release attaches `aeolus-android.apk` and `aeolus-ios-unsigned.ipa`.
The [Mobile workflow](../../.github/workflows/mobile.yml) builds both. The
Android file needs one permanent signing key. The iOS file is unsigned.
See the [user guide](../guide/mobile.md) for installation.

## Create the Android key once

Android installs an update only when it carries the signature of the
installed app. If you lose the key or its password, nobody can update.
Every user must uninstall the app and enter the connection again. Use one
key for every release and never use it for a test build.

Run this on a trusted machine with a JDK, outside any checkout. `keytool`
asks for a password and uses it for the keystore and the key. Choose a long
random one and save it in a password manager first.

```sh
umask 077
mkdir -p ~/aeolus-signing
cd ~/aeolus-signing
keytool -genkeypair -keystore aeolus-release.keystore -storetype PKCS12 \
  -alias aeolus-release -keyalg RSA -keysize 4096 -validity 10950 \
  -dname 'CN=Aeolus'
```

The certificate is valid for 30 years. Android recommends
[at least 25](https://developer.android.com/studio/publish/app-signing#considerations).
Everyone who has the APK can read the name in it.

Record the fingerprint. It is public and identifies the key.

```sh
keytool -exportcert -keystore aeolus-release.keystore -alias aeolus-release |
  sha256sum
```

Back up the keystore and the password in two places that do not depend on
this machine or on GitHub. GitHub never shows a stored secret again. Restore
a copy and repeat the fingerprint command before you rely on it.

## Store the four secrets

The release reads repository secrets of GitHub Actions. Run these commands
in the same directory with a [signed-in `gh`](https://cli.github.com/manual/gh_secret_set).
The two password commands ask for the value, so it stays out of the shell
history. Enter the same password for both.

```sh
repo=TroyMitchell911/Aeolus
base64 < aeolus-release.keystore |
  gh secret set AEOLUS_ANDROID_KEYSTORE_BASE64 --repo "$repo"
gh secret set AEOLUS_ANDROID_KEYSTORE_PASSWORD --repo "$repo"
gh secret set AEOLUS_ANDROID_KEY_PASSWORD --repo "$repo"
printf aeolus-release | gh secret set AEOLUS_ANDROID_KEY_ALIAS --repo "$repo"
gh secret list --repo "$repo"
```

GitHub hides each secret value in every log. An alias such as `aeolus`
would hide that word everywhere, so keep the longer one.

Anyone who can push a branch to the repository can write a workflow that
reads these secrets. Limit write access. Pull requests from forks get none.

## What a release does

[Publishing a stable tag](git-workflow.md#publish-a-stable-release) starts
the release. Its first job stops at once if a secret is missing and names
it. The Android job then writes the keystore to a private file outside the
checkout, builds, compares the certificate in the APK with the key and
removes the file, also after a failure. It never falls back to a test key.
The iOS job only builds the IPA. It receives no secret and starts no
simulator, so a slow one cannot hold up a release. [Run a test
build](#run-a-test-build) of the same commit before you create the tag.

Each job reports the SHA-256 of the file it checked. The publishing job
accepts exactly the two expected names with those hashes. It attaches them
with `SHA256SUMS-mobile`. `SHA256SUMS` lists only the Linux files, because
the installer reads it.

After the first release, compare its certificate with the recorded
fingerprint. `apksigner` is part of the Android SDK build tools.

```sh
apksigner verify --print-certs aeolus-android.apk
```

The build number comes from the [root version](../../app/version.js) and
grows with it. Android refuses to install a lower one over a higher one.

## Run a test build

Push a branch named `test/mobile-*` to GitHub. The same workflow builds
`aeolus-android-test.apk` and the IPA and keeps them as artifacts of the
run for five days. It creates a new Android key for each run, so uninstall
one test build before you install the next. Test builds read no secret.

```sh
git push "${remote:?Set the GitHub remote name}" HEAD:refs/heads/test/mobile-example
gh run list --repo TroyMitchell911/Aeolus --branch test/mobile-example
gh run download RUN_ID --repo TroyMitchell911/Aeolus
```

The iOS job of a test build also drives the app in a simulator and keeps
the log, screenshots and app messages as `ios-evidence`. It needs about an
hour. The hosted simulator can stall for a minute, so a failed flow runs once
more. A crash report of the app fails the job in any case. Delete the branch
afterwards. Follow the [test
matrix](testing.md#mobile-client) for a local Android build and the emulator.

GitHub can run out of macOS runners. It then cancels the waiting job with
**The job was not acquired by Runner**. Nothing was built. Rerun the failed
jobs later. The iOS job uses `macos-26-intel`, because the faster `macos-26`
was out of capacity for hours. Both build the same arm64 IPA. Until the iOS job succeeds, a release publishes nothing.

## Limits

- The IPA has never been installed on a real device. The simulator does not
  check signing, the device keychain or a VPN.
- CI does not start the APK. Run the emulator scenario before a release.
- Google plans to [require registered developers](https://developer.android.com/developer-verification/guides/faq)
  for apps from every source from 2027. Registration uses the package name
  and this signing key.
