# Projects engine

Every project on the Mac, the Windows PC and in the cloud; start a session in any of them; move one between
them through the git remote. Contract: `docs/DESIGN.md`, "Projects" and "The picker". Plain Node, no packages.

    cd gateway && node --test --test-concurrency=3 projects/test/*.test.mjs

## Gateway hook-up
`createProjects(deps)` in `index.mjs` (small; `engine.mjs` is loaded on the first request); `.routes({json, seconds})` gives the handlers for `GET /v1/harnesses`,
`GET /v1/projects`, `GET /v1/projects/options`, `POST /v1/projects/start`, `POST /v1/projects/move`,
`GET /v1/jobs`, `POST /v1/session/config`, `POST /v1/projects/cleanup`. `gateway/extras.mjs` already does this once this file exists.

| dep | what |
|---|---|
| `dir`, `home`, `env` | config folder (`~/.config/crew`), home, environment |
| `machineName()` | this Mac's name |
| `sessions()` | `[{agentId, sessionId, machine, tool, title, state, at, cwd?, file?, model?, resumeFlags?}]` |
| `conversation(agentId)` | `[{role, text}]` for the handoff note |
| `pause(agentId)` | stops a run the gateway started; rejecting is fine |
| `remotes` | `{list(), run(machine, command, fields, ms, onLine?)}` |
| `restingUntil(harness)` | optional, from whoever knows the plan limits |

### Model and effort on a running session: the three lines the gateway needs
Phone Deck cannot pass a model, so a session with a choice is resumed here, through its own CLI.

1. `gateway/state.mjs`, in the object `sessions()` returns:

       resumeFlags: info.source === 'deck' && !info.orcaId && !!info.local && /^(Claude Code|Codex)$/.test(info.tool),

2. `gateway/actions.mjs`, in `deliver`, a branch just before the last `else` (Phone Deck):

       } else if (await extras().projects?.send({ sessionId: info.sessionId, tool: info.tool, cwd: info.cwd, text })) { state.refresh();

3. `gateway/extras.mjs`, in the object `createExtras` returns:

       projects,

Without them `POST /v1/session/config` refuses a same-harness change on the Mac (a change of harness works, and
so does the PC). A message sent this way cannot be stopped from Crew, and shows up through its transcript.

Also open: Orca agents have no `cwd`, so they cannot be moved. Optional: pass `onLine` on for
`POST /v1/machine/progress` (`docs/MACHINE.md`) to show a PC's steps live.

A move keeps the session's model and effort (what was chosen or started with, else what the transcript says).
If the other side does not offer them, its default is used and the job says so.

## For the apps (beyond the contract)
- A job may carry `rev` (pass it as `since`), `open` (a URL) and `copy` (text to paste).
- The cloud place in `options` has `note` (history may be uploaded) and `confirm: "confirmCloud"`. Show the
  note and send `confirmCloud: true` with `start` or `move` to the cloud, or it is refused.
- A project place may carry `worktrees: {count, bytes}` (the ones Crew made).
- Clean up: `POST /v1/projects/cleanup {id, machine?}` -> `{machines:[{machine, removed, freed, kept:[{branch, why}]}]}`.

`listHarnesses({env, home, resolveCli?, restingUntil?})` is exported for Chief.

## Windows helper
Done in `windows/`: `node windows/bundle.mjs` copies the engine to `windows/lib/projects/`, and
`helper.mjs` answers the fixed commands of `machine.mjs` (table in `docs/MACHINE.md`) beside its command loop.
Model and effort chosen for a PC session are kept on the PC and added when the helper resumes it. Windows
reports `claude` and `codex`; `antigravity` shows as not installed there. There is no generic run.

## How started agents run
Never a full bypass. The task is one argument, never a shell string.

| harness | new session | resume with a chosen model |
|---|---|---|
| Claude Code | `claude -p <task> --session-id <id> --permission-mode acceptEdits --output-format stream-json --verbose [--model=] [--effort=]` | `claude -p <text> --output-format stream-json --verbose [--model=] [--effort=] --resume <id>` |
| Codex | `codex exec --json -c sandbox_mode="workspace-write" [--model=] [-c model_reasoning_effort=""] <task>` | `codex exec resume --json --skip-git-repo-check -c sandbox_mode="workspace-write" [...] <id> <text>` |
| Antigravity | `agy -p <task> --mode accept-edits --sandbox [--model=] [--effort=]` | not resumed by Crew |

- Claude can edit files in its worktree; a command that would need permission is not run. Resume adds no
  permission flag, the same as Phone Deck, so it follows the owner's Claude settings.
- Codex can write only inside the worktree, which leaves git's own folder read only: it may not be able to
  commit. Crew commits its work at the next move.
- **Orca is not used to start agents by default.** Orca adds its own permission flags, and on this Mac it is
  set to full access. Set `CREW_ORCA_LAUNCH=1` to start through Orca anyway, so sessions show up there.

## Git safety
- `git.mjs` is the only file that runs git. It allows a fixed list of subcommands.
- One function pushes: `pushCrewBranch`, one exact commit to `refs/heads/crew/<name>` on `origin`. No force,
  delete, tags or other branch. A newer remote branch rejects it.
- The owner's checkout is never changed. "Copy my unsaved changes" builds the commit through a throwaway index.
- Every commit that would leave is scanned first. A hit names the file and line, never the secret, and there
  is no override. A scan that cannot finish also stops the push.
- Repo hooks are off for Crew's git commands. Existing login and credential helpers are used, never read.

## Cloud
- Claude: `claude --cloud "<task>"` inside the pushed crew/ worktree. If it prints no session link, the job
  returns the page and the text to paste. It has not been run without a terminal yet.
- Codex: the installed CLI (0.177) has no `cloud` command, so the page opens with the text.
- Antigravity: no cloud.
- There is no official way to push a local session up, only to start a new one (hence the handoff note).
  Coming back is by hand: `claude --teleport <session-id>` in a terminal.

## Clean up
Only worktrees Crew made (`~/.crew/worktrees`, and Orca's when Crew asked for them), only when all of this
holds: on a `crew/` branch, no agent in it (and no session activity for 30 minutes), no unsaved or untracked
file, no ignored file except build output (`node_modules`, `.build`, `dist` and the like, which is removed
with it), and its branch on the remote, asked just then, holds its commit. `git worktree remove` without
`--force`; branches are never deleted.

## Known limits
- The other machine must already have the repo cloned.
- Git LFS uploads through a hook, so LFS files do not travel.
