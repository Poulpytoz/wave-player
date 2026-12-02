import UIKit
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
    private var openPlayerOnNextSnapshot = false
    private var importing = false
    private var rescanning = false
    private var restoringBackup = false
    private var backupStatus: String?
    private var waveformBatch: WaveformBatch?
    private var pendingWaveformIds: Set<String> = []
    private var pendingAudio: [URL] = []
    private weak var preferencesPicker: UIDocumentPickerViewController?
    private weak var restoreFoldersPicker: UIDocumentPickerViewController?
    private var pendingLibraryRestore: LibraryBackup?
    private weak var coverPicker: UIDocumentPickerViewController?
    private var coverTrackId: String?
    private let waveformQueue = OperationQueue()
    private var waveformRequest: (id: String, token: UUID)?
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
        case "ready": ready = true; sendState(); prepareUpcomingWaveform()
        case "import": showPicker(folders: false)
        case "importFolder": showPicker(folders: true)
        case "reconnectBackupFolders": showRestoreFoldersPicker()
        case "waveform": loadWaveform(id)
        case "generateMissingWaveforms": generateMissingWaveforms()
        case "statistics":
            if let data = try? JSONEncoder().encode(player.state.dailyListening ?? [:]),
               let json = String(data: data, encoding: .utf8) {
                web.evaluateJavaScript("window.waveStatistics?.(\(json))", completionHandler: nil)
            }
        case "exportPreferences": exportPreferences()
        case "importPreferences": importPreferences()
        case "exportLibrary": exportBackup(player.libraryBackup(), filename: "WavePlayer-Bibliotheque.json")
        case "deleteTracks":
            if let ids = data["ids"] as? [String] { confirmTrackDeletion(ids) }
        case "saveSearch", "removeSearch", "clearSearch":
            player.updateSearchHistory(data["query"] as? String ?? "", action: action)
        case "play":
            if player.play(id, in: data["queue"] as? [String] ?? [], preserveOrder: data["preserveOrder"] as? Bool == true),
               data["openPlayer"] as? Bool == true {
                openPlayerOnNextSnapshot = true
                sendState()
            }
        case "rescanTags": confirmRescan()
        case "pause": player.pause()
        case "resume": player.resume()
        case "previous": player.previous()
        case "next": player.next()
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
            scheduleWaveform(id)
        }
    }

    private func generateMissingWaveforms() {
        guard pendingWaveformIds.isEmpty, !player.state.tracks.isEmpty else { return }
        pendingWaveformIds = Set(player.state.tracks.map(\.id))
        waveformBatch = WaveformBatch(total: pendingWaveformIds.count)
        prepareUpcomingWaveform()
        sendState()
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
        while let id = pendingWaveformIds.first {
            if player.state.tracks.contains(where: { $0.id == id }) {
                scheduleWaveform(id)
                return
            }
            pendingWaveformIds.remove(id)
            waveformBatch?.completed += 1
        }
        while let id = importedWaveforms.first {
            if player.state.tracks.contains(where: { $0.id == id }) {
                scheduleWaveform(id)
                return
            }
            importedWaveforms.remove(id)
        }
    }

    private func scheduleWaveform(_ id: String) {
        guard waveformRequest?.id != id, let track = player.state.tracks.first(where: { $0.id == id }) else { return }
        waveformQueue.cancelAllOperations()
        let token = UUID()
        waveformRequest = (id, token)
        let library = player.library
        let operation = BlockOperation()
        operation.addExecutionBlock { [weak self, weak operation] in
            guard let operation, !operation.isCancelled else { return }
            let peaks = try? library.waveform(for: track, isCancelled: { operation.isCancelled })
            guard !operation.isCancelled else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.ready, self.waveformRequest?.token == token else { return }
                self.waveformRequest = nil
                let result = WaveformResult(id: id, peaks: peaks)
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
                    if peaks == nil { self.waveformBatch?.failed += 1 }
                }
                self.prepareUpcomingWaveform()
                if batchAdvanced { self.sendState() }
            }
        }
        waveformQueue.addOperation(operation)
    }

    private func deliverWaveform(_ result: WaveformResult) {
        guard ready, let data = try? JSONEncoder().encode(result),
              let json = String(data: data, encoding: .utf8) else { return }
        deliveredWaveformId = result.id
        web.evaluateJavaScript("window.wavePeaks(\(json))")
    }

    private func showPicker(folders: Bool) {
        guard !importing, !restoringBackup, presentedViewController == nil else { return }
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
            message: "Les copies locales et leurs signets seront supprimés de Wave Player. Les fichiers sources restent dans Fichiers.",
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
        if let selectedFolders, !selectedFolders.isEmpty {
            runImport(selectedFolders, completion: finish)
        } else if player.matchBackupEntries(backup).count == backup.entries.count {
            finish()
        } else {
            DispatchQueue.global(qos: .utility).async { [weak self] in
                let folders = Set((backup.folders ?? []).compactMap { $0.resolve() })
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    if folders.isEmpty { finish() }
                    else { self.runImport(Array(folders), completion: finish) }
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
        guard !importing, !restoringBackup, !pendingAudio.isEmpty else { return }
        let batch = pendingAudio
        pendingAudio.removeAll()
        runImport(batch) { [weak self] in self?.importAudio([]) }
    }

    private func runImport(_ batch: [URL], completion: @escaping () -> Void) {
        importing = true
        sendState()
        let library = player.library
        let existing = player.state.tracks
        DispatchQueue.global(qos: .userInitiated).async {
            let result = library.importDocuments(batch, existing: existing)
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.importing = false
                self.player.addImports(result.tracks, duplicates: result.duplicates, failures: result.failures,
                    recoveredDigests: result.recoveredDigests, folders: result.folders)
                let accepted = Set(self.player.state.tracks.map(\.id))
                self.importedWaveforms.formUnion(result.tracks.map(\.id).filter { accepted.contains($0) })
                self.prepareUpcomingWaveform()
                completion()
            }
        }
    }

    private func sendState() {
        guard ready else { return }
        let state = player.state
        let snapshot = Snapshot(tracks: state.tracks, favorites: state.favorites, playlists: state.playlists,
            openPlayer: openPlayerOnNextSnapshot, rescanning: rescanning, waveformBatch: waveformBatch,
            restoringBackup: restoringBackup, backupStatus: backupStatus,
            backupFoldersToReconnect: pendingLibraryRestore.map { Array(Set(($0.folders ?? []).map(\.name))).sorted() },
            favoriteDates: state.favoriteDates ?? [:],
            bookmarks: state.queue.indices.contains(state.index) ? state.bookmarks?[state.queue[state.index]] ?? [] : [],
            segmentLoop: player.segmentLoop,
            queue: state.queue, index: state.index, position: player.position, playing: player.playing,
            repeatMode: state.repeatMode ?? "off", shuffle: state.shuffle ?? false, canAdvance: player.canAdvance,
            listening: state.listening ?? [:],
            searchHistory: state.searchHistory ?? [],
            disliked: state.disliked ?? [],
            preferences: player.preferences,
            equalizer: player.equalizer,
            importing: importing, message: importing ? "Import en cours…" : player.message)
        guard let json = try? JSONEncoder().encode(snapshot),
              let string = String(data: json, encoding: .utf8) else { return }
        openPlayerOnNextSnapshot = false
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

private struct Snapshot: Encodable {
    let tracks: [LocalTrack]
    let favorites: Set<String>
    let playlists: [LocalPlaylist]
    let openPlayer: Bool
    let rescanning: Bool
    let waveformBatch: WaveformBatch?
    let restoringBackup: Bool
    let backupStatus: String?
    let backupFoldersToReconnect: [String]?
    let favoriteDates: [String: String]
    let bookmarks: [LocalBookmark]
    let segmentLoop: LocalLoop?
    let queue: [String]
    let index: Int
    let position: Double
    let playing: Bool
    let repeatMode: String
    let shuffle: Bool
    let canAdvance: Bool
    let listening: [String: LocalListeningStats]
    let searchHistory: [String]
    let disliked: Set<String>
    let preferences: LocalPreferences
    let equalizer: LocalEqualizer
    let importing: Bool
    let message: String
}

private struct WaveformResult: Encodable {
    let id: String
    let peaks: [Float]?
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
