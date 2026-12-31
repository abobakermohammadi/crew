# Chief

The owner's head agent. Plain Node (22.13+), no packages. Contract: `../docs/CHIEF.md`.

    cd chief && npm test

## Wiring into the gateway

```js
import { createChief } from '../chief/chief.mjs';

const chief = createChief({
  gateway: {                                           // the only way Chief touches agents
    state: () => state.read({}),                       // -> {agents: [...]}
    chat: ({ agent, limit }) => chat.read({ agent, limit }),
    send: (m) => actions.send(m),                      // {agent, text, requestId}
    feed: ({ limit }) => feed.page({ limit }),
  },
  transcribe: (file) => brain.transcribe(file),        // optional -> text
  sort: ({ text }) => brain.sortForChief(text),        // optional -> {intent: 'status'|'brief'|'limits'|'feed'|'help'}
  locker,                                              // optional, from ../locker (createLocker)
  notify: ({ title, body, urgent }) => push.chief(...),// optional, for things Chief says first
});
setInterval(() => chief.tick(), 60_000).unref();       // reminders; one local review a night (23:00 on)
chief.onState(state);                                  // on every new State: what Chief speaks up about
chief.hello();                                         // on each phone/watch GET /v1/state and /v1/chat: the morning card
chief.onLimits(limits);                                // on every new Limits: notices, and skips a harness that is out
```

The Telegram bot starts by itself once `chief.json` has its token; with `sync` set up, only the laptop holding the lease listens.
Without `onState`, Chief looks at the agents once every 10 minutes from `tick`.

| Call | For |
|---|---|
| `chief.agent()` | pinned first entry of `State.agents` (`id: 'chief'`; adds `pinned`, `harness`, `effort`) |
| `chief.chat({limit, since, wait, signal})` | `GET /v1/chat?agent=chief`, same shape, long poll. Journal lines are `role:'tool'`. A message may carry `actions:[{id,label}]` |
| `chief.send({text, requestId, forwarded?, voice?})` | `POST /v1/send`. Returns at once; the answer arrives through `chat` |
| `chief.media({url \| file, type, text?, forwarded?, voice?})` | a link, video, photo or voice note. Delete `file` after `chief.idle()` |
| `chief.actions.run(id)` | a button press (new route, e.g. `POST /v1/chief/action {id}`) |
| `chief.listHarnesses({refresh?})` | `GET /v1/harnesses` |
| `chief.config({harness?, model?, effort?, scope, project?, clear?})` | the picker; `scope` = `message`, `chat`, `project` |
| `chief.projectChoice(name)` | what the owner picked for a project |
| `chief.journal()`, `chief.stop()`, `chief.meter()`, `chief.close()` | |

Rules for the wiring:
- `send`, `media`, `config`, `memory` and `actions.run` must only be reachable by the owner (app token, or the owner's Telegram chat). Never from `/agent/*` or machine routes.
- Set `forwarded` for anything the owner passed on, and `voice` for a transcript. Forwarded text is data; a transcript only ever drafts.
- Errors carry `status` and a plain message.

## Who answers

`claude` -> `codex` -> `antigravity` (change with `order`), each through its own CLI and the owner's plan. The CLIs get argv arrays, no shell, an empty folder, no API keys in their environment and no login files are read.

| Harness | How tools are kept off |
|---|---|
| claude | `--tools ""`, `--safe-mode`, no MCP, no settings |
| codex | user config ignored, read-only sandbox, shell and other tools disabled |
| antigravity | no such switch: deny rules, plan mode, sandbox, and it never gets pictures or outside text |

`api` is off unless it has a key and a monthly cap, and only takes over if `order` names it.

## `~/.config/crew/chief.json` (all optional; Chief never writes it)

```json
{
  "order": ["claude", "codex", "antigravity"],
  "api": { "style": "openai", "url": "https://…/v1/chat/completions", "key": "…", "model": "…", "prices": { "…": { "input": 0, "output": 0 } } },
  "monthlyCapUsd": 0,
  "dailyTokens": 300000,
  "telegram": { "token": "NEW bot, not the brain bot", "ownerChatId": 0 },
  "sync": { "remote": "git@github.com:…/private.git" },
  "hubFile": "…/dashboard/projects.json",
  "quietFrom": 23, "quietTo": 9, "maxNotesPerDay": 5,
  "claudePath": "claude", "codexPath": "codex", "agyPath": "agy", "orcaPath": "orca"
}
```

`style: "anthropic"` needs only `key` (model ids and prices are in `models.mjs`). Under launchd the PATH is short: give full paths.

Data is in `~/.config/crew/chief/`: conversation, memory (private local JSON, see [Alfred memory](../docs/ALFRED-MEMORY.md)), ideas, usage ledger, search index.

## Also
- Good morning: once a day, on the first `hello` after 05:00 and 4 quiet hours, a chat row with `card: "morning"`. No facts, no card.
- Project hub: open tasks and roadmap counts are read (never written) for questions about work; "open work" answers with no AI.
- "queue: …" puts a job on the shared list; whichever laptop claims it answers it (drafts only, no memory changes). "jobs" lists them.

## Not here yet
An Instagram inbox, and AI wording for the things Chief says first (they are plain sentences).
