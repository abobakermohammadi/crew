// Shared welcome state, talk state machine, and /v1/welcome client for Mac and iPhone.
import Foundation

struct WelcomeTopic: Codable, Identifiable, Hashable, Sendable {
    var id: String
    var label: String
    var preview: String
    var sentences: [String]
    var showLabel: String? = nil
    var target: String? = nil
}

struct WelcomeTool: Codable, Identifiable, Hashable, Sendable {
    var id: String
    var name: String
    var installed: Bool
    var signedIn: Bool? = nil
    var ready: Bool
}

struct WelcomePayload: Codable, Equatable, Sendable {
    var status: String
    var seen: Bool
    var existing: Bool
    var replay: Bool
    var name: String
    var metDay: String? = nil
    var device: String
    var greeting: String
    var intro: [String]
    var askName: String
    var promptTopic: String
    var doneChoice: String
    var firstStep: String
    var quietLine: String
    var toolsSummary: String
    var tools: [WelcomeTool]
    var topics: [WelcomeTopic]
}

extension GatewayClient {
    func welcome(device: String, replay: Bool = false) async throws -> WelcomePayload {
        var query = [URLQueryItem(name: "device", value: device)]
        if replay { query.append(.init(name: "replay", value: "1")) }
        return try await get("v1/welcome", query: query, timeout: 15)
    }

    @discardableResult
    func welcomeAction(_ action: String, device: String, name: String? = nil) async throws -> WelcomePayload {
        struct Body: Encodable {
            var `do`: String
            var device: String
            var name: String?
        }
        return try await post("v1/welcome", json: Body(do: action, device: device, name: name), timeout: 15)
    }
}

enum WelcomeStage: String, Equatable, Sendable {
    case intro, tools, topics, closing
}

struct WelcomeEntry: Identifiable, Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        case alfred(String)
        case you(String)
        case tools
        case preview(WelcomeTopic)
    }
    var id: String
    var kind: Kind
}

/// Pure, sequential talk controller: reveals one line at a time, or all at once on tap / reduced motion.
struct WelcomeTalk: Equatable, Sendable {
    private(set) var stage: WelcomeStage = .intro
    private(set) var name = ""
    private(set) var entries: [WelcomeEntry] = []
    private(set) var pending: [WelcomeEntry] = []
    private(set) var typing = false
    private(set) var askedTopics: [String] = []
    private var seq = 0

    private mutating func nextId() -> String {
        seq += 1
        return "w-\(seq)"
    }

    private mutating func enqueue(_ kinds: [WelcomeEntry.Kind], reducedMotion: Bool) {
        let items = kinds.map { WelcomeEntry(id: nextId(), kind: $0) }
        if reducedMotion {
            entries.append(contentsOf: items)
            typing = false
        } else {
            pending.append(contentsOf: items)
            typing = !pending.isEmpty
        }
    }

    mutating func start(_ payload: WelcomePayload, reducedMotion: Bool) {
        stage = .intro
        name = payload.name
        entries = [WelcomeEntry(id: nextId(), kind: .alfred(payload.greeting))]
        pending = []
        typing = false
        askedTopics = []
        enqueue(payload.intro.map { .alfred($0) }, reducedMotion: reducedMotion)
    }

    @discardableResult
    mutating func revealNext() -> Bool {
        guard !pending.isEmpty else {
            typing = false
            return false
        }
        entries.append(pending.removeFirst())
        typing = !pending.isEmpty
        return true
    }

    @discardableResult
    mutating func revealAll() -> Bool {
        guard !pending.isEmpty || typing else { return false }
        entries.append(contentsOf: pending)
        pending.removeAll()
        typing = false
        return true
    }

    mutating func submitName(_ raw: String, toolsSummary: String, reducedMotion: Bool) {
        revealAll()
        let clean = WelcomeRule.cleanName(raw)
        name = clean
        stage = .tools
        entries.append(WelcomeEntry(id: nextId(), kind: .you(clean.isEmpty ? "Let's see what's here" : "Call me \(clean)")))
        enqueue([
            .alfred(clean.isEmpty ? "Let's look at what is on this computer." : "Good to meet you, \(clean)."),
            .alfred(toolsSummary.isEmpty ? "Checking your tools…" : toolsSummary),
            .tools,
        ], reducedMotion: reducedMotion)
    }

    mutating func goTopics(_ promptTopic: String, reducedMotion: Bool) {
        revealAll()
        stage = .topics
        entries.append(WelcomeEntry(id: nextId(), kind: .you("What can Crew do?")))
        enqueue([.alfred(promptTopic.isEmpty ? "What do you want to know?" : promptTopic)], reducedMotion: reducedMotion)
    }

    mutating func pickTopic(_ topic: WelcomeTopic, reducedMotion: Bool) {
        revealAll()
        if !askedTopics.contains(topic.id) { askedTopics.append(topic.id) }
        stage = .topics
        entries.append(WelcomeEntry(id: nextId(), kind: .you(topic.label)))
        var items = topic.sentences.map { WelcomeEntry.Kind.alfred($0) }
        items.append(.preview(topic))
        enqueue(items, reducedMotion: reducedMotion)
    }

    mutating func finishPrompt(_ doneLabel: String, reducedMotion: Bool) {
        revealAll()
        stage = .closing
        entries.append(WelcomeEntry(id: nextId(), kind: .you(doneLabel.isEmpty ? "That's enough, let's start" : doneLabel)))
        enqueue([
            .alfred("Whenever you're ready, start right there."),
            .alfred("You can bring me back anytime with /tour or in Settings > Alfred."),
        ], reducedMotion: reducedMotion)
    }
}

enum WelcomeRule {
    static func cleanName(_ raw: String) -> String {
        let single = raw.replacingOccurrences(of: #"[\r\n\t\x00-\x1f\x7f]"#, with: " ", options: .regularExpression)
        let squashed = single.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return String(squashed.prefix(60))
    }

    static func isTourCommand(_ text: String) -> Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "/tour"
    }

    static func shortToolName(_ tool: WelcomeTool) -> String {
        switch tool.id.lowercased() {
        case "claude": "Claude"
        case "codex": "Codex"
        case "agy", "antigravity": "Antigravity"
        case "opencode": "OpenCode"
        default: tool.name.isEmpty ? tool.id : tool.name
        }
    }

    private static func joinList(_ names: [String]) -> String {
        switch names.count {
        case 0: return ""
        case 1: return names[0]
        case 2: return "\(names[0]) and \(names[1])"
        default: return names.dropLast().joined(separator: ", ") + ", and " + names[names.count - 1]
        }
    }

    static func summarizeTools(_ tools: [WelcomeTool]) -> String {
        guard !tools.isEmpty else { return "Checking which tools are on this computer." }
        let order: [String: Int] = ["codex": 0, "claude": 1, "agy": 2, "antigravity": 2, "opencode": 3]
        let sorted = tools.sorted { (order[$0.id.lowercased()] ?? 9) < (order[$1.id.lowercased()] ?? 9) }
        let installed = sorted.filter(\.installed)
        let signedOut = installed.filter { $0.signedIn == false }
        let missing = sorted.filter { !$0.installed && $0.id.lowercased() != "opencode" }

        var parts = [String]()
        if !installed.isEmpty {
            parts.append("I found \(joinList(installed.map(shortToolName))).")
        } else {
            parts.append("I didn't find \(joinList(missing.map(shortToolName))) on this computer yet.")
        }
        if !signedOut.isEmpty {
            let names = joinList(signedOut.map(shortToolName))
            parts.append("\(names) \(signedOut.count == 1 ? "isn't" : "aren't") signed in yet.")
        }
        if !installed.isEmpty && !missing.isEmpty {
            let names = joinList(missing.map(shortToolName))
            parts.append("\(names) \(missing.count == 1 ? "is" : "are") missing, want \(missing.count == 1 ? "it" : "them")?")
        } else if installed.isEmpty {
            parts.append("Want to install one?")
        } else if signedOut.isEmpty {
            parts.append("Everything found is ready.")
        }
        return parts.joined(separator: " ")
    }

    private struct RawFile: Decodable {
        struct Override: Decodable {
            var label: String?
            var sentences: [String]?
            var showLabel: String?
            var target: String?
        }
        struct Topic: Decodable {
            var id: String
            var label: String
            var devices: [String]
            var preview: String?
            var showLabel: String?
            var target: String?
            var sentences: [String]
            var byDevice: [String: Override]?
        }
        var greeting: String
        var intro: [String]
        var askName: String
        var promptTopic: String
        var doneChoice: String
        var firstStep: String
        var existingLine: String
        var topics: [Topic]
    }

    static func decodeTopicsJSON(_ data: Data, device: String, tools: [WelcomeTool] = []) -> WelcomePayload? {
        guard let raw = try? JSONDecoder().decode(RawFile.self, from: data) else { return nil }
        let filtered: [WelcomeTopic] = raw.topics.compactMap { t in
            guard t.devices.contains(device) else { return nil }
            let over = t.byDevice?[device]
            return WelcomeTopic(
                id: t.id,
                label: over?.label ?? t.label,
                preview: t.preview ?? t.id,
                sentences: over?.sentences ?? t.sentences,
                showLabel: over?.showLabel ?? t.showLabel,
                target: over?.target ?? t.target
            )
        }
        return WelcomePayload(
            status: "welcome",
            seen: false,
            existing: false,
            replay: false,
            name: "",
            metDay: nil,
            device: device,
            greeting: raw.greeting,
            intro: raw.intro,
            askName: raw.askName,
            promptTopic: raw.promptTopic,
            doneChoice: raw.doneChoice,
            firstStep: raw.firstStep,
            quietLine: raw.existingLine,
            toolsSummary: summarizeTools(tools),
            tools: tools,
            topics: filtered
        )
    }

    static func locateHelloJSON(bundle: Bundle = .main, crewHome: String? = nil) -> URL? {
        if let url = bundle.url(forResource: "hello", withExtension: "json") { return url }
        if let crewHome {
            let candidate = URL(fileURLWithPath: crewHome).appendingPathComponent("web/hello.json")
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
        }
        var dir = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        for _ in 0..<4 {
            let candidate = dir.appendingPathComponent("web/hello.json")
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
            dir.deleteLastPathComponent()
        }
        return nil
    }
}
