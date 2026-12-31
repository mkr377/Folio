/* 百度网盘 OAuth 2.0 授权、书架/阅读数据双向同步、电子书云端备份与跨设备按需下载 */
(function () {
  const {
    getItem,
    setItem,
    httpRequest,
    openExternalUrl,
    baiduUploadText,
    baiduUploadBook,
    baiduDownloadBook,
    toast,
  } = window.FolioStore;

  const DEFAULT_APP_KEY = "oTAYRxBChhCdKggGyoniGGUoI1vZLx3n";
  const REDIRECT_URI = "oob";
  const SYNC_PATH_DEFAULT = "/apps/Folio/folio_sync.json";
  const PAN_HEADERS = { "User-Agent": "pan.baidu.com" };

  function getConfig() {
    const cfg = getItem("baidu_config", {
      appKey: DEFAULT_APP_KEY,
      accessToken: "",
      refreshToken: "",
      syncPath: SYNC_PATH_DEFAULT,
      lastSyncAt: 0,
      userName: "",
    });
    if (!cfg.appKey || !cfg.appKey.trim()) {
      cfg.appKey = DEFAULT_APP_KEY;
    }
    if (!cfg.syncPath || !cfg.syncPath.trim()) {
      cfg.syncPath = SYNC_PATH_DEFAULT;
    }
    return cfg;
  }

  function saveConfig(cfg) {
    setItem("baidu_config", cfg);
  }

  function isConnected() {
    const c = getConfig();
    return !!(c.accessToken && c.accessToken.trim());
  }

  function getBaseDir(cfg) {
    const c = cfg || getConfig();
    const p = (c.syncPath || SYNC_PATH_DEFAULT).trim();
    const idx = p.lastIndexOf("/");
    return idx > 0 ? p.slice(0, idx) : "/apps/Folio";
  }

  function getBooksDir(cfg) {
    return getBaseDir(cfg).replace(/\/+$/, "") + "/books";
  }

  function buildBookRemotePath(bookId, format, cfg) {
    const safeId = String(bookId || "").replace(/[^a-zA-Z0-9_-]/g, "");
    const ext = String(format || "epub").toLowerCase() === "mobi" ? "mobi" : "epub";
    return `${getBooksDir(cfg)}/${safeId}.${ext}`;
  }

  function startOAuth(appKey) {
    const key = (appKey || getConfig().appKey || "").trim();
    if (!key) {
      throw new Error("请先填写百度网盘开放平台的 AppKey");
    }
    const cfg = getConfig();
    cfg.appKey = key;
    saveConfig(cfg);
    const authUrl =
      "https://openapi.baidu.com/oauth/2.0/authorize?response_type=token" +
      "&client_id=" + encodeURIComponent(key) +
      "&redirect_uri=" + encodeURIComponent(REDIRECT_URI) +
      "&scope=basic,netdisk&display=mobile";
    if (window.AndroidBridge && window.AndroidBridge.startBaiduOAuth) {
      window.AndroidBridge.startBaiduOAuth(authUrl);
    } else {
      openExternalUrl(authUrl);
    }
  }

  function extractToken(raw) {
    if (!raw) return "";
    const s = String(raw).trim();
    if (!s.includes("access_token=")) return s;
    const m = s.match(/access_token=([^&]+)/);
    return m ? decodeURIComponent(m[1]) : s;
  }

  function handleOAuthCallback(urlStr) {
    if (!urlStr) return false;
    const token = extractToken(urlStr);
    if (token && token !== urlStr.trim()) {
      const cfg = getConfig();
      cfg.accessToken = token;
      saveConfig(cfg);
      fetchUserInfo().catch(() => {});
      toast("百度网盘授权成功，正在自动同步…");
      window.dispatchEvent(new CustomEvent("folio:baidu-changed"));
      window.dispatchEvent(new CustomEvent("folio:baidu-authorized"));
      return true;
    }
    return false;
  }

  window.__folioOAuthCallback = handleOAuthCallback;

  async function fetchUserInfo() {
    const cfg = getConfig();
    if (!cfg.accessToken) return null;
    const url = "https://pan.baidu.com/rest/2.0/xpan/nas?method=uinfo&access_token=" + encodeURIComponent(cfg.accessToken);
    const res = await httpRequest("GET", url, PAN_HEADERS);
    if (res.status < 200 || res.status >= 300) return null;
    const data = JSON.parse(res.body);
    if (data.baidu_name || data.netdisk_name) {
      cfg.userName = data.baidu_name || data.netdisk_name;
      saveConfig(cfg);
      window.dispatchEvent(new CustomEvent("folio:baidu-changed"));
    }
    return data;
  }

  async function uploadBook(bookId, format) {
    const cfg = getConfig();
    if (!cfg.accessToken) throw new Error("尚未完成百度网盘授权");
    const remotePath = buildBookRemotePath(bookId, format, cfg);
    const res = await baiduUploadBook(cfg.accessToken, bookId, remotePath);
    return {
      cloudPath: (res && res.path) || remotePath,
      size: (res && res.size) || 0,
      format: (res && res.format) || format || "epub",
      fsId: (res && res.fs_id) || 0,
      rapid: !!(res && res.rapid),
    };
  }

  async function listRemoteBooks() {
    const cfg = getConfig();
    if (!cfg.accessToken) return null;
    const token = encodeURIComponent(cfg.accessToken);
    const booksDir = getBooksDir(cfg);
    try {
      const listUrl = `https://pan.baidu.com/rest/2.0/xpan/file?method=list&dir=${encodeURIComponent(booksDir)}&limit=1000&access_token=${token}`;
      const res = await httpRequest("GET", listUrl, PAN_HEADERS);
      if (res.status !== 200 || !res.body) return null;
      const json = JSON.parse(res.body);
      if (json.errno === -6 || json.errno === 110 || json.errno === 111) {
        throw new Error("百度网盘授权已失效，请重新授权");
      }
      if (json.errno === -9) return new Map(); // 目录尚未创建
      if (json.errno !== 0) return null;
      const map = new Map();
      (json.list || []).forEach((item) => {
        if (!item || item.isdir) return;
        const fn = String(item.server_filename || "");
        const m = fn.match(/^(.+)\.(epub|mobi)$/i);
        if (m) {
          map.set(m[1], {
            path: item.path || `${booksDir}/${fn}`,
            format: m[2].toLowerCase(),
            size: Number(item.size || 0),
          });
        }
      });
      return map;
    } catch (e) {
      if (e && /授权已失效/.test(e.message || "")) throw e;
      return null;
    }
  }

  async function downloadBook(cloudPath, bookId) {
    const cfg = getConfig();
    if (!cfg.accessToken) throw new Error("尚未完成百度网盘授权");
    if (!cloudPath) throw new Error("缺少云端书籍路径");
    return baiduDownloadBook(cfg.accessToken, cloudPath, bookId);
  }

  // 拉取云端快照 -> 双向合并（书架/进度/书签/划线）-> 写回云端 folio_sync.json
  async function syncNow(localSnapshot) {
    const cfg = getConfig();
    if (!cfg.accessToken) {
      throw new Error("尚未完成百度网盘授权");
    }
    const token = encodeURIComponent(cfg.accessToken);
    const syncPath = (cfg.syncPath || SYNC_PATH_DEFAULT).trim();
    const dir = getBaseDir(cfg);
    const fileName = syncPath.slice(syncPath.lastIndexOf("/") + 1) || "folio_sync.json";

    // 1. 拉取云端已有同步文件
    let remoteData = null;
    try {
      const listUrl = `https://pan.baidu.com/rest/2.0/xpan/file?method=list&dir=${encodeURIComponent(dir)}&limit=500&access_token=${token}`;
      const listRes = await httpRequest("GET", listUrl, PAN_HEADERS);
      if (listRes.status === 200) {
        const listJson = JSON.parse(listRes.body);
        if (listJson.errno === -6 || listJson.errno === 110 || listJson.errno === 111) {
          throw new Error("百度网盘授权已失效，请重新授权");
        }
        const found = (listJson.list || []).find((f) => f.server_filename === fileName);
        if (found) {
          const metaUrl = `https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas&fsids=${encodeURIComponent("[" + found.fs_id + "]")}&dlink=1&access_token=${token}`;
          const metaRes = await httpRequest("GET", metaUrl, PAN_HEADERS);
          const metaJson = JSON.parse(metaRes.body);
          const dlink = metaJson.list && metaJson.list[0] && metaJson.list[0].dlink;
          if (dlink) {
            const dlRes = await httpRequest("GET", dlink + "&access_token=" + token, PAN_HEADERS);
            if (dlRes.status === 200 && dlRes.body) {
              remoteData = JSON.parse(dlRes.body);
            }
          }
        }
      }
    } catch (e) {
      if (e && /授权已失效/.test(e.message || "")) throw e;
      // 首次同步目录尚不存在时忽略
    }

    // 2. 合并本地与云端书架元数据、进度、书签、划线
    const merged = mergeSnapshots(localSnapshot, remoteData);

    // 3. 真正上传写回百度网盘 folio_sync.json
    let uploaded = false;
    if (typeof baiduUploadText === "function") {
      await baiduUploadText(cfg.accessToken, syncPath, JSON.stringify(merged));
      uploaded = true;
    }

    cfg.lastSyncAt = Date.now();
    saveConfig(cfg);
    return { merged, hadRemote: !!remoteData, uploaded, syncPath };
  }

  function mergeBooks(localBooks = [], remoteBooks = [], deletedMap = {}) {
    const byId = new Map();
    const put = (b) => {
      if (!b || !b.id || b.isSample) return;
      const delAt = deletedMap[b.id] || 0;
      const bookTs = Math.max(b.updatedAt || 0, b.lastReadAt || 0, b.addedAt || 0);
      if (delAt && delAt > bookTs) return;

      const prev = byId.get(b.id);
      if (!prev) {
        byId.set(b.id, Object.assign({}, b));
        return;
      }
      const prevTs = Math.max(prev.updatedAt || 0, prev.lastReadAt || 0, prev.addedAt || 0);
      const newer = bookTs >= prevTs ? b : prev;
      const older = bookTs >= prevTs ? prev : b;
      byId.set(b.id, {
        id: newer.id,
        doubanId: newer.doubanId || older.doubanId || "",
        title: newer.title || older.title || "未命名",
        author: (newer.author && newer.author !== "佚名" ? newer.author : older.author) || "佚名",
        cover: newer.cover || older.cover || "",
        format: newer.format || older.format || "epub",
        cloudPath: newer.cloudPath || older.cloudPath || "",
        cloudSynced: !!(newer.cloudSynced || older.cloudSynced || newer.cloudPath || older.cloudPath),
        fileSize: newer.fileSize || older.fileSize || 0,
        source: newer.source || older.source || "",
        progress: Math.max(Number(newer.progress || 0), Number(older.progress || 0)),
        addedAt: Math.min(newer.addedAt || Date.now(), older.addedAt || Date.now()),
        lastReadAt: Math.max(newer.lastReadAt || 0, older.lastReadAt || 0),
        updatedAt: Math.max(bookTs, prevTs),
      });
    };
    (remoteBooks || []).forEach(put);
    (localBooks || []).forEach(put);
    return Array.from(byId.values());
  }

  function mergeSnapshots(local, remote) {
    const baseLocal = local || {};
    if (!remote) {
      return Object.assign({}, baseLocal, { updatedAt: Date.now() });
    }
    const deletedBooks = Object.assign({}, remote.deletedBooks || {}, baseLocal.deletedBooks || {});
    Object.keys(remote.deletedBooks || {}).forEach((id) => {
      deletedBooks[id] = Math.max(remote.deletedBooks[id] || 0, (baseLocal.deletedBooks && baseLocal.deletedBooks[id]) || 0);
    });

    const progress = Object.assign({}, remote.progress || {}, baseLocal.progress || {});
    Object.keys(remote.progress || {}).forEach((id) => {
      const r = remote.progress[id];
      const l = baseLocal.progress && baseLocal.progress[id];
      if (!l || (r.updatedAt || 0) > (l.updatedAt || 0)) {
        progress[id] = r;
      }
    });

    const mergeById = (a = [], b = []) => {
      const map = new Map();
      [...b, ...a].forEach((item) => {
        if (item && item.id) map.set(item.id, item);
      });
      return Array.from(map.values());
    };

    const books = mergeBooks(baseLocal.books || [], remote.books || [], deletedBooks);
    // 用最新合并后的进度反哺每本书的 progress 展示字段
    books.forEach((b) => {
      if (progress[b.id] && typeof progress[b.id].overall === "number") {
        b.progress = progress[b.id].overall;
      }
    });

    return {
      books,
      deletedBooks,
      progress,
      bookmarks: mergeById(baseLocal.bookmarks, remote.bookmarks),
      highlights: mergeById(baseLocal.highlights, remote.highlights),
      readMinutes: Math.max(baseLocal.readMinutes || 0, remote.readMinutes || 0),
      updatedAt: Date.now(),
    };
  }

  function disconnect() {
    const cfg = getConfig();
    cfg.accessToken = "";
    cfg.refreshToken = "";
    cfg.userName = "";
    saveConfig(cfg);
    window.dispatchEvent(new CustomEvent("folio:baidu-changed"));
  }

  window.FolioBaidu = {
    REDIRECT_URI,
    getConfig,
    saveConfig,
    isConnected,
    getBaseDir,
    getBooksDir,
    buildBookRemotePath,
    startOAuth,
    extractToken,
    handleOAuthCallback,
    fetchUserInfo,
    listRemoteBooks,
    uploadBook,
    downloadBook,
    syncNow,
    disconnect,
  };
})();
