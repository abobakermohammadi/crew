// Sample rooms. The Mac app keeps them in release too, for its `--demo` and snapshots.
#if DEBUG || os(macOS)
import SwiftUI

/// Rooms for `-demo`, so every room screen can be photographed.
@MainActor enum RoomDemo {
    private static let now = Date.now.timeIntervalSince1970 * 1000
    private static func ago(_ minutes: Double) -> Double { now - minutes * 60_000 }

    static let members = [
        RoomMember(id: "opus", role: "lead", name: "Opus", harness: "claude", model: "opus", effort: "high",
                   job: "Plan each round and judge what came back", state: "thinking", doing: "Judging the new home screen", where: "mac"),
        RoomMember(id: "astra", role: "advisor", name: "Astra", harness: "codex", model: "gpt", effort: "medium",
                   job: "Say how it could look cooler", where: "cloud"),
        RoomMember(id: "neon", role: "advisor", name: "Neon", harness: "antigravity", model: "neon",
                   job: "Check the plan for holes", where: "mac"),
        RoomMember(id: "haiku", role: "scout", name: "Haiku", harness: "claude", model: "haiku",
                   job: "Find code on GitHub we can reuse", where: "cloud"),
        RoomMember(id: "sonnet", role: "worker", name: "Sonnet", harness: "claude", model: "sonnet", effort: "medium",
                   job: "Build the screens", state: "working", doing: "Editing Home.swift", where: "mac"),
        RoomMember(id: "terra", role: "worker", name: "Terra", harness: "codex", model: "gpt", effort: "low",
                   job: "Tests and screenshots", state: "working", doing: "Running tests", where: "windows"),
    ]

    static let rules = RoomRules(skills: ["apple-design", "choreograph"],
                                 always: ["Scout GitHub for code we can reuse", "Simple and elegant"])

    static let accounts = [
        RoomAccount(id: "c1", tool: "codex", label: "account 1", windows: [RoomWindow(name: "5h", used: 96), RoomWindow(name: "week", used: 71)],
                    state: "resting", resumeAt: now + 4 * 3_600_000),
        RoomAccount(id: "c2", tool: "codex", label: "account 2", windows: [RoomWindow(name: "5h", used: 95), RoomWindow(name: "week", used: 40)],
                    state: "resting", resumeAt: now + (2 * 3600 + 37 * 60) * 1000),
        RoomAccount(id: "a1", tool: "claude", label: "account 1", windows: [RoomWindow(name: "5h", used: 97)], state: "resting",
                    resumeAt: now + 3 * 3_600_000),
    ]

    static let cards = [
        RoomCard(id: "k1", words: "make the home screen calmer, less stuff", title: "Calmer home", column: "done", order: 1,
                 proof: "42 tests pass, 2 screenshots", doneAt: ago(12)),
        RoomCard(id: "k2", words: "lines like my journal, and a dot when somebody talks", title: "Curved lines", column: "now", order: 2, taskIds: ["t2"]),
        RoomCard(id: "k3", words: "check it with big text too", title: "Large text", column: "check", order: 3, taskIds: ["t3"]),
        RoomCard(id: "k4", words: "the top bar is too busy bro", title: "Quieter top bar", column: "next", order: 4, taskIds: ["t4"]),
        RoomCard(id: "k5", words: "I want to see all my accounts and what's left", title: "Accounts view", column: "next", order: 5),
        RoomCard(id: "k6", words: "a sound when a round is better", title: "Round sound", column: "parked", order: 6,
                 why: "You said later."),
    ]

    static let rooms = [
        Room(id: "demo1", title: "Make Crew look amazing", goal: "Every screen looks calm, sharp and alive.",
             style: "Show off", project: "crew", projectId: "crew", state: .running, round: 4, startedAt: ago(190),
             updatedAt: ago(1), budget: RoomBudget(usedPercent: 46, stopAt: 80), members: members, rules: rules,
             counts: RoomCounts(ideas: 2, results: 2, unread: 3)),
        Room(id: "demo2", title: "Harbor on a phone", goal: "The showcase fits 390 px.", style: "Cool", project: "harbor",
             projectId: "harbor", state: .resting, round: 2, startedAt: ago(280), updatedAt: ago(95), restingWhy: "Every account that could go on is at 95 %.",
             resumeAt: now + (2 * 3600 + 37 * 60) * 1000, budget: RoomBudget(stopAt: 95, accounts: accounts),
             members: members.map { m in
                 var m = m
                 m.state = "idle"
                 m.doing = nil
                 m.waitingUntil = now + (2 * 3600 + 37 * 60) * 1000
                 return m
             }, rules: rules),
        Room(id: "demo3", title: "Fieldnotes for teams", goal: "Shared field research notebook built for offline interviews.",
             style: "Clean", project: "fieldnotes", projectId: "fieldnotes", state: .setup, round: 0,
             startedAt: ago(26), updatedAt: ago(2), budget: RoomBudget(usedPercent: 18, stopAt: 90),
             members: planMembers, rules: rules, plan: planReady),
    ]

    static let planMembers = [
        RoomMember(id: "lead", role: "lead", name: "Lead", harness: "claude", model: "opus", effort: "high",
                   job: "Drafts the plan and sync rules.", state: "thinking", where: "mac"),
        RoomMember(id: "scout", role: "scout", name: "Scout", harness: "claude", model: "haiku",
                   job: "Checks licences, skills, and spend.", state: "idle", where: "cloud"),
        RoomMember(id: "maya", role: "worker", name: "Maya", harness: "codex", model: "gpt", effort: "medium",
                   job: "Shapes capture, feed, and export.", state: "idle", where: "mac"),
        RoomMember(id: "kiran", role: "worker", name: "Kiran", harness: "antigravity", model: "neon",
                   job: "Builds Workers, R2, and Postgres.", state: "idle", where: "windows"),
        RoomMember(id: "customer", role: "customer", name: "Customer", harness: "codex", model: "gpt", effort: "low",
                   job: "Tests cold and flags rough spots.", state: "idle", where: "cloud"),
    ]

    static let planNodesReady: [String: RoomPlanNode] = [
        "goal": RoomPlanNode(
            id: "goal", kind: .goal, title: "Fieldnotes for teams",
            text: "Shared field research notebook built for offline interviews. Record voice or photos on the move, sync quietly when online, and export clean team digests.",
            items: [
                .init(k: "Success", v: "Capture in under 3 seconds offline; zero lost notes."),
                .init(k: "Users", v: "Small research teams (4–12 people)."),
                .init(k: "Budget", v: "Up to $50 / month running cost."),
            ],
            state: .planned, owner: "lead", by: "Lead", at: ago(28), x: 0, y: 32),
        "person": RoomPlanNode(
            id: "person", kind: .person, title: "Maya, researcher",
            text: "Primary user persona. Runs five field interviews a week with patchy mobile signal and needs clean quotes ready for Friday synthesis.",
            items: [
                .init(k: "Context", v: "One-handed phone capture in noisy rooms."),
                .init(k: "Pain", v: "Voice memos pile up unsearchable without transcripts."),
                .init(k: "Review", v: "Customer role tests this flow cold each polish round."),
            ],
            state: .planned, owner: "customer", by: "Lead", at: ago(26), x: 0, y: 144),
        "reuse-tiptap": RoomPlanNode(
            id: "reuse-tiptap", kind: .reuse, title: "Tiptap editor",
            text: "Reused ProseMirror-based rich text editor for clean Markdown notes, inline quote markers, and timestamped audio anchors.",
            items: [
                .init(k: "Repository", v: "ueberdosis/tiptap", link: "https://github.com/ueberdosis/tiptap"),
                .init(k: "Licence", v: "MIT (commercial use allowed)"),
                .init(k: "Pinned", v: "v2.10.3 · lock file"),
            ],
            state: .planned, owner: "scout", by: "Scout", at: ago(21), x: 0, y: 256),
        "skill-ux": RoomPlanNode(
            id: "skill-ux", kind: .skill, title: "fieldnotes-ux",
            text: "Text-only layout and accessibility guide kept inside this room. No scripts are executed and never installed in ~/.claude.",
            items: [
                .init(k: "Source", v: "local/skills/fieldnotes-ux/SKILL.md"),
                .init(k: "Commit", v: "a91c4e2 · MIT"),
                .init(k: "Safety", v: "Scanned: no secrets, no shell scripts."),
            ],
            state: .planned, owner: "scout", by: "Scout", at: ago(18), x: 0, y: 368),
        "screen-capture": RoomPlanNode(
            id: "screen-capture", kind: .screen, title: "Capture view",
            text: "Fast single-thumb screen with record button, quick tags, photo strip, and an unmistakable offline queue counter.",
            items: [
                .init(k: "Offline", v: "Writes straight to IndexedDB before network."),
                .init(k: "Targets", v: "Phone 390px and desktop 1100–1440px."),
            ],
            state: .planned, owner: "maya", by: "Maya", at: ago(16), x: 278, y: 32),
        "screen-feed": RoomPlanNode(
            id: "screen-feed", kind: .screen, title: "Team feed",
            text: "Chronological list of synced interviews with instant transcript search, speaker filters, and one-line review comments.",
            items: [
                .init(k: "Realtime", v: "Updates via Supabase channel when teammates post."),
                .init(k: "Filters", v: "Project, interviewer, tag, unsynced."),
            ],
            state: .planned, owner: "maya", by: "Maya", at: ago(15), x: 278, y: 144),
        "screen-export": RoomPlanNode(
            id: "screen-export", kind: .screen, title: "Review & export",
            text: "Weekly synthesis desk built with Tiptap. Pulls highlighted quotes side by side and exports clean Markdown or PDF summaries.",
            items: [
                .init(k: "Formats", v: "Markdown, plain text, print-ready PDF."),
                .init(k: "Undo", v: "Reads append-only Audit log for safe reverts."),
            ],
            state: .planned, owner: "maya", by: "Maya", at: ago(13), x: 278, y: 256),
        "reuse-dexie": RoomPlanNode(
            id: "reuse-dexie", kind: .reuse, title: "Dexie.js",
            text: "Reused IndexedDB wrapper powering the durable local queue on phones and laptops so interviews survive reloads and tunnels.",
            items: [
                .init(k: "Repository", v: "dexie/Dexie.js", link: "https://github.com/dexie/Dexie.js"),
                .init(k: "Licence", v: "Apache-2.0 (notice included)"),
                .init(k: "Pinned", v: "v4.0.10 · lock file"),
            ],
            state: .planned, owner: "scout", by: "Scout", at: ago(20), x: 278, y: 368),
        "flow-sync": RoomPlanNode(
            id: "flow-sync", kind: .flow, title: "Online now?",
            text: "Checks connection health before upload. Yes sends audio and JSON straight to Cloudflare; No queues the patch locally and retries when signal returns.",
            items: [
                .init(k: "Yes", v: "Upload audio to R2, metadata to Supabase."),
                .init(k: "No", v: "Save to Dexie queue; merge on reconnect."),
            ],
            state: .planned, owner: "lead", by: "Lead", at: ago(12), x: 556, y: 32),
        "service-merge": RoomPlanNode(
            id: "service-merge", kind: .service, title: "Conflict merge",
            text: "Deterministic patch merger running in a Cloudflare Worker. Combines concurrent offline tag and transcript edits without clobbering either version.",
            items: [
                .init(k: "Added", v: "New since Go · Lead · 10:41"),
                .init(k: "Why", v: "Prevents silent overwrites on reconnect."),
                .init(k: "Tests", v: "14 replay cases covering clock skew."),
            ],
            state: .planned, owner: "lead", by: "Lead", at: ago(5),
            why: "Two researchers edited the same note offline in dry-run; added a lightweight Worker merge step.",
            isNew: true, x: 556, y: 144),
        "data-audit": RoomPlanNode(
            id: "data-audit", kind: .data, title: "Audit log",
            text: "Append-only timeline of edits, merges, and exports. Lets any teammate inspect or restore an earlier wording in one click.",
            items: [
                .init(k: "Added", v: "New since Go · Kiran · 10:49"),
                .init(k: "Why", v: "Safe undo history for shared notes."),
                .init(k: "Retention", v: "90 days rolling per workspace."),
            ],
            state: .planned, owner: "kiran", by: "Kiran", at: ago(3),
            why: "Customer asked how to see who changed a quote; added append-only events table.",
            isNew: true, x: 556, y: 256),
        "data-notes": RoomPlanNode(
            id: "data-notes", kind: .data, title: "Notes & clips",
            text: "Core Postgres tables (teams, notes, segments, tags) paired with signed object pointers to encrypted audio clips in R2.",
            items: [
                .init(k: "Security", v: "Row-level security scoped by team_id."),
                .init(k: "Schema", v: "Versioned SQL migrations inside repo."),
            ],
            state: .planned, owner: "kiran", by: "Kiran", at: ago(11), x: 556, y: 368),
        "risk-cost": RoomPlanNode(
            id: "risk-cost", kind: .risk, title: "Audio cost spike",
            text: "Uncapped voice transcription could blow past the $50 monthly budget if a team uploads multi-hour workshops in bulk.",
            items: [
                .init(k: "Mitigation", v: "Hard cap 20 transcription hours / team / mo."),
                .init(k: "Fallback", v: "Pause auto-transcribe at 90%; notify owner."),
            ],
            state: .planned, owner: "scout", by: "Scout", at: ago(8), x: 556, y: 480),
        "service-cf": RoomPlanNode(
            id: "service-cf", kind: .service, title: "Cloudflare",
            text: "Hosts the web app, edge API Workers, Conflict merge endpoint, and R2 object storage for raw voice clips with zero egress fees.",
            items: [
                .init(k: "Workers", v: "Upload signing, transcription trigger, merge."),
                .init(k: "R2", v: "Audio clips encrypted at rest, 30-day archive."),
                .init(k: "Cost", v: "$5 / mo base plan."),
            ],
            state: .planned, owner: "kiran", by: "Kiran", at: ago(10), x: 834, y: 32),
        "needs-keys": RoomPlanNode(
            id: "needs-keys", kind: .needsYou, title: "Production keys",
            text: "Creating live Supabase and Cloudflare accounts, billing, and API tokens is never done alone. All local and mock-backed work continues without waiting.",
            items: [
                .init(k: "Needed", v: "Supabase URL + anon/service key."),
                .init(k: "Needed", v: "Cloudflare R2 bucket token."),
                .init(k: "Rule", v: "Go never covers accounts, keys, or publishing."),
            ],
            state: .needsYou, owner: "kiran", by: "Kiran", at: ago(6), x: 834, y: 144),
        "service-sb": RoomPlanNode(
            id: "service-sb", kind: .service, title: "Supabase",
            text: "Managed Postgres database, magic-link team auth, Row Level Security, and Realtime subscriptions for the shared Team feed.",
            items: [
                .init(k: "Tables", v: "teams, members, notes, clips, audit_events."),
                .init(k: "Local dev", v: "Runs against local stub until keys are added."),
                .init(k: "Cost", v: "$25 / mo Pro tier."),
            ],
            state: .planned, owner: "kiran", by: "Kiran", at: ago(9), x: 834, y: 368),
        "money": RoomPlanNode(
            id: "money", kind: .money, title: "Monthly cost",
            text: "Estimated steady running cost for a team of 8 recording 15 hours of interviews per month. Inside the $50 ceiling with no surprises.",
            items: [
                .init(k: "Supabase Pro", v: "$25 / mo · Postgres, Auth, Realtime"),
                .init(k: "Cloudflare", v: "$5 / mo · Workers Paid + R2 storage"),
                .init(k: "Transcription", v: "$16 / mo · capped at 20h / team"),
                .init(k: "Payment", v: "Owner cards only — room never pays."),
            ],
            state: .planned, owner: "scout", by: "Scout", at: ago(4), x: 834, y: 480),
    ]

    static let planEdges: [String: RoomPlanEdge] = [
        "e1":  .init(id: "e1",  from: "goal",           to: "screen-capture", label: "scope"),
        "e2":  .init(id: "e2",  from: "person",         to: "screen-feed",    label: "uses"),
        "e3":  .init(id: "e3",  from: "reuse-tiptap",   to: "screen-export",  label: "editor"),
        "e4":  .init(id: "e4",  from: "skill-ux",       to: "screen-export",  label: "rules"),
        "e5":  .init(id: "e5",  from: "screen-capture", to: "flow-sync",      label: "save"),
        "e6":  .init(id: "e6",  from: "screen-feed",    to: "service-merge",  label: "drafts"),
        "e7":  .init(id: "e7",  from: "screen-export",  to: "data-audit",     label: "history"),
        "e8":  .init(id: "e8",  from: "reuse-dexie",    to: "data-notes",     label: "queue"),
        "e9":  .init(id: "e9",  from: "flow-sync",      to: "service-cf",     label: "Yes"),
        "e10": .init(id: "e10", from: "flow-sync",      to: "service-merge",  label: "No"),
        "e11": .init(id: "e11", from: "service-merge",  to: "data-audit",     label: "logs"),
        "e12": .init(id: "e12", from: "data-audit",     to: "data-notes",     label: "patch"),
        "e13": .init(id: "e13", from: "data-notes",     to: "risk-cost",      label: "audio"),
        "e14": .init(id: "e14", from: "data-notes",     to: "service-sb",     label: "tables"),
        "e15": .init(id: "e15", from: "service-merge",  to: "service-sb",     label: "sync"),
        "e16": .init(id: "e16", from: "service-cf",     to: "needs-keys",     label: "needs"),
        "e17": .init(id: "e17", from: "needs-keys",     to: "service-sb",     label: "unlocks"),
        "e18": .init(id: "e18", from: "service-sb",     to: "money",          label: "$25"),
        "e19": .init(id: "e19", from: "risk-cost",      to: "money",          label: "caps"),
    ]

    static let planQuestions: [String: RoomPlanQuestion] = [
        "q1": .init(id: "q1", text: "Cap auto-transcription at 20 hours per team each month?", suggest: "Yes, pause at 90% and notify"),
        "q2": .init(id: "q2", text: "Keep offline edits when two researchers change the same quote?", suggest: "Deterministic merge with audit log"),
    ]

    static let planReady = RoomPlan(
        rev: "4", state: .ready, goAt: nil, goRev: nil, days: 2,
        nodes: planNodesReady, edges: planEdges, questions: planQuestions)

    static let planRunning: RoomPlan = {
        var nodes = planNodesReady
        for id in ["goal", "reuse-dexie", "reuse-tiptap", "skill-ux", "service-cf", "service-sb"] {
            nodes[id]?.state = .works
        }
        nodes["service-merge"]?.state = .building
        var questions = planQuestions
        for (id, question) in planQuestions { questions[id]?.answer = question.suggest }
        return RoomPlan(
            rev: "4", state: .go, goAt: ago(12), goRev: "4", days: 2,
            nodes: nodes, edges: planEdges, questions: questions)
    }()

    private static func say(_ id: String, _ minutes: Double, _ from: String, _ kind: String, _ text: String,
                            to: [String] = [], _ attachments: [RoomAttachment] = []) -> RoomMessage {
        RoomMessage(id: id, at: ago(minutes), round: 4, from: from, to: to, kind: kind, text: text, attachments: attachments)
    }

    static func update(_ id: String) -> RoomUpdate {
        let room = rooms.first { $0.id == id } ?? rooms[0]
        if room.id == "demo2" {
            return RoomUpdate(rev: "1", room: room, messages: [
                say("x1", 40, "opus", "say", "Resting until the limit resets. We go on by ourselves."),
            ], cards: Array(cards.suffix(3)))
        }
        if room.id == "demo3" {
            return RoomUpdate(rev: "4", room: room, messages: [
                say("p1", 21, "scout", "find", "Picked Tiptap (MIT) and Dexie.js (Apache-2.0) with lock files."),
                say("p2", 8, "scout", "advice", "Added 20h / team cap to hold spend at $46 / mo."),
                say("p3", 6, "kiran", "say", "Marked live tokens as Needs you; local stub ready."),
                say("p4", 2, "lead", "plan", "Plan rev 4 ready for Go — waiting on your call."),
            ], tasks: [
                RoomTask(id: "pt1", round: 1, title: "Scaffold Worker routes and local R2 mock", member: "kiran", state: "done", startedAt: ago(11), doneAt: ago(8)),
                RoomTask(id: "pt2", round: 1, title: "Verify SQL migrations and RLS locally", member: "kiran", state: "done", startedAt: ago(9), doneAt: ago(6)),
                RoomTask(id: "pt3", round: 2, title: "Conflict merge worker step", member: "lead", state: "running", startedAt: ago(4)),
            ], cards: Array(cards.prefix(4)))
        }
        return RoomUpdate(rev: "1", room: room, messages: [
            say("m0", 34, "opus", "system", "Round 4 started"),
            say("m1", 33, "haiku", "find", "Found a tiny MIT spring-line library. We only need 40 lines of it.",
                [.init(kind: "link", title: "github.com/example/threadline", ref: "https://github.com/example/threadline")]),
            say("m2", 30, "opus", "plan", "This round: calmer home, curved lines in the room, one accent only."),
            say("m3", 28, "astra", "advice", "Way cooler if the line lights up only while someone talks."),
            say("m4", 27, "neon", "advice", "Check this: the graph must fold away, or chat gets no room."),
            say("m5", 25, "you", "say", "Yes, simple and elegant. Keep the boxes soft."),
            say("m55", 24, "opus", "say", "Added 2 to the board: quieter top bar, accounts view."),
            say("m6", 12, "sonnet", "say", "Home is in. Projects fold open and nothing jumps.", to: ["opus"]),
            say("m7", 6, "terra", "result", "42 tests pass. Screenshots attached.",
                [.init(kind: "image", title: "Home, after", ref: "demo:after")]),
            say("m8", 2, "opus", "say", "Better than round 3. One thing left: the top bar is busy."),
        ], tasks: [
            RoomTask(id: "t1", round: 4, title: "Calmer home screen", member: "sonnet", state: "done", startedAt: ago(150), doneAt: ago(105)),
            RoomTask(id: "t2", round: 4, title: "Curved lines and a travelling dot", member: "sonnet", state: "running", startedAt: ago(48)),
            RoomTask(id: "t3", round: 4, title: "Screenshots at two text sizes", member: "terra", state: "checking", startedAt: ago(30)),
            RoomTask(id: "t4", round: 4, title: "Quieter top bar", member: "sonnet", state: "next"),
            RoomTask(id: "t5", round: 3, title: "Glow behind every card", member: "sonnet", state: "undone"),
        ], ideas: [
            RoomIdea(id: "i1", at: ago(20), from: "astra", title: "The done moment draws all lines into one point",
                     why: "It makes the end of a room feel earned."),
            RoomIdea(id: "i2", at: ago(31), from: "haiku", title: "Borrow the spring line from threadline",
                     why: "MIT, small, and already feels right.", link: "https://github.com/example/threadline"),
            RoomIdea(id: "i3", at: ago(90), from: "neon", title: "A sound when a round is better",
                     why: "You can hear it from across the room.", state: "later"),
        ], results: [
            RoomResult(id: "r1", at: ago(6), round: 4, title: "Home, calmer", note: "One line per chat, more air.",
                       image: "demo:after", before: "demo:before", proof: "42 tests pass, 2 screenshots"),
            RoomResult(id: "r2", at: ago(70), round: 3, title: "Faster open", note: "The chat opens without a blank frame.",
                       proof: "310 ms to 90 ms"),
        ], reused: [
            RoomReused(name: "threadline", url: "https://github.com/example/threadline", licence: "MIT", what: "The curve between two boxes"),
        ], cards: cards)
    }

    static let later = [
        RoomMessage(id: "l1", round: 4, from: "astra", to: ["opus"], kind: "advice", text: "Drop the second ring up top. One is enough."),
        RoomMessage(id: "l2", round: 4, from: "opus", to: ["sonnet"], kind: "plan", text: "Sonnet, take the top bar down to two things."),
        RoomMessage(id: "l3", round: 4, from: "sonnet", to: ["opus"], text: "On it."),
        RoomMessage(id: "l4", round: 4, from: "haiku", kind: "find", text: "Another app folds its header the same way. Ours is calmer."),
        RoomMessage(id: "l5", round: 4, from: "sonnet", to: ["opus"], text: "Done. Way calmer."),
    ]
}

/// A drawn stand-in for a screenshot.
struct RoomDemoPicture: View {
    var after: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: after ? 12 : 5) {
            Capsule().fill(.white.opacity(0.7)).frame(width: 52, height: 7)
            ForEach(0..<(after ? 3 : 7), id: \.self) { i in
                RoundedRectangle(cornerRadius: after ? 9 : 2)
                    .fill(.white.opacity(0.09))
                    .strokeBorder(after ? .clear : Theme.yellow.opacity(0.5))
                    .frame(height: after ? 28 : 11)
                    .overlay(alignment: .leading) {
                        Circle().fill(after && i == 0 ? Theme.orange : .white.opacity(0.4)).frame(width: 6, height: 6).padding(.leading, 9)
                    }
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .frame(maxWidth: .infinity)
        .frame(height: 170)
        .background(Color.black)
    }
}
#endif
