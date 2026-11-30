import AppKit
import PDFKit
import UniformTypeIdentifiers

/// `~/Documents/Atelier/`: where imported and transformed books are made. Imports only read the
/// source file; the new book is a fresh folder here and the original is never touched.
enum Home {
    static var url: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("Atelier", isDirectory: true)
    }

    @discardableResult
    static func ensure() -> URL {
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    /// A clean folder name, made unique: "Draft", "Draft 2", …
    static func freeFolder(_ name: String, in parent: URL) -> URL {
        var base = name.components(separatedBy: CharacterSet(charactersIn: "/:\\\n\r\t")).joined(separator: " ")
            .trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: ".")))
        if base.isEmpty { base = "Imported" }
        var url = parent.appendingPathComponent(base, isDirectory: true), n = 2
        while FileManager.default.fileExists(atPath: url.path) { url = parent.appendingPathComponent("\(base) \(n)", isDirectory: true); n += 1 }
        return url
    }

    /// Writes a new book folder. Chapters keep their order through creation dates, which is how a book sorts.
    static func newBook(name: String, chapters: [(file: String, text: String)], state: String?, in parent: URL = ensure()) throws -> URL {
        let dir = freeFolder(name, in: parent)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let book = Book(root: dir)
        let start = Date()
        for (i, c) in chapters.enumerated() {
            let url = try book.chapterURL(c.file)
            try c.text.write(to: url, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.creationDate: start.addingTimeInterval(Double(i))], ofItemAtPath: url.path)
        }
        if let state { try book.saveState(state) }
        return dir
    }

    static let importTypes = ["pdf", "docx", "fdx", "txt", "fountain", "md", "markdown", "text"]

    /// What the interface needs to convert a file: positioned lines for PDF and Word, typed paragraphs for Final Draft, text otherwise.
    static func extract(_ url: URL) throws -> [String: Any] {
        let name = url.deletingPathExtension().lastPathComponent
        let ext = url.pathExtension.lowercased()
        switch ext {
        case "pdf":
            guard let doc = PDFDocument(url: url) else { throw failure("Couldn't read that PDF.") }
            if doc.isLocked { throw failure("That PDF is locked with a password.") }
            return ["kind": "pdf", "name": name, "pages": (0..<doc.pageCount).compactMap { doc.page(at: $0).map(lines) }]
        case "docx":
            let text = try NSAttributedString(url: url, options: [.documentType: NSAttributedString.DocumentType.officeOpenXML], documentAttributes: nil)
            var paras: [[String: Any]] = []
            let s = text.string as NSString
            s.enumerateSubstrings(in: NSRange(location: 0, length: s.length), options: .byParagraphs) { sub, range, _, _ in
                guard let sub, !sub.trimmingCharacters(in: .whitespaces).isEmpty else { return }
                let font = text.attribute(.font, at: range.location, effectiveRange: nil) as? NSFont
                let style = text.attribute(.paragraphStyle, at: range.location, effectiveRange: nil) as? NSParagraphStyle
                paras.append(["text": sub, "size": font?.pointSize ?? 12, "x": style?.headIndent ?? 0])
            }
            return ["kind": "docx", "name": name, "paras": paras]
        case "fdx":
            let xml = try XMLDocument(contentsOf: url)
            let paras = try xml.nodes(forXPath: "/FinalDraft/Content/Paragraph").compactMap { node -> [String: Any]? in
                guard let el = node as? XMLElement else { return nil }
                let text = (el.elements(forName: "Text").map { $0.stringValue ?? "" }).joined()
                return ["type": el.attribute(forName: "Type")?.stringValue ?? "Action", "text": text]
            }
            return ["kind": "fdx", "name": name, "paras": paras]
        default:
            var enc = String.Encoding.utf8
            let text = try (try? String(contentsOf: url, usedEncoding: &enc)) ?? String(contentsOf: url, encoding: .isoLatin1)
            return ["kind": "text", "name": name, "ext": ext == "markdown" ? "md" : ext, "text": text]
        }
    }

    /// One PDF page as lines in reading order: x and y in points from the top left, size, text.
    /// Each text line of the page gets its own selection for its position (PDFKit's line splitter merges lines in some PDFs).
    static func lines(_ page: PDFPage) -> [[String: Any]] {
        let box = page.bounds(for: .mediaBox)
        let s = (page.string ?? "") as NSString
        var out: [(x: Double, y: Double, size: Double, text: String)] = []
        s.enumerateSubstrings(in: NSRange(location: 0, length: s.length), options: .byLines) { sub, range, _, _ in
            guard let sub, !sub.trimmingCharacters(in: .whitespaces).isEmpty, let sel = page.selection(for: range) else { return }
            let r = sel.bounds(for: page)
            let font = sel.attributedString.flatMap { $0.length > 0 ? $0.attribute(.font, at: 0, effectiveRange: nil) as? NSFont : nil }
            out.append((Double(r.minX - box.minX), Double(box.maxY - r.maxY), Double(font?.pointSize ?? r.height), sub.trimmingCharacters(in: .whitespaces)))
        }
        return out.sorted { abs($0.y - $1.y) < 2 ? $0.x < $1.x : $0.y < $1.y }.map { ["x": $0.x, "y": $0.y, "size": $0.size, "text": $0.text] }
    }

    /// Draws pages laid out by the interface (Courier 12: a column is 7.2 pt, a row 12 pt) as a PDF.
    static func drawPDF(_ pages: [[String: Any]], to url: URL, title: String) throws {
        var first = CGRect(x: 0, y: 0, width: 612, height: 792)
        guard let ctx = CGContext(url as CFURL, mediaBox: &first, [kCGPDFContextTitle: title, kCGPDFContextCreator: "Atelier"] as CFDictionary) else {
            throw failure("Couldn't create the PDF.")
        }
        let font = CTFontCreateWithName("Courier" as CFString, 12, nil)
        for page in pages {
            let size = page["size"] as? [String: Any] ?? [:]
            var box = CGRect(x: 0, y: 0, width: num(size["w"], 85) * 7.2, height: num(size["h"], 66) * 12)
            ctx.beginPDFPage([kCGPDFContextMediaBox: Data(bytes: &box, count: MemoryLayout<CGRect>.size)] as CFDictionary)
            for l in page["lines"] as? [[String: Any]] ?? [] {
                let text = l["text"] as? String ?? ""
                let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: CGColor.black]))
                ctx.textPosition = CGPoint(x: num(l["col"]) * 7.2, y: box.height - num(l["row"]) * 12 - 9)
                CTLineDraw(line, ctx)
            }
            ctx.endPDFPage()
        }
        ctx.closePDF()
    }

    /// JSON numbers arrive as NSNumber; Swift callers pass Int or Double.
    static func num(_ v: Any?, _ fallback: Double = 0) -> Double { (v as? NSNumber)?.doubleValue ?? fallback }

    static func failure(_ s: String) -> NSError { NSError(domain: "Atelier", code: 3, userInfo: [NSLocalizedDescriptionKey: s]) }
}
