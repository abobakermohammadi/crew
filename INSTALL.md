# INSTALL.md — Setup Guide for Coding Agents and People

This guide holds the technical details for installing, checking, and removing Crew on your own devices using your own accounts.

## Hard rules for installing agents

Never:
1. Ask the user for passwords, API keys, Apple ID credentials, pairing links, or tokens in chat.
2. Turn off or weaken OS security (Gatekeeper, SIP, Defender, SmartScreen, `sandbox-exec`, execution policies).
3. Change firewall rules yourself. Wait for the user to click Allow.
4. Push, publish, deploy, fork, open pull requests, or create repositories unless the user asks.
5. Print, log, or commit pairing links (`crew://pair?...`, `crew-machine://pair?...`, `crew-windows://pair?...`), tokens, keys, or certificates.
6. Edit any file listed in `android-kit/template/security.sha256` or add full-bypass permission flags.

## Ask the user first

1. Which devices do you want? (**Mac**, **Windows PC**, **iPhone / Apple Watch**, **Android**)
2. Same Wi-Fi only, or also away from home with **Tailscale**?

## What you need

- One coding tool with your own sign-in: **Claude Code** (`claude`), **Codex** (`codex`), **Antigravity** (`agy`), or **OpenCode** (`opencode`).
- **Node.js 22.13+** for the full stack (`chief/` uses `node:sqlite`; core gateway and Windows helper allow 20.12+).
- **`git`** on `PATH`.

Quick check: `node -v && git --version`

## Mac (server + desktop app)

Requirements: macOS 14+, Xcode Command Line Tools (`xcode-select -p || xcode-select --install`), Node.js 22.13+, `git`, `openssl`, at least 1.5 GB free disk space.

A free Apple account lets Xcode create an Apple Development certificate for signing (iPhone and Watch builds expire every 7 days), and when there is no Apple Development certificate in the keychain the agent stops and tells the user to sign into Xcode → Settings → Accounts instead of weakening signing.

Build:
```sh
cd desktop
# Optional if you have more than one certificate:
# export CREW_SIGN_ID="Apple Development: Your Name (YOURTEAMID)"
./build.sh
```

Public-copy notes:
- Replace `com.yourname` / `YOURTEAMID` placeholders in `desktop/build.sh`, `screen/build.sh`, `screen/Sources/CrewScreen/KeychainVault.swift`, `apple/Phone/Screen/ScreenIdentity.swift`, `apple/Shared/PCScreen.swift`, and `apple/Config/Local.example.xcconfig`.
- `desktop/build.sh` copies `../docs/refs/alfred-source/Alfred.assets`, which is excluded from the public copy; provide your own asset catalog there (or update line 27) before building from a public copy.

Where files go:
- App: `desktop/build/Crew.app` (`CrewHome` and `CrewNode` stored in `Info.plist`)
- Staged server copies: `~/Library/Application Support/Crew/server/<timestamp>/` (`current` / `previous` symlinks; override `CREW_SERVER_ROOT`)
- Config, tokens, TLS cert/key: `~/.config/crew/` (override `CREW_CONFIG_DIR`; `chmod 600`)
- Worktrees: `~/.crew/worktrees`

Run and pair:
- Recommended: open `desktop/build/Crew.app` (starts the gateway on port `3300`, override `CREW_PORT`).
- Gateway only: `node --max-semi-space-size=1 gateway/server.mjs`
- Optional LaunchAgent: copy `gateway/crew-gateway.plist.template` to `~/Library/LaunchAgents/local.crew.gateway.plist`, fill `__NODE__`, `__REPO__`, `__HOME__`, then `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.crew.gateway.plist`.
- Optional screen helper: `cd screen && ./build.sh` (builds `screen/build/Crew Screen.app`).
- Pair a device in `Crew.app` or via `node gateway/pair.mjs` (`--machine` for helper, `--windows` for Windows installer). Treat pairing links like passwords.

## Windows 10 / 11

Status: early version. Installing, starting, finding accounts and stopping were tried on a real Windows 11 PC. Everything it needs is in the zip; Node.js and git are not needed first.

What the agent does:
1. Check Releases at `https://github.com/abobakermohammadi/crew/releases` for a release containing `Crew-Windows-full.zip` and its published SHA-256.
2. If there is **no** release with `Crew-Windows-full.zip` yet, stop and tell the user clearly that no Windows release ZIP is published yet.
3. If there **is** one: download `Crew-Windows-full.zip`, verify its SHA-256 (`Get-FileHash -Algorithm SHA256 Crew-Windows-full.zip` must match the published hash), unpack it to a normal folder (not inside a ZIP viewer), and start **`Install Crew.cmd`**.

Notes:
- No admin rights, drivers, or Windows services.
- Installer uses `%~dp0runtime\node.exe`, then `%LOCALAPPDATA%\Crew\runtime\node.exe`, then `node.exe` on `PATH` (Node 20+; 22.13+ for Chief).
- To pack your own ZIP on a Mac: `node windows/pack.mjs /path/to/folder-with-node.exe-and-LICENSE`.
- Files live in `%LOCALAPPDATA%\Crew`, Start menu shortcut `Crew.lnk`, optional Startup entry `CrewHelper.vbs`.
- Revoke viewers: **`Forget Crew Viewers.cmd`**. Change paired Mac: `node install.mjs --pair`.
- Standalone mode binds `127.0.0.1:3300` until you enable phones in Settings > Devices.

## iPhone and Apple Watch

Requirements: Mac with full Xcode, iOS 18+ / watchOS 11+, your own Apple account, Team ID, and bundle prefix.

1. Copy `apple/Config/Local.example.xcconfig` to `apple/Config/Local.xcconfig` and set `DEVELOPMENT_TEAM` and `CREW_PREFIX`.
2. Update Keychain prefixes in `apple/Shared/PCScreen.swift` and `apple/Phone/Screen/ScreenIdentity.swift`.
3. Open `apple/Crew.xcodeproj`, confirm Signing & Capabilities for every target. Free Apple accounts re-sign every 7 days and cannot use Push Notifications (`aps-environment`) — remove Push Notifications if Xcode refuses it (Crew still works while open or on the same network).
4. Build and install on your iPhone (Watch follows), then scan the pairing code from Crew.

## Android

1. Inside Crew: **Settings > Devices > Make the Android app**. Crew copies `android-kit/` to a new folder and starts one chat that builds it.
2. Static check (no Android SDK needed): `bash android-kit/template/check.sh --no-gradle`
3. Full build (Java 17 + Android SDK): `bash android-kit/template/check.sh` — or push to your own private GitHub repository to run `apk.yml` and download the `crew-debug-apk` artifact.
4. To share your version back: press **Send it to Crew** inside Crew. It forks the repository without cloning, checks every commit and file for secrets and private names, leaves out build outputs, puts the app under `community/android/<name>/`, and opens a pull request.

## Away from home: Tailscale

1. At home Crew works on the same Wi-Fi without extra setup. Open **Use it away from home** in Crew (Settings > Devices) for the three-step check.
2. Install [Tailscale](https://tailscale.com/download) on your computer and phone (App Store or Play Store), sign in with the same account on both, and switch it on.
3. Free for personal use. Tailscale is another company; it connects your own devices, it does not see your chats. Already-paired phones learn the new address over the home connection with the same certificate (or Crew asks you to scan a new code).

## Check that it works

```sh
node --check gateway/server.mjs gateway/pair.mjs desktop/check-release.mjs windows/install.mjs windows/pack.mjs
bash android-kit/template/check.sh --no-gradle
node --test tools/public.test.mjs
cd gateway && npm test
cd chief && npm test
node --test rooms/test/*.test.mjs locker/test/*.test.mjs plugins/test/*.test.mjs windows/test/*.test.mjs
```

## Send it to Crew / From others

- **Send it to Crew** (Mac and Windows, own click only, refused inside `CREW_RUN` and from web pages): uses `gh` to fork without cloning, pushes `android/<name>` or `idea/<name>` to your fork (never force, never the main repo), and opens a pull request. If `gh` is missing or signed out, install/sign in via `https://cli.github.com` (`gh auth login`).
- **From others** (Settings, shown only when signed in as the repository owner): read-only list of open pull requests with a **Look at it** link to GitHub. Never merges or runs PR code.

## Uninstall

- **Mac:** quit Crew, optionally `launchctl bootout gui/$(id -u)/local.crew.gateway` and remove `~/Library/LaunchAgents/local.crew.gateway.plist`, then remove `desktop/build/Crew.app`, `screen/build/Crew Screen.app`, `~/Library/Application Support/Crew`, `~/Library/Application Support/Crew Browser`, and `~/.config/crew` (ask before deleting `~/.crew/worktrees`).
- **Windows:** close Crew and double-click **`Uninstall Crew.cmd`** (or run `.\uninstall.ps1`). Restart Windows first if Crew is still running.
- **Phone / Watch:** delete the app (and remove `apple/Config/Local.xcconfig` on Mac if cleaning up).

## When a step fails

| Symptom | Fix |
|---|---|
| `node:sqlite` error | Upgrade to Node.js 22.13+. |
| No Apple Development signing identity | Sign into Xcode → Settings → Accounts and create a free Apple Development certificate (or set `CREW_SIGN_ID`). |
| `desktop/build.sh` disk check fails | Free at least 1.5 GB on the disk holding `desktop/`. |
| Missing `docs/refs/alfred-source/Alfred.assets` | Public copy omits `docs/refs/`; add your own catalog or update line 27 of `desktop/build.sh`. |
| Phone cannot connect | Same Wi-Fi or both on Tailscale, computer awake, firewall approved by the user, re-pair after network changes. |
| Leaked pairing link or lost phone | Stop gateway, remove `~/.config/crew/token`, `devices.json`, `key.pem`, `cert.pem`, restart, re-pair. Windows: `Forget Crew Viewers.cmd`. |
| `check.sh` flags a security file | Restore it from git; never edit `security.sha256`. |
