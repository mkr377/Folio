/* Folio 主应用控制器（书架 / 发现 / 我 三栏架构，无独立网盘页） */
(function () {
  const {
    getItem,
    setItem,
    toast,
    coverGradient,
    escapeHtml,
    pickEpub,
    deleteLocalBook,
    listLocalBooks,
    downloadBook,
    openExternalUrl,
    openWebBookBrowser,
    shareText,
    setVolumePaging,
  } = window.FolioStore;

  const $ = (id) => document.getElementById(id);
  const THEME_LABELS = { light: "纯白", paper: "羊皮纸", green: "护眼绿", dark: "深邃夜" };

  const DOUBAN_BOARDS = [
    { key: "bestseller", label: "热门畅销" },
    { key: "top250", label: "豆瓣 Top 250" },
    { key: "fiction", label: "高分虚构" },
    { key: "nonfiction", label: "高分非虚构" },
  ];

  let currentSourceId = "douban_zh";
  let currentDoubanBoard = "bestseller";
  let discoverInitialized = false;
  const downloadingCloudIds = new Set();
  const downloadingDiscoverIds = new Set();

  function isLegacySampleBook(b) {
    return !!(b && (b.isSample || b.id === "sample_renjian"));
  }

  function getBooks() {
    let books = getItem("books", null);
    if (!books || !Array.isArray(books)) {
      books = [];
      setItem("books", books);
      return books;
    }
    if (books.some(isLegacySampleBook)) {
      books = books.filter((b) => !isLegacySampleBook(b));
      setItem("books", books);
    }
    return books;
  }

  function saveBooks(books) {
    setItem("books", books);
  }

  function getOpdsSources() {
    return window.FolioSources.getSources();
  }

  function saveCustomOpds(list) {
    setItem("opds_sources", list);
  }

  function resolveCoverSrc(url) {
    const raw = String(url || "").trim();
    if (!raw) return "";
    if (window.FolioStore && window.FolioStore.isNative && /^https?:\/\//i.test(raw)) {
      const origin = location.origin && location.origin !== "null" ? location.origin : "https://folio.local";
      return origin + "/cover?url=" + encodeURIComponent(raw);
    }
    return raw;
  }

  function renderCoverHtml(book, cls) {
    if (book.cover) {
      const bg = coverGradient(book.id || book.title);
      const src = resolveCoverSrc(book.cover);
      return `<img src="${escapeHtml(src)}" alt="" draggable="false" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" /><div class="gen-cover" style="background:${bg};display:none;">
      <div class="gen-cover-title">${escapeHtml(book.title)}</div>
      <div class="gen-cover-author">${escapeHtml(book.author || "佚名")}</div>
    </div>`;
    }
    const bg = coverGradient(book.id || book.title);
    return `<div class="gen-cover" style="background:${bg}">
      <div class="gen-cover-title">${escapeHtml(book.title)}</div>
      <div class="gen-cover-author">${escapeHtml(book.author || "佚名")}</div>
    </div>`;
  }

  function getDeletedBooks() {
    const m = getItem("deleted_books", {});
    return m && typeof m === "object" ? m : {};
  }

  function markBookDeleted(id) {
    if (!id) return;
    const m = getDeletedBooks();
    m[id] = Date.now();
    setItem("deleted_books", m);
  }

  function clearBookDeleted(id) {
    if (!id) return;
    const m = getDeletedBooks();
    if (m[id]) {
      delete m[id];
      setItem("deleted_books", m);
    }
  }

  function safeBookId(id) {
    return String(id || "").replace(/[^a-zA-Z0-9_-]/g, "");
  }

  function reconcileShelfWithLocalFiles(inputBooks) {
    const list = Array.isArray(inputBooks) ? inputBooks.slice() : getBooks();
    if (!window.FolioStore.isNative) return list;
    const locals = listLocalBooks();
    const localMap = new Map();
    locals.forEach((f) => {
      if (f && f.id) {
        localMap.set(f.id, f);
        const sid = safeBookId(f.id);
        if (sid) localMap.set(sid, f);
      }
    });
    let changed = false;
    const next = list.map((b) => {
      if (!b || isLegacySampleBook(b)) return b;
      if (b.status === "downloading" && downloadingDiscoverIds.has(b.id)) return b;
      if (b.status === "cloud_downloading" && downloadingCloudIds.has(b.id)) return b;
      const loc = localMap.get(b.id) || localMap.get(safeBookId(b.id));
      if (loc) {
        const fmt = loc.format || b.format || "epub";
        const hasCloud = !!b.cloudPath;
        if (b.url !== loc.url || b.status !== "ready" || b.format !== fmt || (hasCloud && !b.cloudSynced)) {
          changed = true;
          return Object.assign({}, b, {
            url: loc.url,
            format: fmt,
            fileSize: loc.size || b.fileSize || 0,
            cloudSynced: hasCloud ? true : !!b.cloudSynced,
            status: "ready",
            errorMsg: "",
          });
        }
        return b;
      }
      if (b.cloudPath) {
        if (b.status !== "cloud" || b.url || !b.cloudSynced) {
          changed = true;
          return Object.assign({}, b, { url: "", status: "cloud", cloudSynced: true, errorMsg: "" });
        }
        return b;
      }
      return b;
    });
    if (changed && !inputBooks) saveBooks(next);
    return next;
  }

  function isShelfVisible(b) {
    return !!(
      b &&
      !isLegacySampleBook(b) &&
      (b.status === "cloud" ||
        b.status === "cloud_downloading" ||
        (b.url && b.status !== "failed" && b.status !== "downloading"))
    );
  }

  function renderShelf() {
    const q = ($("shelf-search").value || "").trim().toLowerCase();
    const allBooks = getBooks()
      .filter(isShelfVisible)
      .sort((a, b) => (b.lastReadAt || b.addedAt || 0) - (a.lastReadAt || a.addedAt || 0));
    const filtered = q
      ? allBooks.filter(
          (b) =>
            (b.title || "").toLowerCase().includes(q) ||
            (b.author || "").toLowerCase().includes(q)
        )
      : allBooks;

    $("shelf-count").textContent = allBooks.length ? `${allBooks.length} 本` : "";

    const grid = $("shelf-grid");
    const empty = $("shelf-empty");
    if (!filtered.length) {
      grid.innerHTML = "";
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");
    grid.innerHTML = filtered
      .map((b) => {
        const isCloud = b.status === "cloud";
        const isCloudDl = b.status === "cloud_downloading";
        const cloudBadge = isCloudDl
          ? `<span class="cover-cloud-badge downloading" data-dl-badge="${escapeHtml(b.id)}">下载中</span>`
          : isCloud
          ? `<span class="cover-cloud-badge" data-dl-badge="${escapeHtml(b.id)}">云端</span>`
          : "";
        return `
      <div class="book-card ${isCloud ? "is-cloud" : ""}" data-bid="${escapeHtml(b.id)}">
        <div class="book-cover">
          ${renderCoverHtml(b)}
          ${cloudBadge}
          ${b.progress > 0 ? `<span class="cover-badge">${b.progress}%</span>` : ""}
        </div>
        <div class="book-title">${escapeHtml(b.title)}</div>
        <div class="book-author">${escapeHtml(b.author || "佚名")}</div>
      </div>`;
      })
      .join("");

    grid.querySelectorAll(".book-card").forEach((card) => {
      const id = card.dataset.bid;
      const meta = allBooks.find((x) => x.id === id);
      if (!meta) return;
      let pressTimer = null;
      let longPressed = false;
      let startX = 0;
      let startY = 0;
      const cancelPress = () => {
        if (pressTimer) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
      };
      card.addEventListener("touchstart", (e) => {
        if (e.touches && e.touches.length > 1) {
          cancelPress();
          return;
        }
        longPressed = false;
        const t = e.touches && e.touches[0];
        startX = t ? t.clientX : 0;
        startY = t ? t.clientY : 0;
        cancelPress();
        pressTimer = setTimeout(() => {
          pressTimer = null;
          longPressed = true;
          try {
            const sel = window.getSelection && window.getSelection();
            if (sel && sel.removeAllRanges) sel.removeAllRanges();
          } catch {}
          openBookActionModal(meta);
        }, 430);
      }, { passive: true });
      card.addEventListener("touchmove", (e) => {
        if (!pressTimer) return;
        const t = e.touches && e.touches[0];
        if (!t) return;
        if (Math.hypot(t.clientX - startX, t.clientY - startY) > 10) {
          cancelPress();
        }
      }, { passive: true });
      card.addEventListener("touchend", () => {
        cancelPress();
        if (longPressed) {
          setTimeout(() => {
            longPressed = false;
          }, 350);
        }
      }, { passive: true });
      card.addEventListener("touchcancel", () => {
        cancelPress();
        longPressed = false;
      }, { passive: true });
      card.addEventListener("dragstart", (e) => e.preventDefault());
      card.addEventListener("selectstart", (e) => e.preventDefault());
      card.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (!longPressed) openBookActionModal(meta);
      });
      card.addEventListener("click", (e) => {
        if (longPressed) {
          e.preventDefault();
          return;
        }
        const latest = getBooks().find((x) => x.id === meta.id) || meta;
        if (latest.status === "downloading" || downloadingDiscoverIds.has(latest.id)) {
          toast("正在后台无感下载，请稍候…");
          return;
        }
        if (latest.status === "cloud_downloading" || downloadingCloudIds.has(latest.id)) {
          toast("正在从百度网盘下载，请稍候…");
          return;
        }
        if (latest.status === "cloud" || (!latest.isSample && !latest.url && latest.cloudPath)) {
          downloadCloudBookAndOpen(latest);
          return;
        }
        if (latest.status === "failed" && !latest.url) {
          openFailedBookModal(latest);
          return;
        }
        window.FolioReader.openBook(latest);
      });
    });
  }

  async function downloadCloudBookAndOpen(meta, openOpts) {
    if (!meta || !meta.cloudPath) {
      toast("该书籍缺少网盘路径，请重新同步或重新下载");
      return;
    }
    if (!window.FolioBaidu.isConnected()) {
      toast("请先授权百度网盘以下载云端书籍");
      openBaiduModal();
      return;
    }
    const bookId = meta.id;
    if (downloadingCloudIds.has(bookId)) {
      toast(`《${meta.title}》正在从百度网盘下载中，请稍候…`);
      return;
    }
    downloadingCloudIds.add(bookId);
    saveBooks(
      getBooks().map((b) =>
        b.id === bookId ? Object.assign({}, b, { status: "cloud_downloading", errorMsg: "" }) : b
      )
    );
    renderShelf();
    toast(`正在从百度网盘下载《${meta.title}》…`);

    try {
      const res = await window.FolioBaidu.downloadBook(meta.cloudPath, bookId);
      const nextBooks = getBooks().map((b) =>
        b.id === bookId
          ? Object.assign({}, b, {
              url: res.url,
              format: res.format || b.format || "epub",
              fileSize: res.size || b.fileSize || 0,
              cloudPath: b.cloudPath || meta.cloudPath || "",
              cloudSynced: true,
              status: "ready",
              errorMsg: "",
              lastReadAt: Date.now(),
            })
          : b
      );
      saveBooks(nextBooks);
      renderShelf();
      renderMe();
      const updated = nextBooks.find((b) => b.id === bookId);
      toast(`《${meta.title}》已从网盘下载完成`);
      if (updated) window.FolioReader.openBook(updated, openOpts);
    } catch (e) {
      saveBooks(
        getBooks().map((b) =>
          b.id === bookId ? Object.assign({}, b, { status: "cloud", errorMsg: (e && e.message) || "" }) : b
        )
      );
      renderShelf();
      toast("网盘下载失败：" + ((e && e.message) || e));
    } finally {
      downloadingCloudIds.delete(bookId);
    }
  }

  function openFailedBookModal(meta) {
    const zlibLogged = window.FolioSources.isZlibLoggedIn();
    const zlibSearchUrl = window.FolioSources.buildZlibSearchUrl(meta.title);
    openModal(
      meta.title,
      `<div class="modal-tip">后台直下未命中本地 EPUB/MOBI。<br/>${escapeHtml(meta.errorMsg || "可直接在下方用内置网页下载，或导入已下载的本地 EPUB / MOBI。")}${
        !zlibLogged ? "<br/><br/>提示：当代中文新书通常仅 Z-Library 有资源，当前尚未在 App 内登录 Z-Library。" : ""
      }</div>
       <div class="btn-row">
         <button id="fb-web" class="btn-block primary">内置网页下载（自动入架）</button>
       </div>
       <div class="btn-row">
         <button id="fb-local" class="btn-block">导入本地 EPUB/MOBI</button>
         <button id="fb-retry" class="btn-block">重新匹配直下</button>
       </div>
       ${
         !zlibLogged
           ? `<div class="btn-row"><button id="fb-zlib" class="btn-block">登录 Z-Library 账号</button></div>`
           : ""
       }
       <div class="btn-row">
         <button id="fb-del" class="btn-block danger">移出书架</button>
       </div>`
    );
    $("fb-web").onclick = () => {
      closeModal();
      openWebBookBrowser(zlibSearchUrl, meta.id, meta.title);
    };
    $("fb-local").onclick = () => {
      closeModal();
      if (!pickEpub(meta.id)) toast("请在 App 中选择本地 EPUB / MOBI 文件");
    };
    $("fb-retry").onclick = () => {
      closeModal();
      silentAddAndDownload(meta);
    };
    const zlibBtn = $("fb-zlib");
    if (zlibBtn) {
      zlibBtn.onclick = () => {
        closeModal();
        openZlibConfigModal();
      };
    }
    $("fb-del").onclick = () => {
      if (!meta.isSample) {
        deleteLocalBook(meta.id);
        markBookDeleted(meta.id);
      }
      saveBooks(getBooks().filter((x) => x.id !== meta.id));
      closeModal();
      renderShelf();
      renderMe();
      toast("已移出书架");
    };
  }

  function openBookActionModal(meta) {
    reconcileShelfWithLocalFiles();
    const latest = getBooks().find((x) => x.id === meta.id) || meta;
    const diskMatch =
      !latest.isSample && window.FolioStore.isNative
        ? listLocalBooks().find(
            (f) => f && (f.id === latest.id || safeBookId(f.id) === safeBookId(latest.id))
          )
        : null;
    const isDownloadingNow = downloadingCloudIds.has(latest.id) || downloadingDiscoverIds.has(latest.id);
    const hasLocalFile = !latest.isSample && (!!latest.url || !!diskMatch);
    const hasCloudBackup = !latest.isSample && !!latest.cloudPath;
    const isCloud = !hasLocalFile && hasCloudBackup;
    const fmtLabel = (latest.format || (String(latest.url || (diskMatch && diskMatch.url) || "").endsWith(".mobi") ? "mobi" : "epub")).toUpperCase();
    const cloudLabel = isDownloadingNow
      ? "正在下载中（请勿重复触发）"
      : latest.isSample
      ? "内置示例书"
      : isCloud
      ? "仅在百度网盘（点击下载到本地）"
      : hasCloudBackup
      ? "已备份到百度网盘（本机已下载）"
      : "仅存本机（尚未备份到网盘）";
    const baiduConnected = window.FolioBaidu.isConnected();
    const canManualBackup = hasLocalFile && baiduConnected && !hasCloudBackup && !isDownloadingNow;
    const canClearCache = hasLocalFile && hasCloudBackup && !isDownloadingNow;
    const canBackupAndClear = hasLocalFile && !hasCloudBackup && baiduConnected && !isDownloadingNow;

    const clearLocalAndKeepShell = (cloudPathOverride) => {
      deleteLocalBook(latest.id);
      saveBooks(
        getBooks().map((x) =>
          x.id === latest.id
            ? Object.assign({}, x, {
                url: "",
                status: "cloud",
                cloudPath: cloudPathOverride || x.cloudPath || latest.cloudPath || "",
                cloudSynced: true,
              })
            : x
        )
      );
      renderShelf();
      renderMe();
      toast("已清理本地文件，保留云端空壳");
    };

    openModal(
      latest.title,
      `<div class="modal-tip">作者：${escapeHtml(latest.author || "佚名")}<br/>格式：${fmtLabel} · 进度：${latest.progress || 0}%<br/>云端状态：${cloudLabel}</div>
       <div class="btn-row">
         <button id="bm-read" class="btn-block primary">${isDownloadingNow ? "正在下载中…" : isCloud ? "从网盘下载并阅读" : "打开阅读"}</button>
         <button id="bm-del" class="btn-block danger">移出书架</button>
       </div>
       ${canManualBackup ? `<div class="btn-row"><button id="bm-backup" class="btn-block">备份到百度网盘</button></div>` : ""}
       ${canClearCache ? `<div class="btn-row"><button id="bm-clear-cache" class="btn-block">清理本地文件（保留云端空壳）</button></div>` : ""}
       ${canBackupAndClear ? `<div class="btn-row"><button id="bm-backup-clear" class="btn-block">备份并清理本地文件</button></div>` : ""}`
    );
    $("bm-read").onclick = () => {
      closeModal();
      if (isDownloadingNow) {
        toast("正在下载中，请稍候…");
        return;
      }
      if (isCloud) downloadCloudBookAndOpen(latest);
      else window.FolioReader.openBook(latest);
    };
    const backupBtn = $("bm-backup");
    if (backupBtn) {
      backupBtn.onclick = () => {
        closeModal();
        backupBookToBaiduAsync(latest.id, { silent: false });
      };
    }
    const clearBtn = $("bm-clear-cache");
    if (clearBtn) {
      clearBtn.onclick = () => {
        closeModal();
        clearLocalAndKeepShell();
      };
    }
    const backupClearBtn = $("bm-backup-clear");
    if (backupClearBtn) {
      backupClearBtn.onclick = async () => {
        closeModal();
        const ok = await backupBookToBaiduAsync(latest.id, { silent: false });
        if (!ok) return;
        const refreshed = getBooks().find((x) => x.id === latest.id);
        if (refreshed && refreshed.cloudPath) {
          clearLocalAndKeepShell(refreshed.cloudPath);
        }
      };
    }
    $("bm-del").onclick = () => {
      if (!latest.isSample) {
        deleteLocalBook(latest.id);
        markBookDeleted(latest.id);
      }
      saveBooks(getBooks().filter((x) => x.id !== latest.id));
      closeModal();
      renderShelf();
      renderMe();
      toast("已移出书架");
      if (!latest.isSample && window.FolioBaidu.isConnected()) queueCloudSnapshotSync();
    };
  }

  function updateBookLastRead(bookId, overall) {
    const books = getBooks();
    const b = books.find((x) => x.id === bookId);
    if (!b) return;
    b.progress = overall;
    b.lastReadAt = Date.now();
    saveBooks(books);
  }

  /* ===================== 发现页 ===================== */
  function isDownloadable(item) {
    return !!(item && (item.epubUrl || item.zlib || item.libgen || item.iaId || item.isDouban));
  }

  function findShelfBook(item) {
    if (!item) return null;
    const books = getBooks();
    const norm = (s) => String(s || "").replace(/\s+/g, "").toLowerCase();
    return (
      books.find(
        (b) =>
          (item.doubanId && b.doubanId && b.doubanId === item.doubanId) ||
          (b.id && item.id && b.id === item.id) ||
          (norm(b.title) && norm(b.title) === norm(item.title))
      ) || null
    );
  }

  async function silentAddAndDownload(item, onStateChange) {
    const existing = findShelfBook(item);
    if (existing && (existing.status === "downloading" || downloadingDiscoverIds.has(existing.id))) {
      toast("正在后台下载中，请稍候…");
      return;
    }
    if (existing && existing.url && existing.status !== "failed") {
      toast("《" + item.title + "》已在书架中");
      if (onStateChange) onStateChange("ready", existing);
      return;
    }

    const bookId = existing ? existing.id : "dbdl_" + Date.now() + "_" + Math.floor(Math.random() * 1000);
    if (downloadingDiscoverIds.has(bookId)) {
      toast("正在后台下载中，请稍候…");
      return;
    }
    downloadingDiscoverIds.add(bookId);
    const books = getBooks();
    const entry = {
      id: bookId,
      doubanId: item.doubanId || (existing && existing.doubanId) || "",
      title: item.title,
      author: item.author || "佚名",
      cover: item.cover || (existing && existing.cover) || "",
      rating: item.rating || (existing && existing.rating) || "",
      intro: item.intro || item.summary || (existing && existing.intro) || "",
      url: "",
      status: "downloading",
      errorMsg: "",
      addedAt: (existing && existing.addedAt) || Date.now(),
      lastReadAt: Date.now(),
      progress: (existing && existing.progress) || 0,
    };

    const nextBooks = existing
      ? books.map((b) => (b.id === existing.id ? entry : b))
      : [entry, ...books];
    saveBooks(nextBooks);
    renderShelf();
    renderMe();
    if (onStateChange) onStateChange("downloading", entry);
    toast("已加入书架，正在后台无感下载…");

    try {
      let res;
      if (item.epubUrl || item.zlib || item.libgen || item.iaId) {
        let dlUrl = item.epubUrl;
        let dlHeaders;
        if (!dlUrl) {
          const resolved = await window.FolioSources.resolveDownload(item);
          dlUrl = resolved.url;
          dlHeaders = resolved.headers;
        }
        const dl = await downloadBook(dlUrl, bookId, dlHeaders);
        res = { id: dl.id, url: dl.url, source: item.source || "" };
      } else {
        res = await window.FolioSources.autoMatchAndDownload(item, downloadBook, bookId);
      }

      const curBooks = getBooks().map((b) =>
        b.id === bookId
          ? Object.assign({}, b, {
              url: res.url,
              format: res.format || (String(res.url || "").endsWith(".mobi") ? "mobi" : "epub"),
              fileSize: res.size || 0,
              status: "ready",
              errorMsg: "",
              source: res.source || b.source || "",
              updatedAt: Date.now(),
            })
          : b
      );
      clearBookDeleted(bookId);
      saveBooks(curBooks);
      renderShelf();
      renderMe();
      const updated = curBooks.find((b) => b.id === bookId);
      if (onStateChange) onStateChange("ready", updated);
      toast("《" + item.title + "》已下载到本地");
      backupBookToBaiduAsync(bookId, { silent: true });
    } catch (e) {
      const msg = (e && e.message) || String(e);
      const curBooks = getBooks().map((b) =>
        b.id === bookId ? Object.assign({}, b, { status: "failed", errorMsg: msg }) : b
      );
      saveBooks(curBooks);
      renderShelf();
      const updated = curBooks.find((b) => b.id === bookId);
      if (onStateChange) onStateChange("failed", updated);
      if (updated) {
        openFailedBookModal(updated);
      } else {
        toast("《" + item.title + "》后台直下未命中，请在书架选择内置网页下载");
      }
    } finally {
      downloadingDiscoverIds.delete(bookId);
    }
  }

  function openDiscoverDetailModal(item) {
    const renderBody = (detail) => {
      const d = Object.assign({}, item, detail || {});
      const shelfBook = findShelfBook(d);
      const state = shelfBook
        ? shelfBook.status === "downloading"
          ? "downloading"
          : shelfBook.url && shelfBook.status !== "failed"
          ? "ready"
          : "failed"
        : "none";

      const metaParts = [d.press, d.pubdate, d.pages ? d.pages + " 页" : ""].filter(Boolean);
      const introText = d.intro || d.summary || (detail ? "暂无内容简介" : "正在加载豆瓣详情介绍…");
      const btnText =
        state === "ready"
          ? "打开阅读"
          : state === "downloading"
          ? "后台下载中…"
          : state === "failed"
          ? "重新加入并下载"
          : "加入书架";

      return `
        <div class="book-detail-head">
          <div class="book-detail-cover">${renderCoverHtml(d)}</div>
          <div class="book-detail-meta">
            <div class="book-detail-title">${escapeHtml(d.title)}</div>
            <div class="book-detail-author">${escapeHtml(d.author || "佚名")}</div>
            ${
              d.rating
                ? `<div class="book-detail-rating">★ ${escapeHtml(d.rating)} 分${
                    d.ratingCount ? `（${d.ratingCount.toLocaleString()} 人评价）` : ""
                  }</div>`
                : ""
            }
            <div class="book-detail-sub">${escapeHtml(metaParts.join(" · ") || d.info || "")}</div>
          </div>
        </div>
        <div class="book-detail-intro-title">内容简介</div>
        <div class="book-detail-intro">${escapeHtml(introText)}</div>
        ${
          d.authorIntro
            ? `<div class="book-detail-intro-title">作者简介</div><div class="book-detail-intro">${escapeHtml(
                d.authorIntro
              )}</div>`
            : ""
        }
        <div class="btn-row" style="margin-top:16px;">
          <button id="dd-add-btn" class="btn-block primary" ${state === "downloading" ? "disabled" : ""}>${btnText}</button>
          <button id="dd-webdl-btn" class="btn-block" style="flex:0 0 auto;padding:0 14px;">网页找书</button>
          ${d.webUrl ? `<button id="dd-web-btn" class="btn-block" style="flex:0 0 auto;padding:0 14px;">豆瓣原页</button>` : ""}
        </div>
      `;
    };

    const bindDetailActions = (d) => {
      const addBtn = $("dd-add-btn");
      if (addBtn) {
        addBtn.onclick = () => {
          const cur = findShelfBook(d);
          if (cur && cur.url && cur.status !== "failed") {
            closeModal();
            window.FolioReader.openBook(cur);
            return;
          }
          if (cur && cur.status === "cloud" && cur.cloudPath) {
            closeModal();
            downloadCloudBookAndOpen(cur);
            return;
          }
          silentAddAndDownload(d, (st, updatedBook) => {
            const btn = $("dd-add-btn");
            if (!btn) return;
            if (st === "downloading") {
              btn.disabled = true;
              btn.textContent = "已加入 · 后台下载中";
            } else if (st === "ready") {
              btn.disabled = false;
              btn.textContent = "打开阅读";
            } else if (st === "failed") {
              btn.disabled = false;
              btn.textContent = "重新加入并下载";
            }
          });
        };
      }
      const webDlBtn = $("dd-webdl-btn");
      if (webDlBtn) {
        webDlBtn.onclick = () => {
          const cur = findShelfBook(d);
          const url = window.FolioSources.buildZlibSearchUrl(d.title);
          closeModal();
          openWebBookBrowser(url, cur ? cur.id : "", d.title);
        };
      }
      const webBtn = $("dd-web-btn");
      if (webBtn && d.webUrl) {
        webBtn.onclick = () => openExternalUrl(d.webUrl);
      }
    };

    openModal("书籍详情", renderBody(null), "detail-sheet");
    bindDetailActions(item);

    if (item.doubanId) {
      window.FolioSources
        .fetchDoubanDetail(item.doubanId)
        .then((detail) => {
          const merged = Object.assign({}, item, detail);
          if (!$("modal-sheet").classList.contains("hidden")) {
            $("modal-body").innerHTML = renderBody(detail);
            bindDetailActions(merged);
          }
        })
        .catch(() => {
          // 详情拉取失败保留列表摘要
        });
    }
  }

  function renderDoubanBoards() {
    const row = $("douban-boards");
    if (!row) return;
    const sources = getOpdsSources();
    const cur = sources.find((x) => x.id === currentSourceId);
    const q = ($("discover-search").value || "").trim();
    if (!cur || cur.type !== "douban" || q) {
      row.classList.add("hidden");
      return;
    }
    row.classList.remove("hidden");
    row.innerHTML = DOUBAN_BOARDS.map(
      (b) =>
        `<button class="subchip ${b.key === currentDoubanBoard ? "active" : ""}" data-board="${b.key}">${escapeHtml(
          b.label
        )}</button>`
    ).join("");
    row.querySelectorAll(".subchip").forEach((btn) =>
      btn.addEventListener("click", () => {
        currentDoubanBoard = btn.dataset.board;
        renderDoubanBoards();
        runDiscoverSearch();
      })
    );
  }

  function renderSourceChips() {
    const sources = getOpdsSources();
    if (!sources.some((s) => s.id === currentSourceId)) {
      currentSourceId = sources[0].id;
    }
    const chipsEl = $("source-chips");
    if (chipsEl) {
      chipsEl.innerHTML = sources
        .map(
          (s) =>
            `<button class="chip ${s.id === currentSourceId ? "active" : ""}" data-sid="${escapeHtml(s.id)}">${escapeHtml(s.name)}</button>`
        )
        .join("");
      chipsEl.querySelectorAll(".chip").forEach((c) =>
        c.addEventListener("click", () => {
          currentSourceId = c.dataset.sid;
          renderSourceChips();
          renderDoubanBoards();
          runDiscoverSearch();
        })
      );
    }
    renderDoubanBoards();
    const hintEl = $("discover-hint");
    if (hintEl) {
      const cur = sources.find((x) => x.id === currentSourceId);
      hintEl.textContent = cur ? cur.desc || cur.url : "";
    }
  }

  async function runDiscoverSearch() {
    discoverInitialized = true;
    const sources = getOpdsSources();
    const cur = sources.find((x) => x.id === currentSourceId);
    const q = ($("discover-search").value || "").trim();
    const container = $("discover-results");
    if (!cur) return;
    renderDoubanBoards();
    container.innerHTML = `<div class="drawer-empty">正在加载 ${escapeHtml(cur.name)}…</div>`;
    try {
      const reqSource = cur.type === "douban" ? Object.assign({}, cur, { boardKey: currentDoubanBoard }) : cur;
      const items = await window.FolioSources.search(reqSource, q);

      if (!items.length) {
        container.innerHTML = `<div class="drawer-empty">没有找到匹配的书籍</div>`;
        return;
      }
      container.innerHTML = items
        .map((item, i) => {
          const shelfBook = findShelfBook(item);
          const actionText = !isDownloadable(item)
            ? "查看"
            : shelfBook && shelfBook.status === "downloading"
            ? "下载中"
            : shelfBook && shelfBook.url && shelfBook.status !== "failed"
            ? "已入架"
            : "入架";
          return `
        <div class="discover-item" data-card-idx="${i}">
          <div class="disc-cover">${renderCoverHtml(item)}</div>
          <div class="disc-main">
            <div class="disc-title">${escapeHtml(item.title)}${
              item.rating ? `<span class="rating-pill">★ ${escapeHtml(item.rating)}</span>` : ""
            }</div>
            <div class="disc-author">${escapeHtml(item.author)}</div>
            <div class="disc-summary">${escapeHtml(item.summary || "")}</div>
          </div>
          <button class="disc-action" data-idx="${i}">${actionText}</button>
        </div>`;
        })
        .join("");

      container.querySelectorAll(".discover-item").forEach((card) =>
        card.addEventListener("click", (e) => {
          if (e.target.closest(".disc-action")) return;
          const item = items[parseInt(card.dataset.cardIdx, 10)];
          if (!item) return;
          openDiscoverDetailModal(item);
        })
      );

      container.querySelectorAll(".disc-action").forEach((btn) =>
        btn.addEventListener("click", async (e) => {
          e.stopPropagation();
          const item = items[parseInt(btn.dataset.idx, 10)];
          if (!item) return;
          if (!isDownloadable(item)) {
            if (item.webUrl) openExternalUrl(item.webUrl);
            else toast("该条目未提供 EPUB 下载链接");
            return;
          }
          if (item.isDouban) {
            silentAddAndDownload(item, (st) => {
              if (st === "downloading") {
                btn.disabled = true;
                btn.textContent = "下载中";
                startBtnProgress(btn, item.id || "douban_" + btn.dataset.idx);
              } else if (st === "ready") {
                stopBtnProgress(btn, true, "已入架");
              } else if (st === "failed") {
                stopBtnProgress(btn, false, "重试");
              }
            });
            return;
          }

          btn.disabled = true;
          btn.textContent = "下载中";
          const bookId = "dl_" + Date.now();
          btn.setAttribute("data-dl-btn", bookId);
          startBtnProgress(btn, bookId);
          try {
            let dlUrl = item.epubUrl;
            let dlHeaders;
            if (!dlUrl) {
              const resolved = await window.FolioSources.resolveDownload(item);
              dlUrl = resolved.url;
              dlHeaders = resolved.headers;
            }

            // LibGen 的 CDN 偶尔返回 503：重新获取下载链接后再试
            const attempts = item.libgen ? 3 : 1;
            let res = null;
            for (let attempt = 1; attempt <= attempts; attempt++) {
              try {
                if (attempt > 1) {
                  const fresh = await window.FolioSources.resolveDownload(item);
                  dlUrl = fresh.url;
                  dlHeaders = fresh.headers;
                }
                res = await downloadBook(dlUrl, bookId, dlHeaders);
                break;
              } catch (err) {
                if (attempt >= attempts) throw err;
              }
            }
            const books = getBooks();
            clearBookDeleted(res.id);
            books.unshift({
              id: res.id,
              title: item.title,
              author: item.author,
              cover: item.cover || "",
              url: res.url,
              format: res.format || (String(res.url || "").endsWith(".mobi") ? "mobi" : "epub"),
              fileSize: res.size || 0,
              status: "ready",
              addedAt: Date.now(),
              lastReadAt: Date.now(),
              updatedAt: Date.now(),
              progress: 0,
            });
            saveBooks(books);
            renderShelf();
            renderMe();
            stopBtnProgress(btn, true, "已入架");
            toast("已下载并加入书架");
            backupBookToBaiduAsync(res.id, { silent: true });
          } catch (err) {
            stopBtnProgress(btn, false, "入架");
            toast("下载失败：" + (err.message || err));
          }
        })
      );
    } catch (e) {
      const reason = window.FolioSources.explainError(e, cur);
      const isZlib = cur.type === "zlibrary";
      container.innerHTML = `<div class="drawer-empty" style="padding:36px 18px;">
        <div style="margin-bottom:14px;line-height:1.6;">${escapeHtml(reason)}</div>
        <div class="btn-row" style="max-width:300px;margin:0 auto;">
          <button id="disc-retry" class="btn-block primary" style="height:36px;">重试</button>
          <button id="disc-source-setup" class="btn-block" style="height:36px;">${isZlib ? "登录 Z-Library" : "书源库"}</button>
        </div>
        ${
          isZlib
            ? `<div class="btn-row" style="max-width:300px;margin:10px auto 0;">
                 <button id="disc-web-dl" class="btn-block" style="height:36px;">内置网页找书（下载自动入架）</button>
               </div>`
            : ""
        }
      </div>`;
      const rBtn = $("disc-retry");
      const sBtn = $("disc-source-setup");
      const wBtn = $("disc-web-dl");
      if (rBtn) rBtn.onclick = runDiscoverSearch;
      if (sBtn) sBtn.onclick = isZlib ? openZlibConfigModal : openSourceLibraryModal;
      if (wBtn) {
        wBtn.onclick = () => {
          const url = window.FolioSources.buildZlibSearchUrl(q);
          openWebBookBrowser(url, "", q || "Z-Library");
        };
      }
    }
  }

  function openAddOpdsModal() {
    openModal(
      "添加 OPDS 书库",
      `<div class="modal-tip">支持标准 OPDS 1.2 Atom Feed（如 Calibre-Web、Kavita 或公共开放图书馆）。</div>
       <label class="form-label">书库名称</label>
       <input id="opds-name" class="form-input" placeholder="例如：我的 Calibre 书库" />
       <label class="form-label">OPDS 地址</label>
       <input id="opds-url" class="form-input" placeholder="https://example.com/opds" />
       <div class="btn-row">
         <button id="opds-save" class="btn-block primary">添加书库</button>
       </div>`
    );
    $("opds-save").onclick = () => {
      const name = $("opds-name").value.trim();
      const url = $("opds-url").value.trim();
      if (!name || !/^https?:\/\//i.test(url)) {
        toast("请填写名称和正确的 http(s) 地址");
        return;
      }
      const list = getItem("opds_sources", []);
      const id = "opds_" + Date.now();
      list.push({ id, name, type: "opds", url, desc: url });
      saveCustomOpds(list);
      currentSourceId = id;
      closeModal();
      renderSourceChips();
      renderMe();
      toast("OPDS 书库已添加");
    };
  }

  function openManageOpdsModal() {
    const custom = getItem("opds_sources", []);
    const itemsHtml = custom.length
      ? custom
          .map(
            (s) => `<div class="discover-item" style="margin-bottom:8px;">
              <div class="disc-main">
                <div class="disc-title">${escapeHtml(s.name)}</div>
                <div class="disc-author">${escapeHtml(s.url)}</div>
              </div>
              <button class="disc-action" data-del-opds="${escapeHtml(s.id)}" style="color:#dc2626;background:rgba(220,38,38,0.1);">删除</button>
            </div>`
          )
          .join("")
      : `<div class="modal-tip">还没有添加自定义 OPDS 书库，当前使用内置「古登堡中文」与「维基文库」。</div>`;
    openModal(
      "管理 OPDS 书库",
      itemsHtml + `<div class="btn-row"><button id="opds-open-add" class="btn-block primary">新增 OPDS 书库</button></div>`
    );
    $("opds-open-add").onclick = () => {
      closeModal();
      openAddOpdsModal();
    };
    document.querySelectorAll("[data-del-opds]").forEach((btn) =>
      btn.addEventListener("click", () => {
        saveCustomOpds(getItem("opds_sources", []).filter((x) => x.id !== btn.dataset.delOpds));
        closeModal();
        renderSourceChips();
        renderMe();
        toast("已删除 OPDS 书库");
      })
    );
  }

  /* ===================== 中文书源库 & Z-Library 设置 ===================== */
  function openSourceLibraryModal() {
    const catalog = window.FolioSources.getCatalog();
    const imported = new Set(window.FolioSources.getImportedIds());
    const rows = catalog
      .map((s) => {
        const on = imported.has(s.id);
        return `<div class="discover-item" style="margin-bottom:8px;">
          <div class="disc-main">
            <div class="disc-title">${escapeHtml(s.name)} <span style="font-size:11px;font-weight:600;color:${s.download ? "var(--accent)" : "var(--text-muted)"};">${s.download ? "可直下" : "仅检索"}</span></div>
            <div class="disc-author" style="white-space:normal;line-height:1.5;">${escapeHtml(s.desc || s.url || "")}</div>
          </div>
          <div class="btn-row" style="margin-top:0;gap:6px;flex-shrink:0;">
            ${on && s.type === "zlibrary" ? `<button class="disc-action" data-zlib-setup="1">设置</button>` : ""}
            <button class="disc-action" data-src-toggle="${escapeHtml(s.id)}" style="${
              on ? "background:rgba(220,38,38,0.1);color:#dc2626;" : ""
            }">${on ? "移除" : "导入"}</button>
          </div>
        </div>`;
      })
      .join("");

    openModal(
      "书源库 · 中文",
      `<div class="modal-tip">已导入的书源会出现在「发现」页顶部。默认仅导入可直接下载的源；标有「仅检索」的源需按需导入，点击后打开网页。</div>
       ${rows}
       <div class="btn-row">
         <button id="src-add-opds" class="btn-block primary">添加 OPDS 书库</button>
         <button id="src-manage-opds" class="btn-block">管理自定义 OPDS</button>
       </div>`
    );

    $("src-add-opds").onclick = () => {
      closeModal();
      openAddOpdsModal();
    };
    $("src-manage-opds").onclick = () => {
      closeModal();
      openManageOpdsModal();
    };

    document.querySelectorAll("[data-src-toggle]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const id = btn.dataset.srcToggle;
        const wasImported = window.FolioSources.isImported(id);
        window.FolioSources.setImported(id, !wasImported);
        toast(wasImported ? "已移除书源" : "已导入书源");
        if (!wasImported) {
          currentSourceId = id;
          const def = catalog.find((c) => c.id === id);
          if (def && def.type === "zlibrary") {
            closeModal();
            openZlibConfigModal();
            return;
          }
        }
        openSourceLibraryModal();
        renderSourceChips();
        renderMe();
      })
    );

    const zlibBtn = document.querySelector("[data-zlib-setup]");
    if (zlibBtn) {
      zlibBtn.onclick = () => {
        closeModal();
        openZlibConfigModal();
      };
    }
  }

  function openZlibConfigModal() {
    const cfg = window.FolioSources.getZlibConfig();
    const logged = window.FolioSources.isZlibLoggedIn();
    openModal(
      "Z-Library 账号与域名",
      `<div class="modal-tip">Z-Library 的域名会定期轮换。若当前网址无法打开，可点击「自动检测可用域名」自动追踪官方最新可用节点，再点击「网页一键登录」完成登录（自动捕获 Cookie）。</div>
       <label class="form-label">域名（支持自动检测，也可填个人专属域名）</label>
       <input id="zl-domain" class="form-input" value="${escapeHtml(cfg.domain)}" placeholder="zh.declaude.ru" />
       <div class="btn-row" style="margin-top:10px;">
         <button id="zl-probe" class="btn-block">自动检测可用域名</button>
         <button id="zl-weblogin" class="btn-block primary">网页一键登录</button>
       </div>
       <label class="form-label">邮箱（仅用于直登，不保存）</label>
       <input id="zl-email" class="form-input" inputmode="email" autocomplete="off" placeholder="you@example.com" />
       <label class="form-label">密码（仅用于直登，不保存）</label>
       <input id="zl-password" class="form-input" type="password" autocomplete="off" placeholder="••••••••" />
       <label class="form-label">Cookie（可粘贴整段，一键登录后自动填充）</label>
       <input id="zl-cookie" class="form-input" placeholder="${
         logged ? "已登录，留空保持不变" : "remix_userid=...; remix_userkey=..."
       }" />
       <div class="modal-tip">当前状态：${logged ? "已登录（用户 ID " + escapeHtml(cfg.userId) + "）" : "未登录"}</div>
       <div class="btn-row">
         <button id="zl-login" class="btn-block">邮箱直登</button>
         <button id="zl-save" class="btn-block">保存配置</button>
       </div>
       ${
         logged
           ? `<div class="btn-row"><button id="zl-logout" class="btn-block danger">清除登录</button></div>`
           : ""
       }`
    );

    const probeBtn = $("zl-probe");
    if (probeBtn) {
      probeBtn.onclick = async () => {
        probeBtn.disabled = true;
        probeBtn.textContent = "检测中…";
        try {
          const res = await window.FolioSources.detectBestZlibDomain({
            force: true,
            preferred: $("zl-domain").value,
          });
          if (res && res.domain) {
            $("zl-domain").value = res.domain;
            const extra = res.latencyMs ? `（${res.latencyMs}ms）` : "";
            toast(`已切换到可用域名：${res.domain}${extra}`);
            renderMe();
          } else {
            toast("暂未检测到可用域名，请检查网络或手动填写");
          }
        } catch (e) {
          toast((e && e.message) || "检测失败，请检查网络或手动填写域名");
        } finally {
          probeBtn.disabled = false;
          probeBtn.textContent = "自动检测可用域名";
        }
      };
    }

    const webLoginBtn = $("zl-weblogin");
    if (webLoginBtn) {
      webLoginBtn.onclick = () => {
        const inputDom = window.FolioSources.normalizeDomain($("zl-domain").value);
        const d =
          inputDom && !window.FolioSources.isDeprecatedZlibDomain(inputDom)
            ? inputDom
            : window.FolioSources.getZlibConfig().domain;
        if (!window.FolioStore.openZlibWebLogin(d)) {
          toast("当前环境不支持内置网页登录");
        }
      };
    }

    $("zl-save").onclick = () => {
      const domain = window.FolioSources.normalizeDomain($("zl-domain").value);
      if (!domain) {
        toast("请填写正确的域名");
        return;
      }
      if (window.FolioSources.isDeprecatedZlibDomain(domain)) {
        toast("该域名已失效，请点击「自动检测可用域名」");
        return;
      }
      const next = window.FolioSources.getZlibConfig();
      next.domain = domain;
      const cookie = $("zl-cookie").value.trim();
      if (cookie) {
        const parsed = window.FolioSources.parseZlibCookie(cookie);
        if (!parsed.userId || !parsed.userKey) {
          toast("未识别到 remix_userid / remix_userkey");
          return;
        }
        next.userId = parsed.userId;
        next.userKey = parsed.userKey;
      }
      window.FolioSources.saveZlibConfig(next);
      toast("Z-Library 配置已保存");
      closeModal();
      renderSourceChips();
      renderMe();
    };

    $("zl-login").onclick = async () => {
      const btn = $("zl-login");
      btn.disabled = true;
      btn.textContent = "登录中…";
      try {
        await window.FolioSources.zlibLogin(
          $("zl-email").value,
          $("zl-password").value,
          $("zl-domain").value
        );
        toast("Z-Library 登录成功");
        closeModal();
        renderSourceChips();
        renderMe();
        if (currentSourceId === "zlibrary_zh") runDiscoverSearch();
      } catch (e) {
        btn.disabled = false;
        btn.textContent = "登录并保存";
        toast("登录失败：" + (e.message || e));
      }
    };

    if (logged) {
      $("zl-logout").onclick = () => {
        const next = window.FolioSources.getZlibConfig();
        next.userId = "";
        next.userKey = "";
        window.FolioSources.saveZlibConfig(next);
        toast("已清除 Z-Library 登录");
        closeModal();
        renderMe();
      };
    }
  }

  /* ===================== 我页 & 百度网盘授权（收拢在此） ===================== */
  function renderMe() {
    const books = getBooks();
    const hls = getItem("highlights", []);
    const mins = getItem("readMinutes", 0);
    const settings = Object.assign(window.FolioStore.defaultSettings(), getItem("settings", {}));
    const bd = window.FolioBaidu.getConfig();
    const connected = window.FolioBaidu.isConnected();

    $("stat-books").textContent = String(books.length);
    $("stat-highlights").textContent = String(hls.length);
    $("stat-minutes").textContent = String(mins);
    $("cell-theme-desc").textContent = THEME_LABELS[settings.theme] || "羊皮纸";
    $("toggle-volume-paging").checked = settings.volumePaging !== false;

    const baseCount = (window.FolioOpds.DEFAULT_SOURCES || []).length;
    const importedCount = window.FolioSources.getImportedIds().length;
    const customCount = getItem("opds_sources", []).length;
    $("cell-opds-desc").textContent = `内置 ${baseCount} 个直下源 · 已导入 ${importedCount} 个中文书源 · 自定义 OPDS ${customCount} 个`;

    if (connected) {
      $("me-name").textContent = bd.userName || "已连接百度网盘";
      const timeStr = bd.lastSyncAt ? new Date(bd.lastSyncAt).toLocaleString("zh-CN") : "尚未同步";
      $("me-sync-summary").textContent = `百度网盘已授权 · 上次同步 ${timeStr}`;
      $("cell-baidu-desc").textContent = `已连接${bd.userName ? "（" + bd.userName + "）" : ""} · 路径 ${bd.syncPath}`;
    } else {
      $("me-name").textContent = "Folio 读者";
      $("me-sync-summary").textContent = "未连接百度网盘";
      $("cell-baidu-desc").textContent = "授权后双向同步阅读进度、书签、划线与想法";
    }
  }

  function openBaiduModal() {
    const cfg = window.FolioBaidu.getConfig();
    const connected = window.FolioBaidu.isConnected();
    openModal(
      "百度网盘授权与同步",
      `<div class="modal-tip">使用百度官方 <code>oob</code> 授权模式（无需配置回调域名），点击「发起授权」登录后将自动提取并保存 Token。<br/>
       授权后将双向同步书架、阅读进度、书签、划线与想法，下载/导入的电子书也会自动备份一份到网盘；其他设备同步后在书架显示为云端空壳，点击即可从网盘下载阅读。</div>
       <label class="form-label">开放平台 AppKey</label>
       <input id="bd-appkey" class="form-input" value="${escapeHtml(cfg.appKey || "")}" placeholder="填入你的百度网盘 AppKey" />
       <label class="form-label">同步文件路径</label>
       <input id="bd-syncpath" class="form-input" value="${escapeHtml(cfg.syncPath || "/apps/Folio/folio_sync.json")}" />
       <label class="form-label">Access Token（可选手动粘贴，支持整段回调链接）</label>
       <input id="bd-token" class="form-input" value="${escapeHtml(cfg.accessToken || "")}" placeholder="OAuth 授权后自动回填" />
       <div class="btn-row">
         <button id="bd-oauth-btn" class="btn-block primary">发起授权</button>
         <button id="bd-save-btn" class="btn-block">保存配置</button>
       </div>
       ${
         connected
           ? `<div class="btn-row">
                <button id="bd-sync-btn" class="btn-block primary">立即同步</button>
                <button id="bd-logout-btn" class="btn-block danger">解除授权</button>
              </div>`
           : ""
       }`
    );

    $("bd-save-btn").onclick = () => {
      const next = window.FolioBaidu.getConfig();
      next.appKey = $("bd-appkey").value.trim();
      next.syncPath = $("bd-syncpath").value.trim() || "/apps/Folio/folio_sync.json";
      next.accessToken = window.FolioBaidu.extractToken($("bd-token").value);
      window.FolioBaidu.saveConfig(next);
      renderMe();
      if (next.accessToken) {
        closeModal();
        toast("已保存百度网盘配置，正在自动同步…");
        window.FolioBaidu.fetchUserInfo().catch(() => {});
        triggerSync({ silent: false });
      } else {
        toast("百度网盘配置已保存");
      }
    };

    $("bd-oauth-btn").onclick = () => {
      try {
        window.FolioBaidu.startOAuth($("bd-appkey").value.trim());
      } catch (e) {
        toast(e.message || e);
      }
    };

    if (connected) {
      $("bd-sync-btn").onclick = () => triggerSync();
      $("bd-logout-btn").onclick = () => {
        window.FolioBaidu.disconnect();
        closeModal();
        renderMe();
        toast("已解除百度网盘授权");
      };
    }
  }

  const uploadingBookIds = new Set();
  let snapshotSyncTimer = null;

  function compressCoverForSync(cover) {
    if (!cover) return Promise.resolve("");
    if (/^https?:\/\//i.test(cover)) return Promise.resolve(cover);
    if (cover.length <= 42000) return Promise.resolve(cover);
    return new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          try {
            const w = 160;
            const h = Math.max(160, Math.min(260, Math.round((img.height / Math.max(1, img.width)) * w)));
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0, w, h);
            const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
            resolve(dataUrl.length <= 45000 ? dataUrl : "");
          } catch (_) {
            resolve("");
          }
        };
        img.onerror = () => resolve("");
        img.src = cover;
      } catch (_) {
        resolve("");
      }
    });
  }

  async function buildSyncBooksPayload(books) {
    const out = [];
    for (const b of books || []) {
      if (!b || !b.id || b.isSample) continue;
      if (b.status === "failed" || b.status === "downloading") continue;
      if (!b.url && !b.cloudPath) continue;
      const syncCover = await compressCoverForSync(b.cover || "");
      out.push({
        id: b.id,
        doubanId: b.doubanId || "",
        title: b.title || "未命名",
        author: b.author || "佚名",
        cover: syncCover,
        format: b.format || (String(b.url || b.cloudPath || "").endsWith(".mobi") ? "mobi" : "epub"),
        cloudPath: b.cloudPath || "",
        cloudSynced: !!(b.cloudSynced && b.cloudPath),
        fileSize: b.fileSize || 0,
        source: b.source || "",
        progress: Number(b.progress || 0),
        addedAt: b.addedAt || Date.now(),
        lastReadAt: b.lastReadAt || b.addedAt || Date.now(),
        updatedAt: b.updatedAt || b.lastReadAt || b.addedAt || Date.now(),
      });
    }
    return out;
  }

  function applyMergedBooksToShelf(mergedBooks) {
    const current = getBooks();
    const localById = new Map();
    current.forEach((b) => {
      if (b && b.id && !isLegacySampleBook(b)) localById.set(b.id, b);
    });
    const combined = [];
    const seen = new Set();
    (mergedBooks || []).forEach((rb) => {
      if (!rb || !rb.id || isLegacySampleBook(rb) || seen.has(rb.id)) return;
      seen.add(rb.id);
      const lb = localById.get(rb.id);
      const isActivelyDownloading =
        (lb && (lb.status === "downloading" || lb.status === "cloud_downloading")) ||
        downloadingCloudIds.has(rb.id) ||
        downloadingDiscoverIds.has(rb.id);
      const dlStatus = downloadingCloudIds.has(rb.id)
        ? "cloud_downloading"
        : downloadingDiscoverIds.has(rb.id)
        ? "downloading"
        : lb && lb.status;
      combined.push(
        Object.assign({}, rb, {
          url: lb && lb.url ? lb.url : "",
          cover: (lb && lb.cover) || rb.cover || "",
          status: isActivelyDownloading
            ? dlStatus
            : lb && lb.url
            ? "ready"
            : rb.cloudPath
            ? "cloud"
            : (lb && lb.status) || "ready",
          errorMsg: "",
        })
      );
    });
    current.forEach((lb) => {
      if (!lb || isLegacySampleBook(lb) || seen.has(lb.id)) return;
      if (lb.status === "downloading" || lb.status === "cloud_downloading") {
        combined.push(lb);
      }
    });
    const reconciled = reconcileShelfWithLocalFiles(combined);
    saveBooks(reconciled);
    return reconciled;
  }

  function queueCloudSnapshotSync() {
    if (!window.FolioBaidu.isConnected()) return;
    clearTimeout(snapshotSyncTimer);
    snapshotSyncTimer = setTimeout(() => {
      triggerSync({ silent: true, skipPendingUpload: true }).catch(() => {});
    }, 1200);
  }

  async function backupBookToBaiduAsync(bookId, opts) {
    const silent = !opts || opts.silent !== false;
    if (!bookId || !window.FolioBaidu.isConnected() || !window.FolioStore.isNative) return false;
    if (uploadingBookIds.has(bookId)) return false;
    const target = getBooks().find((b) => b.id === bookId);
    if (!target || target.isSample || !target.url) return false;

    uploadingBookIds.add(bookId);
    if (!silent) toast(`正在备份《${target.title}》到百度网盘…`);
    try {
      const fmt = target.format || (String(target.url || "").endsWith(".mobi") ? "mobi" : "epub");
      const up = await window.FolioBaidu.uploadBook(bookId, fmt);
      const nextBooks = getBooks().map((b) =>
        b.id === bookId
          ? Object.assign({}, b, {
              cloudPath: up.cloudPath,
              cloudSynced: true,
              format: up.format || fmt,
              fileSize: up.size || b.fileSize || 0,
              updatedAt: Date.now(),
            })
          : b
      );
      saveBooks(nextBooks);
      renderShelf();
      renderMe();
      if (!silent) toast(`《${target.title}》已备份到百度网盘`);
      else toast(`《${target.title}》已自动备份至百度网盘`);
      queueCloudSnapshotSync();
      return true;
    } catch (e) {
      console.log("backupBookToBaiduAsync failed bookId=" + bookId + " err=" + ((e && e.message) || e));
      if (!silent) toast("备份到网盘失败：" + ((e && e.message) || e));
      return false;
    } finally {
      uploadingBookIds.delete(bookId);
    }
  }

  let syncInFlight = false;
  let lastAutoSyncAt = 0;

  async function triggerSync(opts) {
    const silent = !!(opts && opts.silent);
    const skipPendingUpload = !!(opts && opts.skipPendingUpload);
    const isAutoStartup = !!(opts && opts.isAutoStartup);
    if (!window.FolioBaidu.isConnected()) {
      if (!silent) openBaiduModal();
      return;
    }
    if (syncInFlight) {
      if (!silent) toast("正在与百度网盘同步中，请稍候…");
      return;
    }
    syncInFlight = true;
    lastAutoSyncAt = Date.now();
    if (!silent) toast("正在与百度网盘同步…");
    try {
      const beforeShelfIds = new Set(getBooks().filter((b) => b && !b.isSample).map((b) => b.id));
      reconcileShelfWithLocalFiles();
      let uploadedCount = 0;

      // 0. 拉取网盘 /apps/Folio/books/ 实际文件列表，比对云端书籍与本地是否真实一致
      let remoteBookMap = null;
      if (typeof window.FolioBaidu.listRemoteBooks === "function") {
        remoteBookMap = await window.FolioBaidu.listRemoteBooks();
        if (remoteBookMap instanceof Map) {
          const checked = getBooks().map((b) => {
            if (!b || b.isSample) return b;
            const hit = remoteBookMap.get(b.id) || remoteBookMap.get(safeBookId(b.id));
            if (hit) {
              if (!b.cloudSynced || b.cloudPath !== hit.path) {
                return Object.assign({}, b, {
                  cloudSynced: true,
                  cloudPath: hit.path,
                  format: b.format || hit.format,
                  fileSize: b.fileSize || hit.size || 0,
                });
              }
              return b;
            }
            // 网盘里实际不存在该文件，若本机有文件则重置为待补传
            if (b.url && b.cloudSynced) {
              return Object.assign({}, b, { cloudSynced: false, cloudPath: "" });
            }
            return b;
          });
          saveBooks(checked);
        }
      }

      // 1. 补传本地尚未备份到网盘的电子书正文
      if (!skipPendingUpload && window.FolioStore.isNative) {
        const pending = getBooks().filter((b) => b && !b.isSample && b.url && !b.cloudSynced && !uploadingBookIds.has(b.id));
        for (let i = 0; i < pending.length; i++) {
          const b = pending[i];
          if (!silent) toast(`正在备份电子书到网盘 (${i + 1}/${pending.length})：${b.title}`);
          try {
            uploadingBookIds.add(b.id);
            const fmt = b.format || (String(b.url || "").endsWith(".mobi") ? "mobi" : "epub");
            const up = await window.FolioBaidu.uploadBook(b.id, fmt);
            saveBooks(
              getBooks().map((x) =>
                x.id === b.id
                  ? Object.assign({}, x, {
                      cloudPath: up.cloudPath,
                      cloudSynced: true,
                      format: up.format || fmt,
                      fileSize: up.size || x.fileSize || 0,
                      updatedAt: Date.now(),
                    })
                  : x
              )
            );
            uploadedCount++;
          } catch (upErr) {
            console.log("sync pending upload failed id=" + b.id + " err=" + ((upErr && upErr.message) || upErr));
          } finally {
            uploadingBookIds.delete(b.id);
          }
        }
      }

      // 2. 双向合并书架目录 + 阅读进度 + 书签 + 划线并写回云端
      const syncBooks = await buildSyncBooksPayload(getBooks());
      const snapshot = {
        books: syncBooks,
        deletedBooks: getDeletedBooks(),
        progress: getItem("progress", {}),
        bookmarks: getItem("bookmarks", []),
        highlights: getItem("highlights", []),
        readMinutes: getItem("readMinutes", 0),
      };
      const res = await window.FolioBaidu.syncNow(snapshot);
      if (res.merged.deletedBooks) setItem("deleted_books", res.merged.deletedBooks);
      setItem("progress", res.merged.progress);
      setItem("bookmarks", res.merged.bookmarks);
      setItem("highlights", res.merged.highlights);
      setItem("readMinutes", res.merged.readMinutes);
      let finalBooks = applyMergedBooksToShelf(res.merged.books || []);
      if (remoteBookMap instanceof Map) {
        let aligned = false;
        finalBooks = finalBooks.map((b) => {
          if (!b || b.isSample) return b;
          const hit = remoteBookMap.get(b.id) || remoteBookMap.get(safeBookId(b.id));
          if (hit && (!b.cloudSynced || b.cloudPath !== hit.path)) {
            aligned = true;
            return Object.assign({}, b, {
              cloudSynced: true,
              cloudPath: hit.path,
              format: b.format || hit.format,
              fileSize: b.fileSize || hit.size || 0,
            });
          }
          return b;
        });
        if (aligned) saveBooks(finalBooks);
      }
      const cloudShells = finalBooks.filter((b) => b.status === "cloud").length;
      const addedFromCloud = finalBooks.filter((b) => b && !b.isSample && !beforeShelfIds.has(b.id)).length;
      renderShelf();
      renderMe();
      if (!silent) {
        const parts = [];
        if (uploadedCount > 0) parts.push(`备份 ${uploadedCount} 本到网盘`);
        if (cloudShells > 0) parts.push(`云端空壳 ${cloudShells} 本`);
        toast(parts.length ? `同步完成（${parts.join("，")}）` : "同步完成，书架与进度已是最新");
      } else if (isAutoStartup && (uploadedCount > 0 || addedFromCloud > 0)) {
        const parts = [];
        if (addedFromCloud > 0) parts.push(`同步 ${addedFromCloud} 本云端书`);
        if (uploadedCount > 0) parts.push(`备份 ${uploadedCount} 本到网盘`);
        toast(`已自动比对网盘：${parts.join("，")}`);
      }
    } catch (e) {
      if (!silent) toast("同步失败：" + ((e && e.message) || e));
    } finally {
      syncInFlight = false;
    }
  }

  function openHighlightsModal() {
    const hls = getItem("highlights", []);
    if (!hls.length) {
      openModal(
        "划线与想法",
        `<div class="empty-state" style="padding:36px 12px;">
          <div class="empty-icon">✍️</div>
          <div class="empty-title">还没有划线或想法</div>
          <div class="empty-sub">在阅读正文时选中文字即可添加划线、写下想法，并自动随百度网盘跨设备同步</div>
        </div>`
      );
      return;
    }
    const booksById = new Map(getBooks().map((b) => [b.id, b]));
    const cardsHtml = hls
      .map((h) => {
        const colorCls = h.color && ["blue", "green", "pink"].includes(h.color) ? `hl-${h.color}` : "";
        const timeStr = h.createdAt ? new Date(h.createdAt).toLocaleDateString("zh-CN") : "";
        const hasBook = booksById.has(h.bookId);
        return `<div class="hl-card" data-hl-id="${escapeHtml(h.id)}">
          <div class="hl-card-head">
            <div class="hl-book-name">《${escapeHtml(h.bookTitle || "未命名")}》</div>
            <div class="hl-time">${escapeHtml(timeStr)}</div>
          </div>
          <div class="hl-quote ${colorCls}">${escapeHtml(h.text || "")}</div>
          ${h.note ? `<div class="hl-note">想法：${escapeHtml(h.note)}</div>` : ""}
          <div class="hl-actions">
            ${hasBook ? `<button type="button" class="hl-link-btn" data-hl-open="${escapeHtml(h.id)}">查看原文</button>` : ""}
            <button type="button" class="hl-link-btn danger" data-hl-del="${escapeHtml(h.id)}">删除</button>
          </div>
        </div>`;
      })
      .join("");

    openModal(
      `划线与想法（${hls.length}）`,
      `<div class="btn-row" style="margin-top:0;margin-bottom:10px;">
         <button id="hl-export-md" class="btn-block">导出全部为 Markdown</button>
       </div>
       <div class="hl-list">${cardsHtml}</div>`,
      "detail-sheet"
    );

    const exportBtn = $("hl-export-md");
    if (exportBtn) exportBtn.onclick = () => exportNotesMarkdown();

    document.querySelectorAll("[data-hl-open]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const hid = btn.dataset.hlOpen;
        const item = getItem("highlights", []).find((x) => x.id === hid);
        if (!item) return;
        const book = getBooks().find((b) => b.id === item.bookId);
        if (!book) {
          toast("该书已不在书架中");
          return;
        }
        const openOpts = {
          chapterIndex: typeof item.chapterIndex === "number" ? item.chapterIndex : 0,
          highlightId: item.id,
          highlightText: item.text || "",
          closeModalAfterCover: true,
        };
        if (book.status === "cloud" || (!book.isSample && !book.url && book.cloudPath)) {
          closeModal();
          downloadCloudBookAndOpen(book, openOpts);
        } else {
          window.FolioReader.openBook(book, openOpts);
        }
      });
    });

    document.querySelectorAll("[data-hl-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const hid = btn.dataset.hlDel;
        const next = getItem("highlights", []).filter((x) => x.id !== hid);
        setItem("highlights", next);
        renderMe();
        toast("已删除该条划线");
        if (window.FolioBaidu.isConnected()) queueCloudSnapshotSync();
        openHighlightsModal();
      });
    });
  }

  function exportNotesMarkdown() {
    const hls = getItem("highlights", []);
    if (!hls.length) {
      toast("还没有可导出的划线或想法");
      return;
    }
    const md = hls
      .map(
        (h) =>
          `### ${h.bookTitle || "未命名"}\n> ${h.text}\n${h.note ? "\n**想法**：" + h.note + "\n" : ""}`
      )
      .join("\n---\n\n");
    shareText(md);
  }

  function openThemePickerModal() {
    const settings = Object.assign(window.FolioStore.defaultSettings(), getItem("settings", {}));
    openModal(
      "默认阅读主题",
      `<div class="btn-row" style="flex-wrap:wrap;">
        ${Object.entries(THEME_LABELS)
          .map(
            ([k, v]) =>
              `<button class="btn-block ${settings.theme === k ? "primary" : ""}" data-pick-theme="${k}" style="min-width:44%;">${v}</button>`
          )
          .join("")}
      </div>`
    );
    document.querySelectorAll("[data-pick-theme]").forEach((b) =>
      b.addEventListener("click", () => {
        settings.theme = b.dataset.pickTheme;
        setItem("settings", settings);
        closeModal();
        renderMe();
        toast("已切换默认主题：" + THEME_LABELS[settings.theme]);
      })
    );
  }

  /* ===================== 通用弹窗与路由 ===================== */
  function openModal(title, html, sheetClass) {
    $("modal-title").textContent = title;
    $("modal-body").innerHTML = html;
    const sheet = $("modal-sheet");
    sheet.className = "modal-sheet" + (sheetClass ? " " + sheetClass : "");
    $("modal-backdrop").classList.remove("hidden");
    sheet.classList.remove("hidden");
  }

  function closeModal() {
    $("modal-backdrop").classList.add("hidden");
    const sheet = $("modal-sheet");
    sheet.classList.add("hidden");
    const body = $("modal-body");
    if (body) body.innerHTML = "";
  }

  function switchTab(tabName) {
    document.querySelectorAll(".tab-view").forEach((v) => v.classList.toggle("active", v.id === "tab-" + tabName));
    document.querySelectorAll("#bottom-nav .nav-item").forEach((n) => n.classList.toggle("active", n.dataset.tab === tabName));
    if (tabName === "shelf") renderShelf();
    if (tabName === "discover") {
      renderSourceChips();
      if (!discoverInitialized) runDiscoverSearch();
    }
    if (tabName === "me") renderMe();
  }

  /* ===================== 本地 EPUB / MOBI 导入与网页下载回调 ===================== */
  window.__folioBookImported = async function (info) {
    toast("正在解析电子书排版…");
    let title = (info.fileName || "未命名").replace(/\.(epub|mobi|prc|azw3?)$/i, "");
    let author = "本地导入";
    let cover = "";
    const format = info.format || (String(info.url || "").endsWith(".mobi") ? "mobi" : "epub");
    try {
      const epub = await window.FolioEpub.openEpubFromUrl(info.url);
      if (epub.title) title = epub.title;
      if (epub.author) author = epub.author;
      if (epub.cover) cover = epub.cover;
      epub.dispose();
    } catch (_) {
      // 保留文件名兜底
    }
    const books = getBooks();
    const targetId = String(info.targetBookId || "");
    const normTitle = (s) =>
      String(s || "")
        .toLowerCase()
        .replace(/（[^）]*）|\([^)]*\)|【[^】]*】|\[[^\]]*\]/g, "")
        .replace(/[\s·\-_:：,，.。!！?？《》"'“”‘’]/g, "");
    let matchedIdx = targetId ? books.findIndex((b) => b.id === targetId) : -1;
    if (matchedIdx < 0 && title) {
      const nt = normTitle(title);
      matchedIdx = books.findIndex((b) => (!b.url || b.status === "failed") && normTitle(b.title) === nt);
    }

    if (matchedIdx >= 0) {
      const old = books[matchedIdx];
      const finalId = info.id || old.id;
      clearBookDeleted(finalId);
      books[matchedIdx] = Object.assign({}, old, {
        id: finalId,
        title: old.title || title,
        author: old.author && old.author !== "佚名" ? old.author : author,
        cover: old.cover || cover,
        url: info.url,
        format,
        fileSize: info.size || old.fileSize || 0,
        cloudSynced: false,
        status: "ready",
        errorMsg: "",
        lastReadAt: Date.now(),
        updatedAt: Date.now(),
      });
      saveBooks(books);
      renderShelf();
      renderMe();
      toast(`《${books[matchedIdx].title}》已导入到本地，可立即阅读`);
      backupBookToBaiduAsync(finalId, { silent: true });
      return;
    }

    clearBookDeleted(info.id);
    books.unshift({
      id: info.id,
      title,
      author,
      cover,
      url: info.url,
      format,
      fileSize: info.size || 0,
      cloudSynced: false,
      status: "ready",
      errorMsg: "",
      addedAt: Date.now(),
      lastReadAt: Date.now(),
      updatedAt: Date.now(),
      progress: 0,
    });
    saveBooks(books);
    renderShelf();
    renderMe();
    toast(`已导入《${title}》`);
    backupBookToBaiduAsync(info.id, { silent: true });
  };

  window.__folioZlibCookieCaptured = function (domain, userId, userKey, silent) {
    const next = window.FolioSources.getZlibConfig();
    const norm = window.FolioSources.normalizeDomain(domain);
    if (norm && !window.FolioSources.isDeprecatedZlibDomain(norm)) next.domain = norm;
    next.userId = String(userId || "");
    next.userKey = String(userKey || "");
    window.FolioSources.saveZlibConfig(next);
    renderMe();
    if (!silent) {
      closeModal();
      toast("Z-Library 登录成功，已自动保存 Cookie");
    }
  };

  window.__folioZlibDomainChanged = function (domain) {
    const norm = window.FolioSources.normalizeDomain(domain);
    if (!norm || window.FolioSources.isDeprecatedZlibDomain(norm)) return;
    const next = window.FolioSources.getZlibConfig();
    next.domain = norm;
    window.FolioSources.saveZlibConfig(next);
  };

  const btnProgressState = new WeakMap();

  function setBtnPct(el, pct) {
    if (!el) return;
    const p = Math.max(0, Math.min(100, pct));
    const st = btnProgressState.get(el) || { pct: 0 };
    if (p < st.pct) return; // 只向前推进，绝不倒退
    st.pct = p;
    btnProgressState.set(el, st);
    el.classList.add("is-downloading");
    el.style.setProperty("--dl-pct", `${p}%`);
    el.classList.toggle("is-half", p >= 52);
  }

  function startBtnProgress(el, bookId) {
    if (!el) return;
    if (bookId) el.setAttribute("data-dl-btn", bookId);
    // 严格显示真实进度：未收到字节前保持 0%，不做假缓动增长
    btnProgressState.set(el, { pct: 0 });
    el.classList.add("is-downloading");
    el.classList.remove("is-half");
    el.style.setProperty("--dl-pct", "0%");
  }

  function stopBtnProgress(el, success, finalText) {
    if (!el) return;
    const cleanup = () => {
      el.disabled = false;
      el.classList.remove("is-downloading", "is-half");
      el.style.removeProperty("--dl-pct");
      el.removeAttribute("data-dl-btn");
      btnProgressState.delete(el);
      if (finalText) el.textContent = finalText;
    };
    if (success) {
      setBtnPct(el, 100);
      setTimeout(cleanup, 140);
    } else {
      cleanup();
    }
  }

  window.__folioDownloadProgress = function (bookId, pct) {
    const safePct = Math.max(0, Math.min(100, Number(pct) || 0));
    try {
      window.dispatchEvent(new CustomEvent("folio:download-progress", { detail: { bookId: String(bookId || ""), pct: safePct } }));
    } catch {}
    const badge = document.querySelector(`[data-dl-badge="${bookId}"]`);
    if (badge) badge.textContent = safePct > 0 ? `${safePct}%` : "下载中";
    const listBtn = document.querySelector(`[data-dl-btn="${bookId}"]`);
    if (listBtn) {
      listBtn.textContent = "下载中";
      setBtnPct(listBtn, safePct);
    }
    const btn = $("dd-add-btn");
    if (btn && btn.disabled) {
      btn.textContent = "下载中";
      setBtnPct(btn, safePct);
    }
  };

  window.__folioImportError = function (msg) {
    toast("导入失败：" + msg);
  };

  function bindUi() {
    document.querySelectorAll("#bottom-nav .nav-item").forEach((btn) =>
      btn.addEventListener("click", () => switchTab(btn.dataset.tab))
    );
    $("btn-import-epub").onclick = () => {
      if (!pickEpub()) toast("请在 App 中选择本地 EPUB / MOBI 文件");
    };
    $("btn-shelf-sync").onclick = () => triggerSync();
    $("shelf-search").addEventListener("input", renderShelf);

    $("btn-add-opds").onclick = openSourceLibraryModal;
    $("btn-discover-go").onclick = runDiscoverSearch;
    $("discover-search").addEventListener("keydown", (e) => {
      if (e.key === "Enter") runDiscoverSearch();
    });

    $("btn-quick-sync").onclick = () => triggerSync();
    const statBooksCard = $("stat-card-books");
    if (statBooksCard) statBooksCard.onclick = () => switchTab("shelf");
    const statHlCard = $("stat-card-highlights");
    if (statHlCard) statHlCard.onclick = () => openHighlightsModal();
    $("cell-baidu-auth").onclick = openBaiduModal;
    $("cell-export-notes").onclick = exportNotesMarkdown;
    $("cell-default-theme").onclick = openThemePickerModal;
    $("cell-manage-opds").onclick = openSourceLibraryModal;
    $("toggle-volume-paging").addEventListener("change", (e) => {
      const s = Object.assign(window.FolioStore.defaultSettings(), getItem("settings", {}));
      s.volumePaging = e.target.checked;
      setItem("settings", s);
      setVolumePaging(s.volumePaging);
    });

    $("modal-close").onclick = closeModal;
    $("modal-backdrop").onclick = closeModal;
    window.addEventListener("folio:baidu-changed", renderMe);
    window.addEventListener("folio:baidu-authorized", () => {
      closeModal();
      renderMe();
      setTimeout(() => triggerSync({ silent: false }), 250);
    });
    window.addEventListener("folio:sources-changed", () => {
      renderSourceChips();
      renderMe();
    });
    document.addEventListener("visibilitychange", () => {
      if (
        document.visibilityState === "visible" &&
        window.FolioBaidu.isConnected() &&
        Date.now() - lastAutoSyncAt > 60000
      ) {
        triggerSync({ silent: true, isAutoStartup: true });
      }
    });

    const isSelectableTarget = (node) => {
      const el = node && node.nodeType === 1 ? node : node && node.parentElement;
      if (!el || !el.closest) return false;
      return !!el.closest("input, textarea, [contenteditable='true'], .reader-article");
    };
    document.addEventListener("selectstart", (e) => {
      if (!isSelectableTarget(e.target)) e.preventDefault();
    });
    document.addEventListener("dragstart", (e) => {
      if (!isSelectableTarget(e.target)) e.preventDefault();
    });
  }

  function refreshAll() {
    reconcileShelfWithLocalFiles();
    renderShelf();
    renderSourceChips();
    renderMe();
  }

  bindUi();
  refreshAll();
  const initSettings = Object.assign(window.FolioStore.defaultSettings(), getItem("settings", {}));
  setVolumePaging(initSettings.volumePaging !== false);

  // 每次打开 App 自动静默比对网盘书籍与本地书架
  if (window.FolioBaidu.isConnected()) {
    setTimeout(() => triggerSync({ silent: true, isAutoStartup: true }), 1200);
  }

  window.FolioApp = { openModal, closeModal, refreshAll, updateBookLastRead, downloadCloudBookAndOpen };
})();
