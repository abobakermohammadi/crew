# Crew gateway

The server on the Mac that the watch and phone talk to. Plain Node (20 or newer), no packages.
It reads the agents' own session files (`own.mjs`), the `orca` CLI and the brain in `../brain`.

## Run

    node gateway/server.mjs      # port 3300
    node gateway/pair.mjs        # QR and crew:// link for the phone
    cd gateway && npm test

The first run makes `~/.config/crew/` with `token`, `key.pem` and `cert.pem`. The certificate is made once, because paired devices pin it. The pairing link holds the token, so treat it like a password.

Build the brain with `swift build -c release` in `brain/`. Without it everything works except voice.
Screen sharing is a separate part (`screen.mjs`, `screen-allow.mjs`, `../screen/`).

Overrides: `CREW_CONFIG_DIR`, `CREW_PORT`, `CREW_BRAIN`, `CREW_ORCA`.

## Teams

Workers are linked to leads only on recorded evidence: Claude's `subagents` folders, Codex's spawn record, Orca's pane and worktree lineage, and process ancestry (`ps`, plus `~/.claude/sessions/<pid>.json`). Anything uncertain is shown as its own lead. Only process names are read, except agy's `--model` value. Workers are read-only.

## Hands and share (MCP)

`mcp.mjs` gives agents two tools: `ask_for_hands` and `share`. Nothing registers it for you. To add it:

    claude mcp add --scope user crew -- node /full/path/to/crew/gateway/mcp.mjs
    codex mcp add crew -- node /full/path/to/crew/gateway/mcp.mjs

`ask_for_hands` can wait 30 minutes, so raise the client's tool timeout (Claude Code: `MCP_TOOL_TIMEOUT=1860000`; Codex: `tool_timeout_sec = 1860` under `[mcp_servers.crew]`). It uses `~/.config/crew/agent-token`, which works only from this Mac and only for these two tools. Limits: 3 open requests per project, 20 shares per project and 60 in all per hour.

## Feed

Built when opened, from: `share`, the `inbox` folder in the config folder, files sent with SendUserFile, and pull request or artifact links agents made. Picture copies and thumbnails live in the config folder (200 MB and 50 MB at most).

`POST /v1/feed/save {id, on}` keeps an item for good (500 at most); `GET /v1/feed?saved=1` lists those.
Sub-agents share their lead's MCP server, so a share or request is credited to a sub-agent only when exactly one transcript shows that same call at that moment.

## Voice warm-up and switches

`POST /v1/voice/warm` answers `{ok, warm}`: it loads the speech model (about 20 s the first time); ask again until `warm` is true. `/v1/voice` also returns `raw` and `engine`.

`~/.config/crew/gateway.json`: `{"chief": false}` turns Chief off; `"resting": {"codex": "why"}` marks a harness as resting (`{}` for none; the default says Codex is out of credits). Chief loads on the first phone request, so it costs nothing at rest.

Chief's locker is passed in only when `locker.key` (from `node locker/cli.mjs new-key`), `chief.json` `locker.chat` and a bot token (`locker.token`, else the Chief bot's) are all there. `POST /v1/chief/media` needs a `requestId` (query for a file, body for a link).

End to end: `node gateway/test/e2e/run.mjs` (fakes), `--real` (reads only), `--live-claude` (one throwaway session, run it yourself).

## Optional parts

`extras.mjs` hooks in `projects/` and `../chief/` once each has its `README.md` (restart the gateway after adding one). Without them their routes answer 404.

## Other machines

`node gateway/pair.mjs --machine` prints the link for a Windows helper. Protocol: `docs/MACHINE.md`.

## Footprint

With nobody connected the gateway looks at the session files once a minute and nothing else (with push set up it also looks at Orca every 5 minutes). The brain starts when the talk screen opens (`POST /v1/voice/warm`) or audio arrives, and quits after 3 idle minutes. Start node with `--max-semi-space-size=1` (`npm start` and the template do).

## Start at login

`crew-gateway.plist.template` is a LaunchAgent template. Nothing installs it for you.

1. Copy it to `~/Library/LaunchAgents/local.crew.gateway.plist`.
2. Replace `__NODE__` (`which node`), `__REPO__` (this repo's full path) and `__HOME__`.
3. `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.crew.gateway.plist`

Stop it with `launchctl bootout gui/$(id -u)/local.crew.gateway`.

## Push notifications (optional)

Without `~/.config/crew/apns.json` the gateway sends nothing. With an APNs key (`.p8`) from the Apple developer account:

    {
      "keyFile": "AuthKey_XXXXXXXXXX.p8",
      "keyId": "XXXXXXXXXX",
      "teamId": "YYYYYYYYYY",
      "bundleId": "com.example.crew"
    }

`keyFile` is relative to the config folder, or a full path. `bundleId` is the iPhone app's id. The watch topic is `<bundleId>.watch`; set `watchBundleId` if yours differs. Keep both files private (`chmod 600`).

The file is read on each notification, so no restart is needed. Notifications name the tool, project and a short title, never a command or chat text. Live Activity cards therefore cannot allow a command; open the app for that. Debug builds use Apple's sandbox, release builds production.

## Reset the token

If a phone or a pairing link is lost:

1. Stop the gateway.
2. `rm ~/.config/crew/token ~/.config/crew/devices.json`
3. Start it again and run `node gateway/pair.mjs`, then pair each device again.

Also remove `key.pem` and `cert.pem` if the key may have leaked.
