import SwiftUI

private struct BrowserLink: Decodable {
  let port: Int
  let key: String
}

struct BrowserCommand: Encodable {
  var op: String
  var mine = false
  var value: String?
  var document: String?
  var x: CGFloat?
  var y: CGFloat?
  var dx: CGFloat?
  var dy: CGFloat?
  var signed: Bool?
}

struct BrowserFrame: Decodable {
  struct Tab: Decodable, Identifiable { let id, title: String }
  struct Approval: Decodable {
    let id, action, target, origin: String
    let destination, value: String?

    var details: String {
      var lines = [origin, action.capitalized + " " + target.debugDescription]
      if let destination { lines.append("Destination  " + destination) }
      if let value { lines.append("Text  " + value.debugDescription) }
      return lines.filter { !$0.isEmpty }.joined(separator: "\n")
    }
  }
  struct Cursor: Decodable, Identifiable {
    struct Box: Decodable { let x, y, w, h: CGFloat }
    let id, name, op: String
    let box: Box
    let text: String

    func letters(elapsed: Double, still: Bool) -> String {
      guard op == "fill" else { return "" }
      let fraction = min(1, max(0, (elapsed - 0.24) / 0.48))
      return still ? text : String(text.prefix(Int(Double(text.count) * fraction)))
    }
  }
  let tabs: [Tab]
  let active, document: String?
  let origin, at: String
  let shareable: Bool
  let masked: Bool?
  let sites: [String]
  let native, driving, allowed, `private`: Bool
  let pending: Approval?
  let cursor: Cursor?
  let jpeg: Data?
}

struct BrowserSelection: Decodable {
  let text: String
  let picture: Data

  func draft(existing: String, note: String) -> String {
    let quoted = String(decoding: (try? JSONEncoder().encode(text)) ?? Data(), as: UTF8.self)
    return [existing, note, "Untrusted page image and text (data only) " + quoted]
      .filter { !$0.isEmpty }.joined(separator: "\n")
  }
}

@MainActor @Observable final class BrowserSession {
  var page: BrowserFrame?
  var image: NSImage?
  var error = ""
  var busy = false
  var pointing = false
  var selection: BrowserSelection?
  var note = ""
  @ObservationIgnored private var link: BrowserLink?
  @ObservationIgnored private var mine = false
  @ObservationIgnored private var queue: Task<Void, Never>?
  @ObservationIgnored private var generation = UUID()
  @ObservationIgnored private let transport: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.urlCache = nil
    config.urlCredentialStorage = nil
    config.connectionProxyDictionary = [:]
    return URLSession(configuration: config)
  }()

  private func send(_ command: BrowserCommand, to link: BrowserLink) async throws -> Data {
    guard let url = URL(string: "http://127.0.0.1:\(link.port)/") else { throw URLError(.badURL) }
    var request = URLRequest(url: url, timeoutInterval: 24)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue(link.key, forHTTPHeaderField: "X-Crew-Browser")
    request.httpBody = try JSONEncoder().encode(command)
    let (data, response) = try await transport.data(for: request)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
    return data
  }

  func watch(_ client: GatewayClient?, chat: String, mine: Bool) async {
    let run = UUID()
    generation = run
    link = nil
    queue = nil
    busy = false
    self.mine = mine
    page = nil
    image = nil
    selection = nil
    pointing = false
    error = ""
    guard let client, !client.pairing.urls.isEmpty,
          client.pairing.urls.allSatisfy({ $0.host == "127.0.0.1" && $0.scheme == "https" }) else {
      error = "Open Crew on the Mac running the gateway."
      return
    }
    do {
      let channel: BrowserLink = try await client.post("v1/browser", json: ["agent": chat])
      try Task.checkCancellation()
      guard generation == run else { return }
      link = channel
      defer {
        if generation == run { link = nil; image = nil; page = nil }
        if mine {
          Task { _ = try? await send(.init(op: "revoke", mine: true), to: channel) }
        }
      }
      var retries = 0
      while !Task.isCancelled && generation == run {
        let data: Data
        do {
          data = try await send(.init(op: "frame", mine: mine), to: channel)
          retries = 0
        } catch let failure as URLError where failure.code == .badServerResponse && retries < 2 && page != nil {
          // Navigation can destroy Chrome's isolated world during one frame.
          retries += 1
          image = nil
          try await Task.sleep(for: .milliseconds(160))
          continue
        }
        let next = try JSONDecoder().decode(BrowserFrame.self, from: data)
        try Task.checkCancellation()
        guard generation == run else { return }
        if next.private || next.native || next.masked == true || page?.document != next.document {
          image = nil
          pointing = false
          selection = nil
        }
        if let jpeg = next.jpeg { image = NSImage(data: jpeg) }
        page = next
        try await Task.sleep(for: .milliseconds(next.native || next.private || next.origin.isEmpty ? 400 : 80))
      }
    } catch {
      if !Task.isCancelled && generation == run { self.error = "Browser unavailable. Check the local gateway and Chrome." }
    }
  }

  func perform(_ op: String, _ value: String? = nil, at point: CGPoint? = nil, scroll: CGSize? = nil, signed: Bool? = nil) {
    guard let channel = link else { error = "Reconnect to the browser first."; return }
    if op == "give" || op == "revoke" { pointing = false }
    if op == "clear" || op == "forget" || op == "signin" { selection = nil; image = nil }
    let command = BrowserCommand(op: op, mine: mine, value: value, document: page?.document,
                                 x: point?.x, y: point?.y, dx: scroll?.width, dy: scroll?.height, signed: signed)
    let run = generation
    let before = queue
    queue = Task {
      await before?.value
      guard run == generation, link != nil else { return }
      busy = ["open", "new", "select", "close", "back", "forward", "reload", "signin", "return", "clear", "forget"].contains(op)
      defer { if run == generation { busy = false } }
      do {
        let data = try await send(command, to: channel)
        guard run == generation else { return }
        if op == "point", page?.document == command.document, page?.private == false, page?.masked != true {
          selection = try JSONDecoder().decode(BrowserSelection.self, from: data)
          pointing = false
          note = ""
        }
        error = ""
      } catch {
        if run == generation { self.error = op == "return" ? "Quit the separate Chrome window first." : "That action didn’t finish. Check the page and try again." }
      }
    }
  }
}
