# Borrowed

## T3 Code (MIT) - https://github.com/pingdotgg/t3code, read at commit 1430533

`usage.mjs` follows how T3 Code counts usage, rewritten in plain JavaScript:
`apps/server/src/provider/Drivers/claudeUsage.ts` (Claude token classes, once-only key, advisor calls),
`codexUsage.ts` (Codex classes, forked history, request records) and `antigravityUsageReader.ts`
(the protobuf field numbers in Antigravity's conversation files).

MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## qrcode-terminal (Apache 2.0) - https://github.com/gtanner/qrcode-terminal

`vendor/qrcode-terminal/` (library and its QR code vendor files, license inside), for the QR in `pair.mjs`.

## T3 Code (MIT) - turn checkpoints
`checkpoints.mjs` follows the idea of `apps/server/src/vcs/checkpointCaptureIndex.ts` and
`checkpointTargetedRestore.ts` (a scratch index and private refs, only touched paths put back), written anew.

## T3 Code (MIT) - terminal links
The idea of clickable `file:line` in the terminal (`packages/terminal-ghostty/src/links.ts`) is in
`desktop/Sources/TerminalLinks.swift`; SwiftTerm finds the links, the code is new.

## Orca and T3 Code (MIT) - usage limits
`limithold.mjs` follows the idea of holding messages at a limit and going on after the reset
(`use-usage-limit-holds-queue.ts`, `usageLimitRecovery.ts`), written anew.

## Crew Browser

[agent-browser](https://github.com/vercel-labs/agent-browser) 0.45.1 by Vercel Labs
(Apache-2.0) supplies the session daemon and Chrome launcher. The server release copies
the matching native executable and the package's LICENSE. Google Chrome is supplied by the Mac.
The optional test comparison uses a separately installed local Playwright MCP (Microsoft, Apache-2.0).

## simple-icons (CC0 1.0) - https://github.com/simple-icons/simple-icons

Connector SVG paths and official brand hex colours in `web/plugins.mjs` and
`apple/Shared/ServiceMarks.swift` (CC0 1.0 Universal, public domain dedication).
Services not in simple-icons (Canva, Slack, Higgsfield) render their first letter in their brand colour.
