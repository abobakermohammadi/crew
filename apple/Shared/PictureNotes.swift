#if !os(watchOS)
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif
import CryptoKit
import ImageIO
import CoreText
import UniformTypeIdentifiers

/// Top left is (0,0), irrespective of orientation, screen scale or zoom.
struct PictureNotes: Codable, Equatable, Sendable {
    struct Point: Codable, Equatable, Sendable {
        let x, y: CGFloat
        init(_ point: CGPoint, in size: CGSize) {
            x = min(1, max(0, point.x / max(1, size.width)))
            y = min(1, max(0, point.y / max(1, size.height)))
        }
        func pixel(_ size: CGSize) -> CGPoint { CGPoint(x: x * size.width, y: y * size.height) }
        var location: String {
            let v = y < 1/3.0 ? "top" : y > 2/3.0 ? "bottom" : ""
            let h = x < 1/3.0 ? "left" : x > 2/3.0 ? "right" : ""
            return [v,h].filter { !$0.isEmpty }.joined(separator: " ").nonEmpty ?? "center"
        }
    }
    struct Pin: Codable, Equatable, Identifiable, Sendable {
        var id = UUID()
        var point: Point
        var text = ""
    }
    var pins: [Pin] = []
    var strokes: [[Point]] = []
    var empty: Bool { pins.isEmpty && strokes.isEmpty }
    var list: String {
        if pins.isEmpty { return strokes.isEmpty ? "See the attached picture." : "See the circled area in the picture." }
        return pins.enumerated().map { i, pin in
            let words = pin.text.split(whereSeparator: { $0.isNewline }).joined(separator: " ")
            return "\(i + 1) (\(pin.point.location)): \(words.nonEmpty ?? "Look here.")"
        }.joined(separator: "\n")
    }

    static func image(_ data: Data, limit: Int = 16384) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let meta = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString:Any],
              let w = meta[kCGImagePropertyPixelWidth] as? Int, let h = meta[kCGImagePropertyPixelHeight] as? Int,
              w > 0, h > 0 else { return nil }
        // Bound decoded memory even for highly compressed uploads.
        let side = min(limit, max(w,h), Int(CGFloat(max(w,h)) * sqrt(32_000_000 / (CGFloat(w) * CGFloat(h)))))
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: side
        ] as CFDictionary)
    }

    static let ink = CGColor(srgbRed: 0.89, green: 0.13, blue: 0.22, alpha: 1)
    func draw(_ c: CGContext, size: CGSize, diameter: CGFloat, numbers: Bool) {
        c.saveGState()
        defer { c.restoreGState() }
        c.setLineCap(.round)
        c.setLineJoin(.round)
        for line in strokes where line.count > 1 {
            let points = line.map { $0.pixel(size) }
            for (color, width) in [(CGColor(gray: 1, alpha: 1), 0.19), (Self.ink, 0.105)] {
                c.setStrokeColor(color)
                c.setLineWidth(diameter * width)
                c.addLines(between: points)
                c.strokePath()
            }
        }
        guard numbers else { return }
        for (i, pin) in pins.enumerated() {
            let p = pin.point.pixel(size)
            let r = diameter/2
            let center = CGPoint(x: max(r,min(size.width-r,p.x)), y: max(r,min(size.height-r,p.y)))
            c.setFillColor(Self.ink)
            c.setStrokeColor(CGColor(gray: 1, alpha: 1))
            c.setLineWidth(diameter * 0.075)
            c.addEllipse(in: CGRect(x: center.x-r, y: center.y-r, width: diameter, height: diameter).insetBy(dx: 1, dy: 1))
            c.drawPath(using: .fillStroke)
            let font = CTFontCreateWithName("HelveticaNeue-Bold" as CFString, diameter * (i >= 99 ? 0.36 : 0.51), nil)
            let line = CTLineCreateWithAttributedString(NSAttributedString(string: String(i+1), attributes: [
                .init(kCTFontAttributeName as String): font, .init(kCTForegroundColorAttributeName as String): CGColor(gray: 1, alpha: 1)]))
            let bounds = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
            c.saveGState()
            c.translateBy(x: center.x, y: center.y)
            c.scaleBy(x: 1, y: -1)
            c.textMatrix = .identity
            c.textPosition = CGPoint(x: -bounds.midX, y: -bounds.midY)
            CTLineDraw(line, c)
            c.restoreGState()
        }
    }

    /// Repaint the marks at every resolution, never shrink a screenshot of the viewer.
    func flatten(_ source: CGImage, bytes: Int = Attachment.maxBytes) -> Attachment? {
        var width = source.width, height = source.height
        while width > 0 && height > 0 {
            let result: Attachment? = autoreleasepool {
                guard let c = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
                let size = CGSize(width: width, height: height)
                c.interpolationQuality = .high
                c.draw(source, in: CGRect(origin: .zero, size: size))
                c.translateBy(x: 0, y: size.height)
                c.scaleBy(x: 1, y: -1)
                draw(c, size: size, diameter: min(size.width, size.height, max(28, max(size.width,size.height)/30)), numbers: true)
                guard let image = c.makeImage() else { return nil }
                for quality in [1.0, 0.94, 0.8] {
                    let data = NSMutableData()
                    let type: UTType = quality == 1 ? .png : .jpeg
                    guard let dst = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else { continue }
                    CGImageDestinationAddImage(dst, image, [kCGImageDestinationLossyCompressionQuality:quality] as CFDictionary)
                    if CGImageDestinationFinalize(dst), data.length <= bytes {
                        return Attachment(name: quality == 1 ? "Notes.png" : "Notes.jpg", data: data as Data)
                    }
                }
                return nil
            }
            if let result { return result }
            if max(width,height) <= 480 { break }
            width = width * 3/4
            height = height * 3/4
        }
        return nil
    }
}

private extension String { var nonEmpty: String? { isEmpty ? nil : self } }

struct PictureDraft {
    let url: URL
    var original: URL { url.appendingPathExtension("image") }
    var file: URL { url.appendingPathExtension("json") }
    static var folder: URL { URL.applicationSupportDirectory.appending(path: "Crew/PictureNotes") }
    init(data: Data, chat: String, folder: URL = Self.folder) {
        let key = SHA256.hash(data: Data(chat.utf8) + data).map { String(format: "%02x", $0) }.joined()
        url = folder.appending(path: key)
    }
    struct Saved: Codable { let chat: String; let notes: PictureNotes }
    func load() -> PictureNotes { (try? JSONDecoder().decode(Saved.self, from: Data(contentsOf: file)))?.notes ?? .init() }
    func save(_ notes: PictureNotes, data: Data, chat: String) throws {
        if notes.empty {
            try? FileManager.default.removeItem(at: file)
            try? FileManager.default.removeItem(at: original)
            return
        }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if !FileManager.default.fileExists(atPath: original.path) { try data.write(to: original, options: .atomic) }
        try JSONEncoder().encode(Saved(chat: chat, notes: notes)).write(to: file, options: .atomic)
    }
    static func recent(_ chat: String) -> [URL] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        return files.filter { url in
            url.pathExtension == "json" && (try? JSONDecoder().decode(Saved.self, from: Data(contentsOf: url)))?.chat == chat
        }.sorted {
            ((try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast) >
            ((try? $1.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast)
        }.map { $0.deletingPathExtension().appendingPathExtension("image") }
    }
}

struct NoteDestination: Identifiable {
    var id: String
    var title: String
    var room = false
    static func choices(_ agents: [Agent], locked: Set<String> = []) -> [Self] {
        agents.filter { a in
            a.canSend && !locked.contains(a.id) && a.openOnMac != true && a.parentId == nil &&
            a.where != "pc" && a.where != "cloud" && a.kind != .antigravity && a.offline != true
        }.map { Self(id: $0.id, title: $0.isChief ? "Alfred" : [$0.project, $0.title.nonEmpty ?? $0.tool].filter { !$0.isEmpty }.joined(separator: " · ")) }
    }
}

extension GatewayClient {
    func notePrompt(_ message: OutgoingMessage) async throws -> String {
        guard !message.files.isEmpty else { return message.text }
        struct Reply: Decodable { let paths: [String] }
        let route = message.new != nil && message.files.contains(where: { !$0.isPicture }) ? "v1/start-files" : "v1/picture-notes"
        let reply: Reply = try await post(route, json: ["attachments": message.files.map {
            ["name": $0.name, "data": $0.data.base64EncodedString()]
        }], timeout: 180)
        let paths = reply.paths.joined(separator: "\n")
        // A room clips long messages for its members. Put the reference first there.
        if message.chat.hasPrefix("room:") {
            let prompt = "Open the marked picture: " + paths + "\n" + message.text
            guard prompt.utf16.count <= 4000 else { throw CrewError(message: "Shorten the notes for this room.") }
            return prompt
        }
        let caption = message.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Look at the attached files." : message.text
        return caption + "\n\nAttached files (open them):\n" + paths
    }
    func noteToAlfred(_ message: OutgoingMessage) async throws {
        struct Body: Encodable { let requestId, text: String; let picture: [String:String] }
        struct Reply: Decodable {}
        guard message.files.count == 1, let file = message.files.first else { throw CrewError(message: "Send one picture to Alfred at a time.") }
        let _: Reply = try await post("v1/chief/media", json: Body(requestId: message.id.uuidString, text: message.text,
            picture: ["name":file.name, "data":file.data.base64EncodedString()]), timeout: 180)
    }
}

extension Attachment {
    var isPicture: Bool { CGImageSourceCreateWithData(data as CFData, nil) != nil }
}

struct PictureShow: Equatable, Identifiable {
    var id = UUID()
    var files: [StepImage]
    var index: Int
    var chat: String
    var local: [Attachment] = []
    var origin = CGRect.zero
    var preview: CGImage?
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id && lhs.index == rhs.index }
    static func local(_ files: [Attachment], index: Int, chat: String) -> Self {
        Self(files: files.map { StepImage(id: $0.id.uuidString, name: $0.name) }, index: index, chat: chat, local: files)
    }
}

struct PictureStrip: View {
    var files: [StepImage]
    var chat: String
    var client: GatewayClient?
    var local: [Attachment] = []
    var height: CGFloat
    var trailing = false
    var gallery: [StepImage] = []
    var open: (PictureShow) -> Void

    var body: some View {
        if !files.isEmpty {
            ViewThatFits(in: .horizontal) {
                row.fixedSize()
                ScrollView(.horizontal) { row }.scrollIndicators(.hidden)
            }.frame(height: height)
            .frame(maxWidth: .infinity, alignment: trailing ? .trailing : .leading)
        }
    }
    private var row: some View {
        HStack(spacing: 6) {
            ForEach(Array(files.enumerated()), id: \.offset) { i, file in
                let all = gallery.contains(file) ? gallery : files
                NoteThumbnail(file: file, height: height, client: client, data: local.indices.contains(i) ? local[i].data : nil) { rect, image in
                    open(PictureShow(files: all, index: gallery.contains(file) ? all.firstIndex(of: file) ?? i : i,
                                     chat: chat, local: local, origin: rect, preview: image))
                }
            }
        }
    }
}

private struct NoteThumbnail: View {
    private static let previews: NSCache<NSString, CGImage> = {
        let cache = NSCache<NSString, CGImage>()
        cache.totalCostLimit = 12 * 1024 * 1024
        return cache
    }()
    let file: StepImage
    let height: CGFloat
    let client: GatewayClient?
    let data: Data?
    let open: (CGRect,CGImage?) -> Void
    @State private var image: CGImage?
    @State private var failed = false
    var body: some View {
        let aspect = CGFloat(file.w ?? 4) / CGFloat(max(1, file.h ?? 3))
        GeometryReader { g in
            Button { open(g.frame(in: .global), image) } label: {
                ZStack {
                    Color.white.opacity(0.075)
                    if let image { Image(decorative: image, scale: 1).resizable().scaledToFill() }
                    else if failed { Image(systemName: "photo").foregroundStyle(.secondary) }
                }.frame(width: g.size.width, height: height).clipShape(RoundedRectangle(cornerRadius: height <= 34 ? 5 : 13))
            }.buttonStyle(.plain).accessibilityLabel("Open picture " + file.name)
        }
        .frame(width: height <= 34 ? 34 : height * max(0.52,min(1.65,aspect)), height: height)
        .task(id: file.id) {
            image = nil
            let key = file.id as NSString
            if let cached = Self.previews.object(forKey: key) { image = cached; failed = false; return }
            var bytes = data
            if bytes == nil { bytes = try? await client?.picture(id: file.id, small: true) }
            let result = bytes.flatMap { PictureNotes.image($0, limit: 240) }
            guard !Task.isCancelled else { return }
            if let result { Self.previews.setObject(result, forKey: key, cost: result.bytesPerRow * result.height) }
            image = result
            failed = result == nil
        }
    }
}

struct NoteDocument: FileDocument {
    static let readableContentTypes: [UTType] = [.jpeg,.png]
    let data: Data
    init(_ data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

struct PictureEditor: View {
    let show: PictureShow
    var client: GatewayClient?
    var choices: [NoteDestination]
    var close: () -> Void
    var submit: (String, String, Attachment, UUID?) -> Void
    var seed: PictureNotes? = nil
    var seedImage: CGImage? = nil
    var seedSelection: UUID? = nil
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var selection: Int?
    private var page: Int { selection ?? show.index }
    @State private var destination = ""
    @State private var image: CGImage?
    @State private var data: Data?
    @State private var draft: PictureDraft?
    @State private var notes = PictureNotes()
    @State private var history: [PictureNotes] = []
    @State private var selected: UUID?
    @State private var stroke: [PictureNotes.Point] = []
    @State private var draw = false
    @State private var zoom: CGFloat = 1
    @State private var pan = CGSize.zero
    @GestureState private var magnification: CGFloat = 1
    @GestureState private var translation = CGSize.zero
    @FocusState private var typing: Bool
    @State private var expanded = false
    @State private var working = false
    @State private var error: String?
    @State private var saveFile: Attachment?
    @State private var saving = false
    @State private var sharing: Image?
    @State private var retry = 0
    private var file: StepImage { show.files[page] }
    private var target: NoteDestination? { choices.first { $0.id == destination } }
    private var animation: Animation { still ? .easeOut(duration: 0.16) : .snappy(duration: 0.28) }

    nonisolated static func size(_ picture: CGSize, in room: CGSize) -> CGSize {
        guard picture.width > 0, picture.height > 0 else { return .zero }
        let scale = min(room.width/picture.width, room.height/picture.height)
        return CGSize(width: picture.width*scale, height: picture.height*scale)
    }
    private var picture: CGImage? { image ?? (page == show.index ? show.preview : nil) }
    private var natural: CGSize {
        CGSize(width: picture?.width ?? file.w ?? 4, height: picture?.height ?? file.h ?? 3)
    }

    #if os(macOS)
    var body: some View {
        GeometryReader { window in
            let panel = PictureViewer.panel(natural, in: window.size)
            ZStack {
                Color.black.opacity(0.22).onTapGesture { dismiss() }.accessibilityHidden(true)
                editor.frame(width: panel.width, height: panel.height)
                    .background(Color(white: 0.105))
                    .clipShape(RoundedRectangle(cornerRadius: 18))
                    .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(.white.opacity(0.12)))
                    .shadow(color: .black.opacity(0.45), radius: 22, y: 8)
            }
        }
    }
    #else
    /// The whole screen on the phone.
    var body: some View {
        editor.background(Color(white: 0.105).ignoresSafeArea())
    }
    #endif

    private var editor: some View {
        VStack(spacing: 0) {
            header
            GeometryReader { g in
                let fit = Self.size(natural, in: g.size).width / max(1,natural.width)
                let factor = fit * min(8,max(1,zoom * magnification))
                let size = CGSize(width: natural.width*factor, height: natural.height*factor)
                let offset = bounded(pan, translation, size, g.size)
                let rect = CGRect(x: (g.size.width-size.width)/2 + offset.width, y: (g.size.height-size.height)/2 + offset.height,
                                  width: size.width, height: size.height)
                ZStack(alignment: .topLeading) {
                    Color.clear.contentShape(Rectangle()).onTapGesture { finish() }
                    canvas(picture, size: rect.size, room: g.size)
                        .frame(width: rect.width, height: rect.height).position(x: rect.midX, y: rect.midY)
                    if let selected, let i = notes.pins.firstIndex(where: { $0.id == selected }) {
                        let p = notes.pins[i].point.pixel(size)
                        editor(i, point: CGPoint(x: rect.minX+p.x, y: rect.minY+p.y), room: g.size)
                    }
                    if image == nil {
                        VStack {
                            if error != nil { Button("Try again") { retry += 1 } }
                            else { Text("Opening picture…") }
                        }.padding(12).background(.ultraThinMaterial, in: Capsule()).position(x: g.size.width/2, y: g.size.height/2)
                    }
                }.clipped()
            }
            if let error { Text(error).font(.callout).foregroundStyle(.orange).padding(6) }
            footer
        }
        .foregroundStyle(Color(white: 0.95)).buttonStyle(.plain)
        .opacity(expanded ? 1 : 0)
        .preferredColorScheme(.dark)
        .disabled(working)
        .onAppear {
            destination = show.chat
            if let seed, let seedImage {
                image = seedImage; notes = seed; selected = seedSelection; expanded = true
            } else { withAnimation(animation) { expanded = true } }
        }
        .task(id: "\(page)-\(retry)") { if seed == nil { await load() } }
        .onChange(of: notes) { persist() }
        .fileExporter(isPresented: $saving, document: saveFile.map { NoteDocument($0.data) },
                      contentType: saveFile?.name.hasSuffix("png") == true ? .png : .jpeg, defaultFilename: "Picture notes") { result in
            if case .failure(let failure) = result { error = failure.localizedDescription }
        }
        .sheet(isPresented: Binding(get: { sharing != nil }, set: { if !$0 { sharing = nil } })) {
            if let sharing {
                VStack(spacing: 16) {
                    sharing.resizable().scaledToFit()
                    ShareLink(item: sharing, preview: SharePreview("Picture notes", image: sharing))
                    Button("Done") { self.sharing = nil }
                }.padding().frame(minWidth: 260, minHeight: 280)
            }
        }
    }

    private var header: some View {
        HStack(spacing: 10) {
            Button { dismiss() } label: { symbol("xmark") }.keyboardShortcut(.cancelAction).accessibilityLabel("Close picture")
            if show.files.count > 1 {
                arrow(-1)
                Text("\(page+1) of \(show.files.count)").monospacedDigit().fixedSize()
                arrow(1)
            }
            #if os(macOS)
            Text(file.name).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).help(file.name)
            #endif
            Spacer(minLength: 0)
            Button {
                finish(); draw.toggle()
            } label: { symbol("pencil.tip").background(draw ? Color(PictureNotes.ink) : .clear, in: Circle()) }
                .accessibilityLabel(draw ? "Stop drawing" : "Draw a circle")
            Button {
                finish()
                if let previous = history.popLast() { notes = previous }
            } label: { symbol("arrow.uturn.backward") }.disabled(history.isEmpty).opacity(history.isEmpty ? 0.35 : 1).accessibilityLabel("Undo")
            Menu {
                Button("Share", systemImage: "square.and.arrow.up") {
                    export { if let cg = PictureNotes.image($0.data) { sharing = Image(decorative: cg, scale: 1) } }
                }
                Button("Save", systemImage: "square.and.arrow.down") { export { saveFile = $0; saving = true } }
                Button("Copy", systemImage: "doc.on.doc") { export(copy) }
                if !notes.empty {
                    Button("Clear notes", role: .destructive) { remember(); finish(); notes = .init() }
                }
            } label: { symbol("ellipsis") }.menuStyle(.borderlessButton).fixedSize().disabled(image == nil).accessibilityLabel("Share, save or copy")
        }.font(.system(size: 15, weight: .medium)).padding(.horizontal, 12).padding(.vertical, 8).opacity(expanded ? 1 : 0)
    }
    private func symbol(_ name: String) -> some View {
        Image(systemName: name).frame(width: 36,height: 36).contentShape(Rectangle())
    }
    private func arrow(_ by: Int) -> some View {
        Button { move(by) } label: { symbol(by < 0 ? "chevron.left" : "chevron.right") }
            .keyboardShortcut(by < 0 ? .leftArrow : .rightArrow, modifiers: []).accessibilityLabel(by < 0 ? "Previous picture" : "Next picture")
    }
    private var footer: some View {
        VStack(spacing: 10) {
            if selected == nil {
                Text(draw ? "Draw on the picture" : notes.empty ? "Tap to add a note" : "\(notes.pins.count) notes · Tap a number to edit")
                    .font(.callout).foregroundStyle(.secondary)
            }
            HStack(spacing: 12) {
                Menu {
                    ForEach(choices.filter { !$0.room }) { choice in Button(choice.title) { destination = choice.id } }
                    if choices.contains(where: \.room) {
                        Section("Rooms") {
                            ForEach(choices.filter(\.room)) { choice in Button(choice.title) { destination = choice.id } }
                        }
                    }
                } label: {
                    HStack { Text(target?.title ?? "Send to").lineLimit(1); Image(systemName: "chevron.down").font(.caption) }
                }.menuStyle(.borderlessButton)
                Spacer(minLength: 0)
                if let target {
                    Button(working ? "Preparing…" : "Send") { send(target.id) }.keyboardShortcut(.return, modifiers: .command).modifier(NotePill())
                } else {
                    Button("Copy") { export(copy) }
                    #if os(macOS)
                    Button("New chat with this") { send("new") }.modifier(NotePill())
                    #endif
                }
            }.font(.system(size: 15, weight: .medium)).frame(maxWidth: 640).disabled(image == nil)
        }.padding(.horizontal, 16).padding(.vertical, 14).opacity(expanded ? 1 : 0)
    }

    private func canvas(_ picture: CGImage?, size: CGSize, room: CGSize) -> some View {
        ZStack(alignment: .topLeading) {
            if let picture { Image(decorative: picture, scale: 1).resizable() }
            else { Color.white.opacity(0.045) }
            Canvas { context, bounds in
                var visible = notes
                if stroke.count > 1 { visible.strokes.append(stroke) }
                context.withCGContext { visible.draw($0, size: bounds, diameter: 31, numbers: false) }
            }
            .contentShape(Rectangle())
            .gesture(SpatialTapGesture(count: 2).exclusively(before: SpatialTapGesture()).onEnded { gesture in
                switch gesture {
                case .first(let tap):
                    finish()
                    if zoom > 1 { zoom = 1; pan = .zero }
                    else {
                        zoom = 2.5
                        pan = CGSize(width: (size.width/2-tap.location.x)*zoom, height: (size.height/2-tap.location.y)*zoom)
                    }
                case .second(let tap):
                    add(tap.location, size)
                }
            })
            .gesture(drag(size, room))
            .simultaneousGesture(MagnifyGesture().updating($magnification) { v, state, _ in state = v.magnification }
                .onEnded { v in
                    zoom = min(8,max(1,zoom*v.magnification))
                    if zoom == 1 { pan = .zero }
                })
            .accessibilityElement().accessibilityLabel("Picture. Add note at center").accessibilityAddTraits(.isButton)
            .accessibilityAction { add(CGPoint(x: size.width/2,y: size.height/2), size) }
            ForEach(Array(notes.pins.enumerated()), id: \.element.id) { i, pin in
                let pos = pin.point.pixel(size)
                Text(String(i+1)).font(.system(size: 15,weight: .bold)).foregroundStyle(.white)
                    .frame(width: 30,height: 30).background(Color(PictureNotes.ink), in: Circle())
                    .overlay(Circle().strokeBorder(.white,lineWidth: 2)).shadow(color: .black.opacity(0.26), radius: 3,y: 1)
                    .frame(width: 42,height: 42).contentShape(Circle())
                    .onTapGesture { select(pin.id) }
                    .gesture(DragGesture(minimumDistance: 3,coordinateSpace: .named(show.id)).onChanged { v in
                        guard notes.pins.indices.contains(i) else { return }
                        if moving == nil { remember(); moving = pin.id }
                        notes.pins[i].point = .init(v.location, in: size)
                    }.onEnded { _ in moving = nil; persist() })
                    .accessibilityLabel("Note \(i+1), \(pin.point.location), \(pin.text)").accessibilityAddTraits(.isButton)
                    .accessibilityAction { select(pin.id) }
                    .position(x: pos.x, y: pos.y)
            }
        }.coordinateSpace(name: show.id).allowsHitTesting(image != nil)
    }
    @State private var moving: UUID?
    private func drag(_ size: CGSize, _ room: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 3, coordinateSpace: draw ? .named(show.id) : .global)
            .updating($translation) { v, state, _ in if !draw && zoom > 1 { state = v.translation } }
            .onChanged { v in
                guard draw else { return }
                if stroke.isEmpty { stroke.append(.init(v.startLocation, in: size)) }
                stroke.append(.init(v.location, in: size))
            }
            .onEnded { v in
                if draw {
                    if stroke.count > 1 { remember(); notes.strokes.append(stroke) }
                    stroke = []; draw = false
                } else if zoom > 1 { pan = bounded(pan, v.translation, size, room) }
                else if v.translation.height > 72 && v.translation.height > abs(v.translation.width) { dismiss() }
                else if abs(v.translation.width) > max(48,abs(v.translation.height)) { move(v.translation.width < 0 ? 1 : -1) }
            }
    }
    private func bounded(_ a: CGSize, _ b: CGSize, _ size: CGSize, _ room: CGSize) -> CGSize {
        let x = max(0,(size.width-room.width)/2), y = max(0,(size.height-room.height)/2)
        return CGSize(width: min(x,max(-x,a.width+b.width)),height: min(y,max(-y,a.height+b.height)))
    }

    private func editor(_ i: Int, point: CGPoint, room: CGSize) -> some View {
        let width = min(304,max(140,room.width-16))
        let x = min(room.width-width/2-8,max(width/2+8,point.x+width/2+22))
        let y = min(room.height-40,max(40,point.y > room.height-96 ? point.y-66 : point.y+66))
        let id = notes.pins[i].id
        return HStack(spacing: 8) {
            TextField("Note \(i+1)",text: Binding(get: { notes.pins.first { $0.id == id }?.text ?? "" }, set: { text in
                if let index = notes.pins.firstIndex(where: { $0.id == id }) { notes.pins[index].text = text }
            }), axis: .vertical)
            .lineLimit(1...3).textFieldStyle(.plain).focused($typing).onSubmit { finish() }
            Button { remember(); finish(); notes.pins.removeAll { $0.id == id } } label: { symbol("trash") }.accessibilityLabel("Delete note")
            Button { finish() } label: { symbol("checkmark") }.accessibilityLabel("Done")
        }.font(.system(size: 16)).padding(.leading,14).padding(6).frame(width: width)
        .background(Color(white: 0.15),in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(.white.opacity(0.15)))
        .shadow(color: .black.opacity(0.35),radius: 12,y: 4).position(x:x,y:y)
        .id(id).onAppear { if seed == nil { typing = true } }
    }
    private func add(_ p: CGPoint, _ size: CGSize) {
        remember()
        let pin = PictureNotes.Pin(point: .init(p, in: size))
        notes.pins.append(pin)
        draw = false; selected = pin.id; typing = true
    }
    private func remember() {
        if history.last != notes { history.append(notes) }
        if history.count > 40 { history.removeFirst() }
    }
    private func select(_ id: UUID) {
        if selected != id && history.last != notes { remember() }
        draw = false; selected = id; typing = true
    }
    private func finish() { typing = false; selected = nil }
    private func persist() {
        guard let draft, let data, moving == nil else { return }
        do { try draft.save(notes, data: data, chat: show.chat) }
        catch { self.error = "Couldn’t save this draft." }
    }
    private func move(_ by: Int) {
        guard show.files.count > 1 else { return }
        persist(); finish()
        draft = nil; image = nil; notes = .init(); history = []; stroke = []; draw = false
        zoom = 1; pan = .zero
        selection = (page+by+show.files.count) % show.files.count
    }
    private func dismiss() {
        guard !working else { return }
        persist(); finish()
        withAnimation(animation) { expanded = false } completion: { close() }
    }
    private func load() async {
        error = nil
        do {
            let bytes: Data
            if show.local.indices.contains(page) { bytes = show.local[page].data }
            else if let client { bytes = try await client.picture(id: file.id, small: false) }
            else { throw CrewError(message: "Not connected.") }
            let chat = show.chat
            let (source, record) = await Task.detached { (PictureNotes.image(bytes), PictureDraft(data: bytes, chat: chat)) }.value
            try Task.checkCancellation()
            guard let source else { throw CrewError(message: "Can’t read this picture.") }
            data = bytes; draft = record; notes = record.load(); image = source
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
    private func send(_ id: String) {
        if id.hasPrefix("room:") && notes.list.utf16.count > 3600 {
            error = "Shorten the room notes to 3,600 characters."
            return
        }
        guard notes.list.utf16.count <= 8000 else { error = "Shorten the notes to 8,000 characters."; return }
        export { file in
            submit(id, notes.list, file, show.local.indices.contains(page) ? show.local[page].id : nil)
            if id != "new", let draft, let data { try? draft.save(.init(), data: data, chat: show.chat) }
            close()
        }
    }
    private func export(_ action: @escaping (Attachment) -> Void) {
        guard let image, !working else { return }
        working = true
        let marks = notes
        Task {
            let file = await Task.detached(priority: .userInitiated) { marks.flatten(image) }.value
            working = false
            if let file { action(file) } else { error = "Couldn’t prepare this picture." }
        }
    }
    private func copy(_ file: Attachment) {
        #if os(macOS)
        let board = NSPasteboard.general
        board.clearContents()
        board.setData(file.data, forType: file.name.hasSuffix("png") ? .png : .init("public.jpeg"))
        board.setString(notes.list, forType: .string)
        #else
        UIPasteboard.general.items = [[file.name.hasSuffix("png") ? "public.png" : "public.jpeg": file.data, "public.utf8-plain-text": notes.list]]
        #endif
    }
}

private struct NotePill: ViewModifier {
    func body(content: Content) -> some View {
        content.fixedSize().foregroundStyle(.black).padding(.horizontal,20).frame(height: 40).background(Color(white: 0.94),in: Capsule())
    }
}
#endif
