import AVFoundation
import AudioToolbox
import CryptoKit
import ImageIO
import UIKit
import ObjectiveC

struct LocalTrack: Codable, Equatable {
    let id: String
    var title: String
    var artist: String
    var album: String
    var albumArtist: String
    var genre: [String]
    var duration: Double
    var relPath: String
    var filename: String
    var size: Int
    let addedAt: String
    var coverUrl: String?
    let libraryFolderId: String
    let libraryFolderName: String
    var replayGain: LocalReplayGain? = nil
    var contentDigest: String? = nil
    var trackNo: Int? = nil
    var referencedAudio: Bool? = nil
    var importSessionId: String? = nil
    var sourceModifiedAt: Date? = nil
    var unavailable: Bool? = nil
    var fileIdentity: String? = nil
}

private struct AudioReference: Codable {
    let bookmark: Data?
    let relativeComponents: [String]
}

final class AudioSourceAccess {
    let url: URL
    private let scope: URL?

    init(url: URL, scope: URL? = nil) {
        self.url = url
        self.scope = scope
    }

    deinit { scope?.stopAccessingSecurityScopedResource() }
}

private var audioSourceAssociation: UInt8 = 0

struct LocalPlaylist: Codable, Equatable {
    let id: String
    let name: String
    let trackIds: [String]
    let createdAt: String
    let updatedAt: String
}

struct LocalIndex: Codable {
    var tracks: [LocalTrack] = []
    var favorites: Set<String> = []
    var favoriteDates: [String: String]?
    var playlists: [LocalPlaylist] = []
    var queue: [String] = []
    var index = 0
    var position = 0.0
    var currentPlaySeconds: Double?
    var currentPlayCounted: Bool?
    var longTrackPositions: [String: Double]?
    var repeatMode: String?
    var shuffle: Bool?
    var unshuffledQueue: [String]?
    var listening: [String: LocalListeningStats]?
    var dailyListening: [String: [String: DailyListening]]?
    var searchHistory: [String]?
    var disliked: Set<String>?
    var preferences: LocalPreferences?
    var equalizer: LocalEqualizer?
    var bookmarks: [String: [LocalBookmark]]?
    var importedFolders: [ImportedFolder]?
}

struct DailyListening: Codable, Equatable {
    var seconds = 0.0
    var plays = 0
}

struct LocalBookmark: Codable, Equatable {
    let id: String
    let seconds: Double
}

struct LocalLoop: Codable {
    let start: Double
    let end: Double
}

struct LocalPreferences: Codable {
    var resumeHeadphones = false
    var keepScreenOn = false
    var lockScreenArtwork = true
    var coverBackdrop = true
    var countedAfterPercent: Int?
    var crossfadeSeconds: Int?
    var manualCrossfade: Bool?
    var hideShortTracks: Bool?
    var gapless: Bool?
    var replayGainMode: String?
    var playbackVolume: Float?
    var experimentalUnifiedAudio: Bool?
}

struct PreferencesBackup: Codable {
    let version: Int
    let settings: LocalPreferences
    let equalizer: LocalEqualizer?
}

struct LibraryBackup: Codable {
    let version: Int
    let entries: [LibraryBackupEntry]
    let playlists: [LocalPlaylist]
    var folders: [ImportedFolder]?
}

struct ImportedFolder: Codable, Equatable {
    let path: String
    let bookmark: Data?
    var displayName: String?
    var isWaveMP3: Bool?

    var name: String { displayName ?? (path as NSString).lastPathComponent }

    func resolve() -> URL? {
        guard let bookmark else { return nil }
        var stale = false
        return try? URL(resolvingBookmarkData: bookmark, options: [.withoutUI],
                        relativeTo: nil, bookmarkDataIsStale: &stale)
    }
}

struct ImportSession: Codable {
    let id: String
    let sources: [ImportSessionSource]
    var incremental: Bool? = nil

    func resolve(waveMP3: URL) -> [URL]? {
        var urls: [URL] = []
        for source in sources {
            if source.isWaveMP3 { urls.append(waveMP3); continue }
            guard let bookmark = source.bookmark else { return nil }
            var stale = false
            guard let url = try? URL(resolvingBookmarkData: bookmark, options: [.withoutUI],
                                     relativeTo: nil, bookmarkDataIsStale: &stale) else { return nil }
            urls.append(url)
        }
        return urls
    }
}

struct ImportSessionSource: Codable {
    let bookmark: Data?
    let isWaveMP3: Bool
}

private struct ImportEntryKey: Hashable {
    let path: String
    let size: Int
    let modifiedAt: Date?
}

struct RelocatedTrack {
    let track: LocalTrack
    let bookmark: Data?
    let relativeComponents: [String]
}

struct LibraryBackupEntry: Codable {
    let id: String
    let path: String
    let size: Int
    let favorite: Bool
    let favoriteDate: String?
    let listening: LocalListeningStats?
    let bookmarks: [LocalBookmark]
    var digest: String?
}

struct BackupImportFilter {
    let entriesBySize: [Int: [LibraryBackupEntry]]

    init(_ entries: [LibraryBackupEntry]) {
        entriesBySize = Dictionary(grouping: entries, by: \.size)
    }

    func includes(size: Int, path: String, digest: () throws -> String) throws -> String? {
        guard let entries = entriesBySize[size] else { throw ImportError.notInBackup }
        let filename = (path as NSString).lastPathComponent
        let pathMatches = entries.filter { $0.path == path || $0.path == filename }
        // Old backups contain digests; only read the whole audio file when matching
        // one of those entries actually needs its digest.
        if pathMatches.contains(where: { $0.digest == nil }) { return nil }
        let expected = entries.compactMap(\.digest)
        guard !expected.isEmpty else { throw ImportError.notInBackup }
        let actual = try digest()
        guard expected.contains(actual) else { throw ImportError.notInBackup }
        return actual
    }
}

struct ImportProgress: Encodable {
    var detected = 0
    var processed = 0
    var imported = 0
    var skipped = 0
    var failed = 0
    var updated = 0
    var moved = 0
    var elapsedSeconds = 0
    var stage = "Recherche des fichiers"
}

final class ImportCancellation {
    private let lock = NSLock()
    private var cancelled = false

    func cancel() {
        lock.lock()
        cancelled = true
        lock.unlock()
    }

    var isCancelled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return cancelled
    }
}

struct LocalListeningStats: Codable, Equatable {
    let trackId: String
    var playCount: Int
    var lastPlayedAt: String
    var totalSeconds: Double
}

struct LocalLibrary {
    static let formats: Set<String> = ["mp3", "m4a", "aac", "wav", "aiff", "aif", "caf", "flac"]
    let root: URL
    let media: URL
    let waveMP3: URL
    private static let waveMP3BackupKey = "wave.waveMP3.excludedFromBackup"

    private struct WaveformCache: Codable {
        let fileSize: Int
        let modifiedAt: Date
        let peaks: [Float]
    }


    init() throws {
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                 appropriateFor: nil, create: true)
        root = support.appendingPathComponent("Wave", isDirectory: true)
        media = root.appendingPathComponent("Media", isDirectory: true)
        let documents = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask,
                                                   appropriateFor: nil, create: true)
        waveMP3 = documents.appendingPathComponent("WaveMP3", isDirectory: true)
        try FileManager.default.createDirectory(at: media, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        // Keep the database, favorites and playlists eligible for iCloud backup.
        if backupExcluded { try setBackupExcluded(false, for: root) }
        try? ensureWaveMP3Directory()
    }

    func load() throws -> LocalIndex {
        let legacy = root.appendingPathComponent("index.json")
        let database = root.appendingPathComponent("library.sqlite")
        if FileManager.default.fileExists(atPath: database.path) {
            let repository = try SQLiteLibrary(root: root)
            if repository.isMigrated { return try repository.load() }
        }
        guard FileManager.default.fileExists(atPath: legacy.path) else {
            // An interrupted migration must never appear to be a new empty library.
            if FileManager.default.fileExists(atPath: database.path) { throw SQLiteLibrary.Failure.invalidMigration }
            return LocalIndex()
        }
        let original = try Data(contentsOf: legacy)
        let index = try JSONDecoder().decode(LocalIndex.self, from: original)
        let safety = root.appendingPathComponent("index.pre-sqlite.json")
        if !FileManager.default.fileExists(atPath: safety.path) {
            try original.write(to: safety, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            guard try Data(contentsOf: safety) == original else { throw SQLiteLibrary.Failure.invalidMigration }
        }
        do {
            let repository = try SQLiteLibrary(root: root)
            try repository.save(index, verifyRoundTrip: true)
            let migrated = try repository.load()
            guard migrated.tracks.map(\.id) == index.tracks.map(\.id),
                  migrated.playlists.map(\.id) == index.playlists.map(\.id),
                  migrated.queue == index.queue, migrated.favorites == index.favorites,
                  (migrated.importedFolders?.map(\.path) ?? []) == (index.importedFolders?.map(\.path) ?? []),
                  migrated.listening?.count == index.listening?.count,
                  migrated.dailyListening?.count == index.dailyListening?.count,
                  migrated.bookmarks?.count == index.bookmarks?.count,
                  migrated.searchHistory == index.searchHistory else {
                throw SQLiteLibrary.Failure.invalidMigration
            }
            return migrated
        } catch {
            DiagnosticLog.shared.record("library.sqlite.migration.failed", error: error)
            // JSON remains authoritative until a complete verified migration.
            return index
        }
    }

    var canCleanUnindexedMedia: Bool {
        let database = root.appendingPathComponent("library.sqlite")
        guard FileManager.default.fileExists(atPath: database.path) else { return false }
        return (try? SQLiteLibrary(root: root).load()) != nil
    }

    func storageDiagnostic(visibleTrackCount: Int) -> String {
        let database = root.appendingPathComponent("library.sqlite")
        let legacy = root.appendingPathComponent("index.json")
        guard FileManager.default.fileExists(atPath: database.path) else {
            return FileManager.default.fileExists(atPath: legacy.path)
                ? "Stockage actif : JSON. Aucune base SQLite présente."
                : "Stockage : nouvelle bibliothèque vide (aucun index antérieur)."
        }
        do {
            let repository = try SQLiteLibrary(root: root)
            guard repository.isMigrated else {
                return FileManager.default.fileExists(atPath: legacy.path)
                    ? "Stockage actif : JSON. Migration SQLite incomplète."
                    : "Stockage invalide : migration SQLite incomplète et aucun JSON présent."
            }
            let count = try repository.verifiedTrackCount()
            let comparison = count == visibleTrackCount ? "Correspondance avec l'affichage : oui."
                : "Attention : \(visibleTrackCount) titres affichés, \(count) en base."
            return "Stockage actif : SQLite. Intégrité : OK. Titres en base : \(count). \(comparison)"
        } catch {
            DiagnosticLog.shared.record("library.sqlite.diagnostic.failed", error: error)
            return "Stockage SQLite : contrôle échoué. Vérifie le journal ; ne supprime pas l'application."
        }
    }

    var backupExcluded: Bool {
        (try? root.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup) ?? false
    }

    func setBackupExcluded(_ excluded: Bool) throws {
        guard !excluded else { throw CocoaError(.fileWriteNoPermission) }
        try setBackupExcluded(excluded, for: root)
    }

    var waveMP3BackupExcluded: Bool {
        (try? waveMP3.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup) ?? false
    }

    func ensureWaveMP3Directory() throws {
        try FileManager.default.createDirectory(at: waveMP3, withIntermediateDirectories: true)
        if UserDefaults.standard.bool(forKey: Self.waveMP3BackupKey), !waveMP3BackupExcluded {
            try setBackupExcluded(true, for: waveMP3)
        }
    }

    func setWaveMP3BackupExcluded(_ excluded: Bool) throws {
        try ensureWaveMP3Directory()
        try setBackupExcluded(excluded, for: waveMP3)
        UserDefaults.standard.set(excluded, forKey: Self.waveMP3BackupKey)
    }

    private func setBackupExcluded(_ excluded: Bool, for url: URL) throws {
        var directory = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = excluded
        try directory.setResourceValues(values)
    }

    func save(_ index: LocalIndex) throws {
        let repository = try SQLiteLibrary(root: root)
        if repository.isMigrated {
            try repository.save(index)
        } else {
            try JSONEncoder().encode(index).write(to: root.appendingPathComponent("index.json"),
                                                 options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    /// Prepare a downgrade to an IPA that only understands index.json. The
    /// original pre-migration snapshot remains available separately.
    func prepareLegacyRollback(_ index: LocalIndex) throws {
        guard try SQLiteLibrary(root: root).isMigrated else { throw SQLiteLibrary.Failure.invalidMigration }
        let destination = root.appendingPathComponent("index.json")
        let encoded = try JSONEncoder().encode(index)
        try encoded.write(to: destination, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        guard try Data(contentsOf: destination) == encoded else { throw SQLiteLibrary.Failure.invalidMigration }
    }

    private var importSessionURL: URL { root.appendingPathComponent("import-session.json") }

    func loadImportSession() throws -> ImportSession? {
        guard FileManager.default.fileExists(atPath: importSessionURL.path) else { return nil }
        return try JSONDecoder().decode(ImportSession.self, from: Data(contentsOf: importSessionURL))
    }

    func beginImportSession(_ urls: [URL], incremental: Bool = false) throws -> ImportSession {
        let sources = try urls.map { url -> ImportSessionSource in
            if url.standardizedFileURL == waveMP3.standardizedFileURL {
                return ImportSessionSource(bookmark: nil, isWaveMP3: true)
            }
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            return try ImportSessionSource(bookmark: url.bookmarkData(options: [.minimalBookmark],
                includingResourceValuesForKeys: nil, relativeTo: nil), isWaveMP3: false)
        }
        let session = ImportSession(id: UUID().uuidString, sources: sources, incremental: incremental)
        try JSONEncoder().encode(session).write(to: importSessionURL,
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        return session
    }

    func discardImportSession() throws {
        try FileManager.default.removeItem(at: importSessionURL)
    }

    private func trackDirectory(_ id: String) -> URL {
        media.appendingPathComponent(id, isDirectory: true)
    }

    func audioSource(_ track: LocalTrack) throws -> AudioSourceAccess {
        let directory = trackDirectory(track.id)
        guard track.referencedAudio == true else {
            return AudioSourceAccess(url: directory.appendingPathComponent(track.filename))
        }
        let reference = try JSONDecoder().decode(AudioReference.self,
            from: Data(contentsOf: directory.appendingPathComponent("source.json")))
        guard reference.relativeComponents.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." && !$0.contains("/") })
            else { throw CocoaError(.fileReadInvalidFileName) }
        guard let bookmark = reference.bookmark else {
            let url = reference.relativeComponents.reduce(waveMP3) { $0.appendingPathComponent($1) }
            return AudioSourceAccess(url: url)
        }
        var stale = false
        let source = try URL(resolvingBookmarkData: bookmark, options: [.withoutUI],
                             relativeTo: nil, bookmarkDataIsStale: &stale)
        let scoped = source.startAccessingSecurityScopedResource()
        let url = reference.relativeComponents.reduce(source) { $0.appendingPathComponent($1) }
        return AudioSourceAccess(url: url, scope: scoped ? source : nil)
    }

    func makeAudioPlayer(_ track: LocalTrack) throws -> AVAudioPlayer {
        let source = try audioSource(track)
        let player = try AVAudioPlayer(contentsOf: source.url)
        objc_setAssociatedObject(player, &audioSourceAssociation, source, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        return player
    }

    func coverURL(_ id: String) -> URL {
        media.appendingPathComponent(id).appendingPathComponent("cover.jpg")
    }

    func importCover(_ url: URL) throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        var error: NSError?
        var jpeg: Data?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &error) { file in
            let source = CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
            jpeg = source.flatMap { Self.thumbnail(from: $0) }
        }
        if let error { throw error }
        guard let jpeg else { throw ImportError.unsupported }
        return jpeg
    }

    private static func thumbnail(from source: CGImageSource) -> Data? {
        guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 600
        ] as CFDictionary) else { return nil }
        return UIImage(cgImage: thumbnail).jpegData(compressionQuality: 0.85)
    }

    func discard(_ track: LocalTrack) {
        // Legacy imports may contain the only audio copy in Media/<id>.
        guard track.referencedAudio == true else { return }
        try? FileManager.default.removeItem(at: media.appendingPathComponent(track.id))
    }

    func invalidateWaveform(_ id: String) {
        try? FileManager.default.removeItem(at: trackDirectory(id).appendingPathComponent("waveform-v2.json"))
        try? FileManager.default.removeItem(at: trackDirectory(id).appendingPathComponent("waveform-v3.json"))
    }

    func replaceReference(for move: RelocatedTrack) throws -> Data {
        guard move.relativeComponents.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." && !$0.contains("/") })
            else { throw CocoaError(.fileReadInvalidFileName) }
        let target = trackDirectory(move.track.id).appendingPathComponent("source.json")
        let previous = try Data(contentsOf: target)
        let reference = AudioReference(bookmark: move.bookmark, relativeComponents: move.relativeComponents)
        try JSONEncoder().encode(reference).write(to: target,
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        return previous
    }

    func restoreReference(_ data: Data, id: String) throws {
        try data.write(to: trackDirectory(id).appendingPathComponent("source.json"),
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private static func fileIdentity(_ values: URLResourceValues) -> String? {
        guard let volume = values.volumeIdentifier as? NSNumber,
              let file = values.fileResourceIdentifier as? NSNumber else { return nil }
        return "\(volume):\(file)"
    }

    func cleanUnindexedMedia(_ index: LocalIndex) {
        let known = Set(index.tracks.map(\.id))
        let directories = (try? FileManager.default.contentsOfDirectory(at: media, includingPropertiesForKeys: nil)) ?? []
        for directory in directories where UUID(uuidString: directory.lastPathComponent) != nil
            && !known.contains(directory.lastPathComponent) {
            // Preserve unindexed legacy directories that can contain original audio.
            guard FileManager.default.fileExists(atPath: directory.appendingPathComponent("source.json").path) else { continue }
            try? FileManager.default.removeItem(at: directory)
        }
    }

    func importDocuments(_ urls: [URL], existing: [LocalTrack], existingFolders: [ImportedFolder],
                         filter: BackupImportFilter?, session: ImportSession?, incremental: Bool,
                         cancellation: ImportCancellation,
                         progress: (ImportProgress) -> Void,
                         checkpoint: ([LocalTrack], [ImportedFolder]) -> Void)
        -> (tracks: [LocalTrack], updated: [LocalTrack], moved: [RelocatedTrack], missing: Set<String>,
            failures: [String], folders: [ImportedFolder]) {
        let manager = FileManager.default
        let checkpointSize = 100
        let keys: Set<URLResourceKey> = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey,
                                         .fileSizeKey, .contentModificationDateKey,
                                         .fileResourceIdentifierKey, .volumeIdentifierKey]
        let completed = Set(existing.filter { session != nil && $0.importSessionId == session?.id }
            .map { ImportEntryKey(path: $0.relPath, size: $0.size, modifiedAt: $0.sourceModifiedAt) })
        let byPath = Dictionary(grouping: existing, by: \.relPath)
        let byIdentity = Dictionary(grouping: existing.compactMap { track -> (String, LocalTrack)? in
            track.fileIdentity.map { ($0, track) }
        }, by: { $0.0 })
        var tracks: [LocalTrack] = []
        var updates: [LocalTrack] = []
        var moved: [RelocatedTrack] = []
        var seen = Set<String>()
        var scannedFolders = Set<String>()
        var inaccessibleFolders = Set<String>()
        var failures: [String] = []
        var checkpointed = 0
        var lastReported = 0
        var status = ImportProgress()
        let started = Date()
        var folders: [ImportedFolder] = []
        var knownFolders: [String: ImportedFolder] = [:]
        var usedNames = Set<String>()
        let existingNames = Set(existingFolders.map(\.name))
        var legacyNames = Set(existing.filter { $0.libraryFolderId.hasPrefix("folder:") }.map(\.libraryFolderName))
            .subtracting(existingNames)
        func uniqueName(_ base: String, avoiding reserved: Set<String>) -> String {
            var name = base
            var suffix = 2
            while usedNames.contains(name) || reserved.contains(name) {
                name = "\(base) (\(suffix))"
                suffix += 1
            }
            return name
        }
        for folder in existingFolders.sorted(by: { $0.path < $1.path }) where knownFolders[folder.path] == nil {
            let name = usedNames.contains(folder.name) ? uniqueName(folder.name, avoiding: existingNames.union(legacyNames)) : folder.name
            knownFolders[folder.path] = ImportedFolder(path: folder.path, bookmark: folder.bookmark,
                                                       displayName: name, isWaveMP3: folder.isWaveMP3)
            usedNames.insert(name)
        }
        func add(_ url: URL, path: String? = nil, folder: String? = nil,
                 bookmark: Data? = nil, relative: [String] = [], modifiedAt: Date? = nil,
                 identity: String? = nil) throws {
            do {
                let track = try autoreleasepool {
                    try indexTrack(url, relativePath: path, folderName: folder, bookmark: bookmark,
                                   relativeComponents: relative, filter: filter, sessionId: session?.id,
                                   modifiedAt: modifiedAt, identity: identity)
                }
                tracks.append(track)
            } catch ImportError.notInBackup {
                status.skipped += 1
                return
            }
        }
        for source in urls {
            if cancellation.isCancelled { break }
            status.stage = incremental ? "Scan incrémental" : "Indexation"
            let scoped = source.startAccessingSecurityScopedResource()
            defer { if scoped { source.stopAccessingSecurityScopedResource() } }
            do {
                let values = try source.resourceValues(forKeys: keys)
                guard values.isSymbolicLink != true else { throw ImportError.unsupported }
                if values.isDirectory == true {
                    let isWaveMP3 = source.resolvingSymlinksInPath().path == waveMP3.resolvingSymlinksInPath().path
                    let bookmark = try? source.bookmarkData(options: [.minimalBookmark], includingResourceValuesForKeys: nil, relativeTo: nil)
                    let originalName = source.lastPathComponent
                    let name = knownFolders[source.path]?.name ?? (legacyNames.remove(originalName) != nil
                        ? originalName : uniqueName(originalName, avoiding: legacyNames))
                    usedNames.insert(name)
                    let folder = ImportedFolder(path: source.path, bookmark: bookmark ?? knownFolders[source.path]?.bookmark,
                                                displayName: name, isWaveMP3: isWaveMP3 ? true : nil)
                    knownFolders[source.path] = folder
                    folders.append(folder)
                    let startCount = tracks.count + failures.count + checkpointed
                    let startFailures = failures.count
                    let enumerator = manager.enumerator(at: source, includingPropertiesForKeys: Array(keys),
                        options: [.skipsHiddenFiles, .skipsPackageDescendants]) { url, error in
                        failures.append(url.lastPathComponent + " (" + error.localizedDescription + ")")
                        status.failed += 1
                        return true
                    }
                    guard let enumerator else { throw CocoaError(.fileReadNoPermission) }
                    for case let file as URL in enumerator {
                        if cancellation.isCancelled { break }
                        defer {
                            if status.processed - lastReported >= 25 {
                                status.imported = checkpointed + tracks.count
                                status.elapsedSeconds = Int(Date().timeIntervalSince(started))
                                progress(status)
                                lastReported = status.processed
                            }
                        }
                        do {
                            let attributes = try file.resourceValues(forKeys: keys)
                            if attributes.isSymbolicLink == true { enumerator.skipDescendants(); continue }
                            guard attributes.isRegularFile == true,
                                  Self.formats.contains(file.pathExtension.lowercased()) else { continue }
                            status.detected += 1
                            if let filter, attributes.fileSize.flatMap({ filter.entriesBySize[$0] }) == nil {
                                status.processed += 1
                                status.skipped += 1
                                continue
                            }
                            let relative = file.pathComponents.dropFirst(source.pathComponents.count)
                            let path = ([name] + Array(relative)).joined(separator: "/")
                            if incremental, let matches = byPath[path]?.filter({ $0.libraryFolderId == "folder:" + name }),
                               !matches.isEmpty {
                                seen.formUnion(matches.map(\.id))
                                if matches.count == 1 {
                                    let old = matches[0]
                                    if old.size != (attributes.fileSize ?? 0) ||
                                       (old.sourceModifiedAt != nil && old.sourceModifiedAt != attributes.contentModificationDate) {
                                        let player = try autoreleasepool { try AVAudioPlayer(contentsOf: file) }
                                        guard player.duration.isFinite, player.duration > 0 else { throw ImportError.unsupported }
                                        var changed = old
                                        changed.size = attributes.fileSize ?? 0
                                        changed.duration = player.duration
                                        changed.sourceModifiedAt = attributes.contentModificationDate
                                        changed.contentDigest = nil
                                        changed.replayGain = LocalReplayGain(url: file)
                                        changed.unavailable = false
                                        updates.append(changed)
                                        status.updated += 1
                                    } else if old.unavailable == true || old.sourceModifiedAt == nil {
                                        var available = old
                                        available.unavailable = false
                                        available.sourceModifiedAt = attributes.contentModificationDate
                                        updates.append(available)
                                    }
                                }
                                status.processed += 1
                                status.skipped += 1
                                continue
                            }
                            if incremental, let identity = Self.fileIdentity(attributes),
                               let matches = byIdentity[identity], matches.count == 1 {
                                let old = matches[0].1
                                let previousComponents = old.relPath.split(separator: "/").dropFirst().map(String.init)
                                let previousURL = previousComponents.reduce(source) { $0.appendingPathComponent($1) }
                                if old.libraryFolderId == "folder:" + name, old.relPath != path,
                                   (isWaveMP3 || folder.bookmark != nil),
                                   !previousComponents.isEmpty, !seen.contains(old.id),
                                   !manager.fileExists(atPath: previousURL.path) {
                                    let player = try autoreleasepool { try AVAudioPlayer(contentsOf: file) }
                                    guard player.duration.isFinite, player.duration > 0 else { throw ImportError.unsupported }
                                    var relocated = old
                                    relocated.relPath = path
                                    relocated.filename = file.lastPathComponent
                                    relocated.size = attributes.fileSize ?? 0
                                    relocated.duration = player.duration
                                    relocated.sourceModifiedAt = attributes.contentModificationDate
                                    relocated.unavailable = false
                                    if old.size != relocated.size || old.sourceModifiedAt != relocated.sourceModifiedAt {
                                        relocated.contentDigest = nil
                                        relocated.replayGain = LocalReplayGain(url: file)
                                    }
                                    moved.append(RelocatedTrack(track: relocated, bookmark: folder.bookmark,
                                                               relativeComponents: Array(relative)))
                                    seen.insert(old.id)
                                    status.moved += 1
                                    status.processed += 1
                                    continue
                                }
                            }
                            if completed.contains(ImportEntryKey(path: path, size: attributes.fileSize ?? 0,
                                                                  modifiedAt: attributes.contentModificationDate)) {
                                status.processed += 1
                                status.skipped += 1
                                continue
                            }
                            try add(file, path: path, folder: name, bookmark: folder.bookmark,
                                    relative: Array(relative), modifiedAt: attributes.contentModificationDate,
                                    identity: Self.fileIdentity(attributes))
                            status.processed += 1
                        } catch {
                            failures.append(Self.importFailure(file, error))
                            status.failed += 1
                            status.processed += 1
                        }
                        status.imported = checkpointed + tracks.count
                        if tracks.count >= checkpointSize {
                            checkpoint(tracks, folders)
                            checkpointed += tracks.count
                            tracks.removeAll(keepingCapacity: true)
                            status.elapsedSeconds = Int(Date().timeIntervalSince(started))
                            progress(status)
                        }
                    }
                    if failures.count == startFailures && !cancellation.isCancelled { scannedFolders.insert(name) }
                    if filter == nil && tracks.count + failures.count + checkpointed == startCount {
                        failures.append(name + " (aucun fichier audio compatible)")
                    }
                } else {
                    status.detected += 1
                    if completed.contains(ImportEntryKey(path: source.lastPathComponent, size: values.fileSize ?? 0,
                                                          modifiedAt: values.contentModificationDate)) {
                        status.skipped += 1
                    } else {
                        try add(source, modifiedAt: values.contentModificationDate,
                                identity: Self.fileIdentity(values))
                    }
                    status.processed += 1
                }
            } catch {
                failures.append(Self.importFailure(source, error))
                if incremental, let folder = knownFolders[source.path] {
                    inaccessibleFolders.insert(folder.name)
                }
                status.failed += 1
                status.processed += 1
            }
            if tracks.count >= checkpointSize {
                checkpoint(tracks, folders)
                checkpointed += tracks.count
                tracks.removeAll(keepingCapacity: true)
            }
            status.imported = checkpointed + tracks.count
            status.elapsedSeconds = Int(Date().timeIntervalSince(started))
            progress(status)
        }
        status.stage = cancellation.isCancelled ? "Import annulé" : "Import terminé"
        status.elapsedSeconds = Int(Date().timeIntervalSince(started))
        progress(status)
        let missing = incremental ? Set(existing.filter {
            (scannedFolders.contains($0.libraryFolderName) || inaccessibleFolders.contains($0.libraryFolderName)) &&
            $0.libraryFolderId == "folder:" + $0.libraryFolderName && !seen.contains($0.id)
        }.map(\.id)) : []
        return (tracks, updates, moved, missing, failures, folders)
    }

    private static func importFailure(_ file: URL, _ error: Error) -> String {
        let native = error as NSError
        let reason = native.domain == NSOSStatusErrorDomain && native.code == Int(kAudioFileInvalidFileError)
            ? "contenu audio invalide ou incompatible avec ce format"
            : error.localizedDescription
        return file.lastPathComponent + " (" + reason + ")"
    }

    func waveform(for track: LocalTrack, isCancelled: () -> Bool) throws -> [Float] {
        let barCount = 240
        let cache = trackDirectory(track.id).appendingPathComponent("waveform-v3.json")
        let source = try audioSource(track)
        defer { withExtendedLifetime(source) {} }
        let attributes = try source.url.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
        guard let fileSize = attributes.fileSize, let modifiedAt = attributes.contentModificationDate else {
            throw ImportError.unsupported
        }
        if let data = try? Data(contentsOf: cache),
           let cached = try? JSONDecoder().decode(WaveformCache.self, from: data),
           cached.fileSize == fileSize, cached.modifiedAt == modifiedAt,
           cached.peaks.count == barCount, cached.peaks.allSatisfy({ $0.isFinite && $0 >= 0 && $0 <= 1 }) {
            return cached.peaks
        }
        // A v2 cache has no source identity; regenerate it once rather than display stale data.
        let file = try AVAudioFile(forReading: source.url, commonFormat: .pcmFormatFloat32, interleaved: false)
        let length = file.length
        guard length > 0, let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 16384) else {
            throw ImportError.unsupported
        }
        var energy = [Double](repeating: 0, count: barCount)
        var counts = [Int](repeating: 0, count: barCount)
        var offset: AVAudioFramePosition = 0
        while offset < length {
            if isCancelled() { throw CancellationError() }
            try file.read(into: buffer, frameCount: AVAudioFrameCount(min(length - offset, 16384)))
            guard buffer.frameLength > 0, let samples = buffer.floatChannelData else { throw ImportError.unsupported }
            let channels = Int(buffer.format.channelCount)
            guard channels > 0 else { throw ImportError.unsupported }
            for frame in 0..<Int(buffer.frameLength) {
                let bar = min(barCount - 1, Int(Double(offset + Int64(frame)) * Double(barCount) / Double(length)))
                var frameEnergy = 0.0
                for channel in 0..<channels {
                    let sample = samples[channel][frame]
                    if sample.isFinite { frameEnergy += Double(sample) * Double(sample) }
                }
                energy[bar] += frameEnergy / Double(channels)
                counts[bar] += 1
            }
            offset += Int64(buffer.frameLength)
        }
        if isCancelled() { throw CancellationError() }
        guard offset == length else { throw ImportError.unsupported }
        var peaks = (0..<barCount).map { index in
            counts[index] > 0 ? Float(sqrt(energy[index] / Double(counts[index]))) : 0
        }
        if let maxPeak = peaks.max(), maxPeak > 0 { peaks = peaks.map { $0 / maxPeak } }
        let result = WaveformCache(fileSize: fileSize, modifiedAt: modifiedAt, peaks: peaks)
        try JSONEncoder().encode(result).write(to: cache, options: .atomic)
        return peaks
    }

    private func indexTrack(_ source: URL, relativePath: String?, folderName: String?, bookmark: Data?,
                            relativeComponents: [String],
                            filter: BackupImportFilter?, sessionId: String?, modifiedAt: Date?,
                            identity: String?) throws -> LocalTrack {
        let ext = source.pathExtension.lowercased()
        guard Self.formats.contains(ext) else { throw ImportError.unsupported }
        let id = UUID().uuidString
        let folder = media.appendingPathComponent(id, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        do {
            let scoped = source.startAccessingSecurityScopedResource()
            defer { if scoped { source.stopAccessingSecurityScopedResource() } }
            var coordinationError: NSError?
            var readError: Error?
            var result: LocalTrack?
            NSFileCoordinator().coordinate(readingItemAt: source, options: [], error: &coordinationError) { url in
                do {
                    let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
                    guard values.isRegularFile == true, values.isSymbolicLink != true else { throw ImportError.unsupported }
                    if let filter, values.fileSize.flatMap({ filter.entriesBySize[$0] }) == nil { throw ImportError.notInBackup }
                    let hash = try filter?.includes(size: values.fileSize ?? 0,
                        path: relativePath ?? source.lastPathComponent,
                        digest: { try ImportFingerprints.digest(of: url) })
                    let waveRoot = waveMP3.resolvingSymlinksInPath().pathComponents
                    let filePath = source.resolvingSymlinksInPath().pathComponents
                    let reference: AudioReference
                    if filePath.count > waveRoot.count && filePath.starts(with: waveRoot) {
                        reference = AudioReference(bookmark: nil, relativeComponents: Array(filePath.dropFirst(waveRoot.count)))
                    } else {
                        reference = try AudioReference(
                            bookmark: bookmark ?? source.bookmarkData(options: [.minimalBookmark], includingResourceValuesForKeys: nil, relativeTo: nil),
                            relativeComponents: bookmark == nil ? [] : relativeComponents)
                    }
                    let player = try AVAudioPlayer(contentsOf: url)
                    guard player.duration.isFinite, player.duration > 0 else { throw ImportError.unsupported }
                    let asset = AVURLAsset(url: url)
                    var cover: String?
                    if let data = AVMetadataItem.metadataItems(from: asset.commonMetadata, filteredByIdentifier: .commonIdentifierArtwork).first?.dataValue,
                       let image = CGImageSourceCreateWithData(data as CFData, nil), let jpeg = Self.thumbnail(from: image) {
                        try jpeg.write(to: coverURL(id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                        cover = "/cover/" + id
                    }
                    try JSONEncoder().encode(reference).write(to: folder.appendingPathComponent("source.json"),
                                                              options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                    let track = LocalTrack(id: id, title: source.deletingPathExtension().lastPathComponent,
                        artist: "Artiste inconnu", album: "Album inconnu", albumArtist: "Artiste inconnu", genre: [],
                        duration: player.duration, relPath: relativePath ?? source.lastPathComponent, filename: source.lastPathComponent,
                        size: values.fileSize ?? 0, addedAt: ISO8601DateFormatter().string(from: Date()), coverUrl: cover,
                        libraryFolderId: folderName.map { "folder:" + $0 } ?? "imports", libraryFolderName: folderName ?? "Imports",
                        replayGain: LocalReplayGain(url: url), contentDigest: hash, referencedAudio: true,
                        importSessionId: sessionId, sourceModifiedAt: modifiedAt, fileIdentity: identity)
                    result = applyTags(to: track, asset: asset)
                } catch { readError = error }
            }
            if let readError { throw readError }
            if let coordinationError { throw coordinationError }
            guard let result else { throw ImportError.unsupported }
            return result
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
    }

    func refreshedTags(for track: LocalTrack) -> LocalTrack {
        guard let source = try? audioSource(track) else { return track }
        return withExtendedLifetime(source) { applyTags(to: track, asset: AVURLAsset(url: source.url)) }
    }

    private func applyTags(to track: LocalTrack, asset: AVURLAsset) -> LocalTrack {
        let common = asset.commonMetadata
        let metadata = asset.metadata
        func tag(_ key: AVMetadataIdentifier, in items: [AVMetadataItem]) -> String? {
            let text = AVMetadataItem.metadataItems(from: items, filteredByIdentifier: key).first?.stringValue?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return text?.isEmpty == false ? text : nil
        }
        var updated = track
        updated.title = tag(.commonIdentifierTitle, in: common) ?? track.title
        updated.artist = tag(.commonIdentifierArtist, in: common) ?? track.artist
        updated.album = tag(.commonIdentifierAlbumName, in: common) ?? track.album
        updated.albumArtist = tag(.iTunesMetadataAlbumArtist, in: metadata)
            ?? tag(.id3MetadataBand, in: metadata) ?? (track.albumArtist == track.artist ? updated.artist : track.albumArtist)
        if let genre = tag(.id3MetadataContentType, in: metadata) ?? tag(.commonIdentifierType, in: common) {
            updated.genre = [genre]
        }
        if let number = tag(.id3MetadataTrackNumber, in: metadata)?.split(separator: "/").first.flatMap({ Int($0) }), number > 0 {
            updated.trackNo = number
        }
        return updated
    }
}

private enum ImportError: LocalizedError {
    case unsupported
    case notInBackup
    var errorDescription: String? { "Format audio non pris en charge." }
}

private enum ImportFingerprints {
    static func digest(of url: URL) throws -> String {
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        var hash = SHA256()
        while let block = try file.read(upToCount: 1_048_576), !block.isEmpty {
            hash.update(data: block)
        }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }
}
