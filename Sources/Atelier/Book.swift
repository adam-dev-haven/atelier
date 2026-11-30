import Foundation

/// A book is a folder of Markdown chapters. Atelier keeps its own memory
/// (world, characters, dials, branches) in `.atelier/state.json` beside them.
/// Before a chapter is first overwritten in a session, the original is copied
/// to `.atelier/backups/`, so nothing you wrote can be lost to a save.
final class Book {
    let root: URL
    private var backedUp = Set<String>()
    private let fm = FileManager.default

    init(root: URL) { self.root = root }

    var stateDir: URL { root.appendingPathComponent(".atelier", isDirectory: true) }
    var stateFile: URL { stateDir.appendingPathComponent("state.json") }

    struct Chapter: Codable { let file: String; let text: String; let created: Double }

    func chapters() throws -> [Chapter] {
        let files = try fm.contentsOfDirectory(at: root, includingPropertiesForKeys: [.creationDateKey], options: [.skipsHiddenFiles])
            .filter { $0.pathExtension.lowercased() == "md" }
        return try files.map { url in
            let created = (try? url.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
            return Chapter(file: url.lastPathComponent, text: try String(contentsOf: url, encoding: .utf8), created: created.timeIntervalSince1970)
        }.sorted { $0.created < $1.created }
    }

    func state() -> String? { try? String(contentsOf: stateFile, encoding: .utf8) }

    func saveState(_ json: String) throws {
        try fm.createDirectory(at: stateDir, withIntermediateDirectories: true)
        try json.write(to: stateFile, atomically: true, encoding: .utf8)
    }

    /// The story digest, kept as a plain file beside the state so it can be read outside the app too.
    func saveDigest(_ text: String) throws {
        try fm.createDirectory(at: stateDir, withIntermediateDirectories: true)
        try text.write(to: stateDir.appendingPathComponent("digest.md"), atomically: true, encoding: .utf8)
    }

    func saveChapter(file: String, text: String) throws {
        let url = try chapterURL(file)
        if fm.fileExists(atPath: url.path), !backedUp.contains(file) {
            let dir = stateDir.appendingPathComponent("backups", isDirectory: true)
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            let stamp = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "-")
            try fm.copyItem(at: url, to: dir.appendingPathComponent("\(url.deletingPathExtension().lastPathComponent) \(stamp).md"))
            backedUp.insert(file)
        }
        try text.write(to: url, atomically: true, encoding: .utf8)
    }

    /// Only a plain `name.md` directly inside the book folder. Never a path out of it.
    func chapterURL(_ file: String) throws -> URL {
        guard file.hasSuffix(".md"), !file.contains("/"), !file.hasPrefix(".") else {
            throw NSError(domain: "Atelier", code: 1, userInfo: [NSLocalizedDescriptionKey: "Not a chapter file name: \(file)"])
        }
        return root.appendingPathComponent(file)
    }
}
