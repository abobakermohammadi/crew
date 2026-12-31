import SwiftUI
import WebKit
import ApplicationServices

enum WebAddress {
  static func parse(_ text:String) -> URL? {
    let value = text.trimmingCharacters(in:.whitespacesAndNewlines)
    guard !value.isEmpty, let url = URL(string:value.contains("://") ? value : "https://"+value),
      ["https","http"].contains(url.scheme?.lowercased() ?? ""), url.host?.isEmpty == false,
      url.user == nil, url.password == nil else { return nil }
    return url
  }
}

struct BrowserPanel: View {
  @Environment(Desk.self) var d
  @State var address = ""
  @State var page: URL?
  @State var failure = ""
  var body: some View {
    VStack(alignment:.leading,spacing:12) {
      HStack {
        TextField("Website address",text:$address).textFieldStyle(.plain).onSubmit { go() }
        Button { go() } label: { Image(systemName:"arrow.right.circle.fill") }.help("Open website")
      }.padding(11).card(12)
      Button { chrome() } label: { Label("Open in my Chrome",systemImage:"rectangle.split.2x1") }.chip()
      if !failure.isEmpty { Text(failure).foregroundStyle(Theme.orange) }
      if let page {
        WebSurface(url:page, error:$failure).id(page).clipShape(RoundedRectangle(cornerRadius:12))
      } else {
        Spacer()
        VStack(spacing:12) {
          Image(systemName:"globe").font(.largeTitle)
          Text("Private preview starts signed out.").font(.headline)
          Text("Site data disappears when this preview closes.").foregroundStyle(.secondary).multilineTextAlignment(.center)
        }.frame(maxWidth:.infinity)
        Spacer()
      }
    }
  }
  func go() {
    guard let url = WebAddress.parse(address) else { failure = "Enter an HTTP or HTTPS address."; return }
    failure = ""
    page = url
  }
  func chrome() {
    guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier:"com.google.Chrome"),
          let window = NSApp.keyWindow, let screen = window.screen else { failure = "Chrome or the Crew window is unavailable."; return }
    let url = WebAddress.parse(address)
    guard address.isEmpty || url != nil else { failure = "Check the website address."; return }
    let config = NSWorkspace.OpenConfiguration()
    let area = screen.visibleFrame
    let split = max(680, area.width/2)
    Task { @MainActor in
      do {
        let chrome: NSRunningApplication
        if let url {
          chrome = try await NSWorkspace.shared.open([url],withApplicationAt:app,configuration:config)
        } else {
          chrome = try await NSWorkspace.shared.openApplication(at:app,configuration:config)
        }
        try await Task.sleep(for:.milliseconds(550))
        guard AXIsProcessTrusted(), area.width-split >= 500, !window.styleMask.contains(.fullScreen) else {
          failure = "Chrome opened. For tiling, allow Crew in Privacy & Security → Accessibility and use a wide, windowed desktop."
          return
        }
        let target = AXUIElementCreateApplication(chrome.processIdentifier)
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(target,kAXFocusedWindowAttribute as CFString,&value) == .success, let value else {
          failure = "Chrome opened. Its window couldn’t be tiled."; return
        }
        let win = value as! AXUIElement
        var origin = CGPoint(x:area.minX+split,y:(NSScreen.screens.first?.frame.maxY ?? area.maxY)-area.maxY)
        var size = CGSize(width:area.width-split,height:area.height)
        guard let pos = AXValueCreate(.cgPoint,&origin), let dim = AXValueCreate(.cgSize,&size),
          AXUIElementSetAttributeValue(win,kAXSizeAttribute as CFString,dim) == .success,
          AXUIElementSetAttributeValue(win,kAXPositionAttribute as CFString,pos) == .success else {
          failure = "Chrome couldn’t resize this window."; return
        }
        window.setFrame(NSRect(x:area.minX,y:area.minY,width:split,height:area.height),display:true)
        failure = ""
      } catch { failure = error.localizedDescription }
    }
  }
}

struct WebSurface: NSViewRepresentable {
  var url:URL?
  var html:String?
  @Binding var error:String
  func makeCoordinator() -> Navigation { Navigation(isolated:html != nil,error:$error) }
  func makeNSView(context:Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.defaultWebpagePreferences.allowsContentJavaScript = html == nil
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    let web = WKWebView(frame:.zero,configuration:config)
    web.navigationDelegate = context.coordinator
    if let html {
      web.allowsLinkPreview = false
      let rules = #"[{"trigger":{"url-filter":".*"},"action":{"type":"block"}}]"#
      WKContentRuleListStore.default().compileContentRuleList(forIdentifier:"CrewOffline",encodedContentRuleList:rules) { [weak web] list,_ in
        guard let web else { return }
        guard let list else { error = "Offline preview unavailable."; return }
        web.configuration.userContentController.add(list)
        let policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'"
        web.loadHTMLString("<meta http-equiv=\"Content-Security-Policy\" content=\""+policy+"\"><meta name=\"referrer\" content=\"no-referrer\">"+html,baseURL:nil)
      }
    } else if let url { web.load(URLRequest(url:url)) }
    return web
  }
  func updateNSView(_ web: WKWebView,context:Context) {}
  static func dismantleNSView(_ web:WKWebView,coordinator:Navigation) { web.stopLoading(); web.navigationDelegate = nil }

  final class Navigation:NSObject,WKNavigationDelegate {
    let isolated:Bool
    var error: Binding<String>
    private var initial = true
    init(isolated:Bool,error:Binding<String>) { self.isolated = isolated; self.error = error }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,decisionHandler: @escaping (WKNavigationActionPolicy)->Void) {
      let url = action.request.url
      let allow = isolated ? initial && action.targetFrame?.isMainFrame == true && url?.absoluteString == "about:blank" :
        ["http","https"].contains(url?.scheme ?? "")
      initial = false
      decisionHandler(allow ? .allow : .cancel)
    }
    func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError failure:Error) {
      if (failure as NSError).code != NSURLErrorCancelled { error.wrappedValue = failure.localizedDescription }
    }
  }
}
