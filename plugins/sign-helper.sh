#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
: "${CREW_SIGN_IDENTITY:?Set the same signing identity as Crew}"
dest=${1:-"$PWD/CrewPluginKeychain"}
tmp=$(mktemp -d "$(dirname "$dest")/helper.XXXXXXXX")
trap 'rm -f "$tmp/helper"; rmdir "$tmp"' EXIT
/usr/bin/xcrun swiftc -O Keychain.swift -o "$tmp/helper"
/usr/bin/codesign --force --options runtime --sign "$CREW_SIGN_IDENTITY" "$tmp/helper"
mv "$tmp/helper" "$dest"
