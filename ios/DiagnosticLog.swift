import Foundation

final class DiagnosticLog {
    static let shared = DiagnosticLog()
    private let queue = DispatchQueue(label: "fr.waveplayer.diagnostics")
    private let file: URL
    private let limit = 256_000

    private init() {
        let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        file = directory.appendingPathComponent("WavePlayer-Diagnostic.txt")
    }

    func record(_ event: String, error: Error? = nil, milliseconds: Int? = nil) {
        // Call sites pass fixed event names. Error descriptions and user file paths stay out of exports.
        let code = error.map { " \(($0 as NSError).domain):\(($0 as NSError).code)" } ?? ""
        let duration = milliseconds.map { " \($0)ms" } ?? ""
        let line = "\(ISO8601DateFormatter().string(from: Date())) \(event)\(code)\(duration)\n"
        queue.async {
            var data = (try? Data(contentsOf: self.file)) ?? Data()
            data.append(Data(line.utf8))
            if data.count > self.limit {
                let tail = data.suffix(self.limit / 2)
                data = Data(tail.drop(while: { $0 != 10 }).dropFirst())
            }
            try? data.write(to: self.file, options: .atomic)
        }
    }

    func export() -> URL? {
        queue.sync {
            guard FileManager.default.fileExists(atPath: file.path) else { return nil }
            let destination = FileManager.default.temporaryDirectory
                .appendingPathComponent("WavePlayer-Diagnostic-\(UUID().uuidString).txt")
            do {
                try FileManager.default.copyItem(at: file, to: destination)
                return destination
            } catch { return nil }
        }
    }

    func recent() -> String {
        queue.sync {
            guard let data = try? Data(contentsOf: file) else { return "Journal vide." }
            return String(decoding: data.suffix(8_000), as: UTF8.self)
        }
    }

    func clear() {
        queue.sync { try? FileManager.default.removeItem(at: file) }
    }
}
