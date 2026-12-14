// 0.80: the iPhone/iPad app's start — one window showing the Orbit server's page (WebViewController.swift).
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = WebViewController(server: ServerAddress.load())
        window.makeKeyAndVisible()
        self.window = window
    }
}

/// The server this copy of the app opens: the one picked in the app (1.0.0), else `origin` in orbit-server.json
/// inside the app, written into a built .ipa by scripts/fill-ios-server.cjs (empty: the person picks one). https
/// only, or http on this device.
enum ServerAddress {
    private static let picked = "server"

    static func load(bundle: Bundle = .main) -> URL? {
        if let text = UserDefaults.standard.string(forKey: picked), let url = parse(text) { return url }
        guard let file = bundle.url(forResource: "orbit-server", withExtension: "json"),
              let data = try? Data(contentsOf: file),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let text = json["origin"] as? String
        else { return nil }
        return parse(text)
    }

    static func parse(_ text: String) -> URL? {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = url.host, !host.isEmpty,
              let scheme = url.scheme?.lowercased()
        else { return nil }
        let local = host == "127.0.0.1" || host == "localhost"
        return scheme == "https" || (scheme == "http" && local) ? url : nil
    }

    static func save(_ url: URL) { UserDefaults.standard.set(url.absoluteString, forKey: picked) }

    /// What someone typed ("chat.example.com" means https://chat.example.com): only the scheme, host and port stay.
    static func typed(_ text: String) -> URL? {
        var value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return nil }
        if !value.contains("://") { value = "https://" + value }
        guard let url = parse(value), let host = url.host else { return nil }
        var parts = URLComponents()
        parts.scheme = url.scheme?.lowercased()
        parts.host = host.lowercased()
        parts.port = url.port
        return parts.url
    }
}
