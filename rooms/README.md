# rooms

The engine for "Rooms" (docs/ROOM.md). Node 22, no packages. `gateway/rooms.mjs` gives it the real projects,
places, limits, accounts and health, and loads nothing until a room is asked for or already exists.

    node --test rooms/test/*.test.mjs        # fake runner only; about 30 s, more on a busy Mac
    node --test gateway/test/rooms.test.mjs

## The lines to add to the gateway

`gateway/extras.mjs`:

```js
import { createRoomsGateway } from './rooms.mjs';                       // with the other imports

// add `limits, health` to the parameters of createExtras

  const rooms = createRoomsGateway({                                    // just before `const face = {`
    config, projects, remotes, limits, health,
    paused: (h) => (on.defaultRest ? null : resting(h)),                // only a pause the owner set by hand
    notify: (n) => push.tell('Rooms', n.resumeAt ? 'A room is resting. It goes on by itself.' : n.text),
  });
  const roomRoute = rooms.routes({ json, seconds });

    rooms: (name) => roomRoute(name),                                   // in the returned object
      rooms.close();                                                    // in its close()
```

`gateway/server.mjs`:

```js
    limits: () => readLimits(), health: async () => (await mac()).get(),   // in the createExtras({...}) call
        route = routes[name] ?? extras.routes[name] ?? extras.rooms(name); // replaces the `route = ...` line under authorize
```

`routes()` also takes `file({body, type, name})`; the default matches how server.mjs sends bytes.
Beside the contract there are `GET /v1/rooms/places?projectId=` (for setup) and `POST /v1/rooms/:id/check`
`{check: ['npm','test'] | null}`.

## How it behaves

- A new room is `setup` until `start`; the goal is the first card. It starts from the last commit; the engine
  commits for the workers in `<dir>/rooms/<id>/wt`. "Undo" means `crew/room-<id>` is not moved.
- Workers per place: Mac 2, Windows 3, and no more than `rules.maxWorkers`. **Cloud is off** (`allowCloud`)
  until what a cloud agent pushes can be checked.
- Pushing: only a PRIVATE repo with `push: true`; any other needs `pushRepo`, else the room asks ("yes push").
  The PC saves only to that repo and branch, on that base. Branches never carry the owner's unpushed commits.
- Proof: the project's test command, run only inside a deny-by-default sandbox on a throwaway copy, with no
  network at all. A changed test is not run; failed is never a pass. The room asks before dropping a check
  ("drop the check") or deleting files ("delete them" / "keep them").
- Accounts: without `useAllAccounts` a member stays on one account and waits for it.
- Only Crew's own and each tool's default login are used (Orca's are only shown). Pause and fresh
  usage are checked before every turn. Unknown usage is not used unless the owner says "use it" (or
  `allowUnknown: ['codex:default login']` at create). A session is only resumed by the account that had it.
- A task elsewhere is only moved once the first is confirmed stopped. The protocol has no stop yet, so it waits.
- Board: every wish is a card; open cards are in every prompt; done needs proof. The lead's own suggestions
  are parked until the owner moves them.

- Tests only added to (JS: every old statement still there, imports only gaining names) go on by themselves,
  once the untouched old tests pass. A task that changes, removes or weakens tests, or what runs them, is held
  back and asked about ("accept tests" / "keep my tests") while the rest goes on. Other languages always ask.
  A test helper that is not named like one could be weakened unnoticed.
- A removed or hand-parked card never comes back by itself.
- "We are done" with finished, unchecked work: `room.unchecked` lists the branches; "take it anyway" / "leave it"
  (or `control {do:'take'|'leave'}`). The check runs on the untouched code first; fewer tests passing than before is never a pass.
- A card removed, or a yes taken back, takes its work out even after the worker finished.
- Codex workers need `allowCodexWorkers: true` (Codex can read other files on this Mac) and never push;
  what they add is looked through for secrets. The apps do not send that field yet.
- One task of the lead's own per round, announced as such.

## What stays open

- No real `claude`, `codex` or `agy` has run under these walls. Claude workers are walled by `sandbox-exec`
  (home shut except the worktree, Claude's own state and the keychain it signs in from). If the CLI needs
  more, its turn fails.
- **Codex workers are not walled for reading** (its own sandbox cannot run inside another): it blocks writes and
  network, but can read the owner's files.
- A test that needs a network, git or installed packages cannot run; there is no way yet to allow it.
- Pictures are not produced. Skills: `~/.claude/skills` and `~/.agents/skills` only.
