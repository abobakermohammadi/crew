# Crew

Watch, chat with, and approve your AI coding agents from your Mac, Windows PC, or phone — everything runs on your own devices with your own tool logins.

> **Early version.** Made for two people, so rough edges are expected. No Crew account, no cloud relay, no tracking.

## Install

Copy the setup prompt from [abobakerbuilds.com/crew](https://abobakerbuilds.com/crew), or tell your coding agent:

> Install Crew from github.com/abobakermohammadi/crew

Your agent will read [`INSTALL.md`](INSTALL.md), ask which devices you use, and set up only what you need.

## Devices

- **Mac** — Built on your Mac with `desktop/build.sh` (free Apple certificate works; see [`INSTALL.md`](INSTALL.md)).
- **Windows** — Downloads `Crew-Windows-full.zip` from Releases when available, checks its sha256, unpacks, and runs `Install Crew.cmd`.
- **Phone** — Scan the code in Crew for iPhone and Apple Watch, or press **Make the Android app** inside Crew.

**Away from home:** At home Crew works on the same Wi-Fi without it.
Open **Use it away from home** in Crew (Settings > Devices) to set up Tailscale on your computer and phone with the same account.
Free for personal use. Tailscale is another company; it connects your own devices, it does not see your chats.

**Made something better?** Press **Send it to Crew** inside Crew to share your Android app or an idea as a pull request. See [`CONTRIBUTING.md`](CONTRIBUTING.md).

## More

- Technical setup, checks, and uninstall: [`INSTALL.md`](INSTALL.md)
- Privacy and security limits: [`SECURITY.md`](SECURITY.md)
- Third-party notices: [`THIRD_PARTY.md`](THIRD_PARTY.md)
- License: MIT — [`LICENSE`](LICENSE)
