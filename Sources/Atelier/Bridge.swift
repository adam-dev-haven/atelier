import AppKit
import UniformTypeIdentifiers
import WebKit

/// Everything the interface asks of the Mac goes through here: the book's files,
/// the Keychain status, and model calls. The key itself never crosses into JS.
@MainActor
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    static let openSettings = Notification.Name("AtelierOpenSettings")
    weak var webView: WKWebView?
    private var book: Book?
    private var tasks: [String: Task<Void, Never>] = [:]

    override init() {
        super.init()
        Home.ensure()
        NotificationCenter.default.addObserver(forName: KeyPrompt.changed, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { _ = self?.webView?.evaluateJavaScript("window.atelierKeyChanged && window.atelierKeyChanged()") }
        }
        NotificationCenter.default.addObserver(forName: Bridge.openSettings, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { _ = self?.webView?.evaluateJavaScript("window.atelierOpenSettings && window.atelierOpenSettings()") }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let action = body["action"] as? String else {
            return replyHandler(nil, "bad message")
        }
        let p = body["payload"] as? [String: Any] ?? [:]
        do {
            switch action {
            case "keyStatus":
                // Off the main thread: after a rebuild macOS asks once before the app may read its Keychain
                // item, and that prompt must not freeze the window before it has drawn.
                DispatchQueue.global(qos: .userInitiated).async {
                    let key = Keychain.read()
                    let status: [String: Any] = ["hasKey": key != nil, "fingerprint": Keychain.fingerprint(key) as Any, "model": Model.modelName, "liveModel": Model.liveModelName]
                    DispatchQueue.main.async { replyHandler(status, nil) }
                }
            case "openSettings":
                replyHandler(true, nil)
                DispatchQueue.main.async { KeyPrompt.run() }
            case "prefs":
                // goals, AI mode, page and timer settings: the same for every book
                replyHandler(UserDefaults.standard.string(forKey: "prefs"), nil)
            case "savePrefs":
                UserDefaults.standard.set(p["json"] as? String ?? "{}", forKey: "prefs")
                replyHandler(true, nil)
            case "lastBook":
                guard let path = UserDefaults.standard.string(forKey: "lastBook"),
                      FileManager.default.fileExists(atPath: path) else { return replyHandler(nil, nil) }
                replyHandler(try load(URL(fileURLWithPath: path)), nil)
            case "openBook":
                let panel = NSOpenPanel()
                panel.canChooseDirectories = true
                panel.canChooseFiles = false
                panel.prompt = "Open book"
                panel.message = "Choose the folder that holds the book's chapters (.md), or make a new folder for a new book."
                panel.canCreateDirectories = true
                panel.directoryURL = Home.ensure()
                guard panel.runModal() == .OK, let url = panel.url else { return replyHandler(nil, nil) }
                replyHandler(try load(url), nil)
            case "loadBook":
                let path = p["path"] as? String ?? ""
                guard Shelf.paths().contains(path), FileManager.default.fileExists(atPath: path) else {
                    return replyHandler(nil, "That book's folder is gone or was moved.")
                }
                replyHandler(try load(URL(fileURLWithPath: path)), nil)
            case "shelf":
                replyHandler(Shelf.summaries(current: book?.root.path), nil)
            case "removeFromShelf":
                Shelf.remove(p["path"] as? String ?? "")
                replyHandler(true, nil)
            case "saveChapter":
                try requireBook().saveChapter(file: p["file"] as? String ?? "", text: p["text"] as? String ?? "")
                replyHandler(true, nil)
            case "saveDigest":
                try requireBook().saveDigest(p["text"] as? String ?? "")
                replyHandler(true, nil)
            case "saveState":
                try requireBook().saveState(p["json"] as? String ?? "{}")
                replyHandler(true, nil)
            case "importFile":
                // read-only: the chosen file is only read; the converted book is made by `newBook`
                let panel = NSOpenPanel()
                panel.allowedContentTypes = Home.importTypes.compactMap { UTType(filenameExtension: $0) }
                panel.prompt = "Import"
                panel.message = "Choose a PDF, Word, Final Draft or text file. Atelier makes a new book from it in Documents/Atelier and leaves the file as it is."
                guard panel.runModal() == .OK, let url = panel.url else { return replyHandler(nil, nil) }
                replyHandler(try Home.extract(url), nil)
            case "newBook":
                let chapters = (p["chapters"] as? [[String: Any]] ?? []).map { (file: $0["file"] as? String ?? "", text: $0["text"] as? String ?? "") }
                guard !chapters.isEmpty else { return replyHandler(nil, "Nothing to put in the new book.") }
                let dir = try Home.newBook(name: p["name"] as? String ?? "Imported", chapters: chapters, state: p["state"] as? String)
                replyHandler(try load(dir), nil)
            case "exportFile":
                let name = p["name"] as? String ?? "Export", ext = p["ext"] as? String ?? "txt"
                let panel = NSSavePanel()
                panel.nameFieldStringValue = "\(name).\(ext)"
                panel.directoryURL = Home.ensure()
                if let type = UTType(filenameExtension: ext) { panel.allowedContentTypes = [type] }
                panel.canCreateDirectories = true
                guard panel.runModal() == .OK, let url = panel.url else { return replyHandler(nil, nil) }
                if let pages = p["pages"] as? [[String: Any]] { try Home.drawPDF(pages, to: url, title: name) }
                else if let b64 = p["base64"] as? String, let data = Data(base64Encoded: b64) { try data.write(to: url, options: .atomic) }
                else { try (p["text"] as? String ?? "").write(to: url, atomically: true, encoding: .utf8) }
                replyHandler(url.path, nil)
            case "generate":
                generate(p)
                replyHandler(true, nil)
            case "cancel":
                if let id = p["id"] as? String { tasks.removeValue(forKey: id)?.cancel() }
                replyHandler(true, nil)
            default:
                replyHandler(nil, "unknown action \(action)")
            }
        } catch {
            replyHandler(nil, error.localizedDescription)
        }
    }

    private func requireBook() throws -> Book {
        guard let book else { throw NSError(domain: "Atelier", code: 2, userInfo: [NSLocalizedDescriptionKey: "No book open"]) }
        return book
    }

    private func load(_ url: URL) throws -> [String: Any] {
        let book = Book(root: url)
        let chapters = try book.chapters()
        self.book = book
        UserDefaults.standard.set(url.path, forKey: "lastBook")
        Shelf.add(url.path)
        return [
            "name": url.lastPathComponent,
            "path": url.path,
            "chapters": chapters.map { ["file": $0.file, "text": $0.text] },
            "state": book.state() as Any,
        ]
    }

    /// Streams into `window.atelierStream(id, chunk)` and ends with `window.atelierStream(id, null, error?)`.
    private func generate(_ p: [String: Any]) {
        guard let id = p["id"] as? String else { return }
        let blocks = (p["blocks"] as? [[String: Any]] ?? []).map { Model.Block(text: $0["text"] as? String ?? "", cache: $0["cache"] as? Bool ?? false) }
        let request = Model.Request(
            system: p["system"] as? String ?? "",
            blocks: blocks.isEmpty ? [Model.Block(text: p["user"] as? String ?? "", cache: false)] : blocks,
            maxTokens: p["maxTokens"] as? Int ?? 16000,
            tier: Model.Tier(rawValue: p["tier"] as? String ?? "") ?? .write)
        tasks[id] = Task { [weak self] in
            var failure: String?
            do {
                try await Model.stream(request) { chunk in
                    Task { @MainActor in self?.send(id, chunk: chunk, error: nil, done: false) }
                }
            } catch is CancellationError {
            } catch let e as URLError where e.code == .cancelled {
            } catch {
                failure = error.localizedDescription
            }
            await MainActor.run {
                self?.send(id, chunk: nil, error: failure, done: true)
                self?.tasks[id] = nil
            }
        }
    }

    private func send(_ id: String, chunk: String?, error: String?, done: Bool) {
        let args: [Any] = [id, chunk as Any, error as Any]
        guard let data = try? JSONSerialization.data(withJSONObject: args.map { $0 is String ? $0 : NSNull() }),
              let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.atelierStream && window.atelierStream(...\(json))")
    }
}

/// Serves the interface from `atelier://app/…` so ES modules load without a server.
final class WebFiles: NSObject, WKURLSchemeHandler {
    let root: URL
    init(root: URL) { self.root = root }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let path = task.request.url?.path ?? "/"
        let url = root.appendingPathComponent(path == "/" ? "index.html" : String(path.dropFirst())).standardizedFileURL
        guard url.path.hasPrefix(root.standardizedFileURL.path), let data = try? Data(contentsOf: url) else {
            task.didFailWithError(URLError(.fileDoesNotExist)); return
        }
        let types = ["html": "text/html", "js": "text/javascript", "css": "text/css", "svg": "image/svg+xml", "png": "image/png"]
        let mime = types[url.pathExtension] ?? "application/octet-stream"
        task.didReceive(HTTPURLResponse(url: task.request.url!, statusCode: 200, httpVersion: nil,
                                        headerFields: ["Content-Type": "\(mime); charset=utf-8", "Cache-Control": "no-store"])!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
