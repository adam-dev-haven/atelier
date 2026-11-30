import Foundation

/// Claude, through the Anthropic Messages API (raw HTTP; there is no official Swift SDK).
enum Model {
    static let base = URL(string: "https://api.anthropic.com/v1/")!
    static let apiVersion = "2026-10-21"
    static let defaultModel = "claude-opus-5-5"

    static let defaultLiveModel = "claude-haiku-5-5"

    static var modelName: String { saved("model") ?? defaultModel }
    /// The fast model behind Follow me.
    static var liveModelName: String { saved("liveModel") ?? defaultLiveModel }

    private static func saved(_ key: String) -> String? {
        let v = UserDefaults.standard.string(forKey: key)?.trimmingCharacters(in: .whitespaces) ?? ""
        return v.isEmpty ? nil : v
    }

    /// A prompt piece; `cache` marks the end of a stable prefix (prompt caching).
    struct Block { var text: String; var cache: Bool }

    enum Tier: String { case write, live }

    struct Request {
        var system: String
        var blocks: [Block]
        var maxTokens: Int
        var tier: Tier = .write
    }

    /// Settings that make the live tier quick: reasoning off where the model allows it, low effort otherwise.
    /// Older models get nothing extra, since they reject these fields.
    static func liveParams(_ model: String) -> [String: Any] {
        let low: [String: Any] = ["output_config": ["effort": "low"]]
        if model.hasPrefix("claude-haiku-5") { return low.merging(["thinking": ["type": "disabled"]]) { a, _ in a } }
        if model.hasPrefix("claude-sonnet-5-5") { return low.merging(["thinking": ["type": "between_tools"]]) { a, _ in a } }
        if model.hasPrefix("claude-opus-5") || model.hasPrefix("claude-fable-5") || model.hasPrefix("claude-sonnet-5") { return low }
        return [:]
    }

    static func body(_ r: Request) -> [String: Any] {
        let model = r.tier == .live ? liveModelName : modelName
        var content: [[String: Any]] = r.blocks.map { b in
            var c: [String: Any] = ["type": "text", "text": b.text]
            if b.cache { c["cache_control"] = ["type": "ephemeral"] }
            return c
        }
        if content.isEmpty { content = [["type": "text", "text": "Continue."]] }
        var body: [String: Any] = [
            "model": model,
            "max_tokens": r.maxTokens,
            "stream": true,
            "system": [["type": "text", "text": r.system, "cache_control": ["type": "ephemeral"]]],
            "messages": [["role": "user", "content": content]],
        ]
        if r.tier == .live { body.merge(liveParams(model)) { _, new in new } }
        return body
    }

    struct Info: Equatable { let id: String; let name: String }

    enum Failure: LocalizedError {
        case noKey, http(Int, String)
        var errorDescription: String? {
            switch self {
            case .noKey: return "No API key yet. Click the key button (or press ⌘,) and paste your Anthropic key."
            case .http(401, _): return "The saved API key was rejected. Click the key button (top right) and paste your Anthropic key again."
            case .http(let code, let body): return "Claude answered \(code): \(Model.errorMessage(body))"
            }
        }
    }

    static func errorMessage(_ body: String) -> String {
        if let json = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any],
           let err = json["error"] as? [String: Any], let msg = err["message"] as? String { return msg }
        return String(body.prefix(300))
    }

    private static func request(_ path: String, key: String) -> URLRequest {
        var req = URLRequest(url: base.appendingPathComponent(path))
        req.setValue(key, forHTTPHeaderField: "x-api-key")
        req.setValue(apiVersion, forHTTPHeaderField: "anthropic-version")
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        return req
    }

    /// The Claude models this key can use, newest first.
    static func listRequest(key: String) -> URLRequest {
        var req = request("models", key: key)
        req.url = URL(string: base.appendingPathComponent("models").absoluteString + "?limit=100")
        req.timeoutInterval = 15
        return req
    }

    /// The model list call, as a plain completion handler (the key dialog is modal, so it can't wait on async/await).
    static func list(key: String, done: @escaping @Sendable (Result<[Info], Error>) -> Void) {
        URLSession.shared.dataTask(with: listRequest(key: key)) { data, response, error in
            if let error { return done(.failure(error)) }
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard code == 200, let data else { return done(.failure(Failure.http(code, String(decoding: data ?? Data(), as: UTF8.self)))) }
            done(.success(parseModels(data)))
        }.resume()
    }

    static func parseModels(_ data: Data) -> [Info] {
        let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        return (json?["data"] as? [[String: Any]] ?? []).compactMap { m in
            guard let id = m["id"] as? String, id.hasPrefix("claude") else { return nil }
            return Info(id: id, name: m["display_name"] as? String ?? id)
        }
    }

    static func stream(_ r: Request, onChunk: @escaping (String) -> Void) async throws {
        guard let key = Keychain.read() else { throw Failure.noKey }
        var req = request("messages", key: key)
        req.httpMethod = "POST"
        req.httpBody = try JSONSerialization.data(withJSONObject: body(r))

        let (bytes, response) = try await URLSession.shared.bytes(for: req)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        if code != 200 {
            var text = ""
            for try await line in bytes.lines { text += line; if text.count > 4000 { break } }
            throw Failure.http(code, text)
        }
        for try await line in bytes.lines {
            try Task.checkCancellation()
            switch event(line) {
            case .text(let t): onChunk(t)
            case .error(let msg): throw Failure.http(code, msg)
            case .none: break
            }
        }
    }

    enum Event: Equatable { case text(String), error(String), none }

    /// One SSE `data:` line → the visible text it carries (thinking deltas are skipped), or a stream error.
    static func event(_ line: String) -> Event {
        guard line.hasPrefix("data:"),
              let json = try? JSONSerialization.jsonObject(with: Data(line.dropFirst(5).trimmingCharacters(in: .whitespaces).utf8)) as? [String: Any]
        else { return .none }
        if json["type"] as? String == "error" {
            return .error((json["error"] as? [String: Any])?["message"] as? String ?? "stream error")
        }
        guard json["type"] as? String == "content_block_delta",
              let delta = json["delta"] as? [String: Any], delta["type"] as? String == "text_delta",
              let text = delta["text"] as? String, !text.isEmpty
        else { return .none }
        return .text(text)
    }
}
