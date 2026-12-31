import SwiftUI

/// The three main screens.
enum CrewTab: String, CaseIterable { case crew, feed, projects }

/// tmux-like status line in the middle of the top bar: `crew ▸ harbor   ● 5  ! 0`.
struct StatusLine: View {
    var crumbs: [String]
    var model = AppModel.shared

    var body: some View {
        HStack(spacing: 8) {
            Text((["crew"] + crumbs).joined(separator: " ▸ ")).foregroundStyle(Theme.orange).truncationMode(.middle)
            // Inside a session the path needs the room.
            if crumbs.count < 2 {
                Text("● \(model.state.working)").foregroundStyle(Theme.green)
                Text("! \(model.state.waiting)").foregroundStyle(model.state.waiting > 0 ? Theme.yellow : Theme.dim)
            }
        }
        .font(Theme.mono(.footnote, .bold))
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(crumbs.joined(separator: ", ")). \(model.state.working) working, \(model.state.waiting) waiting")
        .accessibilityAddTraits(.isHeader)
    }
}

extension View {
    func statusLine(_ crumbs: String...) -> some View {
        toolbar { ToolbarItem(placement: .principal) { StatusLine(crumbs: crumbs) } }
    }
}

/// The bottom line: `[1] crew  [2] feed  [3] projects   ❯`.
struct BottomLine: View {
    @Binding var tab: CrewTab
    var palette: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(CrewTab.allCases.enumerated()), id: \.element) { index, item in
                let on = tab == item
                Button { tab = item } label: {
                    Text("[\(index + 1)] \(item.rawValue)")
                        .fontWeight(on ? .bold : .regular)
                        .foregroundStyle(on ? Theme.orange : Theme.dim)
                        .frame(minHeight: 48)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .keyboardShortcut(KeyEquivalent(Character("\(index + 1)")), modifiers: .command)
                .accessibilityLabel(item.rawValue)
                .accessibilityShowsLargeContentViewer { Text(item.rawValue) }
                .accessibilityAddTraits(on ? .isSelected : [])
                // Equal gaps, whatever the words are.
                Spacer(minLength: 8)
            }
            Button(action: palette) {
                Text("❯").fontWeight(.bold).foregroundStyle(Theme.orange)
                    .frame(minWidth: 44, minHeight: 48)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .keyboardShortcut("k", modifiers: .command)
            .accessibilityLabel("Command palette")
        }
        .font(Theme.mono(.footnote))
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .padding(.horizontal, 16)
        .overlay(alignment: .top) { Rectangle().fill(Theme.orange.opacity(0.5)).frame(height: 1) }
        .background(.black)
    }
}

/// Once per cold start: a few true lines run by, then the app. Under 900 ms; a touch skips it.
struct BootLines: View {
    var done: () -> Void
    var model = AppModel.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = 0

    private var lines: [String] {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let teams = model.state.agents.filter { ($0.team?.total ?? 0) > 0 }.count
        let link = switch model.link {
        case .live: "mac online"
        case .connecting: "mac … connecting"
        case .offline: "mac offline"
        case .unpaired: "not paired"
        }
        return ["crew \(version)", "pinned certificate ✓", link,
                "\(model.state.agents.count) agents · \(teams) teams", "❯"]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                Text(line)
                    .foregroundStyle(index == 0 || line == "❯" ? Theme.orange : Theme.paper)
                    .opacity(index < shown ? 1 : 0)
            }
        }
        .font(Theme.mono(.callout))
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Color.black.ignoresSafeArea())
        .contentShape(Rectangle())
        .onTapGesture(perform: done)
        .accessibilityHidden(true)
        .task {
            if reduceMotion {
                shown = lines.count
                try? await Task.sleep(for: .milliseconds(350))
            } else {
                for n in 1...lines.count {
                    shown = n
                    try? await Task.sleep(for: .milliseconds(110))
                }
                try? await Task.sleep(for: .milliseconds(150))
            }
            done()
        }
    }
}
