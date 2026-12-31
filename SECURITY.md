# Security

Crew is an early, local-first tool made for personal use across your own devices. It has **not** had an external security audit. This page summarizes what its safety walls actually do — and what they do **not** do — based on the component READMEs (`gateway/README.md`, `gateway/projects/README.md`, `chief/README.md`, `locker/README.md`, `rooms/README.md`, `windows/README.md`).

---

## 1. Network, Pairing, and Tokens

**What the walls do:**
- The gateway (`gateway/server.mjs`) serves HTTPS using a self-signed certificate (`cert.pem` and `key.pem`) generated once in `~/.config/crew/` with `chmod 600` permissions.
- Paired apps and the Windows helper pin the certificate's SHA-256 fingerprint instead of trusting system CAs or hostnames.
- Access uses separate tokens stored in `~/.config/crew/`:
  - `token`: owner token for the apps (`/v1/*`).
  - `machine-token`: works only on `/v1/machine/*` (Windows/remote helper). It cannot call owner routes.
  - `agent-token`: works only from the same Mac and only for the two MCP tools (`ask_for_hands` and `share`).
- Rate limiting blocks an address for 1 minute (`429`) after 10 wrong tokens in a minute.
- Optional APNs push notifications carry only the tool name, project name, and a short title — never commands or chat text. Live Activity cards cannot approve commands.

**What the walls do not do:**
- The gateway binds to `0.0.0.0:3300` by default on macOS so phones on the same Wi-Fi or Tailscale can reach it. There is no built-in firewall configuration.
- Anyone holding a `crew://`, `crew-machine://`, or `crew-windows://` pairing link has that token. Treat pairing links like passwords.
- The certificate stays valid for 10 years (`-days 3650`). If `key.pem` leaks, remove it and re-pair every device.

**Revoke and rotate tokens (Mac):**
```sh
rm ~/.config/crew/token ~/.config/crew/devices.json
# Also remove key.pem and cert.pem if the private key may have leaked:
# rm ~/.config/crew/key.pem ~/.config/crew/cert.pem
```
Restart the gateway and run `node gateway/pair.mjs` to pair each device again.

---

## 2. Running Coding Agents (`gateway/projects/`)

**What the walls do:**
- Tasks and messages are passed as argv arrays, never through a shell string.
- No full-bypass permission flags are added by default:
  - Claude Code uses `--permission-mode acceptEdits` for new sessions.
  - Codex uses `sandbox_mode="workspace-write"`.
  - Antigravity uses `--mode accept-edits --sandbox` (and is not resumed automatically by Crew).
- `gateway/projects/git.mjs` runs only a fixed list of git subcommands, disables repo hooks, and pushes only an exact commit to `refs/heads/crew/<name>` on `origin` (no force push, no tag push, no deletes, no other branches).
- Commits pushed by Crew are scanned for secrets first; a hit stops the push with no override, and a scan that cannot finish also stops the push.
- Worktree cleanup only removes worktrees Crew created under `~/.crew/worktrees` when clean, idle for 30+ minutes, on a `crew/` branch, and confirmed on the remote. It never deletes branches or uses `--force`.

**What the walls do not do:**
- Resuming a Claude Code session adds no permission flag, so it follows your existing Claude Code settings.
- If you set `CREW_ORCA_LAUNCH=1`, Orca applies its own permission flags (which may include full access).
- Git LFS files are not uploaded because repo hooks are disabled.
- Existing git logins and credential helpers are used as configured; Crew does not isolate your git credentials.
- Crew does not prevent an agent from doing damage inside the permissions you already granted its CLI tool.

---

## 3. Chief (`chief/`)

**What the walls do:**
- Chief routes (`send`, `media`, `config`, `memory`, `actions.run`) accept only the owner token (or the configured owner Telegram chat ID). Never `/agent/*` or `/v1/machine/*`.
- Forwarded messages are treated as data; voice transcripts only draft text.
- CLIs receive argv arrays, no shell, an empty working folder, and no API keys in their environment.
  - Claude: `--tools ""`, `--safe-mode`, no MCP, no settings.
  - Codex: user config ignored, read-only sandbox, shell and other tools disabled.
  - Antigravity: deny rules, plan mode, sandbox — excluded from automatic fallback order (`extras.mjs`) and never sent pictures or outside text.

**What the walls do not do:**
- Antigravity's deny rules are unproven.
- The optional API provider (`chief.json`) stays off unless you explicitly add a key and a `monthlyCapUsd`.
- Chief stores conversation, memory, ideas, and usage data as local JSON in `~/.config/crew/chief/`. Protect your home directory.

---

## 4. Rooms (`rooms/`)

**What the walls do:**
- Checks run inside a deny-by-default macOS `sandbox-exec` sandbox on a throwaway copy with no network access.
- Claude workers are walled by `sandbox-exec`: home is shut except the worktree, Claude's own state, and the signing keychain.
- Cloud workers are off (`allowCloud`).
- Pushing is off unless enabled on a **private** repo (`push: true`); branches never carry your unpushed commits.
- Tasks that change, remove, or weaken tests (in JS) or touch other languages' tests are held back for approval.

**What the walls do not do:**
- **Codex workers are not walled for reading** (Codex's own sandbox cannot run inside another). Codex blocks writes and network, but can read files on your Mac (including SSH keys and config files). Rooms require `allowCodexWorkers: true` and never push from Codex workers.
- Real `claude`, `codex`, and `agy` binaries have not yet been run end-to-end under these sandbox walls.
- A test helper not named like a test could be weakened without triggering the test-change guard.
- Tests that require network access, git, or unbundled package installs cannot run inside the sandbox.
- Earlier internal safety reviews noted remaining risks for unattended `npm test` checks and withdrawn work; review diffs before merging.

---

## 5. Windows Helper (`windows/`)

**What the walls do:**
- Runs under your normal Windows user account: no admin rights, no drivers, no services, no listening ports.
- Connects **out** to the Mac using certificate fingerprint pinning.
- Pairings are protected with Windows DPAPI for your current user in `%LOCALAPPDATA%\Crew`.
- Screen sharing requires per-device short-code verification and approval at the PC (`w` view, `c` view+control, Enter refuse).
- Every screen session starts in view-only mode. A visible bar shows who is viewing/controlling and offers **Stop**, which blocks new sessions for 10 minutes while the helper runs.
- Locking Windows or switching to a protected/UAC desktop ends sharing.
- **Forget Crew Viewers.cmd** revokes all viewers offline.
- Closing apps refuses anything under `C:\Windows`, system processes, other users' processes, and Crew itself.

**What the walls do not do:**
- **Not yet tested on a real Windows PC.** The C# capture helper (`CrewScreen.cs`) has only been read and tested against fakes. Treat it as experimental and test with dummy data first.
- While the PC cannot reach the Mac, a viewer removal made on the Mac waits until the PC reconnects. Use **Forget Crew Viewers.cmd** directly on the PC if a device is lost.
- The local web UI uses a loopback port and a separate browser profile; keep your Windows user account private.
- If upgrading from an older helper that predates screen sharing, restart the PC once so the old helper process stops.

---

## 6. Locker (`locker/`)

**What the walls do:**
- Encrypts files with AES-256-GCM and a per-file key (HKDF), random nonce per chunk. Telegram only sees `piece.bin` files, sizes, and times.
- Refuses known secret paths (`.env`, keys, `~/.config`, browser profiles) and obvious secret patterns.

**What the walls do not do:**
- The secret filter is a safety net, **not a guarantee**.
- Losing `locker.key` makes all stored copies permanently unreadable.
- `forget` deletes messages and removes the current index entry, but old index entries remain in git history and Telegram makes no guarantee about when deleted files are removed from its servers.

---

## 7. Telegram Mini App Relay (`relay/`)

**What the walls do:**
- Every user creates their own Telegram bot. The bot token stays only on the computer (Keychain/DPAPI) and never goes to the relay.
- Frames between the mini app and computer are end-to-end encrypted with WebCrypto (P-256 ECDH, HKDF, AES-256-GCM, monotonic counters, Ed25519 computer identity challenge + handshake signature).
- Telegram `initData` is sent only inside the encrypted channel and verified on the computer (HMAC, 5 minutes, linked owner id).
- New phones require matching 6 digits (with a full 256-bit commitment) and explicit confirmation on the computer; changed phone keys ask again.
- The mini app is limited to paired-phone routes only (`isPairedPhoneRoute`). Risky approvals (anything not clearly harmless reading, tests, or builds in the project folder) can be allowed only on the computer; text changes void approvals.
- Limits: 1 MB/frame, 1 computer + 2 phones/place, 3,000 frames/day/computer, daily whole-relay cap well under Cloudflare's free plan, per-IP daily cap on new places (salted daily hash only), 30-day inactivity wipe, and a global `RELAY_ENABLED` off switch.

**What the walls do not do (honest limit):**
- The mini app page itself is served by the relay's owner. Someone who breaks into that Cloudflare account could ship a modified page and see or do what the mini app itself can do (paired-phone routes only). The owner must enable two-step login. The code is open, and hashes of served files are in `relay/ASSET-SHA256.txt`. The CSP permits scripts only from the relay itself.
- The relay can see IP addresses and connection timing, though not bot tokens, Telegram ids, or message contents.
- The owner-only relay health controls are unfinished. The daily admission cap does not prevent requests after the cap from invoking the Worker and consuming the shared Cloudflare allowance.
- In the current gateway, the public approval snapshot does not establish the action’s tool and working directory. The relay therefore treats these approvals as risky and requires the computer.

---

## Reporting a Vulnerability

Please do not open public issues with tokens, pairing links, private logs, or exploit details against someone else's machine. Report security issues privately through GitHub's private vulnerability reporting on the repository (or contact the maintainer directly).
