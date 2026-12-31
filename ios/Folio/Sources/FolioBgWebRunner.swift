import UIKit
import WebKit

/// Manages hidden WKWebView jobs for background JS evaluation (`bgWebEval`) and
/// background authenticated file download (`bgWebDownloadBook`), matching Android MainActivity behavior.
final class FolioBgWebRunner {
    private var activeTasks: [UUID: AnyObject] = [:]

    func runEval(
        in hostView: UIView,
        url: String,
        jsScript: String,
        timeoutMs: Int,
        completion: @escaping (Int, String, String) -> Void
    ) {
        let id = UUID()
        let task = BgEvalTask(
            hostView: hostView,
            urlString: url,
            jsScript: jsScript,
            timeoutMs: max(3000, min(timeoutMs, 45000))
        ) { [weak self] status, body, err in
            self?.activeTasks.removeValue(forKey: id)
            completion(status, body, err)
        }
        activeTasks[id] = task
        task.start()
    }

    func runDownloadBook(
        in hostView: UIView,
        pageUrl: String,
        dlUrl: String,
        bookId: String,
        onProgress: @escaping (String, Int) -> Void,
        completion: @escaping (Int, String, String) -> Void
    ) {
        let id = UUID()
        let task = BgDownloadTask(
            hostView: hostView,
            pageUrl: pageUrl,
            dlUrl: dlUrl,
            bookId: bookId,
            onProgress: onProgress
        ) { [weak self] status, body, err in
            self?.activeTasks.removeValue(forKey: id)
            completion(status, body, err)
        }
        activeTasks[id] = task
        task.start()
    }
}

// MARK: - Hidden WebView Creation Helper

private func makeHiddenWebView(in hostView: UIView) -> WKWebView {
    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = .default()
    cfg.allowsInlineMediaPlayback = true
    let wv = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: cfg)
    wv.alpha = 0.01
    wv.isUserInteractionEnabled = false
    wv.customUserAgent = FolioConfig.mobileUA
    hostView.addSubview(wv)
    return wv
}

private func teardownHiddenWebView(_ wv: WKWebView?) {
    guard let wv = wv else { return }
    wv.stopLoading()
    wv.navigationDelegate = nil
    wv.uiDelegate = nil
    wv.removeFromSuperview()
}

// MARK: - Background JS Eval Task

private final class BgEvalTask: NSObject, WKNavigationDelegate {
    private weak var hostView: UIView?
    private let urlString: String
    private let jsScript: String
    private let timeoutMs: Int
    private let completion: (Int, String, String) -> Void

    private var webView: WKWebView?
    private var finished = false
    private var pollingStarted = false
    private var pollTimer: Timer?
    private var timeoutWorkItem: DispatchWorkItem?
    private var fallbackPollWorkItem: DispatchWorkItem?

    init(hostView: UIView, urlString: String, jsScript: String, timeoutMs: Int, completion: @escaping (Int, String, String) -> Void) {
        self.hostView = hostView
        self.urlString = urlString
        self.jsScript = jsScript
        self.timeoutMs = timeoutMs
        self.completion = completion
    }

    func start() {
        guard let hostView = hostView, let url = URL(string: urlString) else {
            finish(status: 400, body: "", error: "无效 URL")
            return
        }

        let wv = makeHiddenWebView(in: hostView)
        wv.navigationDelegate = self
        self.webView = wv

        let timeout = DispatchWorkItem { [weak self] in
            self?.finish(status: 408, body: "", error: "后台网页抓取超时")
        }
        timeoutWorkItem = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: timeout)

        let fbPoll = DispatchWorkItem { [weak self] in
            self?.beginPolling()
        }
        fallbackPollWorkItem = fbPoll
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: fbPoll)

        FolioNetworkService.shared.injectStoredZlibCookies(for: urlString) { [weak self] in
            guard let self = self, !self.finished else { return }
            self.webView?.load(URLRequest(url: url))
        }
    }

    private func beginPolling() {
        guard !finished, !pollingStarted else { return }
        pollingStarted = true
        runEvalOnce()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 0.45, repeats: true) { [weak self] _ in
            self?.runEvalOnce()
        }
    }

    private func runEvalOnce() {
        guard !finished, let wv = webView else { return }
        wv.evaluateJavaScript(jsScript) { [weak self] result, _ in
            guard let self = self, !self.finished else { return }
            let str: String
            if let s = result as? String {
                str = s
            } else if let num = result as? NSNumber {
                str = num.stringValue
            } else if let obj = result, JSONSerialization.isValidJSONObject(obj),
                      let data = try? JSONSerialization.data(withJSONObject: obj),
                      let j = String(data: data, encoding: .utf8) {
                str = j
            } else {
                return
            }
            let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty || trimmed == "__WAIT__" || trimmed == "null" {
                return
            }
            self.finish(status: 200, body: str, error: "")
        }
    }

    private func finish(status: Int, body: String, error: String) {
        guard !finished else { return }
        finished = true
        pollTimer?.invalidate()
        pollTimer = nil
        timeoutWorkItem?.cancel()
        fallbackPollWorkItem?.cancel()
        teardownHiddenWebView(webView)
        webView = nil
        completion(status, body, error)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !finished else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.beginPolling()
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        finish(status: 502, body: "", error: error.localizedDescription)
    }
}

// MARK: - Background Book Download Task

private final class BgDownloadTask: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private weak var hostView: UIView?
    private let pageUrl: String
    private let dlUrl: String
    private let safeId: String
    private let onProgress: (String, Int) -> Void
    private let completion: (Int, String, String) -> Void

    private var webView: WKWebView?
    private var finished = false
    private var downloadStarted = false
    private var pollingStarted = false
    private var pollTimer: Timer?
    private var startTimeoutWork: DispatchWorkItem?
    private var totalTimeoutWork: DispatchWorkItem?
    private var fallbackPollWork: DispatchWorkItem?
    private var dlProgressObs: NSKeyValueObservation?
    private var dlBytesObs: NSKeyValueObservation?
    private var lastCompletedUnits: Int64 = 0
    private var activeTempURL: URL?
    private var activeDownloadURL: String = ""
    private var lastPct: Int = -1

    init(
        hostView: UIView,
        pageUrl: String,
        dlUrl: String,
        bookId: String,
        onProgress: @escaping (String, Int) -> Void,
        completion: @escaping (Int, String, String) -> Void
    ) {
        self.hostView = hostView
        self.pageUrl = pageUrl
        self.dlUrl = dlUrl
        self.safeId = FolioStorage.safeId(bookId)
        self.onProgress = onProgress
        self.completion = completion
    }

    func start() {
        guard let hostView = hostView, !safeId.isEmpty else {
            finish(status: 400, body: "", error: "无效书籍 ID")
            return
        }
        let targetStartUrl = (!pageUrl.isEmpty && (pageUrl.hasPrefix("http://") || pageUrl.hasPrefix("https://"))) ? pageUrl : dlUrl
        guard let url = URL(string: targetStartUrl) else {
            finish(status: 400, body: "", error: "无效下载 URL")
            return
        }

        let wv = makeHiddenWebView(in: hostView)
        wv.navigationDelegate = self
        wv.uiDelegate = self
        self.webView = wv

        let startTO = DispatchWorkItem { [weak self] in
            guard let self = self, !self.downloadStarted else { return }
            self.finish(status: 408, body: "", error: "获取下载流超时")
        }
        startTimeoutWork = startTO
        DispatchQueue.main.asyncAfter(deadline: .now() + 25.0, execute: startTO)

        resetStallWatchdog(seconds: 75.0)

        let fbPoll = DispatchWorkItem { [weak self] in
            self?.beginClickPolling()
        }
        fallbackPollWork = fbPoll
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.8, execute: fbPoll)

        let group = DispatchGroup()
        if !pageUrl.isEmpty {
            group.enter()
            FolioNetworkService.shared.injectStoredZlibCookies(for: pageUrl) { group.leave() }
        }
        if !dlUrl.isEmpty {
            group.enter()
            FolioNetworkService.shared.injectStoredZlibCookies(for: dlUrl) { group.leave() }
        }
        group.notify(queue: .main) { [weak self] in
            guard let self = self, !self.finished else { return }
            self.webView?.load(URLRequest(url: url))
        }
    }

    private lazy var clickJs: String = {
        let quotedFallback = FolioConfig.jsonQuote(dlUrl)
        return """
        (function(){
          try{
            if(location.href === 'about:blank') return '__WAIT__';
            var body = document.body ? document.body.innerText : '';
            if(/daily limit reached|每日下载限额|下载次数已达上限/i.test(body)) return 'LIMIT_REACHED';
            if(/just a moment|checking your browser|diamwall/i.test((document.title||'') + ' ' + body.slice(0,300))) return '__WAIT__';
            var btn = document.querySelector('a.addDownloadedBook[href*="/dl/"], a.dlButton[href*="/dl/"], a[href*="/dl/"]');
            if(!btn){
              var hosts = document.querySelectorAll('*');
              for(var i=0;i<hosts.length;i++){
                var sr = hosts[i].shadowRoot;
                if(sr){ var b = sr.querySelector('a[href*="/dl/"]'); if(b){ btn = b; break; } }
              }
            }
            if(btn){
              var h = btn.getAttribute('href') || '';
              window.__zlClickCnt = (window.__zlClickCnt || 0) + 1;
              if(window.__zlClickCnt === 1){ btn.removeAttribute('target'); btn.click(); return 'CLICKED:' + h; }
              if(window.__zlClickCnt === 8){ location.assign(btn.href); return 'ASSIGNED:' + h; }
              return 'WAITING_DL:' + window.__zlClickCnt;
            }
            var fb = \(quotedFallback);
            if(fb && document.readyState === 'complete' && body.length > 80){
              window.__zlFbCnt = (window.__zlFbCnt || 0) + 1;
              if(window.__zlFbCnt === 4){ location.assign(fb); return 'FB_ASSIGNED'; }
            }
            return '__WAIT__';
          }catch(e){ return 'ERR:' + e.message; }
        })()
        """
    }()

    private func beginClickPolling() {
        guard !finished, !downloadStarted, !pollingStarted else { return }
        pollingStarted = true
        runClickStep()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 0.7, repeats: true) { [weak self] _ in
            self?.runClickStep()
        }
    }

    private func runClickStep() {
        guard !finished, !downloadStarted, let wv = webView else { return }
        wv.evaluateJavaScript(clickJs) { [weak self] val, _ in
            guard let self = self, !self.finished, !self.downloadStarted else { return }
            if let s = val as? String, s == "LIMIT_REACHED" {
                self.finish(status: 429, body: "", error: "Z-Library 今日下载额度已达上限")
            }
        }
    }

    private func isBookDownloadResponse(_ navigationResponse: WKNavigationResponse) -> Bool {
        if !navigationResponse.canShowMIMEType { return true }
        let mime = (navigationResponse.response.mimeType ?? "").lowercased()
        if mime.contains("epub") || mime.contains("mobipocket") || mime.contains("octet-stream") || mime.contains("force-download") {
            return true
        }
        if let http = navigationResponse.response as? HTTPURLResponse {
            let disp = (http.value(forHTTPHeaderField: "Content-Disposition") ?? "").lowercased()
            if disp.contains("attachment") { return true }
        }
        let path = (navigationResponse.response.url?.path ?? "").lowercased()
        if path.hasSuffix(".epub") || path.hasSuffix(".mobi") || path.hasSuffix(".prc") || path.hasSuffix(".azw") {
            return true
        }
        return false
    }

    private func resetStallWatchdog(seconds: Double = 75.0) {
        totalTimeoutWork?.cancel()
        guard !finished else { return }
        let work = DispatchWorkItem { [weak self] in
            self?.finish(status: 408, body: "", error: "后台网页下载长时间无响应")
        }
        totalTimeoutWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
    }

    private func finish(status: Int, body: String, error: String) {
        guard !finished else { return }
        finished = true
        pollTimer?.invalidate()
        pollTimer = nil
        dlProgressObs?.invalidate()
        dlProgressObs = nil
        dlBytesObs?.invalidate()
        dlBytesObs = nil
        startTimeoutWork?.cancel()
        totalTimeoutWork?.cancel()
        fallbackPollWork?.cancel()
        teardownHiddenWebView(webView)
        webView = nil
        completion(status, body, error)
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.shouldPerformDownload {
            if downloadStarted {
                decisionHandler(.cancel)
            } else {
                activeDownloadURL = navigationAction.request.url?.absoluteString ?? dlUrl
                decisionHandler(.download)
            }
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if isBookDownloadResponse(navigationResponse) {
            if downloadStarted {
                decisionHandler(.cancel)
            } else {
                activeDownloadURL = navigationResponse.response.url?.absoluteString ?? dlUrl
                decisionHandler(.download)
            }
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        attachDownload(download)
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        attachDownload(download)
    }

    private func attachDownload(_ download: WKDownload) {
        guard !finished, !downloadStarted else { return }
        downloadStarted = true
        startTimeoutWork?.cancel()
        resetStallWatchdog(seconds: 75.0)
        pollTimer?.invalidate()
        pollTimer = nil
        download.delegate = self
        dlProgressObs?.invalidate()
        dlBytesObs?.invalidate()
        lastCompletedUnits = 0
        dlProgressObs = download.progress.observe(\.fractionCompleted, options: [.new]) { [weak self] prog, _ in
            DispatchQueue.main.async {
                guard let self = self, !self.finished else { return }
                self.resetStallWatchdog(seconds: 75.0)
                let pct = Int(max(0, min(99, prog.fractionCompleted * 100)))
                if pct != self.lastPct {
                    self.lastPct = pct
                    self.onProgress(self.safeId, pct)
                }
            }
        }
        dlBytesObs = download.progress.observe(\.completedUnitCount, options: [.new]) { [weak self] prog, _ in
            DispatchQueue.main.async {
                guard let self = self, !self.finished else { return }
                if prog.completedUnitCount > self.lastCompletedUnits {
                    self.lastCompletedUnits = prog.completedUnitCount
                    self.resetStallWatchdog(seconds: 75.0)
                }
            }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !finished, !downloadStarted else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
            self?.beginClickPolling()
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil, let u = navigationAction.request.url {
            webView.load(URLRequest(url: u))
        }
        return nil
    }

    // MARK: - WKDownloadDelegate

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        if let u = response.url?.absoluteString, !u.isEmpty {
            activeDownloadURL = u
        }
        let tmp = FolioStorage.shared.booksDir.appendingPathComponent("\(safeId)_\(UUID().uuidString.prefix(6)).part")
        try? FileManager.default.removeItem(at: tmp)
        activeTempURL = tmp
        completionHandler(tmp)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard !finished else { return }
        guard let tmp = activeTempURL else {
            fallbackDirectDownload()
            return
        }
        guard let detected = FolioStorage.detectBookExtension(at: tmp) else {
            try? FileManager.default.removeItem(at: tmp)
            fallbackDirectDownload()
            return
        }
        let out = FolioStorage.shared.booksDir.appendingPathComponent(safeId + detected.ext)
        FolioStorage.shared.deleteOtherVariants(id: safeId, keepExt: detected.ext)
        try? FileManager.default.removeItem(at: out)
        do {
            try FileManager.default.moveItem(at: tmp, to: out)
            let payload: [String: Any] = [
                "id": safeId,
                "format": String(detected.ext.dropFirst()),
                "size": detected.size,
                "url": "\(FolioConfig.appOrigin)/books/\(safeId)\(detected.ext)",
            ]
            let data = try JSONSerialization.data(withJSONObject: payload, options: [])
            let json = String(data: data, encoding: .utf8) ?? "{}"
            finish(status: 200, body: json, error: "")
        } catch {
            try? FileManager.default.removeItem(at: tmp)
            finish(status: 500, body: "", error: "保存电子书失败：\(error.localizedDescription)")
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let tmp = activeTempURL {
            try? FileManager.default.removeItem(at: tmp)
        }
        fallbackDirectDownload(priorError: error.localizedDescription)
    }

    private func fallbackDirectDownload(priorError: String = "下载内容不是有效的 EPUB 或 MOBI 文件") {
        guard !finished else { return }
        // 交由原生 StreamingBookDownloader 负责活跃度看门狗，不再被网页层固定计时打断
        totalTimeoutWork?.cancel()
        let target = activeDownloadURL.isEmpty ? dlUrl : activeDownloadURL
        guard target.hasPrefix("http://") || target.hasPrefix("https://") else {
            finish(status: 500, body: "", error: priorError)
            return
        }
        var headers: [String: String] = [:]
        if !pageUrl.isEmpty { headers["Referer"] = pageUrl }
        let hData = (try? JSONSerialization.data(withJSONObject: headers)) ?? Data()
        let hJson = String(data: hData, encoding: .utf8) ?? "{}"
        FolioNetworkService.shared.downloadBook(
            urlStr: target,
            bookId: safeId,
            headersJson: hJson,
            onProgress: onProgress
        ) { [weak self] status, body, err in
            DispatchQueue.main.async {
                self?.finish(status: status, body: body, error: err)
            }
        }
    }
}
