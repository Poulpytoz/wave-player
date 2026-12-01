import AVFoundation
import MediaPlayer
import UIKit

final class LocalPlayer: NSObject, AVAudioPlayerDelegate {
    let library: LocalLibrary
    private(set) var state: LocalIndex
    private(set) var message = ""
    private var audio: AVAudioPlayer?
    private var resumeAfterInterruption = false
    private var timer: Timer?
    private var lastSave = Date()
    private var artwork: MPMediaItemArtwork?
    private var countedCurrentPlay = false
    private var listenedSeconds = 0.0
    private var previousTick = Date()
    var changed: (() -> Void)?
    var progress: ((Double) -> Void)?
    var playing: Bool { audio?.isPlaying == true }
    var canAdvance: Bool {
        state.queue.indices.contains(state.index + 1) || (state.repeatMode == "all" && !state.queue.isEmpty)
    }
    var position: Double { audio?.currentTime ?? state.position }
    private var current: LocalTrack? {
        guard state.queue.indices.contains(state.index) else { return nil }
        return state.tracks.first { $0.id == state.queue[state.index] }
    }

    init(library: LocalLibrary) throws {
        self.library = library
        state = try library.load()
        super.init()
        library.cleanUnindexedMedia(state)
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
        if on { state.favorites.insert(id) } else { state.favorites.remove(id) }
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
        persist()
        publish()
    }

    func play(_ id: String, in queue: [String]) {
        let known = Set(state.tracks.map(\.id))
        guard known.contains(id) else { return }
        state.queue = queue.filter { known.contains($0) }
        if !state.queue.contains(id) { state.queue.insert(id, at: 0) }
        if state.shuffle == true {
            if let first = state.queue.firstIndex(of: id) { state.queue.remove(at: first) }
            state.queue = [id] + state.queue.shuffled()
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

    func setShuffle(_ enabled: Bool) {
        state.shuffle = enabled
        if enabled, state.queue.indices.contains(state.index) {
            let played = state.queue.prefix(state.index + 1)
            state.queue = Array(played) + state.queue.dropFirst(state.index + 1).shuffled()
        }
        persist()
        publish()
    }

    @discardableResult
    func next() -> Bool {
        if state.queue.indices.contains(state.index + 1) { return jump(to: state.index + 1) }
        return state.repeatMode == "all" && jump(to: 0)
    }

    @discardableResult
    func jump(to index: Int) -> Bool {
        guard state.queue.indices.contains(index) else { return false }
        audio?.stop()
        audio = nil
        artwork = nil
        state.index = index
        state.position = 0
        countedCurrentPlay = false
        listenedSeconds = 0
        return resume()
    }

    @discardableResult
    func resume() -> Bool {
        guard let track = current else { return false }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback)
            try session.setActive(true)
            if audio == nil {
                let player = try AVAudioPlayer(contentsOf: library.audioURL(track))
                player.delegate = self
                player.currentTime = min(state.position, player.duration)
                audio = player
                if track.coverUrl != nil, let image = UIImage(contentsOfFile: library.coverURL(track.id).path) {
                    artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
                }
            }
            guard let audio else { return false }
            if audio.currentTime >= audio.duration { audio.currentTime = 0 }
            guard audio.play() else { throw PlaybackError.cannotPlay }
            resumeAfterInterruption = false
            message = ""
            startTimer()
            persist()
            publish()
            return true
        } catch {
            stopTimer()
            message = "Lecture impossible pour « \(track.title) »."
            persist()
            publish()
            return false
        }
    }

    func pause() {
        resumeAfterInterruption = false
        audio?.pause()
        stopTimer()
        persist()
        publish()
    }

    @discardableResult
    func seek(_ seconds: Double) -> Bool {
        guard seconds.isFinite, let current else { return false }
        state.position = max(0, min(seconds, current.duration))
        audio?.currentTime = state.position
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
        guard player === audio else { return }
        if flag {
            if state.repeatMode == "one" { jump(to: state.index); return }
            if state.repeatMode != "stop", canAdvance { next(); return }
        }
        audio = nil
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
        let next = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in
            guard let self, self.playing else { return }
            self.recordListening()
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
        listenedSeconds += elapsed
        var stats = state.listening?[track.id] ?? LocalListeningStats(trackId: track.id,
            playCount: 0, lastPlayedAt: "", totalSeconds: 0)
        stats.totalSeconds += elapsed
        let reachedThreshold = !countedCurrentPlay && listenedSeconds >= max(0.5, track.duration / 2)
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
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position, MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyPlaybackQueueIndex: state.index, MPNowPlayingInfoPropertyPlaybackQueueCount: state.queue.count
        ]
        if let artwork { info[MPMediaItemPropertyArtwork] = artwork }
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
              AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.timer != nil else { return }
            self.pause()
        }
    }
}

private enum PlaybackError: Error { case cannotPlay }
