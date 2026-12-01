import AVFoundation
import MediaPlayer
import UIKit

final class LocalPlayer: NSObject, AVAudioPlayerDelegate {
    let library: LocalLibrary
    private(set) var state: LocalIndex
    private(set) var message = ""
    private var audio: AVAudioPlayer?
    private var fadingAudio: AVAudioPlayer?
    private var scheduledAudio: (id: String, player: AVAudioPlayer)?
    private var replayGainCache: [String: LocalReplayGain] = [:]
    private(set) var segmentLoop: LocalLoop?
    private let audioPreparationQueue = DispatchQueue(label: "wave.audio-preparation", qos: .userInitiated)
    private var audioPreparation: (id: String, token: UUID)?
    private var preparedAudio: AVAudioPlayer?
    private var equalizedAudio: EqualizedAudioPlayer?
    private var resumeAfterInterruption = false
    private var resumeAfterRouteChange = false
    private var timer: Timer?
    private var sleepTimer: Timer?
    private(set) var sleepDeadline: Date?
    private var lastSave = Date()
    private var artwork: MPMediaItemArtwork?
    private var countedCurrentPlay = false
    private var listenedSeconds = 0.0
    private var previousTick = Date()
    var changed: (() -> Void)?
    var progress: ((Double) -> Void)?
    var playing: Bool { equalizedAudio?.playing ?? (audio?.isPlaying == true) }
    var equalizer: LocalEqualizer { state.equalizer ?? LocalEqualizer() }
    var playbackRate: Float { state.playbackRate ?? 1 }
    var preferences: LocalPreferences { state.preferences ?? LocalPreferences() }
    var canAdvance: Bool { upcomingIndex != nil }
    var upcomingTrackId: String? {
        upcomingIndex.map { state.queue[$0] }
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
        library.cleanUnindexedMedia(state)
        UIApplication.shared.isIdleTimerDisabled = preferences.keepScreenOn
        configureCommands()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(interruption(_:)), name: AVAudioSession.interruptionNotification, object: nil)
        center.addObserver(self, selector: #selector(routeChanged(_:)), name: AVAudioSession.routeChangeNotification, object: nil)
        center.addObserver(self, selector: #selector(saveOnBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    @objc private func saveOnBackground() { persist() }

    private func persist() {
        state.position = position
        do {
            try library.save(state)
            lastSave = Date()
        } catch {
            message = "Impossible d’enregistrer la bibliothèque."
            changed?()
        }
    }

    func addImports(_ tracks: [LocalTrack], failures: [String]) {
        let original = state
        state.tracks += tracks
        state.position = position
        do {
            try library.save(state)
            message = "\(tracks.count) morceau(x) importé(s)."
            if !failures.isEmpty { message += " Échec pour \(failures.count) fichier(s) : " + failures.joined(separator: " · ") }
        } catch {
            state = original
            tracks.forEach { library.discard($0) }
            message = "Import annulé : impossible d’enregistrer l’index."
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
                listening: state.listening?[track.id], bookmarks: state.bookmarks?[track.id] ?? [])
        }
        return LibraryBackup(version: 1, entries: entries, playlists: state.playlists)
    }

    func restoreLibraryBackup(_ backup: LibraryBackup) {
        guard backup.version == 1 else { return }
        var matches: [String: String] = [:]
        var next = state
        let byPath = Dictionary(grouping: state.tracks, by: \.relPath)
        let byId = Dictionary(state.tracks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for entry in backup.entries {
            let candidates = byPath[entry.path]?.filter { $0.size == entry.size } ?? []
            guard let track = byId[entry.id] ?? (candidates.count == 1 ? candidates.first : nil) else { continue }
            matches[entry.id] = track.id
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
                var seen = Set(previous.trackIds)
                let added = ids.filter { seen.insert($0).inserted }
                next.playlists[existing] = LocalPlaylist(id: previous.id, name: previous.name,
                    trackIds: previous.trackIds + added, createdAt: previous.createdAt,
                    updatedAt: max(previous.updatedAt, playlist.updatedAt))
            } else {
                next.playlists.append(LocalPlaylist(id: playlist.id, name: String(playlist.name.prefix(100)),
                    trackIds: ids, createdAt: playlist.createdAt, updatedAt: playlist.updatedAt))
            }
        }
        if matches.isEmpty { message = "Aucun morceau correspondant. Importe les fichiers audio avant de restaurer la sauvegarde."; changed?(); return }
        next.position = position
        do {
            try library.save(next)
            state = next
            message = "Sauvegarde restaurée pour \(matches.count) morceau(x)."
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
                resumeAfterRouteChange = false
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
            if !enabled { resumeAfterRouteChange = false }
        case "keepScreenOn": settings.keepScreenOn = enabled
        case "lockScreenArtwork": settings.lockScreenArtwork = enabled
        case "coverBackdrop": settings.coverBackdrop = enabled
        case "gapless": settings.gapless = enabled
        default: return
        }
        applyPreferences(settings)
    }

    func applyPreferences(_ imported: LocalPreferences) {
        var settings = imported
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
        if !settings.resumeHeadphones { resumeAfterRouteChange = false }
        state.preferences = settings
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

    private func playbackVolume(for track: LocalTrack) -> Float {
        guard let mode = preferences.replayGainMode, mode != "off" else { return 1 }
        let gain = track.replayGain ?? replayGainCache[track.id] ?? LocalReplayGain(url: library.audioURL(track))
        replayGainCache[track.id] = gain
        return Float(min(1, pow(10, gain.decibels(mode: mode) / 20)))
    }

    func setSleepTimer(minutes: Int) {
        guard [0, 5, 15, 30, 45, 60, 90].contains(minutes) else { return }
        sleepTimer?.invalidate()
        sleepTimer = nil
        sleepDeadline = nil
        if minutes > 0 {
            let deadline = Date().addingTimeInterval(Double(minutes) * 60)
            sleepDeadline = deadline
            let timer = Timer(fire: deadline, interval: 0, repeats: false) { [weak self] _ in
                _ = self?.stopForSleepTimer()
            }
            sleepTimer = timer
            RunLoop.main.add(timer, forMode: .common)
        }
        changed?()
    }

    private func stopForSleepTimer() -> Bool {
        guard let deadline = sleepDeadline, deadline <= Date() else { return false }
        sleepTimer?.invalidate()
        sleepTimer = nil
        sleepDeadline = nil
        pause()
        return true
    }

    func play(_ id: String, in queue: [String]) {
        let known = Set(state.tracks.map(\.id))
        guard known.contains(id) else { return }
        state.queue = queue.filter { known.contains($0) }
        if !state.queue.contains(id) { state.queue.insert(id, at: 0) }
        if state.shuffle == true {
            state.unshuffledQueue = state.queue
            if let first = state.queue.firstIndex(of: id) { state.queue.remove(at: first) }
            state.queue = [id] + state.queue.shuffled()
        } else {
            state.unshuffledQueue = nil
        }
        jump(to: state.queue.firstIndex(of: id) ?? 0)
    }

    func setRepeat(_ mode: String) {
        guard ["off", "all", "one", "stop"].contains(mode) else { return }
        state.repeatMode = mode
        persist()
        publish()
    }

    func addToPlaylist(_ id: String, playlistId: String, name: String) {
        guard state.tracks.contains(where: { $0.id == id }) else { return }
        let date = ISO8601DateFormatter().string(from: Date())
        if let index = state.playlists.firstIndex(where: { $0.id == playlistId }) {
            let playlist = state.playlists[index]
            guard !playlist.trackIds.contains(id) else { return }
            state.playlists[index] = LocalPlaylist(id: playlist.id, name: playlist.name,
                trackIds: playlist.trackIds + [id], createdAt: playlist.createdAt, updatedAt: date)
        } else {
            let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !title.isEmpty else { return }
            state.playlists.append(LocalPlaylist(id: UUID().uuidString, name: String(title.prefix(100)),
                trackIds: [id], createdAt: date, updatedAt: date))
        }
        persist()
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
        if current?.id == id, let image = UIImage(data: jpeg) {
            artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
        }
        persist()
        publish()
    }

    func setPlaybackRate(_ rate: Float) {
        guard [0.75, 0.9, 1, 1.1, 1.25, 1.5, 2].contains(rate) else { return }
        stopCrossfade()
        cancelScheduledAudio()
        state.playbackRate = rate
        audio?.rate = rate
        equalizedAudio?.setRate(rate)
        persist()
        publish()
    }

    func setEqualizer(enabled: Bool, preamp: Float, gains: [Float]) {
        guard gains.count == LocalEqualizer.frequencies.count, preamp.isFinite, gains.allSatisfy({ $0.isFinite }) else { return }
        let settings = LocalEqualizer(enabled: enabled, preamp: max(-18, min(6, preamp)),
            gains: gains.map { max(-12, min(12, $0)) })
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

    func setShuffle(_ enabled: Bool) {
        guard enabled != (state.shuffle ?? false) else { return }
        state.shuffle = enabled
        if state.queue.indices.contains(state.index) {
            let played = Array(state.queue.prefix(state.index + 1))
            let upcoming = Array(state.queue.dropFirst(state.index + 1))
            if enabled {
                state.unshuffledQueue = state.queue
                state.queue = played + upcoming.shuffled()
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
        return jump(to: upcomingIndex)
    }

    @discardableResult
    func jump(to index: Int) -> Bool {
        guard state.queue.indices.contains(index) else { return false }
        stopCrossfade()
        cancelScheduledAudio()
        segmentLoop = nil
        audio?.stop()
        audio = nil
        equalizedAudio?.stop(at: 0)
        equalizedAudio = nil
        artwork = nil
        state.index = index
        state.position = 0
        countedCurrentPlay = false
        listenedSeconds = 0
        return resume()
    }

    @discardableResult
    func resume() -> Bool {
        if stopForSleepTimer() { return false }
        resumeAfterRouteChange = false
        guard let track = current else { return false }
        do {
            let session = AVAudioSession.sharedInstance()
            if session.category != .playback { try session.setCategory(.playback) }
            try session.setActive(true)
            var fallback = false
            if equalizer.enabled, audio == nil {
                do {
                    if equalizedAudio == nil {
                        let player = try EqualizedAudioPlayer(url: library.audioURL(track), settings: equalizer, rate: playbackRate)
                        player.finished = { [weak self, weak player] in
                            guard let self, let player, self.equalizedAudio === player else { return }
                            self.finishTrack(success: true)
                        }
                        equalizedAudio = player
                    }
                    if let player = equalizedAudio, !player.playing {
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
                let prepared = audioPreparation?.id == track.id ? preparedAudio : nil
                discardAudioPreparation()
                let player = try prepared ?? AVAudioPlayer(contentsOf: library.audioURL(track))
                configureAudio(player)
                if player.play() {
                    audio = player
                } else if prepared != nil {
                    let retry = try AVAudioPlayer(contentsOf: library.audioURL(track))
                    configureAudio(retry)
                    guard retry.play() else { throw PlaybackError.cannotPlay }
                    audio = retry
                } else {
                    throw PlaybackError.cannotPlay
                }
            } else if let audio {
                if audio.currentTime >= audio.duration { audio.currentTime = 0 }
                guard audio.play() else { throw PlaybackError.cannotPlay }
            }
            if artwork == nil { artwork = loadArtwork(track) }
            resumeAfterInterruption = false
            message = fallback || (equalizer.enabled && equalizedAudio == nil) ? "Égaliseur indisponible pour ce fichier." : ""
            startTimer()
            persist()
            publish()
            return true
        } catch {
            discardAudioPreparation()
            stopTimer()
            message = "Lecture impossible pour « \(track.title) »."
            persist()
            publish()
            return false
        }
    }

    private func configureAudio(_ player: AVAudioPlayer) {
        player.delegate = self
        player.enableRate = true
        player.rate = playbackRate
        player.currentTime = state.position < player.duration ? state.position : 0
        if let track = current { player.volume = playbackVolume(for: track) }
    }

    private func loadArtwork(_ track: LocalTrack) -> MPMediaItemArtwork? {
        guard track.coverUrl != nil, let image = UIImage(contentsOfFile: library.coverURL(track.id).path) else { return nil }
        return MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }

    private func beginCrossfadeIfReady() {
        let configuredDuration = Double(preferences.crossfadeSeconds ?? 0)
        guard configuredDuration > 0, !equalizer.enabled, fadingAudio == nil,
              state.repeatMode != "one", state.repeatMode != "stop",
              let outgoing = audio, let incoming = preparedAudio, let index = upcomingIndex,
              index != state.index, audioPreparation?.id == state.queue[index],
              let track = state.tracks.first(where: { $0.id == state.queue[index] }) else { return }
        let rate = Double(playbackRate)
        let remaining = (outgoing.duration - outgoing.currentTime) / rate
        let duration = min(configuredDuration, min(outgoing.duration, incoming.duration) / (2 * rate))
        guard remaining > 0.1, remaining <= duration else { return }
        discardAudioPreparation()
        incoming.delegate = self
        incoming.rate = playbackRate
        incoming.currentTime = 0
        incoming.volume = 0
        guard incoming.play() else { return }
        fadingAudio = outgoing
        audio = incoming
        outgoing.setVolume(0, fadeDuration: remaining)
        incoming.setVolume(playbackVolume(for: track), fadeDuration: remaining)
        state.index = index
        state.position = 0
        countedCurrentPlay = false
        listenedSeconds = 0
        previousTick = Date()
        artwork = loadArtwork(track)
        persist()
        publish()
    }

    private func stopCrossfade() {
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
        guard allowsGapless, scheduledAudio == nil, let outgoing = audio, let incoming = preparedAudio,
              let index = upcomingIndex, index != state.index,
              audioPreparation?.id == state.queue[index],
              let track = state.tracks.first(where: { $0.id == state.queue[index] }) else { return }
        let remaining = (outgoing.duration - outgoing.currentTime) / Double(playbackRate)
        guard remaining >= 0.06, remaining <= 1.25 else { return }
        incoming.delegate = self
        incoming.volume = playbackVolume(for: track)
        incoming.rate = playbackRate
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
        let url = library.audioURL(track)
        audioPreparationQueue.async { [weak self] in
            let player = try? AVAudioPlayer(contentsOf: url)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.audioPreparation?.token == token, self.playing,
                      self.upcomingTrackId == id, let player else { return }
                player.enableRate = true
                player.rate = self.playbackRate
                if player.prepareToPlay() { self.preparedAudio = player }
            }
        }
    }

    func pause() {
        stopCrossfade()
        cancelScheduledAudio()
        resumeAfterRouteChange = false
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
        if state.index == 0 { return seek(0) }
        return jump(to: state.index - 1)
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
        if stopForSleepTimer() { return }
        if flag, promoteScheduledAudio() { return }
        cancelScheduledAudio()
        if flag {
            if let loop = segmentLoop { seek(loop.start); resume(); return }
            if state.repeatMode == "one" { jump(to: state.index); return }
            if state.repeatMode != "stop", canAdvance { next(); return }
        }
        audio = nil
        equalizedAudio = nil
        state.position = 0
        stopTimer()
        if !flag { message = "La lecture du morceau a été interrompue par une erreur audio." }
        persist()
        publish()
    }

    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        audioPlayerDidFinishPlaying(player, successfully: false)
    }

    private func startTimer() {
        stopTimer()
        previousTick = Date()
        let next = Timer(timeInterval: segmentLoop == nil ? 0.5 : 0.1, repeats: true) { [weak self] _ in
            guard let self, self.playing else { return }
            if self.stopForSleepTimer() { return }
            self.recordListening()
            if let loop = self.segmentLoop, self.position >= loop.end {
                self.seek(loop.start)
            } else if self.segmentLoop == nil {
                self.scheduleGaplessIfReady()
                self.beginCrossfadeIfReady()
            }
            if Date().timeIntervalSince(self.lastSave) >= 5 { self.persist() }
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
        listenedSeconds += elapsed * Double(playbackRate)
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
        if reachedThreshold {
            persist()
            changed?()
        }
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
        commands.previousTrackCommand.isEnabled = current != nil
        commands.nextTrackCommand.isEnabled = canAdvance
        guard let track = current else {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            changed?()
            return
        }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: track.title, MPMediaItemPropertyArtist: track.artist,
            MPMediaItemPropertyAlbumTitle: track.album, MPMediaItemPropertyPlaybackDuration: track.duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position, MPNowPlayingInfoPropertyPlaybackRate: playing ? playbackRate : 0,
            MPNowPlayingInfoPropertyPlaybackQueueIndex: state.index, MPNowPlayingInfoPropertyPlaybackQueueCount: state.queue.count
        ]
        if preferences.lockScreenArtwork, let artwork { info[MPMediaItemPropertyArtwork] = artwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        changed?()
    }

    private func configureCommands() {
        let commands = MPRemoteCommandCenter.shared()
        func bind(_ command: MPRemoteCommand, _ execute: @escaping (LocalPlayer) -> Bool) {
            command.addTarget { [weak self] _ in
                guard let self else { return .commandFailed }
                let success = Thread.isMainThread ? execute(self) : DispatchQueue.main.sync { execute(self) }
                return success ? .success : .commandFailed
            }
        }
        bind(commands.playCommand) { $0.resume() }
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
                // iOS may have stopped the hardware before delivering this notification.
                let wasPlaying = self.timer != nil
                self.pause()
                self.resumeAfterInterruption = wasPlaying
            case .ended:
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
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            if reason == .oldDeviceUnavailable, self.timer != nil {
                self.pause()
                self.resumeAfterRouteChange = self.preferences.resumeHeadphones
            } else if reason == .newDeviceAvailable, self.resumeAfterRouteChange {
                let headphonePorts: Set<AVAudioSession.Port> = [.headphones, .bluetoothA2DP, .bluetoothLE, .bluetoothHFP]
                if AVAudioSession.sharedInstance().currentRoute.outputs.contains(where: { headphonePorts.contains($0.portType) }) {
                    self.resume()
                }
            }
        }
    }
}

private enum PlaybackError: Error { case cannotPlay }
