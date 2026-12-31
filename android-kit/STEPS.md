# Steps

Paths are under `app/src/main/java/com/crew/app/`. Every step ends the same way: `bash check.sh` is green, mark the step, `git commit -am "step N"` (`git add` new files first). "SPEC 4.2" means section 4.2 of SPEC.md.

## [x] Step 0: the template
Pairing, pinned connection, token store, routes, models, example data, theme, creatures, dial and Home are done.

## [ ] Step 1: it builds
Files: none, unless the build fails. Run `bash check.sh`. If you have no Android SDK: create a PRIVATE GitHub repository only if the user already asked for it, else skip the build and note it.
Done when: check.sh is green; the build passed or NOTES.md says it could not be tried.

## [ ] Step 2: chat, reading
Files: new `ui/Chat.kt` (move `ChatPage` there, delete the stub line). Copy from: `ui/Home.kt`. SPEC 4.2.
Loop: `LaunchedEffect(id)` with `repeatOnLifecycle(STARTED)`: `store.read(Demo.chat(id)) { it.chat(id, rev, if (rev == null) 0 else 25) }`, on error show it and `delay(3000)`. In demo, read once and stop.
Done when: top bar, your bubbles right, agent text plain, tool rows one line each, loading / empty / error.

## [ ] Step 3: chat, writing
Files: `ui/Chat.kt`. SPEC 4.3.
Keep `val requestId = remember(text) { UUID.randomUUID() }`; `store.send(id, text, requestId)`. Clear the field only when it returns null. Stop button: `store.stop(id)` when `canStop` and the field is empty.
Done when: a sent message shows at once as "Sending…", a failure keeps the words and shows why.

## [ ] Step 4: requests in the chat
Files: new `ui/Request.kt`: move `Request` out of `ui/Home.kt` as is, make it public, give it colour parameters; use it on Home and above the chat field (the request whose `agentId` is this chat). SPEC 4.4.
Done when: `Safety.mayAllow` is still the only thing that shows Allow, and the command has no line limit.

## [ ] Step 5: questions
Files: `ui/Request.kt`, `net/Routes.kt` (already takes `answers`), `data/Store.kt` (pass `answers` through). SPEC 4.4.
Done when: each question shows all its options; "Send answer" is on only when every question has one.

## [ ] Step 6: all chats
Files: new `ui/Chats.kt`. SPEC 4.5.
Done when: groups Needs you, Working, Done, Quiet; helpers indented under their lead; empty text.

## [ ] Step 7: new chat
Files: new `ui/NewChat.kt`. SPEC 4.6. Routes: `projects`, `projectOptions`, `start`, `job`.
Done when: pick project, where, tool; one requestId for all retries; the job's last line shows while starting; opens the chat when `agentId` arrives.

## [ ] Step 8: settings
Files: new `ui/Settings.kt`. SPEC 4.7.
Done when: rows lead to Usage and This computer; away switch; "Pair again" asks first and calls `store.unpair()`; About shows the version.

## [ ] Step 9: usage and accounts
Files: new `ui/Usage.kt`. SPEC 4.8. Routes: `limits`, `logins`.
Done when: every account of every tool, both windows as bars with reset time; missing numbers say why.

## [ ] Step 10: this computer
Files: new `ui/Computer.kt`. SPEC 4.9. Route: `health`.
Done when: one card per machine with heat, memory, disk, battery; unknown values are left out.

## [ ] Step 11: the sheet and small things
Files: the pages you made. SPEC 2 and 3.
Done when: spacing and colours match; TalkBack reads buttons by name; large font does not cut a button or a command.

## [ ] Step 12: a first build
Files: none. Push if there is a private repository, or run `bash check.sh`, and fix what the build says before going on.
Done when: the build passed, or NOTES.md says it could not be tried.

## How to read the steps below
Calls are written in `net/` already. Write them as `store.act { it.queueChange(…) }` for a change (null = it worked, else show the words) and `store.read(DemoMore.x) { it.x(…) }` for a read (it throws; show the words and "Try again"). "Body -> answer" is what goes over the wire, so you know what comes back. `…` is the address of a chat or room.

## [ ] Step 13: message actions
Files: `ui/Chat.kt`. Copy from: `reference/Phone/Clean/CleanMessages.swift`. SPEC 4.10.
Long press on a message opens a menu: Copy, "Edit and send again" (your words into the field), "Try again" (last answer: your last words into the field and send).
Done when: the menu shows only what applies; a long press does nothing while there is no text.

## [ ] Step 14: undo
Files: new `ui/Undo.kt`. Copy from: `reference/Phone/Clean/CleanMessages.swift` (UndoSheet).
`undoLook`: GET v1/chat/undo?agent&text&at -> {available, turn, files[{path,action}], kept[]}. `undo`: {agent, turn} -> {restored[], kept[], undo}. "Take it back" calls `undo` with `turn` = the answered `undo`.
Done when: the files are listed before anything happens; nothing to undo says so.

## [ ] Step 15: fork
Files: `ui/Chat.kt`. Same reference as step 13.
Only when `agent.canFork` is "any" (any of your messages) or "end" (last one). `fork`: {agent, messageId, requestId} -> {job}; then `job(id, since)` until `state` "done" (open `agentId`) or "failed" (show `error`).
Done when: one requestId per fork; the chat shows "Forked from …" from `forkedFrom`.

## [ ] Step 16: queue
Files: `ui/Chat.kt`. Copy from: `reference/Phone/Clean/CleanQueue.swift`.
While `agent.canQueue` and it works, a send waits: `sendNow` -> {ok, queued, steered}. Waiting ones are `chat.queued`: Edit (`queueChange(agent, id, edit=true)`, words into the field), "Send now" (`steer` when `canSteer`, else "Stop and send now" with `interrupt` when `canStop`), Remove (`queueChange(remove=true)`).
Done when: a failed one shows why; "Send now" never sends the same words twice (remove the waiting one first).

## [ ] Step 17: "/" and "@"
Files: new `ui/Menus.kt`. Copy from: `reference/Phone/Clean/CleanQueue.swift` (Slash, SlashMenu), `reference/Phone/Clean/CleanComposer.swift`.
"/" at the start: `commands(agent)` GET v1/chat/commands -> {commands[{name,about,hint,source}], note}. "@": `mentionFiles(agent)` GET v1/chat/files -> {names[{path,kind}]}. Picking one puts it in the field.
Done when: the list filters while typing and closes when nothing matches.

## [ ] Step 18: model, effort, permissions
Files: new `ui/Controls.kt`. Copy from: `reference/Phone/Clean/CleanControls.swift`. SPEC 4.11.
`harnesses()` GET v1/harnesses -> {harnesses[{id,name,ready,why,models[{id,name,efforts,effort}],modes[{id,name,says}]}]}. `setModel`: {agent,harness,model,effort,scope} -> {agentId, job}; a new `agentId` means open that chat. `setMode`: {agent,mode,scope:"chat",confirmFull}.
Done when: "full" opens a yes/no dialog with the words of SPEC 4.11, and only yes calls it with `confirmedFull = true`; a tool not `ready` is grey with `why`; "Full access" stays visible in amber while `mode` is full.

## [ ] Step 19: limit line
Files: new `ui/LimitLine.kt`, used in `ui/Chat.kt`. Copy from: `reference/Phone/Clean/CleanLimitLine.swift`.
`limitStop(agent)` GET v1/chat/limit -> {limited, resumeAt, goingOnAt, account{id,label,left}}. `limitChoose(agent, what, account)`: {agent, do, account}; `do` values as in the reference.
Done when: the line shows only when `limited`, with the buttons the reference has.

## [ ] Step 20: changes, tasks, to do, artifacts
Files: new `ui/Work.kt`. Copy from: `reference/Phone/Clean/CleanWork.swift`. SPEC 4.12.
`changes` GET v1/changes?agent -> {files[{path,status,added,removed,diff,why}],truncated}. `tasks` -> {tasks[{id,title,kind,state,doing}]}. `todos` -> {items[{id,text,state}]}. `artifacts` -> {artifacts[{id,name,kind,size}]}; `artifact(id)` gives the bytes. There is no Commit on the phone.
Done when: three chips above the field with counts, hidden when zero; diff lines with "-" red; text and pictures open in the app, other files are offered with a share sheet. Never run or render HTML from an artifact: show it as text.

## [ ] Step 21: project files
Files: new `ui/Files.kt`. Copy from: `reference/Phone/Clean/CleanFiles.swift`.
`files(project, path, hidden)` GET v1/files -> {path, entries[{name,path,kind,size,changed}], truncated}. `file(project, path)` gives bytes. `project` is an id from `projects()`.
Done when: folders open, Back goes up, "Only the first 500 are shown." when truncated.

## [ ] Step 22: attachments
Files: `ui/Chat.kt`. Copy from: `reference/Phone/Clean/CleanAttach.swift`.
Plus button: photos and files (`ActivityResultContracts.GetMultipleContents`). `sendFiles(agent, text, requestId, listOf(name to bytes))`. Pictures: scale to 2400 px longest side, JPEG 85. Only when the chat takes files (not antigravity, not another computer).
Done when: at most 4 files and 20 MB, each removable; empty text is sent as "Look at the attached files."

## [ ] Step 23: pictures, and notes on them
Files: new `ui/Picture.kt`. Copy from: `reference/Shared/PictureNotes.swift` (pins, strokes, positions 0 to 1, the text list). SPEC 4.13.
Chat pictures: `stepImage(id, small)`. Tap opens full screen; tap adds a numbered pin with a text; a pencil draws; Send draws the marks into the picture (android.graphics.Canvas) and calls `sendFiles` with the list as text. To Alfred: `chiefPicture`.
Done when: the original is not changed; the text list matches the pins ("1 (top right): …").

## [ ] Step 24: rooms, list and new
Files: new `ui/Rooms.kt`. Copy from: `reference/Phone/Clean/RoomHome.swift`, `reference/Phone/Clean/RoomSetup.swift`. SPEC 4.14.
`rooms()` GET v1/rooms -> {rooms[…]}. `createRoom` -> {room}. `roomSaved` / `saveRoom` keep the usual crew and rules. Pushing to a repository is never switched on from the phone.
Done when: running rooms are cards, finished ones rows; New room asks title, goal, project, crew (role, tool, model) and starts with `roomControl(id, "start")`; one requestId per new room.

## [ ] Step 25: a room
Files: new `ui/Room.kt`. Copy from: `reference/Phone/Clean/RoomView.swift`.
`room(id, since, wait=25)` -> {rev, room, messages, tasks, ideas, results, cards}, a long poll like the chat (messages are added by id). `say(room, text, to, requestId)`. `answerIdea(room, idea, "yes"|"later"|"no")`. `roomControl`: start, pause, resume, done (ask before done). `roomFile(room, ref)` for pictures.
Keep chat and Board on the same room poll. Merge changed tasks by id, replace the board from cards, skip removed cards and clear the old state on room change. Show loading, a plain error and Try again. On a new crew message show its text above the speaker for six seconds. Ignore history, owner and system messages. A newer speaker replaces the bubble.
Done when: Board opens by swipe or tap, who says what with creatures, ideas with three buttons, controls by state.

## [ ] Step 26: board and graph
Files: new `ui/Board.kt`. Copy from: `reference/Phone/Clean/RoomBoard.swift`, `reference/Phone/Clean/RoomGraph.swift`.
Build the living board in SPEC 4.14. Put one crew row above a single vertical list with stable card ids across sections. Use Compose placement animation (500 ms) and respect disabled animations. Match each Now or Being checked card’s taskIds to tasks by id, then task.member to a known non-owner member. Draw one cubic per distinct member and card behind the list using their measured positions. Keep endpoints aligned during scrolling and movement.
Check duplicate tasks, unknown members, a poll with no changed tasks, a move to Done, bubble expiry and reduced motion.
Board actions: use `roomCard(room, requestId, …)` with exactly one of add, column (+before), now, words, remove. Graph: members at both sides, curved lines (Canvas `drawPath` cubic) to the dial with the round number; busy ones bright.
Done when: a card can be added, moved (menu, no dragging needed), edited and removed after a confirm.

## [ ] Step 27: Alfred
Files: new `ui/Alfred.kt`. Copy from: `reference/Phone/Clean/CleanBot.swift`, `reference/Phone/Clean/CleanMemory.swift`. SPEC 4.15.
His chat is `chat("chief")`; send like any chat. Buttons under his messages: `chiefAction(action.id)`. A link: `chiefLink(url, note)`. `memory()` GET v1/chief/memory -> {paused, profile, items[{id,kind,body,date}], pending[…]}; `changeMemory("accept"|"correct"|"forget"|"pause", id, body, paused)` -> the same.
Done when: "Forget" asks first; each action button works once.

## [ ] Step 28: voice
Files: `ui/Chat.kt`, `ui/Alfred.kt`. Uses `voice/Recorder.kt`.
Mic button: ask for the microphone, `warmVoice()`, record; stop: `voice(bytes, agent)` -> {transcript, kind, agentId, text, say}. Put `text` in the field. The person presses send. Never send by itself.
Done when: a refused microphone says how to allow it; "Listening…" shows; leaving the page calls `cancel()`.

## [ ] Step 29: accounts
Files: `ui/Usage.kt`, new `ui/Accounts.kt`. Copy from: `reference/Phone/Clean/CleanAccounts.swift`. SPEC 4.16.
`logins()` -> {accounts[…], pending[{id,tool,state,url,code,why,email}], defaults{codex,claude}, hidden[]}: add `pending`, `defaults`, `hidden` to `Logins`. `changeLogins(what, …)`: add(tool, device=true for codex; id to sign in again), rename(id,name), default(tool, account=id or "auto"), confirm(id), cancel(id), hide(id), show(id), remove(id, confirm=true). Look again every 2 s while one is waiting.
Done when: every action of the reference; a sign-in link opens only if it is https; a code is shown big; Remove asks first with the reference's words.

## [ ] Step 30: connectors and plugins
Files: new `ui/Plugins.kt`. Copy from: `reference/Phone/Clean/CleanPlugins.swift`. SPEC 4.17.
`plugins()` GET v1/plugins -> {plugins[{id,name,url,source,error,agents,linked,failed,waiting,needsKey}], skills[], agents[]}. `pluginsFound()` -> {found[{id,name,from,url}]}. `changePlugin(action, …)`.
Done when: the whole address shows before connecting; "Finish signing in on your computer."; remove asks first; add by address shows the reference's warning. A request with an id starting "plugin-" is answered like any request (Safety).

## [ ] Step 31: needs you
Files: `ui/Request.kt`, `ui/Home.kt`. Copy from: `reference/Phone/Clean/CleanNeedsYou.swift`. SPEC 4.4.
All requests, questions and `state.hands` (something only the person can do: `reason`, "Done" / "Skip" with `handsDone`) as one stack, "1 of 3", newest first; "Not now" hides here only. Plans: "Build it" / "Change it".
Done when: every Allow still goes through `Safety.mayAllow`.

## [ ] Step 32: since you left, stats, numbers
Files: `ui/Chat.kt`, new `ui/Stats.kt`. Copy from: `reference/Phone/Clean/CleanSince.swift`, `reference/Phone/Clean/CleanStats.swift`.
Since you left is counted on the phone (last message seen per chat). `stats("all"|"30d"|"7d")` -> {sessions,messages,tokens,activeDays,streak,longestStreak,peakHour,favorite,days[{date,count}],models[],building}. `space(agent)` -> {total,max,parts[{name,tokens}],estimated} on a sheet opened from the chat's top bar, with todos and the limits.
Done when: day squares, "Still counting older chats…" while building.

## [ ] Step 33: everything, brief, shared
Files: new `ui/Everything.kt`. Copy from: `reference/Phone/Clean/CleanEverything.swift`, `reference/Phone/Clean/CleanSheets.swift`. SPEC 4.18.
`brief()` -> {text, at}; read it out with android.speech.tts.TextToSpeech. `feed(before, saved)` -> {items[…], next}; `feedImage(id, full)`; `saveFeed(id, on)`.
Done when: tiles lead to their pages; links open only https, after showing the host.

## [ ] Step 34: this computer, closing apps
Files: `ui/Computer.kt`. Copy from: `reference/Phone/Clean/CleanHealthSheet.swift`.
Add `apps[{id,name,cpu,mem,agent}]` and `stuck[{id,name,minutes,cpu}]` to `MachineHealth`. `closeProcess(machine, id, force=false)` -> {ok, closed}; `closed` false: offer "Force quit" as a second step.
Done when: every close asks first; agents say that more is lost.

## [ ] Step 35: branches, move, clean up, pass on
Files: new `ui/Branches.kt`. Copy from: `reference/Phone/Clean/CleanBranches.swift`, `reference/Phone/Clean/CleanMore.swift`.
Helpers under their chat (`parentId`). `moveChat(agent, place, includeUnsaved, requestId)` -> {job}. `cleanUp(projectId, machine)` -> {machines[{machine,removed,freed,kept[{why,branch}]}]}. `handoff(from, to, note)` -> {agentId, text}: a draft the person edits and sends. `claudeApp(agent, on)` when `claudeApp` is not null (add the field to `Agent`).
Done when: the cloud is offered only if its confirm words are shown (else leave it out); move asks about unsaved changes.

## [ ] Step 36: new chat and settings, complete
Files: `ui/NewChat.kt`, `ui/Settings.kt`. Copy from: `reference/Phone/Clean/CleanNewChat.swift`, `reference/Phone/Clean/CleanSettings.swift`.
New chat gets model, effort, account, permission mode (`startChat`, full needs the yes of step 18) and files (`uploadFiles`, add the paths to the task). Settings gets the reference's sections.
Done when: every row in Settings opens something.

## [ ] Step 37: notifications
Files: `ui/Settings.kt`. Uses `notify/Watcher.kt` (ready).
Switch "Keep watching": on 33 and up ask POST_NOTIFICATIONS first, then `Watcher.start(context)`; off: `Watcher.stop`. Call `Watcher.start` again on app start when `Watcher.on`. Under it the words of SPEC 4.19.
Done when: the switch shows `Watcher.on`; no text of a chat is ever put into a notification.

## [ ] Step 38: home screen widget
Files: none new (`notify/CrewWidget.kt` is ready). Check it builds and add one line in Settings: "Long press the home screen to add the Crew widget."
Done when: the build passes.

## [ ] Step 39: finish
Run `bash check.sh`. Read SPEC.md section 6 and say in `NOTES.md` what Android does not have. Write what works, what was never tried on a phone, and how to get the APK (GitHub, Actions, apk, artifact).
Done when: every step above is marked and committed.
