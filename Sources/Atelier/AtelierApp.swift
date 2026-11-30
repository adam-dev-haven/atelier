import SwiftUI
import WebKit

@main
struct AtelierMain {
    static func main() {
        if CommandLine.arguments.contains("--selftest") { exit(SelfTest.run() ? 0 : 1) }
        if let i = CommandLine.arguments.firstIndex(of: "--iconset"), i + 1 < CommandLine.arguments.count {
            exit(Icon.writeIconset(to: CommandLine.arguments[i + 1]) ? 0 : 1)
        }
        AtelierApp.main()
    }
}

struct AtelierApp: App {
    var body: some Scene {
        WindowGroup("Atelier") {
            WebHost()
                .frame(minWidth: 1100, minHeight: 700)
                .background(Color.black)
                .ignoresSafeArea()
        }
        .windowStyle(.hiddenTitleBar)
        .commands {
            CommandGroup(replacing: .newItem) {}
            CommandGroup(replacing: .appSettings) {
                Button("Settings…") { NotificationCenter.default.post(name: Bridge.openSettings, object: nil) }.keyboardShortcut(",")
                Button("Claude Key…") { KeyPrompt.run() }
            }
        }
    }
}

/// The web folder: inside the bundle when built, beside the sources when run with `swift run`.
func webRoot() -> URL {
    if let bundled = Bundle.main.resourceURL?.appendingPathComponent("web"),
       FileManager.default.fileExists(atPath: bundled.appendingPathComponent("index.html").path) { return bundled }
    return URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("web")
}

struct WebHost: NSViewRepresentable {
    @MainActor final class Coordinator { let bridge = Bridge() }
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(WebFiles(root: webRoot()), forURLScheme: "atelier")
        config.userContentController.addScriptMessageHandler(context.coordinator.bridge, contentWorld: .page, name: "atelier")
        let view = WKWebView(frame: .zero, configuration: config)
        view.setValue(false, forKey: "drawsBackground")
        view.isInspectable = true
        context.coordinator.bridge.webView = view
        view.load(URLRequest(url: URL(string: "atelier://app/index.html")!))
        return view
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {}
}

