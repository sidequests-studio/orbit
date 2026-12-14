// 0.80: the Orbit server's page in a web view, with the same rules as the Android app (MainActivity): the
// server's own pages stay in the app, every other link opens in Safari, the camera and microphone are for the
// server's page only, and downloaded files go to the share sheet (Save to Files, Photos, AirDrop…).
import UIKit
import WebKit

final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate,
    WKScriptMessageHandlerWithReply {
    private var server: URL?
    private let background = UIColor(red: 7 / 255, green: 8 / 255, blue: 10 / 255, alpha: 1)
    private var webView: WKWebView!
    private var downloads: [ObjectIdentifier: URL] = [:]

    init(server: URL?) {
        self.server = server
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Not used") }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = background
        startWebView()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if server == nil && presentedViewController == nil { askForServer() }
    }

    /// The page on the account in use (Accounts, AppBridge.swift); a switch starts it again on the other one.
    private func startWebView() {
        if let old = webView {
            old.configuration.userContentController.removeScriptMessageHandler(forName: "orbit", contentWorld: .page)
            old.removeFromSuperview()
        }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = Accounts.store(for: Accounts.active)
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "orbit")
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        configuration.applicationNameForUserAgent = "OrbitIOS/\(version)"
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsLinkPreview = false
        webView.isOpaque = false
        webView.backgroundColor = background
        webView.scrollView.backgroundColor = background
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        // Inside the safe area: the page doesn't draw around the notch or the home bar itself.
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: safe.topAnchor),
            webView.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
        ])
        openServer()
    }

    private func openServer() {
        guard let server else {
            showMessage("Choose the Orbit server you want to join.", change: true)
            return
        }
        webView.load(URLRequest(url: server))
    }

    /// 1.0.0: which Orbit server to join — on the first start of a copy built for no particular server, and from
    /// "Change server…" on the sign-in screen. The page then asks to sign in or create an account, as in the PC app.
    private func askForServer(_ problem: String? = nil) {
        let alert = UIAlertController(
            title: "Your Orbit server",
            message: problem
                ?? "The address of the Orbit server you want to join. Next, you sign in or create an account.",
            preferredStyle: .alert
        )
        alert.addTextField { field in
            field.placeholder = "chat.example.com"
            field.text = self.server?.absoluteString
            field.keyboardType = .URL
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
            field.clearButtonMode = .whileEditing
        }
        alert.addAction(UIAlertAction(title: "Connect", style: .default) { [weak self, weak alert] _ in
            let typed = alert?.textFields?.first?.text ?? ""
            // After this alert has gone, so another one can show.
            DispatchQueue.main.async {
                guard let self else { return }
                guard let url = ServerAddress.typed(typed) else {
                    return self.askForServer(
                        "That isn’t a server address. Type it like chat.example.com or https://chat.example.com."
                    )
                }
                self.useServer(url)
            }
        })
        if server != nil { alert.addAction(UIAlertAction(title: "Cancel", style: .cancel)) }
        present(alert, animated: true)
    }

    /// Opens the chosen server from the start; the accounts of another server are signed in there, not here.
    private func useServer(_ url: URL) {
        ServerAddress.save(url)
        guard url != server else { return }
        if server != nil { Accounts.use(0) }
        server = url
        startWebView()
    }

    private func showMessage(_ text: String, retry: Bool = false, change: Bool = false) {
        let escaped = text
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
        let button = (retry ? "<p><a href=\"orbit-retry:\">Try again</a></p>" : "")
            + (change ? "<p><a href=\"orbit-server:\">Change server</a></p>" : "")
        webView.loadHTMLString(
            """
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <body style="background:#07080a;color:#e5e7eb;font:17px -apple-system,sans-serif;padding:32px">
            <p>\(escaped)</p>\(button)
            <style>a{color:#2bd9a8}</style></body>
            """,
            baseURL: nil
        )
    }

    // MARK: - Where links go

    private func isServer(_ url: URL) -> Bool {
        guard let server else { return false }
        return url.scheme?.lowercased() == server.scheme?.lowercased()
            && url.host?.lowercased() == server.host?.lowercased()
            && port(url.scheme, url.port) == port(server.scheme, server.port)
    }

    private func isServer(_ origin: WKSecurityOrigin) -> Bool {
        guard let server else { return false }
        return origin.protocol.lowercased() == server.scheme?.lowercased()
            && origin.host.lowercased() == server.host?.lowercased()
            && port(origin.protocol, origin.port) == port(server.scheme, server.port)
    }

    private func port(_ scheme: String?, _ port: Int?) -> Int {
        if let port, port != 0 { return port }
        return scheme?.lowercased() == "https" ? 443 : 80
    }

    private func openOutside(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(), ["http", "https", "mailto", "tel"].contains(scheme) else { return }
        UIApplication.shared.open(url)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if url.scheme == "orbit-retry" {
            openServer()
            return decisionHandler(.cancel)
        }
        if url.scheme == "orbit-server" {
            askForServer()
            return decisionHandler(.cancel)
        }
        if action.shouldPerformDownload { return decisionHandler(.download) }
        guard let frame = action.targetFrame else {
            // A link that asks for a new window: the server's own pages open here, anything else outside.
            if isServer(url) { webView.load(action.request) } else { openOutside(url) }
            return decisionHandler(.cancel)
        }
        let inline = ["about", "blob", "data"].contains(url.scheme?.lowercased() ?? "")
        if !frame.isMainFrame || inline || isServer(url) { return decisionHandler(.allow) }
        openOutside(url)
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor response: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")
        let attachment = disposition?.lowercased().hasPrefix("attachment") ?? false
        decisionHandler(attachment || !response.canShowMIMEType ? .download : .allow)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = action.request.url {
            if isServer(url) { webView.load(action.request) } else { openOutside(url) }
        }
        return nil
    }

    // MARK: - Camera and microphone (the server's page only; iOS still asks the person once)

    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(isServer(origin) && frame.isMainFrame ? .grant : .deny)
    }

    // MARK: - What the server's page asks of the app (client/iosApp.ts)

    func userContentController(
        _ controller: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame, isServer(message.frameInfo.securityOrigin), let server,
              let body = message.body as? [String: Any], let type = body["type"] as? String
        else { return replyHandler(nil, "Not allowed") }
        switch type {
        case "accounts":
            replyHandler(Accounts.page(server: server.absoluteString), nil)
        case "accounts-remember":
            Accounts.remember(name: body["name"] as? String ?? "", username: body["username"] as? String ?? "")
            replyHandler(true, nil)
        case "accounts-switch":
            let add = body["add"] as? Bool == true
            let slot = add ? Accounts.free() : body["slot"] as? Int
            guard let slot, (0..<Accounts.slots).contains(slot), add || Accounts.known(slot) else {
                let full = "All ten places for accounts are taken. Remove one first."
                return replyHandler(nil, add ? full : "That account isn’t on this iPhone any more.")
            }
            replyHandler(true, nil)
            guard slot != Accounts.active else { return }
            Accounts.use(slot)
            // After the answer has reached the page.
            DispatchQueue.main.async { self.startWebView() }
        case "accounts-forget":
            guard let slot = body["slot"] as? Int, slot != Accounts.active, Accounts.known(slot)
            else { return replyHandler(nil, "Switch to another account first.") }
            Accounts.forget(slot) { removed in
                replyHandler(removed ? true : nil, removed ? nil : "Could not remove it. Try again in a moment.")
            }
        case "server": // "Change server…" on the sign-in screen (client/AuthScreen.tsx)
            replyHandler(true, nil)
            DispatchQueue.main.async { self.askForServer() }
        case "audio":
            replyHandler(AudioRoutes.page(), nil)
        case "audio-choose":
            do {
                try AudioRoutes.choose(body["id"] as? String ?? "")
                replyHandler(true, nil)
            } catch {
                replyHandler(nil, "Could not move the call's sound.")
            }
        default:
            replyHandler(nil, "Unknown request")
        }
    }

    // MARK: - Failures

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let code = (error as NSError).code
        // A cancelled page (another one started) or one handed to a download isn't a failure.
        if code == NSURLErrorCancelled || code == 102 { return }
        let name = server?.host ?? "the Orbit server"
        showMessage("Can’t reach \(name). Check the address and your internet connection.", retry: true, change: true)
    }

    // iOS may stop a page in the background to free memory; without this it would come back blank.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView.url == nil { openServer() } else { webView.reload() }
    }

    // MARK: - Downloads

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            return completionHandler(nil)
        }
        let name = (suggestedFilename as NSString).lastPathComponent
        let file = folder.appendingPathComponent(name.isEmpty ? "download" : name)
        downloads[ObjectIdentifier(download)] = file
        completionHandler(file)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        if let popover = share.popoverPresentationController {
            popover.sourceView = view
            popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
        }
        present(share, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloads.removeValue(forKey: ObjectIdentifier(download))
    }
}
