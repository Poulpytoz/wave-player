import UIKit
import MediaPlayer
import UniformTypeIdentifiers
import WebKit

@main
final class WaveApp: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ app: UIApplication, open url: URL,
                     options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        guard url.isFileURL, LocalLibrary.formats.contains(url.pathExtension.lowercased()),
              let controller = window?.rootViewController as? WaveController else { return false }
        controller.importAudio([url])
        return true
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        (window?.rootViewController as? WaveController)?.returnToActivePlayback()
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        (window?.rootViewController as? WaveController)?.prepareUpcomingWaveform()
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        (window?.rootViewController as? WaveController)?.pauseWaveformPreparation()
    }

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown"
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "unknown"
        DiagnosticLog.shared.record("app.launch version=\(version) build=\(build)")
        let window = UIWindow(frame: UIScreen.main.bounds)
        do {
            window.rootViewController = WaveController(player: try LocalPlayer(library: LocalLibrary()))
        } catch {
            DiagnosticLog.shared.record("library.open.failed", error: error)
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

private final class WaveController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, UIDocumentPickerDelegate, UIGestureRecognizerDelegate {
    private let player: LocalPlayer
    private var web: WKWebView!
    private let systemVolume = MPVolumeView(frame: .zero)
      private var settingsBackGesture: UIScreenEdgePanGestureRecognizer?
    private var ready = false
    private var openPlayerOnNextSnapshot = false
    private var importing = false
    private var activeImport: ImportCancellation?
    private var pendingImportSession: ImportSession?
    private var rescanning = false
    private var restoringBackup = false
    private var sentLibrary: LibrarySnapshot?
    private var sentQueue: [String]?
    private var sentListening: [String: LocalListeningStats]?
    private var selectionRequest: Int?
    private var manualSelection: UUID?
    private var pendingSkipIndex: Int?
    private lazy var backupExcluded = player.library.backupExcluded
    private lazy var waveMP3BackupExcluded = player.library.waveMP3BackupExcluded
    private var waveformPauseUntil = Date.distantPast
    private var waveformPause: DispatchWorkItem?
    private var backupStatus: String?
    private var waveformBatch: WaveformBatch?
    private var lastWaveformBatchUpdate = Date.distantPast
    private var pendingWaveformIds: Set<String> = []
    private var pendingAudio: [URL] = []
    private weak var preferencesPicker: UIDocumentPickerViewController?
    private weak var restoreFoldersPicker: UIDocumentPickerViewController?
    private var pendingLibraryRestore: LibraryBackup?
    private weak var coverPicker: UIDocumentPickerViewController?
    private var coverTrackId: String?
    private let waveformQueue = OperationQueue()
    private var waveformRequest: (id: String, token: UUID, background: Bool)?
    private var requestedWaveformId: String?
    private var deliveredWaveformId: String?
    private var recentWaveforms: [WaveformResult] = []
    private static let waveformBacklogKey = "wave.pending-imported-waveforms.v2"
    private var importedWaveforms: Set<String> = [] {
        didSet {
            if oldValue != importedWaveforms {
                UserDefaults.standard.set(Array(importedWaveforms), forKey: Self.waveformBacklogKey)
            }
        }
    }

    init(player: LocalPlayer) {
        self.player = player
        super.init(nibName: nil, bundle: nil)
        do { pendingImportSession = try player.library.loadImportSession() }
        catch {
            DiagnosticLog.shared.record("import.session.read.failed", error: error)
            backupStatus = "Impossible de lire la session d'import précédente."
        }
        importedWaveforms = Set(UserDefaults.standard.stringArray(forKey: Self.waveformBacklogKey) ?? [])
        waveformQueue.maxConcurrentOperationCount = 1
        waveformQueue.qualityOfService = .utility
    }

    required init?(coder: NSCoder) { return nil }

    func returnToActivePlayback() {
        guard player.playing else { return }
        openPlayerOnNextSnapshot = true
        sendState()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.04, green: 0.06, blue: 0.10, alpha: 1)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(WaveAssets(library: player.library), forURLScheme: "wave")
        config.userContentController.add(self, name: "wave")
        let bundle = Bundle.main
        let appInfo = [
            "version": bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
            "build": bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        ]
        if let data = try? JSONSerialization.data(withJSONObject: appInfo),
           let json = String(data: data, encoding: .utf8) {
            config.userContentController.addUserScript(WKUserScript(
                source: "window.waveAppInfo = \(json);",
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            ))
        }
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.isOpaque = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        let backGesture = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(handleSettingsBackGesture(_:)))
        backGesture.edges = .left
        backGesture.cancelsTouchesInView = false
        backGesture.delegate = self
          backGesture.isEnabled = false
          settingsBackGesture = backGesture
        view.addGestureRecognizer(backGesture)
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        systemVolume.showsRouteButton = false
        systemVolume.isHidden = true
        web.addSubview(systemVolume)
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

    @objc private func handleSettingsBackGesture(_ gesture: UIScreenEdgePanGestureRecognizer) {
        guard gesture.state == .ended, gesture.translation(in: web).x > 64 else { return }
        web.evaluateJavaScript("window.waveSettingsBack?.()", completionHandler: nil)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        true
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        DiagnosticLog.shared.record("webview.process.terminated")
        systemVolume.isHidden = true
        ready = false
        sentLibrary = nil
        sentQueue = nil
        sentListening = nil
        selectionRequest = nil
        manualSelection = nil
        pendingSkipIndex = nil
        requestedWaveformId = nil
        deliveredWaveformId = nil
        pauseWaveformPreparation()
        webView.reload()
    }

    func pauseWaveformPreparation() {
        waveformRequest = nil
        waveformQueue.cancelAllOperations()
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
        case "ready":
            if data["fresh"] as? Bool == true { sentLibrary = nil; sentQueue = nil; sentListening = nil }
            ready = true
            sendState()
            prepareUpcomingWaveform()
        case "import": showPicker(folders: false)
        case "importFolder": showPicker(folders: true)
        case "scanFolders": scanRegisteredFolders()
        case "resumeImport":
            guard !importing, !restoringBackup, let session = pendingImportSession else { return }
            guard let urls = session.resolve(waveMP3: player.library.waveMP3) else {
                backupStatus = "Dossier d'import indisponible. Abandonne cette session puis sélectionne de nouveau le dossier."
                sendState()
                return
            }
            runImport(urls, session: session) { [weak self] in self?.importAudio([]) }
        case "abandonImport":
            guard !importing, let session = pendingImportSession else { return }
            do {
                try player.library.discardImportSession()
                if pendingImportSession?.id == session.id { pendingImportSession = nil }
                backupStatus = "Session d'import abandonnée. Les titres déjà enregistrés restent dans la bibliothèque."
            } catch {
                DiagnosticLog.shared.record("import.session.delete.failed", error: error)
                backupStatus = "Impossible d'abandonner la session d'import."
            }
            sendState()
        case "cancelImport":
            guard !restoringBackup else { return }
            activeImport?.cancel()
            pendingAudio.removeAll()
        case "indexWaveMP3":
            guard !importing, !restoringBackup, pendingImportSession == nil else { return }
            do {
                try player.library.ensureWaveMP3Directory()
                importAudio([player.library.waveMP3])
            } catch {
                backupStatus = "Impossible d’ouvrir WaveMP3 dans le dossier Wave Player."
                sendState()
            }
        case "reconnectBackupFolders": showRestoreFoldersPicker()
        case "waveform": loadWaveform(id)
        case "playerTransition": delayBackgroundWaveforms()
        case "generateMissingWaveforms": generateMissingWaveforms()
        case "statistics":
            if let data = try? JSONEncoder().encode(player.state.dailyListening ?? [:]),
               let json = String(data: data, encoding: .utf8) {
                web.evaluateJavaScript("window.waveStatistics?.(\(json))", completionHandler: nil)
            }
        case "exportPreferences": exportPreferences()
        case "importPreferences": importPreferences()
        case "exportLibrary": exportBackup(player.libraryBackup(), filename: "WavePlayer-Bibliotheque.json")
        case "prepareLegacyRollback":
            do {
                try player.prepareLegacyRollback()
                backupStatus = "Index compatible avec l'ancienne IPA préparé. Installe l'ancienne version sans supprimer l'application."
            } catch {
                DiagnosticLog.shared.record("library.rollback.failed", error: error)
                backupStatus = "Impossible de préparer le retour à l'ancienne IPA."
            }
            sendState()
        case "exportDiagnostics": exportDiagnostics()
        case "readDiagnostics": sendDiagnostics()
        case "clearDiagnostics":
            DiagnosticLog.shared.clear()
            sendDiagnostics()
            backupStatus = "Journal de diagnostic effacé."
            sendState()
        case "excludeWaveMP3Backup":
            do {
                try player.library.setWaveMP3BackupExcluded(data["enabled"] as? Bool == true)
                waveMP3BackupExcluded = player.library.waveMP3BackupExcluded
                backupStatus = waveMP3BackupExcluded ? "WaveMP3 exclu de la sauvegarde iCloud." : "WaveMP3 inclus dans la sauvegarde iCloud."
            } catch { backupStatus = "Impossible de modifier la sauvegarde du dossier WaveMP3." }
            sendState()
        case "deleteTracks":
            if let ids = data["ids"] as? [String] { confirmTrackDeletion(ids) }
        case "saveSearch", "removeSearch", "clearSearch":
            player.updateSearchHistory(data["query"] as? String ?? "", action: action)
        case "play":
            let playRequestedAt = Date()
            manualSelection = nil
            pendingSkipIndex = nil
            if let request = data["request"] as? Int {
                selectionRequest = request
                delayBackgroundWaveforms()
                requestedWaveformId = id
                if !recentWaveforms.contains(where: { $0.id == id && $0.peaks != nil }) {
                    scheduleWaveform(id, priority: true)
                }
                let queue = data["queue"] as? [String] ?? []
                let preserveOrder = data["preserveOrder"] as? Bool == true
                player.prepareSelection(id) { [weak self] prepared in
                    guard let self, self.selectionRequest == request else { return }
                    self.selectionRequest = nil
                    let started: Bool
                    if let prepared {
                        started = self.player.play(id, in: queue, preserveOrder: preserveOrder, prepared: prepared)
                    } else {
                        self.player.reportUnavailableTrack(id)
                        started = false
                    }
                    if started && self.deliveredWaveformId != id { self.loadWaveform(id) }
                    DiagnosticLog.shared.record(started ? "playback.started" : "playback.failed",
                        milliseconds: Int(Date().timeIntervalSince(playRequestedAt) * 1000))
                    self.web.evaluateJavaScript("window.wavePlayComplete?.(\(request), \(started))")
                }
            } else if player.play(id, in: data["queue"] as? [String] ?? [], preserveOrder: data["preserveOrder"] as? Bool == true),
               data["openPlayer"] as? Bool == true {
                openPlayerOnNextSnapshot = true
                sendState()
            }
        case "rescanTags": confirmRescan()
        case "pause": cancelSelection(); player.pause()
        case "resume": player.resume()
        case "previous": skipTrack(previous: true)
        case "next": skipTrack(previous: false)
        case "repeat": player.setRepeat(data["mode"] as? String ?? "")
        case "shuffle": player.setShuffle(data["enabled"] as? Bool == true)
        case "shuffleTracks": player.shuffleTracks(data["ids"] as? [String] ?? [])
        case "jump": if let index = data["index"] as? Int { player.jump(to: index) }
        case "seek":
            if let position = data["position"] as? Double {
                if id.isEmpty || (player.state.queue.indices.contains(player.state.index) && player.state.queue[player.state.index] == id) {
                    player.seek(position)
                }
                if let request = data["request"] as? Int {
                    web.evaluateJavaScript("window.waveSeekComplete?.(\(request), \(player.position))")
                }
            }
        case "skip":
            if let seconds = data["seconds"] as? Int, seconds == -10 || seconds == 10 {
                player.seek(player.position + Double(seconds))
            }
        case "bookmark":
            if let seconds = data["seconds"] as? Double { player.addBookmark(at: seconds) }
        case "removeBookmark": player.removeBookmark(id)
        case "segmentLoop":
            if let start = data["start"] as? Double, let end = data["end"] as? Double {
                player.setSegmentLoop(start: start, end: end)
            }
        case "clearLoop": player.clearSegmentLoop()
        case "favorite": player.favorite(id, on: data["favorite"] as? Bool == true)
        case "dislike": player.dislike(id, on: data["enabled"] as? Bool == true)
        case "enqueue": player.enqueue(id, next: data["next"] as? Bool == true)
        case "enqueueSelection":
            if let ids = data["ids"] as? [String] { player.enqueueSelection(ids) }
        case "editQueue":
            if let index = data["index"] as? Int {
                player.editQueue(at: index, moveTo: data["destination"] as? Int, expectedId: id)
            }
        case "preference":
            if let key = data["key"] as? String, let enabled = data["enabled"] as? Bool {
                player.setPreference(key, enabled: enabled)
            }
        case "listeningThreshold":
            if let percentage = data["percentage"] as? Int { player.setListeningThreshold(percentage) }
        case "crossfade":
            if let seconds = data["seconds"] as? Int { player.setCrossfadeDuration(seconds) }
        case "replayGain":
            if let mode = data["mode"] as? String { player.setReplayGainMode(mode) }
        case "playbackVolume":
            if let volume = data["volume"] as? Double { player.setPlaybackVolume(Float(volume)) }
        case "systemVolumeFrame":
            guard data["visible"] as? Bool == true,
                  let x = data["x"] as? Double, let y = data["y"] as? Double,
                  let width = data["width"] as? Double, let height = data["height"] as? Double,
                  [x, y, width, height].allSatisfy(\.isFinite), width > 0, height > 0 else {
                systemVolume.isHidden = true
                break
            }
            let frame = CGRect(x: x, y: y, width: width, height: height)
            systemVolume.frame = frame
            systemVolume.isHidden = !web.bounds.intersects(frame)
            if !systemVolume.isHidden && (player.preferences.playbackVolume ?? 1) < 1 {
                player.setPlaybackVolume(1)
            }
        case "settingsBackGesture":
            settingsBackGesture?.isEnabled = data["enabled"] as? Bool == true
        case "savePlaylist": player.savePlaylist(data["name"] as? String ?? "")
        case "addToPlaylist": player.addToPlaylist(id, playlistId: data["playlistId"] as? String ?? "",
            name: data["name"] as? String ?? "")
        case "addSelectionToPlaylist":
            if let ids = data["ids"] as? [String] {
                player.addToPlaylist(ids, playlistId: data["playlistId"] as? String ?? "", name: data["name"] as? String ?? "")
            }
        case "editPlaylist":
            player.editPlaylist(id, action: data["operation"] as? String ?? "", name: data["name"] as? String ?? "",
                entry: data["entry"] as? Int, destination: data["destination"] as? Int, expectedId: data["trackId"] as? String ?? "")
        case "editTrack":
            player.editTrack(id, title: data["title"] as? String ?? "", artist: data["artist"] as? String ?? "",
                album: data["album"] as? String ?? "", albumArtist: data["albumArtist"] as? String ?? "", genre: data["genre"] as? String ?? "")
        case "changeCover": showCoverPicker(id)
        case "equalizer":
            if let enabled = data["enabled"] as? Bool, let preamp = data["preamp"] as? Double,
               let gains = data["gains"] as? [Double] {
                player.setEqualizer(enabled: enabled, preamp: Float(preamp), gains: gains.map { Float($0) },
                    toneEnabled: data["toneEnabled"] as? Bool, bass: (data["bass"] as? Double).map { Float($0) },
                    treble: (data["treble"] as? Double).map { Float($0) }, limiter: data["limiter"] as? Bool)
            }
        default: break
        }
    }

    private func cancelSelection() {
        manualSelection = nil
        pendingSkipIndex = nil
        guard let request = selectionRequest else { return }
        selectionRequest = nil
        web.evaluateJavaScript("window.wavePlayComplete?.(\(request), false)")
    }

    private func skipTrack(previous: Bool) {
        let origin = pendingSkipIndex ?? player.state.index
        cancelSelection()
        delayBackgroundWaveforms()
        let queue = player.state.queue
        guard !queue.isEmpty else { return }
        let nextIndex = previous ? origin - 1 : origin + 1
        let target = !previous && nextIndex == queue.count && player.state.repeatMode == "all" ? 0 : nextIndex
        guard queue.indices.contains(target) else { return }
        let id = queue[target]
        if player.hasPreparedAudio(for: id) {
            player.skipTrack(to: target, prepared: PreparedSelection(id: id, audio: nil, equalized: nil, image: nil))
            return
        }
        let token = UUID()
        manualSelection = token
        pendingSkipIndex = target
        player.prepareSelection(id) { [weak self] prepared in
            guard let self, self.manualSelection == token else { return }
            self.manualSelection = nil
            self.pendingSkipIndex = nil
            guard self.player.state.queue.indices.contains(target), self.player.state.queue[target] == id else { return }
            if let prepared { self.player.skipTrack(to: target, prepared: prepared) }
            else { self.player.reportUnavailableTrack(id) }
        }
    }

    private func confirmRescan() {
        guard !rescanning, presentedViewController == nil, !player.state.tracks.isEmpty else { return }
        let alert = UIAlertController(title: "Relire les tags audio ?",
            message: "Les tags présents dans les fichiers peuvent remplacer les informations modifiées dans Wave Player.",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Annuler", style: .cancel))
        alert.addAction(UIAlertAction(title: "Relire", style: .default) { [weak self] _ in
            guard let self else { return }
            self.rescanning = true
            self.sendState()
            let original = self.player.state.tracks
            let library = self.player.library
            DispatchQueue.global(qos: .utility).async { [weak self] in
                let refreshed = original.map { library.refreshedTags(for: $0) }
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    self.rescanning = false
                    self.player.applyScannedTags(refreshed, original: original)
                }
            }
        })
        present(alert, animated: true)
    }

    private func loadWaveform(_ id: String) {
        guard player.state.queue.indices.contains(player.state.index),
              player.state.queue[player.state.index] == id else { return }
        requestedWaveformId = id
        if let index = recentWaveforms.firstIndex(where: { $0.id == id }) {
            let result = recentWaveforms.remove(at: index)
            recentWaveforms.append(result)
            deliverWaveform(result)
            if let upcoming = player.upcomingTrackId, upcoming != id, waveformRequest?.id != upcoming,
               !recentWaveforms.contains(where: { $0.id == upcoming }) {
                scheduleWaveform(upcoming)
            }
            prepareUpcomingWaveform()
        } else {
            scheduleWaveform(id, priority: true)
        }
    }

    private func generateMissingWaveforms() {
        guard pendingWaveformIds.isEmpty, !player.state.tracks.isEmpty else { return }
        pendingWaveformIds = Set(player.state.tracks.map(\.id))
        waveformBatch = WaveformBatch(total: pendingWaveformIds.count)
        lastWaveformBatchUpdate = .distantPast
        prepareUpcomingWaveform()
        sendWaveformBatch()
    }

    func prepareUpcomingWaveform() {
        guard ready, UIApplication.shared.applicationState == .active, waveformRequest == nil else { return }
        if let id = requestedWaveformId, deliveredWaveformId != id,
           player.state.queue.indices.contains(player.state.index), player.state.queue[player.state.index] == id {
            scheduleWaveform(id)
            return
        }
        if requestedWaveformId != nil, let id = player.upcomingTrackId, id != requestedWaveformId,
           !recentWaveforms.contains(where: { $0.id == id }) {
            scheduleWaveform(id)
            return
        }
        guard Date() >= waveformPauseUntil else { return }
        var skipped = false
        while let id = pendingWaveformIds.first {
            if player.state.tracks.contains(where: { $0.id == id }) {
                if skipped { sendWaveformBatch() }
                scheduleWaveform(id, background: true)
                return
            }
            pendingWaveformIds.remove(id)
            waveformBatch?.completed += 1
            skipped = true
        }
        if skipped { sendWaveformBatch() }
        guard !importing else { return }
        while let id = importedWaveforms.first {
            if player.state.tracks.contains(where: { $0.id == id }) {
                scheduleWaveform(id, background: true)
                return
            }
            importedWaveforms.remove(id)
        }
    }

    private func delayBackgroundWaveforms() {
        waveformPauseUntil = Date().addingTimeInterval(0.45)
        if waveformRequest?.background == true { pauseWaveformPreparation() }
        waveformPause?.cancel()
        let resume = DispatchWorkItem { [weak self] in self?.prepareUpcomingWaveform() }
        waveformPause = resume
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.46, execute: resume)
    }

    private func scheduleWaveform(_ id: String, priority: Bool = false, background: Bool = false) {
        guard waveformRequest?.id != id, let track = player.state.tracks.first(where: { $0.id == id }) else { return }
        waveformQueue.cancelAllOperations()
        let token = UUID()
        let waveformStartedAt = Date()
        waveformRequest = (id, token, background)
        let library = player.library
        let operation = BlockOperation()
        if priority { operation.qualityOfService = .userInitiated }
        operation.addExecutionBlock { [weak self, weak operation] in
            guard let operation, !operation.isCancelled else { return }
            let peaks = try? library.waveform(for: track, isCancelled: { operation.isCancelled })
            guard !operation.isCancelled else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.ready, self.waveformRequest?.token == token else { return }
                self.waveformRequest = nil
                let result = WaveformResult(id: id, peaks: peaks)
                if self.requestedWaveformId == id {
                    DiagnosticLog.shared.record(peaks == nil ? "waveform.failed" : "waveform.ready",
                        milliseconds: Int(Date().timeIntervalSince(waveformStartedAt) * 1000))
                }
                self.importedWaveforms.remove(id)
                if self.requestedWaveformId == id || self.player.upcomingTrackId == id {
                    self.recentWaveforms.removeAll { $0.id == id }
                    self.recentWaveforms.append(result)
                    if self.recentWaveforms.count > 8 { self.recentWaveforms.removeFirst() }
                }
                if self.requestedWaveformId == id {
                    self.deliverWaveform(result)
                }
                let batchAdvanced = self.pendingWaveformIds.remove(id) != nil
                if batchAdvanced {
                    self.waveformBatch?.completed += 1
                    if peaks == nil {
                        self.waveformBatch?.failed += 1
                        DiagnosticLog.shared.record("waveform.failed")
                    }
                }
                self.prepareUpcomingWaveform()
                if batchAdvanced { self.sendWaveformBatch() }
            }
        }
        waveformQueue.addOperation(operation)
    }

    private func sendWaveformBatch() {
        guard ready, let waveformBatch else { return }
        let now = Date()
        guard waveformBatch.completed == 0 || pendingWaveformIds.isEmpty ||
              now.timeIntervalSince(lastWaveformBatchUpdate) >= 0.2 else { return }
        lastWaveformBatchUpdate = now
        web.evaluateJavaScript("window.waveBatchProgress?.(\(waveformBatch.total), \(waveformBatch.completed), \(waveformBatch.failed))")
    }

    private func deliverWaveform(_ result: WaveformResult) {
        guard ready, let data = try? JSONEncoder().encode(result),
              let json = String(data: data, encoding: .utf8) else { return }
        deliveredWaveformId = result.id
        web.evaluateJavaScript("window.wavePeaks(\(json))")
    }

    private func showPicker(folders: Bool) {
        guard !importing, !restoringBackup, pendingImportSession == nil,
              presentedViewController == nil else { return }
        let types = Set(LocalLibrary.formats.compactMap { UTType(filenameExtension: $0, conformingTo: .audio) })
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: folders ? [.folder] : Array(types.union([.audio])), asCopy: false)
        picker.allowsMultipleSelection = true
        picker.delegate = self
        present(picker, animated: true)
    }

    private func showRestoreFoldersPicker() {
        guard pendingLibraryRestore != nil, !importing, !restoringBackup, presentedViewController == nil else { return }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
        restoreFoldersPicker = picker
        picker.allowsMultipleSelection = true
        picker.delegate = self
        present(picker, animated: true)
    }

    private func exportPreferences() {
        exportBackup(PreferencesBackup(version: 1, settings: player.preferences, equalizer: player.equalizer),
            filename: "WavePlayer-Reglages.json")
    }

    private func exportDiagnostics() {
        guard presentedViewController == nil else { return }
        guard let url = DiagnosticLog.shared.export() else {
            showPreferencesNotice("Aucun journal de diagnostic disponible.")
            return
        }
        let share = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        share.popoverPresentationController?.sourceView = view
        share.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        share.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: url) }
        present(share, animated: true)
    }

    private func sendDiagnostics() {
        let storage = player.library.storageDiagnostic(visibleTrackCount: player.state.tracks.count)
        let contents = storage + "\n\n" + DiagnosticLog.shared.recent()
        guard let data = try? JSONEncoder().encode(contents),
              let json = String(data: data, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.waveDiagnostics?.(\(json))", completionHandler: nil)
    }

    private func exportBackup<T: Encodable>(_ backup: T, filename: String) {
        guard presentedViewController == nil else { return }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let url = folder.appendingPathComponent(filename)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
            try JSONEncoder().encode(backup).write(to: url, options: .atomic)
            let share = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            share.popoverPresentationController?.sourceView = view
            share.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
            share.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: folder) }
            present(share, animated: true)
        } catch {
            try? FileManager.default.removeItem(at: folder)
            showPreferencesNotice("Impossible d’exporter la sauvegarde.")
        }
    }

    private func confirmTrackDeletion(_ ids: [String]) {
        let requested = Set(ids)
        let matches = player.state.tracks.filter { requested.contains($0.id) }.map(\.id)
        guard !matches.isEmpty, presentedViewController == nil else { return }
        let alert = UIAlertController(title: "Supprimer \(matches.count) morceau(x) ?",
            message: "Les morceaux seront retirés de la bibliothèque. Les fichiers audio d’origine restent sur l'iPhone.",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Annuler", style: .cancel))
        alert.addAction(UIAlertAction(title: "Supprimer", style: .destructive) { [weak self] _ in
            self?.player.deleteTracks(matches)
        })
        present(alert, animated: true)
    }

    private func importPreferences() {
        guard !importing, !restoringBackup, presentedViewController == nil else { return }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.json], asCopy: false)
        preferencesPicker = picker
        picker.delegate = self
        present(picker, animated: true)
    }

    private func showCoverPicker(_ id: String) {
        guard !importing, presentedViewController == nil, player.state.tracks.contains(where: { $0.id == id }) else { return }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.image], asCopy: false)
        coverPicker = picker
        coverTrackId = id
        picker.delegate = self
        present(picker, animated: true)
    }

    private func readCover(_ url: URL, trackId: String) {
        let library = player.library
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let jpeg = try? library.importCover(url)
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                do {
                    guard let jpeg else { throw CocoaError(.fileReadCorruptFile) }
                    try self.player.changeCover(trackId, jpeg: jpeg)
                } catch {
                    self.showPreferencesNotice("Impossible d’importer cette pochette.")
                }
            }
        }
    }

    private func readPreferences(_ url: URL) {
        guard !restoringBackup, !importing else { return }
        pendingLibraryRestore = nil
        restoringBackup = true
        backupStatus = "Lecture de la sauvegarde…"
        sendState()
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            var backup: PreferencesBackup?
            var libraryBackup: LibraryBackup?
            var error: NSError?
            var readFailure: String?
            NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &error) { file in
                do {
                    if let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 20_000_000 {
                        readFailure = "Le fichier dépasse la limite de restauration de 20 Mo."
                        return
                    }
                    let data = try Data(contentsOf: file)
                    backup = try? JSONDecoder().decode(PreferencesBackup.self, from: data)
                    if backup == nil { libraryBackup = try? JSONDecoder().decode(LibraryBackup.self, from: data) }
                } catch {
                    readFailure = "Impossible de lire la sauvegarde dans Fichiers."
                }
            }
            let settings = error == nil && backup?.version == 1 ? backup?.settings : nil
            let equalizer = backup?.equalizer
            let library = error == nil && libraryBackup?.version == 1 ? libraryBackup : nil
            let failure = error == nil ? readFailure : "Impossible d’accéder à la sauvegarde dans Fichiers."
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                if let library {
                    self.restoreLibrary(library)
                    return
                }
                self.restoringBackup = false
                if let settings {
                    self.player.applyPreferences(settings)
                    if let equalizer {
                        self.player.setEqualizer(enabled: equalizer.enabled, preamp: equalizer.preamp, gains: equalizer.gains,
                            toneEnabled: equalizer.toneEnabled, bass: equalizer.bass, treble: equalizer.treble, limiter: equalizer.limiter)
                    }
                }
                self.backupStatus = settings != nil ? "Réglages importés." : (failure ?? "Fichier de sauvegarde Wave Player invalide ou incompatible.")
                if settings == nil { DiagnosticLog.shared.record("backup.read.failed") }
                self.sendState()
                self.importAudio([])
            }
        }
    }

    private func restoreLibrary(_ backup: LibraryBackup, selectedFolders: [URL]? = nil) {
        restoringBackup = true
        backupStatus = "Restauration des dossiers audio…"
        sendState()
        let finish = { [weak self] in
            guard let self else { return }
            self.player.restoreLibraryBackup(backup)
            let missing = self.player.matchBackupEntries(backup).count < backup.entries.count
            self.pendingLibraryRestore = missing ? backup : nil
            self.backupStatus = self.player.message
            if missing { self.backupStatus = (self.backupStatus ?? "") + " Tu peux reconnecter les dossiers d’origine depuis Fichiers." }
            self.restoringBackup = false
            self.sendState()
            self.importAudio([])
        }
        let matches = player.matchBackupEntries(backup)
        let missingEntries = backup.entries.filter { matches[$0.id] == nil }
        let filter = BackupImportFilter(missingEntries)
        if missingEntries.isEmpty {
            finish()
        } else if let selectedFolders, !selectedFolders.isEmpty {
            runImport(selectedFolders, filter: filter, completion: finish)
        } else {
            let waveMP3 = player.library.waveMP3
            DispatchQueue.global(qos: .utility).async { [weak self] in
                let folders = Set((backup.folders ?? []).compactMap { $0.isWaveMP3 == true ? waveMP3 : $0.resolve() })
                    .sorted { $0.path < $1.path }
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    if folders.isEmpty { finish() }
                    else { self.runImport(folders, filter: filter, completion: finish) }
                }
            }
        }
    }

    private func showPreferencesNotice(_ message: String) {
        let alert = UIAlertController(title: "Wave Player", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        if let presented = presentedViewController as? UIDocumentPickerViewController {
            presented.dismiss(animated: true) { [weak self] in self?.present(alert, animated: true) }
        } else if presentedViewController == nil {
            present(alert, animated: true)
        }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        if controller === restoreFoldersPicker {
            if let backup = pendingLibraryRestore, !urls.isEmpty { restoreLibrary(backup, selectedFolders: urls) }
            return
        }
        if controller === preferencesPicker {
            if let url = urls.first { readPreferences(url) }
            return
        }
        if controller === coverPicker {
            if let url = urls.first, let id = coverTrackId { readCover(url, trackId: id) }
            coverTrackId = nil
            return
        }
        importAudio(urls)
    }

    func importAudio(_ urls: [URL]) {
        pendingAudio.append(contentsOf: urls)
        guard !importing, !restoringBackup, pendingImportSession == nil, !pendingAudio.isEmpty else { return }
        let batch = pendingAudio
        pendingAudio.removeAll()
        runImport(batch) { [weak self] in self?.importAudio([]) }
    }

    private func scanRegisteredFolders() {
        guard !importing, !restoringBackup, pendingImportSession == nil else { return }
        let folders = player.state.importedFolders ?? []
        let missing = Set(folders.filter { folder in
            folder.isWaveMP3 != true && folder.resolve() == nil
        }.map(\.name))
        player.markFoldersUnavailable(missing)
        let urls = folders.compactMap { folder -> URL? in
            folder.isWaveMP3 == true ? player.library.waveMP3 : folder.resolve()
        }
        if !missing.isEmpty {
            backupStatus = "\(missing.count) dossier(s) indisponible(s) : leurs titres restent dans la bibliothèque."
            sendState()
        }
        guard !urls.isEmpty else { return }
        runImport(urls, incremental: true) { [weak self] in self?.importAudio([]) }
    }

    private func runImport(_ batch: [URL], filter: BackupImportFilter? = nil,
                           session resumedSession: ImportSession? = nil, incremental: Bool = false,
                           completion: @escaping () -> Void) {
        var session = resumedSession
        if filter == nil && session == nil {
            do {
                session = try player.library.beginImportSession(batch, incremental: incremental)
                pendingImportSession = session
            } catch {
                DiagnosticLog.shared.record("import.session.save.failed", error: error)
                backupStatus = "Import possible, mais la reprise après fermeture n'est pas disponible pour cette source."
                sendState()
            }
        }
        let started = Date()
        DiagnosticLog.shared.record("import.started")
        let cancellation = ImportCancellation()
        activeImport = cancellation
        importing = true
        sendState()
        let library = player.library
        let existing = player.state.tracks
        let existingFolders = player.state.importedFolders ?? []
        let currentSession = session
        let scanning = incremental || currentSession?.incremental == true
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var saved = 0
            var saveFailures: [String] = []
            let result = library.importDocuments(batch, existing: existing, existingFolders: existingFolders,
                filter: filter, session: currentSession, incremental: scanning,
                cancellation: cancellation, progress: { [weak self] status in
                    DispatchQueue.main.async { [weak self] in
                        guard let self, self.activeImport === cancellation,
                              let data = try? JSONEncoder().encode(status),
                              let json = String(data: data, encoding: .utf8) else { return }
                        self.web.evaluateJavaScript("window.waveImportProgress?.(\(json))")
                    }
                }) { tracks, folders in
                let committed = DispatchQueue.main.sync { [weak self] () -> Set<String> in
                    guard let self else { return [] }
                    self.player.addImports(tracks, failures: [], folders: folders)
                    let accepted = Set(self.player.state.tracks.map(\.id)).intersection(tracks.map(\.id))
                    self.importedWaveforms.formUnion(accepted)
                    return accepted
                }
                saved += committed.count
                saveFailures += tracks.filter { !committed.contains($0.id) }.map { $0.title + " (index non enregistré)" }
            }
            let previouslySaved = saved
            let failures = result.failures + saveFailures
            DiagnosticLog.shared.record(failures.isEmpty ? "import.completed" : "import.completed.with-errors",
                milliseconds: Int(Date().timeIntervalSince(started) * 1000))
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.activeImport = nil
                self.importing = false
                let committed = self.player.addImports(result.tracks, failures: failures,
                    folders: result.folders, previouslySaved: previouslySaved, cancelled: cancellation.isCancelled,
                    updated: result.updated, moved: result.moved, missing: result.missing)
                if committed {
                    let oldById = Dictionary(uniqueKeysWithValues: existing.map { ($0.id, $0) })
                    let changed = Set((result.updated + result.moved.map(\.track)).compactMap { track -> String? in
                        guard let old = oldById[track.id],
                              old.size != track.size || old.sourceModifiedAt != track.sourceModifiedAt else { return nil }
                        return track.id
                    })
                    if !changed.isEmpty {
                        self.recentWaveforms.removeAll { changed.contains($0.id) }
                        if let active = self.waveformRequest?.id, changed.contains(active) {
                            self.waveformQueue.cancelAllOperations()
                            self.waveformRequest = nil
                        }
                        if let current = self.requestedWaveformId, changed.contains(current) {
                            self.deliveredWaveformId = nil
                            self.deliverWaveform(WaveformResult(id: current, peaks: nil))
                            self.deliveredWaveformId = nil
                            self.scheduleWaveform(current, priority: true)
                        }
                    }
                }
                if let currentSession, committed, !cancellation.isCancelled, failures.isEmpty {
                    do {
                        try library.discardImportSession()
                        if self.pendingImportSession?.id == currentSession.id { self.pendingImportSession = nil }
                    } catch { DiagnosticLog.shared.record("import.session.delete.failed", error: error) }
                }
                let accepted = Set(self.player.state.tracks.map(\.id))
                self.importedWaveforms.formUnion(result.tracks.map(\.id).filter { accepted.contains($0) })
                self.prepareUpcomingWaveform()
                self.sendState()
                completion()
            }
        }
    }

    private func sendState() {
        guard ready else { return }
        let state = player.state
        let library = LibrarySnapshot(tracks: state.tracks, favorites: state.favorites, playlists: state.playlists,
            importedFolderNames: Array(Set((state.importedFolders ?? []).map(\.name))).sorted(),
            favoriteDates: state.favoriteDates ?? [:],
            searchHistory: state.searchHistory ?? [], disliked: state.disliked ?? [])
        let listening = state.listening ?? [:]
        let snapshot = Snapshot(library: library == sentLibrary ? nil : library,
            listening: listening == sentListening ? nil : listening,
            openPlayer: openPlayerOnNextSnapshot, rescanning: rescanning, waveformBatch: waveformBatch,
            restoringBackup: restoringBackup, backupStatus: backupStatus,
            backupExcluded: backupExcluded, waveMP3BackupExcluded: waveMP3BackupExcluded,
            backupFoldersToReconnect: pendingLibraryRestore.map { Array(Set(($0.folders ?? []).map(\.name))).sorted() },
            bookmarks: state.queue.indices.contains(state.index) ? state.bookmarks?[state.queue[state.index]] ?? [] : [],
            segmentLoop: player.segmentLoop,
            queue: state.queue == sentQueue ? nil : state.queue, index: state.index, position: player.position, playing: player.playing,
            repeatMode: state.repeatMode ?? "off", shuffle: state.shuffle ?? false, canAdvance: player.canAdvance,
            preferences: player.preferences,
            equalizer: player.equalizer,
            importing: importing, recoverableImport: pendingImportSession != nil,
            message: importing ? "Import en cours…" : player.message)
        guard let json = try? JSONEncoder().encode(snapshot),
              let string = String(data: json, encoding: .utf8) else { return }
        openPlayerOnNextSnapshot = false
        sentLibrary = library
        sentQueue = state.queue
        sentListening = listening
        web.evaluateJavaScript("window.waveState(\(string))")
        if waveformRequest == nil, state.queue.indices.contains(state.index),
           state.queue[state.index] == requestedWaveformId {
            prepareUpcomingWaveform()
        }
    }
}

private struct WaveformBatch: Encodable {
    let total: Int
    var completed = 0
    var failed = 0
}

private struct LibrarySnapshot: Encodable, Equatable {
    let tracks: [LocalTrack]
    let favorites: Set<String>
    let playlists: [LocalPlaylist]
    let importedFolderNames: [String]
    let favoriteDates: [String: String]
    let searchHistory: [String]
    let disliked: Set<String>
}

private struct Snapshot: Encodable {
    let library: LibrarySnapshot?
    let listening: [String: LocalListeningStats]?
    let openPlayer: Bool
    let rescanning: Bool
    let waveformBatch: WaveformBatch?
    let restoringBackup: Bool
    let backupStatus: String?
    let backupExcluded: Bool
    let waveMP3BackupExcluded: Bool
    let backupFoldersToReconnect: [String]?
    let bookmarks: [LocalBookmark]
    let segmentLoop: LocalLoop?
    let queue: [String]?
    let index: Int
    let position: Double
    let playing: Bool
    let repeatMode: String
    let shuffle: Bool
    let canAdvance: Bool
    let preferences: LocalPreferences
    let equalizer: LocalEqualizer
    let importing: Bool
    let recoverableImport: Bool
    let message: String
}

private struct WaveformResult: Encodable {
    let id: String
    let peaks: [Float]?
}

private final class WaveAssets: NSObject, WKURLSchemeHandler {
    let library: LocalLibrary
    private let coverCache = NSCache<NSString, NSData>()
    init(library: LocalLibrary) {
        self.library = library
        coverCache.countLimit = 32
        coverCache.totalCostLimit = 8 * 1024 * 1024
    }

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
        let isCover = parts.count == 2 && parts[0] == "cover"
        let key = url.absoluteString as NSString
        let cached = isCover ? coverCache.object(forKey: key).map { $0 as Data } : nil
        guard let file, let data = cached
            ?? (try? Data(contentsOf: file)) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        if isCover { coverCache.setObject(data as NSData, forKey: key, cost: data.count) }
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
