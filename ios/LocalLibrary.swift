import AVFoundation
import CryptoKit
import ImageIO
import UIKit

struct LocalTrack: Codable {
    let id: String
    var title: String
    var artist: String
    var album: String
    var albumArtist: String
    var genre: [String]
    let duration: Double
    let relPath: String
    let filename: String
    let size: Int
    let addedAt: String
    var coverUrl: String?
    let libraryFolderId: String
    let libraryFolderName: String
    var replayGain: LocalReplayGain? = nil
    var contentDigest: String? = nil
    var trackNo: Int? = nil
}

struct LocalPlaylist: Codable {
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

struct DailyListening: Codable {
    var seconds = 0.0
    var plays = 0
}

struct LocalBookmark: Codable {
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

struct ImportedFolder: Codable {
    let path: String
    let bookmark: Data?

    var name: String { (path as NSString).lastPathComponent }

    func resolve() -> URL? {
        guard let bookmark else { return nil }
        var stale = false
        return try? URL(resolvingBookmarkData: bookmark, options: [.withoutUI],
                        relativeTo: nil, bookmarkDataIsStale: &stale)
    }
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

struct LocalListeningStats: Codable {
    let trackId: String
    var playCount: Int
    var lastPlayedAt: String
    var totalSeconds: Double
}

struct LocalLibrary {
    static let formats: Set<String> = ["mp3", "m4a", "aac", "wav", "aiff", "aif", "caf", "flac"]
    let root: URL
    let media: URL

    init() throws {
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                 appropriateFor: nil, create: true)
        root = support.appendingPathComponent("Wave", isDirectory: true)
        media = root.appendingPathComponent("Media", isDirectory: true)
        try FileManager.default.createDirectory(at: media, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    }

    func load() throws -> LocalIndex {
        do {
            return try JSONDecoder().decode(LocalIndex.self, from: Data(contentsOf: root.appendingPathComponent("index.json")))
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return LocalIndex()
        }
    }

    func save(_ index: LocalIndex) throws {
        try JSONEncoder().encode(index).write(to: root.appendingPathComponent("index.json"),
                                             options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func audioURL(_ track: LocalTrack) -> URL {
        media.appendingPathComponent(track.id).appendingPathComponent(track.filename)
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
        try? FileManager.default.removeItem(at: media.appendingPathComponent(track.id))
    }

    func cleanUnindexedMedia(_ index: LocalIndex) {
        let known = Set(index.tracks.map(\.id))
        let directories = (try? FileManager.default.contentsOfDirectory(at: media, includingPropertiesForKeys: nil)) ?? []
        for directory in directories where UUID(uuidString: directory.lastPathComponent) != nil
            && !known.contains(directory.lastPathComponent) {
            try? FileManager.default.removeItem(at: directory)
        }
    }

    func importDocuments(_ urls: [URL], existing: [LocalTrack])
        -> (tracks: [LocalTrack], duplicates: Int, failures: [String], recoveredDigests: [String: String], folders: [ImportedFolder]) {
        let manager = FileManager.default
        let keys: Set<URLResourceKey> = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey]
        var tracks: [LocalTrack] = []
        var failures: [String] = []
        var duplicates = 0
        var folders: [ImportedFolder] = []
        let fingerprints = ImportFingerprints(existing: existing)
        func add(_ url: URL, path: String? = nil, folder: String? = nil) throws {
            do {
                let track = try copyTrack(url, relativePath: path, folderName: folder, fingerprints: fingerprints)
                tracks.append(track)
                if let digest = track.contentDigest { fingerprints.known.insert(digest) }
            } catch ImportError.duplicate {
                duplicates += 1
            }
        }
        for source in urls {
            let scoped = source.startAccessingSecurityScopedResource()
            defer { if scoped { source.stopAccessingSecurityScopedResource() } }
            do {
                let values = try source.resourceValues(forKeys: keys)
                guard values.isSymbolicLink != true else { throw ImportError.unsupported }
                if values.isDirectory == true {
                    let bookmark = try? source.bookmarkData(options: [.minimalBookmark], includingResourceValuesForKeys: nil, relativeTo: nil)
                    folders.append(ImportedFolder(path: source.path, bookmark: bookmark))
                    let name = source.lastPathComponent
                    let startCount = tracks.count + failures.count + duplicates
                    let enumerator = manager.enumerator(at: source, includingPropertiesForKeys: Array(keys),
                        options: [.skipsHiddenFiles, .skipsPackageDescendants]) { url, error in
                        failures.append(url.lastPathComponent + " (" + error.localizedDescription + ")")
                        return true
                    }
                    guard let enumerator else { throw CocoaError(.fileReadNoPermission) }
                    for case let file as URL in enumerator {
                        do {
                            let attributes = try file.resourceValues(forKeys: keys)
                            if attributes.isSymbolicLink == true { enumerator.skipDescendants(); continue }
                            guard attributes.isRegularFile == true,
                                  Self.formats.contains(file.pathExtension.lowercased()) else { continue }
                            let relative = file.pathComponents.dropFirst(source.pathComponents.count)
                            let path = ([name] + Array(relative)).joined(separator: "/")
                            try add(file, path: path, folder: name)
                        } catch {
                            failures.append(file.lastPathComponent + " (" + error.localizedDescription + ")")
                        }
                    }
                    if tracks.count + failures.count + duplicates == startCount {
                        failures.append(name + " (aucun fichier audio compatible)")
                    }
                } else {
                    try add(source)
                }
            } catch {
                failures.append(source.lastPathComponent + " (" + error.localizedDescription + ")")
            }
        }
        return (tracks, duplicates, failures, fingerprints.recovered, folders)
    }

    func waveform(for track: LocalTrack, isCancelled: () -> Bool) throws -> [Float] {
        let barCount = 240
        let cache = audioURL(track).deletingLastPathComponent().appendingPathComponent("waveform-v2.json")
        if let data = try? Data(contentsOf: cache), let peaks = try? JSONDecoder().decode([Float].self, from: data),
           peaks.count == barCount { return peaks }
        let file = try AVAudioFile(forReading: audioURL(track), commonFormat: .pcmFormatFloat32, interleaved: false)
        let length = file.length
        guard length > 0, let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 16384) else {
            throw ImportError.unsupported
        }
        let windowSize = max(1, Int((file.processingFormat.sampleRate * 0.05).rounded()))
        var windows: [Double] = []
        var energy = 0.0
        var frames = 0
        var offset: AVAudioFramePosition = 0
        while offset < length {
            if isCancelled() { throw CancellationError() }
            try file.read(into: buffer, frameCount: AVAudioFrameCount(min(length - offset, 16384)))
            guard buffer.frameLength > 0, let samples = buffer.floatChannelData else { break }
            for frame in 0..<Int(buffer.frameLength) {
                var mono = 0.0
                for channel in 0..<Int(buffer.format.channelCount) {
                    let sample = samples[channel][frame]
                    if sample.isFinite { mono += Double(sample) }
                }
                mono /= Double(buffer.format.channelCount)
                energy += mono * mono
                frames += 1
                if frames == windowSize {
                    windows.append(energy / Double(frames))
                    energy = 0
                    frames = 0
                }
            }
            offset += Int64(buffer.frameLength)
        }
        guard offset > 0 else { throw ImportError.unsupported }
        if frames > 0 { windows.append(energy / Double(frames)) }
        let stride = Double(windows.count) / Double(barCount)
        var peaks = (0..<barCount).map { index -> Float in
            let start = Double(index) * stride
            let end = Double(index + 1) * stride
            var sum = 0.0
            for window in Int(start)..<min(windows.count, Int(ceil(end))) {
                let weight = min(end, Double(window + 1)) - max(start, Double(window))
                sum += windows[window] * weight
            }
            return Float(sqrt(sum / (end - start)))
        }
        if let maxPeak = peaks.max(), maxPeak > 0 { peaks = peaks.map { $0 / maxPeak } }
        if let data = try? JSONEncoder().encode(peaks) { try? data.write(to: cache, options: .atomic) }
        try? FileManager.default.removeItem(at: cache.deletingLastPathComponent().appendingPathComponent("waveform-v1.json"))
        return peaks
    }

    private func copyTrack(_ source: URL, relativePath: String?, folderName: String?,
                           fingerprints: ImportFingerprints) throws -> LocalTrack {
        let ext = source.pathExtension.lowercased()
        guard Self.formats.contains(ext) else { throw ImportError.unsupported }
        let id = UUID().uuidString
        let folder = media.appendingPathComponent(id, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        do {
            let filename = "audio." + ext
            let destination = folder.appendingPathComponent(filename)
            let scoped = source.startAccessingSecurityScopedResource()
            defer { if scoped { source.stopAccessingSecurityScopedResource() } }
            var coordinationError: NSError?
            var copyError: Error?
            var digest: String?
            NSFileCoordinator().coordinate(readingItemAt: source, options: [], error: &coordinationError) { url in
                do {
                    let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
                    guard values.isRegularFile == true, values.isSymbolicLink != true else { throw ImportError.unsupported }
                    let hash = try ImportFingerprints.digest(of: url)
                    if let size = values.fileSize { fingerprints.indexExisting(size: size, library: self) }
                    guard !fingerprints.known.contains(hash) else { throw ImportError.duplicate }
                    try FileManager.default.copyItem(at: url, to: destination)
                    digest = hash
                } catch { copyError = error }
            }
            if let copyError { throw copyError }
            if let coordinationError { throw coordinationError }
            guard let digest else { throw ImportError.unsupported }
            try FileManager.default.setAttributes(
                [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: destination.path)

            let player = try AVAudioPlayer(contentsOf: destination)
            guard player.duration.isFinite, player.duration > 0 else { throw ImportError.unsupported }
            let asset = AVURLAsset(url: destination)
            let metadata = asset.commonMetadata

            var cover: String?
            if let data = AVMetadataItem.metadataItems(from: metadata, filteredByIdentifier: .commonIdentifierArtwork).first?.dataValue,
               let source = CGImageSourceCreateWithData(data as CFData, nil),
               let jpeg = Self.thumbnail(from: source) {
                try jpeg.write(to: coverURL(id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                cover = "/cover/" + id
            }
            let size = try destination.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
            let track = LocalTrack(id: id, title: source.deletingPathExtension().lastPathComponent,
                artist: "Artiste inconnu", album: "Album inconnu", albumArtist: "Artiste inconnu", genre: [],
                duration: player.duration, relPath: relativePath ?? source.lastPathComponent, filename: filename,
                size: size, addedAt: ISO8601DateFormatter().string(from: Date()), coverUrl: cover,
                libraryFolderId: folderName.map { "folder:" + $0 } ?? "imports", libraryFolderName: folderName ?? "Imports",
                replayGain: LocalReplayGain(url: destination), contentDigest: digest)
            return refreshedTags(for: track, asset: asset)
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
    }

    func refreshedTags(for track: LocalTrack, asset: AVURLAsset? = nil) -> LocalTrack {
        let asset = asset ?? AVURLAsset(url: audioURL(track))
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
    case duplicate
    var errorDescription: String? { "Format audio non pris en charge." }
}

private final class ImportFingerprints {
    var known: Set<String>
    private var legacyBySize: [Int: [LocalTrack]]
    private(set) var recovered: [String: String] = [:]

    init(existing: [LocalTrack]) {
        known = Set(existing.compactMap(\.contentDigest))
        legacyBySize = Dictionary(grouping: existing.filter { $0.contentDigest == nil }, by: \.size)
    }

    func indexExisting(size: Int, library: LocalLibrary) {
        for track in legacyBySize.removeValue(forKey: size) ?? [] {
            if let hash = try? Self.digest(of: library.audioURL(track)) {
                known.insert(hash)
                recovered[track.id] = hash
            }
        }
    }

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
