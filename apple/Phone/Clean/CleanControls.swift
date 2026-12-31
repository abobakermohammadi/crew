import SwiftUI

/// "xhigh" -> "Extra High". Levels keep the tool's own order.
/// "Opus, high": the model with a capital, the effort without.
func modelLine(_ model: String?, _ effort: String?) -> String {
    [model.map { $0.prefix(1).uppercased() + $0.dropFirst() }, effort.map { effortName($0).lowercased() }].compactMap(\.self).joined(separator: ", ")
}

func effortName(_ effort: String) -> String {
    switch effort {
    case "xhigh": "Extra High"
    default: effort.prefix(1).uppercased() + effort.dropFirst()
    }
}

/// One slim line: the level's name and a track with a stop per level the model really has.
struct EffortSlider: View {
    var efforts: [String]
    var effort: String?
    var change: (String) -> Void
    /// The model's own default, when the Mac reports one.
    var standard: String? = nil
    @GestureState private var finger: CGFloat?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var type
    private var index: Int { efforts.firstIndex(of: effort ?? "") ?? 0 }
    private static let height: CGFloat = 24

    var body: some View {
        let layout = type.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(spacing: 12))
        layout {
            Text(effort.map(effortName) ?? "").font(Dial.text(.subheadline).weight(.medium))
                .fixedSize(horizontal: false, vertical: true).layoutPriority(1)
            GeometryReader { geo in
                let inset = Self.height / 2
                let step = efforts.count > 1 ? max(0, geo.size.width - Self.height) / CGFloat(efforts.count - 1) : 0
                let x = finger.map { min(max($0 - inset, 0), max(0, geo.size.width - Self.height)) } ?? CGFloat(index) * step
                ZStack(alignment: .leading) {
                    Capsule().fill(Dial.ink.opacity(0.14)).frame(height: 22)
                    Capsule().fill(Dial.raised).frame(width: x + Self.height, height: 22)
                    ForEach(efforts.indices, id: \.self) { i in
                        Circle().fill(Dial.ink.opacity(0.5)).frame(width: 3.5, height: 3.5).offset(x: inset - 1.75 + CGFloat(i) * step)
                    }
                    Circle().fill(Dial.ink).frame(width: Self.height, height: Self.height).shadow(radius: 2, y: 1).offset(x: x)
                }
                .frame(height: Self.height)
                .animation(reduceMotion || finger != nil ? nil : Clean.snap, value: x)
                .frame(height: 44)
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 0)
                    .updating($finger) { value, finger, _ in finger = value.location.x }
                    .onChanged { pick(($0.location.x - inset) / max(1, step)) })
            }
            .frame(height: 44)
            if let standard, standard != effort, efforts.contains(standard) {
                Button("Reset") { change(standard) }.font(Dial.text(.footnote)).foregroundStyle(Clean.dim).buttonStyle(CleanTextAction())
            }
        }
        .sensoryFeedback(.selection, trigger: effort)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Effort")
        .accessibilityValue(effort.map(effortName) ?? "")
        .accessibilityAdjustableAction { pick(CGFloat(index + ($0 == .increment ? 1 : -1))) }
        .accessibilityAction(named: "Reset") { if let standard, efforts.contains(standard) { change(standard) } }
    }

    private func pick(_ position: CGFloat) {
        guard !efforts.isEmpty else { return }
        let next = efforts[min(efforts.count - 1, max(0, Int(position.rounded())))]
        if next != effort { change(next) }
    }
}

/// Tools above the full-width list of models, effort below.
/// It only changes the pick; whoever opened it applies it when it closes.
struct CleanPicker: View {
    @Bindable var picker: PickerModel
    var place: String? = nil
    /// Set where a Codex account can be chosen (a new chat).
    var account: Binding<String?>? = nil
    var model = AppModel.shared
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var type
    @State private var tool = ""
    @State private var search = ""
    @State private var accounts: [CodexAccounts.Account] = []
    @State private var asking: CodexAccounts.Account?
    @State private var everything = false

    private var shown: Harness? { picker.harnesses.first { $0.id == (tool.isEmpty ? picker.pick.harness : tool) } ?? picker.harnesses.first }

    var body: some View {
        VStack(spacing: 0) {
            if everything || !picker.loaded {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").foregroundStyle(Clean.dim)
                TextField("Search all models and tools", text: $search)
                    .autocorrectionDisabled().textInputAutocapitalization(.never)
                    .frame(minHeight: 44)
                if !search.isEmpty {
                    Button { search = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(Clean.dim).cleanTarget()
                    }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel("Clear search")
                }
                Button("Done") { dismiss() }.font(Dial.text(.subheadline).weight(.semibold)).buttonStyle(CleanTextAction())
            }
            .padding(.horizontal, 16).padding(.top, 8)
            Divider()
            if !picker.loaded {
                if let failure = picker.failure {
                    CleanError(text: failure).padding()
                    Button("Try again") { Task { await model.load(picker, place: place) } }.buttonStyle(CleanButtonStyle())
                } else {
                    ProgressView("Asking your Mac…").padding()
                }
                Spacer()
            } else {
                if search.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) { tools }
                }
                ScrollView { list }
                    .scrollDismissesKeyboard(.interactively)
                    .id(shown?.id)
                if picker.efforts.count > 1 {
                    Divider()
                    EffortSlider(efforts: picker.efforts, effort: picker.pick.effort, change: { picker.select(effort: $0) },
                                 standard: picker.model?.effort)
                        .padding(.horizontal, 16).padding(.vertical, 6)
                }
                if account != nil, picker.pick.harness == "codex", accounts.count > 1 {
                    accountMenu.padding(.horizontal, 16)
                }
                if picker.handsOff && picker.changed {
                    Text("Another tool can't resume this chat: a new one continues it, with a summary.")
                        .font(Dial.text(.footnote)).foregroundStyle(Dial.ink).padding(.horizontal, 16).padding(.vertical, 6)
                }
            }
            } else {
                Text("Who should do it?").font(Dial.text(.headline)).accessibilityAddTraits(.isHeader).padding(.top, 18)
                ScrollView {
                    VStack(spacing: 16) {
                        if search.isEmpty { ScrollView(.horizontal, showsIndicators: false) { tools } }
                        if let shown, shown.id != picker.pick.harness, !picker.usable(shown) {
                            Text(picker.note(shown) ?? "Not ready").font(Dial.text(.footnote))
                        }
                        DialChooser(picker: picker)
                        if account != nil, picker.pick.harness == "codex", accounts.count > 1 { accountMenu.padding(.horizontal, 16) }
                        if picker.handsOff && picker.changed {
                            Text("Another tool can't resume this chat: a new one continues it, with a summary.")
                                .font(Dial.text(.footnote)).padding(.horizontal, 24).multilineTextAlignment(.center)
                        }
                    }
                    .padding(.vertical, 12)
                }
                HStack(spacing: 10) {
                    Button("All models") { everything = true }.buttonStyle(DialPillStyle())
                    Button("Done") { dismiss() }.buttonStyle(DialPillStyle())
                }
                .padding(.bottom, 8)
            }
        }
        .presentationDetents([.large])
        .presentationBackground(Dial.page)
        .task { if !picker.loaded { await model.load(picker, place: place) } }
        .task { if account != nil { accounts = (try? await model.codexAccounts()) ?? [] } }
        .alert("Start with \(asking?.label ?? "")?", isPresented: Binding { asking != nil } set: { if !$0 { asking = nil } },
               presenting: asking) { chosen in
            Button("Go back", role: .cancel) {}
            Button("Use it") { account?.wrappedValue = chosen.id }
        } message: { _ in
            Text("It runs through Orca, with Orca's own permissions, which may be full access.")
        }
    }

    private var tools: some View {
        HStack(spacing: 4) {
            ForEach(picker.sortedHarnesses) { h in
                Button {
                    tool = h.id
                    picker.select(harness: h.id)
                } label: {
                    Creature(kind: AgentKind(rawValue: h.id) ?? .other, color: Dial.ink).frame(width: 24, height: 20)
                        .opacity(picker.usable(h) ? 1 : 0.35)
                        .frame(width: 48, height: 48)
                        .background(Dial.ink.opacity(h.id == shown?.id ? 0.13 : 0), in: RoundedRectangle(cornerRadius: 12))
                        .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityAddTraits(h.id == shown?.id ? .isSelected : [])
                .accessibilityLabel(h.name + (picker.note(h).map { ", " + $0 } ?? ""))
            }
        }
        .padding(.horizontal, 12).padding(.top, 6)
    }

    private var list: some View {
        LazyVStack(spacing: 2) {
            if search.isEmpty, let shown {
                Text(shown.name).font(Dial.text(.footnote).weight(.semibold)).foregroundStyle(Clean.dim)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12)
                if let note = picker.note(shown) {
                    Text(note).font(Dial.text(.footnote)).foregroundStyle(Dial.ink)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12)
                }
                ForEach(picker.models(of: shown)) { row(shown, $0, icon: false) }
            } else {
                let results = matches
                if results.isEmpty {
                    Text("No models found").font(Dial.text(.subheadline)).foregroundStyle(Clean.dim).padding()
                }
                ForEach(results, id: \.tool.id) { result in
                    ForEach(result.models) { row(result.tool, $0, icon: true) }
                }
            }
        }
        .padding(8)
    }

    private var matches: [(tool: Harness, models: [HarnessModel])] {
        picker.sortedHarnesses.compactMap { h in
            let models = picker.models(of: h).filter {
                "\(h.name) \($0.name) \($0.id)".localizedCaseInsensitiveContains(search)
            }
            return models.isEmpty ? nil : (h, models)
        }
    }

    private func row(_ h: Harness, _ m: HarnessModel, icon: Bool) -> some View {
        let on = picker.pick.harness == h.id && picker.pick.model == m.id
        let usable = picker.usable(h) || h.id == picker.startHarness
        return Button {
            picker.select(harness: h.id)
            picker.select(model: m.id)
            tool = h.id
        } label: {
            HStack(spacing: 10) {
                if icon { Creature(kind: AgentKind(rawValue: h.id) ?? .other, color: Dial.ink).frame(width: 18, height: 14) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(m.name).font(Dial.text(.callout)).multilineTextAlignment(.leading)
                    if icon { Text(h.name).font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
                }
                Spacer(minLength: 0)
                if on { Image(systemName: "checkmark").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
            }
            .padding(.horizontal, 12).padding(.vertical, 5).frame(minHeight: 44)
            .background(Dial.ink.opacity(on ? 0.12 : 0), in: RoundedRectangle(cornerRadius: 10))
            .opacity(usable ? 1 : 0.4)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .disabled(!usable)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var accountMenu: some View {
        let now = accounts.first { $0.id == account?.wrappedValue } ?? accounts.first(where: \.active)
        return Menu {
            ForEach(accounts) { a in
                Button("\(a.label), \(a.left)") {
                    if a.active { account?.wrappedValue = nil } else { asking = a }
                }
            }
        } label: {
            Label(now.map { "\($0.label), \($0.left)" } ?? "Account", systemImage: "person.crop.circle")
                .font(Dial.text(.subheadline)).lineLimit(2)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        }
        .accessibilityLabel("Codex account")
    }
}

/// How much the session may do on its own. Only the modes the tool has; "let it run" says once what it means.
/// The filled amber shield and its two words, wherever a chat may do anything.
struct FullAccessMark: View {
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "shield.fill")
            Text("Full access").font(Dial.text(.footnote).weight(.semibold)).fixedSize()
        }
        .foregroundStyle(Dial.amber)
        .accessibilityElement(children: .combine)
    }
}

struct ModeMenu: View {
    var modes: [HarnessMode]
    var selected: String?
    /// The bool is the person's yes to "let it run".
    var choose: (HarnessMode, Bool) -> Void
    var compactLabel = false
    @State private var confirming: HarnessMode?

    var body: some View {
        let current = modes.first { $0.id == selected }
        Menu {
            ForEach(modes) { mode in
                Button {
                    if mode.id == "full" { confirming = mode } else { choose(mode, false) }
                } label: {
                    Label(mode.name, systemImage: mode.id == selected ? "checkmark" : Self.icon(mode.id))
                    if let says = mode.says { Text(says) }
                }
            }
        } label: {
            HStack(spacing: 8) {
                if selected == "full" {
                    FullAccessMark()
                } else {
                    Image(systemName: Self.icon(selected)).foregroundStyle(Dial.ink)
                }
                if compactLabel && selected != "full" {
                    Text(current?.name ?? "Permissions").font(Dial.text(.footnote).weight(.medium))
                        .foregroundStyle(Clean.dim).lineLimit(2)
                }
            }
            .cleanTarget()
        }
        .accessibilityLabel("Permissions")
        .accessibilityValue(current?.name ?? "Not chosen")
        .alert("Full access?", isPresented: Binding { confirming != nil } set: { if !$0 { confirming = nil } }, presenting: confirming) { mode in
            Button("Go back", role: .cancel) {}.keyboardShortcut(.defaultAction)
            Button("Full access", role: .destructive) { choose(mode, true) }
        } message: { _ in
            Text("It can change and delete files without asking. Only in this chat.")
        }
    }

    static func icon(_ mode: String?) -> String {
        switch mode {
        case "full": "shield.fill"
        case "edits": "pencil"
        case "ask": "hand.raised"
        default: "shield"
        }
    }
}
