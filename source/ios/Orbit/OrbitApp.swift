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

/// The server this copy of the app opens: `origin` in orbit-server.json inside the app, written into the built
/// .ipa by scripts/fill-ios-server.cjs (the address is never in the project). https only, or http on this device.
enum ServerAddress {
    static func load(bundle: Bundle = .main) -> URL? {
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
}
