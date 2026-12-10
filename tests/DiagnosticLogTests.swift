import Foundation

@main
enum DiagnosticLogTests {
    static func main() {
        let log = DiagnosticLog.shared
        log.clear()
        assert(log.recent() == "Journal vide.")
        log.record("test.import.completed", milliseconds: 42)
        assert(log.recent().contains("test.import.completed 42ms"))
        guard let exported = log.export(), let text = try? String(contentsOf: exported, encoding: .utf8) else {
            fatalError("Diagnostic export failed")
        }
        assert(text.contains("test.import.completed"))
        try? FileManager.default.removeItem(at: exported)
        log.clear()
        assert(log.recent() == "Journal vide.")
    }
}
