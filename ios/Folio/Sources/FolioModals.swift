import UIKit
import WebKit

// MARK: - Shared Modal Top Bar Builder

private func makeModalTopBar(
    title: String,
    leftTitle: String? = nil,
    extraRightTitle: String? = nil,
    closeTitle: String = "关闭"
) -> (bar: UIView, titleLabel: UILabel, leftButton: UIButton?, extraRightButton: UIButton?, closeButton: UIButton) {
    let bar = UIView()
    bar.translatesAutoresizingMaskIntoConstraints = false
    bar.backgroundColor = UIColor(folioHex: "#F7F6F2")

    let border = UIView()
    border.translatesAutoresizingMaskIntoConstraints = false
    border.backgroundColor = UIColor(white: 0.0, alpha: 0.08)
    bar.addSubview(border)

    let stack = UIStackView()
    stack.translatesAutoresizingMaskIntoConstraints = false
    stack.axis = .horizontal
    stack.alignment = .center
    stack.spacing = 8
    bar.addSubview(stack)

    var leftBtn: UIButton?
    if let lt = leftTitle {
        let b = UIButton(type: .system)
        b.setTitle(lt, for: .normal)
        b.titleLabel?.font = .systemFont(ofSize: 15, weight: .medium)
        b.tintColor = UIColor(folioHex: "#1C1B18")
        b.setContentHuggingPriority(.required, for: .horizontal)
        b.setContentCompressionResistancePriority(.required, for: .horizontal)
        stack.addArrangedSubview(b)
        leftBtn = b
    }

    let lbl = UILabel()
    lbl.text = title
    lbl.font = .systemFont(ofSize: 16, weight: .semibold)
    lbl.textColor = UIColor(folioHex: "#1C1B18")
    lbl.lineBreakMode = .byTruncatingTail
    lbl.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    stack.addArrangedSubview(lbl)

    var extraBtn: UIButton?
    if let et = extraRightTitle {
        let b = UIButton(type: .system)
        b.setTitle(et, for: .normal)
        b.titleLabel?.font = .systemFont(ofSize: 14, weight: .medium)
        b.tintColor = UIColor(folioHex: "#5B574F")
        b.setContentHuggingPriority(.required, for: .horizontal)
        b.setContentCompressionResistancePriority(.required, for: .horizontal)
        stack.addArrangedSubview(b)
        extraBtn = b
    }

    let closeBtn = UIButton(type: .system)
    closeBtn.setTitle(closeTitle, for: .normal)
    closeBtn.titleLabel?.font = .systemFont(ofSize: 15, weight: .medium)
    closeBtn.tintColor = UIColor(folioHex: "#8A5A2B")
    closeBtn.setContentHuggingPriority(.required, for: .horizontal)
    closeBtn.setContentCompressionResistancePriority(.required, for: .horizontal)
    stack.addArrangedSubview(closeBtn)

    NSLayoutConstraint.activate([
        bar.heightAnchor.constraint(equalToConstant: 48),
        stack.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 14),
        stack.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -14),
        stack.topAnchor.constraint(equalTo: bar.topAnchor),
        stack.bottomAnchor.constraint(equalTo: bar.bottomAnchor),
        border.leadingAnchor.constraint(equalTo: bar.leadingAnchor),
        border.trailingAnchor.constraint(equalTo: bar.trailingAnchor),
        border.bottomAnchor.constraint(equalTo: bar.bottomAnchor),
        border.heightAnchor.constraint(equalToConstant: 1.0 / UIScreen.main.scale),
    ])

    return (bar, lbl, leftBtn, extraBtn, closeBtn)
}

private func presentZlibDomainPicker(
    from presenter: UIViewController,
    currentHost: String,
    onSelectHost: @escaping (String) -> Void
) {
    let sheet = UIAlertController(
        title: "切换 Z-Library 域名",
        message: "当前：\(currentHost)",
        preferredStyle: .actionSheet
    )

    sheet.addAction(UIAlertAction(title: "自动检测可用域名", style: .default) { _ in
        FolioNetworkService.shared.findFirstWorkingZlibDomain(preferred: nil) { res in
            if let host = res?["host"] as? String, !host.isEmpty {
                onSelectHost(host)
            } else {
                let errAlert = UIAlertController(
                    title: "检测失败",
                    message: "当前网络暂未检测到直连可用的镜像域名，请检查网络或尝试手动输入最新域名。",
                    preferredStyle: .alert
                )
                errAlert.addAction(UIAlertAction(title: "知道了", style: .default))
                presenter.present(errAlert, animated: true)
            }
        }
    })

    for dom in FolioConfig.zlibPresetDomains {
        let label = dom.caseInsensitiveCompare(currentHost) == .orderedSame ? "✓ \(dom)" : dom
        sheet.addAction(UIAlertAction(title: label, style: .default) { _ in
            onSelectHost(dom)
        })
    }

    sheet.addAction(UIAlertAction(title: "手动输入域名…", style: .default) { _ in
        let inputAlert = UIAlertController(title: "输入 Z-Library 域名", message: "例如 zh.declaude.ru 或 z-lib.gd", preferredStyle: .alert)
        inputAlert.addTextField { tf in
            tf.placeholder = FolioConfig.zlibDefaultDomain
            tf.text = currentHost
            tf.keyboardType = .URL
            tf.autocapitalizationType = .none
            tf.autocorrectionType = .no
        }
        inputAlert.addAction(UIAlertAction(title: "取消", style: .cancel))
        inputAlert.addAction(UIAlertAction(title: "切换", style: .default) { _ in
            let raw = inputAlert.textFields?.first?.text ?? ""
            let clean = FolioConfig.sanitizeZlibDomain(raw)
            onSelectHost(clean)
        })
        presenter.present(inputAlert, animated: true)
    })

    sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
    if let pop = sheet.popoverPresentationController {
        pop.sourceView = presenter.view
        pop.sourceRect = CGRect(x: presenter.view.bounds.midX, y: 80, width: 1, height: 1)
    }
    presenter.present(sheet, animated: true)
}

// MARK: - 1. Z-Library Web Login Modal

final class ZlibWebLoginViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private var activeHost: String
    private let onCookieCaptured: (String, String, String, Bool) -> Void
    private let onDomainChanged: (String) -> Void

    private var webView: WKWebView!
    private var titleLabel: UILabel!
    private var progressView: UIProgressView!
    private var progressObs: NSKeyValueObservation?
    private var captured = false
    private var fallbackAttempts = 0
    private var triedHosts: Set<String> = []

    init(
        initialDomain: String,
        onCookieCaptured: @escaping (String, String, String, Bool) -> Void,
        onDomainChanged: @escaping (String) -> Void
    ) {
        self.activeHost = FolioConfig.sanitizeZlibDomain(initialDomain)
        self.onCookieCaptured = onCookieCaptured
        self.onDomainChanged = onDomainChanged
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    deinit {
        progressObs?.invalidate()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(folioHex: "#F7F6F2")

        let top = makeModalTopBar(
            title: "登录 Z-Library",
            leftTitle: nil,
            extraRightTitle: "换域名",
            closeTitle: "关闭"
        )
        titleLabel = top.titleLabel
        top.extraRightButton?.addTarget(self, action: #selector(onSwitchDomain), for: .touchUpInside)
        top.closeButton.addTarget(self, action: #selector(onClose), for: .touchUpInside)
        view.addSubview(top.bar)

        progressView = UIProgressView(progressViewStyle: .bar)
        progressView.translatesAutoresizingMaskIntoConstraints = false
        progressView.tintColor = UIColor(folioHex: "#8A5A2B")
        view.addSubview(progressView)

        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        cfg.allowsInlineMediaPlayback = true
        webView = WKWebView(frame: .zero, configuration: cfg)
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.customUserAgent = FolioConfig.mobileUA
        webView.allowsBackForwardNavigationGestures = true
        webView.navigationDelegate = self
        webView.uiDelegate = self
        view.addSubview(webView)

        NSLayoutConstraint.activate([
            top.bar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            top.bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            top.bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            progressView.topAnchor.constraint(equalTo: top.bar.bottomAnchor),
            progressView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            progressView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            progressView.heightAnchor.constraint(equalToConstant: 2),

            webView.topAnchor.constraint(equalTo: progressView.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        progressObs = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] wv, _ in
            guard let self = self else { return }
            let p = Float(wv.estimatedProgress)
            self.progressView.setProgress(p, animated: true)
            self.progressView.isHidden = p >= 0.99
        }

        triedHosts.insert(activeHost)
        loadHost(activeHost)
    }

    private func loadHost(_ host: String) {
        let clean = FolioConfig.sanitizeZlibDomain(host)
        activeHost = clean
        titleLabel.text = "登录 Z-Library (\(clean))"
        if let u = URL(string: "https://\(clean)/") {
            webView.load(URLRequest(url: u))
        }
    }

    private func tryFallbackHost() {
        guard !captured, fallbackAttempts < 3 else { return }
        fallbackAttempts += 1
        FolioNetworkService.shared.findFirstWorkingZlibDomain(preferred: nil) { [weak self] res in
            guard let self = self, !self.captured else { return }
            if let host = res?["host"] as? String, !host.isEmpty, !self.triedHosts.contains(host) {
                self.triedHosts.insert(host)
                self.onDomainChanged(host)
                self.loadHost(host)
            }
        }
    }

    @objc private func onSwitchDomain() {
        presentZlibDomainPicker(from: self, currentHost: activeHost) { [weak self] host in
            guard let self = self else { return }
            self.triedHosts.insert(host)
            self.onDomainChanged(host)
            self.loadHost(host)
        }
    }

    @objc private func onClose() {
        dismiss(animated: true)
    }

    private func checkLoginCookies(for url: URL?) {
        guard !captured else { return }
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { [weak self] cookies in
            guard let self = self, !self.captured else { return }
            let curHost = (url?.host ?? self.activeHost).lowercased()
            var uid = ""
            var ukey = ""
            for ck in cookies {
                let dom = ck.domain.lowercased()
                let matchHost: Bool
                if dom.hasPrefix(".") {
                    let bare = String(dom.dropFirst())
                    matchHost = curHost == bare || curHost.hasSuffix(dom)
                } else {
                    matchHost = curHost == dom
                }
                if !matchHost { continue }
                if ck.name == "remix_userid" { uid = ck.value.trimmingCharacters(in: .whitespacesAndNewlines) }
                if ck.name == "remix_userkey" { ukey = ck.value.trimmingCharacters(in: .whitespacesAndNewlines) }
            }
            if !uid.isEmpty && !ukey.isEmpty && uid.lowercased() != "null" {
                self.captured = true
                let finalHost = FolioConfig.isZlibDeprecated(curHost) ? self.activeHost : curHost
                DispatchQueue.main.async {
                    self.onCookieCaptured(finalHost, uid, ukey, false)
                    self.dismiss(animated: true)
                }
            }
        }
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let h = webView.url?.host?.lowercased(), !h.isEmpty, h != activeHost, !FolioConfig.isZlibDeprecated(h) {
            activeHost = h
            titleLabel.text = "登录 Z-Library (\(h))"
            onDomainChanged(h)
        }
        checkLoginCookies(for: webView.url)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.isForMainFrame, let http = navigationResponse.response as? HTTPURLResponse {
            if [403, 522, 525, 526].contains(http.statusCode) {
                tryFallbackHost()
            }
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        tryFallbackHost()
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            webView.load(URLRequest(url: url))
        }
        return nil
    }
}

// MARK: - 2. Built-in Web Book Browser Modal (Search & Intercept Download)

final class WebBookBrowserViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private let initialURL: String
    private let targetBookId: String
    private let hintTitle: String
    private let onBookImported: ([String: Any]) -> Void
    private let onCookieCaptured: (String, String, String, Bool) -> Void
    private let onDomainChanged: (String) -> Void
    private let onToast: (String) -> Void

    private var activeHost: String
    private var webView: WKWebView!
    private var titleLabel: UILabel!
    private var progressView: UIProgressView!
    private var statusBanner: UILabel!
    private var progressObs: NSKeyValueObservation?
    private var dlProgressObs: NSKeyValueObservation?

    private var syncedZlib = false
    private var redirectSearchRestored = false
    private var fallbackAttempts = 0
    private var triedHosts: Set<String> = []

    private var isDownloading = false
    private var activeDownloadTempURL: URL?
    private var activeDownloadSuggestedName: String = ""
    private var activeDownloadBookId: String = ""

    init(
        url: String,
        targetBookId: String,
        title: String,
        onBookImported: @escaping ([String: Any]) -> Void,
        onCookieCaptured: @escaping (String, String, String, Bool) -> Void,
        onDomainChanged: @escaping (String) -> Void,
        onToast: @escaping (String) -> Void
    ) {
        self.initialURL = url
        self.targetBookId = targetBookId
        self.hintTitle = title
        self.onBookImported = onBookImported
        self.onCookieCaptured = onCookieCaptured
        self.onDomainChanged = onDomainChanged
        self.onToast = onToast
        if let h = URL(string: url)?.host, !h.isEmpty {
            self.activeHost = FolioConfig.sanitizeZlibDomain(h)
        } else {
            self.activeHost = FolioConfig.zlibDefaultDomain
        }
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    deinit {
        progressObs?.invalidate()
        dlProgressObs?.invalidate()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(folioHex: "#F7F6F2")

        let displayTitle = hintTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? "内置找书下载"
            : hintTitle
        let top = makeModalTopBar(
            title: displayTitle,
            leftTitle: "‹ 返回",
            extraRightTitle: "换域名",
            closeTitle: "关闭"
        )
        titleLabel = top.titleLabel
        top.leftButton?.addTarget(self, action: #selector(onBack), for: .touchUpInside)
        top.extraRightButton?.addTarget(self, action: #selector(onSwitchDomain), for: .touchUpInside)
        top.closeButton.addTarget(self, action: #selector(onClose), for: .touchUpInside)
        view.addSubview(top.bar)

        progressView = UIProgressView(progressViewStyle: .bar)
        progressView.translatesAutoresizingMaskIntoConstraints = false
        progressView.tintColor = UIColor(folioHex: "#8A5A2B")
        view.addSubview(progressView)

        statusBanner = UILabel()
        statusBanner.translatesAutoresizingMaskIntoConstraints = false
        statusBanner.backgroundColor = UIColor(folioHex: "#8A5A2B")
        statusBanner.textColor = .white
        statusBanner.font = .systemFont(ofSize: 13, weight: .medium)
        statusBanner.textAlignment = .center
        statusBanner.isHidden = true
        view.addSubview(statusBanner)

        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        cfg.allowsInlineMediaPlayback = true
        webView = WKWebView(frame: .zero, configuration: cfg)
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.customUserAgent = FolioConfig.mobileUA
        webView.allowsBackForwardNavigationGestures = true
        webView.navigationDelegate = self
        webView.uiDelegate = self
        view.addSubview(webView)

        NSLayoutConstraint.activate([
            top.bar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            top.bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            top.bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            progressView.topAnchor.constraint(equalTo: top.bar.bottomAnchor),
            progressView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            progressView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            progressView.heightAnchor.constraint(equalToConstant: 2),

            statusBanner.topAnchor.constraint(equalTo: progressView.bottomAnchor),
            statusBanner.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            statusBanner.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            statusBanner.heightAnchor.constraint(equalToConstant: 30),

            webView.topAnchor.constraint(equalTo: progressView.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        view.bringSubviewToFront(statusBanner)

        progressObs = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] wv, _ in
            guard let self = self else { return }
            let p = Float(wv.estimatedProgress)
            self.progressView.setProgress(p, animated: true)
            self.progressView.isHidden = p >= 0.99
        }

        triedHosts.insert(activeHost)
        FolioNetworkService.shared.injectStoredZlibCookies(for: initialURL) { [weak self] in
            guard let self = self, let u = URL(string: self.initialURL) else { return }
            self.webView.load(URLRequest(url: u))
        }
    }

    private func buildSearchURL(forHost host: String) -> String {
        let clean = FolioConfig.sanitizeZlibDomain(host)
        let kw = hintTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        if kw.isEmpty { return "https://\(clean)/" }
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        let enc = kw.addingPercentEncoding(withAllowedCharacters: allowed) ?? kw
        return "https://\(clean)/s/\(enc)"
    }

    private func tryFallbackHost() {
        guard !isDownloading, fallbackAttempts < 3 else { return }
        fallbackAttempts += 1
        FolioNetworkService.shared.findFirstWorkingZlibDomain(preferred: nil) { [weak self] res in
            guard let self = self, !self.isDownloading else { return }
            if let host = res?["host"] as? String, !host.isEmpty, !self.triedHosts.contains(host) {
                self.triedHosts.insert(host)
                self.activeHost = host
                self.onDomainChanged(host)
                let next = self.buildSearchURL(forHost: host)
                FolioNetworkService.shared.injectStoredZlibCookies(for: next) { [weak self] in
                    if let u = URL(string: next) {
                        self?.webView.load(URLRequest(url: u))
                    }
                }
            }
        }
    }

    @objc private func onBack() {
        if webView.canGoBack {
            webView.goBack()
        } else {
            dismiss(animated: true)
        }
    }

    @objc private func onSwitchDomain() {
        presentZlibDomainPicker(from: self, currentHost: activeHost) { [weak self] host in
            guard let self = self else { return }
            self.triedHosts.insert(host)
            self.activeHost = host
            self.onDomainChanged(host)
            let next = self.buildSearchURL(forHost: host)
            FolioNetworkService.shared.injectStoredZlibCookies(for: next) { [weak self] in
                if let u = URL(string: next) {
                    self?.webView.load(URLRequest(url: u))
                }
            }
        }
    }

    @objc private func onClose() {
        dismiss(animated: true)
    }

    private func showBanner(_ text: String?) {
        DispatchQueue.main.async {
            if let t = text, !t.isEmpty {
                self.statusBanner.text = t
                self.statusBanner.isHidden = false
            } else {
                self.statusBanner.isHidden = true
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

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.shouldPerformDownload {
            if isDownloading {
                onToast("正在下载中，请稍候…")
                decisionHandler(.cancel)
            } else {
                decisionHandler(.download)
            }
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if isBookDownloadResponse(navigationResponse) {
            if isDownloading {
                onToast("正在下载中，请稍候…")
                decisionHandler(.cancel)
            } else {
                decisionHandler(.download)
            }
            return
        }
        if navigationResponse.isForMainFrame, let http = navigationResponse.response as? HTTPURLResponse {
            if [403, 522, 525, 526].contains(http.statusCode) {
                tryFallbackHost()
            }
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
        isDownloading = true
        let cleanedTarget = FolioStorage.safeId(targetBookId)
        activeDownloadBookId = cleanedTarget.isEmpty ? "b_\(Int(Date().timeIntervalSince1970 * 1000))" : cleanedTarget
        activeDownloadSuggestedName = ""
        activeDownloadTempURL = nil
        download.delegate = self
        showBanner("正在下载电子书…")
        dlProgressObs?.invalidate()
        dlProgressObs = download.progress.observe(\.fractionCompleted, options: [.new]) { [weak self] prog, _ in
            let pct = Int(max(0, min(99, prog.fractionCompleted * 100)))
            self?.showBanner("正在下载电子书… \(pct)%")
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let url = webView.url else { return }
        let h = (url.host ?? "").lowercased()
        let path = url.path
        if !h.isEmpty && h != activeHost && !FolioConfig.isZlibDeprecated(h) {
            activeHost = h
            onDomainChanged(h)
            if !redirectSearchRestored && !hintTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (path.isEmpty || path == "/") {
                redirectSearchRestored = true
                let next = buildSearchURL(forHost: h)
                if let u = URL(string: next) {
                    webView.load(URLRequest(url: u))
                    return
                }
            }
        }
        if !syncedZlib {
            WKWebsiteDataStore.default().httpCookieStore.getAllCookies { [weak self] cookies in
                guard let self = self, !self.syncedZlib else { return }
                var uid = ""
                var ukey = ""
                for ck in cookies {
                    let dom = ck.domain.lowercased()
                    let matchHost = dom.hasPrefix(".")
                        ? (h == String(dom.dropFirst()) || h.hasSuffix(dom))
                        : (h == dom)
                    if !matchHost { continue }
                    if ck.name == "remix_userid" { uid = ck.value.trimmingCharacters(in: .whitespacesAndNewlines) }
                    if ck.name == "remix_userkey" { ukey = ck.value.trimmingCharacters(in: .whitespacesAndNewlines) }
                }
                if !uid.isEmpty && !ukey.isEmpty && uid.lowercased() != "null" {
                    self.syncedZlib = true
                    let finalHost = FolioConfig.isZlibDeprecated(h) ? self.activeHost : h
                    DispatchQueue.main.async {
                        self.onCookieCaptured(finalHost, uid, ukey, true)
                    }
                }
            }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        if ns.domain == "WebKitErrorDomain" && ns.code == 102 { return } // Frame load interrupted (e.g. turned into download)
        tryFallbackHost()
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            webView.load(URLRequest(url: url))
        }
        return nil
    }

    // MARK: - WKDownloadDelegate

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        activeDownloadSuggestedName = suggestedFilename
        let tmp = FolioStorage.shared.booksDir.appendingPathComponent("\(activeDownloadBookId)_\(UUID().uuidString.prefix(6)).part")
        try? FileManager.default.removeItem(at: tmp)
        activeDownloadTempURL = tmp
        completionHandler(tmp)
    }

    func downloadDidFinish(_ download: WKDownload) {
        dlProgressObs?.invalidate()
        dlProgressObs = nil
        isDownloading = false
        showBanner(nil)

        guard let tmp = activeDownloadTempURL else {
            onToast("下载文件丢失，请重试")
            return
        }
        guard let detected = FolioStorage.detectBookExtension(at: tmp) else {
            try? FileManager.default.removeItem(at: tmp)
            onToast("下载内容不是有效的 EPUB 或 MOBI 格式")
            return
        }
        let id = activeDownloadBookId
        let out = FolioStorage.shared.booksDir.appendingPathComponent(id + detected.ext)
        FolioStorage.shared.deleteOtherVariants(id: id, keepExt: detected.ext)
        try? FileManager.default.removeItem(at: out)
        do {
            try FileManager.default.moveItem(at: tmp, to: out)
            let fallbackName = (hintTitle.isEmpty ? id : hintTitle) + detected.ext
            let finalFileName = activeDownloadSuggestedName.isEmpty ? fallbackName : activeDownloadSuggestedName
            let info: [String: Any] = [
                "id": id,
                "targetBookId": targetBookId,
                "fileName": finalFileName,
                "format": String(detected.ext.dropFirst()),
                "size": detected.size,
                "url": "\(FolioConfig.appOrigin)/books/\(id)\(detected.ext)",
            ]
            onBookImported(info)
            dismiss(animated: true)
        } catch {
            try? FileManager.default.removeItem(at: tmp)
            onToast("保存电子书失败：\(error.localizedDescription)")
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        dlProgressObs?.invalidate()
        dlProgressObs = nil
        isDownloading = false
        showBanner(nil)
        if let tmp = activeDownloadTempURL {
            try? FileManager.default.removeItem(at: tmp)
        }
        onToast("下载失败：\(error.localizedDescription)")
    }
}

// MARK: - 3. Baidu Netdisk OAuth Modal

final class BaiduOAuthViewController: UIViewController, WKNavigationDelegate {
    private let authURL: String
    private let onOAuthCallback: (String) -> Void
    private var webView: WKWebView!
    private var handled = false

    init(authURL: String, onOAuthCallback: @escaping (String) -> Void) {
        self.authURL = authURL
        self.onOAuthCallback = onOAuthCallback
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(folioHex: "#F7F6F2")

        let top = makeModalTopBar(title: "百度网盘授权", closeTitle: "取消")
        top.closeButton.addTarget(self, action: #selector(onClose), for: .touchUpInside)
        view.addSubview(top.bar)

        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        webView = WKWebView(frame: .zero, configuration: cfg)
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.customUserAgent = FolioConfig.mobileUA
        webView.navigationDelegate = self
        view.addSubview(webView)

        NSLayoutConstraint.activate([
            top.bar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            top.bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            top.bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: top.bar.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        if let u = URL(string: authURL) {
            webView.load(URLRequest(url: u))
        }
    }

    @objc private func onClose() {
        dismiss(animated: true)
    }

    private func interceptIfOAuthDone(_ urlString: String?) -> Bool {
        guard !handled, let s = urlString else { return false }
        if (s.contains("login_success") && s.contains("access_token=")) || s.lowercased().hasPrefix("folio://") {
            handled = true
            onOAuthCallback(s)
            dismiss(animated: true)
            return true
        }
        return false
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if interceptIfOAuthDone(navigationAction.request.url?.absoluteString) {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        _ = interceptIfOAuthDone(webView.url?.absoluteString)
    }
}
