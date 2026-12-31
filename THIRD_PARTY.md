# Third-Party Notices

This file collects third-party code, assets, prior-art references, unclear items, and trademark notices for Crew.

All third-party code included directly in this repository is under MIT, Apache-2.0, or CC0-1.0, as noted below. Anything whose license or origin is not yet clearly licensed is listed plainly under [Unclear or Needs Review](#unclear-or-needs-review).

---

## Included Third-Party Code and Assets

### SwiftTerm (MIT License)

Location: `desktop/Vendor/SwiftTerm/` (full notice in `desktop/Vendor/SwiftTerm/LICENSE`).

```
Copyright (c) 2019-2026 Miguel de Icaza (https://github.com/migueldeicaza)
Copyright (c) 2017-2019, The xterm.js authors (https://github.com/xtermjs/xterm.js)
Copyright (c) 2014-2016, SourceLair Private Company (https://www.sourcelair.com)
Copyright (c) 2012-2013, Christopher Jeffrey (https://github.com/chjj/)
Copyright (c) 2016 Ryan L McIntyre (Powerline Extra Symbols flame silhouette, https://github.com/ryanoasis/powerline-extra-symbols)

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### qrcode-terminal (Apache-2.0) and QRCode for JavaScript (MIT)

Location: `gateway/vendor/qrcode-terminal/` (used for terminal QR output in `gateway/pair.mjs`).
Full Apache License 2.0 text and embedded notice are preserved in `gateway/vendor/qrcode-terminal/LICENSE`.

- `qrcode-terminal` — https://github.com/gtanner/qrcode-terminal — Apache License 2.0.
- `vendor/QRCode` — QRCode for JavaScript, Copyright (c) 2009 Kazuhiko Arase (http://www.d-project.com/), MIT License. Modified for Node and refactored inside `qrcode-terminal`.
- The word "QR Code" is a registered trademark of DENSO WAVE INCORPORATED (http://www.denso-wave.com/qrcode/faqpatent-e.html).

### simple-icons (CC0-1.0)

Location: connector SVG paths and brand hex colours in `web/plugins.mjs`, `apple/Shared/ServiceMarks.swift`, `desktop/Sources/ServiceMarks.swift`, `desktop/Sources/ServiceIcon.swift`, and `apple/Phone/Clean/CleanPlugins.swift`.

- https://github.com/simple-icons/simple-icons — CC0 1.0 Universal (public domain dedication).
- Services not in simple-icons (Canva, Slack, Higgsfield) render their first letter in their brand colour instead of a logo path.

---

## Optional External Dependencies (Not Vendored in Source)

### agent-browser (Apache-2.0)

- https://github.com/vercel-labs/agent-browser — version `0.45.1` by Vercel Labs, Apache-2.0.
- Declared in `gateway/browser/package.json` and `gateway/browser/package-lock.json` (all `@agent-browser/cli-*` platform packages are listed as `Apache-2.0` in the lockfile).
- Used for the optional Crew Browser feature on macOS; `desktop/release-server.sh` copies the matching native binary and its `LICENSE` only if already installed locally. Google Chrome is supplied by the user's Mac.

### Playwright MCP (Apache-2.0)

- Optional test comparison referenced in `gateway/browser/compare.mjs` (Microsoft, Apache-2.0). Separately installed; not bundled.

### Node.js (MIT and bundled third-party licenses)

- `windows/pack.mjs` can optionally pack a user-supplied `node.exe` (SHA-256 pinned in `windows/pack.mjs`) alongside Node.js's own `LICENSE` file. Node.js is not vendored in the repository.

### Android Template Dependencies (Fetched by Gradle)

Declared in `android-kit/template/app/build.gradle.kts` (not vendored in this repository):

- `androidx.compose:compose-bom:2024.09.00`, `material3`, `activity-compose:1.9.2`, `lifecycle-runtime-compose:2.8.6` (Google / AndroidX)
- `org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3`, `kotlinx-coroutines-android:1.8.1` (JetBrains)
- `com.journeyapps:zxing-android-embedded:4.3.0` (JourneyApps)
- `junit:junit:4.13.2` (`testImplementation` only)

---

## Ideas and Prior Art (Rewritten, No Code Copied)

### T3 Code (MIT License)

Source: https://github.com/pingdotgg/t3code (read at commit `1430533`).

- Usage counting (`gateway/usage.mjs`) follows `claudeUsage.ts`, `codexUsage.ts`, and `antigravityUsageReader.ts`.
- Turn checkpoints (`gateway/checkpoints.mjs`) follow `checkpointCaptureIndex.ts` and `checkpointTargetedRestore.ts`.
- Clickable `file:line` links (`desktop/Sources/TerminalLinks.swift`) follow the idea of `packages/terminal-ghostty/src/links.ts`.
- Holding messages at usage limits (`gateway/limithold.mjs`) follows `usageLimitRecovery.ts`.
- Stop guard / double-Escape (`desktop/Sources/Keys.swift`) follows `ComposerPrimaryActions.tsx`.
- Question and plan cards (`desktop/Sources/Ask.swift`) follow `ProposedPlanCard.tsx`.
- Browser element-picking interaction ideas in Crew Browser.
- Temporary git index snapshotting, non-prompting git env vars, and disabling repo hooks (`gateway/projects/`), following `HandoffGit.ts`.

```
MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Orca (MIT License)

Source: https://github.com/stablyai/orca.

- Per-account folder pattern (`gateway/projects/logins.mjs`), usage-limit hold ideas (`gateway/limithold.mjs`), double-Escape stop guard (`desktop/Sources/Keys.swift`), question card (`desktop/Sources/Ask.swift`), and Grab-mode browser annotations.

```
MIT License

Copyright (c) Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Hermes Agent (MIT License)

Source: https://github.com/NousResearch/hermes-agent.

- Resting a spent account until reset with growing waits (`agent/fallback_cooldown.py`) and background review proposing memories/skills (`agent/background_review.py`), reimplemented in `chief/`.

```
MIT License

Copyright (c) 2025 Nous Research
```

*(Note: full MIT license text is identical to the notice above; check upstream repository for any additional copyright lines.)*

### Other Prior Art (No Code Copied)

- `mirador` (https://github.com/arniesaha/mirador, MIT) and `farhand` (https://github.com/roalexandru/farhand, Apache-2.0): macOS capture, encoding, and input approaches studied for `screen/`.
- `macmon` (https://github.com/vladkens/macmon, MIT) and `stats` (https://github.com/exelban/stats, MIT): IOKit HID temperature reading studied for `bar/` (which is excluded from the public copy).

---

## Unclear or Needs Review

These items are **not** confirmed as MIT, Apache-2.0, or CC0 in the repository and need owner verification before any public release:

1. **Alfred character artwork** (`apple/Phone/Assets.xcassets/Alfred/`, `apple/Watch/Assets.xcassets/Alfred/`, `apple/Phone/Assets.xcassets/LaunchAlfred.imageset/`, `web/Body.png`, `web/EyeL.png`, `web/EyeR.png`, and `docs/refs/alfred-source/`): `desktop/THIRD_PARTY.md` states these come from the owner's separate app artwork. No open-source license file is attached.
2. **Mac desktop build dependency on `docs/refs/alfred-source/Alfred.assets`**: `desktop/build.sh` copies this folder at build time, even though `docs/` is excluded from the public copy. Needs either an open-licensed asset set inside `desktop/` or a build fallback.
3. **App icons** (`apple/Phone/Assets.xcassets/AppIcon.appiconset/AppIcon.png`, `apple/Watch/Assets.xcassets/AppIcon.appiconset/AppIcon.png`, `windows/Crew.ico`): generated from internal design SVG; confirm rights before distributing under MIT.
4. **Pixel creatures** (`desktop/Sources/Sprites.swift` and `apple/Shared/`): sprites include shapes resembling third-party tool mascots (such as Anthropic's Clawd). Replace with original characters or verify permissions before public distribution.
5. **Android Gradle wrapper binary** (`android-kit/template/gradle/wrapper/gradle-wrapper.jar`): binary jar with no accompanying license file inside `android-kit/template/`. Confirm and add Gradle's Apache-2.0 notice if distributing the jar, or let users generate it.
6. **JUnit test dependency** (`junit:junit:4.13.2` in `android-kit/template/app/build.gradle.kts`): fetched at test time by Gradle, not vendored. Confirm whether EPL-1.0 is acceptable for a test-only external dependency (it is not MIT, Apache-2.0, or CC0).
7. **Voice engine (`brain/`, excluded from public copy)**: internal notes (`docs/parked-public-version.md`) flag a GPL-3.0 component (`TinyASR`). It is intentionally excluded from the public copy.
8. **Code adapted from the owner's private project**: `chief/THIRD_PARTY.md` notes reset-time parsing, `claude` flags, and memory rules adapted from the owner's private codebase. Confirm the owner holds sole rights to license those parts under MIT.
9. **Provider terms for running subscriptions**: `docs/PUBLIC-READY.md` notes that running users' Claude plans through another app has restrictions under Anthropic's commercial terms (OpenAI's and Google's terms were not yet checked). Confirm with each provider before distributing prebuilt apps or claiming official compatibility.

---

## Trademarks

All product names, company names, and logos mentioned or displayed in Crew belong to their respective owners and are used only for identification (to show which tools or services a user can connect). Crew is an independent project and is not affiliated with, endorsed by, or sponsored by any of them.

This includes: Anthropic, Claude, Claude Code, OpenAI, Codex, Google, Antigravity, Gmail, Google Drive, Google Calendar, Apple, Mac, macOS, iPhone, Apple Watch, Xcode, Windows, Android, Tailscale, GitHub, Notion, Supabase, Figma, Linear, Cloudflare, Netlify, Render, Vercel, Resend, Postiz, ElevenLabs, Canva, Slack, Stripe, Sentry, Atlassian, Intercom, Webflow, Higgsfield, and OpenCode. "QR Code" is a registered trademark of DENSO WAVE INCORPORATED.
