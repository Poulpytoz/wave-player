import Foundation
import SQLite3

/// SQLite is authoritative after a verified migration. The old JSON file is retained
/// as a recovery snapshot; it is never removed by this repository.
final class SQLiteLibrary {
    private let db: OpaquePointer
    private let url: URL
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    init(root: URL) throws {
        url = root.appendingPathComponent("library.sqlite")
        var connection: OpaquePointer?
        guard sqlite3_open_v2(url.path, &connection, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK,
              let connection else {
            let reason = connection.map { String(cString: sqlite3_errmsg($0)) } ?? "open failed"
            if let connection { sqlite3_close(connection) }
            throw Failure.sqlite(reason)
        }
        db = connection
        do {
            try execute("PRAGMA foreign_keys=ON")
            try execute("PRAGMA busy_timeout=5000")
            try execute("PRAGMA journal_mode=DELETE")
            try schema()
        } catch {
            sqlite3_close(connection)
            throw error
        }
    }

    deinit { sqlite3_close(db) }

    enum Failure: Error {
        case sqlite(String)
        case invalidMigration
        case corruptDatabase
    }

    private func execute(_ sql: String) throws {
        var message: UnsafeMutablePointer<CChar>?
        guard sqlite3_exec(db, sql, nil, nil, &message) == SQLITE_OK else {
            let reason = message.map { String(cString: $0) } ?? String(cString: sqlite3_errmsg(db))
            sqlite3_free(message)
            throw Failure.sqlite(reason)
        }
    }

    private func schema() throws {
        try execute("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)")
        if try scalar("SELECT count(*) FROM schema_version") == "0" {
            try execute("INSERT INTO schema_version VALUES (1)")
        }
        guard try scalar("SELECT version FROM schema_version") == "1" else { throw Failure.invalidMigration }
        try execute("CREATE TABLE IF NOT EXISTS migration (id INTEGER PRIMARY KEY CHECK(id=1), complete INTEGER NOT NULL CHECK(complete=1))")
        try execute("CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL)")
        try execute("CREATE TABLE IF NOT EXISTS tracks (id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, album TEXT NOT NULL, folder_id TEXT NOT NULL, added_at TEXT NOT NULL, payload BLOB NOT NULL, ordinal INTEGER NOT NULL DEFAULT 0)")
        if !(try columnExists("tracks", "ordinal")) {
            try execute("ALTER TABLE tracks ADD COLUMN ordinal INTEGER NOT NULL DEFAULT 0")
            try execute("UPDATE tracks SET ordinal=rowid")
        }
        try execute("CREATE INDEX IF NOT EXISTS tracks_title ON tracks(title COLLATE NOCASE)")
        try execute("CREATE INDEX IF NOT EXISTS tracks_artist ON tracks(artist COLLATE NOCASE)")
        try execute("CREATE INDEX IF NOT EXISTS tracks_album ON tracks(album COLLATE NOCASE)")
        try execute("CREATE INDEX IF NOT EXISTS tracks_folder ON tracks(folder_id)")
        try execute("CREATE INDEX IF NOT EXISTS tracks_added ON tracks(added_at)")
        try execute("CREATE TABLE IF NOT EXISTS folders (path TEXT PRIMARY KEY, payload BLOB NOT NULL, ordinal INTEGER NOT NULL DEFAULT 0)")
        if !(try columnExists("folders", "ordinal")) {
            try execute("ALTER TABLE folders ADD COLUMN ordinal INTEGER NOT NULL DEFAULT 0")
            try execute("UPDATE folders SET ordinal=rowid")
        }
        try execute("CREATE TABLE IF NOT EXISTS favorites (track_id TEXT PRIMARY KEY, added_at TEXT)")
        try execute("CREATE TABLE IF NOT EXISTS playlists (id TEXT PRIMARY KEY, payload BLOB NOT NULL, ordinal INTEGER NOT NULL DEFAULT 0)")
        if !(try columnExists("playlists", "ordinal")) {
            try execute("ALTER TABLE playlists ADD COLUMN ordinal INTEGER NOT NULL DEFAULT 0")
            try execute("UPDATE playlists SET ordinal=rowid")
        }
        try execute("CREATE TABLE IF NOT EXISTS playlist_tracks (playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE, ordinal INTEGER NOT NULL, track_id TEXT NOT NULL, PRIMARY KEY(playlist_id, ordinal))")
        try execute("CREATE INDEX IF NOT EXISTS playlist_tracks_track ON playlist_tracks(track_id)")
        try execute("CREATE TABLE IF NOT EXISTS queue (ordinal INTEGER PRIMARY KEY, track_id TEXT NOT NULL)")
        try execute("CREATE TABLE IF NOT EXISTS listening (track_id TEXT PRIMARY KEY, payload BLOB NOT NULL)")
        try execute("CREATE TABLE IF NOT EXISTS daily_listening (track_id TEXT NOT NULL, day TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(track_id, day))")
        try execute("CREATE TABLE IF NOT EXISTS bookmarks (track_id TEXT NOT NULL, ordinal INTEGER NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(track_id, ordinal))")
        try execute("CREATE TABLE IF NOT EXISTS search_history (ordinal INTEGER PRIMARY KEY, query TEXT NOT NULL)")
        try execute("CREATE TABLE IF NOT EXISTS imports (id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL)")
    }

    private func columnExists(_ table: String, _ column: String) throws -> Bool {
        var found = false
        try rows("PRAGMA table_info(\(table))") { row in
            if string(row, 1) == column { found = true }
        }
        return found
    }

    private func statement(_ sql: String) throws -> OpaquePointer {
        var result: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &result, nil) == SQLITE_OK, let result else {
            throw Failure.sqlite(String(cString: sqlite3_errmsg(db)))
        }
        return result
    }

    private func bind(_ statement: OpaquePointer, _ values: [Any?]) throws {
        for (offset, value) in values.enumerated() {
            let position = Int32(offset + 1)
            let result: Int32
            if let data = value as? Data {
                result = data.withUnsafeBytes { bytes in
                    sqlite3_bind_blob(statement, position, bytes.baseAddress, Int32(data.count), unsafeBitCast(-1, to: sqlite3_destructor_type.self))
                }
            } else if let string = value as? String {
                result = sqlite3_bind_text(statement, position, string, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
            } else if let number = value as? Int {
                result = sqlite3_bind_int64(statement, position, Int64(number))
            } else {
                result = sqlite3_bind_null(statement, position)
            }
            guard result == SQLITE_OK else { throw Failure.sqlite(String(cString: sqlite3_errmsg(db))) }
        }
    }

    private func insert(_ sql: String, _ values: [Any?]) throws {
        let query = try statement(sql)
        defer { sqlite3_finalize(query) }
        try bind(query, values)
        guard sqlite3_step(query) == SQLITE_DONE else { throw Failure.sqlite(String(cString: sqlite3_errmsg(db))) }
    }

    private func scalar(_ sql: String) throws -> String? {
        let query = try statement(sql)
        defer { sqlite3_finalize(query) }
        guard sqlite3_step(query) == SQLITE_ROW else { return nil }
        guard let value = sqlite3_column_text(query, 0) else { return nil }
        return String(cString: value)
    }

    var isMigrated: Bool {
        (try? scalar("SELECT complete FROM migration WHERE id=1")) == "1"
    }

    func verify() throws {
        guard try scalar("PRAGMA integrity_check") == "ok",
              try scalar("PRAGMA foreign_key_check") == nil else { throw Failure.corruptDatabase }
    }

    func verifiedTrackCount() throws -> Int {
        try verify()
        guard isMigrated, let value = try scalar("SELECT count(*) FROM tracks"), let count = Int(value) else {
            throw Failure.invalidMigration
        }
        return count
    }

    func save(_ index: LocalIndex, verifyRoundTrip: Bool = false) throws {
        try execute("BEGIN IMMEDIATE")
        do {
            // Metadata retains optional fields and their nil/default semantics. Large
            // collections live in separate tables and are reconstructed on load.
            var metadata = index
            metadata.tracks = []
            metadata.importedFolders = index.importedFolders.map { _ in [] }
            metadata.favorites = []
            // A date may survive a temporarily missing favorite reference.
            metadata.favoriteDates = index.favoriteDates
            metadata.playlists = []
            metadata.queue = []
            metadata.listening = index.listening.map { _ in [:] }
            metadata.dailyListening = index.dailyListening?.mapValues { _ in [:] }
            metadata.bookmarks = index.bookmarks?.mapValues { _ in [] }
            metadata.searchHistory = index.searchHistory.map { _ in [] }
            try insert("INSERT OR REPLACE INTO state(id,payload) VALUES(1,?)", [try encoder.encode(metadata)])
            for table in ["playlist_tracks", "favorites", "folders", "playlists", "queue", "listening", "daily_listening", "bookmarks", "search_history"] {
                try execute("DELETE FROM \(table)")
            }
            var storedTracks: [String: Data] = [:]
            try rows("SELECT id,payload FROM tracks") { row in
                storedTracks[string(row, 0)] = data(row, 1)
            }
            for (ordinal, track) in index.tracks.enumerated() {
                let payload = try encoder.encode(track)
                if storedTracks.removeValue(forKey: track.id) != payload {
                    try insert("INSERT INTO tracks(id,title,artist,album,folder_id,added_at,payload,ordinal) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,artist=excluded.artist,album=excluded.album,folder_id=excluded.folder_id,added_at=excluded.added_at,payload=excluded.payload,ordinal=excluded.ordinal", [track.id, track.title, track.artist, track.album, track.libraryFolderId, track.addedAt, payload, ordinal])
                } else {
                    try insert("UPDATE tracks SET ordinal=? WHERE id=? AND ordinal<>?", [ordinal, track.id, ordinal])
                }
            }
            for id in storedTracks.keys {
                try insert("DELETE FROM tracks WHERE id=?", [id])
            }
            for (ordinal, folder) in (index.importedFolders ?? []).enumerated() {
                try insert("INSERT INTO folders(path,payload,ordinal) VALUES(?,?,?)", [folder.path, try encoder.encode(folder), ordinal])
            }
            for id in index.favorites {
                try insert("INSERT INTO favorites VALUES(?,?)", [id, index.favoriteDates?[id]])
            }
            for (ordinal, playlist) in index.playlists.enumerated() {
                try insert("INSERT INTO playlists(id,payload,ordinal) VALUES(?,?,?)", [playlist.id, try encoder.encode(playlist), ordinal])
                for (ordinal, id) in playlist.trackIds.enumerated() {
                    try insert("INSERT INTO playlist_tracks VALUES(?,?,?)", [playlist.id, ordinal, id])
                }
            }
            for (ordinal, id) in index.queue.enumerated() { try insert("INSERT INTO queue VALUES(?,?)", [ordinal, id]) }
            for (id, stats) in index.listening ?? [:] { try insert("INSERT INTO listening VALUES(?,?)", [id, try encoder.encode(stats)]) }
            for (id, days) in index.dailyListening ?? [:] {
                for (day, stats) in days { try insert("INSERT INTO daily_listening VALUES(?,?,?)", [id, day, try encoder.encode(stats)]) }
            }
            for (id, markers) in index.bookmarks ?? [:] {
                for (ordinal, marker) in markers.enumerated() { try insert("INSERT INTO bookmarks VALUES(?,?,?)", [id, ordinal, try encoder.encode(marker)]) }
            }
            for (ordinal, query) in (index.searchHistory ?? []).enumerated() {
                try insert("INSERT INTO search_history VALUES(?,?)", [ordinal, query])
            }
            try insert("INSERT OR REPLACE INTO migration VALUES(1,1)", [])
            if verifyRoundTrip {
                try verify()
                let roundTrip = try load()
                guard roundTrip.tracks == index.tracks,
                      roundTrip.playlists == index.playlists,
                      roundTrip.queue == index.queue,
                      roundTrip.favorites == index.favorites,
                      roundTrip.favoriteDates == index.favoriteDates,
                      roundTrip.searchHistory == index.searchHistory,
                      roundTrip.listening == index.listening,
                      roundTrip.importedFolders == index.importedFolders,
                      roundTrip.dailyListening == index.dailyListening,
                      roundTrip.bookmarks == index.bookmarks else {
                    throw Failure.invalidMigration
                }
            }
            try execute("COMMIT")
        } catch {
            try? execute("ROLLBACK")
            throw error
        }
    }

    private func rows(_ sql: String, _ visit: (OpaquePointer) throws -> Void) throws {
        let query = try statement(sql)
        defer { sqlite3_finalize(query) }
        while true {
            let status = sqlite3_step(query)
            if status == SQLITE_DONE { break }
            guard status == SQLITE_ROW else { throw Failure.sqlite(String(cString: sqlite3_errmsg(db))) }
            try visit(query)
        }
    }

    private func string(_ row: OpaquePointer, _ column: Int32) -> String {
        sqlite3_column_text(row, column).map { String(cString: $0) } ?? ""
    }

    private func data(_ row: OpaquePointer, _ column: Int32) -> Data {
        guard let bytes = sqlite3_column_blob(row, column) else { return Data() }
        return Data(bytes: bytes, count: Int(sqlite3_column_bytes(row, column)))
    }

    func load() throws -> LocalIndex {
        try verify()
        guard isMigrated else { throw Failure.invalidMigration }
        var index: LocalIndex?
        try rows("SELECT payload FROM state WHERE id=1") { row in
            index = try decoder.decode(LocalIndex.self, from: data(row, 0))
        }
        guard var result = index else { throw Failure.corruptDatabase }
        try rows("SELECT payload FROM tracks ORDER BY ordinal") { result.tracks.append(try decoder.decode(LocalTrack.self, from: data($0, 0))) }
        var folders: [ImportedFolder] = []
        try rows("SELECT payload FROM folders ORDER BY ordinal") { folders.append(try decoder.decode(ImportedFolder.self, from: data($0, 0))) }
        if result.importedFolders != nil { result.importedFolders = folders }
        var dates: [String: String] = [:]
        try rows("SELECT track_id,added_at FROM favorites") { row in
            let id = string(row, 0)
            result.favorites.insert(id)
            if sqlite3_column_type(row, 1) != SQLITE_NULL { dates[id] = string(row, 1) }
        }
        if result.favoriteDates != nil { result.favoriteDates?.merge(dates) { _, stored in stored } }
        try rows("SELECT payload FROM playlists ORDER BY ordinal") { result.playlists.append(try decoder.decode(LocalPlaylist.self, from: data($0, 0))) }
        try rows("SELECT track_id FROM queue ORDER BY ordinal") { result.queue.append(string($0, 0)) }
        var listening: [String: LocalListeningStats] = [:]
        try rows("SELECT track_id,payload FROM listening") { listening[string($0, 0)] = try decoder.decode(LocalListeningStats.self, from: data($0, 1)) }
        if result.listening != nil { result.listening = listening }
        var daily: [String: [String: DailyListening]] = [:]
        try rows("SELECT track_id,day,payload FROM daily_listening") { row in
            daily[string(row, 0), default: [:]][string(row, 1)] = try decoder.decode(DailyListening.self, from: data(row, 2))
        }
        if result.dailyListening != nil {
            for (id, entries) in daily { result.dailyListening?[id] = entries }
        }
        var bookmarks: [String: [LocalBookmark]] = [:]
        try rows("SELECT track_id,payload FROM bookmarks ORDER BY track_id,ordinal") { row in
            bookmarks[string(row, 0), default: []].append(try decoder.decode(LocalBookmark.self, from: data(row, 1)))
        }
        if result.bookmarks != nil { result.bookmarks?.merge(bookmarks) { _, stored in stored } }
        var searches: [String] = []
        try rows("SELECT query FROM search_history ORDER BY ordinal") { searches.append(string($0, 0)) }
        if result.searchHistory != nil { result.searchHistory = searches }
        return result
    }
}

