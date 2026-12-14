// 0.82.1 (feedback from the iPhone app): what the page asks of the app (client/iosApp.ts) — the accounts on this
// iPhone, each signed in on its own (like the Android app's profiles, Accounts.java), and whether a call plays
// through the speaker or the earpiece.
import AVFoundation
import UIKit
import WebKit

@MainActor
enum Accounts {
    static let slots = 10
    private static let defaults = UserDefaults.standard

    struct Entry: Codable {
        let slot: Int
        let name: String
        let username: String
    }

    /// The account in use; 0 (the app's first data store) until another is chosen.
    static var active: Int { defaults.integer(forKey: "accounts.active") }

    static var list: [Entry] {
        guard let data = defaults.data(forKey: "accounts.list") else { return [] }
        return (try? JSONDecoder().decode([Entry].self, from: data)) ?? []
    }

    private static func save(_ list: [Entry]) {
        defaults.set(try? JSONEncoder().encode(list), forKey: "accounts.list")
    }

    static func known(_ slot: Int) -> Bool { list.contains { $0.slot == slot } }

    /// Slot 0 keeps the store the app always had, so whoever was signed in before stays signed in.
    static func store(for slot: Int) -> WKWebsiteDataStore {
        slot == 0 ? .default() : WKWebsiteDataStore(forIdentifier: identifier(slot))
    }

    private static func identifier(_ slot: Int) -> UUID {
        let key = "accounts.store.\(slot)"
        if let text = defaults.string(forKey: key), let id = UUID(uuidString: text) { return id }
        let id = UUID()
        defaults.set(id.uuidString, forKey: key)
        return id
    }

    /// {accounts: [{url, slot, name, username}], active: {url, slot}} — the PC app's shape.
    static func page(server: String) -> [String: Any] {
        [
            "accounts": list.map { entry -> [String: Any] in
                ["url": server, "slot": entry.slot, "name": entry.name, "username": entry.username]
            },
            "active": ["url": server, "slot": active] as [String: Any],
        ]
    }

    /// The account signed in on the store in use, first in the list.
    static func remember(name: String, username: String) {
        guard !name.isEmpty else { return }
        let entry = Entry(slot: active, name: String(name.prefix(80)), username: String(username.prefix(40)))
        save([entry] + list.filter { $0.slot != active })
    }

    /// A store nobody uses, for a new account; nil when all ten are taken.
    static func free() -> Int? { (0..<slots).first { $0 != active && !known($0) } }

    static func use(_ slot: Int) { defaults.set(slot, forKey: "accounts.active") }

    /// Takes an account off the iPhone: its cookies and storage deleted, then out of the list — in that order, so a
    /// store that couldn't be emptied is never handed to a new account still signed in.
    static func forget(_ slot: Int, done: @escaping (Bool) -> Void) {
        let drop = {
            save(list.filter { $0.slot != slot })
            done(true)
        }
        if slot == 0 {
            WKWebsiteDataStore.default().removeData(
                ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(),
                modifiedSince: .distantPast,
                completionHandler: drop
            )
            return
        }
        WKWebsiteDataStore.remove(forIdentifier: identifier(slot)) { error in
            if error != nil { return done(false) }
            defaults.removeObject(forKey: "accounts.store.\(slot)")
            drop()
        }
    }
}

@MainActor
enum AudioRoutes {
    /// {routes: [{id, name}], current} — the speaker, the earpiece (iPhone only) and a headset when one is there.
    static func page() -> [String: Any] {
        let session = AVAudioSession.sharedInstance()
        var routes = [["id": "speaker", "name": "Speaker"]]
        if UIDevice.current.userInterfaceIdiom == .phone { routes.append(["id": "receiver", "name": "iPhone"]) }
        // A headset with a microphone (Bluetooth, or wired with one), else headphones the sound already goes to.
        let output = session.currentRoute.outputs.first
        let builtIn: [AVAudioSession.Port] = [.builtInSpeaker, .builtInReceiver]
        let headset = session.availableInputs?.first { $0.portType != .builtInMic }?.portName
            ?? output.flatMap { builtIn.contains($0.portType) ? nil : $0.portName }
        if let headset { routes.append(["id": "external", "name": headset]) }
        let current = output?.portType == .builtInSpeaker ? "speaker"
            : output?.portType == .builtInReceiver ? "receiver"
            : headset == nil ? "" : "external"
        return ["routes": routes, "current": current]
    }

    /// Works while a call has the microphone (iOS only moves a call's sound then).
    static func choose(_ id: String) throws {
        let session = AVAudioSession.sharedInstance()
        if id == "speaker" { return try session.overrideOutputAudioPort(.speaker) }
        try session.overrideOutputAudioPort(.none)
        let inputs = session.availableInputs ?? []
        let input = id == "external"
            ? inputs.first { $0.portType != .builtInMic }
            : inputs.first { $0.portType == .builtInMic }
        if let input { try session.setPreferredInput(input) }
    }
}
