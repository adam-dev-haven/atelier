import Foundation
import PDFKit

/// `Atelier --selftest`: the parts that can lose words or leak out of the book folder.
enum SelfTest {
    static func run() -> Bool {
        var failed = 0, passed = 0
        func check(_ ok: Bool, _ name: String) { if ok { passed += 1 } else { failed += 1; print("FAIL \(name)") } }

        check(Model.event(#"data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Rain"}}"#) == .text("Rain"), "sse text")
        check(Model.event(#"data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hm"}}"#) == .none, "sse skips thinking")
        check(Model.event("event: ping") == .none, "sse event line")
        check(Model.event(#"data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#) == .error("Overloaded"), "sse error")
        check(Model.parseModels(Data(#"{"data":[{"id":"claude-opus-5-5","display_name":"Claude Opus 5.5"},{"id":"other"}]}"#.utf8)) == [Model.Info(id: "claude-opus-5-5", name: "Claude Opus 5.5")], "models list")
        check(Model.errorMessage(#"{"type":"error","error":{"message":"invalid x-api-key"}}"#) == "invalid x-api-key", "api error message")

        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("atelier-selftest-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try "one".write(to: dir.appendingPathComponent("A.md"), atomically: true, encoding: .utf8)
            let book = Book(root: dir)
            check((try? book.chapterURL("../escape.md")) == nil, "rejects path escape")
            check((try? book.chapterURL(".atelier.md")) == nil, "rejects hidden file")
            check((try? book.chapterURL("notes.txt")) == nil, "rejects non-markdown")
            try book.saveChapter(file: "A.md", text: "two")
            try book.saveChapter(file: "A.md", text: "three")
            let backups = try FileManager.default.contentsOfDirectory(atPath: book.stateDir.appendingPathComponent("backups").path)
            check(backups.count == 1, "one backup per session")
            let backup = try String(contentsOf: book.stateDir.appendingPathComponent("backups/\(backups[0])"), encoding: .utf8)
            check(backup == "one", "backup holds the original")
            check(try book.chapters().first?.text == "three", "chapter saved")
            try book.saveState(#"{"v":1}"#)
            check(book.state() == #"{"v":1}"#, "state round trip")
            check(try book.chapters().count == 1, "state dir is not a chapter")
        } catch {
            failed += 1; print("FAIL book: \(error)")
        }
        do {
            let b = Model.body(Model.Request(system: "s", blocks: [.init(text: "book", cache: true), .init(text: "tail", cache: false)], maxTokens: 80, tier: .live))
            let content = ((b["messages"] as? [[String: Any]])?.first?["content"] as? [[String: Any]]) ?? []
            check(content.first?["cache_control"] != nil && content.last?["cache_control"] == nil, "cache mark only on the stable block")
            check(b["temperature"] == nil, "no temperature")
        }
        check((Model.liveParams("claude-haiku-5-5")["thinking"] as? [String: String])?["type"] == "disabled", "haiku live: thinking off")
        check((Model.liveParams("claude-sonnet-5-5")["thinking"] as? [String: String])?["type"] == "between_tools", "sonnet 5.5 live: between_tools")
        check(Model.liveParams("claude-opus-5-5")["thinking"] == nil, "opus live: no thinking field")
        check(Model.liveParams("claude-haiku-4-5").isEmpty, "older model: nothing extra")
        check(KeyPrompt.refusal(for: "~/Documents/Book", verified: nil) != nil, "refuses a path as key")
        check(KeyPrompt.refusal(for: "sk-ant-abc", verified: nil) != nil, "refuses an unverified key")
        check(KeyPrompt.refusal(for: "sk-ant-abc", verified: "sk-ant-abc") == nil, "accepts a verified key")
        check(KeyPrompt.refusal(for: "", verified: nil) == nil, "empty keeps the saved key")
        do {
            // a new book in the home folder: unique folder, chapters in order, state kept, and an import never writes to its source
            let parent = dir.appendingPathComponent("home")
            let a = try Home.newBook(name: "Draft: one", chapters: [("B.md", "b"), ("A.md", "a")], state: #"{"v":2}"#, in: parent)
            let b = try Home.newBook(name: "Draft: one", chapters: [("A.md", "a")], state: nil, in: parent)
            check(a.lastPathComponent == "Draft  one" || a.lastPathComponent == "Draft one", "home: clean folder name")
            check(b.lastPathComponent == a.lastPathComponent + " 2", "home: never reuses a folder")
            check(try Book(root: a).chapters().map(\.file) == ["B.md", "A.md"], "home: chapter order kept")
            check(Book(root: a).state() == #"{"v":2}"#, "home: state written")
            check((try? Home.newBook(name: "x", chapters: [("../out.md", "x")], state: nil, in: parent)) == nil, "home: rejects a path out of the book")

            let fdx = dir.appendingPathComponent("s.fdx")
            let src = #"<?xml version="1.0"?><FinalDraft><Content><Paragraph Type="Scene Heading"><Text>INT. A - DAY</Text></Paragraph><Paragraph Type="Dialogue"><Text>Hi </Text><Text>there.</Text></Paragraph></Content><TitlePage><Content><Paragraph><Text>T</Text></Paragraph></Content></TitlePage></FinalDraft>"#
            try src.write(to: fdx, atomically: true, encoding: .utf8)
            let before = try FileManager.default.attributesOfItem(atPath: fdx.path)[.modificationDate] as? Date
            let raw = try Home.extract(fdx)
            let paras = raw["paras"] as? [[String: Any]] ?? []
            check(paras.count == 2 && paras[1]["text"] as? String == "Hi there." && paras[0]["type"] as? String == "Scene Heading", "fdx read, title page skipped")
            check(try String(contentsOf: fdx, encoding: .utf8) == src && (try FileManager.default.attributesOfItem(atPath: fdx.path)[.modificationDate] as? Date) == before, "import leaves the source untouched")

            // a PDF drawn from laid-out pages reads back with the same text and columns
            let pdf = dir.appendingPathComponent("s.pdf")
            let pages: [[String: Any]] = [["size": ["w": 85, "h": 66], "lines": [["col": 15, "row": 6, "text": "INT. KITCHEN - NIGHT"], ["col": 37, "row": 8, "text": "CLARA"], ["col": 25, "row": 9, "text": "You kept it."]]],
                                          ["size": ["w": 83, "h": 70], "lines": [["col": 10, "row": 6, "text": "Page two."]]]]
            try Home.drawPDF(pages, to: pdf, title: "t")
            let back = try Home.extract(pdf)["pages"] as? [[[String: Any]]] ?? []
            let l = back.first ?? []
            check(back.count == 2 && l.map { $0["text"] as? String ?? "" } == ["INT. KITCHEN - NIGHT", "CLARA", "You kept it."], "pdf round trip: text and order")
            check(l.count == 3 && abs((l[1]["x"] as? Double ?? 0) - 37 * 7.2) < 3 && abs((l[2]["x"] as? Double ?? 0) - 25 * 7.2) < 3, "pdf round trip: columns")
            check(PDFDocument(url: pdf)?.page(at: 1)?.bounds(for: .mediaBox).width ?? 0 > 595, "pdf: page sizes per page")
        } catch {
            failed += 1; print("FAIL home: \(error)")
        }
        print("selftest: \(passed) passed, \(failed) failed")
        return failed == 0
    }
}
