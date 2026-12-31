import AVFoundation
import SwiftUI

/// Everything as a board of widgets, two columns, dark and light. Each is its own small instrument: a tap grows it
/// into its page, a long press moves it.
struct CleanEverything: View {
    @Binding var path: [String]
    var model = AppModel.shared
    var clean = CleanModel.shared
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.dynamicTypeSize) private var type
    @AppStorage("widgets") private var saved = ""
    @State private var feed: [FeedItem] = []
    @State private var more = false
    @State private var loaded = false
    @State private var feedError: String?
    @State private var brief: String?
    @State private var briefing = false
    @State private var briefError: String?
    @State private var speaker = Speaker()
    @State private var page: Page?
    @State private var moved = 0
    @Namespace private var grow

    private struct Page: Identifiable { var id: String }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                top
                CleanBanner()
                ForEach(rows, id: \.self) { row in
                    HStack(spacing: 10) {
                        ForEach(row, id: \.self) { widget($0) }
                        // A small one alone keeps its half.
                        if row.count == 1 && !wide(row[0]) && !type.isAccessibilitySize { Color.clear.frame(maxWidth: .infinity, maxHeight: 1) }
                    }
                }
                if let brief {
                    Text(brief).font(Dial.text(.subheadline)).padding(18)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Dial.box, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
                }
                CleanError(text: briefError)
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 24)
            .animation(still ? nil : Clean.panel, value: rows)
        }
        .scrollIndicators(.hidden)
        .sensoryFeedback(.impact(weight: .medium), trigger: moved)
        .refreshable {
            await clean.refresh()
            await clean.refreshHealth()
            await load()
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await clean.refresh()
            await load()
            if let stats = try? await model.stats("all") { clean.usage["all"] = stats }
            while !Task.isCancelled {
                await clean.refreshHealth()
                try? await Task.sleep(for: .seconds(8))
            }
        }
        .onDisappear { speaker.stop() }
        .onChange(of: scenePhase) { if scenePhase != .active { speaker.stop() } }
        .sheet(item: $page) { page in
            Group {
                if page.id.hasPrefix("m:") { CleanHealthSheet(name: String(page.id.dropFirst(2))) }
                else if page.id == "limits" { CleanNumbers() }
                else if page.id == "days" { days }
                else {
                    CleanFeed { id in
                        self.page = nil
                        path.append(id)
                    }
                }
            }
            .presentationBackground(Dial.page)
            .navigationTransition(.zoom(sourceID: page.id, in: grow))
        }
    }

    private var top: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Everything").font(Dial.text(.title)).accessibilityAddTraits(.isHeader)
                Button { path.append(CleanThreads.everywhere) } label: {
                    Text("\(model.state.workingChats.count) at work" + (model.state.waiting > 0 ? ", \(model.state.waiting) need\(model.state.waiting == 1 ? "s" : "") you" : ""))
                        .font(Dial.text(.subheadline)).foregroundStyle(Clean.dim).monospacedDigit()
                        .frame(minHeight: 30, alignment: .top).contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
            }
            Spacer(minLength: 0)
            round("plus", "New chat") { clean.sheet = .newChat(nil, task: "") }
            round("gearshape", "Settings") { clean.sheet = .settings }
        }
        .padding(.horizontal, 6)
    }

    private func round(_ icon: String, _ name: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: 17, weight: .medium))
                .frame(width: 44, height: 44)
                .background(Dial.raised, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(name)
    }

    // MARK: The board

    private var machineNames: [String] {
        let known = model.state.machines.map(\.name)
        return known + (clean.health?.machines.map(\.name) ?? []).filter { !known.contains($0) }
    }

    private var order: [String] {
        let machines = machineNames.map { "m:\($0)" }
        let usual = Array(machines.prefix(1)) + ["limits", "days", "screen", "brief", "shared"] + machines.dropFirst()
        let kept = saved.split(separator: "\n").map(String.init).filter(usual.contains)
        return kept + usual.filter { !kept.contains($0) }
    }

    private func wide(_ id: String) -> Bool { id == "days" || id == "shared" || type.isAccessibilitySize }

    /// Small ones go in pairs; a wide one has its own row. A small one waiting for a partner moves below a wide one.
    private var rows: [[String]] {
        var out: [[String]] = [], half: String?
        for id in order {
            if wide(id) { out.append([id]) }
            else if let first = half { out.append([first, id]); half = nil }
            else { half = id }
        }
        if let half { out.append([half]) }
        return out
    }

    private func move(_ id: String, to target: String) {
        var list = order
        guard id != target, let from = list.firstIndex(of: id), let to = list.firstIndex(of: target) else { return }
        list.remove(at: from)
        list.insert(id, at: to)
        saved = list.joined(separator: "\n")
        moved += 1
    }

    private func shift(_ id: String, by step: Int) {
        let list = order
        guard let i = list.firstIndex(of: id), list.indices.contains(i + step) else { return }
        move(id, to: list[i + step])
    }

    private func widget(_ id: String) -> some View {
        Group {
            switch id {
            case "limits": limits
            case "days": daysTile
            case "screen": screen
            case "brief": briefTile
            case "shared": shared
            default: machine(String(id.dropFirst(2)))
            }
        }
        .matchedTransitionSource(id: id, in: grow)
        .draggable(id)
        .dropDestination(for: String.self) { items, _ in
            guard let first = items.first else { return false }
            move(first, to: id)
            return true
        }
        .accessibilityAction(named: "Move earlier") { shift(id, by: -1) }
        .accessibilityAction(named: "Move later") { shift(id, by: 1) }
    }

    private func tile(light: Bool = false, height: CGFloat = 178, label: String, action: @escaping () -> Void,
                      @ViewBuilder content: () -> some View) -> some View {
        let shape = RoundedRectangle(cornerRadius: 28, style: .continuous)
        return Button(action: action) {
            content()
                .padding(16)
                .frame(maxWidth: .infinity, minHeight: height, maxHeight: height, alignment: .topLeading)
                .foregroundStyle(Dial.ink)
                .background(light ? Dial.page : Dial.box, in: shape)
                .overlay { if !light { shape.strokeBorder(Dial.line) } }
                .environment(\.colorScheme, light ? .light : .dark)
                .contentShape(shape)
                .contentShape(.dragPreview, shape)
        }
        .buttonStyle(PressStyle())
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel(label)
    }

    private static func word(_ m: MachineHealth?, online: Bool) -> String {
        guard online else { return "Offline" }
        guard let m else { return "Online" }
        if (m.heat ?? 0) >= 85 || ["serious", "critical"].contains(m.thermal ?? "") { return "Hot" }
        if !(m.stuck ?? []).isEmpty { return "Stuck" }
        if let free = m.diskFree, let total = m.diskTotal, total > 0, free / total < 0.05 { return "Disk full" }
        let memory = m.memUsed.flatMap { used in m.memTotal.map { $0 > 0 ? used / $0 : 0 } } ?? 0
        return memory >= 0.9 || (m.cpu ?? 0) >= 90 ? "Busy" : "Fine"
    }

    /// Heat in a dial when the machine reports it, else how busy its processor is.
    private func machine(_ name: String) -> some View {
        let health = clean.health?.machines.first { $0.name == name }
        let online = model.state.machines.first { $0.name == name }?.connected ?? true
        let word = Self.word(health, online: online)
        let heat = online ? health?.heat : nil, cpu = online ? health?.cpu : nil
        let number = heat.map { "\(Int($0.rounded()))°" } ?? cpu.map { "\(Int($0.rounded()))%" } ?? "–"
        let bad = ["Hot", "Stuck", "Disk full"].contains(word)
        return tile(label: "\(name), \(word), \(number)", action: { page = Page(id: "m:\(name)") }) {
            VStack(spacing: 8) {
                Text(name).font(Dial.text(.footnote)).foregroundStyle(Clean.dim).lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                ZStack {
                    LivingDial(share: (heat ?? cpu ?? 0) / 100, ticks: 40)
                    Text(number).font(Dial.number(30)).monospacedDigit()
                }
                .frame(width: 96, height: 96)
                Text(word).font(Dial.text(.footnote)).foregroundStyle(bad ? Dial.red : Clean.dim)
            }
            .frame(maxWidth: .infinity)
        }
        .opacity(online ? 1 : 0.6)
    }

    private var limits: some View {
        let tools = [("claude", "Claude"), ("codex", "Codex"), ("antigravity", "Google")]
        let used = tools.map { clean.used($0.0)?.used }
        let said = zip(tools, used).map { "\($0.0.1) \($0.1.map { "\(Int($0.rounded()))%" } ?? "–")" }
        return tile(light: true, label: "AI limits, " + said.joined(separator: ", "), action: { page = Page(id: "limits") }) {
            ZStack(alignment: .topLeading) {
                Text("AI limits").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                Canvas { ctx, size in
                    let middle = CGPoint(x: size.width / 2, y: size.height / 2)
                    for (i, tool) in tools.enumerated() {
                        let radius = size.width / 2 - 4 - Double(i) * 11
                        var track = Path()
                        track.addArc(center: middle, radius: radius, startAngle: .degrees(0), endAngle: .degrees(360), clockwise: false)
                        ctx.stroke(track, with: .color(Dial.ink.opacity(0.09)), lineWidth: 7)
                        guard let share = used[i], share > 0 else { continue }
                        var arc = Path()
                        arc.addArc(center: middle, radius: radius, startAngle: .degrees(-90),
                                   endAngle: .degrees(-90 + 3.6 * min(100, share)), clockwise: false)
                        ctx.stroke(arc, with: .color(Dial.tool(tool.0)), style: StrokeStyle(lineWidth: 7, lineCap: .round))
                    }
                }
                .frame(width: 76, height: 76)
                .frame(maxWidth: .infinity, alignment: .trailing)
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(tools.enumerated()), id: \.offset) { i, tool in
                        HStack(spacing: 7) {
                            Circle().fill(Dial.tool(tool.0)).frame(width: 8, height: 8)
                            Text(said[i]).monospacedDigit().lineLimit(1)
                        }
                    }
                }
                .font(Dial.text(.footnote).weight(.medium))
                .frame(maxHeight: .infinity, alignment: .bottom)
            }
        }
    }

    // MARK: Your days

    private var daysTile: some View {
        let stats = clean.usage["all"]
        let streak = stats.map { "\($0.streak) in a row" } ?? "Counting…"
        return tile(height: 142, label: "Your days, \(streak)", action: { page = Page(id: "days") }) {
            VStack(spacing: 12) {
                HStack {
                    Text("Your days").foregroundStyle(Clean.dim)
                    Spacer()
                    Text(streak).monospacedDigit()
                }
                .font(Dial.text(.footnote))
                DaySquares(days: stats?.days ?? [])
            }
        }
    }

    private var days: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Your days").font(Dial.text(.title)).accessibilityAddTraits(.isHeader)
                StatsCard()
            }
            .padding(22)
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    // MARK: Screen, brief, shared

    /// No picture of the screen is kept on the iPhone, so this is a calm drawing of a desktop.
    private var screen: some View {
        tile(height: 156, label: "Control my Mac", action: {
            model.screenRequest = ScreenRequest(machine: model.state.machines.first { $0.connected }?.name ?? "Mac")
        }) {
            VStack(alignment: .leading, spacing: 10) {
                Canvas { ctx, size in
                    ctx.fill(Path(CGRect(origin: .zero, size: size)), with: .color(Ground.color(0x2B3550)))
                    var far = Path()
                    far.move(to: CGPoint(x: 0, y: size.height * 0.75))
                    far.addCurve(to: CGPoint(x: size.width, y: size.height * 0.4),
                                 control1: CGPoint(x: size.width * 0.35, y: size.height * 0.2), control2: CGPoint(x: size.width * 0.65, y: size.height * 0.9))
                    far.addLine(to: CGPoint(x: size.width, y: size.height))
                    far.addLine(to: CGPoint(x: 0, y: size.height))
                    ctx.fill(far, with: .color(Ground.color(0x7D5A78)))
                    var near = Path()
                    near.move(to: CGPoint(x: 0, y: size.height * 0.92))
                    near.addQuadCurve(to: CGPoint(x: size.width, y: size.height * 0.72), control: CGPoint(x: size.width * 0.55, y: size.height * 0.55))
                    near.addLine(to: CGPoint(x: size.width, y: size.height))
                    near.addLine(to: CGPoint(x: 0, y: size.height))
                    ctx.fill(near, with: .color(Ground.color(0xD39678)))
                    ctx.fill(Path(roundedRect: CGRect(x: 9, y: 9, width: 44, height: 30), cornerRadius: 4), with: .color(Ground.color(Ground.page)))
                    ctx.fill(Path(roundedRect: CGRect(x: size.width - 68, y: size.height - 44, width: 56, height: 36), cornerRadius: 4),
                             with: .color(Ground.color(Ground.text)))
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                Text("Control my Mac").font(Dial.text(.subheadline).weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
            }
        }
    }

    private var briefTile: some View {
        let talking = speaker.talking
        return tile(light: true, height: 156, label: talking ? "Stop the brief" : briefing ? "Asking your Mac" : "Brief me",
                    action: { if talking { speaker.stop() } else { Task { await readBrief() } } }) {
            VStack(alignment: .leading, spacing: 10) {
                // The wave moves a step with every word that is spoken, and at no other time.
                HStack(spacing: 3) {
                    ForEach(0..<21, id: \.self) { i in
                        Capsule().fill(Dial.ink).frame(width: 3, height: Self.bar(i, word: talking && !still ? speaker.word : 0))
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .animation(still ? nil : .spring(duration: 0.2, bounce: 0.2), value: speaker.word)
                Text(talking ? "Stop" : briefing ? "Asking…" : "Brief me").font(Dial.text(.subheadline).weight(.semibold))
            }
        }
        .disabled(briefing)
    }

    private static func bar(_ i: Int, word: Int) -> CGFloat {
        let k = Double(i), turn = Double(word)
        let first: Double = sin(k * 0.7 + turn * 1.9)
        let second: Double = cos(k * 0.23 + 0.4 + turn)
        return CGFloat(6 + 36 * abs(first * second))
    }

    private var shared: some View {
        let pictures = Array(feed.filter(\.hasImage).prefix(3))
        let note = feedError != nil ? "Not loaded" : !loaded ? "Loading…" : feed.isEmpty ? "Nothing yet"
            : "\(feed.count)\(more ? "+" : "") shared"
        return tile(height: 100, label: "Shared, \(note)", action: { page = Page(id: "shared") }) {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Shared").font(Dial.text(.subheadline).weight(.semibold))
                    Text(note).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                }
                Spacer(minLength: 8)
                // A fan of the last three.
                HStack(spacing: -16) {
                    ForEach(Array(pictures.enumerated()), id: \.element.id) { i, item in
                        Thumb(id: item.id)
                            .rotationEffect(.degrees([4, -3, 2][i]))
                            .zIndex(Double(3 - i))
                    }
                }
                if pictures.isEmpty { Creature(kind: .other, color: Dial.ink.opacity(0.4), asleep: true).frame(width: 40, height: 30) }
            }
            .frame(maxHeight: .infinity)
        }
    }

    private struct Thumb: View {
        var id: String
        @State private var image: UIImage?
        var body: some View {
            Dial.raised
                .frame(width: 64, height: 64)
                .overlay { if let image { Image(uiImage: image).resizable().scaledToFill() } }
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Dial.box, lineWidth: 3))
                .task(id: id) { image = try? await FeedImages.load(id, full: false, maxPixel: 200) }
        }
    }

    private func load() async {
        do {
            let new = try await model.feedPage(before: nil, saved: false)
            feed = new.items
            more = new.next != nil
            loaded = true
            feedError = nil
        } catch is CancellationError {
        } catch {
            feedError = error.localizedDescription
        }
    }

    private func readBrief() async {
        briefing = true
        defer { briefing = false }
        do {
            let text = try await model.brief().text
            brief = text
            briefError = nil
            // VoiceOver reads it itself; speaking too would talk over it.
            if UIAccessibility.isVoiceOverRunning {
                AccessibilityNotification.Announcement(text).post()
            } else {
                speaker.say(text)
            }
        } catch {
            briefError = error.localizedDescription
        }
    }
}

/// Speaks the brief and counts its words, so the wave has a real cause.
@MainActor @Observable private final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
    private(set) var talking = false
    private(set) var word = 0
    /// Making one loads the voices, which can hold a frame back for seconds. So not before it is needed.
    @ObservationIgnored private var voice: AVSpeechSynthesizer?

    func say(_ text: String) {
        stop()
        let voice = voice ?? AVSpeechSynthesizer()
        voice.delegate = self
        self.voice = voice
        try? AVAudioSession.sharedInstance().setCategory(.playback, options: .duckOthers)
        talking = true
        voice.speak(AVSpeechUtterance(string: text))
    }

    func stop() {
        voice?.stopSpeaking(at: .immediate)
        talking = false
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, willSpeakRangeOfSpeechString range: NSRange,
                                       utterance: AVSpeechUtterance) {
        Task { @MainActor in word += 1 }
    }
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in talking = false }
    }
}

/// The last weeks as squares, today at the bottom right.
private struct DaySquares: View {
    var days: [UsageStats.Day]
    private static let weeks = 17, rows = 5

    var body: some View {
        let count = Dictionary(days.map { ($0.date, $0.count) }, uniquingKeysWith: +)
        let top = max(1, count.values.max() ?? 1)
        Canvas { ctx, size in
            let gap = 4.0
            let w = (size.width - gap * Double(Self.weeks - 1)) / Double(Self.weeks)
            let h = (size.height - gap * Double(Self.rows - 1)) / Double(Self.rows)
            let calendar = Calendar.current, today = calendar.startOfDay(for: .now)
            for i in 0..<(Self.weeks * Self.rows) {
                guard let date = calendar.date(byAdding: .day, value: i - (Self.weeks * Self.rows - 1), to: today) else { continue }
                let c = calendar.dateComponents([.year, .month, .day], from: date)
                let n = count[String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)] ?? 0
                let share = Double(n) / Double(top)
                let strength = n == 0 ? 0.08 : share < 0.25 ? 0.28 : share < 0.5 ? 0.5 : share < 0.75 ? 0.75 : 1
                let cell = CGRect(x: Double(i / Self.rows) * (w + gap), y: Double(i % Self.rows) * (h + gap), width: w, height: h)
                ctx.fill(Path(roundedRect: cell, cornerRadius: 4), with: .color(Dial.ink.opacity(strength)))
            }
        }
        .frame(height: 74)
        .accessibilityHidden(true)
    }
}

/// Heat, CPU, memory and disk as calm bars. Only what the machine could read.
struct MachineBars: View {
    var machine: MachineHealth
    var body: some View {
        if let heat = machine.heat {
            MeterBar(name: "Heat", value: "\(Int(heat.rounded()))°", fraction: (heat - 30) / 70)
        } else if let thermal = machine.thermal {
            MeterBar(name: "Heat", value: thermal, fraction: nil)
        }
        if let cpu = machine.cpu { MeterBar(name: "CPU", value: "\(Int(cpu.rounded()))%", fraction: cpu / 100) }
        if let used = machine.memUsed, let total = machine.memTotal, total > 0 {
            MeterBar(name: "Memory", value: "\(Int((used / total * 100).rounded()))%", fraction: used / total)
        }
        if let free = machine.diskFree {
            MeterBar(name: "Disk", value: "\(Clean.bytes(free)) free",
                     fraction: machine.diskTotal.flatMap { $0 > 0 ? 1 - free / $0 : nil })
        }
        if machine.heat == nil && machine.thermal == nil && machine.cpu == nil && machine.memUsed == nil && machine.diskFree == nil {
            Text("No readings from this machine.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
        }
    }
}

struct CleanPicture: View {
    var item: FeedItem
    var maxHeight: CGFloat? = nil
    @State private var image: UIImage?
    @State private var failed = false

    private var ratio: CGFloat {
        guard let w = item.w, let h = item.h, w > 0, h > 0 else { return 4 / 3 }
        return min(3, max(0.6, CGFloat(w) / CGFloat(h)))
    }

    var body: some View {
        Clean.raised
            .aspectRatio(ratio, contentMode: .fit)
            .overlay {
                if let image { Image(uiImage: image).resizable().scaledToFit() }
                else if failed { Image(systemName: "photo").foregroundStyle(Clean.dim) }
                else { ProgressView() }
            }
            .frame(maxHeight: maxHeight)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .task(id: item.id) {
                image = try? await FeedImages.load(item.id, full: false, maxPixel: 1200)
                failed = image == nil
            }
            .accessibilityLabel("Picture: \(item.title)")
    }
}
