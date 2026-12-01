import AVFoundation
import ImageIO
import UIKit

struct LocalTrack: Codable {
    let id: String
    let title: String
    let artist: String
    let album: String
    let albumArtist: String
    let genre: [String]
    let duration: Double
    let relPath: String
    let filename: String
    let size: Int
    let addedAt: String
    let coverUrl: String?
    let libraryFolderId: String
    let libraryFolderName: String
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
    var playlists: [LocalPlaylist] = []
    var queue: [String] = []
    var index = 0
    var position = 0.0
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

    func copyTrack(_ source: URL) throws -> LocalTrack {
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
               let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 600
               ] as CFDictionary),
               let jpeg = UIImage(cgImage: thumbnail).jpegData(compressionQuality: 0.85) {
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
                duration: player.duration, relPath: source.lastPathComponent, filename: filename,
                size: size, addedAt: ISO8601DateFormatter().string(from: Date()), coverUrl: cover,
                libraryFolderId: "imports", libraryFolderName: "Imports")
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
