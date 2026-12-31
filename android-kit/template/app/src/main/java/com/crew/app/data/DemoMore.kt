// Invented examples for the later pages: `store.read(DemoMore.changes) { it.changes(id) }`. Add more the same way.
package com.crew.app.data

import com.crew.app.net.*

object DemoMore {
    private val now get() = System.currentTimeMillis()

    val changes = Changes(listOf(ChangedFile("src/showcase.tsx", "modified", 2, 2, listOf(DiffLine("-", "width: 960"), DiffLine("+", "width: 100%"))),
        ChangedFile("tests/showcase.test.mjs", "added", 18, 0)))
    val artifacts = ArtifactList(listOf(Artifact("x1", "report.md", "text", size = 1200)))
    val tasks = TaskList(listOf(WorkTask("t1", "Run the tests", "command", "working", "npm test")))
    val todos = TodoList(listOf(Todo("1", "Make the grid fit a phone", "done"), Todo("2", "Run the tests", "working")))
    val commands = SlashCommands(listOf(SlashCommand("compact", "Make the chat shorter", source = "claude"), SlashCommand("review", "Review the changes", source = "project")))
    val mentions = MentionFiles(listOf(MentionFile("src", "folder"), MentionFile("src/showcase.tsx", "file")))
    val harnesses = HarnessList(listOf(
        Harness("claude", "Claude", true, models = listOf(HarnessModel("opus", "Opus", listOf("low", "high"), "high"))),
        Harness("codex", "Codex", false, "not signed in")))
    val limitStop = LimitStop(true, System.currentTimeMillis() + 3_600_000, null, LimitAccount("own1", "Private", 93))
    val undo = UndoLook(true, "t1", listOf(UndoFile("src/showcase.tsx", "restore")))
    val space = ChatSpace(106_000, 200_000, listOf(SpacePart("Setup", 21_000), SpacePart("Files and commands", 62_000)), true)
    val projects = ProjectList(listOf(Project("p1", "harbor"), Project("p2", "meadow")))
    val files = ProjectFiles("", listOf(ProjectFile("src", "src", "folder"), ProjectFile("notes.md", "notes.md", "file", 900)))
    val feed = FeedPage(listOf(FeedItem("f1", now, "idea", "A booking page trick", "Try it on one page first.", project = "harbor", by = "Claude")))
    val stats = UsageStats("all", 189, 244_000, 5.82e7, 71, 12, 31, 18, "Opus", (0..62).map { UsageDay("2026-0${1 + it / 28}-${(it % 28 + 1).toString().padStart(2, '0')}", it % 5) })
    val brief = Brief("harbor finished the showcase fix. The gateway tests failed in crew.", now)
    val memory = AlfredMemory(items = listOf(MemoryItem("1", "preference", "Short answers, bad news first", "2026-01-02")),
        pending = listOf(MemoryItem("2", "skill", "Before a release: run the tests")))
    val plugins = Plugins(listOf(Plugin("github", "GitHub", url = "https://example.com/mcp", source = "catalog", agents = listOf("Claude"), linked = true),
        Plugin("linear", "Linear", url = "https://example.com/linear", source = "catalog")), agents = listOf("Claude", "Codex"))
    private val crew = listOf(RoomMember("m1", "lead", "Opus", "claude", state = "working"), RoomMember("m2", "advisor", "Neon", "antigravity"),
        RoomMember("m3", "builder", "Terra", "codex"))
    val rooms = RoomList(listOf(Room("demo1", "Make the site calm", "Simple and quiet.", project = "harbor", state = "running", round = 4, members = crew)))
    val room = RoomUpdate("demo", rooms.rooms[0], listOf(RoomMessage("1", from = "m2", kind = "advice", text = "The graph must fold away.")),
        cards = listOf(RoomCard("c1", words = "Quieter top bar", column = "next"), RoomCard("c2", words = "Home", column = "done", proof = "42 tests pass")))
}
