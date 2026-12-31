import Foundation

extension Desk {
  static var tools: [Harness] {
    ["Claude Code", "Codex", "Antigravity"].enumerated().map { i, name in
      Harness(
        id: ["claude", "codex", "antigravity"][i], name: name, ready: true, why: nil,
        models: [["Opus", "Sonnet"], ["GPT-5", "GPT-5 mini"], ["Gemini Pro", "Gemini Flash"]][i].map
        { HarnessModel(id: $0, name: $0, efforts: ["low", "medium", "high"], effort: "medium") },
        restingUntil: nil, modes: [.init(id:"ask",name:"Ask me"), .init(id:"edits",name:"Edits are fine"), .init(id:"full",name:"Bypass permissions",says:"Run commands and change files without asking.")])
    }
  }
  func seed() {
    let now = Date.now.timeIntervalSince1970 * 1000
    recordHealth([
      .init(name: "MacBook", platform: "mac", at: now, heat: 54, cpu: 32, memUsed: 6.4e9, memTotal: 8.6e9,
            diskFree: 48e9, diskTotal: 245e9, battery: 80, charging: true, apps: [
              .init(id: "x1", name: "Google Chrome", cpu: 42, mem: 2.1e9),
              .init(id: "x2", name: "Xcode", cpu: 18, mem: 1.4e9),
              .init(id: "x4", name: "Claude", cpu: 9, mem: 6.4e8, agent: true),
              .init(id: "x5", name: "Preview", cpu: 1, mem: 2.3e8)
            ], stuck: [.init(id: "x3", name: "scrape.py", minutes: 1860, cpu: 98)]),
      .init(name: "Studio", platform: "windows", at: now, heat: 89, cpu: 84, memUsed: 18e9, memTotal: 32e9,
            diskFree: 21e9, diskTotal: 512e9, apps: [
              .init(id: "w1", name: "Microsoft Edge", cpu: 36, mem: 3.2e9),
              .init(id: "w2", name: "Visual Studio Code", cpu: 21, mem: 2.2e9),
              .init(id: "w3", name: "Codex", cpu: 18, mem: 960e6, agent: true),
              .init(id: "w4", name: "PowerShell", cpu: 6, mem: 172e6, agent: true)
            ])
    ])
    // Drawn readings for the demo only: the app itself keeps only what it really read.
    for h in hosts {
      history[h.name] = (0..<40).map { i in
        let w = Double((i * 37) % 11) - 5
        return HealthSample(at: .now.addingTimeInterval(Double(i - 40) * 15), heat: (h.heat ?? 50) + w, cpu: (h.cpu ?? 30) + w * 2, memory: (h.memoryPercent ?? 60) + w)
      }
    }
    limits = ["Claude", "Codex", "Antigravity"].enumerated().map { i, name in
      var windows = [
        LimitWindow(name: "5h", used: [68, 36, 21][i], resetsAt: Int(now) + (i + 1) * 3600000),
        LimitWindow(name: "week", used: [42, 21, 58][i], resetsAt: Int(now) + (i + 2) * 86400000)
      ]
      if i == 0 { windows.append(.init(name: "Weekly · Sonnet", used: 18, resetsAt: Int(now) + 172800000)) }
      return ToolLimit(id: name, windows: windows, state: "ok")
    }
    let cal = Calendar.current
    usage["all"] = UsageStats(range: "all", sessions: 189, messages: 243_715, tokens: 58_200_000, activeDays: 71, streak: 12, longestStreak: 31, peakHour: 18, favorite: "Opus",
      days: (0..<182).map { i in .init(date: HeatMap.key(cal.date(byAdding: .day, value: -i, to: .now)!, cal), count: i % 9 == 4 || i > 120 ? 0 : (i * 37) % 90 + 5) },
      models: [.init(name: "Opus", tool: "claude", tokens: 41_000_000), .init(name: "Sonnet", tool: "claude", tokens: 13_000_000), .init(name: "GPT-5", tool: "codex", tokens: 4_200_000)], building: nil)
    modes["0"] = "ask"
    spaces["0"] = Desk.sampleSpace
    todos["0"] = [.init(id: "1", text: "Save photos with each story", state: "done"), .init(id: "2", text: "Check older saves once", state: "doing"), .init(id: "3", text: "Test in airplane mode", state: "todo")]
    accountList = AccountList(accounts: [
      .init(id: "demo1", label: "ali…@gmail.com", state: "ok", active: true, windows: limits[1].windows),
      .init(id: "demo2", label: "ali…@gmail.com 2", state: "ok", active: false,
            windows: [.init(name: "5h", used: 0), .init(name: "week", used: 0)])
    ])
    let names = ["Fieldnotes", "Atlas", "Sundial", "Kindred"]
    projects = names.map { .init(id: $0, name: $0, remote: nil, places: [], at: nil) }
    for (i, title) in [
      "Offline reading", "Map transitions", "Share a notebook", "Import bookmarks",
      "Daily reminders", "Welcome screen", "Clawd",
    ].enumerated() {
      let id = i == 6 ? "chief" : String(i)
      let tool = Self.tools[i % 3]
      let a = Agent(
        id: id, kind: AgentKind(rawValue: tool.id)!, tool: tool.name, title: title,
        doing: [
          "Checking saved articles in airplane mode", "Smoothing the zoom into street view",
          "Waiting for permission", "Ready", "Ready", "Ready", "Ready",
        ][i], project: names[[0, 1, 0, 0, 2, 3, 0][i]], machine: "MacBook",
        state: i < 2 ? .working : i == 2 ? .waiting : .idle, at: 0, canSend: true, canStop: i < 2,
        approvalId: i == 2 ? "ask" : nil, model: tool.models.first?.name, effort: "high",
        harness: tool.id, context: .init(used: 64000, max: 200000))
      state.agents.append(a)
      chats[id] = Chat(
        agent: id,
        messages: i == 6
          ? [
            .init(id: "1", role: .you, text: "What needs my attention?"),
            .init(
              id: "2", role: .agent,
              text:
                "Two things:\n- **Fieldnotes** wants to run the sharing tests\n- **Atlas** is still smoothing the `zoom`\n\nI would allow the tests first."
            ),
            .init(id: "3", role: .you, text: "What can I try while they finish?"),
            .init(
              id: "4", role: .agent,
              text:
                "Open a saved article in airplane mode. Its photos should be there, and reopening it should take you back to the same paragraph."
            ),
          ]
          : i == 0
            ? [
              .init(
                id: "1", role: .you,
                text: "Can we make saved stories work on the train, even without a signal?"),
              .init(
                id: "2", role: .agent,
                text:
                  "The article text is already on disk. Photos still need a connection, so I’ll save them alongside each story."
              ),
              .init(
                id: "3", role: .tool, text: "Library.swift", status: "ok", name: "read"),
              .init(
                id: "4", role: .tool, text: "Library.swift", status: "ok", name: "edit",
                diff: [
                  .init(sign: "-", text: "save(article)"),
                  .init(sign: "+", text: "save(article, including: .images)"),
                ], images: [StepImage(id: "p1", name: "Reader.png")]),
              .init(
                id: "5", role: .agent,
                text:
                  "New saves now include photos. If a download gets interrupted, the text stays readable and the missing photos resume when you reconnect."
              ),
              .init(id: "6", role: .you, text: "Does that cover older saves too?"),
              .init(
                id: "7", role: .agent,
                text:
                  "Yes. I added a one-time check for older saves. I’m testing it with a library that’s only partly downloaded."
              ),
            ] : [.init(id: "1", role: .agent, text: a.doing)])
    }
    for (i, title) in ["Fix the flaky photo test", "Check older saves", "Review the image cache"].enumerated() {
      state.agents.append(Agent(id: "w\(i)", kind: .claude, tool: "Claude Code", title: title, doing: "", project: "Fieldnotes", machine: "MacBook",
        state: i < 2 ? .working : .done, at: 0, canSend: false, canStop: false, approvalId: nil, parentId: "0"))
    }
    state.agents[0].context = .init(used: 531_000, max: 1_000_000)
    if chats["chief"]?.messages.count == 4 {
      for (i, minutes) in [1100.0, 1099, 3, 2].enumerated() { chats["chief"]!.messages[i].at = Int(now - minutes * 60_000) }
    }
    state.approvals = [
      Approval(
        id: "ask", agentId: "2", project: "Fieldnotes",
        title: "Allow the notebook sharing tests to run?",
        detail: "Run the sharing suite in a temporary simulator using a local test account.",
        note: "The tests will create and remove a sample notebook.", truncated: false, at: 0,
        questions: nil)
    ]
  }
}

extension Desk {
  /// A day with recorded times, for pictures.
  func seedDay() {
    let now = Date.now, ago = { (minutes: Double) in now.addingTimeInterval(-minutes * 60) }
    let ms = { (d: Date) in Int(d.timeIntervalSince1970 * 1000) }
    for i in state.agents.indices { state.agents[i].at = ms(now) }
    state.agents[3].state = .done; state.agents[3].at = ms(ago(70))
    var before = state.agents[3]
    before.state = .working
    var other = state.agents[5]
    other.state = .working
    state.agents[5].state = .done
    finished.update(from: [before, other], to: state.agents, open: nil)
    state.agents[4].at = ms(ago(150)); state.agents[5].at = ms(ago(1500)); state.agents[6].at = ms(now)
    state.agents[7].state = .working
    liveStarts = ["0": ago(200), "1": ago(95), "w0": ago(48), "w1": ago(130), "w2": ago(190), "3": ago(160), "4": ago(230)]
    state.agents[9].at = ms(ago(120))
    feed = [("f1", 115.0, "Saved stories keep their photos", "Fieldnotes"), ("f2", 40.0, "The zoom is smooth", "Atlas")].map {
      FeedItem(id: $0.0, at: ms(ago($0.1)), kind: "result", title: $0.2, text: nil, url: nil, hasImage: false, w: nil, h: nil,
               agentId: nil, project: $0.3, by: "Sonnet", worker: nil)
    }
    roomsReady()
    RoomsModel.shared.reset()
    RoomsModel.shared.seed()
  }
}

extension Desk {
  /// Three rooms running and two done, for the picture of the rooms page.
  func seedRooms() {
    roomsReady()
    RoomsModel.shared.reset()
    RoomsModel.shared.seed()
    let now = Date.now.timeIntervalSince1970 * 1000
    var asks = RoomDemo.rooms[1]
    asks.id = "demo3"; asks.title = "Fieldnotes bugs"; asks.state = .asking; asks.startedAt = now - 30 * 3_600_000
    asks.goal = "May Terra change the login page?"; asks.resumeAt = nil
    RoomsModel.shared.update(asks)
    for (i, title) in ["Bakery landing page", "Watch icons"].enumerated() {
      var done = RoomDemo.rooms[0]
      done.id = "done\(i)"; done.title = title; done.state = .done; done.updatedAt = now - Double(i * 2 + 1) * 86_400_000
      done.startedAt = done.updatedAt
      RoomsModel.shared.update(done)
    }
  }
}

extension Desk {
  static let sampleChanges = Changes(files: [
    .init(path: "Reader/Photos.swift", status: "modified", added: 5, removed: 2, diff: [
      .init(sign: " ", text: "func save(_ story: Story) {"), .init(sign: "-", text: "  try store.write(story.text)"),
      .init(sign: "+", text: "  try store.write(story.text)"), .init(sign: "+", text: "  for photo in story.photos {"),
      .init(sign: "+", text: "    try await photos.keep(photo)"), .init(sign: "+", text: "  }"),
      .init(sign: " ", text: "  story.saved = .now"), .init(sign: " ", text: "}"),
      .init(sign: "-", text: "var ready: Bool { online }"), .init(sign: "+", text: "var ready: Bool { hasText }")]),
    .init(path: "Reader/StoryView.swift", status: "modified", added: 3, removed: 1, diff: [.init(sign: "+", text: "Cover(story)")]),
    .init(path: "Art/Cover.png", status: "added")])
}
