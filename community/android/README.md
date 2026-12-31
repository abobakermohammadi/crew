# Community Android apps

This folder holds Android versions of Crew built and shared by people using the Android kit.

## How to share yours

1. Make your Android app in Crew (**Settings > Devices > Make the Android app**).
2. Try it on your phone.
3. Click **Send it to Crew**.

Crew leaves out build folders (`build/`, `.gradle/`, `.apk`, `.aab`, `local.properties`, `download/`), checks every file for secrets and private names, and opens a pull request placing your copy under `community/android/<name>/`.

## What belongs here

- One subfolder per submission: `community/android/<name>/`
- A short note saying what phone you tried it on and what does not work yet
- Source files only — no APKs, AABs, keystores, tokens, or `local.properties`

## Review

The owner looks at each submission and takes what is good. Nothing is merged automatically, and Crew never runs code from a pull request by itself.
