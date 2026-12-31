import SwiftUI

/// Every Codex and Claude account in one calm list. Signing in happens in the browser, never in here.
struct CleanAccounts: View {
    var model = AppModel.shared
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var list: Logins?
    @State private var error: String?
    @State private var busy = false
    @State private var renaming: LoginAccount?
    @State private var removing: LoginAccount?
    @State private var name = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                CleanBanner()
                if let list {
                    ForEach(Logins.tools, id: \.0) { tool, title in
                        let accounts = list.accounts.filter { $0.tool == tool }
                        let pending = list.pending.filter { $0.tool == tool && $0.state != "signed_in" }
                        if !accounts.isEmpty || !pending.isEmpty || list.gone(tool) {
                            VStack(alignment: .leading, spacing: 10) {
                                CleanHeading(text: title)
                                if list.gone(tool) {
                                    Text("The account you fixed is gone.").font(Dial.text(.footnote)).foregroundStyle(Dial.ink)
                                    Button("Use automatic") { change(LoginChange(what: "default", tool: tool, account: "auto")) }.buttonStyle(CleanButtonStyle())
                                }
                                ForEach(accounts) { row($0, fixed: list.fixed($0)) }
                                ForEach(pending) { waiting($0) }
                            }
                        }
                    }
                    if let hidden = list.hidden, !hidden.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            CleanHeading(text: "Hidden")
                            ForEach(hidden) { a in
                                HStack {
                                    Text(a.label).foregroundStyle(Clean.dim)
                                    Spacer(minLength: 8)
                                    Button("Show") { change(LoginChange(what: "show", id: a.id)) }.buttonStyle(CleanButtonStyle()).disabled(busy)
                                }
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                    if list.accounts.isEmpty && list.pending.isEmpty {
                        Text("No accounts yet. Add one, sign in in the browser, done.").foregroundStyle(Clean.dim)
                    }
                    Menu {
                        ForEach(Logins.tools, id: \.0) { tool, title in
                            // Codex gives a code to type on this iPhone; Claude opens the browser on the Mac.
                            Button(title) { change(LoginChange(what: "add", tool: tool, device: tool == "codex")) }
                        }
                    } label: {
                        Label("Add account", systemImage: "plus").font(Dial.text(.subheadline).weight(.semibold))
                            .foregroundStyle(Dial.page).frame(maxWidth: .infinity, minHeight: 48).background(Dial.ink, in: Capsule())
                    }
                    .disabled(busy || list.waiting)
                } else if error == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
                CleanError(text: error)
                if list == nil && error != nil {
                    Button("Try again") { error = nil; Task { await load() } }.buttonStyle(CleanButtonStyle())
                }
            }
            .padding(18)
            .animation(still ? nil : Clean.fold, value: list?.accounts.map(\.id))
        }
        .background(Dial.page.ignoresSafeArea())
        .navigationTitle("Accounts")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: list?.pause ?? .seconds(5))
            }
        }
        .alert("Name this account", isPresented: Binding { renaming != nil } set: { if !$0 { renaming = nil } }, presenting: renaming) { a in
            TextField("Team Berlin", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Save") { change(LoginChange(what: "rename", id: a.id, name: name)) }
        }
        .alert("Remove this account?", isPresented: Binding { removing != nil } set: { if !$0 { removing = nil } }, presenting: removing) { a in
            Button("Keep", role: .cancel) {}
            Button("Remove", role: .destructive) { change(LoginChange(what: "remove", id: a.id, confirm: true)) }
        } message: { a in
            Text("\(a.label) is signed out on your Mac. Chats made on this account are removed with it.")
        }
    }

    private func row(_ a: LoginAccount, fixed: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Circle().fill(Self.color(a.color)).frame(width: 8, height: 8).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(a.label)
                    if let email = a.email, !a.name.isEmpty { Text(email).font(Dial.text(.caption)).foregroundStyle(Clean.dim) }
                }
                Spacer(minLength: 8)
                if fixed { Text("Always").font(Dial.text(.caption)).foregroundStyle(Dial.ink) }
                Menu {
                    Button("Name", systemImage: "pencil") { name = a.name; renaming = a }
                    if a.source != nil {
                        // Signed in elsewhere: it is only used, named or hidden here.
                        Button(fixed ? "Back to automatic" : "Use this one", systemImage: "pin") {
                            change(LoginChange(what: "default", tool: a.tool, account: fixed ? "auto" : a.id))
                        }
                        Button("Hide", systemImage: "eye.slash") { change(LoginChange(what: "hide", id: a.id)) }
                    } else {
                    Button(fixed ? "Back to automatic" : "Always use this one", systemImage: "pin") {
                        change(LoginChange(what: "default", tool: a.tool, account: fixed ? "auto" : a.id))
                    }
                    if !a.signedIn {
                        Button("Sign in again", systemImage: "arrow.clockwise") {
                            change(LoginChange(what: "add", tool: a.tool, id: a.id, device: a.tool == "codex"))
                        }
                    }
                    Button("Remove", systemImage: "trash", role: .destructive) { removing = a }
                    }
                } label: {
                    Image(systemName: "ellipsis").foregroundStyle(Clean.dim).cleanTarget()
                }
                .disabled(busy)
                .accessibilityLabel("Options for \(a.label)")
            }
            if let source = a.source {
                Text(source == "orca" ? "Managed by Orca" : "Your Mac's sign-in").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            }
            ForEach(a.lines, id: \.name) { line in
                MeterBar(name: LimitRows.title(line.name), value: "\(Int(line.used))%", fraction: line.used / 100)
            }
            if !a.signedIn {
                Text("Signed out").font(Dial.text(.footnote)).foregroundStyle(Dial.ink)
            } else if let back = a.back {
                Text(back).font(Dial.text(.footnote)).foregroundStyle(Dial.ink)
            } else if a.windows.isEmpty {
                Text("Limits not read yet").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            }
            if let left = a.left { Text(left).font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
        }
        .cleanCard()
    }

    private func waiting(_ p: LoginPending) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(p.text).foregroundStyle(p.state == "waiting" || p.state == "confirm" ? Dial.ink : Clean.dim)
            if p.state == "confirm" {
                HStack(spacing: 10) {
                    Button("Use it") { change(LoginChange(what: "confirm", id: p.id)) }.buttonStyle(CleanButtonStyle(primary: true))
                    Button("Cancel") { change(LoginChange(what: "cancel", id: p.id)) }.buttonStyle(CleanButtonStyle())
                }
            }
            if p.state == "waiting" {
                if let code = p.code {
                    Text(code).font(Dial.text(.title2).monospaced().weight(.semibold)).textSelection(.enabled)
                    Text("Type this on the sign-in page.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                } else if p.tool == "claude" {
                    Text("Finish in the browser on your Mac.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                }
                HStack(spacing: 10) {
                    if let link = p.url.flatMap(URL.init), link.scheme == "https" {
                        Button("Open sign-in page") { openURL(link) }.buttonStyle(CleanButtonStyle(primary: true))
                    }
                    Button("Cancel") { change(LoginChange(what: "cancel", id: p.id)) }.buttonStyle(CleanButtonStyle())
                }
            }
        }
        .cleanCard()
    }

    static func color(_ name: String?) -> Color {
        switch name {
        case "blue": Dial.ink
        case "green": Dial.ink
        case "purple": Color(red: 0.72, green: 0.62, blue: 0.93)
        case "pink": Color(red: 0.93, green: 0.6, blue: 0.75)
        case "gray": Theme.dim
        default: Dial.ink
        }
    }

    private func load() async {
        do {
            list = try await model.logins()
            if !busy { error = nil }
        } catch is CancellationError {
        } catch {
            if list == nil { self.error = error.localizedDescription }
        }
    }

    private func change(_ change: LoginChange) {
        guard !model.demo, let client = CrewStore.shared.client else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do { list = try await client.logins(change) } catch { self.error = error.localizedDescription }
        }
    }
}
