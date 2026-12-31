#!/bin/sh
# The slash list's and the drafts' rules. They live beside their views, so the views' file is cut at the first view.
set -e
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
{ echo 'import Foundation'; sed -n '/^\/\/\/ Half-written words survive/,/^\/\/\/ The small list above the field/p' Phone/Clean/CleanQueue.swift; } > "$tmp/rules.swift"
echo 'struct SlashCommand: Hashable { var name: String; var about: String; var hint: String? = nil; var source: String }' > "$tmp/command.swift"
sed -n '/^\/\/ Board assignment rule/,/^\/\/ End board assignment rule/p' Phone/Clean/RoomBoard.swift >> "$tmp/rules.swift"
xcrun swiftc -swift-version 5 -parse-as-library -o "$tmp/t" "$tmp/rules.swift" "$tmp/command.swift" Tests/PhoneLogicTests.swift
"$tmp/t"
