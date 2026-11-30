import AppKit

/// A native dialog for the Anthropic key and the Claude model. It opens from the key button and from ⌘,.
/// The model menu fills from the API with exactly the models that key can use.
/// The key goes from this field straight to the Keychain; the web view only hears that it changed.
@MainActor
final class KeyPrompt: NSObject, NSTextFieldDelegate {
    static let changed = Notification.Name("AtelierKeyChanged")
    private static var open: KeyPrompt?

    static func run() {
        guard open == nil else { return }
        let prompt = KeyPrompt()
        open = prompt
        prompt.show()
        open = nil
    }

    private let keyField = NSSecureTextField(frame: NSRect(x: 0, y: 112, width: 340, height: 24))
    private let modelLabel = NSTextField(labelWithString: "Writing model (takes, cards, reading)")
    private let modelMenu = NSPopUpButton(frame: NSRect(x: 0, y: 70, width: 340, height: 26), pullsDown: false)
    private let liveLabel = NSTextField(labelWithString: "Live model (the next sentence, as you write: pick a fast one)")
    private let liveMenu = NSPopUpButton(frame: NSRect(x: 0, y: 24, width: 340, height: 26), pullsDown: false)
    private let status = NSTextField(labelWithString: "")
    /// The typed key Anthropic last accepted. Save stores only that key.
    private var verified: String?

    /// Why a typed key must not be stored, or nil when it may be. An empty field keeps the saved key.
    nonisolated static func refusal(for key: String, verified: String?) -> String? {
        if key.isEmpty { return nil }
        if !key.hasPrefix("sk-ant-") { return "That isn't an Anthropic API key: they start with sk-ant-. Copy it again from console.anthropic.com → API keys." }
        if key != verified { return "Anthropic hasn't accepted this key yet. Wait for the model list to fill, or check that the whole key was copied." }
        return nil
    }

    private func show() {
        let alert = NSAlert()
        alert.messageText = "Claude API key"
        let current = Keychain.fingerprint(Keychain.read())
        alert.informativeText = (current.map { "Saved now: \($0). Paste a new key to replace it." } ?? "Paste your Anthropic API key (console.anthropic.com → API keys).")
            + "\nKept in your macOS Keychain. The writing interface never sees it."

        keyField.placeholderString = "sk-ant-…"
        keyField.delegate = self
        status.frame = NSRect(x: 0, y: 0, width: 340, height: 18)
        status.font = .systemFont(ofSize: 11)
        status.textColor = .secondaryLabelColor
        modelLabel.frame = NSRect(x: 0, y: 94, width: 340, height: 16)
        liveLabel.frame = NSRect(x: 0, y: 50, width: 340, height: 16)
        [modelLabel, liveLabel].forEach { $0.font = .systemFont(ofSize: 11); $0.textColor = .secondaryLabelColor }
        let box = NSView(frame: NSRect(x: 0, y: 0, width: 340, height: 138))
        [keyField, modelLabel, modelMenu, liveLabel, liveMenu, status].forEach(box.addSubview)
        alert.accessoryView = box
        alert.window.initialFirstResponder = keyField

        setMenu(modelMenu, [Model.Info(id: Model.modelName, name: Model.modelName)], selected: Model.modelName)
        setMenu(liveMenu, [Model.Info(id: Model.liveModelName, name: Model.liveModelName)], selected: Model.liveModelName)
        if let saved = Keychain.read() { loadModels(saved) } else { status.stringValue = "Models appear once a key is pasted." }

        alert.addButton(withTitle: "Save")
        alert.addButton(withTitle: "Cancel")
        if current != nil { alert.addButton(withTitle: "Remove key") }

        let answer = alert.runModal()
        generation += 1
        switch answer {
        case .alertFirstButtonReturn:
            let key = keyField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if let problem = Self.refusal(for: key, verified: verified) {
                let no = NSAlert()
                no.messageText = "Nothing was saved."
                no.informativeText = problem
                no.runModal()
                return show()
            }
            if !key.isEmpty, !Keychain.save(key) {
                let fail = NSAlert()
                fail.messageText = "Could not save the key to the Keychain."
                fail.runModal()
            }
            if let id = modelMenu.selectedItem?.representedObject as? String { UserDefaults.standard.set(id, forKey: "model") }
            if let id = liveMenu.selectedItem?.representedObject as? String { UserDefaults.standard.set(id, forKey: "liveModel") }
        case .alertThirdButtonReturn:
            Keychain.delete()
        default:
            return
        }
        NotificationCenter.default.post(name: Self.changed, object: nil)
    }

    func controlTextDidChange(_ obj: Notification) {
        let key = keyField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if key.count > 20 { loadModels(key) }
    }

    private var generation = 0

    private func loadModels(_ key: String) {
        generation += 1
        let gen = generation
        status.stringValue = "Asking Anthropic which models this key can use…"
        Model.list(key: key) { result in
            // The alert runs its own modal run loop, where async/await never resumes on the main
            // actor. A block scheduled in the common modes does run there, so the answer arrives.
            CFRunLoopPerformBlock(CFRunLoopGetMain(), CFRunLoopMode.commonModes.rawValue) {
                MainActor.assumeIsolated { [weak self] in self?.show(result, gen, key) }
            }
            CFRunLoopWakeUp(CFRunLoopGetMain())
        }
    }

    private func show(_ result: Result<[Model.Info], Error>, _ gen: Int, _ key: String) {
        guard gen == generation else { return } // a newer key was pasted since
        switch result {
        case .success(let models) where models.isEmpty:
            status.stringValue = "This key lists no Claude models."
        case .success(let models):
            let want = models.contains { $0.id == Model.modelName } ? Model.modelName
                : (models.first { $0.id == Model.defaultModel } ?? models[0]).id
            setMenu(modelMenu, models, selected: want)
            let live = models.contains { $0.id == Model.liveModelName } ? Model.liveModelName
                : (models.first { $0.id == Model.defaultLiveModel } ?? models.first { $0.id.contains("haiku") } ?? models[0]).id
            setMenu(liveMenu, models, selected: live)
            verified = key
            status.stringValue = "\(models.count) models available to this key."
        case .failure(let error):
            status.stringValue = "Key not accepted: \(error.localizedDescription)"
        }
    }

    private func setMenu(_ menu: NSPopUpButton, _ models: [Model.Info], selected: String) {
        menu.removeAllItems()
        for m in models {
            let item = NSMenuItem(title: m.name == m.id ? m.id : "\(m.name)  —  \(m.id)", action: nil, keyEquivalent: "")
            item.representedObject = m.id
            menu.menu?.addItem(item)
            if m.id == selected { menu.select(item) }
        }
    }
}
