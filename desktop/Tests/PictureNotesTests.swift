import XCTest
import SwiftUI
@testable import Crew

final class PictureNotesTests: XCTestCase {
  private let size = CGSize(width: 560, height: 400)
  private func point(_ x: Double, _ y: Double) -> PictureNotes.Point {
    .init(CGPoint(x: x, y: y), in: size)
  }
  private var example: PictureNotes {
    let circle = (0...80).map { i in
      let a = Double(i) * 0.082 - 1.2
      return point(418+41*cos(a), 55+29*sin(a)+3*cos(a))
    }
    return PictureNotes(pins: [.init(point: point(349, 220), text: "Move Stop next to the field"),
                               .init(point: point(498, 104), text: "Show the running time here")], strokes: [circle])
  }
  func testCoordinatesOrderingAndMove() {
    var marks = example
    XCTAssertEqual(marks.list,"1 (center): Move Stop next to the field\n2 (top right): Show the running time here")
    marks.pins.removeFirst()
    marks.pins[0].point = point(-5,700)
    XCTAssertEqual(marks.list,"1 (bottom left): Show the running time here")
    XCTAssertEqual(marks.pins[0].point.pixel(CGSize(width: 800,height: 500)),CGPoint(x: 0,y: 500))
  }
  func testDraftRoundTripAndClear() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let data = Data([123,34,51])
    let example = self.example // every reading makes new marks
    let draft = PictureDraft(data: data, chat: "A",folder: folder)
    try draft.save(example,data: data,chat: "A")
    XCTAssertEqual(PictureDraft(data: data, chat: "A",folder: folder).load(),example)
    XCTAssertTrue(PictureDraft(data: data, chat: "B",folder: folder).load().empty)
    XCTAssertEqual(try Data(contentsOf: draft.original),data)
    try draft.save(.init(),data: data,chat: "A")
    XCTAssertTrue(draft.load().empty)
    XCTAssertFalse(FileManager.default.fileExists(atPath: draft.original.path))
  }

  func testExportPixelsAndLimit() throws {
    let canvas = try XCTUnwrap(CGContext(data:nil,width:560,height:400,bitsPerComponent:8,bytesPerRow:0,
        space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue))
    let source = try XCTUnwrap(canvas.makeImage())
    let file = try XCTUnwrap(example.flatten(source))
    let result = try XCTUnwrap(PictureNotes.image(file.data))
    XCTAssertEqual(result.width,560)
    XCTAssertEqual(result.height,400)
    func alpha(_ x: Int,_ y: Int,_ image: CGImage) throws -> UInt8 {
      let pixel = try XCTUnwrap(image.cropping(to: CGRect(x:x,y:y,width:1,height:1)))
      let sample = try XCTUnwrap(CGContext(data:nil,width:1,height:1,bitsPerComponent:8,bytesPerRow:4,
        space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue))
      sample.draw(pixel,in:CGRect(x:0,y:0,width:1,height:1))
      return sample.data!.assumingMemoryBound(to:UInt8.self)[3]
    }
    XCTAssertEqual(try alpha(498,104,result),255)
    XCTAssertEqual(try alpha(459,58,result),255)
    XCTAssertEqual(try alpha(498,296,result),0)
    XCTAssertEqual(try alpha(498,104,source),0)
    XCTAssertNil(example.flatten(source, bytes: 32))
  }

  @MainActor func testRenderViewer() throws {
    let samples = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "Screenshots")
    let requested = ProcessInfo.processInfo.environment["CREW_NOTE_RENDERS"]
    let dir = requested.map { URL(fileURLWithPath: $0) } ?? samples
    let fixture = samples.appending(path: "health.png")
    guard FileManager.default.fileExists(atPath: fixture.path) else { throw XCTSkip("Health demo screenshot is not available.") }
    if requested == nil && ["picture-notes.png", "picture-note-edit.png"].allSatisfy({ FileManager.default.fileExists(atPath: dir.appending(path:$0).path) }) { return }
    try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
    let image = try XCTUnwrap(PictureNotes.image(Data(contentsOf: fixture)))
    _ = NSApplication.shared
    let marks = example
    for editing in [false,true] {
      let size = NSSize(width: 1280,height: 900)
      let show = PictureShow(files: [.init(id:"one",name:"Health.png"),.init(id:"two",name:"Today.png")],index:0,chat:"sample")
      let editor = PictureEditor(show:show, client:nil,choices:[.init(id:"sample",title:"Fieldnotes · Offline reading")],
                                 close:{},submit:{_,_,_,_ in},seed:marks,seedImage:image,seedSelection:editing ? marks.pins[1].id : nil)
      let view = NSHostingView(rootView:editor.frame(width:size.width,height:size.height))
      let window = NSWindow(contentRect:NSRect(origin:NSPoint(x:-20000,y:-20000),size:size),styleMask:.borderless,backing:.buffered,defer:false)
      window.appearance = NSAppearance(named:.darkAqua)
      window.contentView = view
      window.orderFrontRegardless()
      defer { window.orderOut(nil) }
      RunLoop.current.run(until:Date().addingTimeInterval(0.4))
      let rep = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in:view.bounds))
      view.cacheDisplay(in:view.bounds,to:rep)
      let bytes = try XCTUnwrap(rep.representation(using:.png,properties:[:]))
      try bytes.write(to:dir.appending(path:editing ? "picture-note-edit.png" : "picture-notes.png"))
    }
  }
}
