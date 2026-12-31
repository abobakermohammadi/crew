#!/bin/sh
# A finished copy of Crew's server, checked before anything points at it, so a half written file in the
# repository can never take the server down. Keeps `current` and `previous`.
set -eu
repo="$(cd "$(dirname "$0")/.." && pwd)"
root="${CREW_SERVER_ROOT:-$HOME/Library/Application Support/Crew/server}"
node="${CREW_NODE:-$(command -v node)}"
mkdir -p "$root"

# One at a time.
mkdir "$root/.lock" 2>/dev/null || { echo "Another server copy is being made ($root/.lock)." >&2; exit 1; }
build="$(date +%Y%m%d-%H%M%S)-$$"
new="$root/.new-$build"
trap 'rm -rf "$new"; rmdir "$root/.lock"' EXIT

mkdir -p "$new"
for part in gateway rooms chief locker relay windows tools web $([ -d "$repo/plugins" ] && echo plugins); do
  rsync -a --exclude test --exclude node_modules --exclude .build --exclude '*.zip' "$repo/$part/" "$new/$part/"
done
# The Android kit goes whole: its own tests and scripts are part of it.
[ -d "$repo/android-kit" ] && rsync -a --exclude .git "$repo/android-kit/" "$new/android-kit/"
# The Swift the Android steps read, checked for anything private. Without it the server still goes.
[ -d "$new/android-kit" ] && { "$node" "$repo/gateway/android-reference.mjs" "$new/android-kit" || true; }
# Only the pinned native browser CLI for this gateway, never the npm cache or a profile.
engine="gateway/browser/node_modules/@agent-browser/cli-darwin-$("$node" -p process.arch)"
if [ -x "$repo/$engine/bin/agent-browser" ]; then
  mkdir -p "$new/$engine/bin" "$new/gateway/browser/node_modules/agent-browser"
  cp -p "$repo/$engine/bin/agent-browser" "$new/$engine/bin/"
  cp "$repo/gateway/browser/node_modules/agent-browser/LICENSE" "$new/gateway/browser/node_modules/agent-browser/"
else
  echo "Crew Browser unavailable. Install the locked gateway/browser dependency before release." >&2
fi
# Large or built things are linked, never copied.
for link in brain bar/build screen/build; do
  if [ -e "$repo/$link" ]; then
    mkdir -p "$(dirname "$new/$link")"
    ln -s "$repo/$link" "$new/$link"
  fi
done
: > "$new/.crew-release"

# The same code again is not a new copy, so `previous` stays a really older one.
if [ -L "$root/current" ] && diff -rq -x brain -x build "$new" "$(cd "$root/current" && pwd -P)" >/dev/null 2>&1; then
  echo "The server copy is already current."
  exit 0
fi

"$node" "$repo/desktop/check-release.mjs" "$new" || { echo "The server that runs now stays as it is." >&2; exit 1; }
mv "$new" "$root/$build"

# Each link changes in one step (rename), so there is no moment without a server folder.
point() {
  rm -f "$root/.link"
  ln -s "$2" "$root/.link"
  mv -fh "$root/.link" "$root/$1"
}
if [ -L "$root/current" ]; then point previous "$(readlink "$root/current")"; fi
point current "$build"

# Only copies this script made, and never the two in use.
if [ "${CREW_PRESERVE_RELEASES:-}" != 1 ]; then
for old in "$root"/*/; do
  old="${old%/}"
  name="${old##*/}"
  [ -L "$old" ] && continue
  [ -f "$old/.crew-release" ] || continue
  [ "$name" = "$(readlink "$root/current")" ] && continue
  [ -L "$root/previous" ] && [ "$name" = "$(readlink "$root/previous")" ] && continue
  rm -rf "$old"
done
fi
echo "Server copy $build is current."
