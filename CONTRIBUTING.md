# Contributing to Crew

Thank you for helping make Crew better. Crew is open source and kept simple on purpose.

## How to send something

The easiest way is right inside Crew:

1. Build or change your copy (your Android app, or a small fix in Crew).
2. Click **Send it to Crew**.
3. Check the plain-words summary. Everything sent in a pull request is **public**.
4. Crew checks your work for secrets and private names, forks the repository under your GitHub account, pushes a new branch there, and opens a pull request.

Nothing is pushed to the main repository directly, and nothing is force-pushed.

## Sending a change by hand

If you prefer git on the command line:

1. Fork `https://github.com/abobakermohammadi/crew`.
2. Make a new branch (`android/<name>` for an Android app, or `idea/<name>` for anything else).
3. Keep each change small and focused.
4. For Android apps, put your files in `community/android/<name>/` and leave out build folders (`build/`, `.gradle/`, `.apk`, `.aab`, `local.properties`).
5. Run the checks before opening a pull request:
   - `node --test tools/public.test.mjs`
   - `cd gateway && npm test`
6. Open a pull request against `main` using the template.

## Keep it safe and private

- Never commit API keys, tokens, passwords, pairing links, certificates, keystores, emails, private IP addresses, Tailscale addresses, or home folder paths.
- Never run code from someone else's pull request without reading it first.
- Keep `android-kit/template/security.sha256` untouched.

## What happens next

The owner reads every pull request and decides what to bring into Crew. There is no guarantee every change is merged, and a clear, short note helps a lot.
