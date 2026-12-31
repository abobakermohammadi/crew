---
name: crew-android
description: Build the Crew Android app from this kit, one step at a time. Use when asked to build, continue or fix the Android app.
---

# How to work

1. Start: `git init` if there is no repository. If a `template/` folder is still here, move it up once: `cp -R template/. . && rm -r template && git add -A && git commit -qm "start"`. Run `bash check.sh`.
2. Open `STEPS.md`. Take the first step without `[x]`. Do only that step.
3. Before writing a page, open `ui/Home.kt` (the example) and that page's part of `SPEC.md`.
4. `reference/` holds the iPhone app's Swift. Read **only the files your step names**, for words, order and behaviour; do not translate them line by line, and never read the rest. If `reference/` is missing, build from SPEC.md.
5. After the step: run its check. Green: mark the step `[x]` in STEPS.md, commit. Red: fix what the message says.

# Rules

- Files marked `SECURITY FILE` are finished. Never edit, move or delete them. `check.sh` fails if you do.
- Never an Allow for text that is not completely visible. Only `Safety.mayAllow` decides. No `maxLines`, no fixed height on a command that has an Allow button.
- No new library. No Google services, no analytics, no crash reporting. Everything needed is in `app/build.gradle.kts`.
- Colours and text styles only from `Crew` in `ui/Theme.kt`. Buttons only from `ui/Parts.kt`.
- Every page works with example data (the pairing page's "Try with example data").
- Every page that asks the computer shows: loading, empty, the error in plain words with "Try again", and old data marked as old. Never a blank page, never a silent `catch`.
- Words: short and plain, as written in SPEC.md.

# When stuck

- A compile error: read the first error only, fix it, run again. Three tries on the same error: make that part simpler (a plain Column, a plain Text) and note it in `NOTES.md`.
- No Android SDK here: that is normal. Run `bash check.sh`, commit, and let GitHub build (`.github/workflows/apk.yml`). Read its log, fix, push.
- Every route is already written (`net/Routes.kt`, `net/MoreRoutes.kt`, `net/RoomRoutes.kt`). Call those; never write your own request. A missing field: add it to the models file, with a default.
- Never ask the user. Decide, note, go on.
