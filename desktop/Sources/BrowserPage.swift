import SwiftUI

extension Desk {
  /// A tool row since my last message ran the browser. Only a quiet dot: nothing opens by itself.
  nonisolated static func usedBrowser(in messages: [ChatMessage]) -> Bool {
    messages.reversed().prefix { $0.role != .you }.contains { $0.role == .tool && $0.text.contains("crew-browser") }
  }
  func usedBrowser(_ chat: String) -> Bool { Self.usedBrowser(in: chats[chat]?.messages ?? []) }

  func toggleBrowser() {
    if panel == .browser { panel = nil; return }
    if selected == nil { browserPage(); return }
    panel = nil
    if inspector == .browser { closePanel(); return }
    closePanel()
    inspector = .browser
  }

  func browserPage() {
    closePanel()
    panel = .browser
  }
}

struct BrowserPage: View {
  @Environment(Desk.self) private var desk
  let chat: Agent?
  var full = false
  @State private var session = BrowserSession()
  @State private var address = ""
  @State private var retry = 0
  @State private var clear = false
  @State private var pendingSite: String?
  @State private var seenDecision: String?
  @FocusState private var editing: Bool
  private var mine: Bool { desk.browserMine }
  private var page: BrowserFrame? { session.page }
  private var id: String { chat?.id ?? "" }
  private var canShare: Bool { page?.shareable == true && chat != nil && chat?.isChief == false && chat?.where != "pc" && chat?.where != "cloud" }

  var body: some View {
    VStack(spacing: 9) {
      controls
      if let page {
        if !page.native { tabs(page); navigation }
        if let approval = page.pending { decision(approval) }
        surface(page)
        if let picked = session.selection { annotation(picked) }
        if !page.native { footer(page) }
      } else if session.error.isEmpty {
        Spacer()
        ProgressView().controlSize(.small)
        Text("Opening browser…").foregroundStyle(.secondary)
        Spacer()
      }
      if !session.error.isEmpty {
        Text(session.error).foregroundStyle(.orange)
        if page == nil { Button("Try again") { retry += 1 } }
        else { Button("Dismiss") { session.error = "" } }
      }
    }
    .font(.system(size: 12.5)).buttonStyle(.plain).foregroundStyle(.white)
    .padding(full ? 16 : 9).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    .background(Color(white: 0.055), in: RoundedRectangle(cornerRadius: full ? 0 : 12))
    .environment(\.colorScheme, .dark)
    .whileSeen("\(id)-\(mine)-\(retry)-\(desk.client != nil)-\(desk.settings != nil || desk.pictures != nil)") {
      if desk.settings == nil && desk.pictures == nil { await session.watch(desk.client, chat: id, mine: mine) }
    }
    .onChange(of: page?.document) { _, document in
      if mine, document != nil, let site = pendingSite {
        pendingSite = nil
        session.perform("open", site)
      }
    }
    .onChange(of: page?.at) { _, location in if !editing { address = location ?? "" } }
    .onChange(of: editing) { _, active in if !active { address = page?.at ?? "" } }
    .confirmationDialog("Clear all Mine tabs and site data on this Mac?", isPresented: $clear) {
      Button("Clear everything", role: .destructive) { session.perform("clear") }
    }
  }

  private var controls: some View {
    HStack(spacing: 7) {
      Menu {
        Button("Clean") { desk.browserMine = false }
        Button("Mine") { desk.browserMine = true }
        if mine, let page {
          Divider()
          Button("Sign in by hand…") { session.perform("signin") }.disabled(page.native || page.origin.isEmpty)
          Section("Signed in") {
            if page.sites.isEmpty { Text("No sites confirmed") }
            ForEach(page.sites, id: \.self) { site in
              Menu(URL(string: site)?.host ?? site) {
                Button("Sign out") { session.perform("forget", site) }.disabled(page.native)
              }
            }
          }
          Button("Clear everything", role: .destructive) { clear = true }
        }
      } label: {
        Label(mine ? "Mine" : "Clean", systemImage: mine ? "person.crop.circle.fill" : "circle.dotted")
          .foregroundStyle(mine ? Color.orange : Color.white)
      }.menuStyle(.borderlessButton).fixedSize()
      if mine {
        if page?.allowed == true {
          Button("Revoke access") { session.perform("revoke") }.foregroundStyle(.orange)
            .help("Mine is shared with this chat. Revoke access.")
            .accessibilityLabel("Mine is shared with this chat. Revoke access")
        } else if canShare {
          Button("Allow this chat") { session.perform("grant") }
            .disabled(page == nil || page?.private == true || page?.native == true)
        } else { Text("Only you").foregroundStyle(.secondary) }
      }
      Spacer(minLength: 0)
      if session.busy { ProgressView().controlSize(.small) }
      if !full {
        icon("arrow.up.left.and.arrow.down.right", "Open browser page") { desk.browserPage() }
      } else if chat != nil {
        icon("sidebar.right", "Beside chat") { desk.panel = nil; desk.inspector = .browser }
      }
    }
  }

  private func tabs(_ frame: BrowserFrame) -> some View {
    HStack(spacing: 3) {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 4) {
          ForEach(frame.tabs) { tab in
            HStack(spacing: 6) {
              Button(tab.title) { session.perform("select", tab.id) }.lineLimit(1).frame(maxWidth: 132)
                .accessibilityAddTraits(tab.id == frame.active ? .isSelected : [])
              icon("xmark", "Close " + tab.title) { session.perform("close", tab.id) }
            }.padding(.leading, 9).background(.white.opacity(tab.id == frame.active ? 0.14 : 0.045), in: Capsule())
          }
        }
      }
      icon("plus", "New tab") { session.perform("new") }
    }.frame(height: 28)
  }

  private var navigation: some View {
    HStack(spacing: 3) {
      icon("chevron.left", "Back") { session.perform("back") }
      icon("chevron.right", "Forward") { session.perform("forward") }
      icon("arrow.clockwise", "Reload") { session.perform("reload") }
      TextField("Website address", text: $address).textFieldStyle(.plain).focused($editing)
        .onSubmit {
          guard let url = WebAddress.parse(address) else { session.error = "Enter an HTTP or HTTPS address."; return }
          session.perform("open", url.absoluteString)
          address = page?.at ?? ""
          editing = false
        }
        .padding(.horizontal, 10).frame(height: 28).background(.white.opacity(0.09), in: Capsule())
    }
  }

  @ViewBuilder private func surface(_ frame: BrowserFrame) -> some View {
    VStack(spacing: 12) {
      if frame.native {
        Image(systemName: "lock.shield").font(.title)
        Text("Sign in using the separate Chrome window. Quit that copy of Chrome when you finish.")
        Button("I signed in") { session.perform("return", signed: true) }.foregroundStyle(.orange)
        Button("Return without saving the site name") { session.perform("return", signed: false) }
      } else if frame.private {
        Image(systemName: "hand.raised").font(.title)
        Text("Private page. The agent is paused.")
        if mine && !frame.origin.isEmpty {
          Button("Sign in by hand in Chrome") { session.perform("signin") }.foregroundStyle(.orange)
        } else if !mine && !frame.origin.isEmpty {
          Button("Open site in Mine") {
            let site = frame.origin
            desk.browserMine = true
            pendingSite = site
          }.foregroundStyle(.orange)
        }
      } else if frame.masked == true {
        Image(systemName: "eye.slash").font(.title)
        Text("Picture hidden because this page may show a secret.")
      } else if frame.origin.isEmpty {
        Image(systemName: "globe").font(.largeTitle)
        Text("Enter a website address").foregroundStyle(.secondary)
      } else if let image = session.image {
        BrowserCanvas(session: session, image: image)
      } else { ProgressView().controlSize(.small) }
    }.multilineTextAlignment(.center).frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color.black, in: RoundedRectangle(cornerRadius: 7))
  }

  private func footer(_ frame: BrowserFrame) -> some View {
    HStack(spacing: 7) {
      Circle().fill(frame.driving ? Color.orange : Color.green).frame(width: 6, height: 6)
      Text(session.pointing ? "Pick an element" : frame.driving ? "You are driving" : chat?.tool ?? "Ready").lineLimit(1)
      Spacer(minLength: 0)
      if frame.driving && !frame.private && (!mine || frame.allowed) && canShare {
        Button("Give back") { session.perform("give") }.foregroundStyle(.orange)
      }
      if canShare && !frame.private && session.image != nil && session.selection == nil {
        icon(session.pointing ? "xmark" : "scope", session.pointing ? "Cancel" : "Point and add a note") {
          session.pointing.toggle()
          if session.pointing { session.perform("take") }
        }
      }
    }
  }

  private func decision(_ item: BrowserFrame.Approval) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text("Allow \(chat?.tool ?? "agent") in Mine?").fontWeight(.semibold)
      RequestScroll(id: item.id, seen: $seenDecision) {
        Text(verbatim: item.details).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
      }.frame(height: 112)
      HStack {
        Button("Deny") { session.perform("deny", item.id) }
        Spacer()
        Button(seenDecision == item.id ? "Allow once" : "Scroll to the end") { session.perform("allow", item.id) }
          .foregroundStyle(.orange).disabled(seenDecision != item.id)
      }
    }.padding(10).background(.orange.opacity(0.14), in: RoundedRectangle(cornerRadius: 8))
  }

  private func annotation(_ item: BrowserSelection) -> some View {
    VStack(alignment: .leading, spacing: 7) {
      HStack {
        if let picture = NSImage(data: item.picture) {
          Image(nsImage: picture).resizable().scaledToFit().frame(maxWidth: 70, maxHeight: 38)
        }
        Text(item.text).lineLimit(2)
        Spacer()
        icon("xmark", "Discard note") { session.selection = nil }
      }
      @Bindable var model = session
      TextField("What should change?", text: $model.note, axis: .vertical).lineLimit(1...3)
      Button("Add to chat draft") {
        var files = desk.files[id] ?? []
        guard files.count < Attachment.maxCount, files.reduce(item.picture.count, { $0 + $1.data.count }) <= Attachment.maxBytes
        else { session.error = "Make room for a picture in the draft."; return }
        files.append(Attachment(name: "Browser selection.jpg", data: item.picture))
        desk.files[id] = files
        desk.type(item.draft(existing: desk.drafts[id] ?? "", note: session.note), in: id)
        session.selection = nil
        if full { desk.panel = nil }
      }.foregroundStyle(.orange)
    }
  }

  private func icon(_ symbol: String, _ label: String, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol).frame(width: 23, height: 26).contentShape(Rectangle())
    }.help(label).accessibilityLabel(label)
  }
}
