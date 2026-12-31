import Foundation
import WebKit

final class FolioSchemeHandler: NSObject, WKURLSchemeHandler {
    private let lock = NSLock()
    private var activeTaskIds = Set<ObjectIdentifier>()

    private let coverSession: URLSession = {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 10
        cfg.timeoutIntervalForResource = 15
        return URLSession(configuration: cfg)
    }()

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let tid = ObjectIdentifier(urlSchemeTask)
        lock.lock()
        activeTaskIds.insert(tid)
        lock.unlock()

        guard let url = urlSchemeTask.request.url else {
            finish(task: urlSchemeTask, tid: tid, status: 400, mime: "text/plain", data: Data())
            return
        }

        let path = url.path
        if path.hasPrefix("/app/") || path == "/app" {
            var rel = path.hasPrefix("/app/") ? String(path.dropFirst(5)) : "index.html"
            if rel.isEmpty || rel.hasSuffix("/") { rel += "index.html" }
            serveWebAsset(relPath: rel, task: urlSchemeTask, tid: tid)
            return
        }
        if path.hasPrefix("/books/") {
            let name = String(path.dropFirst(7))
            serveBookFile(rawName: name, task: urlSchemeTask, tid: tid)
            return
        }
        if path == "/cover" {
            let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
            let raw = comps?.queryItems?.first(where: { $0.name == "url" })?.value ?? ""
            serveCoverProxy(rawUrl: raw, task: urlSchemeTask, tid: tid)
            return
        }
        finish(task: urlSchemeTask, tid: tid, status: 404, mime: "text/plain", data: Data("Not Found".utf8))
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let tid = ObjectIdentifier(urlSchemeTask)
        lock.lock()
        activeTaskIds.remove(tid)
        lock.unlock()
    }

    private func isTaskActive(_ tid: ObjectIdentifier) -> Bool {
        lock.lock()
        let ok = activeTaskIds.contains(tid)
        lock.unlock()
        return ok
    }

    private func finish(task: WKURLSchemeTask, tid: ObjectIdentifier, status: Int, mime: String, data: Data, extraHeaders: [String: String] = [:]) {
        let deliver = {
            self.lock.lock()
            let active = self.activeTaskIds.remove(tid) != nil
            self.lock.unlock()
            guard active, let url = task.request.url else { return }

            var headers: [String: String] = [
                "Content-Type": mime,
                "Content-Length": "\(data.count)",
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "no-cache",
            ]
            for (k, v) in extraHeaders { headers[k] = v }

            if let resp = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) {
                task.didReceive(resp)
                task.didReceive(data)
                task.didFinish()
            } else {
                task.didFailWithError(NSError(domain: "FolioScheme", code: status))
            }
        }
        if Thread.isMainThread {
            deliver()
        } else {
            DispatchQueue.main.async(execute: deliver)
        }
    }

    private func serveWebAsset(relPath: String, task: WKURLSchemeTask, tid: ObjectIdentifier) {
        guard let webRoot = Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true) else {
            finish(task: task, tid: tid, status: 404, mime: "text/plain", data: Data("Missing web bundle".utf8))
            return
        }
        let target = webRoot.appendingPathComponent(relPath).standardizedFileURL
        guard target.path.hasPrefix(webRoot.standardizedFileURL.path),
              let data = try? Data(contentsOf: target) else {
            finish(task: task, tid: tid, status: 404, mime: "text/plain", data: Data("Asset not found".utf8))
            return
        }
        let mime = FolioStorage.shared.guessMime(path: relPath)
        finish(task: task, tid: tid, status: 200, mime: mime, data: data)
    }

    private func serveBookFile(rawName: String, task: WKURLSchemeTask, tid: ObjectIdentifier) {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")
        let safe = String(rawName.unicodeScalars.filter { allowed.contains($0) })
        let fileURL = FolioStorage.shared.booksDir.appendingPathComponent(safe)
        DispatchQueue.global(qos: .userInitiated).async {
            guard self.isTaskActive(tid) else { return }
            guard let data = try? Data(contentsOf: fileURL) else {
                self.finish(task: task, tid: tid, status: 404, mime: "text/plain", data: Data("Book not found".utf8))
                return
            }
            let mime = safe.lowercased().hasSuffix(".mobi")
                ? "application/x-mobipocket-ebook"
                : "application/epub+zip"
            self.finish(task: task, tid: tid, status: 200, mime: mime, data: data, extraHeaders: [
                "Cache-Control": "no-store",
            ])
        }
    }

    private func serveCoverProxy(rawUrl: String, task: WKURLSchemeTask, tid: ObjectIdentifier) {
        guard let targetUrl = URL(string: rawUrl),
              let scheme = targetUrl.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            finish(task: task, tid: tid, status: 400, mime: "text/plain", data: Data())
            return
        }
        var req = URLRequest(url: targetUrl)
        req.setValue(FolioConfig.mobileUA, forHTTPHeaderField: "User-Agent")
        req.setValue("https://book.douban.com/", forHTTPHeaderField: "Referer")

        coverSession.dataTask(with: req) { [weak self] data, response, _ in
            guard let self = self, self.isTaskActive(tid) else { return }
            guard let http = response as? HTTPURLResponse,
                  (200..<300).contains(http.statusCode),
                  let data = data else {
                let code = (response as? HTTPURLResponse)?.statusCode ?? 502
                self.finish(task: task, tid: tid, status: code, mime: "text/plain", data: Data())
                return
            }
            let ct = (http.value(forHTTPHeaderField: "Content-Type") ?? "image/jpeg")
                .split(separator: ";").first.map { String($0).trimmingCharacters(in: .whitespaces) } ?? "image/jpeg"
            self.finish(task: task, tid: tid, status: 200, mime: ct, data: data, extraHeaders: [
                "Cache-Control": "public, max-age=86400",
            ])
        }.resume()
    }
}
