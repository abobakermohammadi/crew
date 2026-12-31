# Crew for Android

Crew shows and steers AI coding agents (Claude, Codex, Antigravity) that run on the owner's own computer. The phone talks only to that computer. No account, no cloud service of ours. It copies the iPhone app; `pages/` shows it with invented example data (some pictures are a little older than these words: the words win).

## 1. What it never does
- Never an Allow for text that is not completely on screen or scrollable to the end. When in doubt: "Answer this one on your computer." and only Decline.
- Never stores or prints the token outside `security/TokenStore.kt`. Never http. Never a certificate other than the paired one.
- Never says something twice: one `requestId` per message, kept across retries.

## 2. Look
Colours (`Crew`): page #171717, box #242424, raised #303030, own bubble #2A2A2A, text and sheet #F2F0EB, dim text 62%, line white 9%, warning #F06A6A (only real warnings), Claude #D97757, Google #5B9BF0 (only rings and bars of that tool).
Text: title 22 semibold, headline 17 semibold, body 16, small 13, system font. Big numbers ExtraLight: 76 on the dial, 34 for "All quiet".
Sizes (dp): page padding 22; sheet padding 24, sheet side margin 8, corner 32; cards corner 22, padding 16; rows at least 60; buttons pill, at least 46; round top buttons 46; dial 252 inside 290; creature in a row 28 x 23; bubble corner 22, padding 15 x 11, at least 36 free at its other side.
Movement: none needed. Nothing may jump when data arrives: keep the space.

## 3. States, every page that asks the computer
| State | What shows |
|---|---|
| loading | "Asking your computer…" |
| empty | the page's own sentence, below |
| error | the message from the computer in plain words + button "Try again" |
| offline with old data | the data, plus one dim line with the error; no Allow |
| example data | exactly as live |

## 4. Pages

### 4.1 Home (done, `ui/Home.kt`; pages/home.png)
Greeting "Morning, bro." / "Afternoon, bro." / "Evening, bro.", settings and + on the right, the dial (share of chats working; number and "working for you", or "All quiet"), then the cream sheet: the first request, "Working now  ›", running chats; empty: "Nobody is running. A new chat wakes them."

### 4.2 Chat, reading (pages/session.png)
Top: round back button, the chat's title (one line). Messages top to bottom, newest visible, 22 between turns.
- `role` "you": right, bubble #2A2A2A. Lines after "\n\nAttached files (open them):" are not shown; say "1 file" / "2 files".
- "agent": plain text, full width, selectable.
- "tool": one dim line "› Read a file" style: by `name` (Read: "Read a file", Edit/Write/Update: "Changed a file", Bash: "Ran a command", else "1 step"). `status` "error" adds a red "!". Tap shows `output`, else `diff` lines ("-" red), else `text`, in monospace 13.
- While `live` is set: small creature, `live.verb` + "…".
Loading "Fetching the chat…". Empty "Nothing here yet. Say what to do." `openOnMac` true: instead of the field, "This chat is open on your computer. Type there."

### 4.3 Field
Rounded box (#242424, corner 26) at the bottom, above the keyboard. Placeholder "Message Claude" (tool name capitalised; chief: "Message Alfred"). Send button (round, text colour) on when there is text and `canSend` or `canQueue`. While it goes: your bubble at 55% with "Sending…". Failed: the words stay in the field, under them the error and "Try again". `queued` entries: bubble at 55% with "Waiting its turn". Under the field, dim: `model`, `effort`.
Empty field and `canStop`: a stop button instead of send.

### 4.4 Requests (pages/approval.png)
Card on the sheet colour: dim "Claude, project, chat title"; headline "Let Claude run this command?" (a plan: "Build this plan?"); the whole `detail` in monospace, no line limit; `note` dim. Buttons: "Not now" (hides it on this phone only), "Decline", "Allow" (only if `Safety.mayAllow`, with `seenAll` true only if the whole text is shown without limit, or its scroll box was scrolled to the end). Truncated or unreadable: "Answer this one on your computer."
With `questions`: each question in headline, options as rows with label and description, one choice (several when `multiSelect`), button "Send answer"; answers are {question text: chosen label, several joined with ", "}. After an answer the card stays with its buttons off until the next state.

### 4.5 All chats (pages/threads.png)
Title "All chats", big number "working on it". Groups with counts: "Needs you" (state waiting or failed; failed has a red dot), "Working", "Done", "Quiet" (idle). Row: creature, title, "project, doing". Helpers (`parentId`) indented under their lead, one line each. Empty: "No chats yet."

### 4.6 New chat
Title "New chat". Choose a project (from `projects`); then where (`projectOptions(id).places`: `place` "mac" "This Mac", "windows" "Windows PC", "cloud" "Cloud"; not `ok`: greyed with `why`); then tool: Claude, Codex, Antigravity; a text field "Describe a task or ask a question"; button "Start". While starting: the job's last line. `state` "failed": show `error`. `agentId`: open that chat. No projects: "Open a project on your computer first." Cloud is left out unless you can show its confirm text (not in this kit: leave cloud out).

### 4.7 Settings (pages/settings.png, older)
Title "Settings". Rows: "Usage and accounts", "This computer". Switch "Ask me here" (`away`, `store.setAway`; add it to Store like `stop`), under it "On: Claude asks here instead of on your computer." / "Off: Claude asks on your computer." Devices: each machine "Connected" or its `note`. "Pair again" (confirm "You will need to scan the code again."). About: version from `BuildConfig.VERSION_NAME`.

### 4.8 Usage and accounts (pages/limits.png, older)
Groups Claude, Codex, Google. A row per account from `logins` with that `tool` (name = `label`); a tool without accounts: one row from `limits`. Each window: "5 hours" or "Week" (other names as they are), "74% used", a thin bar (6 dp, tool colour; red from 95), "resets 14:30" when `resetsAt` (ms) is ahead. No windows: the `why`, else "Signed out" if not `signedIn`, else for Claude "Claude tells its limits after the next answer.", else "Not read yet."
Adding accounts is done on the computer: one dim line "Add accounts on your computer."

### 4.9 This computer
A card per machine from `health`: name, then rows Temperature (°), Processor (%), Memory and Disk ("6.4 of 8 GB", bytes), Battery (%). Missing values: no row. No machines: "Your computer does not report its health yet."

### 4.10 Message actions
Menu on long press: "Copy", "Edit and send again", "Try again", "Fork from here", "Undo from here". The last two only where step 14 and 15 say.

### 4.11 Model and permissions
A quiet line under the field: model, effort; a shield for permissions. A bottom sheet lists tools above, models below, effort under it. Permission modes come from the tool's `modes`; full access dialog: title "Full access?", text "This chat runs commands and changes files without asking you.", buttons "Cancel" and "Full access" (red).

### 4.12 Changes, tasks, artifacts
Chips "± Changes 3", "Tasks 3", "Artifacts 2" above the field (pages/changes.png). Sheets with one row per item; a changed file shows +n and red -n.

### 4.13 Pictures
Rounded thumbnails in the chat; full screen on black; pins are numbered circles in strong red with a white edge; bottom: "Send to" and "Send".

### 4.14 Rooms (pages/rooms.png, pages/room.png)
Home gets "Rooms ›" under "Working now". A room: dial with the round number, curved lines to the members, below it the sheet with the talk and "Say to everyone".

Swipe to Board or tap Board. Keep chat one swipe away. Show the crew across the top, then stack Now, Being checked, Next and Done in one column. Keep parked wishes and the other sections below. Use Claude #D97757, Google #5B9BF0 and cream #F2F0EB for everyone else.
Show the latest crew message above its speaker for six seconds. Draw curves behind cards from each member to their work in Now or Being checked. Only link recorded tasks. Keep names on the cards so colour and motion are optional. Glide a card to its new place in 500 ms, or move it instantly with reduced motion.

### 4.15 Alfred (pages/bot.png)
A second tab next to Home (bottom bar: Home, Alfred, Everything). Draw his face as a simple creature of your own; do not copy the picture. There is no live voice call.

### 4.16 Accounts
One card per account: name, mail if the computer sends it, two bars, "Signed out" / "Back in 2 h". "Add account" offers Codex and Claude. No password or token is ever typed into this app.

### 4.17 Plugins
Rows with the first letter on a tile, name, "Connected" / "Connecting…" / "Sign-in expired" / "Not connected". "Use with all agents" switches on each agent in `agents` that the plugin does not list.

### 4.18 Everything (pages/everything.png)
Tiles: this computer (heat), AI limits (rings), Your days, Brief me, Shared, Rooms. No screen tile.

### 4.19 Notifications
"Keep watching: Crew asks your computer while this is on and tells you when a chat needs you. It stops if you force close the app or restart the phone, and battery savers can delay it. It uses some battery. Nothing from a chat is shown." There is no push server and no Google account.

## 6. What Android does not have
- The computer's screen and control (the PC screen too): the sealed video protocol could not be proven equal in Kotlin, so it is left out on purpose. Do not build it.
- Live Activity: the ongoing notification of step 37 stands in. Lock screen widgets: Android phones have none. Apple Watch: Wear OS is not part of this kit.
- Sharing a screenshot into Crew from other apps (the iPhone does not have it yet either), pairing handed to a watch.

## 5. The computer's routes
All https, header `X-Crew-Token`; the template does this. Already written in `net/Routes.kt`, `net/MoreRoutes.kt` and `net/RoomRoutes.kt` (every route): state (long poll), chat (long poll with `rev`), send, answer, stop, away, limits, logins, health, brief, projects, projectOptions, start, job. Shapes: `net/Models.kt`.
The pairing code is the one the computer shows for the iPhone (`crew://pair?d=…`).
