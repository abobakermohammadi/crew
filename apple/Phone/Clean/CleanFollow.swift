import SwiftUI

/// Long poll while a chat is on screen and the app is active. The same rules as the CLI style's session screen.
@MainActor func followChat(_ id: String, model: AppModel, failed: (String?) -> Void, applied: (Chat) -> Void) async {
    let feed = model.feed(id)
    var delay = 1.0
    let source = "chat \(id)"
    defer { Reach.shared.set(source, down: false) }
    while !Task.isCancelled {
        let began = Date.now, old = feed.rev
        do {
            let chat = try await model.chat(id, since: old, wait: 25)
            if Task.isCancelled { return }
            feed.apply(chat)
            // What the transcript shows now needs no copy on its way.
            model.heard(chat, in: id)
            applied(chat)
            failed(nil)
            Reach.shared.set(source, down: false)
            delay = 1
            // No rev means no long poll; an instant unchanged answer must not spin.
            if chat.rev == nil || (chat.rev == old && Date.now.timeIntervalSince(began) < 1) {
                try? await Task.sleep(for: .seconds(model.agent(id)?.state == .working ? 2 : 4))
            }
        } catch {
            if Task.isCancelled { return }
            // A Mac that doesn't answer is the one quiet line's business; anything else it said is shown.
            let unreachable = (error as? CrewError)?.code == "unreachable"
            Reach.shared.set(source, down: unreachable)
            failed(unreachable ? nil : error.localizedDescription)
            try? await Task.sleep(for: .seconds(delay))
            delay = min(delay * 2, 8)
        }
    }
}

/// Keeps a chat at its newest line until you scroll up, then offers the way back.
struct StickToBottom: ViewModifier {
    @State private var following = true
    @State private var unseen = false
    /// Bumped when you send something: back to the bottom.
    var jump: Int
    /// Changes with a new or longer message only, never when something is opened or the screen resizes.
    var stamp: String
    /// Bumped by a jump up into the chat: stop following the newest line.
    var hold = 0

    func body(content: Content) -> some View {
        ScrollViewReader { proxy in
            content
                .defaultScrollAnchor(.bottom, for: .initialOffset)
                .scrollDismissesKeyboard(.interactively)
                .onScrollPhaseChange { _, phase, context in
                    if phase == .interacting {
                        following = false
                    } else if phase == .idle {
                        following = context.geometry.visibleRect.maxY >= context.geometry.contentSize.height - 60
                        if following { unseen = false }
                    }
                }
                .onScrollGeometryChange(for: CGSize.self) {
                    CGSize(width: $0.contentSize.height, height: $0.containerSize.height)
                } action: { _, _ in
                    if following { proxy.scrollTo("bottom", anchor: .bottom) }
                }
                .onChange(of: stamp) { if !following { unseen = true } }
                .onChange(of: jump) { bottom(proxy) }
                .onChange(of: hold) { following = false }
                .overlay(alignment: .bottom) {
                    if unseen {
                        Button { bottom(proxy) } label: {
                            Image(systemName: "arrow.down").font(Dial.text(.body).weight(.semibold))
                                .frame(width: 44, height: 44)
                                .background(.regularMaterial, in: Circle())
                        }
                        .buttonStyle(PressStyle())
                        .padding(.bottom, 8)
                        .accessibilityLabel("Newest message")
                    }
                }
        }
    }

    private func bottom(_ proxy: ScrollViewProxy) {
        following = true
        unseen = false
        proxy.scrollTo("bottom", anchor: .bottom)
    }
}

extension TerminalFeed {
    var newestStamp: String { "\(rows.last?.id ?? "") \(rows.last?.text.count ?? 0) \(outbox.count)" }
}

extension AppModel {
    /// One read of a chat: what it shows, or holds waiting, needs no copy on its way.
    func heard(_ chat: Chat, in id: String) {
        var waiting = chat.queued ?? []
        #if DEBUG
        if screen == "queue" {
            waiting = [QueuedMessage(id: "q1", text: "Then make the cover bigger.", at: 0), QueuedMessage(id: "q2", text: "And check it in the dark.", at: 1)]
        }
        #endif
        if queued[id] ?? [] != waiting { queued[id] = waiting }
        outbox.arrived(id, userTexts: chat.messages.filter { $0.role == .you }.map(\.text), queuedIDs: Set(waiting.map(\.id)))
    }
}
