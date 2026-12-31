import SwiftUI
import PDFKit

extension Inspector {
  var canRefresh: Bool { self != .terminal && self != .browser }
}

struct InspectorView: View {
  @Environment(Desk.self) var d
  @Environment(\.onSheet) private var onSheet
  let a: Agent?
  let panel: Inspector
  @State var changes = Changes(files:[])
  @State var tasks = [WorkTask]()
  @State var artifacts = [Artifact]()
  @State var selected: Artifact?
  @State var failure = ""
  @State var loading = true
  @State var revision = 0
  @State private var selectedLine: String?
  var body: some View {
    VStack(alignment:.leading,spacing:20) {
      HStack {
        // The tools are tabs of this one panel. The corner button closes it.
        if onSheet {
          HStack(spacing: 2) {
            ForEach(Inspector.tabs) { item in
              Button { d.lastInspector = item; d.inspector = item } label: {
                Text(item == .artifacts ? "Files" : item.title).font(Dial.font(12.5)).fixedSize()
                  .foregroundStyle(item == panel ? Dial.cream : Dial.cream.opacity(0.65)).padding(.horizontal, 5).frame(maxWidth: .infinity, minHeight: 32)
                  .background(item == panel ? Dial.knob : .clear, in: Capsule()).contentShape(Capsule())
              }.help(item.title).accessibilityLabel(item.title).accessibilityAddTraits(item == panel ? .isSelected : [])
            }
          }.padding(3).background(Dial.side, in: Capsule())
        }
        else { ForEach(Inspector.tabs) { item in
          Button { d.lastInspector = item; d.inspector = item } label: {
            HStack(spacing:6) {
              Image(systemName:item.icon)
              if item == panel, item != .artifacts { ViewThatFits(in: .horizontal) { Text(item.title).fontWeight(.medium).fixedSize(); Color.clear.frame(width: 0) } }
            }.font(.ui(size:14)).padding(.horizontal,item == panel ? 11 : 8).frame(height:30)
              .foregroundStyle(item == panel ? Theme.paper : Theme.supporting)
              .background(Theme.paper.opacity(item == panel ? 0.12 : 0),in:Capsule()).contentShape(Capsule())
          }.help(item.title).accessibilityLabel(item.title)
            .accessibilityAddTraits(item == panel ? .isSelected : [])
        } }
        if onSheet && panel.canRefresh && a != nil {
          Menu {
            Button("Refresh") { revision += 1; selected = nil; selectedLine = nil }
          } label: { Image(systemName: "ellipsis").frame(width: 24, height: 30).contentShape(Rectangle()) }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().accessibilityLabel("Panel actions")
        } else if !onSheet {
        Spacer(minLength:0)
        if panel.canRefresh && a != nil {
          Button { revision += 1; selected = nil; selectedLine = nil } label: { Image(systemName:"arrow.clockwise") }.help("Refresh")
        }
        // Room for the corner button where this view reaches it.
        Color.clear.frame(width: 4, height: 1)
        }
      }
      if panel == .artifacts { Text(panel.title).fontWeight(.semibold) }
      switch panel {
      case .browser: BrowserPage(chat: a).id(a?.id) // Crew Browser
      case .terminal: if let a { ShellPanel(a:a) }
      default:
        if loading { ProgressView().controlSize(.small) }
        if !failure.isEmpty { Text(failure).foregroundStyle(.secondary) }
        if let selected {
          Button { self.selected = nil } label: { Label(selected.name,systemImage:"chevron.left") }
          PreviewFile(file:selected)
        } else {
          ScrollView {
            LazyVStack(alignment:.leading,spacing:16) {
              if panel == .tasks && !d.hiddenCards.isEmpty { Button("Show the floating cards again") { d.hiddenCards = []; d.activityOpen = true; d.inspector = nil }.chip() }
              if panel == .changes { diffs }
              if panel == .tasks || (onSheet && panel == .changes), let a {
                if let items = d.todos[a.id], !items.isEmpty { TodoCard(items: items) }
                if let c = a.context { ContextCard(context: c) }
              }
              ForEach(tasks) { t in
                Button {
                  if let id = t.agentId { d.open(id) }
                } label: {
                  HStack(alignment:.top,spacing:12) {
                    Image(systemName:t.kind == "tool" ? "terminal" : "person").foregroundStyle(t.state == .working ? Theme.green : Theme.orange)
                    VStack(alignment:.leading,spacing:6) {
                      Text(t.title).fontWeight(.medium)
                      Text([t.state.rawValue.capitalized,t.doing ?? ""].filter{!$0.isEmpty}.joined(separator:" · ")).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if t.agentId != nil { Image(systemName:"chevron.right") }
                  }
                }
                Divider()
              }
              ForEach(artifacts) { file in
                Button { selected = file } label: {
                  HStack(spacing:12) {
                    Image(systemName:file.kind == "image" ? "photo" : file.kind == "page" ? "globe" : "doc.text").frame(width:22).foregroundStyle(Theme.orange)
                    Text(file.name).lineLimit(2)
                    Spacer()
                    if let n = file.size { Text(ByteCountFormatter.string(fromByteCount:Int64(n),countStyle:.file)).foregroundStyle(.secondary) }
                    Image(systemName:"chevron.right").font(.ui(size: 11))
                  }.padding(.vertical,5).contentShape(Rectangle())
                }
                Divider()
              }
            }.frame(maxWidth:.infinity,alignment:.leading)
          }
        }
      }
    }.font(.ui(size:14)).padding(18).frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
      .background(onSheet ? Color.clear : Look.sideFill.opacity(0.7)).whileSeen(revision) { await fetch() }
  }
  @ViewBuilder var diffs: some View {
    if let a, !d.demo || d.snapshot == "changes-commit" { ChangesBar(agent: a.id, changes: $changes) { revision += 1 } }
    ForEach(changes.files) { file in
      VStack(alignment:.leading,spacing:onSheet ? 1 : 8) {
        if onSheet {
          Text((file.path as NSString).lastPathComponent).font(Dial.font(20, .bold)).help(file.path)
          Text(file.status == "added" ? "New file" : file.status == "deleted" ? "Deleted" : LineWords.of(file))
            .font(Dial.font(14.5)).foregroundStyle(Dial.ink).padding(.bottom, 10)
        } else {
        Text(file.path).fontWeight(.semibold)
        HStack {
          Text(file.status.capitalized).foregroundStyle(.secondary)
          Text("+\(file.added ?? 0)").foregroundStyle(Theme.green)
          Text("−\(file.removed ?? 0)").foregroundStyle(Theme.red)
        }.font(.ui(size: 12.5))
        }
        if let why = file.why { Text(why) }
        if onSheet {
          ForEach(Array((file.diff ?? []).enumerated()), id: \.offset) { index, line in
            diffRow(file.path, index, line)
          }
        } else { DiffLines(agent: a?.id, path: file.path, lines: file.diff ?? []) }
        if file.truncated == true { Text("Only some changes are shown") }
        Divider()
      }
    }
    if changes.truncated == true { Text("Only some changes are shown") }
  }
  @ViewBuilder private func diffRow(_ path: String, _ index: Int, _ line: DiffLine) -> some View {
    let tone = line.sign == "+" ? Theme.green : line.sign == "-" ? Theme.red : Theme.paper
    let key = "\(index):" + path
    let gone = line.sign == "-"
    let row = Text(verbatim: (gone && onSheet ? "−" : line.sign) + " " + line.text).font(.ui(size: 12, design: .monospaced))
      .strikethrough(onSheet && gone).textSelection(.enabled).foregroundStyle(onSheet ? Dial.cream.opacity(gone ? 0.5 : 1) : tone)
      .padding(.horizontal, 8).padding(.vertical, onSheet ? 4 : 6).frame(maxWidth: .infinity, alignment: .leading)
      .background(onSheet ? Dial.cream.opacity(selectedLine == key ? 0.16 : line.sign == "+" ? 0.08 : 0) : tone.opacity(selectedLine == key ? 0.18 : 0.08))
    if let a, line.sign == "+" || line.sign == "-" {
      let ask = {
        d.draftLines[a.id] = DraftLine(path: path, line: line)
        d.inspector = nil
      }
      row.contentShape(Rectangle())
        .simultaneousGesture(TapGesture().onEnded { selectedLine = selectedLine == key ? nil : key })
        .contextMenu { Button("Ask about this", action: ask).disabled(d.busy) }
        .accessibilityAction(named: "Ask about this") { if !d.busy { ask() } }
      if selectedLine == key {
        Button("Ask about this", action: ask).chip().disabled(d.busy)
      }
    } else { row }
  }

  func fetch() async {
    guard panel.canRefresh, let a else { return }
    loading = true
    repeat {
      do {
        switch panel {
        case .changes:
          changes = try await d.client?.changes(agent:a.id) ?? Changes(files:[
            .init(path:"Reader/Library.swift",status:"modified",added:1,removed:1,diff:[.init(sign:"-",text:"save(article)"),.init(sign:"+",text:"save(article, including: .images)")]),
            .init(path:"Tests/OfflineTests.swift",status:"added",added:2,removed:0,diff:[.init(sign:"+",text:"let saved = library.reopen(id)"),.init(sign:"+",text:"XCTAssertTrue(saved.hasPhotos)")])])
          failure = changes.why ?? (changes.files.isEmpty ? "No changes yet." : "")
        case .tasks:
          tasks = try await d.client?.tasks(agent:a.id).tasks ?? [
            .init(id:"t",title:"Run offline tests",kind:"tool",state:.working,doing:"Checking older articles"),
            .init(id:"w",title:"Review image cache",kind:"agent",state:.done,doing:"Checked 12 saved stories")]
          failure = tasks.isEmpty ? "No active tasks." : ""
        case .artifacts:
          artifacts = try await d.client?.artifacts(agent:a.id).artifacts ?? [
            .init(id:"page",name:"Offline reader.html",kind:"page",size:2048),
            .init(id:"image",name:"Alfred.png",kind:"image"),
            .init(id:"text",name:"Reading notes.txt",kind:"text")]
          if d.demo { selected = artifacts.first { $0.id == d.snapshot } }
          failure = artifacts.isEmpty ? "No files or previews yet." : ""
        default: break
        }
      } catch { failure = error.localizedDescription; loading = false; return }
      loading = false
      if panel != .tasks || d.demo { return }
      try? await Task.sleep(for:.seconds(6))
    } while !Task.isCancelled
  }
}

struct PreviewFile: View {
  @Environment(Desk.self) var d
  let file: Artifact
  @State var bytes:Data?
  @State var failure = ""
  var body: some View {
    VStack(alignment:.leading) {
      if !failure.isEmpty { Text(failure) }
      else if let bytes {
        switch file.kind {
        case "html","page":
          Text("Offline preview · Scripts disabled").foregroundStyle(.secondary)
          WebSurface(html:String(decoding:bytes,as:UTF8.self),error:$failure).clipShape(RoundedRectangle(cornerRadius:12))
        case "image":
          if let image = NSImage(data:bytes) { Image(nsImage:image).resizable().scaledToFit() }
          else { Text("Can’t display this picture.") }
        case "text":
          ScrollView { Text(verbatim:String(decoding:bytes.prefix(250000),as:UTF8.self)).textSelection(.enabled)
            if bytes.count > 250000 { Text("Preview shortened") }
          }
        default:
          if file.type == "application/pdf", let doc = PDFDocument(data:bytes) {
            ScrollView { LazyVStack { ForEach(0..<doc.pageCount,id:\.self) { i in
              if let page = doc.page(at:i) { Image(nsImage:page.thumbnail(of:NSSize(width:900,height:1200),for:.mediaBox)).resizable().scaledToFit() }
            } } }
          } else { Text("No preview for this format.") }
        }
      } else { ProgressView() }
    }.task(id:file.id) {
      do {
        if let c = d.client { bytes = try await c.artifact(id:file.id) }
        else if file.kind == "image" { bytes = NSImage(named:"AlfredBody")?.tiffRepresentation }
        else if file.kind == "page" { bytes = Data("<style>body{padding:24px;background:#fcf3df;color:#382915;font:18px Georgia}small{color:#945527}</style><small>FIELDNOTES / 01</small><h1>On the train</h1><p>Three stories saved for the ride home.</p>".utf8) }
        else { bytes = Data("Reading notes\n\nPhotos are stored alongside saved articles. Interrupted downloads resume when you reconnect.".utf8) }
      } catch { failure = error.localizedDescription }
    }
  }
}
