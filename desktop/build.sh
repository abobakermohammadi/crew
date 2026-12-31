#!/bin/sh
set -eu
cd "$(dirname "$0")"
[ "$(df -k . | tail -1 | awk '{print $4}')" -ge 1572864 ] || exit 1

id="${CREW_SIGN_ID:-}"
[ -n "$id" ] || { [ -f .sign-identity ] && id="$(cat .sign-identity)"; } || true
[ -n "$id" ] || id="$(security find-identity -v -p codesigning | awk '/Apple Development/ {print $2; exit}')"
[ -n "$id" ] || { echo "No Apple Development signing identity in the keychain." >&2; exit 1; }

# Its own folder: tests are compiled differently, and sharing one made each start from zero.
swift build -c release -j 2 --scratch-path .build-app
bin="$(swift build -j 2 -c release --scratch-path .build-app --show-bin-path)/Crew"

app="build/Crew.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" build/Crew.iconset
[ -f build/icon.png ] && [ build/icon.png -nt icon.swift ] || swift icon.swift ../apple/Phone/Assets.xcassets/AppIcon.appiconset/AppIcon.png build/icon.png
icon=build/icon.png
for n in 16 32 128 256 512; do
  sips -z "$n" "$n" "$icon" --out "build/Crew.iconset/icon_${n}x${n}.png" >/dev/null
  sips -z "$((2*n))" "$((2*n))" "$icon" --out "build/Crew.iconset/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns build/Crew.iconset -o "$app/Contents/Resources/Crew.icns"
cp "$bin" "$app/Contents/MacOS/Crew"
cp ../web/hello.json "$app/Contents/Resources/hello.json"
# SwiftUI finds pictures by name only in a compiled catalog.
rm -rf build/Alfred.xcassets "$app"/Contents/Resources/Alfred*.png
cp -R Alfred.assets build/Alfred.xcassets
xcrun actool build/Alfred.xcassets --compile "$app/Contents/Resources" --platform macosx --minimum-deployment-target 14.0 >/dev/null
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleIconFile</key><string>Crew.icns</string>
    <key>CFBundleExecutable</key><string>Crew</string>
	<key>CFBundleIdentifier</key><string>com.yourname.crew.desktop</string>
	<key>CFBundleName</key><string>Crew</string>
	<key>CFBundlePackageType</key><string>APPL</string>
	<key>CFBundleShortVersionString</key><string>0.1</string>
	<key>CFBundleVersion</key><string>1</string>
    <key>NSMicrophoneUsageDescription</key><string>Dictate messages on this Mac.</string>
    <key>NSSpeechRecognitionUsageDescription</key><string>Show live words using on-device speech recognition.</string>
	<key>CrewHome</key><string></string>
	<key>CrewNode</key><string></string>
	<key>LSMinimumSystemVersion</key><string>14.0</string>
</dict>
</plist>
PLIST
# Where Crew's own server lives on this Mac.
/usr/libexec/PlistBuddy -c "Set :CrewHome $(cd .. && pwd)" -c "Set :CrewNode $(command -v node)" "$app/Contents/Info.plist"
codesign --entitlements Crew.entitlements --force --options runtime --timestamp=none --sign "$id" "$app"
codesign --verify --strict "$app"
echo "Built $PWD/$app"
# The server Crew starts: a checked copy, never the repository while somebody is writing in it.
./release-server.sh || echo "No new server copy. The one before it stays in use."
