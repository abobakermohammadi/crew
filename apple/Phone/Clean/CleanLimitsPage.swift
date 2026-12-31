import SwiftUI

/// AI limits: a large countdown dial for one tool, and under it every account of every tool.
struct CleanNumbers: View {
    var clean = CleanModel.shared
    var model = AppModel.shared
    @State private var tool = ""
    @State private var switching = false
    @State private var switched = 0
    @State private var error: String?

    private static let tools = [("codex", "Codex"), ("claude", "Claude"), ("antigravity", "Google")]

    var body: some View {
        NavigationStack {
            GeometryReader { space in
                page(tool.isEmpty ? "claude" : tool, height: space.size.height)
            }
            .ignoresSafeArea(edges: .bottom)
            .background(Dial.page.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Dial.page)
        .sensoryFeedback(.success, trigger: switched)
        .task {
            // The fullest one first.
            if tool.isEmpty { tool = clean.worstLimit?.tool ?? "" }
            await clean.refreshUsage()
            if tool.isEmpty { tool = clean.worstLimit?.tool ?? "claude" }
        }
    }

    private func page(_ id: String, height: CGFloat) -> some View {
        let name = Self.tools.first { $0.0 == id }?.1 ?? id
        let now = clean.inUse(id)
        let worst = clean.used(id)
        let reset = worst.flatMap { w -> Date? in
            guard w.used >= 95, let at = w.resetsAt else { return nil }
            let date = Date(timeIntervalSince1970: Double(at) / 1000)
            return date > .now ? date : nil
        }
        let others = now.windows.filter { $0.name != worst?.name }
        return ScrollView {
            VStack(spacing: 8) {
                VStack(spacing: 14) {
                    HStack(spacing: 4) {
                        ForEach(Self.tools, id: \.0) { other, title in
                            Button { tool = other } label: {
                                Text(title).font(Dial.text(.subheadline).weight(other == id ? .semibold : .regular))
                                    .foregroundStyle(other == id ? Dial.ink : Clean.dim)
                                    .padding(.horizontal, 14).frame(minHeight: 34)
                                    .background(Dial.ink.opacity(other == id ? 0.12 : 0), in: Capsule())
                                    .frame(minHeight: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(PressStyle())
                            .accessibilityAddTraits(other == id ? .isSelected : [])
                        }
                    }
                    .accessibilityLabel("Tool in the dial, \(name)")
                    // Clear of the grabber.
                    .padding(.top, 46)
                    ZStack {
                        LivingDial(share: (worst?.used ?? 0) / 100, ticks: 72)
                        VStack(spacing: 4) {
                            if let reset {
                                Text(timerInterval: Date.now...reset, countsDown: true).font(Dial.number(46)).monospacedDigit()
                                Text("until it is back").font(Dial.text(.subheadline)).foregroundStyle(Clean.dim)
                            } else {
                                Text(worst.map { "\(Int($0.used.rounded()))%" } ?? "–").font(Dial.number(64)).monospacedDigit()
                                Text(worst.map { "\(LimitRows.title($0.name).lowercased()) used" } ?? "No reading yet")
                                    .font(Dial.text(.subheadline)).foregroundStyle(Clean.dim)
                            }
                        }
                        .frame(maxWidth: 180)
                        .multilineTextAlignment(.center)
                    }
                    .frame(width: 270, height: 270)
                    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                    .accessibilityElement(children: .combine)
                    HStack(spacing: 14) {
                        ForEach(others, id: \.name) { w in
                            Text("\(LimitRows.title(w.name)) \(Int(w.used.rounded()))%").monospacedDigit()
                        }
                        if let account = now.account { Text(account) }
                    }
                    .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                }
                accountSheet(id).padding(.horizontal, 8)
            }
            .padding(.bottom, 8)
            .frame(minHeight: height, alignment: .top)
        }
        .scrollIndicators(.hidden)
        .refreshable { await clean.refreshUsage() }
    }

    /// What really helps: the one in use is nearly full and one of Crew's own accounts is free.
    private func helper(_ tool: String) -> LoginAccount? {
        guard let used = clean.used(tool)?.used, used >= 80 else { return nil }
        let now = clean.inUse(tool).account
        return clean.logins?.accounts.first {
            $0.tool == tool && $0.signedIn && $0.label != now && ($0.windows.map(\.used).max() ?? 100) < 80
        }
    }

    private func accountSheet(_ tool: String) -> some View {
        VStack(spacing: 0) {
            UsageList()
            Spacer(minLength: 20)
            CleanError(text: error)
            if let next = helper(tool) {
                Button {
                    switching = true
                    error = nil
                    Task {
                        defer { switching = false }
                        do {
                            clean.logins = try await model.useAccount(next)
                            switched += 1
                        } catch {
                            self.error = error.localizedDescription
                        }
                    }
                } label: { Text(switching ? "Switching…" : "Go on with \(next.label)").frame(maxWidth: .infinity, minHeight: 36) }
                .buttonStyle(CleanButtonStyle(primary: true))
                .disabled(switching)
                Text("New chats will use \(next.label).").font(Dial.text(.footnote)).foregroundStyle(Clean.dim).padding(.top, 6)
            }
            NavigationLink { CleanAccounts().toolbar(.visible, for: .navigationBar) } label: {
                Text("Add or manage accounts").font(Dial.text(.footnote).weight(.semibold)).cleanTarget()
            }
            .disabled(model.demo)
        }
        .padding(.horizontal, 24).padding(.top, 24).padding(.bottom, 28)
        .frame(minHeight: 330, maxHeight: .infinity, alignment: .top)
        .lightSheet()
    }
}
