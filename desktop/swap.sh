#!/bin/sh
# Swap versions with next to no gap: the new server copy is made and checked while the old one still
# answers, then app and server change over. Usage: swap.sh [path/to/new/Crew.app]
# For a try with throwaway things: CREW_SERVER_ROOT, CREW_PORT, CREW_CONFIG_DIR, CREW_APP="" (no app).
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(dirname "$here")"
root="${CREW_SERVER_ROOT:-$HOME/Library/Application Support/Crew/server}"
node="${CREW_NODE:-$(command -v node)}"
port="${CREW_PORT:-3300}"
app="${CREW_APP-$here/build/Crew.app}"
fresh="${1:-}"

"$here/release-server.sh"

# The new app is laid next to the old one first; the change itself is two renames.
if [ -n "$app" ] && [ -n "$fresh" ]; then
  if [ "${CREW_PRESERVE_RELEASES:-}" = 1 ]; then
    [ ! -e "$app.new" ] && [ ! -e "$app.old" ] || { echo "A previous app copy already exists; keeping it." >&2; exit 1; }
  else
    rm -rf "$app.new" "$app.old"
  fi
  ditto "$fresh" "$app.new"
  codesign --verify --strict "$app.new"
fi

now() { "$node" -e 'console.log(Date.now())'; }
answers() {
  code="$(curl -sk -m 1 -o /dev/null -w '%{http_code}' "https://127.0.0.1:$port/v1/state" || true)"
  [ "$code" != 000 ] && [ -n "$code" ]
}
# Only Crew's own server on this port is ever stopped.
running() {
  for pid in $(lsof -nP -t -iTCP:"$port" -sTCP:LISTEN 2>/dev/null); do
    case "$(ps -o command= -p "$pid")" in *gateway/server.mjs*) echo "$pid" ;; esac
  done
}
serve() {
  dir="$(cd "$root/$1" && pwd -P)"
  ( cd "$repo" && PATH="$(dirname "$node"):$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH" \
      nohup env -i HOME="$HOME" USER="${USER:-$(id -un)}" LOGNAME="${LOGNAME:-$(id -un)}" SHELL="${SHELL:-/bin/zsh}" TMPDIR="${TMPDIR:-/tmp}" LANG="${LANG:-en_US.UTF-8}" PATH="$PATH" \
      ${CREW_PORT:+CREW_PORT="$CREW_PORT"} ${CREW_CONFIG_DIR:+CREW_CONFIG_DIR="$CREW_CONFIG_DIR"} "$node" --max-semi-space-size=1 --max-old-space-size=160 --optimize-for-size --single-threaded-gc --v8-pool-size=1 \
      "$dir/gateway/server.mjs" </dev/null >/dev/null 2>&1 & ) </dev/null >/dev/null 2>&1
}
wait_up() {
  i=0
  while [ "$i" -lt "$1" ]; do
    answers && return 0
    sleep 0.1
    i=$((i + 1))
  done
  return 1
}

# The app first: its keeper must not start a second server in between.
if [ -n "$app" ]; then
  pkill -f "$app/Contents/MacOS/Crew" 2>/dev/null || true
  if [ -n "$fresh" ]; then
    [ -d "$app" ] && mv "$app" "$app.old"
    mv "$app.new" "$app"
  fi
fi

from="$(now)"
old="$(running)"
if [ -n "$old" ]; then
  kill $old
  i=0
  while [ -n "$(running)" ] && [ "$i" -lt 30 ]; do sleep 0.1; i=$((i + 1)); done
  left="$(running)"
  [ -z "$left" ] || kill -9 $left
fi
serve current
status=0
if wait_up 80; then
  echo "The new server answers. It was away for $(( $(now) - from )) ms."
else
  status=1
  stuck="$(running)"
  [ -z "$stuck" ] || kill -9 $stuck
  if [ -L "$root/previous" ]; then
    serve previous
    wait_up 100 && echo "The new server did not come up. The one before it is back after $(( $(now) - from )) ms." >&2
  else
    echo "The new server did not come up, and there is none before it." >&2
  fi
fi
if [ -n "$app" ]; then open "$app"; [ "${CREW_PRESERVE_RELEASES:-}" = 1 ] || rm -rf "$app.old"; fi
exit $status
