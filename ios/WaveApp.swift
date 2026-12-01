import UIKit
import UniformTypeIdentifiers
import WebKit

@main
final class WaveApp: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        do {
            window.rootViewController = WaveController(player: try LocalPlayer(library: LocalLibrary()))
        } catch {
            let controller = UIViewController()
            let label = UILabel()
            label.text = "Impossible d’ouvrir la bibliothèque Wave. Fermez puis rouvrez l’application."
            label.textAlignment = .center
            label.numberOfLines = 0
            label.translatesAutoresizingMaskIntoConstraints = false
            controller.view.backgroundColor = .systemBackground
            controller.view.addSubview(label)
            NSLayoutConstraint.activate([
                label.leadingAnchor.constraint(equalTo: controller.view.safeAreaLayoutGuide.leadingAnchor, constant: 24),
                label.trailingAnchor.constraint(equalTo: controller.view.safeAreaLayoutGuide.trailingAnchor, constant: -24),
                label.centerYAnchor.constraint(equalTo: controller.view.centerYAnchor)
            ])
            window.rootViewController = controller
        }
        self.window = window
        window.makeKeyAndVisible()
        return true
    }
}

private final class WaveController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, UIDocumentPickerDelegate {
    private let player: LocalPlayer
    private var web: WKWebView!
    private var ready = false
    private var importing = false

    init(player: LocalPlayer) {
        self.player = player
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.04, green: 0.06, blue: 0.10, alpha: 1)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(WaveAssets(library: player.library), forURLScheme: "wave")
        config.userContentController.add(self, name: "wave")
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.isOpaque = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: safe.topAnchor), web.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: safe.leadingAnchor), web.trailingAnchor.constraint(equalTo: safe.trailingAnchor)
        ])
        player.changed = { [weak self] in self?.sendState() }
        player.progress = { [weak self] position in
            guard let self, self.ready, UIApplication.shared.applicationState == .active else { return }
            self.web.evaluateJavaScript("window.waveProgress(\(position))")
        }
        web.load(URLRequest(url: URL(string: "wave://local/index.html")!))
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        ready = false
        webView.reload()
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigation: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigation.request.url
        decisionHandler(url?.scheme == "wave" && url?.host == "local" && url?.path == "/index.html" ? .allow : .cancel)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let url = message.frameInfo.request.url
        guard message.frameInfo.isMainFrame, url?.scheme == "wave", url?.host == "local", url?.path == "/index.html",
              let data = message.body as? [String: Any], let action = data["action"] as? String else { return }
        let id = data["id"] as? String ?? ""
        switch action {
        case "ready": ready = true; sendState()
        case "import": showPicker()
        case "play": player.play(id, in: data["queue"] as? [String] ?? [])
        case "pause": player.pause()
        case "resume": player.resume()
        case "previous": player.previous()
        case "next": player.jump(to: player.state.index + 1)
        case "jump": if let index = data["index"] as? Int { player.jump(to: index) }
        case "seek": if let position = data["position"] as? Double { player.seek(position) }
        case "favorite": player.favorite(id, on: data["favorite"] as? Bool == true)
        case "enqueue": player.enqueue(id, next: data["next"] as? Bool == true)
        case "savePlaylist": player.savePlaylist(data["name"] as? String ?? "")
        default: break
        }
    }

    private func showPicker() {
        guard !importing, presentedViewController == nil else { return }
        let types = Set(LocalLibrary.formats.compactMap { UTType(filenameExtension: $0, conformingTo: .audio) })
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: Array(types.union([.audio])), asCopy: false)
        picker.allowsMultipleSelection = true
        picker.delegate = self
        present(picker, animated: true)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard !importing, !urls.isEmpty else { return }
        importing = true
        sendState()
        let library = player.library
        DispatchQueue.global(qos: .userInitiated).async {
            var imported: [LocalTrack] = []
            var failures: [String] = []
            for url in urls {
                do { imported.append(try library.copyTrack(url)) }
                catch { failures.append(url.lastPathComponent + " (" + error.localizedDescription + ")") }
            }
            let result = (imported, failures)
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.importing = false
                self.player.addImports(result.0, failures: result.1)
            }
        }
    }

    private func sendState() {
        guard ready else { return }
        let state = player.state
        let snapshot = Snapshot(tracks: state.tracks, favorites: state.favorites, playlists: state.playlists,
            queue: state.queue, index: state.index, position: player.position, playing: player.playing,
            importing: importing, message: importing ? "Import en cours…" : player.message)
        guard let json = try? JSONEncoder().encode(snapshot),
              let string = String(data: json, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.waveState(\(string))")
    }
}

private struct Snapshot: Encodable {
    let tracks: [LocalTrack]
    let favorites: Set<String>
    let playlists: [LocalPlaylist]
    let queue: [String]
    let index: Int
    let position: Double
    let playing: Bool
    let importing: Bool
    let message: String
}

private final class WaveAssets: NSObject, WKURLSchemeHandler {
    let library: LocalLibrary
    init(library: LocalLibrary) { self.library = library }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, url.host == "local", task.request.httpMethod == "GET" else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }
        let parts = url.path.split(separator: "/")
        let file: URL?
        if parts.count == 2, parts[0] == "cover", let id = UUID(uuidString: String(parts[1])) {
            file = library.coverURL(id.uuidString)
        } else if url.path == "/index.html" {
            file = Bundle.main.resourceURL?.appendingPathComponent("Web/index.html")
        } else if parts.count == 2, parts[0] == "assets",
                  parts[1].range(of: #"^[a-zA-Z0-9_-]+\.(js|css)$"#, options: .regularExpression) != nil {
            file = Bundle.main.resourceURL?.appendingPathComponent("Web/assets").appendingPathComponent(String(parts[1]))
        } else {
            file = nil
        }
        guard let file, let data = try? Data(contentsOf: file) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let types = ["html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8",
                     "css": "text/css; charset=utf-8", "jpg": "image/jpeg"]
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
            "Content-Type": types[file.pathExtension] ?? "application/octet-stream",
            "Access-Control-Allow-Origin": "*"
        ])!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
