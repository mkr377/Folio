import Foundation
import CryptoKit
import WebKit

private final class NoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

final class FolioNetworkService {
    static let shared = FolioNetworkService()

    private let noRedirectDelegate = NoRedirectSessionDelegate()
    private let dirCacheLock = NSLock()
    private var baiduDirCache: [String: (ts: TimeInterval, map: [String: Int64])] = [:]

    private lazy var session: URLSession = {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 300
        cfg.httpShouldSetCookies = false
        return URLSession(configuration: cfg, delegate: noRedirectDelegate, delegateQueue: nil)
    }()

    private init() {}

    // MARK: - Cookie Utilities

    static func mergeCookies(_ baseCookie: String, _ overrideCookie: String) -> String {
        var map: [String: String] = [:]
        var order: [String] = []
        for src in [baseCookie, overrideCookie] {
            for part in src.split(separator: ";") {
                let p = part.trimmingCharacters(in: .whitespaces)
                guard let eq = p.firstIndex(of: "=") else { continue }
                let k = String(p[..<eq]).trimmingCharacters(in: .whitespaces)
                let v = String(p[p.index(after: eq)...]).trimmingCharacters(in: .whitespaces)
                if !k.isEmpty {
                    if map[k] == nil { order.append(k) }
                    map[k] = v
                }
            }
        }
        return order.compactMap { k in map[k].map { "\(k)=\($0)" } }.joined(separator: "; ")
    }

    func fetchWebKitCookieHeader(for url: URL, completion: @escaping (String) -> Void) {
        DispatchQueue.main.async {
            WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
                let host = (url.host ?? "").lowercased()
                let matched = cookies.filter { ck in
                    let d = ck.domain.lowercased()
                    if d.hasPrefix(".") {
                        let bare = String(d.dropFirst())
                        return host == bare || host.hasSuffix(d)
                    }
                    return host == d
                }
                let header = matched.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
                completion(header)
            }
        }
    }

    func injectStoredZlibCookies(for targetUrlString: String, completion: (() -> Void)? = nil) {
        let cfg = FolioStorage.shared.readStoredZlibConfig()
        guard !cfg.userId.isEmpty, !cfg.userKey.isEmpty,
              let url = URL(string: targetUrlString),
              let host = url.host, !host.isEmpty else {
            completion?()
            return
        }
        var hosts = [host]
        for h in FolioConfig.zlibCookieSyncHosts where !hosts.contains(where: { $0.caseInsensitiveCompare(h) == .orderedSame }) {
            hosts.append(h)
        }
        DispatchQueue.main.async {
            let store = WKWebsiteDataStore.default().httpCookieStore
            let group = DispatchGroup()
            for h in hosts {
                let parts = h.split(separator: ".")
                var domains = [h]
                if parts.count >= 2 {
                    domains.append(".\(parts[parts.count - 2]).\(parts[parts.count - 1])")
                }
                for dom in domains {
                    for (name, val) in [("remix_userid", cfg.userId), ("remix_userkey", cfg.userKey)] {
                        if let ck = HTTPCookie(properties: [
                            .domain: dom,
                            .path: "/",
                            .name: name,
                            .value: val,
                            .secure: "TRUE",
                            .expires: Date().addingTimeInterval(365 * 86400),
                        ]) {
                            group.enter()
                            store.setCookie(ck) { group.leave() }
                        }
                    }
                }
            }
            group.notify(queue: .main) { completion?() }
        }
    }

    // MARK: - Synchronous Blocking Request Helper (called from background queue)

    private func sendOnceSync(_ request: URLRequest, timeout: TimeInterval = 15) -> (data: Data, response: HTTPURLResponse?, error: Error?) {
        var req = request
        req.timeoutInterval = timeout
        let sem = DispatchSemaphore(value: 0)
        var resData = Data()
        var resHttp: HTTPURLResponse?
        var resErr: Error?
        let task = session.dataTask(with: req) { data, response, err in
            if let d = data { resData = d }
            resHttp = response as? HTTPURLResponse
            resErr = err
            sem.signal()
        }
        task.resume()
        if sem.wait(timeout: .now() + timeout + 2) == .timedOut {
            task.cancel()
            return (Data(), nil, NSError(domain: "FolioNet", code: -1001, userInfo: [NSLocalizedDescriptionKey: "请求超时"]))
        }
        return (resData, resHttp, resErr)
    }

    private func getWebKitCookiesSync(for url: URL) -> String {
        let sem = DispatchSemaphore(value: 0)
        var result = ""
        fetchWebKitCookieHeader(for: url) { header in
            result = header
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + 2)
        return result
    }

    // MARK: - Generic HTTP Request (with manual redirect & WebKit Cookie merge)

    func httpRequest(method: String, urlStr: String, headersJson: String, body: String, completion: @escaping (Int, String, String) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            var currentUrlStr = urlStr
            var currentMethod = method.isEmpty ? "GET" : method.uppercased()
            var customHeaders: [String: String] = [:]
            if let data = headersJson.data(using: .utf8),
               let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                for (k, v) in obj { customHeaders[k] = "\(v)" }
            }

            var finalCode = 0
            var finalData = Data()
            var lastErr: Error?

            for _ in 0..<5 {
                guard let url = URL(string: currentUrlStr) else {
                    completion(0, "", "无效 URL")
                    return
                }
                var req = URLRequest(url: url)
                req.httpMethod = currentMethod
                req.setValue(FolioConfig.mobileUA, forHTTPHeaderField: "User-Agent")

                var extraCookie = ""
                for (k, v) in customHeaders {
                    if k.lowercased() == "cookie" { extraCookie = v }
                    else { req.setValue(v, forHTTPHeaderField: k) }
                }
                let wkCookie = self.getWebKitCookiesSync(for: url)
                let merged = FolioNetworkService.mergeCookies(wkCookie, extraCookie)
                if !merged.isEmpty { req.setValue(merged, forHTTPHeaderField: "Cookie") }

                if !body.isEmpty && (currentMethod == "POST" || currentMethod == "PUT") {
                    req.httpBody = body.data(using: .utf8)
                }

                let res = self.sendOnceSync(req, timeout: 12)
                if let err = res.error {
                    lastErr = err
                    break
                }
                guard let http = res.response else { break }
                finalCode = http.statusCode
                finalData = res.data

                if [301, 302, 303, 307, 308].contains(finalCode),
                   let loc = http.value(forHTTPHeaderField: "Location"), !loc.isEmpty,
                   let nextUrl = URL(string: loc, relativeTo: url)?.absoluteURL {
                    if nextUrl.absoluteString == currentUrlStr { break }
                    currentUrlStr = nextUrl.absoluteString
                    if finalCode == 303 { currentMethod = "GET" }
                    continue
                }
                break
            }

            if let err = lastErr, finalCode == 0 {
                completion(0, "", err.localizedDescription)
            } else {
                let text = String(data: finalData, encoding: .utf8) ?? String(data: finalData, encoding: .isoLatin1) ?? ""
                completion(finalCode, text, "")
            }
        }
    }

    // MARK: - Streaming Book Download (EPUB + MOBI with progress)

    func downloadBook(urlStr: String, bookId: String, headersJson: String, onProgress: @escaping (String, Int) -> Void, completion: @escaping (Int, String, String) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            let safeId = FolioStorage.safeId(bookId)
            guard !safeId.isEmpty else {
                completion(400, "", "无效书籍 ID")
                return
            }
            var customHeaders: [String: String] = [:]
            if let data = headersJson.data(using: .utf8),
               let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                for (k, v) in obj { customHeaders[k] = "\(v)" }
            }
            self.streamDownloadBook(
                initialUrlStr: urlStr,
                safeId: safeId,
                customHeaders: customHeaders,
                useWebKitCookies: true,
                onProgress: onProgress,
                completion: completion
            )
        }
    }

    private func streamDownloadBook(
        initialUrlStr: String,
        safeId: String,
        customHeaders: [String: String],
        useWebKitCookies: Bool,
        onProgress: @escaping (String, Int) -> Void,
        completion: @escaping (Int, String, String) -> Void
    ) {
        var currentUrlStr = initialUrlStr
        var finalUrl: URL?
        var finalHeaders: [String: String] = [:]

        // Resolve redirects first via HEAD/GET? Some servers dislike HEAD (e.g. Baidu dlink / LibGen), so download with streaming delegate
        for _ in 0..<8 {
            guard let url = URL(string: currentUrlStr) else {
                completion(0, "", "无效下载链接")
                return
            }
            var headers = customHeaders
            if headers.keys.first(where: { $0.lowercased() == "user-agent" }) == nil {
                headers["User-Agent"] = FolioConfig.mobileUA
            }
            if useWebKitCookies {
                let extra = headers.first(where: { $0.key.lowercased() == "cookie" })?.value ?? ""
                let wk = getWebKitCookiesSync(for: url)
                let merged = FolioNetworkService.mergeCookies(wk, extra)
                if !merged.isEmpty { headers["Cookie"] = merged }
            }
            finalUrl = url
            finalHeaders = headers

            let helper = StreamDownloadTaskHelper(
                safeId: safeId,
                onProgress: onProgress
            )
            let result = helper.execute(url: url, headers: headers)
            if let redirectLoc = result.redirectLocation,
               let nextUrl = URL(string: redirectLoc, relativeTo: url)?.absoluteURL,
               nextUrl.absoluteString != currentUrlStr {
                currentUrlStr = nextUrl.absoluteString
                continue
            }
            if let err = result.error {
                completion(result.statusCode, "", err)
                return
            }
            guard let tmpFile = result.tempFileURL else {
                completion(result.statusCode, "", "下载响应异常 HTTP \(result.statusCode)")
                return
            }
            guard let detected = FolioStorage.detectBookExtension(at: tmpFile) else {
                try? FileManager.default.removeItem(at: tmpFile)
                completion(result.statusCode, "", "下载内容不是有效的 EPUB 或 MOBI 文件")
                return
            }
            let outURL = FolioStorage.shared.booksDir.appendingPathComponent(safeId + detected.ext)
            FolioStorage.shared.deleteOtherVariants(id: safeId, keepExt: detected.ext)
            try? FileManager.default.removeItem(at: outURL)
            do {
                try FileManager.default.moveItem(at: tmpFile, to: outURL)
                let payload: [String: Any] = [
                    "id": safeId,
                    "format": String(detected.ext.dropFirst()),
                    "size": detected.size,
                    "url": "\(FolioConfig.appOrigin)/books/\(safeId)\(detected.ext)",
                ]
                let jsonData = try JSONSerialization.data(withJSONObject: payload, options: [])
                completion(200, String(data: jsonData, encoding: .utf8) ?? "{}", "")
            } catch {
                try? FileManager.default.removeItem(at: tmpFile)
                completion(500, "", "保存电子书失败：\(error.localizedDescription)")
            }
            return
        }
        _ = (finalUrl, finalHeaders)
        completion(0, "", "重定向次数过多")
    }

    // MARK: - Z-Library Domain Probing & Redirect Discovery

    func probeZlibDomainSync(_ rawDomain: String) -> [String: Any] {
        let start = Date()
        var input = rawDomain.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let r = input.range(of: "^https?://", options: .regularExpression) { input.removeSubrange(r) }
        if let slash = input.firstIndex(of: "/") { input = String(input[..<slash]) }
        if let colon = input.firstIndex(of: ":") { input = String(input[..<colon]) }
        if input.hasPrefix("www.") { input = String(input.dropFirst(4)) }

        var out: [String: Any] = ["input": input, "ok": false]
        let validFormat = input.range(of: "^[a-z0-9.-]+\\.[a-z]{2,}$", options: .regularExpression) != nil
        if !validFormat || FolioConfig.zlibDeprecatedDomains.contains(input) {
            out["error"] = "域名已失效或格式不正确"
            return out
        }

        var currentUrl = "https://\(input)/"
        var finalHost = input
        var homeCode = 0
        var homeBody = ""
        var zBackend = ""
        var serverHdr = ""

        for _ in 0..<6 {
            guard let url = URL(string: currentUrl) else { break }
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.setValue(FolioConfig.mobileUA, forHTTPHeaderField: "User-Agent")
            req.setValue("text/html,application/xhtml+xml,*/*;q=0.8", forHTTPHeaderField: "Accept")
            let res = sendOnceSync(req, timeout: 4.5)
            if let err = res.error {
                out["error"] = err.localizedDescription
                out["latencyMs"] = Int(Date().timeIntervalSince(start) * 1000)
                return out
            }
            guard let http = res.response else { break }
            homeCode = http.statusCode
            if [301, 302, 303, 307, 308].contains(homeCode),
               let loc = http.value(forHTTPHeaderField: "Location"), !loc.isEmpty,
               let nextUrl = URL(string: loc, relativeTo: url)?.absoluteURL {
                if nextUrl.absoluteString == currentUrl { break }
                currentUrl = nextUrl.absoluteString
                if let h = nextUrl.host?.lowercased(), !h.isEmpty { finalHost = h }
                continue
            }
            zBackend = http.value(forHTTPHeaderField: "X-Zbackend") ?? ""
            serverHdr = http.value(forHTTPHeaderField: "Server") ?? ""
            homeBody = String(data: res.data.prefix(12288), encoding: .utf8) ?? ""
            break
        }

        if finalHost.isEmpty || FolioConfig.zlibDeprecatedDomains.contains(finalHost) {
            out["error"] = "跳转到了已失效域名"
            return out
        }
        let lowBody = homeBody.lowercased()
        if lowBody.contains("suspected phishing") || lowBody.contains("domain seized")
            || (homeCode == 403 && !lowBody.contains("diamwall") && !lowBody.contains("just a moment")) {
            out["error"] = "首页被拦截或标记为失效（HTTP \(homeCode)）"
            return out
        }

        var apiOk = false
        if let apiUrl = URL(string: "https://\(finalHost)/eapi/info/ok") {
            var apiReq = URLRequest(url: apiUrl)
            apiReq.httpMethod = "GET"
            apiReq.setValue(FolioConfig.mobileUA, forHTTPHeaderField: "User-Agent")
            let apiRes = sendOnceSync(apiReq, timeout: 3.5)
            if let http = apiRes.response, http.statusCode == 200,
               let s = String(data: apiRes.data.prefix(1024), encoding: .utf8),
               s.contains("\"success\":1") {
                apiOk = true
            }
        }

        let looksLikeZlib = apiOk
            || !zBackend.isEmpty
            || lowBody.contains("z-library")
            || lowBody.contains("z-bookcard")
            || lowBody.contains("checking your browser")
            || lowBody.contains("diamwall")
            || serverHdr.lowercased().contains("diamwall")

        if !looksLikeZlib || homeCode <= 0 || [404, 522, 525, 526].contains(homeCode) {
            out["error"] = "非有效 Z-Library 站点（HTTP \(homeCode)）"
            out["latencyMs"] = Int(Date().timeIntervalSince(start) * 1000)
            return out
        }

        out["ok"] = true
        out["host"] = finalHost
        out["redirected"] = finalHost.caseInsensitiveCompare(input) != .orderedSame
        out["apiDirect"] = apiOk
        out["homeStatus"] = homeCode
        out["latencyMs"] = Int(Date().timeIntervalSince(start) * 1000)
        return out
    }

    func findFirstWorkingZlibDomain(preferred: String?, completion: @escaping ([String: Any]?) -> Void) {
        var candidates: [String] = []
        func add(_ d: String) {
            let n = FolioConfig.sanitizeZlibDomain(d)
            if !candidates.contains(n) { candidates.append(n) }
        }
        if let p = preferred, !p.isEmpty { add(p) }
        let stored = FolioStorage.shared.readStoredZlibConfig().domain
        if !stored.isEmpty { add(stored) }
        FolioConfig.zlibAutoProbeCandidates.forEach(add)

        let lock = NSLock()
        var done = false
        var remaining = candidates.count
        for cand in candidates {
            DispatchQueue.global(qos: .userInitiated).async {
                let res = self.probeZlibDomainSync(cand)
                let ok = (res["ok"] as? Bool) == true
                lock.lock()
                if ok && !done {
                    done = true
                    lock.unlock()
                    DispatchQueue.main.async { completion(res) }
                    return
                }
                remaining -= 1
                if remaining <= 0 && !done {
                    done = true
                    lock.unlock()
                    DispatchQueue.main.async { completion(nil) }
                    return
                }
                lock.unlock()
            }
        }
    }

    // MARK: - Baidu Netdisk Upload (precreate -> superfile2 -> create) & Download

    private static func md5Hex(_ data: Data) -> String {
        Insecure.MD5.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func urlEncode(_ str: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return str.addingPercentEncoding(withAllowedCharacters: allowed) ?? str
    }

    private static func baiduErrMsg(_ stage: String, _ json: [String: Any]) -> String {
        let errno = (json["errno"] as? Int) ?? (json["error_code"] as? Int) ?? -1
        if errno == -6 || errno == 110 || errno == 111 { return "百度网盘授权已失效，请重新授权" }
        if errno == -10 { return "百度网盘存储空间不足" }
        if errno == -9 || errno == 31066 { return "网盘中未找到该文件" }
        let msg = (json["errmsg"] as? String) ?? (json["error_msg"] as? String) ?? ""
        return "\(stage)失败（errno=\(errno)\(msg.isEmpty ? "" : ", " + msg)）"
    }

    private func baiduPostForm(urlStr: String, params: [String: String]) throws -> [String: Any] {
        guard let url = URL(string: urlStr) else { throw NSError(domain: "Baidu", code: 400, userInfo: [NSLocalizedDescriptionKey: "无效请求地址"]) }
        let bodyStr = params.map { "\(Self.urlEncode($0.key))=\(Self.urlEncode($0.value))" }.joined(separator: "&")
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue(FolioConfig.baiduPanUA, forHTTPHeaderField: "User-Agent")
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.httpBody = bodyStr.data(using: .utf8)
        let res = sendOnceSync(req, timeout: 25)
        if let err = res.error { throw err }
        guard let obj = (try? JSONSerialization.jsonObject(with: res.data)) as? [String: Any] else {
            throw NSError(domain: "Baidu", code: 500, userInfo: [NSLocalizedDescriptionKey: "百度网盘返回数据异常"])
        }
        return obj
    }

    private func baiduGetJson(urlStr: String) throws -> [String: Any] {
        guard let url = URL(string: urlStr) else { throw NSError(domain: "Baidu", code: 400, userInfo: [NSLocalizedDescriptionKey: "无效请求地址"]) }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue(FolioConfig.baiduPanUA, forHTTPHeaderField: "User-Agent")
        let res = sendOnceSync(req, timeout: 20)
        if let err = res.error { throw err }
        guard let obj = (try? JSONSerialization.jsonObject(with: res.data)) as? [String: Any] else {
            throw NSError(domain: "Baidu", code: 500, userInfo: [NSLocalizedDescriptionKey: "百度网盘返回数据异常"])
        }
        return obj
    }

    private func baiduUploadSlice(encodedToken: String, remotePath: String, uploadId: String, partSeq: Int, sliceData: Data) throws -> String {
        let urlStr = "https://d.pcs.baidu.com/rest/2.0/pcs/superfile2?method=upload"
            + "&access_token=\(encodedToken)"
            + "&type=tmpfile"
            + "&path=\(Self.urlEncode(remotePath))"
            + "&uploadid=\(Self.urlEncode(uploadId))"
            + "&partseq=\(partSeq)"
        guard let url = URL(string: urlStr) else {
            throw NSError(domain: "Baidu", code: 400, userInfo: [NSLocalizedDescriptionKey: "无效分片地址"])
        }
        let boundary = "----FolioBaiduBoundary\(Int(Date().timeIntervalSince1970 * 1000))"
        var body = Data()
        body.append(Data("--\(boundary)\r\n".utf8))
        body.append(Data("Content-Disposition: form-data; name=\"file\"; filename=\"part\(partSeq)\"\r\n".utf8))
        body.append(Data("Content-Type: application/octet-stream\r\n\r\n".utf8))
        body.append(sliceData)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue(FolioConfig.baiduPanUA, forHTTPHeaderField: "User-Agent")
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        req.httpBody = body

        let res = sendOnceSync(req, timeout: 180)
        if let err = res.error { throw err }
        guard let obj = (try? JSONSerialization.jsonObject(with: res.data)) as? [String: Any] else {
            throw NSError(domain: "Baidu", code: 500, userInfo: [NSLocalizedDescriptionKey: "分片上传响应解析失败"])
        }
        if let ec = obj["error_code"] as? Int, ec != 0 {
            throw NSError(domain: "Baidu", code: ec, userInfo: [NSLocalizedDescriptionKey: Self.baiduErrMsg("分片上传", obj)])
        }
        guard let md5 = obj["md5"] as? String, !md5.isEmpty else {
            throw NSError(domain: "Baidu", code: 500, userInfo: [NSLocalizedDescriptionKey: "分片上传未返回校验 MD5"])
        }
        return md5
    }

    func baiduUploadSync(accessToken: String, remotePath: String, fileURL: URL?, memData: Data?) throws -> [String: Any] {
        let token = accessToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty else { throw NSError(domain: "Baidu", code: 401, userInfo: [NSLocalizedDescriptionKey: "尚未完成百度网盘授权"]) }
        var path = remotePath.trimmingCharacters(in: .whitespacesAndNewlines)
        if path.isEmpty { path = "/apps/Folio/folio_sync.json" }
        if !path.hasPrefix("/") { path = "/" + path }

        var totalSize: Int64 = 0
        var blockMd5s: [String] = []
        if let f = fileURL {
            let attrs = try FileManager.default.attributesOfItem(atPath: f.path)
            totalSize = (attrs[.size] as? NSNumber)?.int64Value ?? 0
            guard totalSize > 0 else { throw NSError(domain: "Baidu", code: 400, userInfo: [NSLocalizedDescriptionKey: "待上传文件为空"]) }
            let fh = try FileHandle(forReadingFrom: f)
            defer { try? fh.close() }
            while let slice = try fh.read(upToCount: FolioConfig.baiduSliceBytes), !slice.isEmpty {
                blockMd5s.append(Self.md5Hex(slice))
            }
        } else if let d = memData {
            totalSize = Int64(d.count)
            guard totalSize > 0 else { throw NSError(domain: "Baidu", code: 400, userInfo: [NSLocalizedDescriptionKey: "待上传内容为空"]) }
            var off = 0
            while off < d.count {
                let end = min(d.count, off + FolioConfig.baiduSliceBytes)
                blockMd5s.append(Self.md5Hex(d[off..<end]))
                off = end
            }
        } else {
            throw NSError(domain: "Baidu", code: 400, userInfo: [NSLocalizedDescriptionKey: "缺少上传内容"])
        }

        let blockListJson = String(data: try JSONSerialization.data(withJSONObject: blockMd5s, options: []), encoding: .utf8) ?? "[]"
        let encToken = Self.urlEncode(token)

        let preRes = try baiduPostForm(
            urlStr: "https://pan.baidu.com/rest/2.0/xpan/file?method=precreate&access_token=\(encToken)",
            params: [
                "path": path,
                "size": "\(totalSize)",
                "isdir": "0",
                "autoinit": "1",
                "rtype": "3",
                "block_list": blockListJson,
            ]
        )
        if (preRes["errno"] as? Int) != 0 {
            throw NSError(domain: "Baidu", code: (preRes["errno"] as? Int) ?? -1, userInfo: [NSLocalizedDescriptionKey: Self.baiduErrMsg("预上传", preRes)])
        }

        if (preRes["return_type"] as? Int) == 2, let info = preRes["info"] as? [String: Any] {
            return [
                "path": (info["path"] as? String) ?? path,
                "size": totalSize,
                "fs_id": (info["fs_id"] as? NSNumber)?.int64Value ?? 0,
                "rapid": true,
            ]
        }

        guard let uploadId = preRes["uploadid"] as? String, !uploadId.isEmpty else {
            throw NSError(domain: "Baidu", code: 500, userInfo: [NSLocalizedDescriptionKey: "预上传未返回 uploadid"])
        }

        var uploadedMd5s = blockMd5s
        if let f = fileURL {
            let fh = try FileHandle(forReadingFrom: f)
            defer { try? fh.close() }
            var seq = 0
            while seq < blockMd5s.count, let slice = try fh.read(upToCount: FolioConfig.baiduSliceBytes), !slice.isEmpty {
                uploadedMd5s[seq] = try baiduUploadSlice(encodedToken: encToken, remotePath: path, uploadId: uploadId, partSeq: seq, sliceData: slice)
                seq += 1
            }
        } else if let d = memData {
            var off = 0
            var seq = 0
            while off < d.count {
                let end = min(d.count, off + FolioConfig.baiduSliceBytes)
                uploadedMd5s[seq] = try baiduUploadSlice(encodedToken: encToken, remotePath: path, uploadId: uploadId, partSeq: seq, sliceData: Data(d[off..<end]))
                off = end
                seq += 1
            }
        }

        let finalBlockJson = String(data: try JSONSerialization.data(withJSONObject: uploadedMd5s, options: []), encoding: .utf8) ?? blockListJson
        let createRes = try baiduPostForm(
            urlStr: "https://pan.baidu.com/rest/2.0/xpan/file?method=create&access_token=\(encToken)",
            params: [
                "path": path,
                "size": "\(totalSize)",
                "isdir": "0",
                "rtype": "3",
                "uploadid": uploadId,
                "block_list": finalBlockJson,
            ]
        )
        if (createRes["errno"] as? Int) != 0 {
            throw NSError(domain: "Baidu", code: (createRes["errno"] as? Int) ?? -1, userInfo: [NSLocalizedDescriptionKey: Self.baiduErrMsg("创建文件", createRes)])
        }

        return [
            "path": (createRes["path"] as? String) ?? path,
            "size": (createRes["size"] as? NSNumber)?.int64Value ?? totalSize,
            "fs_id": (createRes["fs_id"] as? NSNumber)?.int64Value ?? 0,
        ]
    }

    private func resolveBaiduFsId(dir: String, targetName: String, fullPath: String, safeId: String, encToken: String, forceRefresh: Bool) throws -> Int64 {
        let now = Date().timeIntervalSince1970
        if !forceRefresh {
            dirCacheLock.lock()
            let cached = baiduDirCache[dir]
            dirCacheLock.unlock()
            if let c = cached, now - c.ts < 60 {
                if let fid = c.map[targetName] ?? c.map[fullPath] ?? c.map["\(safeId).epub"] ?? c.map["\(safeId).mobi"], fid != 0 {
                    return fid
                }
            }
        }

        let listJson = try baiduGetJson(
            urlStr: "https://pan.baidu.com/rest/2.0/xpan/file?method=list&dir=\(Self.urlEncode(dir))&limit=1000&access_token=\(encToken)"
        )
        if (listJson["errno"] as? Int) != 0 {
            throw NSError(domain: "Baidu", code: -1, userInfo: [NSLocalizedDescriptionKey: Self.baiduErrMsg("查找网盘书籍", listJson)])
        }
        let list = (listJson["list"] as? [[String: Any]]) ?? []
        var map: [String: Int64] = [:]
        var fsId: Int64 = 0
        for item in list {
            let fid = (item["fs_id"] as? NSNumber)?.int64Value ?? 0
            guard fid != 0 else { continue }
            let fn = item["server_filename"] as? String ?? ""
            let fp = item["path"] as? String ?? ""
            if !fn.isEmpty { map[fn] = fid }
            if !fp.isEmpty { map[fp] = fid }
            if fsId == 0 && (fn == targetName || fp == fullPath) {
                fsId = fid
            }
        }
        dirCacheLock.lock()
        baiduDirCache[dir] = (now, map)
        dirCacheLock.unlock()

        if fsId == 0 {
            fsId = map["\(safeId).epub"] ?? map["\(safeId).mobi"] ?? 0
        }
        return fsId
    }

    private func probeBaiduDirectUrlAndRange(initialUrlStr: String, hintedSize: Int64) -> (finalUrl: URL, supportsRange: Bool, totalSize: Int64)? {
        var currentStr = initialUrlStr
        for _ in 0..<8 {
            guard let url = URL(string: currentStr) else { return nil }
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.setValue(FolioConfig.baiduPanUA, forHTTPHeaderField: "User-Agent")
            req.setValue("bytes=0-0", forHTTPHeaderField: "Range")
            let res = sendOnceSync(req, timeout: 12)
            guard let http = res.response else { return nil }
            let code = http.statusCode
            if (300..<400).contains(code),
               let loc = http.value(forHTTPHeaderField: "Location"), !loc.isEmpty,
               let next = URL(string: loc, relativeTo: url)?.absoluteURL,
               next.absoluteString != currentStr {
                currentStr = next.absoluteString
                continue
            }
            if code == 206 {
                var total = hintedSize
                if let cr = http.value(forHTTPHeaderField: "Content-Range"),
                   let slash = cr.lastIndex(of: "/") {
                    let tail = String(cr[cr.index(after: slash)...]).trimmingCharacters(in: .whitespaces)
                    if let parsed = Int64(tail), parsed > 0 { total = parsed }
                }
                return (url, total > 0, total)
            }
            if code == 200 {
                let len = http.expectedContentLength > 0 ? http.expectedContentLength : hintedSize
                return (url, false, len)
            }
            return nil
        }
        return nil
    }

    private func parallelRangeDownloadBaidu(
        primaryUrl: URL,
        fallbackUrlStr: String,
        totalSize: Int64,
        safeId: String,
        refreshDlink: @escaping () -> String?,
        onProgress: @escaping (String, Int) -> Void
    ) -> URL? {
        // 整书仅切 2~3 个大段（20MB 全程只发 3 次 HTTP Range 请求，避免高频小切片触发百度风控），每段流式写盘 + 字节级断点续传
        let segCount = min(3, max(2, Int(totalSize / (512 * 1024))))
        let segSize = (totalSize + Int64(segCount) - 1) / Int64(segCount)
        var segCursors: [Int64] = []
        var segEnds: [Int64] = []
        var off: Int64 = 0
        while off < totalSize {
            let end = min(totalSize - 1, off + segSize - 1)
            segCursors.append(off)
            segEnds.append(end)
            off = end + 1
        }
        let actualSegs = segCursors.count
        guard actualSegs >= 2 else { return nil }

        let tmp = FolioStorage.shared.booksDir.appendingPathComponent("\(safeId)_\(UUID().uuidString.prefix(6)).part")
        FileManager.default.createFile(atPath: tmp.path, contents: nil)
        guard let fh = try? FileHandle(forWritingTo: tmp) else {
            try? FileManager.default.removeItem(at: tmp)
            return nil
        }
        do {
            try fh.truncate(atOffset: UInt64(totalSize))
        } catch {
            try? fh.close()
            try? FileManager.default.removeItem(at: tmp)
            return nil
        }

        let stateLock = NSLock()
        let writeLock = NSLock()
        let urlLock = NSLock()
        var activeUrl: URL = primaryUrl
        var activeDlinkStr: String = fallbackUrlStr
        var lastRefreshTs: TimeInterval = 0

        let getActiveUrl: () -> URL = {
            urlLock.lock()
            let u = activeUrl
            urlLock.unlock()
            return u
        }

        let tryRefreshDirectUrl: (Bool) -> URL = { forceNewDlink in
            urlLock.lock()
            let now = Date().timeIntervalSince1970
            if now - lastRefreshTs < 4.0 && !forceNewDlink {
                let u = activeUrl
                urlLock.unlock()
                return u
            }
            lastRefreshTs = now
            var dlStr = activeDlinkStr
            urlLock.unlock()

            if forceNewDlink, let fresh = refreshDlink(), !fresh.isEmpty {
                dlStr = fresh
                urlLock.lock()
                activeDlinkStr = fresh
                urlLock.unlock()
            }
            if let probed = self.probeBaiduDirectUrlAndRange(initialUrlStr: dlStr, hintedSize: totalSize),
               probed.supportsRange {
                urlLock.lock()
                activeUrl = probed.finalUrl
                let u = activeUrl
                urlLock.unlock()
                return u
            }
            return getActiveUrl()
        }

        var downloadedBytes: Int64 = 0
        var lastPct = -1
        var lastEmitTs: TimeInterval = 0
        var throttleHits = 0
        var stopParallel = false

        let writeChunkAt: (Int, Data) -> Bool = { segIdx, chunk in
            stateLock.lock()
            let cur = segCursors[segIdx]
            let end = segEnds[segIdx]
            let remain = end - cur + 1
            if remain <= 0 {
                stateLock.unlock()
                return true
            }
            let take = Int(min(Int64(chunk.count), remain))
            segCursors[segIdx] = cur + Int64(take)
            downloadedBytes += Int64(take)
            let now = Date().timeIntervalSince1970
            let pct = min(99, Int((downloadedBytes * 100) / totalSize))
            let emit = (pct != lastPct) && (now - lastEmitTs >= 0.08 || pct == 99)
            if emit {
                lastPct = pct
                lastEmitTs = now
            }
            stateLock.unlock()

            let slice = (take == chunk.count) ? chunk : chunk.prefix(take)
            var ok = false
            writeLock.lock()
            do {
                try fh.seek(toFileOffset: UInt64(cur))
                try fh.write(contentsOf: slice)
                ok = true
            } catch {
                ok = false
            }
            writeLock.unlock()

            if ok && emit {
                onProgress(safeId, pct)
            }
            return ok
        }

        let streamSegmentRange: (Int, Bool) -> Int = { segIdx, isRescue in
            stateLock.lock()
            let startPos = segCursors[segIdx]
            let endPos = segEnds[segIdx]
            stateLock.unlock()
            if startPos > endPos { return 206 }

            let downloader = StreamingRangeSegmentDownloader(
                start: startPos,
                end: endPos,
                onChunk: { chunk in writeChunkAt(segIdx, chunk) }
            )
            let url = getActiveUrl()
            let code = downloader.execute(initialUrl: url, userAgent: FolioConfig.baiduPanUA)
            if code == 403 || code == 429 || code == 503 {
                _ = tryRefreshDirectUrl(code == 403 || isRescue)
            }
            return code
        }

        // 阶段 1：4 段并发长流下载（每段边下边写盘并推进字节游标，断流直接从当前字节续传）
        let group = DispatchGroup()
        for segIdx in 0..<actualSegs {
            group.enter()
            DispatchQueue.global(qos: .userInitiated).async {
                defer { group.leave() }
                var consecutiveStalls = 0
                for attempt in 0..<5 {
                    stateLock.lock()
                    let done = segCursors[segIdx] > segEnds[segIdx]
                    let halted = stopParallel
                    let beforePos = segCursors[segIdx]
                    stateLock.unlock()
                    if done || halted { return }

                    if attempt > 0 {
                        Thread.sleep(forTimeInterval: min(3.0, 0.8 * Double(attempt)))
                        if attempt >= 2 { _ = tryRefreshDirectUrl(attempt >= 3) }
                    }
                    let code = streamSegmentRange(segIdx, false)

                    stateLock.lock()
                    let afterPos = segCursors[segIdx]
                    let finishedSeg = afterPos > segEnds[segIdx]
                    stateLock.unlock()
                    if finishedSeg { return }

                    if afterPos > beforePos {
                        // 本轮有实质字节进展，继续无缝断点续传
                        consecutiveStalls = 0
                    } else {
                        consecutiveStalls += 1
                        if code == 403 || code == 429 || consecutiveStalls >= 2 {
                            stateLock.lock()
                            throttleHits += 1
                            if throttleHits >= 2 { stopParallel = true }
                            stateLock.unlock()
                            return
                        }
                    }
                }
            }
        }
        group.wait()

        // 阶段 2：单连接字节级断点续传补完剩余区段（绝不清空已下字节、绝不回 0%）
        var hasRemaining = false
        for i in 0..<actualSegs {
            if segCursors[i] <= segEnds[i] { hasRemaining = true; break }
        }
        if hasRemaining {
            _ = tryRefreshDirectUrl(true)
            for segIdx in 0..<actualSegs {
                var stallCount = 0
                while segCursors[segIdx] <= segEnds[segIdx] {
                    let beforePos = segCursors[segIdx]
                    let code = streamSegmentRange(segIdx, true)
                    if segCursors[segIdx] > segEnds[segIdx] { break }
                    if segCursors[segIdx] > beforePos {
                        stallCount = 0
                        Thread.sleep(forTimeInterval: 0.4)
                    } else {
                        stallCount += 1
                        if stallCount >= 8 {
                            try? fh.close()
                            try? FileManager.default.removeItem(at: tmp)
                            return nil
                        }
                        Thread.sleep(forTimeInterval: min(5.0, 1.0 * Double(stallCount)))
                        _ = tryRefreshDirectUrl(stallCount >= 2 || code == 403 || code == 429)
                    }
                }
            }
        }

        try? fh.close()
        if downloadedBytes < totalSize {
            try? FileManager.default.removeItem(at: tmp)
            return nil
        }
        return tmp
    }

    func baiduDownloadBook(accessToken: String, remotePath: String, bookId: String, onProgress: @escaping (String, Int) -> Void, completion: @escaping (Int, String, String) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let token = accessToken.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !token.isEmpty else { throw NSError(domain: "Baidu", code: 401, userInfo: [NSLocalizedDescriptionKey: "尚未完成百度网盘授权"]) }
                let safeId = FolioStorage.safeId(bookId)
                let path = remotePath.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !safeId.isEmpty, path.hasPrefix("/") else {
                    throw NSError(domain: "Baidu", code: 400, userInfo: [NSLocalizedDescriptionKey: "缺少有效的网盘文件路径"])
                }
                let encToken = Self.urlEncode(token)
                let nsPath = path as NSString
                let dir = nsPath.deletingLastPathComponent.isEmpty ? "/" : nsPath.deletingLastPathComponent
                let targetName = nsPath.lastPathComponent

                var fsId = try self.resolveBaiduFsId(dir: dir, targetName: targetName, fullPath: path, safeId: safeId, encToken: encToken, forceRefresh: false)
                if fsId == 0 {
                    fsId = try self.resolveBaiduFsId(dir: dir, targetName: targetName, fullPath: path, safeId: safeId, encToken: encToken, forceRefresh: true)
                }
                guard fsId != 0 else {
                    throw NSError(domain: "Baidu", code: 404, userInfo: [NSLocalizedDescriptionKey: "网盘中未找到该书籍文件（可能已被删除或尚未上传完成）"])
                }

                var metaJson = try self.baiduGetJson(
                    urlStr: "https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas&fsids=\(Self.urlEncode("[\(fsId)]"))&dlink=1&access_token=\(encToken)"
                )
                if (metaJson["errno"] as? Int) != 0 || ((metaJson["list"] as? [[String: Any]])?.first?["dlink"] as? String ?? "").isEmpty {
                    // 缓存 fs_id 可能过期，强制刷新一次目录重试
                    fsId = try self.resolveBaiduFsId(dir: dir, targetName: targetName, fullPath: path, safeId: safeId, encToken: encToken, forceRefresh: true)
                    guard fsId != 0 else {
                        throw NSError(domain: "Baidu", code: 404, userInfo: [NSLocalizedDescriptionKey: "网盘中未找到该书籍文件（可能已被删除或尚未上传完成）"])
                    }
                    metaJson = try self.baiduGetJson(
                        urlStr: "https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas&fsids=\(Self.urlEncode("[\(fsId)]"))&dlink=1&access_token=\(encToken)"
                    )
                }
                if (metaJson["errno"] as? Int) != 0 {
                    throw NSError(domain: "Baidu", code: -1, userInfo: [NSLocalizedDescriptionKey: Self.baiduErrMsg("获取网盘直链", metaJson)])
                }
                let metaList = (metaJson["list"] as? [[String: Any]]) ?? []
                guard let firstMeta = metaList.first,
                      let dlink = firstMeta["dlink"] as? String, !dlink.isEmpty else {
                    throw NSError(domain: "Baidu", code: 500, userInfo: [NSLocalizedDescriptionKey: "未获取到百度网盘下载链接"])
                }
                let hintedSize = (firstMeta["size"] as? NSNumber)?.int64Value ?? 0
                let dlUrlStr = dlink + (dlink.contains("?") ? "&" : "?") + "access_token=\(encToken)"

                let fetchFreshDlink: () -> String? = {
                    guard let freshMeta = try? self.baiduGetJson(
                        urlStr: "https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas&fsids=\(Self.urlEncode("[\(fsId)]"))&dlink=1&access_token=\(encToken)"
                    ),
                    (freshMeta["errno"] as? Int) == 0,
                    let list = freshMeta["list"] as? [[String: Any]],
                    let dl = list.first?["dlink"] as? String, !dl.isEmpty else {
                        return nil
                    }
                    return dl + (dl.contains("?") ? "&" : "?") + "access_token=\(encToken)"
                }

                // 优先尝试 4 并发 Range 分片 + 断点补洞下载（对 >= 256KB 文件）
                if let probe = self.probeBaiduDirectUrlAndRange(initialUrlStr: dlUrlStr, hintedSize: hintedSize),
                   probe.supportsRange,
                   probe.totalSize >= 256 * 1024,
                   let tmpFile = self.parallelRangeDownloadBaidu(
                        primaryUrl: probe.finalUrl,
                        fallbackUrlStr: dlUrlStr,
                        totalSize: probe.totalSize,
                        safeId: safeId,
                        refreshDlink: fetchFreshDlink,
                        onProgress: onProgress
                   ) {
                    if let detected = FolioStorage.detectBookExtension(at: tmpFile) {
                        let outURL = FolioStorage.shared.booksDir.appendingPathComponent(safeId + detected.ext)
                        FolioStorage.shared.deleteOtherVariants(id: safeId, keepExt: detected.ext)
                        try? FileManager.default.removeItem(at: outURL)
                        try FileManager.default.moveItem(at: tmpFile, to: outURL)
                        let payload: [String: Any] = [
                            "id": safeId,
                            "format": String(detected.ext.dropFirst()),
                            "size": detected.size,
                            "url": "\(FolioConfig.appOrigin)/books/\(safeId)\(detected.ext)",
                        ]
                        let jsonData = try JSONSerialization.data(withJSONObject: payload, options: [])
                        completion(200, String(data: jsonData, encoding: .utf8) ?? "{}", "")
                        return
                    } else {
                        try? FileManager.default.removeItem(at: tmpFile)
                    }
                }

                // 小文件或服务器不支持 Range 时无缝回落单连接流式下载
                self.streamDownloadBook(
                    initialUrlStr: dlUrlStr,
                    safeId: safeId,
                    customHeaders: ["User-Agent": FolioConfig.baiduPanUA],
                    useWebKitCookies: false,
                    onProgress: onProgress,
                    completion: completion
                )
            } catch {
                completion(500, "", error.localizedDescription)
            }
        }
    }
}

// MARK: - Single-Hop Streaming Download Helper with Progress

private final class StreamDownloadTaskHelper: NSObject, URLSessionDataDelegate, URLSessionTaskDelegate {
    struct Result {
        var statusCode: Int = 0
        var redirectLocation: String?
        var tempFileURL: URL?
        var error: String?
    }

    private let safeId: String
    private let onProgress: (String, Int) -> Void
    private let sem = DispatchSemaphore(value: 0)
    private let activityLock = NSLock()
    private var lastActivityTime: TimeInterval = Date().timeIntervalSince1970
    private var result = Result()
    private var expectedLength: Int64 = -1
    private var receivedBytes: Int64 = 0
    private var lastPct: Int = -1
    private var lastEmitTime: TimeInterval = 0
    private var fileHandle: FileHandle?
    private var tempURL: URL?

    init(safeId: String, onProgress: @escaping (String, Int) -> Void) {
        self.safeId = safeId
        self.onProgress = onProgress
    }

    private func markActivity() {
        activityLock.lock()
        lastActivityTime = Date().timeIntervalSince1970
        activityLock.unlock()
    }

    private func secondsSinceLastActivity() -> TimeInterval {
        activityLock.lock()
        let dt = Date().timeIntervalSince1970 - lastActivityTime
        activityLock.unlock()
        return dt
    }

    func execute(url: URL, headers: [String: String]) -> Result {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 45
        cfg.timeoutIntervalForResource = 3600
        cfg.httpShouldSetCookies = false
        let sess = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
        defer { sess.finishTasksAndInvalidate() }

        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 45
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }

        let startTime = Date().timeIntervalSince1970
        markActivity()
        let task = sess.dataTask(with: req)
        task.resume()
        // 活跃度看门狗：只要持续收到字节就不因总时长中断（最高 60 分钟），仅连续 65 秒无数据才超时
        while sem.wait(timeout: .now() + 5) == .timedOut {
            let idle = secondsSinceLastActivity()
            let elapsed = Date().timeIntervalSince1970 - startTime
            if idle > 65 || elapsed > 3600 {
                task.cancel()
                _ = sem.wait(timeout: .now() + 3)
                cleanupFile()
                result.error = idle > 65 ? "下载长时间无响应（已超时）" : "下载总时长超出限制"
                break
            }
        }
        return result
    }

    private func cleanupFile() {
        try? fileHandle?.close()
        fileHandle = nil
        if let u = tempURL { try? FileManager.default.removeItem(at: u) }
        tempURL = nil
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        result.statusCode = response.statusCode
        result.redirectLocation = response.value(forHTTPHeaderField: "Location")
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        markActivity()
        guard let http = response as? HTTPURLResponse else {
            result.error = "无效响应"
            completionHandler(.cancel)
            return
        }
        result.statusCode = http.statusCode
        if (300..<400).contains(http.statusCode), let loc = http.value(forHTTPHeaderField: "Location") {
            result.redirectLocation = loc
            completionHandler(.cancel)
            return
        }
        guard (200..<300).contains(http.statusCode) else {
            result.error = "下载失败 HTTP \(http.statusCode)"
            completionHandler(.cancel)
            return
        }
        expectedLength = http.expectedContentLength
        let tmp = FolioStorage.shared.booksDir.appendingPathComponent("\(safeId)_\(UUID().uuidString.prefix(6)).part")
        FileManager.default.createFile(atPath: tmp.path, contents: nil)
        do {
            fileHandle = try FileHandle(forWritingTo: tmp)
            tempURL = tmp
            completionHandler(.allow)
        } catch {
            result.error = "创建临时文件失败"
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        markActivity()
        guard let fh = fileHandle else { return }
        do {
            try fh.write(contentsOf: data)
            receivedBytes += Int64(data.count)
            let now = Date().timeIntervalSince1970
            if expectedLength > 0 {
                let pct = min(99, Int((receivedBytes * 100) / expectedLength))
                if pct != lastPct && now - lastEmitTime >= 0.08 {
                    lastPct = pct
                    lastEmitTime = now
                    onProgress(safeId, pct)
                }
            } else if now - lastEmitTime >= 0.18 {
                lastEmitTime = now
                let est = min(92, Int(15 + (receivedBytes * 77) / (receivedBytes + 512 * 1024)))
                if est != lastPct {
                    lastPct = est
                    onProgress(safeId, est)
                }
            }
        } catch {
            result.error = "写入文件失败"
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        try? fileHandle?.close()
        fileHandle = nil
        if result.redirectLocation != nil {
            cleanupFile()
        } else if let err = error {
            if result.error == nil { result.error = err.localizedDescription }
            cleanupFile()
        } else if result.error == nil, let tmp = tempURL {
            result.tempFileURL = tmp
        }
        sem.signal()
    }
}

// MARK: - Streaming Range Segment Downloader (Byte-Level Resumable + Activity Watchdog)

private final class StreamingRangeSegmentDownloader: NSObject, URLSessionDataDelegate {
    private let start: Int64
    private let end: Int64
    private let onChunk: (Data) -> Bool
    private var sem = DispatchSemaphore(value: 0)
    private let activityLock = NSLock()
    private var lastActivityTime: TimeInterval = Date().timeIntervalSince1970
    private var statusCode: Int = 0
    private var redirectLocation: String?
    private var writeFailed = false

    init(start: Int64, end: Int64, onChunk: @escaping (Data) -> Bool) {
        self.start = start
        self.end = end
        self.onChunk = onChunk
    }

    private func markActivity() {
        activityLock.lock()
        lastActivityTime = Date().timeIntervalSince1970
        activityLock.unlock()
    }

    private func secondsSinceLastActivity() -> TimeInterval {
        activityLock.lock()
        let dt = Date().timeIntervalSince1970 - lastActivityTime
        activityLock.unlock()
        return dt
    }

    func execute(initialUrl: URL, userAgent: String) -> Int {
        var currentUrl = initialUrl
        for _ in 0..<6 {
            sem = DispatchSemaphore(value: 0)
            statusCode = 0
            redirectLocation = nil
            writeFailed = false

            let cfg = URLSessionConfiguration.ephemeral
            cfg.timeoutIntervalForRequest = 45
            cfg.timeoutIntervalForResource = 3600
            cfg.httpShouldSetCookies = false
            let sess = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)

            var req = URLRequest(url: currentUrl)
            req.httpMethod = "GET"
            req.timeoutInterval = 45
            req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
            req.setValue("bytes=\(start)-\(end)", forHTTPHeaderField: "Range")

            let startTime = Date().timeIntervalSince1970
            markActivity()
            let task = sess.dataTask(with: req)
            task.resume()
            while sem.wait(timeout: .now() + 5) == .timedOut {
                let idle = secondsSinceLastActivity()
                let elapsed = Date().timeIntervalSince1970 - startTime
                if idle > 60 || elapsed > 3600 {
                    task.cancel()
                    _ = sem.wait(timeout: .now() + 2)
                    break
                }
            }
            sess.finishTasksAndInvalidate()

            if (300..<400).contains(statusCode),
               let loc = redirectLocation, !loc.isEmpty,
               let next = URL(string: loc, relativeTo: currentUrl)?.absoluteURL,
               next.absoluteString != currentUrl.absoluteString {
                currentUrl = next
                continue
            }
            return statusCode
        }
        return statusCode
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        statusCode = response.statusCode
        redirectLocation = response.value(forHTTPHeaderField: "Location")
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        markActivity()
        guard let http = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            return
        }
        statusCode = http.statusCode
        if (300..<400).contains(http.statusCode), let loc = http.value(forHTTPHeaderField: "Location") {
            redirectLocation = loc
            completionHandler(.cancel)
            return
        }
        if http.statusCode == 206 || (http.statusCode == 200 && start == 0) {
            completionHandler(.allow)
        } else {
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        markActivity()
        if !onChunk(data) {
            writeFailed = true
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        sem.signal()
    }
}
