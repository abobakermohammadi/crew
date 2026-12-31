# Crew for Windows

The Crew app connects to your Mac through a local helper. Only the PC itself can reach the app on a random loopback port. Setup uses your Windows account, with no admin rights, downloads, services or drivers.

## Install

1. Extract the whole Crew-Windows.zip folder on Windows 10 or 11. Get Node.js LTS (20 or newer) from https://nodejs.org if needed.
2. On your Mac open Crew, "Connect your Windows PC", and copy the connection line. Double-click **Install Crew.cmd** on the PC and paste it at the hidden prompt. The one line is all it needs; it works like a password.
3. The installer then asks two short things (start with Windows, show this PC on your Mac) and, if one of your apps wants to see the screen, asks for each. Older `crew://` and `crew-machine://` lines still work.
4. For screen sharing, compare each code with the one the device itself shows. Type **w** to allow viewing, **c** for viewing and control, or Enter to refuse a new device. Check the printed PC code on the first connection.
5. Open **Crew** from Start. Keep your Mac awake and on the same network or Tailscale. Edge or Chrome uses a separate Crew profile. If neither is available, Crew opens in the default browser. If the shortcut is blocked, run `node "%LOCALAPPDATA%\Crew\helper.mjs" --open`.

Rerun setup to manage devices. **Forget Crew Viewers.cmd** revokes all viewers offline. Run `node install.mjs --pair` to change Macs. Close the Crew window before **Uninstall Crew.cmd**. It stops the helper and removes Crew's files, browser profile and shortcuts. If upgrading from a helper that predates screen sharing, restart the PC once.

Open the screen from Health in Crew on your Mac or iPhone. A small bar on the primary display shows viewing or control. Stop ends sharing and blocks new sessions for ten minutes while the helper runs. Locking the PC or switching to the protected desktop ends sharing. Handle admin prompts and unlocking in person. Paste sends Unicode input directly, without touching the clipboard. Try harmless text before signing in. This build has not been tried on Windows.

## Projects

The projects screen can start and move sessions on this PC. It needs `git` on PATH with a login that can push, and the repo already cloned. Repos are found in `%USERPROFILE%\Work\Active` and wherever a recent session worked. Crew only pushes branches named `crew/...`.

## Health and close

While your phone is watching, the PC sends CPU, memory, disk, battery, the hungriest apps and stuck processes.
- Temperature appears only if you already run LibreHardwareMonitor (its "Remote Web Server", port 8085). Crew installs nothing.
- Close asks the app's window to close. Force is a second, separate request. A background program with no window needs force.
- Never closed are anything under `C:\Windows`, system processes, other users' processes and Crew itself.

## Good to know

- Files, pairing and log are in `%LOCALAPPDATA%\Crew`. Windows protects both pairings with DPAPI for your user. Keep this directory private. The log has no message text.
- You can message a session that is finished or quiet. Workers are read-only. The Windows app can answer Mac permission requests in Working now. Check the complete command first.
- A message runs `claude -p --resume` or `codex exec resume` in that session's folder. Codex runs with `workspace-write`. If the session is also open in a terminal, that window will not show the new turn until you resume it there.
- Developers can refresh shared modules with `node windows/bundle.mjs` and build the ZIP on the Mac with `node windows/pack.mjs`. See docs/WINDOWS-SCREEN.md and docs/DESIGN.md in the repo.
