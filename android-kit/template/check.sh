#!/usr/bin/env bash
# What can be checked without an Android SDK, and the build when there is one. See CHECK.md.
set -u
cd "$(dirname "$0")"
bad=0
fail() { echo "FAIL: $1"; bad=1; }
src=app/src/main/java/com/crew/app
for f in net/MoreRoutes.kt net/RoomRoutes.kt notify/Watcher.kt notify/Counts.kt notify/CrewWidget.kt voice/Recorder.kt MainActivity.kt security/Pairing.kt security/Pin.kt security/TokenStore.kt security/Safety.kt net/Gateway.kt net/Addresses.kt net/Models.kt net/Routes.kt data/Store.kt ui/Home.kt ui/App.kt; do
  [ -f "$src/$f" ] || fail "missing $src/$f"
done
if command -v sha256sum >/dev/null; then sha=(sha256sum); else sha=(shasum -a 256); fi
"${sha[@]}" -c security.sha256 >/dev/null 2>&1 || fail "a SECURITY FILE was changed. Put it back: git checkout $(git rev-list --max-parents=0 HEAD 2>/dev/null | tail -1) -- $(awk '{print $2}' security.sha256 | tr '\n' ' ')"
grep -rn "TODO\|FIXME" app/src/main && fail "TODO left in the app"
# Pairing links carry the token; private and Tailscale addresses belong to someone.
grep -rInE "crew://pair\?d=[A-Za-z0-9_-]{40,}|(^|[^0-9.])(10\.[0-9]+|192\.168|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7]))\.[0-9]+\.[0-9]+" . --exclude-dir=.git --exclude-dir=build --exclude-dir=.gradle --exclude-dir=reference --exclude=check.sh && fail "a token or private address is in the repository"
grep -rn "Log\.\|println(" app/src/main && fail "no logging in the app (a token could slip into it)"
if [ "${1:-}" != "--no-gradle" ]; then
  if [ -n "${ANDROID_HOME:-}" ] || [ -f local.properties ]; then
    ./gradlew --no-daemon testDebugUnitTest assembleDebug || fail "the build or a test failed"
  else
    echo "No Android SDK here: not compiled. GitHub builds it (.github/workflows/apk.yml)."
  fi
fi
[ $bad = 0 ] && echo "OK"
exit $bad
