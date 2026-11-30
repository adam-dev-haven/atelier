import Foundation

/// The books Atelier knows about: folder paths, most recently opened first.
/// Removing a book from the shelf forgets the path; it never touches the folder.
enum Shelf {
    static let key = "shelf"

    static func paths() -> [String] { UserDefaults.standard.stringArray(forKey: key) ?? [] }

    static func add(_ path: String) {
        UserDefaults.standard.set([path] + paths().filter { $0 != path }, forKey: key)
    }

    static func remove(_ path: String) {
        UserDefaults.standard.set(paths().filter { $0 != path }, forKey: key)
        if UserDefaults.standard.string(forKey: "lastBook") == path { UserDefaults.standard.removeObject(forKey: "lastBook") }
    }

    /// What the shelf shows for each book: name, chapters, words, last change. A missing folder is listed as missing.
    static func summaries(current: String?) -> [[String: Any]] {
        paths().map { path in
            let url = URL(fileURLWithPath: path)
            guard let chapters = try? Book(root: url).chapters() else {
                return ["path": path, "name": url.lastPathComponent, "missing": true]
            }
            let words = chapters.reduce(0) { $0 + $1.text.split(whereSeparator: { $0.isWhitespace }).count }
            let modified = chapters.compactMap {
                try? url.appendingPathComponent($0.file).resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
            }.max()
            return ["path": path, "name": url.lastPathComponent, "chapters": chapters.count, "words": words,
                    "modified": (modified ?? .distantPast).timeIntervalSince1970 * 1000, "current": path == current,
                    "state": Book(root: url).state() ?? ""] // the welcome screen reads stats and what Atelier has learned
        }
    }
}
