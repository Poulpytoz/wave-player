import AVFoundation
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
    var repeatMode: String?
    var shuffle: Bool?
    var unshuffledQueue: [String]?
    var listening: [String: LocalListeningStats]?
    var searchHistory: [String]?
    var disliked: Set<String>?
    var preferences: LocalPreferences?
    var playbackRate: Float?
    var equalizer: LocalEqualizer?
    var bookmarks: [String: [LocalBookmark]]?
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
}

struct LibraryBackupEntry: Codable {
    let id: String
    let path: String
    let size: Int
    let favorite: Bool
    let favoriteDate: String?
    let listening: LocalListeningStats?
    let bookmarks: [LocalBookmark]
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

    func importDocuments(_ urls: [URL]) -> (tracks: [LocalTrack], failures: [String]) {
        let manager = FileManager.default
        let keys: Set<URLResourceKey> = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey]
        var tracks: [LocalTrack] = []
        var failures: [String] = []
        for source in urls {
            let scoped = source.startAccessingSecurityScopedResource()
            defer { if scoped { source.stopAccessingSecurityScopedResource() } }
            do {
                let values = try source.resourceValues(forKeys: keys)
                guard values.isSymbolicLink != true else { throw ImportError.unsupported }
                if values.isDirectory == true {
                    let name = source.lastPathComponent
                    let startCount = tracks.count + failures.count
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
                            tracks.append(try copyTrack(file, relativePath: path, folderName: name))
                        } catch {
                            failures.append(file.lastPathComponent + " (" + error.localizedDescription + ")")
                        }
                    }
                    if tracks.count + failures.count == startCount {
                        failures.append(name + " (aucun fichier audio compatible)")
                    }
                } else {
                    tracks.append(try copyTrack(source))
                }
            } catch {
                failures.append(source.lastPathComponent + " (" + error.localizedDescription + ")")
            }
        }
        return (tracks, failures)
    }

    func waveform(for track: LocalTrack, isCancelled: () -> Bool) throws -> [Float] {
        let cache = audioURL(track).deletingLastPathComponent().appendingPathComponent("waveform-v1.json")
        if let data = try? Data(contentsOf: cache), let peaks = try? JSONDecoder().decode([Float].self, from: data),
           peaks.count == 256 { return peaks }
        let file = try AVAudioFile(forReading: audioURL(track), commonFormat: .pcmFormatFloat32, interleaved: false)
        let length = file.length
        guard length > 0, let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 16384) else {
            throw ImportError.unsupported
        }
        var peaks = [Float](repeating: 0, count: 256)
        var offset: AVAudioFramePosition = 0
        while offset < length {
            if isCancelled() { throw CancellationError() }
            try file.read(into: buffer, frameCount: AVAudioFrameCount(min(length - offset, 16384)))
            guard buffer.frameLength > 0, let samples = buffer.floatChannelData else { break }
            for frame in 0..<Int(buffer.frameLength) {
                let bin = min(255, Int(Double(offset + Int64(frame)) * 256 / Double(length)))
                for channel in 0..<Int(buffer.format.channelCount) {
                    let sample = abs(samples[channel][frame])
                    if sample.isFinite { peaks[bin] = max(peaks[bin], sample) }
                }
            }
            offset += Int64(buffer.frameLength)
        }
        guard offset > 0 else { throw ImportError.unsupported }
        if let maxPeak = peaks.max(), maxPeak > 0 { peaks = peaks.map { $0 / maxPeak } }
        if let data = try? JSONEncoder().encode(peaks) { try? data.write(to: cache, options: .atomic) }
        return peaks
    }

    func lyrics(for track: LocalTrack) async -> String? {
        let asset = AVURLAsset(url: audioURL(track))
        if let value = try? await asset.load(.lyrics) {
            let lyrics = value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !lyrics.isEmpty else { return nil }
            return String(lyrics.prefix(50000))
        }
        return nil
    }

    private func copyTrack(_ source: URL, relativePath: String? = nil, folderName: String? = nil) throws -> LocalTrack {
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
            NSFileCoordinator().coordinate(readingItemAt: source, options: [], error: &coordinationError) { url in
                do {
                    let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
                    guard values.isRegularFile == true, values.isSymbolicLink != true else { throw ImportError.unsupported }
                    try FileManager.default.copyItem(at: url, to: destination)
                } catch { copyError = error }
            }
            if let copyError { throw copyError }
            if let coordinationError { throw coordinationError }
            try FileManager.default.setAttributes(
                [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: destination.path)

            let player = try AVAudioPlayer(contentsOf: destination)
            guard player.duration.isFinite, player.duration > 0 else { throw ImportError.unsupported }
            let asset = AVURLAsset(url: destination)
            let metadata = asset.commonMetadata
            let allMetadata = asset.metadata
            func tag(_ key: AVMetadataIdentifier, in items: [AVMetadataItem]? = nil) -> String? {
                let value = AVMetadataItem.metadataItems(from: items ?? metadata, filteredByIdentifier: key).first?.stringValue?
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                return value?.isEmpty == false ? value : nil
            }

            var cover: String?
            if let data = AVMetadataItem.metadataItems(from: metadata, filteredByIdentifier: .commonIdentifierArtwork).first?.dataValue,
               let source = CGImageSourceCreateWithData(data as CFData, nil),
               let jpeg = Self.thumbnail(from: source) {
                try jpeg.write(to: coverURL(id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                cover = "/cover/" + id
            }
            let artist = tag(.commonIdentifierArtist) ?? "Artiste inconnu"
            let albumArtist = tag(.iTunesMetadataAlbumArtist, in: allMetadata)
                ?? tag(.id3MetadataBand, in: allMetadata) ?? artist
            let size = try destination.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
            return LocalTrack(id: id, title: tag(.commonIdentifierTitle) ?? source.deletingPathExtension().lastPathComponent,
                artist: artist, album: tag(.commonIdentifierAlbumName) ?? "Album inconnu", albumArtist: albumArtist,
                genre: (tag(.id3MetadataContentType, in: allMetadata) ?? tag(.commonIdentifierType)).map { [$0] } ?? [],
                duration: player.duration, relPath: relativePath ?? source.lastPathComponent, filename: filename,
                size: size, addedAt: ISO8601DateFormatter().string(from: Date()), coverUrl: cover,
                libraryFolderId: folderName.map { "folder:" + $0 } ?? "imports", libraryFolderName: folderName ?? "Imports",
                replayGain: LocalReplayGain(url: destination))
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
    }
}

private enum ImportError: LocalizedError {
    case unsupported
    var errorDescription: String? { "Format audio non pris en charge." }
}
