/* 中文书源库：Z-Library、微信读书、豆瓣读书、书格等（统一检索与下载解析） */
(function () {
  const { getItem, setItem, httpRequest, bgWebEval, bgWebDownloadBook, probeZlibDomain } = window.FolioStore;

  const BROWSER_UA =
    "Mozilla/5.0 (Linux; Android 10; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  const IMPORT_KEY = "source_imports";
  const IMPORT_VERSION_KEY = "source_imports_version";
  const IMPORT_VERSION = 5;
  const ZLIB_KEY = "zlibrary_config";
  const ZLIB_DEFAULT_DOMAIN = "zh.declaude.ru";
  const ZLIB_DEPRECATED_DOMAINS = new Set([
    "z-library.ec",
    "singlelogin.se",
    "z-lib.fm",
    "zh.z-lib.fm",
    "z-lib.org",
    "z-lib.is",
    "z-lib.io",
  ]);
  const ZLIB_FALLBACK_DOMAINS = [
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
  ];
  const ZLIB_PROBE_CANDIDATES = [
    "zh.declaude.ru",
    "z-lib.by",
    "zlib.ch",
    "zliba.ru",
    "z-lib.gd",
    "z-library.sk",
    "1lib.sk",
    "z-lib.gl",
  ];
  const ZLIB_REDIRECT_SEEDS = new Set(["z-lib.by", "zh.z-lib.by", "zlib.ch", "zliba.ru"]);
  let zlibProbeCache = null;
  const LIBGEN_DOMAINS = ["libgen.li", "libgen.vg", "libgen.la", "libgen.bz"];
  const ANNAS_DOMAINS = ["annas-archive.li", "annas-archive.se", "annas-archive.org"];

  // 目录中的书源：featured 的条目默认导入，其余按需导入
  const CATALOG = [
    {
      id: "douban_zh",
      name: "豆瓣高分·热门",
      type: "douban",
      url: "https://book.douban.com",
      desc: "豆瓣读书热门与高分榜单 · 点选可看介绍并无感下载入架",
      download: true,
      featured: true,
    },
    {
      id: "libgen_zh",
      name: "Library Genesis 综合",
      type: "libgen",
      topic: "libgen",
      url: "https://libgen.li",
      desc: "中文社科/非虚构 EPUB / MOBI 直链下载 · 免登录",
      download: true,
      featured: true,
    },
    {
      id: "libgen_fiction",
      name: "Library Genesis 小说",
      type: "libgen",
      topic: "fiction",
      url: "https://libgen.li",
      desc: "中文小说文学 EPUB / MOBI 直链下载 · 免登录",
      download: true,
      featured: true,
    },
    {
      id: "annas_direct",
      name: "安娜的档案 (已停运)",
      type: "annas_direct",
      url: "https://annas-archive.li",
      desc: "官方主站已停运，仅保留兼容",
      download: true,
      featured: false,
    },
    {
      id: "zlibrary_zh",
      name: "Z-Library 中文",
      type: "zlibrary",
      url: "https://zh.declaude.ru",
      desc: "中文 EPUB / MOBI 检索与下载（自动检测可用域名，可填个人域名）",
      download: true,
      featured: true,
    },
    {
      id: "archive_zh",
      name: "互联网档案馆 中文",
      type: "archive",
      url: "https://archive.org",
      desc: "中文 EPUB 直链下载（无可用 EPUB 时网页查看）",
      download: true,
      featured: true,
    },
    {
      id: "wikisource_zh",
      name: "维基文库",
      type: "wikisource",
      url: "https://zh.wikisource.org/w/api.php",
      desc: "中文公版典籍检索 · 仅网页查看",
      download: false,
      featured: false,
    },
    {
      id: "weread_zh",
      name: "微信读书",
      type: "weread",
      url: "https://weread.qq.com",
      desc: "中文出版书检索 · 仅跳转微信读书官方阅读",
      download: false,
      featured: false,
    },
    {
      id: "shuge_zh",
      name: "书格",
      type: "shuge",
      url: "https://www.shuge.org",
      desc: "古籍与书画高清资源检索 · 仅网页查看",
      download: false,
      featured: false,
    },
    {
      id: "shidian_zh",
      name: "识典古籍",
      type: "websearch",
      url: "https://www.shidianguji.com",
      searchUrl: "https://www.shidianguji.com/search/{q}",
      desc: "北大与字节跳动共建 · 仅古籍全文检索（网页）",
      download: false,
      featured: false,
    },
    {
      id: "ctext_zh",
      name: "中国哲学书电子化计划",
      type: "websearch",
      url: "https://ctext.org",
      searchUrl: "https://ctext.org/searchbooks.pl?if=gb&searchu={q}",
      desc: "先秦至清代中文典籍全文库 · 仅网页查看",
      download: false,
      featured: false,
    },
  ];

  function getCatalog() {
    return CATALOG.slice();
  }

  function getImportedIds() {
    const stored = getItem(IMPORT_KEY, null);
    const version = getItem(IMPORT_VERSION_KEY, 0);
    if (Array.isArray(stored) && version === IMPORT_VERSION) {
      return stored.filter((id) => CATALOG.some((c) => c.id === id));
    }
    // 迁移：默认只导入可直接下载的书源
    const defaults = CATALOG.filter((c) => c.featured).map((c) => c.id);
    setItem(IMPORT_KEY, defaults);
    setItem(IMPORT_VERSION_KEY, IMPORT_VERSION);
    return defaults;
  }

  function setImported(id, on) {
    const ids = getImportedIds();
    const next = on ? Array.from(new Set([...ids, id])) : ids.filter((x) => x !== id);
    setItem(IMPORT_KEY, next);
    window.dispatchEvent(new CustomEvent("folio:sources-changed"));
    return next;
  }

  function isImported(id) {
    return getImportedIds().includes(id);
  }

  function getSources() {
    const base = (window.FolioOpds && window.FolioOpds.DEFAULT_SOURCES) || [];
    const imported = new Set(getImportedIds());
    const catalogSources = CATALOG.filter((c) => imported.has(c.id));
    const rawCustom = getItem("opds_sources", []);
    const custom = Array.isArray(rawCustom) ? rawCustom : [];
    const seen = new Set();
    const out = [];
    [...catalogSources, ...base, ...custom].forEach((s) => {
      if (!s || !s.id || seen.has(s.id)) return;
      seen.add(s.id);
      out.push(s);
    });
    return out;
  }

  function resolveUrl(base, href) {
    try {
      return new URL(href, base).toString();
    } catch (_) {
      return href || "";
    }
  }

  /* ===================== Z-Library ===================== */
  function normalizeDomain(input) {
    let s = String(input || "").trim().toLowerCase();
    s = s.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "").replace(/^www\./, "");
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(s)) return "";
    return s;
  }

  function isDeprecatedZlibDomain(input) {
    const n = normalizeDomain(input);
    return !n || ZLIB_DEPRECATED_DOMAINS.has(n);
  }

  function getZlibConfig() {
    const cfg = getItem(ZLIB_KEY, {}) || {};
    const rawDomain = normalizeDomain(cfg.domain);
    const needMigrate = !rawDomain || ZLIB_DEPRECATED_DOMAINS.has(rawDomain);
    const domain = needMigrate ? ZLIB_DEFAULT_DOMAIN : rawDomain;
    const out = {
      domain,
      userId: String(cfg.userId || ""),
      userKey: String(cfg.userKey || ""),
    };
    // 老版本持久化了已失效域名（如 z-library.ec）时自动迁移，保留已有登录态
    if (rawDomain && ZLIB_DEPRECATED_DOMAINS.has(rawDomain)) {
      setItem(ZLIB_KEY, out);
    }
    return out;
  }

  function saveZlibConfig(next) {
    const rawDomain = normalizeDomain(next.domain);
    const domain = !rawDomain || ZLIB_DEPRECATED_DOMAINS.has(rawDomain) ? ZLIB_DEFAULT_DOMAIN : rawDomain;
    setItem(ZLIB_KEY, {
      domain,
      userId: String(next.userId || ""),
      userKey: String(next.userKey || ""),
    });
    window.dispatchEvent(new CustomEvent("folio:sources-changed"));
  }

  function getZlibPresetDomains() {
    return ZLIB_FALLBACK_DOMAINS.slice();
  }

  async function detectBestZlibDomain(opts) {
    const options = opts || {};
    const now = Date.now();
    if (!options.force && zlibProbeCache && now - zlibProbeCache.at < 10 * 60 * 1000 && !isDeprecatedZlibDomain(zlibProbeCache.domain)) {
      return zlibProbeCache;
    }

    const cfg = getZlibConfig();
    const candidates = [];
    const addCand = (d) => {
      const n = normalizeDomain(d);
      if (n && !ZLIB_DEPRECATED_DOMAINS.has(n) && !candidates.includes(n)) candidates.push(n);
    };
    if (options.preferred) addCand(options.preferred);
    addCand(cfg.domain);
    ZLIB_PROBE_CANDIDATES.forEach(addCand);

    const probeOne = async (domain) => {
      if (typeof probeZlibDomain === "function") {
        const res = await withTimeout(probeZlibDomain(domain), 5500, domain);
        if (!res || !res.ok || !res.host) {
          throw new Error((res && res.error) || domain + " 不可用");
        }
        const host = normalizeDomain(res.host);
        if (!host || ZLIB_DEPRECATED_DOMAINS.has(host)) {
          throw new Error(domain + " 跳转到已失效域名");
        }
        return {
          domain: host,
          input: domain,
          redirected: !!res.redirected,
          apiDirect: !!res.apiDirect,
          latencyMs: Number(res.latencyMs || 0),
          at: Date.now(),
        };
      }
      const start = Date.now();
      const r = await withTimeout(
        httpRequest("GET", "https://" + domain + "/eapi/info/ok", { "User-Agent": BROWSER_UA }),
        4500,
        domain
      );
      if (r.status === 200 && String(r.body || "").includes('"success":1')) {
        return {
          domain,
          input: domain,
          redirected: false,
          apiDirect: true,
          latencyMs: Date.now() - start,
          at: Date.now(),
        };
      }
      throw new Error(domain + " HTTP " + r.status);
    };

    const best = await raceFirstSuccess(
      candidates.map((d) => probeOne(d)),
      "当前网络暂无法连接任何 Z-Library 官方域名，请检查网络/代理或手动输入个人域名"
    );
    zlibProbeCache = best;
    if (best && best.domain && best.domain !== cfg.domain) {
      saveZlibConfig(Object.assign({}, cfg, { domain: best.domain }));
    }
    return best;
  }

  function isZlibLoggedIn() {
    const c = getZlibConfig();
    return !!(c.userId && c.userKey);
  }

  function zlibAuthError() {
    const e = new Error("请先在「书源库 → Z-Library 设置」中登录，或粘贴 remix_userid / remix_userkey Cookie");
    e.code = "ZLIB_LOGIN_REQUIRED";
    return e;
  }

  // 支持整段 Cookie、"remix_userid=..; remix_userkey=.."、JSON 以及 "id:key"
  function parseZlibCookie(text) {
    const s = String(text || "").trim();
    if (!s) return { userId: "", userKey: "" };
    const mId = s.match(/remix_userid["']?\s*[=:]\s*["']?([^;"'\s,}]+)/i);
    const mKey = s.match(/remix_userkey["']?\s*[=:]\s*["']?([^;"'\s,}]+)/i);
    if (mId || mKey) {
      const dec = (v) => {
        try {
          return decodeURIComponent(v);
        } catch (_) {
          return v;
        }
      };
      return {
        userId: mId ? dec(mId[1]) : "",
        userKey: mKey ? dec(mKey[1]) : "",
      };
    }
    const pair = s.match(/^([^:\s]+):([^:\s]+)$/);
    if (pair) return { userId: pair[1], userKey: pair[2] };
    return { userId: "", userKey: "" };
  }

  async function zlibRequest(path, opts) {
    const options = opts || {};
    const method = options.method || "GET";
    const body = options.body || "";
    const cfg = options.cfg || getZlibConfig();
    if (options.requireLogin !== false && (!cfg.userId || !cfg.userKey)) throw zlibAuthError();

    const domains = [];
    const addDom = (d) => {
      const n = normalizeDomain(d);
      if (n && !ZLIB_DEPRECATED_DOMAINS.has(n) && !domains.includes(n)) domains.push(n);
    };
    if (zlibProbeCache && zlibProbeCache.domain) addDom(zlibProbeCache.domain);
    addDom(cfg.domain);
    ZLIB_FALLBACK_DOMAINS.forEach(addDom);

    const tryDomain = async (domain) => {
      const url = "https://" + domain + path;
      const headers = {
        "User-Agent": BROWSER_UA,
        Accept: "application/json, text/plain, */*",
        Referer: "https://" + domain + "/",
      };
      if (method !== "GET") headers["Content-Type"] = "application/x-www-form-urlencoded";
      if (cfg.userId && cfg.userKey) {
        headers["remix-userid"] = cfg.userId;
        headers["remix-userkey"] = cfg.userKey;
        headers["Cookie"] = "remix_userid=" + cfg.userId + "; remix_userkey=" + cfg.userKey;
      }

      const res = await withTimeout(httpRequest(method, url, headers, body), 8000, domain);
      let data = null;
      try {
        data = JSON.parse(res.body);
      } catch (_) {
        data = null;
      }

      if (data && data.success === 0) {
        const msg = String(data.error || data.message || "");
        if (/login|auth/i.test(msg)) throw zlibAuthError();
        throw new Error(domain + "：Z-Library 返回错误（" + (msg || "未知错误") + "）");
      }

      if (res.status === 200 && data) {
        data.__domain = domain;
        return data;
      }

      if (res.status === 429) throw new Error(domain + "：接口限流（HTTP 429）");
      if (res.status === 307 || res.status === 403 || res.status === 513 || res.status === 517)
        throw new Error(domain + "：被反爬拦截（HTTP " + res.status + "）");
      if (/diamwall|checking your browser/i.test(res.body || ""))
        throw new Error(domain + "：需浏览器校验");
      throw new Error(domain + "：HTTP " + res.status);
    };

    // 登录等写操作顺序尝试；检索与详情并发竞速前 4 个域名避免单个慢域名耗光超时
    if (options.sequential) {
      const failures = [];
      for (const domain of domains) {
        try {
          return await tryDomain(domain);
        } catch (e) {
          if (e && e.code === "ZLIB_LOGIN_REQUIRED") throw e;
          failures.push((e && e.message) || domain + "：请求失败");
        }
      }
      const err = new Error(
        "Z-Library 域名不可用（" +
          failures.slice(0, 3).join("；") +
          "）。请在「书源库 → Z-Library 设置」中填写可访问的域名或改用网页一键登录。"
      );
      err.code = "ZLIB_DOMAIN_UNAVAILABLE";
      throw err;
    }

    const batches = [];
    for (let i = 0; i < domains.length; i += 4) {
      batches.push(domains.slice(i, i + 4));
    }
    let lastErr = null;
    for (const batch of batches) {
      try {
        return await raceFirstSuccess(batch.map((d) => tryDomain(d)));
      } catch (e) {
        lastErr = e;
      }
    }
    const err = new Error(
      "Z-Library 暂不可用（" +
        ((lastErr && lastErr.message) || "域名访问受限") +
        "）。请在「书源库 → Z-Library 设置」点击「自动检测可用域名」或尝试「内置网页下载」。"
    );
    err.code = "ZLIB_DOMAIN_UNAVAILABLE";
    throw err;
  }

  async function zlibLogin(email, password, domainInput) {
    const e = String(email || "").trim();
    const p = String(password || "");
    if (!e || !p) throw new Error("请填写 Z-Library 邮箱和密码");

    const cfg = getZlibConfig();
    if (domainInput) {
      const d = normalizeDomain(domainInput);
      if (!d) throw new Error("域名格式不正确");
      cfg.domain = d;
    }

    const body = "email=" + encodeURIComponent(e) + "&password=" + encodeURIComponent(p);
    const data = await zlibRequest("/eapi/user/login", {
      method: "POST",
      body,
      cfg,
      requireLogin: false,
      sequential: true,
    });
    const user = data && data.user;
    if (!data || data.success !== 1 || !user) {
      throw new Error("登录失败：" + ((data && (data.error || data.message)) || "请检查邮箱和密码"));
    }
    if (!user.id || !user.remix_userkey) throw new Error("登录响应缺少会话字段");
    cfg.userId = String(user.id);
    cfg.userKey = String(user.remix_userkey);
    saveZlibConfig(cfg);
    return cfg;
  }

  async function searchZlibWeb(query, cfg) {
    const domains = [];
    const addDom = (d) => {
      const n = normalizeDomain(d);
      if (n && !ZLIB_DEPRECATED_DOMAINS.has(n) && !domains.includes(n)) domains.push(n);
    };
    if (zlibProbeCache && zlibProbeCache.domain) addDom(zlibProbeCache.domain);
    addDom(cfg.domain);
    ZLIB_FALLBACK_DOMAINS.forEach(addDom);
    const reqs = domains.slice(0, 3).map(async (domain) => {
      const url =
        "https://" +
        domain +
        "/s/" +
        encodeURIComponent(query) +
        "?extensions%5B%5D=epub&extensions%5B%5D=mobi";
      const res = await withTimeout(
        httpRequest("GET", url, {
          "User-Agent": BROWSER_UA,
          Accept: "text/html,application/xhtml+xml",
          Referer: "https://" + domain + "/",
          Cookie: cfg.userId && cfg.userKey ? "remix_userid=" + cfg.userId + "; remix_userkey=" + cfg.userKey : "",
        }),
        6000,
        domain
      );
      if (res.status < 200 || res.status >= 300 || !res.body) {
        throw new Error(domain + " HTTP " + res.status);
      }
      const doc = new DOMParser().parseFromString(res.body, "text/html");
      const cards = Array.from(doc.querySelectorAll("z-bookcard, a[href*='/book/']"));
      const seen = new Set();
      const items = [];
      cards.forEach((el) => {
        const isCard = el.tagName && el.tagName.toLowerCase() === "z-bookcard";
        const aInCard = isCard ? el.querySelector("a[href*='/book/']") : null;
        const href = (isCard ? el.getAttribute("href") || (aInCard && aInCard.getAttribute("href")) : el.getAttribute("href")) || "";
        const m = href.match(/\/book\/(\d+)\/([a-z0-9]+)/i);
        if (!m) return;
        const id = m[1];
        const hash = m[2];
        if (seen.has(id)) return;
        seen.add(id);
        const title = isCard
          ? (el.querySelector("[slot='title']")?.textContent || el.getAttribute("title") || (aInCard && aInCard.textContent) || "").trim()
          : (el.textContent || "").trim();
        const author = isCard
          ? (el.querySelector("[slot='author']")?.textContent || "").trim()
          : "";
        const img = el.querySelector("img");
        const cover = img ? img.getAttribute("data-src") || img.getAttribute("src") || "" : "";
        const ext = isCard ? (el.getAttribute("extension") || "epub").toLowerCase() : "epub";
        if (ext && ext !== "epub" && ext !== "mobi") return;
        if (!title) return;
        items.push({
          id: "zl_" + id,
          title,
          author: author || "佚名",
          cover: cover ? resolveUrl("https://" + domain + "/", cover) : "",
          summary: [el.getAttribute("publisher"), el.getAttribute("year"), (ext || "epub").toUpperCase()].filter(Boolean).join(" · ") || "Z-Library",
          format: ext || "epub",
          epubUrl: "",
          webUrl: resolveUrl("https://" + domain + "/", href),
          source: "Z-Library 中文",
          zlib: { id, hash, domain, ext: ext || "epub" },
        });
      });
      if (!items.length) throw new Error(domain + " 网页无匹配条目");
      return items.slice(0, 25);
    });
    return raceFirstSuccess(reqs, "Z-Library 网页检索无结果");
  }

  async function searchZlibBgBrowser(query, cfg) {
    if (typeof bgWebEval !== "function") throw new Error("当前环境不支持后台浏览器检索");

    // 先做极速域名探活（复用 10 分钟缓存），避免直接撞上失效/被墙域名
    let activeCfg = cfg;
    try {
      const probed = await withTimeout(detectBestZlibDomain({ preferred: cfg.domain }), 5500, "域名探活");
      if (probed && probed.domain) {
        activeCfg = Object.assign({}, cfg, { domain: probed.domain });
      }
    } catch (_) {}

    const directDomains = [];
    const seedDomains = [];
    const pushDom = (d) => {
      const n = normalizeDomain(d);
      if (!n || ZLIB_DEPRECATED_DOMAINS.has(n)) return;
      if (directDomains.includes(n) || seedDomains.includes(n)) return;
      if (ZLIB_REDIRECT_SEEDS.has(n) && !(zlibProbeCache && zlibProbeCache.domain === n && !zlibProbeCache.redirected)) {
        seedDomains.push(n);
      } else {
        directDomains.push(n);
      }
    };
    if (zlibProbeCache && zlibProbeCache.domain) pushDom(zlibProbeCache.domain);
    pushDom(activeCfg.domain);
    ZLIB_FALLBACK_DOMAINS.forEach(pushDom);
    const domains = [...directDomains, ...seedDomains];
    const bodyReadable = [
      "message=" + encodeURIComponent(query),
      "page=1",
      "limit=25",
      "extensions%5B%5D=epub",
      "extensions%5B%5D=mobi",
    ].join("&");

    const buildExtractScript = () =>
      "(function(){" +
      "try{" +
      "  window.__zlPoll = (window.__zlPoll || 0) + 1;" +
      "  var body = document.body ? document.body.innerText : '';" +
      "  var headTxt = (document.title || '') + ' ' + body.slice(0, 320);" +
      "  if(/ERR_|网页无法打开|无法访问此网站|This site can|suspected phishing|domain seized|403 forbidden|error 52[0-6]/i.test(headTxt)){" +
      "    return JSON.stringify({err:'net_error', url:location.href});" +
      "  }" +
      "  if(document.querySelector('iframe[src*=\"turnstile\"], iframe[src*=\"recaptcha\"], .cf-turnstile')){" +
      "    return JSON.stringify({__authRequired:true, reason:'captcha', url:location.href});" +
      "  }" +
      "  if(/just a moment|checking your browser|diamwall/i.test((document.title||'') + ' ' + body.slice(0,300))){" +
      "    return '__WAIT__';" +
      "  }" +
      "  var list = []; var otherExts = []; var seen = {};" +
      "  var cards = Array.from(document.querySelectorAll('z-bookcard'));" +
      "  cards.forEach(function(el){" +
      "    var sr = el.shadowRoot;" +
      "    var rawHtml = (el.outerHTML || '') + (sr ? sr.innerHTML : '');" +
      "    var a = el.querySelector('a[href*=\"/book/\"]') || (sr && sr.querySelector('a[href*=\"/book/\"]'));" +
      "    var href = el.getAttribute('href') || el.getAttribute('data-href') || (a && a.getAttribute('href')) || '';" +
      "    var m = href.match(/\\/book\\/(\\d+)\\/([^\\/?#]+)/i) || rawHtml.match(/\\/book\\/(\\d+)\\/([^\"'\\/?#\\s>]+)/i);" +
      "    var dlAttr = el.getAttribute('download') || (rawHtml.match(/(\\/dl\\/[^\"'\\s>]+)/i)||[])[1] || '';" +
      "    var bid = (m && m[1]) || el.getAttribute('id') || '';" +
      "    var bhash = (m && m[2]) || '';" +
      "    if(!bid || seen[bid] || (!bhash && !dlAttr)) return;" +
      "    var ext = (el.getAttribute('extension') || (sr && sr.textContent && (sr.textContent.match(/\\b(epub|mobi|pdf|azw3|fb2|txt)\\b/i)||[])[1]) || '').toLowerCase();" +
      "    if(ext && ext !== 'epub' && ext !== 'mobi'){ otherExts.push(ext.toUpperCase()); return; }" +
      "    var titleEl = el.querySelector('[slot=\"title\"]') || (sr && sr.querySelector('.title, a[href*=\"/book/\"]'));" +
      "    var title = ((titleEl && titleEl.textContent) || el.getAttribute('title') || (a && a.textContent) || (el.innerText || '').split('\\n')[0] || '').trim();" +
      "    if(!title) title = " + JSON.stringify(query) + ";" +
      "    seen[bid] = 1;" +
      "    var authorEl = el.querySelector('[slot=\"author\"]') || (sr && sr.querySelector('.authors, .author'));" +
      "    var author = ((authorEl && authorEl.textContent) || el.getAttribute('author') || '').trim();" +
      "    var img = el.querySelector('img') || (sr && sr.querySelector('img'));" +
      "    var cover = img ? (img.getAttribute('data-src') || img.getAttribute('src') || '') : '';" +
      "    list.push({id:bid,hash:bhash,dl:dlAttr,ext:ext||'epub',title:title,author:author||'佚名',href:href||(m?'/book/'+bid+'/'+bhash:''),cover:cover,publisher:el.getAttribute('publisher')||'',year:el.getAttribute('year')||'',filesize:el.getAttribute('filesize')||'',domain:location.hostname});" +
      "  });" +
      "  if(!list.length){" +
      "    var links = Array.from(document.querySelectorAll('a[href*=\"/book/\"]'));" +
      "    links.forEach(function(a){" +
      "      var href = a.getAttribute('href') || '';" +
      "      var m = href.match(/\\/book\\/(\\d+)\\/([a-z0-9]+)/i);" +
      "      if(!m || seen[m[1]]) return;" +
      "      var box = a.closest('tr, .resItemBox, .book-item, .bookRow, .book-card, div') || a;" +
      "      var boxTxt = (box.textContent || '');" +
      "      var em = boxTxt.match(/\\b(epub|mobi|pdf|azw3|fb2|djvu)\\b/i);" +
      "      var foundExt = em ? em[1].toLowerCase() : 'epub';" +
      "      if(foundExt !== 'epub' && foundExt !== 'mobi' && !/\\b(epub|mobi)\\b/i.test(boxTxt)){ otherExts.push(foundExt.toUpperCase()); return; }" +
      "      var t = (a.textContent || '').trim();" +
      "      if(!t || t.length < 2) return;" +
      "      seen[m[1]] = 1;" +
      "      list.push({id:m[1],hash:m[2],ext:foundExt==='mobi'?'mobi':'epub',title:t.slice(0,80),author:'佚名',href:href,cover:'',publisher:'',year:'',domain:location.hostname});" +
      "    });" +
      "  }" +
      "  if(list.length){ return JSON.stringify({items:list, src:'dom', cards:cards.length, url:location.href}); }" +
      "  if(window.__zlApiItems && window.__zlApiItems.length){ return JSON.stringify({items:window.__zlApiItems, src:'api', url:location.href}); }" +
      "  if(!window.__zlBgFetching){" +
      "    window.__zlBgFetching = true;" +
      "    fetch('/eapi/book/search',{" +
      "      method:'POST'," +
      "      credentials:'include'," +
      "      headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json'}," +
      "      body:" + JSON.stringify(bodyReadable) +
      "    }).then(function(r){ return r.json(); }).then(function(d){" +
      "      var rawBooks = d && d.books ? d.books : [];" +
      "      var arr = Array.isArray(rawBooks) ? rawBooks : Object.keys(rawBooks).map(function(k){ return rawBooks[k]; });" +
      "      window.__zlApiItems = arr.filter(function(b){ var ex = String(b && b.extension || '').toLowerCase(); return b && b.id && b.title && b.hash && (!ex || ex === 'epub' || ex === 'mobi'); }).map(function(b){" +
      "        return {id:String(b.id),hash:String(b.hash),ext:String(b.extension||'epub').toLowerCase(),title:String(b.title),author:String(b.author||'佚名'),href:String(b.href||''),cover:String(b.cover||''),publisher:String(b.publisher||''),year:String(b.year||''),domain:location.hostname};" +
      "      });" +
      "      window.__zlApiDone = true;" +
      "    }).catch(function(){ window.__zlApiDone = true; });" +
      "  }" +
      "  if(document.querySelector('input[name=\"email\"], input[type=\"password\"]') && /login|signin|sign in/i.test(location.pathname + ' ' + document.title)){" +
      "    return JSON.stringify({__authRequired:true, reason:'login_page', url:location.href});" +
      "  }" +
      "  if(window.__zlApiDone && window.__zlPoll >= 6){" +
      "    var sample = cards[0] ? cards[0].outerHTML.slice(0,220) : (document.body ? document.body.innerText.slice(0,260) : '');" +
      "    return JSON.stringify({items:[], otherExts:otherExts.slice(0,5), cards:cards.length, debugTitle:document.title, url:location.href, sample:sample});" +
      "  }" +
      "  return '__WAIT__';" +
      "}catch(e){ return JSON.stringify({err: String(e && e.message || e)}); }" +
      "})()";

    const tryBgDomain = async (domain) => {
      const searchUrl = "https://" + domain + "/s/" + encodeURIComponent(query);
      const raw = await bgWebEval(searchUrl, buildExtractScript(), 13000);
      const parsed = JSON.parse(raw);
      if (parsed && parsed.__authRequired) {
        const err = new Error("Z-Library 需要登录或完成网页验证，请在「书源 → Z-Library 设置」重新登录");
        err.code = "ZLIB_AUTH";
        throw err;
      }
      const items = Array.isArray(parsed && parsed.items) ? parsed.items : [];
      if (!items.length) {
        const exts = Array.isArray(parsed && parsed.otherExts)
          ? Array.from(new Set(parsed.otherExts)).filter(Boolean)
          : [];
        if (exts.length) {
          throw new Error("Z-Library 暂仅有 " + exts.join("/") + " 格式，暂无直读 EPUB/MOBI");
        }
        throw new Error(domain + " 后台浏览器未检索到该书 EPUB/MOBI");
      }
      const validDomain = normalizeDomain(items[0].domain || domain);
      if (validDomain && !ZLIB_DEPRECATED_DOMAINS.has(validDomain) && validDomain !== activeCfg.domain) {
        saveZlibConfig(Object.assign({}, activeCfg, { domain: validDomain }));
      }
      return items.slice(0, 25).map((b) => {
        const d = b.domain || domain;
        const fmt = String(b.ext || "epub").toLowerCase() === "mobi" ? "mobi" : "epub";
        const pageUrl = b.href
          ? resolveUrl("https://" + d + "/", b.href)
          : "https://" + d + "/book/" + encodeURIComponent(b.id) + "/" + encodeURIComponent(b.hash || "");
        const directDl = b.dl ? resolveUrl("https://" + d + "/", String(b.dl).replace(/&amp;/g, "&")) : "";
        return {
          id: "zl_" + b.id,
          title: b.title,
          author: b.author || "佚名",
          cover: b.cover ? resolveUrl(pageUrl, b.cover) : "",
          summary: [b.publisher, b.year, b.filesize, fmt.toUpperCase()].filter(Boolean).join(" · ") || "Z-Library",
          format: fmt,
          epubUrl: directDl,
          webUrl: pageUrl,
          source: "Z-Library 中文",
          zlib: { id: b.id, hash: b.hash || "", domain: d, dlUrl: directDl, ext: fmt },
        };
      });
    };

    try {
      return await raceFirstSuccess(
        domains.slice(0, 2).map((d) => tryBgDomain(d)),
        "Z-Library 后台浏览器未检索到该书 EPUB"
      );
    } catch (firstErr) {
      if (firstErr && firstErr.code === "ZLIB_AUTH") throw firstErr;
      const more = domains.slice(2, 4);
      if (!more.length) throw firstErr;
      return raceFirstSuccess(
        more.map((d) => tryBgDomain(d)),
        (firstErr && firstErr.message) || "Z-Library 后台浏览器未检索到该书 EPUB"
      );
    }
  }

  async function searchZlib(query) {
    const cfg = getZlibConfig();
    const q = (query || "").trim();
    if (!q) return [];
    const hasCred = !!(cfg.userId && cfg.userKey);
    console.log("searchZlib start q=" + q + " domain=" + cfg.domain + " hasCred=" + hasCred);

    const bodyEpub = [
      "message=" + encodeURIComponent(q),
      "page=1",
      "limit=25",
      "extensions%5B%5D=epub",
      "extensions%5B%5D=mobi",
    ].join("&");

    // 原生 App 环境优先直接用隐形 Chromium WebView，失败时若已登录则再兜底走直连 EAPI
    if (typeof bgWebEval === "function") {
      try {
        return await searchZlibBgBrowser(q, cfg);
      } catch (bgErr) {
        if (!hasCred || (bgErr && bgErr.code === "ZLIB_AUTH")) throw bgErr;
        try {
          const data = await zlibRequest("/eapi/book/search", { method: "POST", body: bodyEpub, cfg: getZlibConfig() });
          const activeCfg = data && data.__domain ? Object.assign({}, getZlibConfig(), { domain: data.__domain }) : getZlibConfig();
          const epubRes = mapZlibBooks(data, activeCfg, true);
          if (epubRes.length) return epubRes;
        } catch (_) {}
        throw bgErr;
      }
    }
    if (!hasCred) throw zlibAuthError();
    const data = await zlibRequest("/eapi/book/search", { method: "POST", body: bodyEpub, cfg });
    const activeCfg = data && data.__domain ? Object.assign({}, cfg, { domain: data.__domain }) : cfg;
    const epubRes = mapZlibBooks(data, activeCfg, true);
    if (epubRes.length) return epubRes;
    throw new Error("Z-Library API 暂无该书 EPUB");
  }

  function mapZlibBooks(data, cfg, epubOnly) {
    const books = Array.isArray(data && data.books) ? data.books : [];
    const domain = (cfg && cfg.domain) || ZLIB_DEFAULT_DOMAIN;
    return books
      .filter((b) => {
        if (!b || !b.id || !b.title || !b.hash) return false;
        const ext = String(b.extension || "").toLowerCase();
        if (epubOnly !== false && ext && ext !== "epub" && ext !== "mobi") return false;
        return true;
      })
      .map((b) => {
        const id = String(b.id);
        const hash = String(b.hash);
        const fmt = String(b.extension || "epub").toLowerCase() === "mobi" ? "mobi" : "epub";
        const hrefRaw = String(b.href || "");
        const pageUrl = hrefRaw
          ? resolveUrl("https://" + domain + "/", hrefRaw)
          : "https://" + domain + "/book/" + encodeURIComponent(id) + "/" + encodeURIComponent(hash);
        const meta = [];
        if (b.publisher) meta.push(String(b.publisher));
        if (b.year) meta.push(String(b.year));
        if (b.language) meta.push(String(b.language));
        meta.push(fmt.toUpperCase());
        if (b.filesizeString || b.filesize) meta.push(String(b.filesizeString || b.filesize));
        if (b.rating) meta.push("评分 " + b.rating);
        return {
          id: "zl_" + id,
          title: String(b.title),
          author: String(b.author || "佚名"),
          cover: b.cover ? resolveUrl(pageUrl, String(b.cover)) : "",
          summary: meta.join(" · "),
          format: fmt,
          epubUrl: "",
          webUrl: pageUrl,
          source: "Z-Library 中文",
          zlib: { id, hash, domain, ext: fmt },
        };
      });
  }

  async function resolveZlibDownload(item) {
    const cfg = getZlibConfig();
    const { id, hash } = item.zlib;
    const domain = (item.zlib && item.zlib.domain) || cfg.domain;
    const cookieHeader = cfg.userId && cfg.userKey ? "remix_userid=" + cfg.userId + "; remix_userkey=" + cfg.userKey : "";
    if (cookieHeader) {
      try {
        const data = await zlibRequest(
          "/eapi/book/" + encodeURIComponent(id) + "/" + encodeURIComponent(hash) + "/file",
          { method: "GET", cfg: Object.assign({}, cfg, { domain }) }
        );
        const link =
          (data.file && (data.file.downloadLink || data.file.download_link)) ||
          data.downloadLink ||
          data.download_link ||
          data.url ||
          data.link ||
          "";
        if (link) {
          return {
            url: /^https?:\/\//i.test(link)
              ? link
              : "https://" + domain + (link.startsWith("/") ? link : "/" + link),
            headers: {
              "User-Agent": BROWSER_UA,
              Cookie: cookieHeader,
            },
          };
        }
      } catch (_) {}
    }

    // 兜底 1：原生 HTTP 请求书籍网页提取 /dl/ 下载链接
    const pageUrl =
      item.webUrl || "https://" + domain + "/book/" + encodeURIComponent(id) + "/" + encodeURIComponent(hash);
    try {
      const hdrs = {
        "User-Agent": BROWSER_UA,
        Accept: "text/html,application/xhtml+xml",
        Referer: "https://" + domain + "/",
      };
      if (cookieHeader) hdrs.Cookie = cookieHeader;
      const pageRes = await withTimeout(httpRequest("GET", pageUrl, hdrs), 6000, "Zlib详情");
      if (pageRes.status >= 200 && pageRes.status < 300 && pageRes.body) {
        const m = pageRes.body.match(/href=["']([^"']*\/dl\/[^"']+)["']/i);
        if (m) {
          return {
            url: resolveUrl(pageUrl, m[1].replace(/&amp;/g, "&")),
            headers: Object.assign({ "User-Agent": BROWSER_UA, Referer: pageUrl }, cookieHeader ? { Cookie: cookieHeader } : {}),
          };
        }
      }
    } catch (_) {}

    // 兜底 2：用隐形 Chromium WebView 打开详情页获取下载直链
    if (typeof bgWebEval === "function") {
      const dlScript =
        "(function(){" +
        "try{" +
        "  window.__zlDlPoll = (window.__zlDlPoll || 0) + 1;" +
        "  var body = document.body ? document.body.innerText : '';" +
        "  if(document.querySelector('iframe[src*=\"turnstile\"], iframe[src*=\"recaptcha\"], .cf-turnstile')){" +
        "    return JSON.stringify({__authRequired:true});" +
        "  }" +
        "  if(/just a moment|checking your browser|diamwall/i.test((document.title||'') + ' ' + body.slice(0,300))){ return '__WAIT__'; }" +
        "  var dlA = document.querySelector('a[href*=\"/dl/\"]');" +
        "  if(dlA && dlA.getAttribute('href')){ return JSON.stringify({link: dlA.getAttribute('href')}); }" +
        "  if(window.__zlDlDone){ return JSON.stringify(window.__zlDlRes || {}); }" +
        "  if(!window.__zlDlFetching){" +
        "    window.__zlDlFetching = true;" +
        "    fetch('/eapi/book/" + encodeURIComponent(id) + "/" + encodeURIComponent(hash) + "/file', {credentials:'include'})" +
        "      .then(function(r){ return r.json(); })" +
        "      .then(function(d){" +
        "        var l = (d && d.file && (d.file.downloadLink || d.file.download_link)) || (d && (d.downloadLink || d.download_link || d.url || d.link)) || '';" +
        "        window.__zlDlRes = {link: l, err: d && (d.error || d.message) || ''}; window.__zlDlDone = true;" +
        "      }).catch(function(){ window.__zlDlRes = {}; window.__zlDlDone = true; });" +
        "  }" +
        "  if(window.__zlDlPoll >= 10){ return JSON.stringify({debugTitle:document.title, bodyHead:body.slice(0,120)}); }" +
        "  return '__WAIT__';" +
        "}catch(e){ return JSON.stringify({}); }" +
        "})()";
      const raw = await bgWebEval(pageUrl, dlScript, 13000);
      const parsed = JSON.parse(raw || "{}");
      if (parsed && parsed.__authRequired) throw zlibAuthError();
      if (parsed && parsed.link) {
        return {
          url: resolveUrl(pageUrl, String(parsed.link).replace(/&amp;/g, "&")),
          headers: Object.assign({ "User-Agent": BROWSER_UA, Referer: pageUrl }, cookieHeader ? { Cookie: cookieHeader } : {}),
        };
      }
      if (parsed && parsed.err) throw new Error("Z-Library：" + parsed.err);
    }
    throw new Error("Z-Library 未返回下载链接（可能未登录或无下载额度）");
  }

  /* ===================== Library Genesis（中文 EPUB 直链） ===================== */
  function parseLibgenRows(html, domain) {
    const doc = new DOMParser().parseFromString(html || "", "text/html");
    const rows = Array.from(doc.querySelectorAll("#tablelibgen tbody tr"));
    const seen = new Set();
    const items = [];
    rows.forEach((tr) => {
      const tds = tr.querySelectorAll("td");
      if (tds.length < 8) return;
      const cellText = (td) => (td ? (td.textContent || "").replace(/\s+/g, " ").trim() : "");
      const titleLink =
        tds[0].querySelector('a[href*="edition.php"], a[href*="file.php"]') || tds[0].querySelector("a");
      const title = titleLink
        ? (titleLink.textContent || "").replace(/\s+/g, " ").trim()
        : cellText(tds[0]);
      const author = cellText(tds[1]);
      const publisher = cellText(tds[2]);
      const year = cellText(tds[3]);
      const language = cellText(tds[4]);
      const size = cellText(tds[6]);
      const ext = cellText(tds[7]).toLowerCase();
      if (ext !== "epub" && ext !== "mobi") return;
      const hasCjk = /[\u4e00-\u9fff]/.test(title + " " + author);
      if (language && !/chinese|中文|chi|zh/i.test(language) && !hasCjk) return;

      let md5 = "";
      Array.from(tr.querySelectorAll("a")).forEach((a) => {
        if (md5) return;
        const href = a.getAttribute("href") || "";
        const m = href.match(/ads\.php\?md5=([a-f0-9]{32})/i);
        if (m) md5 = m[1].toLowerCase();
      });
      if (!md5 || seen.has(md5)) return;
      seen.add(md5);

      items.push({
        id: "lg_" + md5,
        title: title || "未命名",
        author: author || "佚名",
        cover: "",
        summary: [publisher, year, language, size, ext.toUpperCase()].filter(Boolean).join(" · "),
        format: ext,
        epubUrl: "",
        webUrl: "https://" + domain + "/ads.php?md5=" + md5,
        source: "Library Genesis 中文",
        libgen: { md5, domain, ext },
      });
    });
    return items;
  }

  function withTimeout(promise, ms, label) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error((label || "请求") + "超时")), ms);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  function withDownloadActivityTimeout(promise, idleMs, maxTotalMs, bookId, label) {
    let idleTimer;
    let totalTimer;
    const safeId = String(bookId || "").replace(/[^a-zA-Z0-9_-]/g, "");
    let onProgress;
    const cleanup = () => {
      clearTimeout(idleTimer);
      clearTimeout(totalTimer);
      if (onProgress) window.removeEventListener("folio:download-progress", onProgress);
    };
    return new Promise((resolve, reject) => {
      const armIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          cleanup();
          reject(new Error((label || "下载") + "长时间无响应"));
        }, idleMs);
      };
      onProgress = (e) => {
        const d = e && e.detail;
        if (!d) return;
        const bid = String(d.bookId || "");
        if (!safeId || bid === bookId || bid === safeId) {
          armIdle();
        }
      };
      window.addEventListener("folio:download-progress", onProgress);
      armIdle();
      totalTimer = setTimeout(() => {
        cleanup();
        reject(new Error((label || "下载") + "总时长超时"));
      }, maxTotalMs);
      Promise.resolve(promise).then(
        (v) => {
          cleanup();
          resolve(v);
        },
        (err) => {
          cleanup();
          reject(err);
        }
      );
    });
  }

  function raceFirstSuccess(promises, errMsg) {
    return new Promise((resolve, reject) => {
      if (!promises.length) {
        reject(new Error(errMsg || "无可用请求"));
        return;
      }
      let remaining = promises.length;
      const errs = [];
      promises.forEach((p) => {
        Promise.resolve(p).then(
          (val) => resolve(val),
          (err) => {
            errs.push((err && err.message) || String(err));
            remaining -= 1;
            if (remaining === 0) reject(new Error(errMsg || errs.join("；")));
          }
        );
      });
    });
  }

  async function searchLibgen(query, topic) {
    const q = (query || "").trim();
    if (!q) return [];
    const lgTopic = topic || "libgen";
    const reqs = LIBGEN_DOMAINS.slice(0, 2).map(async (domain) => {
      const url =
        "https://" +
        domain +
        "/index.php?req=" +
        encodeURIComponent(q) +
        "&lg_topic=" +
        encodeURIComponent(lgTopic) +
        "&open=0&view=simple&res=30&phrase=1&column=def&page=1";
      const res = await withTimeout(
        httpRequest("GET", url, {
          "User-Agent": BROWSER_UA,
          Accept: "text/html,application/xhtml+xml",
          Referer: "https://" + domain + "/",
        }),
        7000,
        domain
      );
      if (res.status < 200 || res.status >= 300) throw new Error(domain + " HTTP " + res.status);
      if (!/tablelibgen/i.test(res.body || "")) throw new Error(domain + " 未返回检索结果页");
      return parseLibgenRows(res.body, domain).slice(0, 30);
    });
    return raceFirstSuccess(reqs, "Library Genesis 暂不可用");
  }

  async function resolveLibgenDownload(item) {
    const md5 = String((item.libgen && item.libgen.md5) || "");
    if (!/^[a-f0-9]{32}$/i.test(md5)) throw new Error("Library Genesis 条目缺少 MD5");
    const preferred = String((item.libgen && item.libgen.domain) || "");
    const domains = [preferred, ...LIBGEN_DOMAINS]
      .filter((d, i, a) => d && a.indexOf(d) === i)
      .slice(0, 2);
    const reqs = domains.map(async (domain) => {
      const adsUrl = "https://" + domain + "/ads.php?md5=" + md5;
      const res = await withTimeout(
        httpRequest("GET", adsUrl, {
          "User-Agent": BROWSER_UA,
          Accept: "text/html,application/xhtml+xml",
          Referer: "https://" + domain + "/",
        }),
        7000,
        domain
      );
      if (res.status < 200 || res.status >= 300) throw new Error(domain + " HTTP " + res.status);
      const m = (res.body || "").match(/get\.php\?md5=[a-f0-9]{32}(?:&amp;|&)[^"'<>\s]+/i);
      if (!m) throw new Error(domain + " 未找到下载链接");
      return {
        url: "https://" + domain + "/" + m[0].replace(/&amp;/g, "&"),
        headers: { "User-Agent": BROWSER_UA, Referer: adsUrl },
      };
    });
    return raceFirstSuccess(reqs, "Library Genesis 下载链接获取失败");
  }

  async function resolveDownload(item) {
    if (!item) throw new Error("该条目没有可用的下载信息");
    if (item.zlib) return resolveZlibDownload(item);
    if (item.libgen) return resolveLibgenDownload(item);
    if (item.iaId) return resolveArchiveDownload(item);
    throw new Error("该条目没有可用的下载信息");
  }

  /* ===================== 微信读书 ===================== */
  async function searchWeread(query) {
    const q = (query || "").trim() || "文学";
    const url = "https://weread.qq.com/web/search/global?keyword=" + encodeURIComponent(q);
    const res = await httpRequest("GET", url, {
      "User-Agent": BROWSER_UA,
      Referer: "https://weread.qq.com/",
      Accept: "application/json, text/plain, */*",
    });
    if (res.status < 200 || res.status >= 300) throw new Error("微信读书接口响应异常 HTTP " + res.status);

    let data;
    try {
      data = JSON.parse(res.body);
    } catch (_) {
      throw new Error("微信读书返回了无法解析的数据");
    }
    const list = Array.isArray(data.books) ? data.books : [];
    return list
      .map((entry) => {
        const b = (entry && entry.bookInfo) || {};
        const id = String(b.bookId || "");
        if (!id || !b.title) return null;
        const meta = [];
        if (b.publisher) meta.push(String(b.publisher));
        if (b.author) meta.push(String(b.author));
        if (b.newRating) meta.push("推荐值 " + Math.round(Number(b.newRating) / 10) + "%");
        return {
          id: "wr_" + id,
          title: String(b.title),
          author: String(b.author || "佚名"),
          cover: String(b.cover || ""),
          summary: [meta.join(" · "), String(b.intro || "").replace(/\s+/g, " ")].filter(Boolean).join(" — "),
          epubUrl: "",
          webUrl: String(b.readerLink || b.deepLink || "https://weread.qq.com/web/bookDetail/" + id),
          source: "微信读书",
        };
      })
      .filter(Boolean);
  }

  /* ===================== 安娜的档案（MD5 直链解析） ===================== */
  async function searchAnnasDirect(query) {
    const q = (query || "").trim();
    if (!q) return [];
    const reqs = ANNAS_DOMAINS.slice(0, 2).map(async (domain) => {
      const url = "https://" + domain + "/search?q=" + encodeURIComponent(q) + "&ext=epub";
      const res = await withTimeout(
        httpRequest("GET", url, {
          "User-Agent": BROWSER_UA,
          Accept: "text/html,application/xhtml+xml",
          Referer: "https://" + domain + "/",
        }),
        7000,
        domain
      );
      if (res.status < 200 || res.status >= 300) throw new Error(domain + " HTTP " + res.status);
      const doc = new DOMParser().parseFromString(res.body || "", "text/html");
      const links = Array.from(doc.querySelectorAll('a[href*="/md5/"]'));
      const seen = new Set();
      const items = [];
      links.forEach((a) => {
        const href = a.getAttribute("href") || "";
        const m = href.match(/\/md5\/([a-f0-9]{32})/i);
        if (!m) return;
        const md5 = m[1].toLowerCase();
        if (seen.has(md5)) return;
        seen.add(md5);
        const card = a.closest("div") || a;
        const h3 = card.querySelector("h3") || a.querySelector("h3") || a;
        const title = (h3.textContent || "").replace(/\s+/g, " ").trim() || q;
        const textAll = (card.textContent || "").replace(/\s+/g, " ").trim();
        const img = card.querySelector("img");
        const cover = img ? img.getAttribute("src") || img.getAttribute("data-src") || "" : "";
        items.push({
          id: "aa_" + md5,
          title: title.slice(0, 80),
          author: "",
          cover: cover && /^https?:\/\//i.test(cover) ? cover : "",
          summary: textAll.slice(0, 120) || "Anna's Archive · EPUB",
          epubUrl: "",
          webUrl: "https://" + domain + "/md5/" + md5,
          source: "安娜的档案 (直下)",
          libgen: { md5, domain: "libgen.li" },
        });
      });
      if (!items.length) throw new Error(domain + " 无结果");
      return items.slice(0, 20);
    });
    return raceFirstSuccess(reqs, "安娜的档案暂不可用");
  }

  /* ===================== 豆瓣读书（榜单 / 搜索 / 详情） ===================== */
  function formatDoubanRating(r) {
    if (!r) return "";
    const v = typeof r === "object" ? r.value : r;
    const n = Number(v);
    return n > 0 ? n.toFixed(1) : "";
  }

  async function fetchDoubanBoard(boardKey) {
    const key = boardKey || "bestseller";
    if (key === "top250") {
      const res = await httpRequest("GET", "https://book.douban.com/top250?start=0", {
        "User-Agent": BROWSER_UA,
        Referer: "https://book.douban.com/",
        Accept: "text/html,application/xhtml+xml",
      });
      if (res.status < 200 || res.status >= 300) throw new Error("豆瓣 Top 250 响应异常 HTTP " + res.status);
      const doc = new DOMParser().parseFromString(res.body || "", "text/html");
      const tables = Array.from(doc.querySelectorAll("tr.item"));
      return tables
        .map((tr) => {
          const titleA = tr.querySelector(".pl2 a");
          if (!titleA) return null;
          const href = titleA.getAttribute("href") || "";
          const idMatch = href.match(/subject\/(\d+)/);
          const doubanId = idMatch ? idMatch[1] : "";
          const title = (titleA.textContent || "").replace(/\s+/g, " ").trim();
          const img = tr.querySelector("img");
          const cover = img ? img.getAttribute("src") || "" : "";
          const pl = tr.querySelector("p.pl");
          const info = pl ? (pl.textContent || "").replace(/\s+/g, " ").trim() : "";
          const author = info ? info.split("/")[0].trim() : "佚名";
          const ratingEl = tr.querySelector(".rating_nums");
          const rating = ratingEl ? (ratingEl.textContent || "").trim() : "";
          const inqEl = tr.querySelector(".inq");
          const inq = inqEl ? (inqEl.textContent || "").trim() : "";
          return {
            id: "db_" + (doubanId || title),
            doubanId,
            title,
            author: author || "佚名",
            cover,
            rating,
            info,
            summary: inq || info || "豆瓣读书 Top 250",
            epubUrl: "",
            webUrl: href,
            source: "豆瓣读书",
            isDouban: true,
          };
        })
        .filter(Boolean);
    }

    const colMap = {
      bestseller: "book_bestseller",
      fiction: "book_fiction",
      nonfiction: "book_nonfiction",
    };
    const colId = colMap[key] || "book_bestseller";
    const url =
      "https://m.douban.com/rexxar/api/v2/subject_collection/" +
      colId +
      "/items?start=0&count=30";
    const res = await httpRequest("GET", url, {
      "User-Agent": BROWSER_UA,
      Referer: "https://m.douban.com/book/",
      Accept: "application/json, text/plain, */*",
    });
    if (res.status < 200 || res.status >= 300) throw new Error("豆瓣榜单响应异常 HTTP " + res.status);
    let data;
    try {
      data = JSON.parse(res.body);
    } catch (_) {
      throw new Error("豆瓣榜单返回了无法解析的数据");
    }
    const items = Array.isArray(data.subject_collection_items) ? data.subject_collection_items : [];
    return items
      .filter((x) => x && x.title)
      .map((x) => {
        const doubanId = String(x.id || "");
        const cover = (x.cover && x.cover.url) || x.cover_url || "";
        const rating = formatDoubanRating(x.rating);
        const ratingCount = x.rating && x.rating.count ? Number(x.rating.count) : 0;
        const subtitle = String(x.card_subtitle || x.info || "");
        const author =
          (Array.isArray(x.author) ? x.author.join(" / ") : x.author) ||
          (subtitle ? subtitle.split("/")[0].trim() : "") ||
          "佚名";
        return {
          id: "db_" + doubanId,
          doubanId,
          title: String(x.title),
          author,
          cover,
          rating,
          ratingCount,
          info: subtitle,
          summary: String(x.description || subtitle || "豆瓣读书").replace(/\s+/g, " "),
          epubUrl: "",
          webUrl: "https://book.douban.com/subject/" + doubanId + "/",
          source: "豆瓣读书",
          isDouban: true,
        };
      });
  }

  async function fetchDoubanDetail(doubanId) {
    const id = String(doubanId || "").trim();
    if (!id) throw new Error("缺少豆瓣图书 ID");
    const url = "https://m.douban.com/rexxar/api/v2/book/" + encodeURIComponent(id);
    const res = await httpRequest("GET", url, {
      "User-Agent": BROWSER_UA,
      Referer: "https://m.douban.com/book/subject/" + encodeURIComponent(id) + "/",
      Accept: "application/json, text/plain, */*",
    });
    if (res.status < 200 || res.status >= 300) throw new Error("豆瓣详情响应异常 HTTP " + res.status);
    const d = JSON.parse(res.body);
    return {
      doubanId: id,
      title: String(d.title || ""),
      author: Array.isArray(d.author) ? d.author.join(" / ") : String(d.author || "佚名"),
      cover: String(d.cover_url || (d.pic && d.pic.large) || (d.pic && d.pic.normal) || ""),
      rating: formatDoubanRating(d.rating),
      ratingCount: d.rating && d.rating.count ? Number(d.rating.count) : 0,
      press: Array.isArray(d.press) ? d.press.join(" / ") : String(d.press || ""),
      pubdate: Array.isArray(d.pubdate) ? d.pubdate.join(" / ") : String(d.pubdate || ""),
      pages: Array.isArray(d.pages) ? d.pages.join(" / ") : String(d.pages || ""),
      intro: String(d.intro || "").trim(),
      authorIntro: String(d.author_intro || "").trim(),
      tags: Array.isArray(d.tags) ? d.tags.map((t) => t.name || t).filter(Boolean).slice(0, 6) : [],
      webUrl: "https://book.douban.com/subject/" + id + "/",
    };
  }

  async function searchDouban(query, boardKey) {
    const q = (query || "").trim();
    if (!q) return fetchDoubanBoard(boardKey || "bestseller");
    const url = "https://book.douban.com/j/subject_suggest?q=" + encodeURIComponent(q);
    const res = await httpRequest("GET", url, {
      "User-Agent": BROWSER_UA,
      Referer: "https://book.douban.com/",
      Accept: "application/json, text/plain, */*",
    });
    if (res.status < 200 || res.status >= 300) throw new Error("豆瓣接口响应异常 HTTP " + res.status);

    let data;
    try {
      data = JSON.parse(res.body);
    } catch (_) {
      throw new Error("豆瓣返回了无法解析的数据");
    }
    const list = Array.isArray(data) ? data : [];
    return list
      .filter((x) => x && x.type === "b" && x.title)
      .map((x) => ({
        id: "db_" + String(x.id || x.url),
        doubanId: String(x.id || ""),
        title: String(x.title),
        author: String(x.author_name || "佚名"),
        cover: String(x.pic || ""),
        rating: "",
        info: x.year ? x.year + " 年" : "",
        summary: [x.year ? x.year + " 年" : "", "豆瓣读书 · 点击查看介绍与评分"].filter(Boolean).join(" · "),
        epubUrl: "",
        webUrl: String(x.url || ""),
        source: "豆瓣读书",
        isDouban: true,
      }));
  }

  /* ===================== 无感自动多源匹配下载 ===================== */
  function normalizeBookTitle(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/（[^）]*）|\([^)]*\)|【[^】]*】|\[[^\]]*\]/g, "")
      .replace(/[\s·\-_:：,，.。!！?？《》"'“”‘’]/g, "");
  }

  function scoreCandidate(item, targetTitle, targetAuthor) {
    const tNorm = normalizeBookTitle(targetTitle);
    const cNorm = normalizeBookTitle(item.title);
    let score = 0;
    if (cNorm && tNorm) {
      if (cNorm === tNorm) score += 100;
      else if (cNorm.includes(tNorm) || tNorm.includes(cNorm)) score += 60;
    }
    const aNorm = normalizeBookTitle(targetAuthor);
    const caNorm = normalizeBookTitle(item.author);
    if (aNorm && caNorm && (caNorm.includes(aNorm) || aNorm.includes(caNorm))) {
      score += 30;
    }
    if (/[\u4e00-\u9fff]/.test(item.title || "")) score += 10;
    if (item.zlib) score += 15;
    if ((item.format || "epub").toLowerCase() === "epub") score += 14;
    // 优先选择 10MB 以内的纯文 EPUB/MOBI，避免卡在超大扫描版
    const sm = String(item.summary || "").match(/(\d+(?:\.\d+)?)\s*(kb|mb)/i);
    if (sm) {
      const val = parseFloat(sm[1]);
      const mb = sm[2].toLowerCase() === "kb" ? val / 1024 : val;
      if (mb > 0 && mb <= 10) score += 12;
      else if (mb > 25) score -= 20;
    }
    return score;
  }

  function cleanSearchTitle(title) {
    let s = String(title || "")
      .replace(/（[^）]*）|\([^)]*\)|【[^】]*】|\[[^\]]*\]/g, "")
      .trim();
    const colonParts = s.split(/[：:——]/);
    if (colonParts.length > 1 && colonParts[0].trim().length >= 2) {
      s = colonParts[0].trim();
    }
    return s || String(title || "").trim();
  }

  async function autoMatchAndDownload(book, downloadFn, bookId) {
    const rawTitle = String((book && book.title) || "").trim();
    const title = cleanSearchTitle(rawTitle);
    const author = String((book && book.author) || "").trim();
    if (!title) throw new Error("缺少书名，无法自动匹配");

    const errors = [];
    const tryDownloadCandidates = async (candidates, srcName) => {
      const sorted = candidates
        .slice()
        .sort((a, b) => scoreCandidate(b, title, author) - scoreCandidate(a, title, author))
        .slice(0, 3);
      for (const cand of sorted) {
        try {
          let res;
          if (cand.zlib && typeof bgWebDownloadBook === "function") {
            const fallbackDl = cand.epubUrl || (cand.zlib && cand.zlib.dlUrl) || "";
            console.log(
              "autoMatchAndDownload bgWebDownloadBook title=" +
                cand.title +
                " pageUrl=" +
                (cand.webUrl || "") +
                " dlUrl=" +
                fallbackDl
            );
            res = await withDownloadActivityTimeout(
              bgWebDownloadBook(cand.webUrl || "", fallbackDl, bookId),
              120000,
              3600000,
              bookId,
              "浏览器无感下载"
            );
          } else {
            let dlUrl = cand.epubUrl;
            let dlHeaders;
            if (!dlUrl) {
              const resolved = await withTimeout(resolveDownload(cand), 20000, "解析直链");
              dlUrl = resolved.url;
              dlHeaders = resolved.headers;
            }
            console.log("autoMatchAndDownload trying src=" + srcName + " title=" + cand.title + " dlUrl=" + dlUrl);
            res = await withDownloadActivityTimeout(
              downloadFn(dlUrl, bookId, dlHeaders),
              120000,
              3600000,
              bookId,
              "下载文件"
            );
          }
          return {
            id: res.id,
            url: res.url,
            format: res.format || cand.format || "epub",
            size: res.size || 0,
            source: srcName,
            matchedTitle: cand.title,
          };
        } catch (e) {
          errors.push(srcName + "：" + ((e && e.message) || "下载失败"));
        }
      }
      return null;
    };

    const zlibLogged = isZlibLoggedIn();
    console.log("autoMatchAndDownload start title=" + title + " zlibLogged=" + zlibLogged);

    // 其他免登录源在后台同步预热检索，但不阻塞 Z-Library 率先命中即刻开下
    const otherTasks = [
      { name: "Library Genesis 综合", p: withTimeout(searchLibgen(title, "libgen"), 7500, "LibGen综合") },
      { name: "Library Genesis 小说", p: withTimeout(searchLibgen(title, "fiction"), 7500, "LibGen小说") },
      { name: "互联网档案馆 中文", p: withTimeout(searchArchive(title), 7000, "互联网档案馆") },
    ];
    if (window.FolioOpds && window.FolioOpds.searchGutendex) {
      otherTasks.push({
        name: "古登堡中文",
        p: withTimeout(window.FolioOpds.searchGutendex(title), 7000, "古登堡"),
      });
    }

    let zlibErr = "";
    if (zlibLogged || typeof bgWebEval === "function") {
      try {
        const zItems = await withTimeout(searchZlib(title), 15000, "Z-Library");
        if (Array.isArray(zItems) && zItems.length) {
          const hit = await tryDownloadCandidates(zItems, "Z-Library 中文");
          if (hit) return hit;
        }
      } catch (e) {
        zlibErr = (e && e.message) || "检索失败";
        errors.push("Z-Library 中文：" + zlibErr);
      }
    }

    const settled = await Promise.allSettled(otherTasks.map((t) => t.p));
    const allCandidates = [];
    settled.forEach((r, idx) => {
      if (r.status === "fulfilled" && Array.isArray(r.value)) {
        r.value.forEach((c) => allCandidates.push({ cand: c, srcName: otherTasks[idx].name }));
      } else if (r.status === "rejected") {
        errors.push(otherTasks[idx].name + "：" + ((r.reason && r.reason.message) || "检索失败"));
      }
    });

    if (!allCandidates.length) {
      if (zlibErr) throw new Error(zlibErr);
      if (!zlibLogged) {
        throw new Error(
          "免登录书源暂未收录该书 EPUB；当代中文书通常仅在 Z-Library 有资源，可登录 Z-Library、点击「内置网页下载」或直接「导入已下载 EPUB」"
        );
      }
      throw new Error(
        errors.length ? errors.slice(0, 2).join("；") : "暂未在可直接下载的书源中找到该书 EPUB"
      );
    }

    allCandidates.sort(
      (a, b) => scoreCandidate(b.cand, title, author) - scoreCandidate(a.cand, title, author)
    );
    const hitOther = await tryDownloadCandidates(
      allCandidates.slice(0, 4).map((x) => x.cand),
      allCandidates[0].srcName
    );
    if (hitOther) return hitOther;

    throw new Error(
      errors.length ? "下载超时或失败（" + errors[0] + "）" : "暂未在可直接下载的书源中找到该书 EPUB"
    );
  }

  /* ===================== 书格 ===================== */
  async function searchShuge(query) {
    const q = (query || "").trim();
    if (!q) return [];
    const url = "https://www.shuge.org/?s=" + encodeURIComponent(q);
    const res = await httpRequest("GET", url, {
      "User-Agent": BROWSER_UA,
      Accept: "text/html,application/xhtml+xml",
    });
    if (res.status < 200 || res.status >= 300) throw new Error("书格检索响应异常 HTTP " + res.status);

    const doc = new DOMParser().parseFromString(res.body || "", "text/html");
    const nodes = Array.from(doc.querySelectorAll(".post-entry"));
    const seen = new Set();
    const items = [];
    nodes.forEach((node) => {
      const a = node.querySelector("h2.entry-title a, .portfolio-grid-title a, h2 a");
      if (!a) return;
      const href = resolveUrl("https://www.shuge.org/", a.getAttribute("href") || "");
      if (!href.includes("/view/") || seen.has(href)) return;
      seen.add(href);

      const img = node.querySelector("img");
      const cover = img
        ? resolveUrl("https://www.shuge.org/", img.getAttribute("src") || img.getAttribute("data-original") || "")
        : "";
      const excerpt = node.querySelector(".grid-entry-excerpt, .entry-content");
      const date = node.querySelector("time");
      items.push({
        id: "sg_" + href,
        title: (a.textContent || "").trim(),
        author: "书格 · 古籍数字化",
        cover,
        summary: [
          excerpt ? excerpt.textContent.replace(/\s+/g, " ").trim().slice(0, 160) : "",
          date ? date.textContent.trim() : "",
        ]
          .filter(Boolean)
          .join(" · "),
        epubUrl: "",
        webUrl: href,
        source: "书格",
      });
    });
    return items.slice(0, 20);
  }

  /* ===================== 互联网档案馆 ===================== */
  function textOf(v) {
    if (Array.isArray(v)) return v.join(" / ");
    return String(v || "");
  }

  async function searchArchive(query) {
    const q = (query || "").trim();
    if (!q) return [];
    const term = '"' + q.replace(/"/g, " ") + '"';
    const expr =
      "(title:" + term + " OR creator:" + term + ") AND (language:Chinese OR language:chi) AND mediatype:texts" +
      " AND format:EPUB AND NOT access-restricted-item:true";
    const url =
      "https://archive.org/advancedsearch.php?q=" +
      encodeURIComponent(expr) +
      "&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator&fl%5B%5D=year&rows=20&page=1&output=json";
    const res = await httpRequest("GET", url, {
      "User-Agent": BROWSER_UA,
      Accept: "application/json, text/plain, */*",
    });
    if (res.status < 200 || res.status >= 300)
      throw new Error("互联网档案馆接口响应异常 HTTP " + res.status);

    let data;
    try {
      data = JSON.parse(res.body);
    } catch (_) {
      throw new Error("互联网档案馆返回了无法解析的数据");
    }
    const docs = (data.response && data.response.docs) || [];
    return docs
      .filter((d) => d && d.identifier && d.title)
      .map((d) => ({
        id: "ia_" + String(d.identifier),
        title: textOf(d.title),
        author: textOf(d.creator) || "佚名",
        cover: "https://archive.org/services/img/" + encodeURIComponent(d.identifier),
        summary: [d.year ? String(d.year) + " 年" : "", "Internet Archive"].filter(Boolean).join(" · "),
        epubUrl: "",
        webUrl: "https://archive.org/details/" + encodeURIComponent(d.identifier),
        source: "互联网档案馆 中文",
        iaId: String(d.identifier),
      }));
  }

  async function resolveArchiveDownload(item) {
    const id = String((item && item.iaId) || "");
    if (!id) throw new Error("互联网档案馆条目缺少标识");
    const metaUrl = "https://archive.org/metadata/" + encodeURIComponent(id);
    const res = await httpRequest("GET", metaUrl, {
      "User-Agent": BROWSER_UA,
      Accept: "application/json, text/plain, */*",
    });
    if (res.status < 200 || res.status >= 300)
      throw new Error("互联网档案馆元数据响应异常 HTTP " + res.status);

    let data;
    try {
      data = JSON.parse(res.body);
    } catch (_) {
      throw new Error("互联网档案馆返回了无法解析的元数据");
    }
    const files = Array.isArray(data.files) ? data.files : [];
    const epub =
      files.find(
        (f) =>
          String(f.format || "").toUpperCase() === "EPUB" &&
          /\.epub$/i.test(String(f.name || "")) &&
          !/encrypted/i.test(String(f.format || ""))
      ) ||
      files.find(
        (f) =>
          /\.(epub|mobi)$/i.test(String(f.name || "")) &&
          !/encrypted/i.test(String(f.format || "")) &&
          !/encrypted/i.test(String(f.name || ""))
      );
    if (!epub) throw new Error("该条目没有可直接下载的 EPUB/MOBI（可能为借阅或加密文件）");

    return {
      url: "https://archive.org/download/" + encodeURIComponent(id) + "/" + encodeURIComponent(String(epub.name)),
      headers: { "User-Agent": BROWSER_UA },
    };
  }

  /* ===================== 网页检索入口 ===================== */
  function searchWebEntry(source, query) {
    const q = (query || "").trim();
    if (!q) return [];
    const url = String(source.searchUrl || source.url || "").replace("{q}", encodeURIComponent(q));
    return [
      {
        id: "web_" + source.id + "_" + Date.now(),
        title: "在「" + source.name + "」中搜索：" + q,
        author: "网页检索",
        cover: "",
        summary: source.desc || "点击后使用浏览器打开搜索结果",
        epubUrl: "",
        webUrl: url,
        source: source.name,
      },
    ];
  }

  /* ===================== 统一入口 ===================== */
  async function search(source, query) {
    const type = String((source && source.type) || "");
    const q = (query || "").trim();
    if (type === "gutendex") return window.FolioOpds.searchGutendex(q);
    if (type === "wikisource") return window.FolioOpds.searchWikisource(q);
    if (type === "opds") return window.FolioOpds.fetchOpdsFeed(source.url, q);
    if (type === "zlibrary") return searchZlib(q);
    if (type === "libgen") return searchLibgen(q, source.topic);
    if (type === "annas_direct") return searchAnnasDirect(q);
    if (type === "weread") return searchWeread(q);
    if (type === "douban") return searchDouban(q, source.boardKey);
    if (type === "shuge") return searchShuge(q);
    if (type === "archive") return searchArchive(q);
    if (type === "websearch") return searchWebEntry(source, q);
    throw new Error("不支持的书源类型：" + type);
  }

  function explainError(err, source) {
    const name = (source && source.name) || "书源";
    const code = err && err.code;
    if (code === "ZLIB_LOGIN_REQUIRED" || code === "ZLIB_DOMAIN_UNAVAILABLE") {
      return (err && err.message) || "Z-Library 暂不可用";
    }
    return window.FolioOpds.explainNetworkError(err, name);
  }

  function buildZlibSearchUrl(query) {
    const cfg = getZlibConfig();
    const domain = normalizeDomain(cfg.domain) || ZLIB_DEFAULT_DOMAIN;
    const q = cleanSearchTitle(query || "");
    if (!q) return "https://" + domain + "/";
    return "https://" + domain + "/s/" + encodeURIComponent(q);
  }

  window.FolioSources = {
    getCatalog,
    getImportedIds,
    setImported,
    isImported,
    getSources,
    search,
    fetchDoubanBoard,
    fetchDoubanDetail,
    autoMatchAndDownload,
    resolveDownload,
    explainError,
    normalizeDomain,
    isDeprecatedZlibDomain,
    getZlibPresetDomains,
    detectBestZlibDomain,
    getZlibConfig,
    saveZlibConfig,
    isZlibLoggedIn,
    parseZlibCookie,
    zlibLogin,
    parseLibgenRows,
    buildZlibSearchUrl,
  };
})();
