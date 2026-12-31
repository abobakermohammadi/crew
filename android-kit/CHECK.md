# Checking

`bash check.sh` (add `--no-gradle` to skip the build):
1. the needed files are there,
2. SECURITY FILES are unchanged (checksums in `security.sha256`),
3. no TODO in the app's code, no pairing link or token or private address in the repository,
4. with an Android SDK (`ANDROID_HOME`): unit tests and a debug APK.

Without an SDK the Kotlin is not compiled here. GitHub does it: push to a private repository, Actions, "apk", download `crew-debug-apk`, open the APK on the phone and allow installing from that source once.

By hand on a phone: pair by QR; example data; a long command shows completely before Allow; turn the computer off and see that pages say so.
