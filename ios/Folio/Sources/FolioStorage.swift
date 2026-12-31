import Foundation
import UIKit

enum FolioConfig {
    static let appScheme = "folioapp"
    static let appHost = "folio.local"
    static let appOrigin = "folioapp://folio.local"
    static let mobileUA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
    static let baiduPanUA = "pan.baidu.com"
    static let baiduSliceBytes = 4 * 1024 * 1024

    static let zlibDefaultDomain = "zh.declaude.ru"
    static let zlibPresetDomains: [String] = [
        "zh.declaude.ru",
        "z-lib.by",
        "zh.z-lib.by",
        "zlib.ch",
        "zliba.ru",
        "zh.z-lib.gd",
        "z-lib.gd",
        "z-library.sk",
        "zh.z-library.sk",
        "1lib.sk",
        "z-lib.gl",
        "z-lib.fo",
    ]
    static let zlibAutoProbeCandidates: [String] = [
        "zh.declaude.ru",
        "z-lib.by",
        "zlib.ch",
        "zliba.ru",
        "z-lib.gd",
        "z-library.sk",
        "1lib.sk",
        "z-lib.gl",
    ]
    static let zlibDeprecatedDomains: Set<String> = [
        "z-library.ec", "singlelogin.se", "z-lib.fm", "zh.z-lib.fm", "z-lib.org", "z-lib.is", "z-lib.io",
    ]
    static let zlibCookieSyncHosts: [String] = [
        "zh.declaude.ru", "z-library.sk", "zh.z-library.sk", "1lib.sk", "z-lib.gd", "zh.z-lib.gd",
    ]

    static func isZlibDeprecated(_ host: String?) -> Bool {
        guard let h = host?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !h.isEmpty else {
            return true
        }
        return zlibDeprecatedDomains.contains(h)
    }

    static func sanitizeZlibDomain(_ input: String?) -> String {
        guard var s = input?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !s.isEmpty else {
            return zlibDefaultDomain
        }
        if let r = s.range(of: "^https?://", options: .regularExpression) { s.removeSubrange(r) }
        if let slash = s.firstIndex(of: "/") { s = String(s[..<slash]) }
        if let colon = s.firstIndex(of: ":") { s = String(s[..<colon]) }
        if s.hasPrefix("www.") { s = String(s.dropFirst(4)) }
        let ok = s.range(of: "^[a-z0-9.-]+\\.[a-z]{2,}$", options: .regularExpression) != nil
        if !ok || zlibDeprecatedDomains.contains(s) {
            return zlibDefaultDomain
        }
        return s
    }

    static func jsonQuote(_ str: String) -> String {
        if let data = try? JSONSerialization.data(withJSONObject: [str], options: []),
           let arr = String(data: data, encoding: .utf8),
           arr.count >= 2 {
            return String(arr.dropFirst().dropLast())
        }
        return "\"\""
    }
}

final class FolioStorage {
    static let shared = FolioStorage()

    let booksDir: URL
    let storeDir: URL
    private let fm = FileManager.default
    private let ioQueue = DispatchQueue(label: "com.folio.storage.io", qos: .userInitiated)

    private init() {
        let docs = fm.urls(for: .documentDirectory, in: .userDomainMask)[0]
        booksDir = docs.appendingPathComponent("books", isDirectory: true)
        storeDir = docs.appendingPathComponent("store", isDirectory: true)
        try? fm.createDirectory(at: booksDir, withIntermediateDirectories: true)
        try? fm.createDirectory(at: storeDir, withIntermediateDirectories: true)
    }

    static func safeId(_ raw: String) -> String {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
        return String(raw.unicodeScalars.filter { allowed.contains($0) })
    }

    static func safeStoreKey(_ key: String) -> String {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")
        return String(key.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" })
    }

    static func detectBookExtension(header: Data, totalBytes: Int64) -> String? {
        guard totalBytes >= 1024, header.count >= 2 else { return nil }
        let bytes = [UInt8](header)
        if bytes[0] == 0x50 && bytes[1] == 0x4B {
            return ".epub"
        }
        if bytes.count >= 68 {
            if let ident = String(bytes: bytes[60..<68], encoding: .ascii),
               ident == "BOOKMOBI" || ident == "TEXtREAd" {
                return ".mobi"
            }
        }
        return nil
    }

    static func detectBookExtension(at fileURL: URL) -> (ext: String, size: Int64)? {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: fileURL.path),
              let size = (attrs[.size] as? NSNumber)?.int64Value,
              size >= 1024,
              let fh = try? FileHandle(forReadingFrom: fileURL) else {
            return nil
        }
        defer { try? fh.close() }
        guard let head = try? fh.read(upToCount: 68),
              let ext = detectBookExtension(header: head, totalBytes: size) else {
            return nil
        }
        return (ext, size)
    }

    func findLocalBookFile(id: String) -> URL? {
        let sid = FolioStorage.safeId(id)
        guard !sid.isEmpty else { return nil }
        for ext in [".epub", ".mobi"] {
            let u = booksDir.appendingPathComponent(sid + ext)
            if fm.fileExists(atPath: u.path) { return u }
        }
        return nil
    }

    func deleteOtherVariants(id: String, keepExt: String) {
        let sid = FolioStorage.safeId(id)
        for ext in [".epub", ".mobi"] where ext != keepExt {
            let u = booksDir.appendingPathComponent(sid + ext)
            if fm.fileExists(atPath: u.path) {
                try? fm.removeItem(at: u)
            }
        }
    }

    @discardableResult
    func deleteBook(id: String) -> Bool {
        let sid = FolioStorage.safeId(id)
        guard !sid.isEmpty else { return true }
        var ok = true
        for ext in [".epub", ".mobi"] {
            let u = booksDir.appendingPathComponent(sid + ext)
            if fm.fileExists(atPath: u.path) {
                do { try fm.removeItem(at: u) } catch { ok = false }
            }
        }
        return ok
    }

    func listLocalBooks() -> [[String: Any]] {
        guard let files = try? fm.contentsOfDirectory(at: booksDir, includingPropertiesForKeys: [.fileSizeKey], options: .skipsHiddenFiles) else {
            return []
        }
        var out: [[String: Any]] = []
        for f in files {
            let name = f.lastPathComponent
            guard name.hasSuffix(".epub") || name.hasSuffix(".mobi") else { continue }
            let id = String(name.dropLast(5))
            let fmt = name.hasSuffix(".mobi") ? "mobi" : "epub"
            let size = (try? f.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            out.append([
                "id": id,
                "format": fmt,
                "fileName": name,
                "size": size,
                "url": "\(FolioConfig.appOrigin)/books/\(name)",
            ])
        }
        return out
    }

    func listLocalBooksJSON() -> String {
        let arr = listLocalBooks()
        if let data = try? JSONSerialization.data(withJSONObject: arr, options: []),
           let str = String(data: data, encoding: .utf8) {
            return str
        }
        return "[]"
    }

    func storeFileURL(key: String) -> URL {
        storeDir.appendingPathComponent(FolioStorage.safeStoreKey(key) + ".json")
    }

    func readStore(key: String) -> String {
        let u = storeFileURL(key: key)
        guard let data = try? Data(contentsOf: u),
              let str = String(data: data, encoding: .utf8) else {
            return ""
        }
        return str
    }

    func writeStore(key: String, value: String) {
        let u = storeFileURL(key: key)
        ioQueue.async {
            try? value.data(using: .utf8)?.write(to: u, options: .atomic)
        }
    }

    func readAllStoreMap() -> [String: String] {
        guard let files = try? fm.contentsOfDirectory(at: storeDir, includingPropertiesForKeys: nil, options: .skipsHiddenFiles) else {
            return [:]
        }
        var map: [String: String] = [:]
        for f in files where f.pathExtension == "json" {
            let key = f.deletingPathExtension().lastPathComponent
            if let data = try? Data(contentsOf: f),
               let str = String(data: data, encoding: .utf8) {
                map[key] = str
            }
        }
        return map
    }

    func readStoredZlibConfig() -> (domain: String, userId: String, userKey: String) {
        let raw = readStore(key: "zlibrary_config")
        guard let data = raw.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return ("", "", "")
        }
        let d = (obj["domain"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let uid = (obj["userId"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let ukey = (obj["userKey"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return (FolioConfig.isZlibDeprecated(d) ? "" : d, uid, ukey)
    }

    func guessMime(path: String) -> String {
        let lower = path.lowercased()
        if lower.hasSuffix(".html") || lower.hasSuffix(".htm") { return "text/html; charset=utf-8" }
        if lower.hasSuffix(".js") || lower.hasSuffix(".mjs") { return "application/javascript; charset=utf-8" }
        if lower.hasSuffix(".css") { return "text/css; charset=utf-8" }
        if lower.hasSuffix(".json") { return "application/json; charset=utf-8" }
        if lower.hasSuffix(".svg") { return "image/svg+xml" }
        if lower.hasSuffix(".png") { return "image/png" }
        if lower.hasSuffix(".jpg") || lower.hasSuffix(".jpeg") { return "image/jpeg" }
        if lower.hasSuffix(".webp") { return "image/webp" }
        if lower.hasSuffix(".woff2") { return "font/woff2" }
        if lower.hasSuffix(".ttf") { return "font/ttf" }
        if lower.hasSuffix(".epub") { return "application/epub+zip" }
        if lower.hasSuffix(".mobi") || lower.hasSuffix(".prc") || lower.hasSuffix(".azw") || lower.hasSuffix(".azw3") {
            return "application/x-mobipocket-ebook"
        }
        return "application/octet-stream"
    }
}

extension UIColor {
    convenience init?(folioHex: String) {
        var s = folioHex.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6, let val = UInt64(s, radix: 16) else { return nil }
        self.init(
            red: CGFloat((val >> 16) & 0xff) / 255.0,
            green: CGFloat((val >> 8) & 0xff) / 255.0,
            blue: CGFloat(val & 0xff) / 255.0,
            alpha: 1.0
        )
    }
}
