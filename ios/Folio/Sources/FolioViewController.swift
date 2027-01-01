import UIKit
import WebKit
import ObjectiveC
import UniformTypeIdentifiers
import AVFoundation
import MediaPlayer

private final class FolioVolumeKeyInterceptor {
    private weak var hostView: UIView?
    private let onVolumeKey: (String) -> Void

    private var active = false
    private var volumeView: MPVolumeView?
    private var volumeObs: NSKeyValueObservation?
    private var anchorVolume: Float = 0.5
    private var ignoreUntil: TimeInterval = 0

    init(hostView: UIView, onVolumeKey: @escaping (String) -> Void) {
        self.hostView = hostView
        self.onVolumeKey = onVolumeKey
    }

    deinit {
        stop()
    }

    func start() {
        guard !active, let hostView = hostView else { return }
        active = true

        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.ambient, options: [.mixWithOthers])
            try session.setActive(true)
        } catch {}

        // 屏幕外隐藏的 MPVolumeView 用于压制系统音量弹窗并复位滑块
        let vv = MPVolumeView(frame: CGRect(x: -2000, y: -2000, width: 120, height: 40))
        vv.alpha = 0.01
        vv.isUserInteractionEnabled = false
        hostView.addSubview(vv)
        self.volumeView = vv

        let current = session.outputVolume
        // 若系统音量正处于 0% 或 100% 极端位置，微调至安全锚点，保证上下键都能触发翻页
        if current < 0.08 {
            anchorVolume = 0.12
            setSliderVolume(anchorVolume)
        } else if current > 0.92 {
            anchorVolume = 0.88
            setSliderVolume(anchorVolume)
        } else {
            anchorVolume = current
        }

        ignoreUntil = Date().timeIntervalSince1970 + 0.25
        volumeObs = session.observe(\.outputVolume, options: [.new, .old]) { [weak self] _, change in
            DispatchQueue.main.async {
                self?.handleVolumeChanged(newVal: change.newValue, oldVal: change.oldValue)
            }
        }
    }

    func stop() {
        guard active else { return }
        active = false
        volumeObs?.invalidate()
        volumeObs = nil
        volumeView?.removeFromSuperview()
        volumeView = nil
    }

    private func findVolumeSlider() -> UISlider? {
        guard let vv = volumeView else { return nil }
        for sub in vv.subviews {
            if let slider = sub as? UISlider { return slider }
        }
        return nil
    }

    private func setSliderVolume(_ val: Float) {
        ignoreUntil = Date().timeIntervalSince1970 + 0.22
        let apply = {
            if let slider = self.findVolumeSlider() {
                slider.setValue(val, animated: false)
                slider.sendActions(for: .touchUpInside)
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.02, execute: apply)
    }

    private func handleVolumeChanged(newVal: Float?, oldVal: Float?) {
        guard active, let nv = newVal else { return }
        let now = Date().timeIntervalSince1970
        if now < ignoreUntil { return }
        let ref = oldVal ?? anchorVolume
        if nv < ref - 0.001 || nv < anchorVolume - 0.001 {
            onVolumeKey("down")
            setSliderVolume(anchorVolume)
        } else if nv > ref + 0.001 || nv > anchorVolume + 0.001 {
            onVolumeKey("up")
            setSliderVolume(anchorVolume)
        }
    }
}

private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var delegate: WKScriptMessageHandler?
    init(delegate: WKScriptMessageHandler) {
        self.delegate = delegate
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}

private final class FolioWebView: WKWebView {
    var lockTopSafeArea = false
    var suppressSystemEditMenu = false
    private(set) var stableTopInset: CGFloat = 0
    private static var editMenuHooksInstalled = false

    override var safeAreaInsets: UIEdgeInsets {
        let base = super.safeAreaInsets
        if !lockTopSafeArea && base.top > 0 {
            stableTopInset = base.top
        }
        if lockTopSafeArea && stableTopInset > 0 {
            return UIEdgeInsets(
                top: max(base.top, stableTopInset),
                left: base.left,
                bottom: base.bottom,
                right: base.right
            )
        }
        return base
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if suppressSystemEditMenu {
            return false
        }
        return super.canPerformAction(action, withSender: sender)
    }

    override func buildMenu(with builder: UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard suppressSystemEditMenu, builder.system == .context else { return }
        if #available(iOS 16.0, *) {
            builder.remove(menu: .standardEdit)
            builder.remove(menu: .lookup)
            builder.remove(menu: .share)
            builder.remove(menu: .replace)
            builder.remove(menu: .format)
            builder.remove(menu: .text)
            builder.remove(menu: .textStyle)
            builder.remove(menu: .speech)
        }
        if #available(iOS 17.0, *) {
            builder.remove(menu: .autoFill)
        }
    }

    static func isSuppressedHost(for view: UIView) -> Bool {
        var cur: UIView? = view
        var depth = 0
        while let v = cur, depth < 8 {
            if let fwv = v as? FolioWebView {
                return fwv.suppressSystemEditMenu
            }
            cur = v.superview
            depth += 1
        }
        return false
    }

    static func installEditMenuSuppressionIfNeeded(for webView: FolioWebView) {
        guard !editMenuHooksInstalled else { return }
        var contentClass: AnyClass?
        for sub in webView.scrollView.subviews {
            let name = NSStringFromClass(type(of: sub))
            if name.contains("WKContent") {
                contentClass = type(of: sub)
                break
            }
        }
        guard let cls = contentClass else { return }
        editMenuHooksInstalled = true

        // 1. 拦截 WKContentView.canPerformAction:withSender:（覆盖 iOS 15~26，保留选字蓝色拖柄，屏蔽系统弹出项）
        let canPerformSel = #selector(UIResponder.canPerformAction(_:withSender:))
        if let m = class_getInstanceMethod(cls, canPerformSel) {
            typealias OrigFn = @convention(c) (AnyObject, Selector, Selector, Any?) -> Bool
            let origIMP = method_getImplementation(m)
            let origFn = unsafeBitCast(origIMP, to: OrigFn.self)
            let block: @convention(block) (AnyObject, Selector, Any?) -> Bool = { obj, action, sender in
                if let v = obj as? UIView, FolioWebView.isSuppressedHost(for: v) {
                    return false
                }
                return origFn(obj, canPerformSel, action, sender)
            }
            method_setImplementation(m, imp_implementationWithBlock(block))
        }

        // 2. 拦截 iOS 16+ UIEditMenuInteractionDelegate 菜单生成（彻底阻止系统拷贝/查询/翻译/共享/朗读/写作工具黑条弹出）
        if #available(iOS 16.0, *) {
            let editMenuSel = NSSelectorFromString("editMenuInteraction:menuForConfiguration:suggestedActions:")
            if let m = class_getInstanceMethod(cls, editMenuSel) {
                typealias OrigMenuFn = @convention(c) (AnyObject, Selector, AnyObject, AnyObject, AnyObject) -> AnyObject?
                let origIMP = method_getImplementation(m)
                let origFn = unsafeBitCast(origIMP, to: OrigMenuFn.self)
                let block: @convention(block) (AnyObject, AnyObject, AnyObject, AnyObject) -> AnyObject? = { obj, interaction, config, suggested in
                    if let v = obj as? UIView, FolioWebView.isSuppressedHost(for: v) {
                        return nil
                    }
                    return origFn(obj, editMenuSel, interaction, config, suggested)
                }
                method_setImplementation(m, imp_implementationWithBlock(block))
            }
        }
    }
}

final class FolioViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, UIDocumentPickerDelegate, UIScrollViewDelegate {
    private var webView: FolioWebView!
    private let bgRunner = FolioBgWebRunner()

    private var lightStatusBarIcons = true
    private var statusBarHidden = false
    private var volumePagingEnabled = true
    private var isReadingImmersive = false
    private var isWebInputFocused = false
    private var isResettingWebScroll = false
    private var stableTopSafeArea: CGFloat = 0
    private var volumeInterceptor: FolioVolumeKeyInterceptor?
    private var pendingTargetBookId: String = ""
    private var pageReady = false
    private var pendingIncomingURLs: [URL] = []
    private var toastLabel: UILabel?
    private var toastHideWork: DispatchWorkItem?

    override var preferredStatusBarStyle: UIStatusBarStyle {
        // 前端约定 lightIcons=true 表示浅色背景配深色状态栏图标，false 表示深色背景配浅色图标
        lightStatusBarIcons ? .darkContent : .lightContent
    }

    override var prefersStatusBarHidden: Bool {
        statusBarHidden
    }

    override var preferredStatusBarUpdateAnimation: UIStatusBarAnimation {
        .fade
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        volumeInterceptor?.stop()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        edgesForExtendedLayout = .all
        extendedLayoutIncludesOpaqueBars = true
        view.insetsLayoutMarginsFromSafeArea = false
        view.backgroundColor = UIColor(folioHex: "#F7F6F2")
        setupWebView()
        volumeInterceptor = FolioVolumeKeyInterceptor(hostView: view) { [weak self] dir in
            self?.evalJS("window.__folioVolumeKey && window.__folioVolumeKey(\(FolioConfig.jsonQuote(dir)));")
        }
        NotificationCenter.default.addObserver(self, selector: #selector(onAppWillResignActive), name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(onAppDidBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(onSystemMenuWillShow), name: Notification.Name("UIMenuControllerWillShowMenuNotification"), object: nil)
        loadApp()
    }

    private func updateEditMenuSuppressionState() {
        let suppress = isReadingImmersive && !isWebInputFocused
        webView?.suppressSystemEditMenu = suppress
        if suppress, let fwv = webView {
            FolioWebView.installEditMenuSuppressionIfNeeded(for: fwv)
        }
    }

    @objc private func onSystemMenuWillShow() {
        guard isReadingImmersive && !isWebInputFocused else { return }
        if #available(iOS 16.0, *) {
            // iOS 16+ 由 WKContentView 的 UIEditMenuInteraction 钩子直接拦截
        } else {
            UIMenuController.shared.hideMenu()
        }
    }

    override func buildMenu(with builder: UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard isReadingImmersive && !isWebInputFocused, builder.system == .context else { return }
        if #available(iOS 16.0, *) {
            builder.remove(menu: .standardEdit)
            builder.remove(menu: .lookup)
            builder.remove(menu: .share)
            builder.remove(menu: .replace)
            builder.remove(menu: .format)
            builder.remove(menu: .text)
            builder.remove(menu: .textStyle)
            builder.remove(menu: .speech)
        }
        if #available(iOS 17.0, *) {
            builder.remove(menu: .autoFill)
        }
    }

    private func updateVolumePagingState() {
        if isReadingImmersive && volumePagingEnabled && UIApplication.shared.applicationState == .active {
            volumeInterceptor?.start()
        } else {
            volumeInterceptor?.stop()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        resetWebViewViewport()
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        if !statusBarHidden && view.safeAreaInsets.top > 0 {
            stableTopSafeArea = view.safeAreaInsets.top
        }
        resetWebViewViewport()
    }

    private func resetWebViewViewport() {
        if let win = view.window, view.frame != win.bounds {
            view.frame = win.bounds
        }
        guard let wv = webView else { return }
        if wv.scrollView.contentInset != .zero {
            wv.scrollView.contentInset = .zero
        }
        if wv.scrollView.scrollIndicatorInsets != .zero {
            wv.scrollView.scrollIndicatorInsets = .zero
        }
        if wv.scrollView.contentOffset != .zero && !isResettingWebScroll {
            isResettingWebScroll = true
            wv.scrollView.setContentOffset(.zero, animated: false)
            isResettingWebScroll = false
        }
        // 防御 iPadOS 26 状态栏切换后 WebKit 主内容子视图原点被推偏
        for sub in wv.scrollView.subviews {
            if sub.bounds.width >= wv.bounds.width * 0.9,
               sub.bounds.height >= wv.bounds.height * 0.8,
               sub.frame.origin.y != 0 {
                var f = sub.frame
                f.origin.y = 0
                sub.frame = f
            }
        }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard let wv = webView, scrollView === wv.scrollView else { return }
        if scrollView.contentOffset != .zero && !isResettingWebScroll {
            isResettingWebScroll = true
            scrollView.setContentOffset(.zero, animated: false)
            isResettingWebScroll = false
        }
    }

    func scrollViewDidChangeAdjustedContentInset(_ scrollView: UIScrollView) {
        guard let wv = webView, scrollView === wv.scrollView else { return }
        resetWebViewViewport()
    }

    @objc private func onAppWillResignActive() {
        volumeInterceptor?.stop()
    }

    @objc private func onAppDidBecomeActive() {
        updateVolumePagingState()
    }

    private func setupWebView() {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        cfg.allowsInlineMediaPlayback = true
        cfg.setURLSchemeHandler(FolioSchemeHandler(), forURLScheme: FolioConfig.appScheme)

        let ucc = WKUserContentController()
        let weakHandler = WeakScriptMessageHandler(delegate: self)
        ucc.add(weakHandler, name: "folioBridge")

        let bootstrapJS = buildBridgeBootstrapScript()
        let userScript = WKUserScript(source: bootstrapJS, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        ucc.addUserScript(userScript)
        cfg.userContentController = ucc

        let wv = FolioWebView(frame: .zero, configuration: cfg)
        wv.translatesAutoresizingMaskIntoConstraints = false
        wv.isOpaque = false
        wv.backgroundColor = .clear
        wv.allowsLinkPreview = false
        wv.scrollView.backgroundColor = .clear
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.scrollView.automaticallyAdjustsScrollIndicatorInsets = false
        wv.scrollView.contentInset = .zero
        wv.scrollView.scrollIndicatorInsets = .zero
        wv.scrollView.bounces = false
        wv.scrollView.isScrollEnabled = false
        wv.scrollView.delaysContentTouches = false
        wv.scrollView.canCancelContentTouches = false
        wv.scrollView.delegate = self
        wv.navigationDelegate = self
        wv.uiDelegate = self
        view.addSubview(wv)

        NSLayoutConstraint.activate([
            wv.topAnchor.constraint(equalTo: view.topAnchor),
            wv.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            wv.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        self.webView = wv
        FolioWebView.installEditMenuSuppressionIfNeeded(for: wv)
    }

    private func buildBridgeBootstrapScript() -> String {
        let storeMap = FolioStorage.shared.readAllStoreMap()
        let storeJson: String
        if let data = try? JSONSerialization.data(withJSONObject: storeMap, options: []),
           let str = String(data: data, encoding: .utf8) {
            storeJson = str
        } else {
            storeJson = "{}"
        }
        let booksJson = FolioStorage.shared.listLocalBooksJSON()

        return """
        (function(){
          if (window.__folioIosBridgeReady) return;
          window.__folioIosBridgeReady = true;
          window.__folioPlatform = 'ios';
          window.__folioIosStore = \(storeJson);
          window.__folioIosBooks = \(booksJson);

          function post(action, payload) {
            try {
              window.webkit.messageHandlers.folioBridge.postMessage(
                Object.assign({ action: action }, payload || {})
              );
            } catch (e) {}
          }

          window.AndroidBridge = {
            getStore: function(key) {
              var k = String(key == null ? '' : key);
              return Object.prototype.hasOwnProperty.call(window.__folioIosStore, k)
                ? String(window.__folioIosStore[k])
                : '';
            },
            setStore: function(key, val) {
              var k = String(key == null ? '' : key);
              var v = String(val == null ? '' : val);
              window.__folioIosStore[k] = v;
              post('setStore', { key: k, value: v });
            },
            listLocalBooks: function() {
              try { return JSON.stringify(window.__folioIosBooks || []); } catch (e) { return '[]'; }
            },
            deleteBook: function(id) {
              var sid = String(id == null ? '' : id);
              window.__folioIosBooks = (window.__folioIosBooks || []).filter(function(b) { return b && b.id !== sid; });
              post('deleteBook', { id: sid });
              return true;
            },
            pickEpub: function() { post('pickEpub', {}); },
            pickEpubForBook: function(targetBookId) {
              post('pickEpubForBook', { targetBookId: String(targetBookId || '') });
            },
            setThemeColors: function(bgHex, navHex, lightIcons) {
              post('setThemeColors', {
                bgHex: String(bgHex || '#F7F6F2'),
                navHex: String(navHex || '#F7F6F2'),
                lightIcons: !!lightIcons
              });
            },
            setImmersive: function(enabled) { post('setImmersive', { enabled: !!enabled }); },
            setWebInputFocused: function(focused) { post('setWebInputFocused', { focused: !!focused }); },
            setVolumePaging: function(enabled) { post('setVolumePaging', { enabled: !!enabled }); },
            openExternalUrl: function(url) { post('openExternalUrl', { url: String(url || '') }); },
            startBaiduOAuth: function(authUrl) { post('startBaiduOAuth', { authUrl: String(authUrl || '') }); },
            shareText: function(text) { post('shareText', { text: String(text || '') }); },
            showToast: function(msg) { post('showToast', { msg: String(msg || '') }); },
            httpRequest: function(reqId, method, urlStr, headersJson, body) {
              post('httpRequest', {
                reqId: String(reqId || ''),
                method: String(method || 'GET'),
                url: String(urlStr || ''),
                headersJson: String(headersJson || '{}'),
                body: String(body || '')
              });
            },
            downloadBook: function(reqId, urlStr, bookId, headersJson) {
              post('downloadBook', {
                reqId: String(reqId || ''),
                url: String(urlStr || ''),
                bookId: String(bookId || ''),
                headersJson: String(headersJson || '{}')
              });
            },
            openZlibWebLogin: function(domainInput) {
              post('openZlibWebLogin', { domain: String(domainInput || '') });
            },
            probeZlibDomain: function(reqId, domainInput) {
              post('probeZlibDomain', { reqId: String(reqId || ''), domain: String(domainInput || '') });
            },
            baiduUploadText: function(reqId, accessToken, remotePath, textContent) {
              post('baiduUploadText', {
                reqId: String(reqId || ''),
                accessToken: String(accessToken || ''),
                remotePath: String(remotePath || ''),
                textContent: String(textContent || '')
              });
            },
            baiduUploadBook: function(reqId, accessToken, bookId, remotePath) {
              post('baiduUploadBook', {
                reqId: String(reqId || ''),
                accessToken: String(accessToken || ''),
                bookId: String(bookId || ''),
                remotePath: String(remotePath || '')
              });
            },
            baiduDownloadBook: function(reqId, accessToken, remotePath, bookId) {
              post('baiduDownloadBook', {
                reqId: String(reqId || ''),
                accessToken: String(accessToken || ''),
                remotePath: String(remotePath || ''),
                bookId: String(bookId || '')
              });
            },
            openWebBookBrowser: function(url, targetBookId, title) {
              post('openWebBookBrowser', {
                url: String(url || ''),
                targetBookId: String(targetBookId || ''),
                title: String(title || '')
              });
            },
            bgWebEval: function(reqId, url, jsScript, timeoutMs) {
              post('bgWebEval', {
                reqId: String(reqId || ''),
                url: String(url || ''),
                jsScript: String(jsScript || ''),
                timeoutMs: Number(timeoutMs || 15000)
              });
            },
            bgWebDownloadBook: function(reqId, pageUrl, dlUrl, bookId) {
              post('bgWebDownloadBook', {
                reqId: String(reqId || ''),
                pageUrl: String(pageUrl || ''),
                dlUrl: String(dlUrl || ''),
                bookId: String(bookId || '')
              });
            }
          };
        })();
        """
    }

    private func loadApp() {
        if let url = URL(string: "\(FolioConfig.appOrigin)/app/index.html") {
            webView.load(URLRequest(url: url))
        }
    }

    // MARK: - JS Dispatch Helpers

    private func evalJS(_ js: String) {
        DispatchQueue.main.async {
            self.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func syncLocalBooksCacheToJS(completion: (() -> Void)? = nil) {
        let json = FolioStorage.shared.listLocalBooksJSON()
        DispatchQueue.main.async {
            self.webView?.evaluateJavaScript("window.__folioIosBooks = \(json);") { _, _ in
                completion?()
            }
        }
    }

    private func notifyNativeCallback(reqId: String, status: Int, body: String, error: String) {
        let js = "window.__folioNativeCallback && window.__folioNativeCallback("
            + "\(FolioConfig.jsonQuote(reqId)), \(status), \(FolioConfig.jsonQuote(body)), \(FolioConfig.jsonQuote(error)));"
        evalJS(js)
    }

    private func notifyDownloadProgress(bookId: String, percent: Int) {
        let js = "window.__folioDownloadProgress && window.__folioDownloadProgress("
            + "\(FolioConfig.jsonQuote(bookId)), \(percent));"
        evalJS(js)
    }

    private func notifyBookImported(_ info: [String: Any]) {
        syncLocalBooksCacheToJS { [weak self] in
            guard let data = try? JSONSerialization.data(withJSONObject: info, options: []),
                  let payload = String(data: data, encoding: .utf8) else { return }
            self?.evalJS("window.__folioBookImported && window.__folioBookImported(\(payload));")
        }
    }

    private func notifyImportError(_ msg: String) {
        evalJS("window.__folioImportError && window.__folioImportError(\(FolioConfig.jsonQuote(msg)));")
    }

    private func notifyZlibCookieCaptured(host: String, uid: String, ukey: String, silent: Bool) {
        let js = "window.__folioZlibCookieCaptured && window.__folioZlibCookieCaptured("
            + "\(FolioConfig.jsonQuote(host)), \(FolioConfig.jsonQuote(uid)), \(FolioConfig.jsonQuote(ukey)), \(silent ? "true" : "false"));"
        evalJS(js)
    }

    private func notifyZlibDomainChanged(_ host: String) {
        guard !host.isEmpty, !FolioConfig.isZlibDeprecated(host) else { return }
        evalJS("window.__folioZlibDomainChanged && window.__folioZlibDomainChanged(\(FolioConfig.jsonQuote(host)));")
    }

    private func notifyOAuthCallback(_ urlString: String) {
        evalJS("window.__folioOAuthCallback && window.__folioOAuthCallback(\(FolioConfig.jsonQuote(urlString)));")
    }

    // MARK: - Lightweight Native Toast

    func showToast(_ message: String) {
        let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        DispatchQueue.main.async {
            self.toastHideWork?.cancel()
            let label: UILabel
            if let existing = self.toastLabel {
                label = existing
            } else {
                let l = UILabel()
                l.translatesAutoresizingMaskIntoConstraints = false
                l.backgroundColor = UIColor(white: 0.1, alpha: 0.86)
                l.textColor = .white
                l.font = .systemFont(ofSize: 13.5, weight: .medium)
                l.textAlignment = .center
                l.numberOfLines = 2
                l.layer.cornerRadius = 18
                l.clipsToBounds = true
                l.isUserInteractionEnabled = false
                self.view.addSubview(l)
                NSLayoutConstraint.activate([
                    l.centerXAnchor.constraint(equalTo: self.view.centerXAnchor),
                    l.bottomAnchor.constraint(equalTo: self.view.safeAreaLayoutGuide.bottomAnchor, constant: -68),
                    l.widthAnchor.constraint(lessThanOrEqualTo: self.view.widthAnchor, constant: -48),
                    l.heightAnchor.constraint(greaterThanOrEqualToConstant: 36),
                ])
                self.toastLabel = l
                label = l
            }
            label.text = "   \(text)   "
            self.view.bringSubviewToFront(label)
            UIView.animate(withDuration: 0.18) { label.alpha = 1.0 }

            let work = DispatchWorkItem { [weak self] in
                UIView.animate(withDuration: 0.25) { self?.toastLabel?.alpha = 0.0 }
            }
            self.toastHideWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.2, execute: work)
        }
    }

    // MARK: - Incoming URL & File Import (folio:// OAuth or Open-In EPUB/MOBI)

    func handleIncomingURL(_ url: URL) {
        if !pageReady {
            pendingIncomingURLs.append(url)
            return
        }
        if url.scheme?.lowercased() == "folio" {
            notifyOAuthCallback(url.absoluteString)
            return
        }
        if url.isFileURL {
            importBookFile(from: url, targetBookId: "")
        }
    }

    private func importBookFile(from url: URL, targetBookId: String) {
        DispatchQueue.global(qos: .userInitiated).async {
            let scoped = url.startAccessingSecurityScopedResource()
            defer {
                if scoped { url.stopAccessingSecurityScopedResource() }
            }
            let fileName = url.lastPathComponent.isEmpty ? "book.epub" : url.lastPathComponent
            let cleanTarget = FolioStorage.safeId(targetBookId)
            let id = cleanTarget.isEmpty ? "b_\(Int(Date().timeIntervalSince1970 * 1000))" : cleanTarget
            let tmp = FolioStorage.shared.booksDir.appendingPathComponent("\(id)_\(UUID().uuidString.prefix(6)).part")
            do {
                try? FileManager.default.removeItem(at: tmp)
                try FileManager.default.copyItem(at: url, to: tmp)
                guard let detected = FolioStorage.detectBookExtension(at: tmp) else {
                    try? FileManager.default.removeItem(at: tmp)
                    self.notifyImportError("所选文件不是有效的 EPUB 或 MOBI 格式（当前支持 EPUB / MOBI）")
                    return
                }
                let out = FolioStorage.shared.booksDir.appendingPathComponent(id + detected.ext)
                FolioStorage.shared.deleteOtherVariants(id: id, keepExt: detected.ext)
                try? FileManager.default.removeItem(at: out)
                try FileManager.default.moveItem(at: tmp, to: out)
                let info: [String: Any] = [
                    "id": id,
                    "targetBookId": cleanTarget,
                    "fileName": fileName,
                    "format": String(detected.ext.dropFirst()),
                    "size": detected.size,
                    "url": "\(FolioConfig.appOrigin)/books/\(id)\(detected.ext)",
                ]
                self.notifyBookImported(info)
            } catch {
                try? FileManager.default.removeItem(at: tmp)
                self.notifyImportError("导入失败：\(error.localizedDescription)")
            }
        }
    }

    private func presentDocumentPicker(targetBookId: String) {
        pendingTargetBookId = targetBookId
        var types: [UTType] = [.epub, .data, .item]
        if let mobiType = UTType(filenameExtension: "mobi") {
            types.insert(mobiType, at: 1)
        }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
        picker.delegate = self
        picker.allowsMultipleSelection = false
        present(picker, animated: true)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url = urls.first else { return }
        let target = pendingTargetBookId
        pendingTargetBookId = ""
        importBookFile(from: url, targetBookId: target)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        pendingTargetBookId = ""
    }

    // MARK: - Sync Existing WebKit Z-Library Cookies on Launch

    private func syncZlibCookiesFromWebKit() {
        let stored = FolioStorage.shared.readStoredZlibConfig()
        guard stored.userId.isEmpty || stored.userKey.isEmpty else { return }
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { [weak self] cookies in
            guard let self = self else { return }
            var uid = ""
            var ukey = ""
            var host = ""
            for cand in FolioConfig.zlibPresetDomains {
                var cUid = ""
                var cUkey = ""
                for ck in cookies {
                    let dom = ck.domain.lowercased()
                    let match = dom.hasPrefix(".") ? (cand == String(dom.dropFirst()) || cand.hasSuffix(dom)) : (cand == dom)
                    if !match { continue }
                    if ck.name == "remix_userid" { cUid = ck.value.trimmingCharacters(in: .whitespacesAndNewlines) }
                    if ck.name == "remix_userkey" { cUkey = ck.value.trimmingCharacters(in: .whitespacesAndNewlines) }
                }
                if !cUid.isEmpty && !cUkey.isEmpty && cUid.lowercased() != "null" {
                    uid = cUid
                    ukey = cUkey
                    host = cand
                    break
                }
            }
            if !uid.isEmpty && !ukey.isEmpty {
                self.notifyZlibCookieCaptured(host: host, uid: uid, ukey: ukey, silent: true)
            }
        }
    }

    // MARK: - WKNavigationDelegate & WKUIDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pageReady = true
        if let fwv = self.webView {
            FolioWebView.installEditMenuSuppressionIfNeeded(for: fwv)
        }
        if !pendingIncomingURLs.isEmpty {
            let queued = pendingIncomingURLs
            pendingIncomingURLs.removeAll()
            for u in queued { handleIncomingURL(u) }
        }
        syncZlibCookiesFromWebKit()
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let ac = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        ac.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler() })
        present(ac, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let ac = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        ac.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        ac.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(true) })
        present(ac, animated: true)
    }

    // MARK: - WKScriptMessageHandler (AndroidBridge Implementation)

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "folioBridge", let dict = message.body as? [String: Any],
              let action = dict["action"] as? String else { return }

        func str(_ k: String) -> String { (dict[k] as? String) ?? "" }
        func boolVal(_ k: String) -> Bool { (dict[k] as? Bool) ?? ((dict[k] as? NSNumber)?.boolValue ?? false) }
        func intVal(_ k: String, def: Int) -> Int { (dict[k] as? Int) ?? ((dict[k] as? NSNumber)?.intValue ?? def) }

        switch action {
        case "setStore":
            FolioStorage.shared.writeStore(key: str("key"), value: str("value"))

        case "deleteBook":
            FolioStorage.shared.deleteBook(id: str("id"))
            syncLocalBooksCacheToJS()

        case "pickEpub":
            presentDocumentPicker(targetBookId: "")

        case "pickEpubForBook":
            presentDocumentPicker(targetBookId: str("targetBookId"))

        case "setThemeColors":
            let bgHex = str("bgHex")
            if let col = UIColor(folioHex: bgHex) {
                view.backgroundColor = col
            }
            lightStatusBarIcons = boolVal("lightIcons")
            setNeedsStatusBarAppearanceUpdate()

        case "setImmersive":
            let enabled = boolVal("enabled")
            isReadingImmersive = enabled
            if !enabled { isWebInputFocused = false }
            let lockedTop = max(stableTopSafeArea, webView?.stableTopInset ?? 0, view.safeAreaInsets.top)
            if !enabled && lockedTop > 0 {
                stableTopSafeArea = lockedTop
            }
            if statusBarHidden != enabled {
                if enabled {
                    // 仅在 FolioWebView 侧取 max(base.top, stableTopInset)，绝不叠加 additionalSafeAreaInsets（避免 iPhone 灵动岛 59pt 翻倍成 118pt）
                    webView?.lockTopSafeArea = true
                    statusBarHidden = true
                    UIView.performWithoutAnimation {
                        self.setNeedsStatusBarAppearanceUpdate()
                        self.view.setNeedsLayout()
                        self.view.layoutIfNeeded()
                    }
                } else {
                    statusBarHidden = false
                    UIView.performWithoutAnimation {
                        self.setNeedsStatusBarAppearanceUpdate()
                        self.view.setNeedsLayout()
                        self.view.layoutIfNeeded()
                    }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
                        guard let self = self, !self.statusBarHidden else { return }
                        self.webView?.lockTopSafeArea = false
                        self.resetWebViewViewport()
                    }
                }
            }
            resetWebViewViewport()
            for delay in [0.02, 0.12, 0.32] {
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                    self?.resetWebViewViewport()
                    self?.evalJS("try{window.scrollTo(0,0);document.documentElement.scrollTop=0;document.body.scrollTop=0;}catch(e){}")
                }
            }
            updateVolumePagingState()
            updateEditMenuSuppressionState()

        case "setWebInputFocused":
            isWebInputFocused = boolVal("focused")
            updateEditMenuSuppressionState()

        case "setVolumePaging":
            volumePagingEnabled = boolVal("enabled")
            updateVolumePagingState()

        case "openExternalUrl":
            if let u = URL(string: str("url")) {
                UIApplication.shared.open(u)
            }

        case "shareText":
            let text = str("text")
            guard !text.isEmpty else { return }
            let ac = UIActivityViewController(activityItems: [text], applicationActivities: nil)
            if let pop = ac.popoverPresentationController {
                pop.sourceView = view
                pop.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
                pop.permittedArrowDirections = []
            }
            present(ac, animated: true)

        case "showToast":
            showToast(str("msg"))

        case "httpRequest":
            let reqId = str("reqId")
            FolioNetworkService.shared.httpRequest(
                method: str("method"),
                urlStr: str("url"),
                headersJson: str("headersJson"),
                body: str("body")
            ) { [weak self] code, body, err in
                self?.notifyNativeCallback(reqId: reqId, status: code, body: body, error: err)
            }

        case "downloadBook":
            let reqId = str("reqId")
            FolioNetworkService.shared.downloadBook(
                urlStr: str("url"),
                bookId: str("bookId"),
                headersJson: str("headersJson"),
                onProgress: { [weak self] bid, pct in
                    self?.notifyDownloadProgress(bookId: bid, percent: pct)
                }
            ) { [weak self] code, body, err in
                if code == 200 {
                    self?.syncLocalBooksCacheToJS {
                        self?.notifyNativeCallback(reqId: reqId, status: code, body: body, error: err)
                    }
                } else {
                    self?.notifyNativeCallback(reqId: reqId, status: code, body: body, error: err)
                }
            }

        case "probeZlibDomain":
            let reqId = str("reqId")
            let domain = str("domain")
            DispatchQueue.global(qos: .userInitiated).async {
                let res = FolioNetworkService.shared.probeZlibDomainSync(domain)
                let ok = (res["ok"] as? Bool) == true
                let data = (try? JSONSerialization.data(withJSONObject: res)) ?? Data()
                let json = String(data: data, encoding: .utf8) ?? "{}"
                let err = ok ? "" : ((res["error"] as? String) ?? "域名不可用")
                self.notifyNativeCallback(reqId: reqId, status: ok ? 200 : 502, body: json, error: err)
            }

        case "openZlibWebLogin":
            let modal = ZlibWebLoginViewController(
                initialDomain: str("domain"),
                onCookieCaptured: { [weak self] host, uid, ukey, silent in
                    self?.notifyZlibCookieCaptured(host: host, uid: uid, ukey: ukey, silent: silent)
                },
                onDomainChanged: { [weak self] host in
                    self?.notifyZlibDomainChanged(host)
                }
            )
            present(modal, animated: true)

        case "openWebBookBrowser":
            let url = str("url")
            guard url.hasPrefix("http://") || url.hasPrefix("https://") else { return }
            let modal = WebBookBrowserViewController(
                url: url,
                targetBookId: str("targetBookId"),
                title: str("title"),
                onBookImported: { [weak self] info in
                    self?.notifyBookImported(info)
                },
                onCookieCaptured: { [weak self] host, uid, ukey, silent in
                    self?.notifyZlibCookieCaptured(host: host, uid: uid, ukey: ukey, silent: silent)
                },
                onDomainChanged: { [weak self] host in
                    self?.notifyZlibDomainChanged(host)
                },
                onToast: { [weak self] msg in
                    self?.showToast(msg)
                }
            )
            present(modal, animated: true)

        case "startBaiduOAuth":
            let authUrl = str("authUrl")
            guard authUrl.hasPrefix("http://") || authUrl.hasPrefix("https://") else { return }
            let modal = BaiduOAuthViewController(authURL: authUrl) { [weak self] cbUrl in
                self?.notifyOAuthCallback(cbUrl)
            }
            present(modal, animated: true)

        case "baiduUploadText":
            let reqId = str("reqId")
            let token = str("accessToken")
            let remotePath = str("remotePath")
            let content = str("textContent")
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    let res = try FolioNetworkService.shared.baiduUploadSync(
                        accessToken: token,
                        remotePath: remotePath,
                        fileURL: nil,
                        memData: Data(content.utf8)
                    )
                    let data = try JSONSerialization.data(withJSONObject: res)
                    let json = String(data: data, encoding: .utf8) ?? "{}"
                    self.notifyNativeCallback(reqId: reqId, status: 200, body: json, error: "")
                } catch {
                    self.notifyNativeCallback(reqId: reqId, status: 500, body: "", error: error.localizedDescription)
                }
            }

        case "baiduUploadBook":
            let reqId = str("reqId")
            let token = str("accessToken")
            let bookId = str("bookId")
            let remotePath = str("remotePath")
            DispatchQueue.global(qos: .userInitiated).async {
                guard let fileURL = FolioStorage.shared.findLocalBookFile(id: bookId) else {
                    self.notifyNativeCallback(reqId: reqId, status: 404, body: "", error: "本地未找到电子书文件")
                    return
                }
                let targetPath = remotePath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    ? "/apps/Folio/books/\(fileURL.lastPathComponent)"
                    : remotePath
                do {
                    var res = try FolioNetworkService.shared.baiduUploadSync(
                        accessToken: token,
                        remotePath: targetPath,
                        fileURL: fileURL,
                        memData: nil
                    )
                    res["fileName"] = fileURL.lastPathComponent
                    res["format"] = fileURL.lastPathComponent.hasSuffix(".mobi") ? "mobi" : "epub"
                    let data = try JSONSerialization.data(withJSONObject: res)
                    let json = String(data: data, encoding: .utf8) ?? "{}"
                    self.notifyNativeCallback(reqId: reqId, status: 200, body: json, error: "")
                } catch {
                    self.notifyNativeCallback(reqId: reqId, status: 500, body: "", error: error.localizedDescription)
                }
            }

        case "baiduDownloadBook":
            let reqId = str("reqId")
            FolioNetworkService.shared.baiduDownloadBook(
                accessToken: str("accessToken"),
                remotePath: str("remotePath"),
                bookId: str("bookId"),
                onProgress: { [weak self] bid, pct in
                    self?.notifyDownloadProgress(bookId: bid, percent: pct)
                }
            ) { [weak self] code, body, err in
                if code == 200 {
                    self?.syncLocalBooksCacheToJS {
                        self?.notifyNativeCallback(reqId: reqId, status: code, body: body, error: err)
                    }
                } else {
                    self?.notifyNativeCallback(reqId: reqId, status: code, body: body, error: err)
                }
            }

        case "bgWebEval":
            let reqId = str("reqId")
            let url = str("url")
            let js = str("jsScript")
            let timeoutMs = intVal("timeoutMs", def: 15000)
            guard url.hasPrefix("http://") || url.hasPrefix("https://") else {
                notifyNativeCallback(reqId: reqId, status: 400, body: "", error: "无效 URL")
                return
            }
            bgRunner.runEval(in: view, url: url, jsScript: js, timeoutMs: timeoutMs) { [weak self] code, body, err in
                self?.notifyNativeCallback(reqId: reqId, status: code, body: body, error: err)
            }

        case "bgWebDownloadBook":
            let reqId = str("reqId")
            let pageUrl = str("pageUrl")
            let dlUrl = str("dlUrl")
            let bookId = str("bookId")
            guard dlUrl.hasPrefix("http://") || dlUrl.hasPrefix("https://") else {
                notifyNativeCallback(reqId: reqId, status: 400, body: "", error: "无效下载 URL")
                return
            }
            bgRunner.runDownloadBook(
                in: view,
                pageUrl: pageUrl,
                dlUrl: dlUrl,
                bookId: bookId,
                onProgress: { [weak self] bid, pct in
                    self?.notifyDownloadProgress(bookId: bid, percent: pct)
                }
            ) { [weak self] code, body, err in
                if code == 200 {
                    self?.syncLocalBooksCacheToJS {
                        self?.notifyNativeCallback(reqId: reqId, status: code, body: body, error: err)
                    }
                } else {
                    self?.notifyNativeCallback(reqId: reqId, status: code, body: body, error: err)
                }
            }

        default:
            break
        }
    }
}
