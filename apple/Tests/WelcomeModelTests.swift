import Foundation

/// Parse-checked tests for `WelcomeTalk` and `WelcomeRule` on iOS/Shared.
enum WelcomeModelChecks {
    static func verifyAll() -> Bool {
        let tools = [
            WelcomeTool(id: "codex", name: "Codex", installed: true, signedIn: true, ready: true),
            WelcomeTool(id: "claude", name: "Claude Code", installed: true, signedIn: false, ready: false),
            WelcomeTool(id: "antigravity", name: "Antigravity", installed: false, signedIn: false, ready: false),
        ]
        let summary = WelcomeRule.summarizeTools(tools)
        let hasInstalled = summary.contains("I found Codex and Claude.")
        let hasSignedOut = summary.contains("Claude isn't signed in yet.")
        let hasMissing = summary.contains("Antigravity is missing, want it?")

        let sampleTopic = WelcomeTopic(
            id: "chats",
            label: "Chats with your agents",
            preview: "chats",
            sentences: ["Pick a project and start a thread."],
            showLabel: "Show me",
            target: "newChat"
        )
        let payload = WelcomePayload(
            status: "welcome",
            seen: false,
            existing: false,
            replay: false,
            name: "",
            metDay: nil,
            device: "iphone",
            greeting: "Hi, I'm Alfred. I look after your crew.",
            intro: ["Ask me anything."],
            askName: "What should I call you?",
            promptTopic: "What do you want to know?",
            doneChoice: "That's enough, let's start",
            firstStep: "Tell me what you want to make",
            quietLine: "I can show you around Crew anytime.",
            toolsSummary: summary,
            tools: tools,
            topics: [sampleTopic]
        )

        var talk = WelcomeTalk()
        talk.start(payload, reducedMotion: true)
        talk.submitName("Sam", toolsSummary: payload.toolsSummary, reducedMotion: true)
        talk.goTopics(payload.promptTopic, reducedMotion: true)
        talk.pickTopic(sampleTopic, reducedMotion: true)
        talk.finishPrompt(payload.doneChoice, reducedMotion: true)

        return hasInstalled && hasSignedOut && hasMissing
            && talk.stage == .closing
            && talk.name == "Sam"
            && talk.askedTopics == ["chats"]
            && WelcomeRule.cleanName("  Sam  ") == "Sam"
            && WelcomeRule.isTourCommand("/tour")
            && !WelcomeRule.isTourCommand("/help")
    }
}
