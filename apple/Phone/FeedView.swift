import SwiftUI

/// Everything the agents shared, in one column. Loads when opened and on pull, never in the background.
struct FeedView: View {
    @Binding var path: [String]
    var model = AppModel.shared
    @Environment(\.openURL) private var openURL
    @State private var items: [FeedItem] = []
    @State private var next: String?
    @State private var saved: [FeedItem] = []
    @State private var savedNext: String?
    @State private var loading = false
    @State private var loaded = false
    @State private var error: String?
    @State private var filter = Filter.all
    @State private var viewing: FeedItem?
    @State private var sharing: Shared?
    @State private var linking: FeedItem?
    @State private var opened: Set<String> = []
    /// Newer than this is unread.
    @State private var seenAt = UserDefaults.standard.integer(forKey: "feedSeenAt")

    enum Filter: String, CaseIterable { case all, ideas, images, links, saved }
    private struct Shared: Identifiable { let id = UUID(); var things: [Any] }

    private var shown: [FeedItem] {
        switch filter {
        case .all: items
        case .ideas: items.filter { $0.kind == "idea" }
        case .images: items.filter(\.hasImage)
        case .links: items.filter { $0.url != nil }
        case .saved: saved
        }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                LinkBanner()
                filters
                ErrorLine(text: error)
                if error != nil { Button("try again") { Task { await load(more: false) } }.buttonStyle(CrewButtonStyle()) }
                if shown.isEmpty && loaded && !loading && error == nil {
                    Text("Nothing here yet. When an agent shares something, it shows up.").foregroundStyle(Theme.dim)
                }
                ForEach(shown) { card($0) }
                if (filter == .saved ? savedNext : next) != nil && loaded {
                    // Appearing at the bottom loads the next page; the button covers a filter that hides everything.
                    Button(loading ? "loading…" : "older") { Task { await load(more: true) } }
                        .buttonStyle(CrewButtonStyle())
                        .disabled(loading)
                        .onAppear { if !shown.isEmpty && error == nil { Task { await load(more: true) } } }
                } else if loading {
                    Text("✻ loading…").foregroundStyle(Theme.yellow)
                }
            }
            .font(Theme.mono(.callout))
            .padding()
        }
        .refreshable { await load(more: false) }
        .crewScreen()
        .navigationTitle("feed")
        .navigationBarTitleDisplayMode(.inline)
        .statusLine("feed")
        .cellSweep(trigger: loaded)
        .task {
            guard !loaded else { return }
            await model.moveLocalSaves()
            await load(more: false)
        }
        .onChange(of: filter) { if filter == .saved { Task { await load(more: false) } } }
        .onDisappear {
            if let newest = items.map(\.at).max() { UserDefaults.standard.set(newest, forKey: "feedSeenAt") }
        }
        .fullScreenCover(item: $viewing) { ImageViewer(item: $0) }
        .sheet(item: $sharing) { ShareSheet(things: $0.things) }
        .confirmationDialog(linking.flatMap(\.url).flatMap(AgentLink.host) ?? "link",
                            isPresented: Binding { linking != nil } set: { if !$0 { linking = nil } },
                            titleVisibility: .visible, presenting: linking) { item in
            if let url = item.url.flatMap(AgentLink.web) {
                Button("Open \(AgentLink.host(url.absoluteString) ?? "link")") { openURL(url) }
            }
        } message: { item in
            Text(item.url ?? "")
        }
    }

    private var filters: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Filter.allCases, id: \.self) { option in
                    Button(option.rawValue) { filter = option }
                        .buttonStyle(CrewButtonStyle(filled: filter == option))
                        .accessibilityAddTraits(filter == option ? .isSelected : [])
                }
            }
        }
    }

    private func author(_ item: FeedItem) -> String {
        item.worker.map { "\($0), for \(item.by) · \(item.project)" } ?? "\(item.by) · \(item.project)"
    }

    /// Who a reply goes to: the agent, or its lead if it is a worker.
    private func replyTarget(_ item: FeedItem) -> Agent? {
        guard let agent = model.agent(item.agentId) else { return nil }
        return Teams.boss(of: agent, in: model.state) ?? agent
    }

    private func card(_ item: FeedItem) -> some View {
        let unread = item.at > seenAt && !opened.contains(item.id) && filter != .saved
        let isSaved = item.saved == true
        let kind = model.agent(item.agentId)?.kind ?? AgentKind(rawValue: item.by.lowercased()) ?? .other
        let target = replyTarget(item)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Creature(kind: kind).frame(width: 26, height: 22)
                Text(author(item)).font(Theme.mono(.footnote)).foregroundStyle(kind.color)
                Spacer(minLength: 0)
                if unread { Circle().fill(Theme.orange).frame(width: 8, height: 8).accessibilityLabel("unread") }
            }
            if item.hasImage {
                Button {
                    opened.insert(item.id)
                    viewing = item
                } label: {
                    FeedPicture(item: item)
                }
                .buttonStyle(PressStyle())
                .accessibilityLabel("Picture: \(item.title). Opens full screen.")
            }
            Text(item.title).bold().foregroundStyle(.white)
            if let text = item.text {
                Text(text).foregroundStyle(Theme.paper.opacity(0.85)).lineLimit(opened.contains(item.id) ? nil : 6)
                    .onTapGesture { if opened.remove(item.id) == nil { opened.insert(item.id) } }
            }
            if let url = item.url {
                if AgentLink.web(url) != nil, let host = AgentLink.host(url) {
                    Button("↗ \(host)") {
                        opened.insert(item.id)
                        linking = item
                    }
                    .buttonStyle(CrewButtonStyle(color: Theme.blue))
                    .accessibilityLabel("Link to \(host)")
                } else {
                    Text(url).font(Theme.mono(.footnote)).foregroundStyle(Theme.dim).lineLimit(2)
                }
            }
            ButtonRow {
                Button("reply") {
                    guard let target else { return }
                    opened.insert(item.id)
                    let draft = model.outgoing[target.id]?.text ?? ""
                    if draft.isEmpty { model.outgoing[target.id, default: .init()].text = "About \"\(item.title)\": " }
                    path.append(target.id)
                }
                .disabled(target?.canSend != true)
                Button(isSaved ? "saved ✓" : "save") { Task { await toggleSaved(item) } }
                Menu {
                    Button("share", systemImage: "square.and.arrow.up") { Task { await share(item) } }
                    if model.agent("chief") != nil {
                        // Only a draft: what the agent wrote goes nowhere until you send it.
                        Button("ask Chief about this", systemImage: "asterisk") { askChief(item) }
                    }
                } label: {
                    Text("⋯").font(Theme.mono(.body, .bold)).foregroundStyle(.white)
                        .frame(minWidth: 52, minHeight: 44)
                        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 8))
                }
                .accessibilityLabel("More")
            }
            .buttonStyle(CrewButtonStyle(color: .white))
            .font(Theme.mono(.footnote))
        }
        .crewBox(unread ? Theme.orange : Theme.orange.opacity(0.4))
    }

    private func askChief(_ item: FeedItem) {
        opened.insert(item.id)
        let about = ["About “\(item.title)” from \(author(item))", item.url].compactMap(\.self).joined(separator: " ")
        if (model.outgoing["chief"]?.text ?? "").isEmpty { model.outgoing["chief", default: .init()].text = about + ": " }
        path.append("chief")
    }

    private func load(more: Bool) async {
        guard !loading else { return }
        loading = true
        defer { loading = false; loaded = true }
        let onlySaved = filter == .saved
        do {
            let page = try await model.feedPage(before: more ? (onlySaved ? savedNext : next) : nil, saved: onlySaved)
            let old = onlySaved ? saved : items
            let known = Set(old.map(\.id))
            let new = more ? old + page.items.filter { !known.contains($0.id) } : page.items
            if onlySaved { saved = new; savedNext = page.next } else { items = new; next = page.next }
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// The mark changes only after the Mac confirmed.
    private func toggleSaved(_ item: FeedItem) async {
        let on = item.saved != true
        do {
            try await model.saveFeed(item.id, on: on)
            var new = item
            new.saved = on
            if let i = items.firstIndex(where: { $0.id == item.id }) { items[i] = new }
            saved.removeAll { $0.id == item.id }
            if on { saved.insert(new, at: saved.firstIndex { $0.at < new.at } ?? saved.endIndex) }
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func share(_ item: FeedItem) async {
        var things: [Any] = [[item.title, item.text].compactMap(\.self).joined(separator: "\n")]
        if let url = item.url.flatMap(AgentLink.web) { things.append(url) }
        do {
            if item.hasImage {
                let data = try await model.feedImage(item.id, full: true)
                if let image = UIImage(data: data) { things.append(image) }
            }
            sharing = Shared(things: things)
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// A large picture that keeps its place while loading.
private struct FeedPicture: View {
    var item: FeedItem
    @Environment(\.displayScale) private var scale
    @State private var image: UIImage?
    @State private var failed = false
    @State private var width: CGFloat = 0

    private var ratio: CGFloat {
        guard let w = item.w, let h = item.h, w > 0, h > 0 else { return 4 / 3 }
        return min(3, max(0.6, CGFloat(w) / CGFloat(h)))
    }

    var body: some View {
        Color(white: 0.07)
            .aspectRatio(ratio, contentMode: .fit)
            .overlay {
                if let image { Image(uiImage: image).resizable().interpolation(.medium).scaledToFit() }
                else { Text(failed ? "! no picture" : "✻").foregroundStyle(Theme.dim) }
            }
            .clipShape(RoundedRectangle(cornerRadius: 6))
            .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: { width = $0 }
            // The gateway's thumbnail is only 360 px, so take the picture and shrink it to what the card shows.
            .task(id: width) {
                guard width > 0 else { return }
                let pixels = width * scale * max(1, 1 / ratio)
                image = try? await FeedImages.load(item.id, full: false, maxPixel: pixels)
                failed = image == nil
            }
    }
}

private struct ImageViewer: View {
    var item: FeedItem
    @Environment(\.dismiss) private var dismiss
    @State private var image: UIImage?
    @State private var error: String?

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let image { ZoomableImage(image: image).ignoresSafeArea().accessibilityLabel(item.title) }
            else if let error { ErrorLine(text: error).padding() }
            else { Text("✻ loading…").font(Theme.mono(.callout)).foregroundStyle(Theme.yellow) }
        }
        .overlay(alignment: .topTrailing) {
            Button("close") { dismiss() }.buttonStyle(CrewButtonStyle()).padding()
        }
        .task {
            // Room to zoom without holding a whole huge picture.
            do { image = try await FeedImages.load(item.id, full: true, maxPixel: 2600) }
            catch { self.error = error.localizedDescription }
        }
    }
}

/// Pinch and double tap to zoom.
private struct ZoomableImage: UIViewRepresentable {
    var image: UIImage

    final class Coordinator: NSObject, UIScrollViewDelegate {
        let imageView = UIImageView()
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }
        @objc func doubleTap(_ tap: UITapGestureRecognizer) {
            guard let scroll = tap.view as? UIScrollView else { return }
            scroll.setZoomScale(scroll.zoomScale > 1 ? 1 : 3, animated: !UIAccessibility.isReduceMotionEnabled)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIScrollView {
        let scroll = UIScrollView()
        scroll.delegate = context.coordinator
        scroll.maximumZoomScale = 6
        scroll.showsVerticalScrollIndicator = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.contentInsetAdjustmentBehavior = .never
        let view = context.coordinator.imageView
        view.image = image
        view.contentMode = .scaleAspectFit
        view.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(view)
        NSLayoutConstraint.activate([
            view.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            view.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
            view.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            view.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            view.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
            view.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor),
        ])
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.doubleTap))
        tap.numberOfTapsRequired = 2
        scroll.addGestureRecognizer(tap)
        return scroll
    }

    func updateUIView(_ scroll: UIScrollView, context: Context) { context.coordinator.imageView.image = image }
}

private struct ShareSheet: UIViewControllerRepresentable {
    var things: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController {
        let sheet = UIActivityViewController(activityItems: things, applicationActivities: nil)
        // "Save Image" crashes an app without this Info.plist text.
        if Bundle.main.object(forInfoDictionaryKey: "NSPhotoLibraryAddUsageDescription") == nil {
            sheet.excludedActivityTypes = [.saveToCameraRoll]
        }
        return sheet
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
