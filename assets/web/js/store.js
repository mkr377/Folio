/* 统一存储、原生桥接与网络封装（Android WebView / 未来 iOS WKWebView / 浏览器通用） */
(function () {
  const bridge = window.AndroidBridge || null;
  const pending = new Map();
  let reqSeq = 1;

  window.__folioNativeCallback = function (reqId, status, body, err) {
    const task = pending.get(reqId);
    if (!task) return;
    pending.delete(reqId);
    if (err) {
      task.reject(new Error(err));
    } else {
      task.resolve({ status, body });
    }
  };

  function getItem(key, fallback) {
    try {
      const raw = bridge ? bridge.getStore(key) : localStorage.getItem("folio_" + key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  function setItem(key, value) {
    const str = JSON.stringify(value);
    try {
      if (bridge) bridge.setStore(key, str);
      else localStorage.setItem("folio_" + key, str);
    } catch (_) {}
  }

  function toast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add("hidden"), 2200);
  }

  function httpRequest(method, url, headers, body) {
    if (bridge && bridge.httpRequest) {
      return new Promise((resolve, reject) => {
        const reqId = "r_" + reqSeq++;
        pending.set(reqId, { resolve, reject });
        bridge.httpRequest(reqId, method || "GET", url, headers ? JSON.stringify(headers) : "", body || "");
      });
    }
    return fetch(url, { method: method || "GET", headers: headers || {}, body: body || undefined })
      .then(async (r) => ({ status: r.status, body: await r.text() }));
  }

  function downloadBook(url, bookId, headers) {
    if (bridge && bridge.downloadBook) {
      return new Promise((resolve, reject) => {
        const reqId = "d_" + reqSeq++;
        pending.set(reqId, { resolve, reject });
        bridge.downloadBook(reqId, url, bookId, headers ? JSON.stringify(headers) : "");
      }).then((res) => JSON.parse(res.body));
    }
    return Promise.reject(new Error("当前环境不支持直接下载到本地书库"));
  }

  function setThemeColors(bgHex, navHex, lightIcons) {
    if (bridge && bridge.setThemeColors) {
      bridge.setThemeColors(bgHex, navHex, !!lightIcons);
    }
  }

  function setImmersive(enabled) {
    if (bridge && bridge.setImmersive) {
      bridge.setImmersive(!!enabled);
    }
  }

  function setWebInputFocused(focused) {
    if (bridge && bridge.setWebInputFocused) {
      bridge.setWebInputFocused(!!focused);
    }
  }

  function setVolumePaging(enabled) {
    if (bridge && bridge.setVolumePaging) {
      bridge.setVolumePaging(!!enabled);
    }
  }

  function openExternalUrl(url) {
    if (bridge && bridge.openExternalUrl) {
      bridge.openExternalUrl(url);
    } else {
      window.open(url, "_blank");
    }
  }

  function shareText(text) {
    if (bridge && bridge.shareText) {
      bridge.shareText(text);
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(() => toast("已复制到剪贴板"));
    }
  }

  function pickEpub(targetBookId) {
    if (bridge) {
      if (targetBookId && bridge.pickEpubForBook) {
        bridge.pickEpubForBook(String(targetBookId));
        return true;
      }
      if (bridge.pickEpub) {
        bridge.pickEpub();
        return true;
      }
    }
    return false;
  }

  function openWebBookBrowser(url, targetBookId, title) {
    if (bridge && bridge.openWebBookBrowser) {
      bridge.openWebBookBrowser(String(url || ""), String(targetBookId || ""), String(title || ""));
      return true;
    }
    if (url) {
      window.open(url, "_blank");
      return true;
    }
    return false;
  }

  function deleteLocalBook(id) {
    if (bridge && bridge.deleteBook) {
      return bridge.deleteBook(id);
    }
    return true;
  }

  function listLocalBooks() {
    if (bridge && bridge.listLocalBooks) {
      try {
        const arr = JSON.parse(bridge.listLocalBooks() || "[]");
        return Array.isArray(arr) ? arr : [];
      } catch (_) {
        return [];
      }
    }
    return [];
  }

  function baiduUploadText(accessToken, remotePath, textContent) {
    if (bridge && bridge.baiduUploadText) {
      return new Promise((resolve, reject) => {
        const reqId = "but_" + reqSeq++;
        pending.set(reqId, { resolve, reject });
        bridge.baiduUploadText(reqId, String(accessToken || ""), String(remotePath || ""), String(textContent || ""));
      }).then((res) => JSON.parse(res.body));
    }
    return Promise.reject(new Error("当前环境不支持原生百度网盘上传"));
  }

  function baiduUploadBook(accessToken, bookId, remotePath) {
    if (bridge && bridge.baiduUploadBook) {
      return new Promise((resolve, reject) => {
        const reqId = "bub_" + reqSeq++;
        pending.set(reqId, { resolve, reject });
        bridge.baiduUploadBook(reqId, String(accessToken || ""), String(bookId || ""), String(remotePath || ""));
      }).then((res) => JSON.parse(res.body));
    }
    return Promise.reject(new Error("当前环境不支持原生百度网盘书籍上传"));
  }

  function baiduDownloadBook(accessToken, remotePath, bookId) {
    if (bridge && bridge.baiduDownloadBook) {
      return new Promise((resolve, reject) => {
        const reqId = "bdb_" + reqSeq++;
        pending.set(reqId, { resolve, reject });
        bridge.baiduDownloadBook(reqId, String(accessToken || ""), String(remotePath || ""), String(bookId || ""));
      }).then((res) => JSON.parse(res.body));
    }
    return Promise.reject(new Error("当前环境不支持原生百度网盘书籍下载"));
  }

  const COVER_PALETTES = [
    "linear-gradient(155deg, #274060, #1b2845)",
    "linear-gradient(155deg, #5c3d2e, #2d2424)",
    "linear-gradient(155deg, #2d5a43, #193627)",
    "linear-gradient(155deg, #4f3b5b, #281c2d)",
    "linear-gradient(155deg, #7f4f24, #432818)",
    "linear-gradient(155deg, #2b4f60, #152b36)",
  ];

  function coverGradient(seed) {
    let h = 0;
    const s = String(seed || "folio");
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return COVER_PALETTES[h % COVER_PALETTES.length];
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function openZlibWebLogin(domain) {
    if (bridge && bridge.openZlibWebLogin) {
      bridge.openZlibWebLogin(domain || "");
      return true;
    }
    return false;
  }

  function probeZlibDomain(domain) {
    if (bridge && bridge.probeZlibDomain) {
      return new Promise((resolve, reject) => {
        const reqId = "zp_" + reqSeq++;
        pending.set(reqId, { resolve, reject });
        bridge.probeZlibDomain(reqId, String(domain || ""));
      }).then((res) => JSON.parse(res.body));
    }
    return Promise.reject(new Error("当前环境不支持原生域名探测"));
  }

  function bgWebEval(url, jsScript, timeoutMs) {
    if (bridge && bridge.bgWebEval) {
      return new Promise((resolve, reject) => {
        const reqId = "bw_" + reqSeq++;
        pending.set(reqId, { resolve, reject });
        bridge.bgWebEval(reqId, url, jsScript, timeoutMs || 14000);
      }).then((res) => res.body);
    }
    return Promise.reject(new Error("当前环境不支持后台浏览器检索"));
  }

  function bgWebDownloadBook(pageUrl, dlUrl, bookId) {
    if (bridge && bridge.bgWebDownloadBook) {
      return new Promise((resolve, reject) => {
        const reqId = "bd_" + reqSeq++;
        pending.set(reqId, { resolve, reject });
        bridge.bgWebDownloadBook(reqId, pageUrl || "", dlUrl, bookId);
      }).then((res) => JSON.parse(res.body));
    }
    return Promise.reject(new Error("当前环境不支持后台浏览器下载"));
  }

  window.FolioStore = {
    isNative: !!bridge,
    getItem,
    setItem,
    toast,
    httpRequest,
    downloadBook,
    bgWebEval,
    bgWebDownloadBook,
    openZlibWebLogin,
    probeZlibDomain,
    openWebBookBrowser,
    setThemeColors,
    setImmersive,
    setWebInputFocused,
    setVolumePaging,
    openExternalUrl,
    shareText,
    pickEpub,
    deleteLocalBook,
    listLocalBooks,
    baiduUploadText,
    baiduUploadBook,
    baiduDownloadBook,
    coverGradient,
    escapeHtml,
    defaultSettings() {
      return {
        theme: "paper",
        fontSize: 19,
        fontFamily: "serif",
        lineHeight: 1.85,
        pageMode: "paged",
        indent: "2em",
        brightness: 100,
        volumePaging: true,
      };
    },
  };
})();
