#!/bin/sh
# Builds and signs screen/build/Crew Screen.app. The same signing identity every time, so
# Screen Recording and Accessibility permissions survive a rebuild.
set -eu
cd "$(dirname "$0")"

id="${CREW_SIGN_ID:-}"
[ -n "$id" ] || { [ -f .sign-identity ] && id="$(cat .sign-identity)"; } || true
[ -n "$id" ] || id="$(security find-identity -v -p codesigning | awk '/Apple Development/ {print $2; exit}')"
[ -n "$id" ] || { echo "No Apple Development signing identity in the keychain." >&2; exit 1; }

swift build -c release -j 2
bin="$(swift build -c release --show-bin-path)/CrewScreen"

app="build/Crew Screen.app"
mkdir -p "$app/Contents/MacOS"
cp "$bin" "$app/Contents/MacOS/CrewScreen"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleExecutable</key><string>CrewScreen</string>
	<key>CFBundleIdentifier</key><string>com.yourname.crew.screen</string>
	<key>CFBundleName</key><string>Crew Screen</string>
	<key>CFBundlePackageType</key><string>APPL</string>
	<key>CFBundleShortVersionString</key><string>0.1</string>
	<key>CFBundleVersion</key><string>1</string>
	<key>LSMinimumSystemVersion</key><string>14.0</string>
	<key>LSUIElement</key><true/>
</dict>
</plist>
PLIST
codesign --force --options runtime --timestamp=none --sign "$id" "$app"
codesign --verify --strict "$app"
printf '%s\n' "$id" > .sign-identity
echo "Built $PWD/$app"
