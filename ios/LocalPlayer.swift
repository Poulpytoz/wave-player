import AVFoundation
import MediaPlayer
import UIKit

struct PreparedSelection {
    let id: String
    let audio: AVAudioPlayer?
    let equalized: (any EngineAudioPlaying)?
    let image: UIImage?
}

final class LocalPlayer: NSObject, AVAudioPlayerDelegate {
    let library: LocalLibrary
    private(set) var state: LocalIndex
    private(set) var message = ""
    private var audio: AVAudioPlayer?
    private var fadingAudio: AVAudioPlayer?
    private var fadeEndTimer: Timer?
    private var scheduledAudio: (id: String, player: AVAudioPlayer)?
    private var replayGainCache: [String: LocalReplayGain] = [:]
    private(set) var segmentLoop: LocalLoop?
    private let audioPreparationQueue = DispatchQueue(label: "wave.audio-preparation", qos: .userInitiated)
    private let selectionPreparationQueue = OperationQueue()
    private var audioPreparation: (id: String, token: UUID)?
    private var preparedAudio: AVAudioPlayer?
    private var preparedArtwork: (id: String, image: UIImage)?
    private var selectedPreparation: PreparedSelection?
    private var selectionPreparation: BlockOperation?
    private var equalizedAudio: (any EngineAudioPlaying)?
    private var resumeAfterInterruption = false
    private var disconnectedHeadphones: Set<String> = []
    private static let headphonePorts: Set<AVAudioSession.Port> = [.headphones, .bluetoothA2DP, .bluetoothLE, .bluetoothHFP]
    private var timer: Timer?
    private var userPaused = false
    private var artwork: MPMediaItemArtwork?
    private var countedCurrentPlay = false
    private var listenedSeconds = 0.0
    private var previousTick = Date()
    private var lastStatisticsDay: String?
    var changed: (() -> Void)?
    var progress: ((Double) -> Void)?
    var playing: Bool { equalizedAudio?.playing ?? (audio?.isPlaying == true) }
    var equalizer: LocalEqualizer { state.equalizer ?? LocalEqualizer() }
    var preferences: LocalPreferences { state.preferences ?? LocalPreferences() }
    var canAdvance: Bool { upcomingIndex != nil }
    var upcomingTrackId: String? {
        upcomingIndex.map { state.queue[$0] }
    }
    var previousTrackId: String? {
        state.index > 0 && state.queue.indices.contains(state.index) ? state.queue[state.index - 1] : nil
    }

    func hasPreparedAudio(for id: String) -> Bool {
        !equalizer.enabled && audioPreparation?.id == id && preparedAudio != nil && preparedAudio !== scheduledAudio?.player
    }

    func skipTrack(previous: Bool, prepared: PreparedSelection) {
        selectedPreparation = prepared
        defer { selectedPreparation = nil }
        if previous { self.previous() } else { next() }
    }
    func skipTrack(to index: Int, prepared: PreparedSelection) {
        guard state.queue.indices.contains(index), state.queue[index] == prepared.id else { return }
        selectedPreparation = prepared
        defer { selectedPreparation = nil }
        _ = manualJump(to: index)
    }
    private var upcomingIndex: Int? {
        if state.queue.indices.contains(state.index + 1) { return state.index + 1 }
        return state.repeatMode == "all" && !state.queue.isEmpty ? 0 : nil
    }
    var position: Double { equalizedAudio?.position ?? audio?.currentTime ?? state.position }
    private var current: LocalTrack? {
        guard state.queue.indices.contains(state.index) else { return nil }
        return state.tracks.first { $0.id == state.queue[state.index] }
    }

    init(library: LocalLibrary) throws {
        self.library = library
        state = try library.load()
        super.init()
        if current != nil {
            listenedSeconds = state.currentPlaySeconds ?? 0
            countedCurrentPlay = state.currentPlayCounted ?? false
        }
        if !state.tracks.isEmpty && library.canCleanUnindexedMedia { library.cleanUnindexedMedia(state) }
        UIApplication.shared.isIdleTimerDisabled = preferences.keepScreenOn
        configureCommands()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(interruption(_:)), name: AVAudioSession.interruptionNotification, object: nil)
        center.addObserver(self, selector: #selector(routeChanged(_:)), name: AVAudioSession.routeChangeNotification, object: nil)
        center.addObserver(self, selector: #selector(saveOnBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(saveOnBackground), name: UIApplication.willTerminateNotification, object: nil)
        if let track = current { artwork = loadArtwork(track) }
        publish()
    }

    @objc private func saveOnBackground() { persist() }

    private func persist() {
        rememberLongTrackPosition()
        state.position = position
        state.currentPlaySeconds = listenedSeconds
        state.currentPlayCounted = countedCurrentPlay
        do {
            try library.save(state)
        } catch {
            DiagnosticLog.shared.record("library.save.failed", error: error)
            message = "Impossible d’enregistrer la bibliothèque."
            changed?()
        }
    }

    func prepareLegacyRollback() throws {
        rememberLongTrackPosition()
        state.position = position
        state.currentPlaySeconds = listenedSeconds
        state.currentPlayCounted = countedCurrentPlay
        try library.save(state)
        try library.prepareLegacyRollback(state)
    }

    private func rememberLongTrackPosition() {
        guard let track = current, track.duration >= 1200 else { return }
        let seconds = position
        if seconds >= 10, seconds < track.duration - 10 {
            if state.longTrackPositions == nil { state.longTrackPositions = [:] }
            state.longTrackPositions?[track.id] = seconds
        } else {
            state.longTrackPositions?.removeValue(forKey: track.id)
        }
    }

    @discardableResult
    func addImports(_ tracks: [LocalTrack], failures: [String],
                    folders: [ImportedFolder], previouslySaved: Int = 0, cancelled: Bool = false,
                    updated: [LocalTrack] = [], moved: [RelocatedTrack] = [],
                    missing: Set<String> = []) -> Bool {
        let original = state
        state.tracks += tracks
        let changedTracks = Dictionary((updated + moved.map(\.track)).map { ($0.id, $0) },
                                 uniquingKeysWith: { _, latest in latest })
        var invalidated: [String] = []
        for index in state.tracks.indices {
            let old = state.tracks[index]
            if let next = changedTracks[old.id] {
                if old.size != next.size || old.sourceModifiedAt != next.sourceModifiedAt && old.sourceModifiedAt != nil {
                    invalidated.append(old.id)
                }
                state.tracks[index] = next
            } else if missing.contains(old.id) {
                state.tracks[index].unavailable = true
            }
        }
        if !folders.isEmpty {
            var saved = Dictionary((state.importedFolders ?? []).map { ($0.path, $0) }, uniquingKeysWith: { first, _ in first })
            for folder in folders { saved[folder.path] = folder }
            state.importedFolders = saved.values.sorted { $0.path < $1.path }
        }
        state.position = position
        var previousReferences: [(String, Data)] = []
        do {
            for move in moved {
                previousReferences.append((move.track.id, try library.replaceReference(for: move)))
            }
            try library.save(state)
            message = (cancelled ? "Import interrompu. " : "") + "\(previouslySaved + tracks.count) morceau(x) importé(s)."
            if !failures.isEmpty {
                message += " Échec pour \(failures.count) fichier(s) : " + failures.prefix(4).joined(separator: " · ")
                if failures.count > 4 { message += " · et \(failures.count - 4) autre(s)." }
            }
            if !updated.isEmpty || !moved.isEmpty || !missing.isEmpty {
                message += " \(updated.count) actualisé(s), \(moved.count) déplacé(s), \(missing.count) indisponible(s)."
            }
            invalidated.forEach { library.invalidateWaveform($0) }
        } catch {
            for (id, data) in previousReferences.reversed() {
                do { try library.restoreReference(data, id: id) }
                catch { DiagnosticLog.shared.record("import.reference.rollback.failed", error: error) }
            }
            state = original
            tracks.forEach { library.discard($0) }
            message = "Import annulé : impossible d’enregistrer l’index."
            changed?()
            return false
        }
        changed?()
        return true
    }

    func markFoldersUnavailable(_ names: Set<String>) {
        guard !names.isEmpty else { return }
        let original = state
        for index in state.tracks.indices where names.contains(state.tracks[index].libraryFolderName)
            && state.tracks[index].libraryFolderId == "folder:" + state.tracks[index].libraryFolderName {
            state.tracks[index].unavailable = true
        }
        do { try library.save(state) }
        catch {
            state = original
            DiagnosticLog.shared.record("library.save.failed", error: error)
        }
        changed?()
    }

    func favorite(_ id: String, on: Bool) {
        guard state.tracks.contains(where: { $0.id == id }) else { return }
        if on {
            let inserted = state.favorites.insert(id).inserted
            if inserted {
                if state.favoriteDates == nil { state.favoriteDates = [:] }
                state.favoriteDates?[id] = ISO8601DateFormatter().string(from: Date())
            }
            state.disliked?.remove(id)
        } else {
            state.favorites.remove(id)
            state.favoriteDates?.removeValue(forKey: id)
        }
        persist()
        changed?()
    }

    func dislike(_ id: String, on: Bool) {
        guard state.tracks.contains(where: { $0.id == id }) else { return }
        var disliked = state.disliked ?? []
        if on {
            disliked.insert(id)
            state.favorites.remove(id)
            state.favoriteDates?.removeValue(forKey: id)
        } else {
            disliked.remove(id)
        }
        state.disliked = disliked
        persist()
        changed?()
    }

    func updateSearchHistory(_ value: String, action: String) {
        let query = String(value.trimmingCharacters(in: .whitespacesAndNewlines).prefix(160))
        var history = state.searchHistory ?? []
        switch action {
        case "saveSearch":
            guard !query.isEmpty else { return }
            history.removeAll { $0.compare(query, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame }
            history.insert(query, at: 0)
            history = Array(history.prefix(30))
        case "removeSearch": history.removeAll { $0 == query }
        case "clearSearch": history.removeAll()
        default: return
        }
        guard history != (state.searchHistory ?? []) else { return }
        state.searchHistory = history
        persist()
        changed?()
    }

    func savePlaylist(_ name: String) {
        guard !name.isEmpty, !state.queue.isEmpty else { return }
        let date = ISO8601DateFormatter().string(from: Date())
        state.playlists.append(LocalPlaylist(id: UUID().uuidString, name: String(name.prefix(100)),
            trackIds: state.queue, createdAt: date, updatedAt: date))
        persist()
        changed?()
    }

    func enqueue(_ id: String, next: Bool) {
        guard state.tracks.contains(where: { $0.id == id }) else { return }
        let insertion = next ? min(state.index + 1, state.queue.count) : state.queue.count
        state.queue.insert(id, at: insertion)
        if next {
            state.unshuffledQueue?.insert(id, at: 0)
        } else {
            state.unshuffledQueue?.append(id)
        }
        persist()
        publish()
    }

    func editQueue(at index: Int, moveTo destination: Int?, expectedId: String) {
        guard index > state.index, state.queue.indices.contains(index), state.queue[index] == expectedId else { return }
        if let destination {
            guard destination > state.index, state.queue.indices.contains(destination), index != destination else { return }
            let track = state.queue.remove(at: index)
            state.queue.insert(track, at: destination)
        } else {
            state.queue.remove(at: index)
        }
        persist()
        publish()
    }

    func addBookmark(at seconds: Double) {
        guard let track = current, seconds.isFinite, (0...track.duration).contains(seconds) else { return }
        var bookmarks = state.bookmarks?[track.id] ?? []
        guard bookmarks.count < 100, !bookmarks.contains(where: { abs($0.seconds - seconds) < 0.25 }) else { return }
        bookmarks.append(LocalBookmark(id: UUID().uuidString, seconds: seconds))
        if state.bookmarks == nil { state.bookmarks = [:] }
        state.bookmarks?[track.id] = bookmarks.sorted { $0.seconds < $1.seconds }
        persist()
        publish()
    }

    func removeBookmark(_ id: String) {
        guard let track = current else { return }
        state.bookmarks?[track.id]?.removeAll { $0.id == id }
        persist()
        publish()
    }

    func setSegmentLoop(start: Double, end: Double) {
        guard let track = current, start.isFinite, end.isFinite, start >= 0,
              end <= track.duration, end - start >= 1 else { return }
        segmentLoop = LocalLoop(start: start, end: end)
        seek(start)
        if playing { startTimer() }
    }

    func clearSegmentLoop() {
        segmentLoop = nil
        if playing { startTimer() }
        publish()
    }

    func enqueueSelection(_ ids: [String]) {
        let known = Set(state.tracks.map(\.id))
        let tracks = ids.filter { known.contains($0) }
        guard !tracks.isEmpty else { return }
        state.queue.append(contentsOf: tracks)
        state.unshuffledQueue?.append(contentsOf: tracks)
        persist()
        publish()
    }

    func libraryBackup() -> LibraryBackup {
        let entries = state.tracks.map { track in
            LibraryBackupEntry(id: track.id, path: track.relPath, size: track.size,
                favorite: state.favorites.contains(track.id), favoriteDate: state.favoriteDates?[track.id],
                listening: state.listening?[track.id], bookmarks: state.bookmarks?[track.id] ?? [], digest: track.contentDigest)
        }
        var folders = state.importedFolders ?? []
        let names = Set(folders.map(\.name))
        let oldFolders = Set(state.tracks.filter { $0.libraryFolderId.hasPrefix("folder:") }.map(\.libraryFolderName))
        folders += oldFolders.subtracting(names).sorted().map { ImportedFolder(path: $0, bookmark: nil) }
        return LibraryBackup(version: 1, entries: entries, playlists: state.playlists, folders: folders)
    }

    func matchBackupEntries(_ backup: LibraryBackup) -> [String: String] {
        var matches: [String: String] = [:]
        var assigned = Set<String>()
        let byPath = Dictionary(grouping: state.tracks, by: \.relPath)
        let byFilename = Dictionary(grouping: state.tracks) { ($0.relPath as NSString).lastPathComponent }
        let byId = Dictionary(state.tracks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let byDigest = Dictionary(grouping: state.tracks.compactMap { track in
            track.contentDigest.map { ($0, track) }
        }, by: { $0.0 })
        for entry in backup.entries {
            let exact = byPath[entry.path]?.filter { $0.size == entry.size } ?? []
            let filename = (entry.path as NSString).lastPathComponent
            let candidates = exact.isEmpty && entry.path == filename
                ? (byFilename[filename]?.filter { $0.size == entry.size } ?? []) : exact
            let compatible = candidates.filter { candidate in
                !assigned.contains(candidate.id) &&
                (entry.digest == nil || candidate.contentDigest == nil || candidate.contentDigest == entry.digest)
            }
            let original = byId[entry.id].flatMap { assigned.contains($0.id) ? nil : $0 }
            let pathMatch = compatible.count == 1 ? compatible.first : nil
            let digestMatches = (entry.digest.flatMap { byDigest[$0] } ?? [])
                .map { $0.1 }.filter { !assigned.contains($0.id) }
            let track = original ?? pathMatch ?? (digestMatches.count == 1 ? digestMatches.first : nil)
            guard let track else { continue }
            matches[entry.id] = track.id
            assigned.insert(track.id)
        }
        return matches
    }

    func restoreLibraryBackup(_ backup: LibraryBackup) {
        guard backup.version == 1 else { return }
        let matches = matchBackupEntries(backup)
        let byId = Dictionary(state.tracks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var next = state
        for entry in backup.entries {
            guard let id = matches[entry.id], let track = byId[id] else { continue }
            if entry.favorite {
                next.favorites.insert(track.id)
                next.disliked?.remove(track.id)
                if let date = entry.favoriteDate {
                    if next.favoriteDates == nil { next.favoriteDates = [:] }
                    let existingDate = next.favoriteDates?[track.id] ?? ""
                    next.favoriteDates?[track.id] = max(existingDate, date)
                }
            }
            if let stats = entry.listening, stats.playCount >= 0, stats.totalSeconds.isFinite, stats.totalSeconds >= 0 {
                if next.listening == nil { next.listening = [:] }
                let existing = next.listening?[track.id]
                next.listening?[track.id] = LocalListeningStats(trackId: track.id,
                    playCount: max(stats.playCount, existing?.playCount ?? 0),
                    lastPlayedAt: max(stats.lastPlayedAt, existing?.lastPlayedAt ?? ""),
                    totalSeconds: max(stats.totalSeconds, existing?.totalSeconds ?? 0))
            }
            var bookmarks = next.bookmarks?[track.id] ?? []
            for bookmark in entry.bookmarks where bookmarks.count < 100
                && bookmark.seconds.isFinite && (0...track.duration).contains(bookmark.seconds)
                && !bookmarks.contains(where: { abs($0.seconds - bookmark.seconds) < 0.25 }) {
                bookmarks.append(LocalBookmark(id: UUID().uuidString, seconds: bookmark.seconds))
            }
            if !bookmarks.isEmpty {
                if next.bookmarks == nil { next.bookmarks = [:] }
                next.bookmarks?[track.id] = bookmarks.sorted { $0.seconds < $1.seconds }
            }
        }
        for playlist in backup.playlists {
            let ids = playlist.trackIds.compactMap { matches[$0] }
            guard !ids.isEmpty || playlist.trackIds.isEmpty else { continue }
            if let existing = next.playlists.firstIndex(where: { $0.id == playlist.id }) {
                let previous = next.playlists[existing]
                let restored = Set(ids)
                let extras = previous.trackIds.filter { !restored.contains($0) }
                next.playlists[existing] = LocalPlaylist(id: previous.id, name: previous.name,
                    trackIds: ids + extras, createdAt: previous.createdAt,
                    updatedAt: max(previous.updatedAt, playlist.updatedAt))
            } else {
                next.playlists.append(LocalPlaylist(id: playlist.id, name: String(playlist.name.prefix(100)),
                    trackIds: ids, createdAt: playlist.createdAt, updatedAt: playlist.updatedAt))
            }
        }
        if matches.isEmpty && !backup.entries.isEmpty {
            message = state.tracks.isEmpty
                ? "Aucun fichier audio dans Wave Player. Importe les morceaux d’origine, puis relance la restauration."
                : "Aucun morceau de la sauvegarde ne correspond aux fichiers importés. Vérifie que tu as importé les fichiers d’origine."
            changed?()
            return
        }
        next.position = position
        do {
            try library.save(next)
            state = next
            let missing = backup.entries.count - matches.count
            message = "Sauvegarde appliquée à \(matches.count) titre(s) sur \(backup.entries.count)."
            if missing > 0 { message += " \(missing) titre(s) introuvable(s)." }
        } catch { message = "Impossible d’enregistrer la restauration." }
        publish()
    }

    func deleteTracks(_ ids: [String]) {
        let removed = Set(ids)
        let tracks = state.tracks.filter { removed.contains($0.id) }
        guard !tracks.isEmpty else { return }
        let removesCurrent = current.map { removed.contains($0.id) } ?? false
        var next = state
        next.tracks.removeAll { removed.contains($0.id) }
        next.favorites.subtract(removed)
        next.disliked?.subtract(removed)
        for id in removed {
            next.favoriteDates?.removeValue(forKey: id)
            next.listening?.removeValue(forKey: id)
            next.bookmarks?.removeValue(forKey: id)
            next.longTrackPositions?.removeValue(forKey: id)
        }
        next.playlists = next.playlists.map { playlist in
            LocalPlaylist(id: playlist.id, name: playlist.name, trackIds: playlist.trackIds.filter { !removed.contains($0) },
                createdAt: playlist.createdAt, updatedAt: playlist.updatedAt)
        }
        next.index = next.queue.prefix(next.index).filter { !removed.contains($0) }.count
        next.queue.removeAll { removed.contains($0) }
        next.unshuffledQueue?.removeAll { removed.contains($0) }
        next.index = min(next.index, max(0, next.queue.count - 1))
        next.position = removesCurrent ? 0 : position
        if removesCurrent {
            next.currentPlaySeconds = nil
            next.currentPlayCounted = nil
        }
        do {
            try library.save(next)
            if removesCurrent {
                stopCrossfade()
                cancelScheduledAudio()
                stopTimer()
                audio?.stop()
                equalizedAudio?.stop(at: 0)
                audio = nil
                equalizedAudio = nil
                disconnectedHeadphones.removeAll()
                resumeAfterInterruption = false
                segmentLoop = nil
                artwork = nil
                listenedSeconds = 0
                countedCurrentPlay = false
            }
            state = next
            tracks.forEach { library.discard($0); replayGainCache.removeValue(forKey: $0.id) }
            message = "\(tracks.count) morceau(x) supprimé(s) de Wave Player."
        } catch { message = "Impossible de supprimer les morceaux." }
        publish()
    }

    func setPreference(_ key: String, enabled: Bool) {
        var settings = preferences
        switch key {
        case "resumeHeadphones":
            settings.resumeHeadphones = enabled
        case "keepScreenOn": settings.keepScreenOn = enabled
        case "lockScreenArtwork": settings.lockScreenArtwork = enabled
        case "coverBackdrop": settings.coverBackdrop = enabled
        case "manualCrossfade": settings.manualCrossfade = enabled
        case "hideShortTracks": settings.hideShortTracks = enabled
        case "gapless": settings.gapless = enabled
        case "experimentalUnifiedAudio": settings.experimentalUnifiedAudio = enabled
        default: return
        }
        applyPreferences(settings)
    }

    func applyPreferences(_ imported: LocalPreferences) {
        var settings = imported
        let engineChanged = settings.experimentalUnifiedAudio != preferences.experimentalUnifiedAudio
        if let percentage = settings.countedAfterPercent, ![25, 50, 75, 90].contains(percentage) {
            settings.countedAfterPercent = nil
        }
        if let seconds = settings.crossfadeSeconds, ![0, 2, 4, 6, 8].contains(seconds) {
            settings.crossfadeSeconds = nil
        }
        if let mode = settings.replayGainMode, !["off", "track", "album"].contains(mode) {
            settings.replayGainMode = nil
        }
        if settings.gapless != preferences.gapless || settings.crossfadeSeconds != preferences.crossfadeSeconds {
            cancelScheduledAudio()
        }
        if (settings.crossfadeSeconds ?? 0) == 0 { stopCrossfade() }
        if !settings.resumeHeadphones { disconnectedHeadphones.removeAll() }
        let wasPlaying = engineChanged && playing
        let savedPosition = engineChanged ? position : 0
        if engineChanged {
            stopCrossfade()
            cancelScheduledAudio()
            equalizedAudio?.stop(at: savedPosition)
            equalizedAudio = nil
            audio?.stop()
            audio = nil
            state.position = savedPosition
        }
        state.preferences = settings
        if wasPlaying { resume(); return }
        if let track = current {
            let volume = playbackVolume(for: track)
            if fadingAudio == nil { audio?.volume = volume }
            equalizedAudio?.setVolume(volume)
        }
        UIApplication.shared.isIdleTimerDisabled = settings.keepScreenOn
        persist()
        publish()
    }

    func setListeningThreshold(_ percentage: Int) {
        guard [25, 50, 75, 90].contains(percentage) else { return }
        var settings = preferences
        settings.countedAfterPercent = percentage
        applyPreferences(settings)
    }

    func setCrossfadeDuration(_ seconds: Int) {
        guard [0, 2, 4, 6, 8].contains(seconds) else { return }
        var settings = preferences
        settings.crossfadeSeconds = seconds
        applyPreferences(settings)
    }

    func setReplayGainMode(_ mode: String) {
        guard ["off", "track", "album"].contains(mode) else { return }
        var settings = preferences
        settings.replayGainMode = mode
        cancelScheduledAudio()
        applyPreferences(settings)
    }

    func setPlaybackVolume(_ volume: Float) {
        guard volume.isFinite else { return }
        var settings = preferences
        settings.playbackVolume = max(0, min(1, volume))
        applyPreferences(settings)
    }

    private func playbackVolume(for track: LocalTrack) -> Float {
        let level = max(0, min(1, preferences.playbackVolume ?? 1))
        guard let mode = preferences.replayGainMode, mode != "off" else { return level }
        let gain = track.replayGain ?? replayGainCache[track.id] ?? (try? library.audioSource(track)).map { source in
            withExtendedLifetime(source) { LocalReplayGain(url: source.url) }
        }
        guard let gain else { return level }
        replayGainCache[track.id] = gain
        return level * Float(min(1, pow(10, gain.decibels(mode: mode) / 20)))
    }

    @discardableResult
    func play(_ id: String, in queue: [String], preserveOrder: Bool = false, prepared: PreparedSelection? = nil) -> Bool {
        let known = Set(state.tracks.map(\.id))
        guard known.contains(id) else { return false }
        selectedPreparation = prepared
        defer { selectedPreparation = nil }
        rememberLongTrackPosition()
        let previousState = state
        var uniqueQueue = Set<String>()
        state.queue = queue.filter { known.contains($0) && uniqueQueue.insert($0).inserted }
        if !state.queue.contains(id) { state.queue.insert(id, at: 0) }
        if preserveOrder { state.shuffle = false }
        if state.shuffle == true {
            state.unshuffledQueue = state.queue
            if let first = state.queue.firstIndex(of: id) { state.queue.remove(at: first) }
            state.queue = [id] + state.queue.shuffled()
        } else {
            state.unshuffledQueue = nil
        }
        return jump(to: state.queue.firstIndex(of: id) ?? 0, startAt: state.longTrackPositions?[id] ?? 0,
                    rememberCurrent: false, rollbackState: previousState, startPlaybackOverride: true)
    }

    func prepareSelection(_ id: String, completion: @escaping (PreparedSelection?) -> Void) {
        guard let track = state.tracks.first(where: { $0.id == id }) else { completion(nil); return }
        let library = self.library
        let settings = equalizer
        let experimental = preferences.experimentalUnifiedAudio == true
        selectionPreparation?.cancel()
        selectionPreparationQueue.maxConcurrentOperationCount = 1
        selectionPreparationQueue.qualityOfService = .userInitiated
        let operation = BlockOperation()
        selectionPreparation = operation
        operation.addExecutionBlock { [weak operation] in
            guard let operation, !operation.isCancelled else { return }
            autoreleasepool {
            let equalized = Self.makeEngine(library: library, track: track, settings: settings,
                                            experimental: experimental)
            guard !operation.isCancelled else { return }
            let audio = equalized == nil ? (try? library.makeAudioPlayer(track)) : nil
            // Artwork is loaded after playback starts; it must not delay a selected track.
            let selection = audio != nil || equalized != nil ? PreparedSelection(id: id, audio: audio, equalized: equalized, image: nil) : nil
            DispatchQueue.main.async {
                guard !operation.isCancelled else { return }
                completion(selection)
            }
            }
        }
        selectionPreparationQueue.addOperation(operation)
    }

    private static func makeEngine(library: LocalLibrary, track: LocalTrack, settings: LocalEqualizer,
                                   experimental: Bool) -> (any EngineAudioPlaying)? {
        guard experimental || settings.enabled else { return nil }
        do {
            let source = try library.audioSource(track)
            if experimental {
                do { return try UnifiedAudioPlayer(source: source, settings: settings) }
                catch { DiagnosticLog.shared.record("audio.unified.open.failed", error: error) }
            }
            if settings.enabled { return try EqualizedAudioPlayer(source: source, settings: settings) }
        } catch { DiagnosticLog.shared.record("audio.engine.open.failed", error: error) }
        return nil
    }

    func reportUnavailableTrack(_ id: String) {
        guard let track = state.tracks.first(where: { $0.id == id }) else { return }
        message = "Lecture impossible pour « \(track.title) »."
        if track.referencedAudio == true { message += " Vérifie que le fichier d’origine est accessible dans Fichiers." }
        publish()
    }

    func applyScannedTags(_ scanned: [LocalTrack], original: [LocalTrack]) {
        let previous = Dictionary(uniqueKeysWithValues: original.map { ($0.id, $0) })
        let refreshed = Dictionary(uniqueKeysWithValues: scanned.map { ($0.id, $0) })
        var count = 0
        for index in state.tracks.indices {
            let track = state.tracks[index]
            guard let before = previous[track.id], let after = refreshed[track.id],
                  track.title == before.title, track.artist == before.artist, track.album == before.album,
                  track.albumArtist == before.albumArtist, track.genre == before.genre, track.trackNo == before.trackNo else { continue }
            guard track.title != after.title || track.artist != after.artist || track.album != after.album ||
                  track.albumArtist != after.albumArtist || track.genre != after.genre || track.trackNo != after.trackNo else { continue }
            state.tracks[index].title = after.title
            state.tracks[index].artist = after.artist
            state.tracks[index].album = after.album
            state.tracks[index].albumArtist = after.albumArtist
            state.tracks[index].genre = after.genre
            state.tracks[index].trackNo = after.trackNo
            count += 1
        }
        message = "\(count) titre(s) mis à jour."
        persist()
        publish()
    }

    func setRepeat(_ mode: String) {
        guard ["off", "all", "one", "stop"].contains(mode) else { return }
        state.repeatMode = mode
        persist()
        publish()
    }

    func addToPlaylist(_ id: String, playlistId: String, name: String) {
        addToPlaylist([id], playlistId: playlistId, name: name)
    }

    func addToPlaylist(_ ids: [String], playlistId: String, name: String) {
        let known = Set(state.tracks.map(\.id))
        var seen = Set<String>()
        let selected = ids.filter { known.contains($0) && seen.insert($0).inserted }
        guard !selected.isEmpty else { return }
        let date = ISO8601DateFormatter().string(from: Date())
        var next = state
        let added: Int
        if !playlistId.isEmpty {
            guard let index = next.playlists.firstIndex(where: { $0.id == playlistId }) else { return }
            let playlist = next.playlists[index]
            let existing = Set(playlist.trackIds)
            let additions = selected.filter { !existing.contains($0) }
            guard !additions.isEmpty else {
                message = "La playlist contient déjà les titres sélectionnés."
                changed?()
                return
            }
            added = additions.count
            next.playlists[index] = LocalPlaylist(id: playlist.id, name: playlist.name,
                trackIds: playlist.trackIds + additions, createdAt: playlist.createdAt, updatedAt: date)
        } else {
            let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !title.isEmpty else { return }
            added = selected.count
            next.playlists.append(LocalPlaylist(id: UUID().uuidString, name: String(title.prefix(100)),
                trackIds: selected, createdAt: date, updatedAt: date))
        }
        next.position = position
        do {
            try library.save(next)
            state = next
            message = "\(added) titre(s) ajouté(s) à la playlist."
        } catch {
            message = "Impossible d’enregistrer la playlist."
        }
        changed?()
    }

    func editPlaylist(_ id: String, action: String, name: String, entry: Int?, destination: Int?, expectedId: String) {
        guard let index = state.playlists.firstIndex(where: { $0.id == id }) else { return }
        let playlist = state.playlists[index]
        var title = playlist.name
        var trackIds = playlist.trackIds
        switch action {
        case "rename":
            title = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
            guard !title.isEmpty, title != playlist.name else { return }
        case "removeTrack", "moveTrack":
            guard let entry, trackIds.indices.contains(entry), trackIds[entry] == expectedId else { return }
            if action == "moveTrack" {
                guard let destination, trackIds.indices.contains(destination), entry != destination else { return }
                let track = trackIds.remove(at: entry)
                trackIds.insert(track, at: destination)
            } else {
                trackIds.remove(at: entry)
            }
        case "delete":
            state.playlists.remove(at: index)
            persist()
            changed?()
            return
        default: return
        }
        state.playlists[index] = LocalPlaylist(id: id, name: title, trackIds: trackIds,
            createdAt: playlist.createdAt, updatedAt: ISO8601DateFormatter().string(from: Date()))
        persist()
        changed?()
    }

    func editTrack(_ id: String, title: String, artist: String, album: String, albumArtist: String, genre: String) {
        guard let index = state.tracks.firstIndex(where: { $0.id == id }) else { return }
        func clean(_ value: String) -> String {
            String(value.trimmingCharacters(in: .whitespacesAndNewlines).prefix(250))
        }
        guard !clean(title).isEmpty else { return }
        state.tracks[index].title = clean(title)
        state.tracks[index].artist = clean(artist).isEmpty ? "Artiste inconnu" : clean(artist)
        state.tracks[index].album = clean(album).isEmpty ? "Album inconnu" : clean(album)
        state.tracks[index].albumArtist = clean(albumArtist).isEmpty ? state.tracks[index].artist : clean(albumArtist)
        state.tracks[index].genre = String(genre.prefix(500)).split(separator: ",").map { clean(String($0)) }.filter { !$0.isEmpty }
        persist()
        publish()
    }

    func changeCover(_ id: String, jpeg: Data) throws {
        guard let index = state.tracks.firstIndex(where: { $0.id == id }) else { return }
        try jpeg.write(to: library.coverURL(id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        state.tracks[index].coverUrl = "/cover/" + id + "?v=" + UUID().uuidString
        if preparedArtwork?.id == id { preparedArtwork = nil }
        if current?.id == id, let image = UIImage(data: jpeg) {
            artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
        }
        persist()
        publish()
    }

    func setEqualizer(enabled: Bool, preamp: Float, gains: [Float], toneEnabled: Bool? = nil,
                      bass: Float? = nil, treble: Float? = nil, limiter: Bool? = nil) {
        guard gains.count == LocalEqualizer.frequencies.count, preamp.isFinite, gains.allSatisfy({ $0.isFinite }),
              (bass ?? 0).isFinite, (treble ?? 0).isFinite else { return }
        let settings = LocalEqualizer(enabled: enabled, preamp: max(-18, min(6, preamp)),
            gains: gains.map { max(-12, min(12, $0)) }, toneEnabled: toneEnabled,
            bass: bass.map { max(-12, min(12, $0)) }, treble: treble.map { max(-12, min(12, $0)) },
            limiter: limiter)
        let previous = equalizer
        state.equalizer = settings
        if previous.enabled != enabled {
            stopCrossfade()
            cancelScheduledAudio()
            let wasPlaying = playing
            let seconds = position
            equalizedAudio?.stop(at: seconds)
            equalizedAudio = nil
            audio?.stop()
            audio = nil
            state.position = seconds
            if wasPlaying { resume(); return }
        } else {
            equalizedAudio?.configure(settings)
        }
        persist()
        publish()
    }

    func shuffleTracks(_ ids: [String]) {
        let known = Set(state.tracks.map(\.id))
        var seen = Set<String>()
        let tracks = ids.filter { known.contains($0) && seen.insert($0).inserted }
        guard !tracks.isEmpty, let current, state.queue.indices.contains(state.index) else { return }
        let played = Array(state.queue.prefix(state.index + 1))
        let playedIds = Set(played)
        if state.shuffle != true { state.unshuffledQueue = state.queue }
        state.shuffle = true
        state.queue = played + tracks.filter { !playedIds.contains($0) }.shuffled()
        persist()
        publish()
    }

    func setShuffle(_ enabled: Bool) {
        guard enabled != (state.shuffle ?? false) else { return }
        state.shuffle = enabled
        if state.queue.indices.contains(state.index) {
            let played = Array(state.queue.prefix(state.index + 1))
            let upcoming = Array(state.queue.dropFirst(state.index + 1))
            if enabled {
                state.unshuffledQueue = state.queue
                let playedIds = Set(played)
                var seen = Set<String>()
                state.queue = played + upcoming.filter { !playedIds.contains($0) && seen.insert($0).inserted }.shuffled()
            } else if let original = state.unshuffledQueue {
                var remaining: [String: Int] = [:]
                for id in upcoming { remaining[id, default: 0] += 1 }
                let restored = original.filter { id in
                    guard let count = remaining[id], count > 0 else { return false }
                    remaining[id] = count - 1
                    return true
                }
                let extras = upcoming.filter { id in
                    guard let count = remaining[id], count > 0 else { return false }
                    remaining[id] = count - 1
                    return true
                }
                state.queue = played + restored + extras
            }
        }
        if !enabled { state.unshuffledQueue = nil }
        persist()
        publish()
    }

    @discardableResult
    func next() -> Bool {
        guard let upcomingIndex else { return false }
        return manualJump(to: upcomingIndex)
    }

    @discardableResult
    func jump(to index: Int, startAt: Double = 0, rememberCurrent: Bool = true,
              rollbackState: LocalIndex? = nil, startPlaybackOverride: Bool? = nil) -> Bool {
        guard state.queue.indices.contains(index) else { return false }
        if rememberCurrent { rememberLongTrackPosition() }
        let previousState = rollbackState ?? state
        let previousAudio = audio
        let previousEqualized = equalizedAudio
        let previousLoop = segmentLoop
        let previousArtwork = artwork
        let wasPlaying = startPlaybackOverride ?? !userPaused
        segmentLoop = nil
        audio = nil
        equalizedAudio = nil
        artwork = nil
        state.index = index
        state.position = startAt
        guard resume(commit: false, startPlayback: wasPlaying) else {
            state = previousState
            audio = previousAudio
            equalizedAudio = previousEqualized
            segmentLoop = previousLoop
            artwork = previousArtwork
            if !playing { stopTimer() }
            publish()
            return false
        }
        stopCrossfade()
        cancelScheduledAudio()
        previousAudio?.stop()
        previousEqualized?.stop(at: 0)
        countedCurrentPlay = false
        listenedSeconds = 0
        if wasPlaying { startTimer() } else { stopTimer() }
        userPaused = !wasPlaying
        persist()
        publish()
        return true
    }

    @discardableResult
    func resume(commit: Bool = true, startPlayback: Bool = true) -> Bool {
        disconnectedHeadphones.removeAll()
        guard let track = current else { return false }
        do {
            let session = AVAudioSession.sharedInstance()
            if session.category != .playback { try session.setCategory(.playback) }
            try session.setActive(true)
            var fallback = false
            if (equalizer.enabled || preferences.experimentalUnifiedAudio == true), audio == nil {
                do {
                    if equalizedAudio == nil {
                        if let player = selectedPreparation?.equalized ?? Self.makeEngine(
                            library: library, track: track, settings: equalizer,
                            experimental: preferences.experimentalUnifiedAudio == true) {
                            player.configure(equalizer)
                            player.finished = { [weak self, weak player] in
                                guard let self, let player, self.equalizedAudio === player else { return }
                                self.finishTrack(success: true)
                            }
                            equalizedAudio = player
                        } else { fallback = true }
                    }
                    if startPlayback, let player = equalizedAudio, !player.playing {
                        player.setVolume(playbackVolume(for: track))
                        let start = player.position > 0 ? player.position : state.position
                        try player.play(from: start >= player.duration ? 0 : start)
                    }
                } catch {
                    state.position = position
                    equalizedAudio?.stop(at: state.position)
                    equalizedAudio = nil
                    fallback = true
                }
            }
            if equalizedAudio == nil, audio == nil {
                let prepared = selectedPreparation?.audio ??
                    (audioPreparation?.id == track.id && preparedAudio !== scheduledAudio?.player ? preparedAudio : nil)
                discardAudioPreparation()
                let player = try prepared ?? library.makeAudioPlayer(track)
                configureAudio(player)
                if !startPlayback {
                    guard player.prepareToPlay() else { throw PlaybackError.cannotPlay }
                    audio = player
                } else if player.play() {
                    audio = player
                } else if prepared != nil {
                    let retry = try library.makeAudioPlayer(track)
                    configureAudio(retry)
                    guard retry.play() else { throw PlaybackError.cannotPlay }
                    audio = retry
                } else {
                    throw PlaybackError.cannotPlay
                }
            } else if let audio {
                if startPlayback {
                    if audio.currentTime >= audio.duration { audio.currentTime = 0 }
                    guard audio.play() else { throw PlaybackError.cannotPlay }
                }
            }
            if artwork == nil { artwork = loadArtwork(track) }
            resumeAfterInterruption = false
            message = fallback || ((equalizer.enabled || preferences.experimentalUnifiedAudio == true) && equalizedAudio == nil)
                ? (preferences.experimentalUnifiedAudio == true ? "Moteur expérimental indisponible : lecture de secours active."
                    : "Égaliseur indisponible pour ce fichier.") : ""
            if commit {
                if startPlayback { startTimer() } else { stopTimer() }
                persist()
                publish()
            }
              if startPlayback { userPaused = false }
            return true
        } catch {
            discardAudioPreparation()
            DiagnosticLog.shared.record("playback.open.failed", error: error)
            message = "Lecture impossible pour « \(track.title) »."
            if track.referencedAudio == true { message += " Vérifie que le fichier d’origine est accessible dans Fichiers." }
            if commit {
                stopTimer()
                persist()
                publish()
            }
            return false
        }
    }

    private func configureAudio(_ player: AVAudioPlayer) {
        player.delegate = self
        player.currentTime = state.position < player.duration ? state.position : 0
        if let track = current { player.volume = playbackVolume(for: track) }
    }

    private func loadArtwork(_ track: LocalTrack) -> MPMediaItemArtwork? {
        let warmed = preparedArtwork?.id == track.id ? preparedArtwork?.image : nil
        let selected = selectedPreparation?.id == track.id ? selectedPreparation?.image : nil
        guard track.coverUrl != nil, let image = selected ?? warmed ?? UIImage(contentsOfFile: library.coverURL(track.id).path) else { return nil }
        return MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }

    private func beginCrossfadeIfReady() {
        let configuredDuration = Double(preferences.crossfadeSeconds ?? 0)
        if let unified = equalizedAudio as? UnifiedAudioPlayer, configuredDuration > 0,
           state.repeatMode != "one", state.repeatMode != "stop", let index = upcomingIndex,
           index != state.index, unified.duration - unified.position <= configuredDuration,
           unified.duration - unified.position > 0.05 {
            _ = transitionUnified(to: index, duration: configuredDuration)
            return
        }
        guard configuredDuration > 0, !equalizer.enabled, fadingAudio == nil,
              state.repeatMode != "one", state.repeatMode != "stop",
              let outgoing = audio, let incoming = preparedAudio, let index = upcomingIndex,
              index != state.index, audioPreparation?.id == state.queue[index],
              let track = state.tracks.first(where: { $0.id == state.queue[index] }) else { return }
        let remaining = outgoing.duration - outgoing.currentTime
        let duration = min(configuredDuration, min(outgoing.duration, incoming.duration) / 2)
        guard remaining > 0.1, remaining <= duration else { return }
        _ = crossfade(from: outgoing, to: incoming, track: track, index: index, duration: remaining)
    }

    private func manualJump(to index: Int) -> Bool {
        guard state.queue.indices.contains(index) else { return false }
        let start = index == state.index ? 0 : (state.longTrackPositions?[state.queue[index]] ?? 0)
        if preferences.manualCrossfade == true, playing, index != state.index,
           equalizedAudio is UnifiedAudioPlayer,
           transitionUnified(to: index, duration: 0.35, startAt: start) { return true }
        guard preferences.manualCrossfade == true, !equalizer.enabled, playing,
              index != state.index, let outgoing = audio,
              let track = state.tracks.first(where: { $0.id == state.queue[index] }) else { return jump(to: index, startAt: start) }
        stopCrossfade()
        cancelScheduledAudio()
        let prepared = selectedPreparation?.audio ?? (audioPreparation?.id == track.id ? preparedAudio : nil)
        guard let incoming = prepared ?? (try? library.makeAudioPlayer(track)) else { return jump(to: index, startAt: start) }
        let duration = min(0.35, outgoing.duration - outgoing.currentTime, (incoming.duration - start) / 2)
        guard duration > 0.05, crossfade(from: outgoing, to: incoming, track: track, index: index, duration: duration, startAt: start)
            else { return jump(to: index, startAt: start) }
        return true
    }

    private func transitionUnified(to index: Int, duration: Double, startAt: Double = 0) -> Bool {
        guard let unified = equalizedAudio as? UnifiedAudioPlayer,
              state.queue.indices.contains(index), index != state.index,
              let track = state.tracks.first(where: { $0.id == state.queue[index] }) else { return false }
        do {
            try unified.prepareNext(library.audioSource(track), startingAt: startAt)
            rememberLongTrackPosition()
            guard unified.crossfade(seconds: min(duration, unified.duration - unified.position),
                                    incomingGain: playbackVolume(for: track)) else { return false }
            segmentLoop = nil
            state.index = index
            state.position = startAt
            countedCurrentPlay = false
            listenedSeconds = 0
            previousTick = Date()
            artwork = loadArtwork(track)
            persist()
            publish()
            return true
        } catch {
            DiagnosticLog.shared.record("audio.unified.transition.failed", error: error)
            return false
        }
    }

    private func crossfade(from outgoing: AVAudioPlayer, to incoming: AVAudioPlayer,
                           track: LocalTrack, index: Int, duration: Double, startAt: Double = 0) -> Bool {
        discardAudioPreparation()
        incoming.delegate = self
        incoming.currentTime = startAt
        incoming.volume = 0
        guard incoming.play() else { return false }
        rememberLongTrackPosition()
        segmentLoop = nil
        fadingAudio = outgoing
        audio = incoming
        outgoing.setVolume(0, fadeDuration: duration)
        incoming.setVolume(playbackVolume(for: track), fadeDuration: duration)
        let timer = Timer(timeInterval: duration, repeats: false) { [weak self] _ in self?.stopCrossfade() }
        fadeEndTimer = timer
        RunLoop.main.add(timer, forMode: .common)
        state.index = index
        state.position = startAt
        countedCurrentPlay = false
        listenedSeconds = 0
        previousTick = Date()
        artwork = loadArtwork(track)
        persist()
        publish()
        return true
    }

    private func stopCrossfade() {
        fadeEndTimer?.invalidate()
        fadeEndTimer = nil
        guard let outgoing = fadingAudio else { return }
        fadingAudio = nil
        outgoing.stop()
        if let track = current { audio?.setVolume(playbackVolume(for: track), fadeDuration: 0) }
    }

    private var allowsGapless: Bool {
        preferences.gapless == true && (preferences.crossfadeSeconds ?? 0) == 0 &&
            !equalizer.enabled && segmentLoop == nil && state.repeatMode != "one" && state.repeatMode != "stop"
    }

    private func scheduleGaplessIfReady() {
        if let unified = equalizedAudio as? UnifiedAudioPlayer, preferences.gapless == true,
           (preferences.crossfadeSeconds ?? 0) == 0, segmentLoop == nil,
           state.repeatMode != "one", state.repeatMode != "stop", !unified.hasArmedGapless,
           let index = upcomingIndex, index != state.index,
           let track = state.tracks.first(where: { $0.id == state.queue[index] }) {
            let remaining = unified.duration - unified.position
            if remaining >= 0.06, remaining <= 1.25 {
                do {
                    try unified.prepareNext(library.audioSource(track))
                    _ = unified.armGapless { [weak self, weak unified] in
                        guard let self, let unified, self.equalizedAudio === unified,
                              self.state.queue.indices.contains(index), self.state.queue[index] == track.id else { return }
                        if self.state.queue.indices.contains(self.state.index) {
                            self.state.longTrackPositions?.removeValue(forKey: self.state.queue[self.state.index])
                        }
                        self.segmentLoop = nil
                        self.state.index = index
                        self.state.position = 0
                        unified.setVolume(self.playbackVolume(for: track))
                        self.countedCurrentPlay = false
                        self.listenedSeconds = 0
                        self.previousTick = Date()
                        self.artwork = self.loadArtwork(track)
                        self.persist()
                        self.publish()
                    }
                } catch { DiagnosticLog.shared.record("audio.unified.gapless.failed", error: error) }
            }
            return
        }
        guard allowsGapless, scheduledAudio == nil, let outgoing = audio, let incoming = preparedAudio,
              let index = upcomingIndex, index != state.index,
              audioPreparation?.id == state.queue[index],
              let track = state.tracks.first(where: { $0.id == state.queue[index] }) else { return }
        let remaining = outgoing.duration - outgoing.currentTime
        guard remaining >= 0.06, remaining <= 1.25 else { return }
        incoming.delegate = self
        incoming.volume = playbackVolume(for: track)
        incoming.currentTime = 0
        preparedAudio = nil
        if incoming.play(atTime: outgoing.deviceCurrentTime + remaining) {
            scheduledAudio = (track.id, incoming)
        }
    }

    private func cancelScheduledAudio() {
        guard let scheduled = scheduledAudio else { return }
        scheduledAudio = nil
        scheduled.player.stop()
        discardAudioPreparation()
    }

    private func promoteScheduledAudio() -> Bool {
        guard let scheduled = scheduledAudio, let index = upcomingIndex,
              state.queue[index] == scheduled.id, allowsGapless else { return false }
        scheduledAudio = nil
        discardAudioPreparation()
        audio = scheduled.player
        state.index = index
        state.position = scheduled.player.currentTime
        countedCurrentPlay = false
        listenedSeconds = 0
        if let track = current { artwork = loadArtwork(track) }
        startTimer()
        persist()
        publish()
        return true
    }

    private func discardAudioPreparation() {
        audioPreparation = nil
        preparedAudio = nil
    }

    private func prepareUpcomingAudio() {
        guard playing, !equalizer.enabled, let id = upcomingTrackId,
              let track = state.tracks.first(where: { $0.id == id }) else {
            discardAudioPreparation()
            return
        }
        guard audioPreparation?.id != id else { return }
        let token = UUID()
        audioPreparation = (id, token)
        preparedAudio = nil
        let library = self.library
        audioPreparationQueue.async { [weak self] in
            autoreleasepool {
            let player = try? library.makeAudioPlayer(track)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.audioPreparation?.token == token, self.playing,
                      self.upcomingTrackId == id, let player else { return }
                if player.prepareToPlay() { self.preparedAudio = player }
            }
            if track.coverUrl != nil, let image = UIImage(contentsOfFile: library.coverURL(id).path) {
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.audioPreparation?.token == token,
                          self.upcomingTrackId == id else { return }
                    self.preparedArtwork = (id, image)
                }
            }
            }
        }
    }

    func pause() {
        userPaused = true
        stopCrossfade()
        cancelScheduledAudio()
        disconnectedHeadphones.removeAll()
        resumeAfterInterruption = false
        audio?.pause()
        if let equalizedAudio { equalizedAudio.stop(at: equalizedAudio.position) }
        stopTimer()
        persist()
        publish()
    }

    @discardableResult
    func seek(_ seconds: Double) -> Bool {
        guard seconds.isFinite, let current else { return false }
        stopCrossfade()
        cancelScheduledAudio()
        state.position = max(0, min(seconds, current.duration))
        audio?.currentTime = state.position
        if let player = equalizedAudio {
            if player.playing, state.position < player.duration {
                do { try player.play(from: state.position) }
                catch { player.stop(at: state.position); stopTimer() }
            } else {
                player.stop(at: state.position)
                stopTimer()
            }
        }
        persist()
        publish()
        return true
    }

    @discardableResult
    func previous() -> Bool {
        guard state.index > 0, state.queue.indices.contains(state.index) else { return false }
        return manualJump(to: state.index - 1)
    }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        if player === scheduledAudio?.player {
            cancelScheduledAudio()
            return
        }
        if player === fadingAudio {
            stopCrossfade()
            return
        }
        guard player === audio else { return }
        finishTrack(success: flag)
    }

    private func finishTrack(success flag: Bool) {
        stopCrossfade()
        if flag, promoteScheduledAudio() { return }
        cancelScheduledAudio()
        if flag {
            if let track = current { state.longTrackPositions?.removeValue(forKey: track.id) }
            if let loop = segmentLoop { seek(loop.start); resume(); return }
            if state.repeatMode == "one", jump(to: state.index, startPlaybackOverride: true) { return }
            if state.repeatMode != "stop", let upcomingIndex {
                if jump(to: upcomingIndex, startPlaybackOverride: true) { return }
            }
        }
        audio = nil
        equalizedAudio = nil
        state.position = 0
        stopTimer()
        countedCurrentPlay = false
        listenedSeconds = 0
        if !flag {
            DiagnosticLog.shared.record("playback.decode.failed")
            message = "La lecture du morceau a été interrompue par une erreur audio."
        }
        persist()
        publish()
    }

    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        DiagnosticLog.shared.record("playback.decode.error", error: error)
        audioPlayerDidFinishPlaying(player, successfully: false)
    }

    private func startTimer() {
        stopTimer()
        previousTick = Date()
        let next = Timer(timeInterval: segmentLoop == nil ? 0.5 : 0.1, repeats: true) { [weak self] _ in
            guard let self, self.playing else { return }
            self.recordListening()
            if let loop = self.segmentLoop, self.position >= loop.end {
                self.seek(loop.start)
            } else if self.segmentLoop == nil {
                self.scheduleGaplessIfReady()
                self.beginCrossfadeIfReady()
            }
            self.progress?(self.position)
        }
        timer = next
        RunLoop.main.add(next, forMode: .common)
    }

    private func recordListening() {
        guard let track = current else { return }
        let now = Date()
        let elapsed = min(1, max(0, now.timeIntervalSince(previousTick)))
        previousTick = now
        listenedSeconds += elapsed
        var stats = state.listening?[track.id] ?? LocalListeningStats(trackId: track.id,
            playCount: 0, lastPlayedAt: "", totalSeconds: 0)
        stats.totalSeconds += elapsed
        let fraction = Double(preferences.countedAfterPercent ?? 50) / 100
        let reachedThreshold = !countedCurrentPlay && listenedSeconds >= max(0.5, track.duration * fraction)
        if reachedThreshold {
            countedCurrentPlay = true
            stats.playCount += 1
            stats.lastPlayedAt = ISO8601DateFormatter().string(from: now)
        }
        if state.listening == nil { state.listening = [:] }
        state.listening?[track.id] = stats
        if elapsed > 0 { recordDailyListening(track.id, at: now, seconds: elapsed, counted: reachedThreshold) }
        if reachedThreshold {
            changed?()
        }
    }

    private func recordDailyListening(_ id: String, at date: Date, seconds: Double, counted: Bool) {
        let calendar = Calendar(identifier: .gregorian)
        func dayKey(_ date: Date) -> String {
            let parts = calendar.dateComponents([.year, .month, .day], from: date)
            return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
        }
        let day = dayKey(date)
        if lastStatisticsDay != day {
            lastStatisticsDay = day
            if let cutoff = calendar.date(byAdding: .day, value: -29, to: date) {
                let firstDay = dayKey(cutoff)
                state.dailyListening = state.dailyListening?.filter { $0.key >= firstDay }
            }
        }
        if state.dailyListening == nil { state.dailyListening = [:] }
        var stats = state.dailyListening?[day]?[id] ?? DailyListening()
        stats.seconds += seconds
        if counted { stats.plays += 1 }
        state.dailyListening?[day, default: [:]][id] = stats
    }

    private func stopTimer() {
        timer?.invalidate()
        timer = nil
    }

    private func publish() {
        if let scheduledAudio, scheduledAudio.id != upcomingTrackId || !allowsGapless {
            cancelScheduledAudio()
        }
        prepareUpcomingAudio()
        let commands = MPRemoteCommandCenter.shared()
        let hasTrack = current != nil
        commands.playCommand.isEnabled = hasTrack
        commands.pauseCommand.isEnabled = hasTrack
        commands.togglePlayPauseCommand.isEnabled = hasTrack
        commands.changePlaybackPositionCommand.isEnabled = hasTrack
        commands.previousTrackCommand.isEnabled = hasTrack
        commands.nextTrackCommand.isEnabled = canAdvance
        guard let track = current else {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            changed?()
            return
        }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: track.title, MPMediaItemPropertyArtist: track.artist,
            MPNowPlayingInfoPropertyExternalContentIdentifier: track.id,
            MPMediaItemPropertyAlbumTitle: track.album, MPMediaItemPropertyPlaybackDuration: track.duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position, MPNowPlayingInfoPropertyPlaybackRate: playing ? 1 : 0,
            MPNowPlayingInfoPropertyPlaybackQueueIndex: state.index, MPNowPlayingInfoPropertyPlaybackQueueCount: state.queue.count
        ]
        if preferences.lockScreenArtwork, let artwork { info[MPMediaItemPropertyArtwork] = artwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        changed?()
    }

    private func configureCommands() {
        let commands = MPRemoteCommandCenter.shared()
        commands.skipForwardCommand.isEnabled = false
        commands.skipBackwardCommand.isEnabled = false
        commands.seekForwardCommand.isEnabled = false
        commands.seekBackwardCommand.isEnabled = false
        func bind(_ command: MPRemoteCommand, _ execute: @escaping (LocalPlayer) -> Bool) {
            command.addTarget { [weak self] _ in
                guard let self else { return .commandFailed }
                let success = Thread.isMainThread ? execute(self) : DispatchQueue.main.sync { execute(self) }
                return success ? .success : .commandFailed
            }
        }
        bind(commands.playCommand) { $0.playing || $0.resume() }
        bind(commands.pauseCommand) { $0.pause(); return true }
        bind(commands.togglePlayPauseCommand) { player in
            if player.playing { player.pause(); return true }
            return player.resume()
        }
        bind(commands.nextTrackCommand) { $0.next() }
        bind(commands.previousTrackCommand) { $0.previous() }
        commands.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let self, let event = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            let success = Thread.isMainThread ? self.seek(event.positionTime) : DispatchQueue.main.sync { self.seek(event.positionTime) }
            return success ? .success : .commandFailed
        }
    }

    @objc private func interruption(_ notification: Notification) {
        let values = notification.userInfo
        DispatchQueue.main.async { [weak self] in
            guard let self, let raw = values?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            switch type {
            case .began:
                DiagnosticLog.shared.record("audio.interruption.began")
                // iOS may have stopped the hardware before delivering this notification.
                let wasPlaying = self.timer != nil
                self.pause()
                self.resumeAfterInterruption = wasPlaying
            case .ended:
                DiagnosticLog.shared.record("audio.interruption.ended")
                let options = AVAudioSession.InterruptionOptions(rawValue: values?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
                if self.resumeAfterInterruption, options.contains(.shouldResume) { self.resume() }
                self.resumeAfterInterruption = false
            @unknown default: break
            }
        }
    }

    @objc private func routeChanged(_ notification: Notification) {
        guard let raw = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              let reason = AVAudioSession.RouteChangeReason(rawValue: raw) else { return }
        DiagnosticLog.shared.record("audio.route.\(raw)")
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
            let headphones = Set(outputs.filter { Self.headphonePorts.contains($0.portType) }.map(\.uid))
            let previous = notification.userInfo?[AVAudioSessionRouteChangePreviousRouteKey] as? AVAudioSessionRouteDescription
            let oldHeadphones = Set((previous?.outputs ?? []).filter { Self.headphonePorts.contains($0.portType) }.map(\.uid))
            if reason == .oldDeviceUnavailable, !oldHeadphones.isEmpty,
               oldHeadphones.isDisjoint(with: headphones), self.timer != nil {
                self.pause()
                if self.preferences.resumeHeadphones { self.disconnectedHeadphones = oldHeadphones }
            } else if reason == .newDeviceAvailable, !self.disconnectedHeadphones.isDisjoint(with: headphones) {
                self.resume()
            }
        }
    }
}

private enum PlaybackError: Error { case cannotPlay }
