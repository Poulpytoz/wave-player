import AVFoundation
import Foundation

struct LocalReplayGain: Codable, Equatable {
    private var values: [String: Double] = [:]

    init(url: URL) {
        switch url.pathExtension.lowercased() {
        case "mp3": readID3(url)
        case "flac": readFLAC(url)
        default: break
        }
        for item in AVURLAsset(url: url).metadata {
            if let key = item.key as? String, let value = item.stringValue { add(key, value) }
            if let identifier = item.identifier?.rawValue, let value = item.stringValue {
                add(identifier.components(separatedBy: "/").last ?? identifier, value)
            }
        }
    }

    func decibels(mode: String) -> Double {
        let group = mode == "album" && values["REPLAYGAIN_ALBUM_GAIN"] != nil ? "ALBUM" : "TRACK"
        guard let gain = values["REPLAYGAIN_\(group)_GAIN"] else { return 0 }
        let peak = values["REPLAYGAIN_\(group)_PEAK"] ?? 1
        return max(-30, min(gain, -20 * log10(peak)))
    }

    private mutating func add(_ key: String, _ value: String) {
        let name = key.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard ["REPLAYGAIN_TRACK_GAIN", "REPLAYGAIN_ALBUM_GAIN", "REPLAYGAIN_TRACK_PEAK", "REPLAYGAIN_ALBUM_PEAK"].contains(name),
              values[name] == nil,
              let number = Double(value.trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased().replacingOccurrences(of: "db", with: "").trimmingCharacters(in: .whitespaces)),
              number.isFinite, name.hasSuffix("_PEAK") ? (number > 0 && number <= 64) : abs(number) <= 60 else { return }
        values[name] = number
    }

    private mutating func readID3(_ url: URL) {
        guard let file = try? FileHandle(forReadingFrom: url) else { return }
        defer { try? file.close() }
        guard let header = try? file.read(upToCount: 10), header.count == 10,
              header.prefix(3) == Data("ID3".utf8), [3, 4].contains(header[3]),
              header[5] & 0xC0 == 0 else { return }
        let version = header[3]
        let length = header[6...9].reduce(0) { ($0 << 7) | Int($1 & 0x7f) }
        guard length > 0, length <= 2_000_000, let tag = try? file.read(upToCount: length) else { return }
        var index = 0
        while index + 10 <= tag.count {
            let frame = tag[index..<(index + 4)]
            let shift = version == 4 ? 7 : 8
            let size = tag[(index + 4)..<(index + 8)].reduce(0) { ($0 << shift) | Int($1) }
            let flags = tag[index + 9]
            index += 10
            guard size > 1, size <= tag.count - index else { break }
            if frame == Data("TXXX".utf8), flags == 0 {
                let encoding = tag[index]
                let encodings: [String.Encoding] = [.isoLatin1, .utf16, .utf16BigEndian, .utf8]
                if Int(encoding) < encodings.count,
                   let text = String(data: tag[(index + 1)..<(index + size)], encoding: encodings[Int(encoding)]) {
                    let fields = text.split(separator: "\0")
                    if fields.count >= 2 { add(String(fields[0]), String(fields[1])) }
                }
            }
            index += size
        }
    }

    private mutating func readFLAC(_ url: URL) {
        guard let file = try? FileHandle(forReadingFrom: url) else { return }
        defer { try? file.close() }
        guard let signature = try? file.read(upToCount: 4), signature == Data("fLaC".utf8) else { return }
        for _ in 0..<128 {
            guard let block = try? file.read(upToCount: 4), block.count == 4 else { return }
            let size = block[1...3].reduce(0) { ($0 << 8) | Int($1) }
            if block[0] & 0x7f == 4, size <= 2_000_000,
               let comments = try? file.read(upToCount: size), comments.count == size {
                readComments(comments)
                return
            }
            if block[0] & 0x80 != 0 { return }
            guard (try? file.seek(toOffset: file.offset() + UInt64(size))) != nil else { return }
        }
    }

    private mutating func readComments(_ data: Data) {
        var index = 0
        func readLength() -> Int? {
            guard index + 4 <= data.count else { return nil }
            let value = (0..<4).reduce(0) { $0 | (Int(data[index + $1]) << ($1 * 8)) }
            index += 4
            return value
        }
        guard let vendor = readLength(), vendor <= data.count - index else { return }
        index += vendor
        guard let count = readLength() else { return }
        for _ in 0..<min(10_000, count) {
            guard let size = readLength(), size <= data.count - index else { return }
            if let text = String(data: data[index..<(index + size)], encoding: .utf8),
               let separator = text.firstIndex(of: "=") {
                add(String(text[..<separator]), String(text[text.index(after: separator)...]))
            }
            index += size
        }
    }
}
