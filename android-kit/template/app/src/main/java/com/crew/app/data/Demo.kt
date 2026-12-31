// Invented example data, so every page works without a computer.
package com.crew.app.data

import com.crew.app.net.*

object Demo {
    private val now get() = System.currentTimeMillis()

    val state get() = CrewState(
        rev = "demo", at = now, away = true,
        machines = listOf(Machine("MacBook", true), Machine("Mac mini", false, "asleep")),
        agents = listOf(
            Agent("a1", "claude", "claude", "Fix the showcase page", "Testing", "harbor", "MacBook", "waiting", now, true, true, "p1"),
            Agent("a2", "codex", "codex", "Review PR 7", "reading diff", "harbor", "MacBook", "working", now, true, true),
            Agent("a3", "antigravity", "antigravity", "Nightly backup", "Copying", "meadow", "MacBook", "working", now - 60_000, true, true),
            Agent("a4", "claude", "claude", "Pricing page", "ready for you", "meadow", "MacBook", "done", now - 120_000, true, false),
        ),
        approvals = listOf(Approval("p1", "a1", "harbor", "Run the tests", "npm test", truncated = false, at = now)),
    )

    fun chat(id: String) = Chat(id, listOf(
        ChatMessage("1", "you", "The showcase page breaks on mobile. Fix it and run the tests."),
        ChatMessage("2", "agent", "I'll look at the page first."),
        ChatMessage("3", "tool", "src/showcase.tsx", "ok", name = "Read"),
        ChatMessage("4", "agent", "Found it. The grid has a fixed width."),
    ), "demo")

    val limits = Limits(0, listOf(
        ToolLimit("claude", listOf(LimitWindow("5h", 74.0), LimitWindow("week", 22.0)), "ok"),
        ToolLimit("codex", listOf(LimitWindow("week", 96.0)), "low"),
        ToolLimit("antigravity", why = "Not read yet"),
    ))
    val logins = Logins(listOf(
        Account("own1", "codex", "Private", "Private", "ok", true, listOf(LimitWindow("week", 7.0))),
        Account("own2", "codex", "Studio", "Studio", "out", true, listOf(LimitWindow("week", 100.0))),
    ))
    val health = Health(listOf(MachineHealth("MacBook", "mac", 71.0, 38.0, 6.9e9, 8.6e9, 4.0e9, 2.45e11, 64.0)))
}
