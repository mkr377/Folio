/* 微信读书级精排阅读器核心（分页/滚动、主题排版、划线写想法、书签、目录、全文搜索） */
(function () {
  const { getItem, setItem, toast, setThemeColors, setImmersive, escapeHtml } = window.FolioStore;

  const THEME_SYS_BAR = {
    light: { bg: "#fcfcfc", nav: "#fcfcfc", lightIcons: true },
    paper: { bg: "#f4eedf", nav: "#f4eedf", lightIcons: true },
    green: { bg: "#dce8d6", nav: "#dce8d6", lightIcons: true },
    dark: { bg: "#17191c", nav: "#17191c", lightIcons: false },
  };

  let state = {
    open: false,
    bookMeta: null,
    epub: null,
    chapterIndex: 0,
    pageIndex: 0,
    totalPages: 1,
    controlsVisible: false,
    sheetOpen: false,
    drawerOpen: false,
    drawerTab: "toc",
    selectedText: "",
    sessionStart: 0,
    touchStartX: 0,
    touchStartY: 0,
    dragAxis: null,
    dragY: 0,
  };

  const $ = (id) => document.getElementById(id);

  function getSettings() {
    return Object.assign(window.FolioStore.defaultSettings(), getItem("settings", {}));
  }
  function saveSettings(s) {
    setItem("settings", s);
  }
  function getAllProgress() {
    return getItem("progress", {});
  }
  function saveProgress(bookId, chapterIndex, pctInChapter) {
    const all = getAllProgress();
    const totalCh = Math.max(1, state.epub ? state.epub.spine.length : 1);
    const overall = Math.min(100, Math.max(0, Math.round(((chapterIndex + pctInChapter) / totalCh) * 100)));
    all[bookId] = { chapterIndex, pctInChapter, overall, updatedAt: Date.now() };
    setItem("progress", all);
    if (window.FolioApp) window.FolioApp.updateBookLastRead(bookId, overall);
  }
  function getHighlights() {
    return getItem("highlights", []);
  }
  function saveHighlights(list) {
    setItem("highlights", list);
  }
  function getBookmarks() {
    return getItem("bookmarks", []);
  }
  function saveBookmarks(list) {
    setItem("bookmarks", list);
  }

  function applySettingsToDom() {
    const s = getSettings();
    const overlay = $("reader-overlay");
    const article = $("reader-article");
    const viewport = $("reader-viewport");
    const mask = $("reader-brightness-mask");

    overlay.setAttribute("data-theme", s.theme);
    const bar = THEME_SYS_BAR[s.theme] || THEME_SYS_BAR.paper;
    if (state.open) setThemeColors(bar.bg, bar.nav, bar.lightIcons);

    article.style.fontSize = s.fontSize + "px";
    article.style.lineHeight = String(s.lineHeight);
    article.style.setProperty("--rd-indent", s.indent);
    article.className = "reader-article ff-" + s.fontFamily;
    mask.style.opacity = String(Math.max(0, (100 - (s.brightness || 100)) / 120));

    if (s.pageMode === "scroll") {
      viewport.classList.add("scroll-mode");
      article.style.columnWidth = "";
      article.style.columnGap = "";
      article.style.height = "auto";
      article.style.transform = "none";
    } else {
      viewport.classList.remove("scroll-mode");
      layoutPaged();
    }

    $("rd-font-val").textContent = String(s.fontSize);
    $("rd-brightness").value = String(s.brightness || 100);
    document.querySelectorAll("#rd-theme-dots button").forEach((b) => b.classList.toggle("active", b.dataset.theme === s.theme));
    document.querySelectorAll("#rd-font-family button").forEach((b) => b.classList.toggle("active", b.dataset.ff === s.fontFamily));
    document.querySelectorAll("#rd-line-height button").forEach((b) => b.classList.toggle("active", parseFloat(b.dataset.lh) === parseFloat(s.lineHeight)));
    document.querySelectorAll("#rd-page-mode button").forEach((b) => b.classList.toggle("active", b.dataset.mode === s.pageMode));
    document.querySelectorAll("#rd-indent button").forEach((b) => b.classList.toggle("active", b.dataset.indent === s.indent));
  }

  function setArticleTransform(offsetPx, animate) {
    const article = $("reader-article");
    if (!animate) {
      article.style.transition = "none";
      article.style.transform = `translateX(-${offsetPx}px)`;
      void article.offsetWidth;
      article.style.transition = "";
    } else {
      article.style.transition = "transform 0.24s cubic-bezier(0.22, 0.61, 0.36, 1)";
      article.style.transform = `translateX(-${offsetPx}px)`;
    }
  }

  function playWrapSlideIn(fromDir) {
    const wrap = $("reader-content-wrap");
    if (!fromDir) return;
    wrap.style.transition = "none";
    wrap.style.transform = `translateX(${fromDir > 0 ? 100 : -100}%)`;
    void wrap.offsetWidth;
    wrap.style.transition = "transform 0.24s cubic-bezier(0.22, 0.61, 0.36, 1)";
    wrap.style.transform = "translateX(0)";
  }

  function hasBookmarkHere() {
    if (!state.bookMeta) return false;
    return getBookmarks().some(
      (b) => b.bookId === state.bookMeta.id && b.chapterIndex === state.chapterIndex
    );
  }

  function updatePullBookmarkUI(pullPx, animateBack) {
    const box = $("rd-pull-bookmark");
    const label = $("rd-pull-label");
    const arrow = $("rd-pull-arrow");
    if (!box || !label) return;
    // 书签跟随纸面带出，达到参考高度 76px 后固定停在原位不继续下移/拉伸
    const maxOffset = 76;
    const shown = Math.min(maxOffset, Math.max(0, pullPx));
    box.style.transition = animateBack ? "transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)" : "none";
    box.style.transform = `translateY(${shown - maxOffset}px)`;

    const armed = pullPx >= 64;
    const exists = hasBookmarkHere();
    box.classList.remove("state-add-armed", "state-remove-idle", "state-remove-armed");
    if (!exists) {
      if (armed) {
        box.classList.add("state-add-armed");
        label.textContent = "松手添加书签";
        if (arrow) arrow.textContent = "↑";
      } else {
        label.textContent = "下拉添加书签";
        if (arrow) arrow.textContent = "↓";
      }
    } else {
      if (armed) {
        box.classList.add("state-remove-armed");
        label.textContent = "松手移除书签";
        if (arrow) arrow.textContent = "↑";
      } else {
        box.classList.add("state-remove-idle");
        label.textContent = "下拉移除书签";
        if (arrow) arrow.textContent = "↓";
      }
    }
  }

  function resetDragStyles() {
    const overlay = $("reader-overlay");
    const wrap = $("reader-content-wrap");
    overlay.style.transition = "";
    overlay.style.transform = "";
    wrap.style.transition = "";
    wrap.style.transform = "translateY(0)";
    state.dragAxis = null;
    state.dragY = 0;
    state.closing = false;
    updatePullBookmarkUI(0, false);
  }

  function layoutPaged(animatePage, chapterSlideDir) {
    const viewport = $("reader-viewport");
    const wrap = $("reader-content-wrap");
    const article = $("reader-article");
    const innerW = Math.max(200, wrap.clientWidth - 44);
    const innerH = Math.max(240, wrap.clientHeight - 190);
    const gap = 36;
    article.style.transition = "none";
    article.style.height = innerH + "px";
    article.style.columnWidth = innerW + "px";
    article.style.columnGap = gap + "px";
    article.style.columnFill = "auto";
    article.style.width = innerW + "px";
    void article.offsetWidth;
    const pageStep = innerW + gap;
    const total = Math.max(1, Math.round((article.scrollWidth + gap) / pageStep));
    state.totalPages = total;
    if (state.pageIndex >= total) state.pageIndex = total - 1;
    if (state.pageIndex < 0) state.pageIndex = 0;
    setArticleTransform(state.pageIndex * pageStep, !!animatePage);
    viewport.dataset.pageStep = String(pageStep);
    if (chapterSlideDir) playWrapSlideIn(chapterSlideDir);
    updateFooterStats();
  }

  function updateFooterStats() {
    if (!state.epub || !state.bookMeta) return;
    const s = getSettings();
    const totalCh = Math.max(1, state.epub.spine.length);
    let pctInCh = 0;
    if (s.pageMode === "scroll") {
      const vp = $("reader-viewport");
      const maxScroll = Math.max(1, vp.scrollHeight - vp.clientHeight);
      pctInCh = Math.min(1, vp.scrollTop / maxScroll);
      $("rd-page-info").textContent = `滚动 · ${Math.round(pctInCh * 100)}%`;
    } else {
      pctInCh = state.totalPages <= 1 ? 1 : state.pageIndex / (state.totalPages - 1);
      $("rd-page-info").textContent = `${state.pageIndex + 1} / ${state.totalPages}`;
    }
    const overall = Math.min(100, Math.round(((state.chapterIndex + pctInCh) / totalCh) * 100));
    $("rd-progress-pct").textContent = overall + "%";
    $("rd-slider").value = String(overall);
    const chLabel = getChapterTitle(state.chapterIndex);
    $("rd-mini-top").textContent = chLabel;
    updateBookmarkIcon();
    saveProgress(state.bookMeta.id, state.chapterIndex, pctInCh);
  }

  function getChapterTitle(idx) {
    if (!state.epub) return "";
    const hit = (state.epub.toc || []).find((t) => t.chapterIndex === idx);
    return hit ? hit.label : `第 ${idx + 1} 节`;
  }

  function getRangeOffsets(container, range) {
    let start = -1;
    let end = -1;
    let pos = 0;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const len = node.nodeValue.length;
      if (node === range.startContainer) start = pos + range.startOffset;
      if (node === range.endContainer) {
        end = pos + range.endOffset;
        break;
      }
      pos += len;
    }
    return start >= 0 && end > start ? { start, end } : null;
  }

  function applyHighlightAtOffsets(container, start, end, h) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const segments = [];
    let pos = 0;
    let node;
    while ((node = walker.nextNode())) {
      const len = node.nodeValue.length;
      const nStart = pos;
      const nEnd = pos + len;
      if (nEnd > start && nStart < end) {
        if (!node.parentElement || !node.parentElement.closest("mark.folio-hl")) {
          segments.push({
            node,
            localStart: Math.max(0, start - nStart),
            localEnd: Math.min(len, end - nStart),
          });
        }
      }
      pos = nEnd;
      if (pos >= end) break;
    }
    // 倒序包裹，避免拆分节点影响前面索引
    for (let i = segments.length - 1; i >= 0; i--) {
      const seg = segments[i];
      if (seg.localEnd <= seg.localStart) continue;
      const r = document.createRange();
      r.setStart(seg.node, seg.localStart);
      r.setEnd(seg.node, seg.localEnd);
      const mark = document.createElement("mark");
      mark.className = `folio-hl hl-${h.color || "yellow"}${h.note ? " has-note" : ""}`;
      mark.dataset.hid = h.id;
      try {
        r.surroundContents(mark);
      } catch (_) {}
    }
    return segments.length > 0;
  }

  function applyHighlightsToArticle() {
    if (!state.bookMeta) return;
    const list = getHighlights().filter(
      (h) => h.bookId === state.bookMeta.id && h.chapterIndex === state.chapterIndex
    );
    if (!list.length) return;
    const article = $("reader-article");
    // 按偏移倒序应用，避免前序节点拆分影响偏移
    const withOffsets = list.filter((h) => typeof h.startOffset === "number" && typeof h.endOffset === "number" && h.endOffset > h.startOffset)
      .sort((a, b) => b.startOffset - a.startOffset);
    withOffsets.forEach((h) => applyHighlightAtOffsets(article, h.startOffset, h.endOffset, h));

    // 兼容旧版未记录偏移的划线
    const legacy = list.filter((h) => !(typeof h.startOffset === "number" && typeof h.endOffset === "number" && h.endOffset > h.startOffset));
    legacy.forEach((h) => {
      if (!h.text || h.text.length < 1) return;
      const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const idx = node.nodeValue.indexOf(h.text);
        if (idx >= 0 && (!node.parentElement || !node.parentElement.closest("mark.folio-hl"))) {
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + h.text.length);
          const mark = document.createElement("mark");
          mark.className = `folio-hl hl-${h.color || "yellow"}${h.note ? " has-note" : ""}`;
          mark.dataset.hid = h.id;
          try {
            range.surroundContents(mark);
          } catch (_) {}
          break;
        }
      }
    });
  }

  async function renderChapter(idx, targetPct, slideDir) {
    if (!state.epub) return;
    const maxIdx = state.epub.spine.length - 1;
    idx = Math.max(0, Math.min(maxIdx, idx));
    state.chapterIndex = idx;
    const html = await state.epub.loadChapterHtml(idx);
    const article = $("reader-article");
    article.style.transition = "none";
    article.style.transform = "translateX(0px)";
    article.innerHTML = html || "<p>（本章暂无文字）</p>";
    applyHighlightsToArticle();
    $("reader-viewport").scrollTop = 0;

    const s = getSettings();
    if (s.pageMode === "scroll") {
      applySettingsToDom();
      if (targetPct && targetPct > 0) {
        requestAnimationFrame(() => {
          const vp = $("reader-viewport");
          vp.scrollTop = targetPct * Math.max(0, vp.scrollHeight - vp.clientHeight);
          updateFooterStats();
        });
      } else {
        updateFooterStats();
      }
    } else {
      state.pageIndex = targetPct === "last" ? 9999 : 0;
      applySettingsToDom();
      if (typeof targetPct === "number" && targetPct > 0) {
        state.pageIndex = Math.min(state.totalPages - 1, Math.floor(targetPct * state.totalPages));
        layoutPaged(false, slideDir || 0);
      } else if (slideDir) {
        playWrapSlideIn(slideDir);
      }
    }
  }

  function setShelfShellVisible(visible) {
    const shell = $("app-shell");
    if (shell) shell.style.visibility = visible ? "" : "hidden";
  }

  async function openBook(bookMeta, opts) {
    const overlay = $("reader-overlay");
    const article = $("reader-article");
    try {
      if (!bookMeta || !bookMeta.url) {
        throw new Error("未找到书籍文件地址");
      }
      // 点书瞬间立刻用不透明阅读底板遮盖书架，杜绝解析期间卡在首页及半透明重影残留
      const s = getSettings();
      const bar = THEME_SYS_BAR[s.theme] || THEME_SYS_BAR.paper;
      resetDragStyles();
      overlay.setAttribute("data-theme", s.theme);
      overlay.style.transition = "none";
      overlay.style.opacity = "1";
      overlay.classList.remove("hidden", "closing-up");
      setShelfShellVisible(false);
      $("rd-book-title").textContent = bookMeta.title || "";
      $("rd-mini-top").textContent = bookMeta.title || "";
      $("rd-page-info").textContent = "打开中…";
      article.style.transition = "none";
      article.style.opacity = "0";
      article.innerHTML = "";
      toggleControls(false);
      toggleSheet(false);
      toggleDrawer(false);
      setThemeColors(bar.bg, bar.nav, bar.lightIcons);
      setImmersive(true);

      const epub = await window.FolioEpub.openEpubFromUrl(bookMeta.url);
      if (state.epub && state.epub.dispose) state.epub.dispose();
      state.epub = epub;
      state.bookMeta = bookMeta;
      state.open = true;
      state.controlsVisible = false;
      state.sheetOpen = false;
      state.drawerOpen = false;
      state.sessionStart = Date.now();
      $("rd-book-title").textContent = bookMeta.title || epub.title;

      const saved = getAllProgress()[bookMeta.id] || { chapterIndex: 0, pctInChapter: 0 };
      const hasCustomChapter = opts && typeof opts.chapterIndex === "number" && opts.chapterIndex >= 0;
      const targetChapter = hasCustomChapter ? opts.chapterIndex : (saved.chapterIndex || 0);
      const targetPct = hasCustomChapter ? 0 : (saved.pctInChapter || 0);
      await renderChapter(targetChapter, targetPct);
      requestAnimationFrame(() => {
        article.style.transition = "opacity 0.1s ease";
        article.style.opacity = "1";
      });
    } catch (e) {
      setShelfShellVisible(true);
      overlay.classList.add("hidden");
      article.style.opacity = "1";
      setImmersive(false);
      setThemeColors("#F7F6F2", "#FFFFFF", true);
      if (
        bookMeta &&
        bookMeta.cloudPath &&
        /\(404\)|未找到书籍文件地址/.test(String((e && e.message) || "")) &&
        window.FolioApp &&
        window.FolioApp.downloadCloudBookAndOpen
      ) {
        window.FolioApp.downloadCloudBookAndOpen(bookMeta);
        return;
      }
      toast("打开失败：" + (e.message || e));
    }
  }

  function closeReader(withSwipeUp) {
    if (!state.open) return;
    const finalize = () => {
      state.closing = false;
      const elapsedMin = Math.max(0, Math.round((Date.now() - state.sessionStart) / 60000));
      if (elapsedMin > 0) {
        const total = getItem("readMinutes", 0) + elapsedMin;
        setItem("readMinutes", total);
      }
      if (state.epub && state.epub.dispose) state.epub.dispose();
      state.epub = null;
      state.open = false;
      const overlay = $("reader-overlay");
      const article = $("reader-article");
      setShelfShellVisible(true);
      overlay.classList.add("hidden");
      overlay.classList.remove("closing-up");
      if (article) {
        article.innerHTML = "";
        article.style.opacity = "1";
      }
      resetDragStyles();
      $("selection-popover").classList.add("hidden");
      setImmersive(false);
      setThemeColors("#F7F6F2", "#FFFFFF", true);
      const resetRootScroll = () => {
        try {
          window.scrollTo(0, 0);
          document.documentElement.scrollTop = 0;
          document.body.scrollTop = 0;
        } catch {}
      };
      resetRootScroll();
      requestAnimationFrame(resetRootScroll);
      setTimeout(resetRootScroll, 120);
      setTimeout(resetRootScroll, 300);
      if (window.FolioApp) window.FolioApp.refreshAll();
    };
    if (withSwipeUp) {
      if (state.closing) return;
      state.closing = true;
      setShelfShellVisible(true);
      const overlay = $("reader-overlay");
      overlay.style.transition = "transform 0.22s cubic-bezier(0.22, 0.61, 0.36, 1)";
      overlay.style.transform = "translateY(-100%)";
      setTimeout(finalize, 230);
    } else {
      finalize();
    }
  }

  function turnPage(dir) {
    if (!state.open || !state.epub) return;
    const s = getSettings();
    if (s.pageMode === "scroll") {
      const vp = $("reader-viewport");
      vp.scrollBy({ top: dir * (vp.clientHeight * 0.85), behavior: "smooth" });
      return;
    }
    if (dir > 0) {
      if (state.pageIndex < state.totalPages - 1) {
        state.pageIndex++;
        const step = parseFloat($("reader-viewport").dataset.pageStep || "0");
        setArticleTransform(state.pageIndex * step, true);
        updateFooterStats();
      } else if (state.chapterIndex < state.epub.spine.length - 1) {
        renderChapter(state.chapterIndex + 1, 0, 1);
      } else {
        toast("已经是最后一页了");
      }
    } else {
      if (state.pageIndex > 0) {
        state.pageIndex--;
        const step = parseFloat($("reader-viewport").dataset.pageStep || "0");
        setArticleTransform(state.pageIndex * step, true);
        updateFooterStats();
      } else if (state.chapterIndex > 0) {
        renderChapter(state.chapterIndex - 1, "last", -1);
      } else {
        toast("已经是第一页了");
      }
    }
  }

  function toggleControls(force) {
    state.controlsVisible = typeof force === "boolean" ? force : !state.controlsVisible;
    $("reader-header").classList.toggle("open", state.controlsVisible);
    $("reader-footer").classList.toggle("open", state.controlsVisible && !state.sheetOpen);
  }

  function toggleSheet(force, mode) {
    state.sheetOpen = typeof force === "boolean" ? force : !state.sheetOpen;
    if (mode) {
      document.querySelectorAll("#rd-settings-sheet [data-sheet]").forEach((row) => {
        row.classList.toggle("hidden", row.dataset.sheet !== mode);
      });
    }
    $("rd-settings-sheet").classList.toggle("open", state.sheetOpen);
    $("reader-footer").classList.toggle("open", state.controlsVisible && !state.sheetOpen);
  }

  function toggleDrawer(force, tab) {
    state.drawerOpen = typeof force === "boolean" ? force : !state.drawerOpen;
    if (tab) state.drawerTab = tab;
    $("rd-drawer-backdrop").classList.toggle("open", state.drawerOpen);
    $("rd-drawer").classList.toggle("open", state.drawerOpen);
    if (state.drawerOpen) {
      toggleControls(false);
      toggleSheet(false);
      renderDrawer();
    }
  }

  function renderDrawer() {
    document.querySelectorAll(".drawer-tabs button").forEach((b) => b.classList.toggle("active", b.dataset.dtab === state.drawerTab));
    $("rd-drawer-search-box").classList.toggle("hidden", state.drawerTab !== "search");
    const body = $("rd-drawer-body");
    if (!state.epub || !state.bookMeta) return;

    if (state.drawerTab === "toc") {
      body.innerHTML = (state.epub.toc || [])
        .map(
          (t) => `<button class="drawer-item ${t.chapterIndex === state.chapterIndex ? "active" : ""}" data-ch="${t.chapterIndex}">
            <div class="drawer-item-title">${escapeHtml(t.label)}</div>
          </button>`
        )
        .join("");
      body.querySelectorAll("[data-ch]").forEach((btn) =>
        btn.addEventListener("click", () => {
          renderChapter(parseInt(btn.dataset.ch, 10), 0);
          toggleDrawer(false);
        })
      );
      return;
    }

    if (state.drawerTab === "marks") {
      const marks = getBookmarks().filter((b) => b.bookId === state.bookMeta.id);
      if (!marks.length) {
        body.innerHTML = `<div class="drawer-empty">还没有书签，点击阅读页右上角书签图标即可添加</div>`;
        return;
      }
      body.innerHTML = marks
        .map(
          (m) => `<button class="drawer-item" data-ch="${m.chapterIndex}" data-pct="${m.pct || 0}">
            <div class="drawer-item-title">${escapeHtml(m.title)}</div>
            <div class="drawer-item-sub">${escapeHtml(m.snippet || "")}</div>
          </button>`
        )
        .join("");
      body.querySelectorAll("[data-ch]").forEach((btn) =>
        btn.addEventListener("click", () => {
          renderChapter(parseInt(btn.dataset.ch, 10), parseFloat(btn.dataset.pct || "0"));
          toggleDrawer(false);
        })
      );
      return;
    }

    if (state.drawerTab === "notes") {
      const notes = getHighlights().filter((h) => h.bookId === state.bookMeta.id);
      if (!notes.length) {
        body.innerHTML = `<div class="drawer-empty">长按正文选中文字，即可划线或写下想法</div>`;
        return;
      }
      body.innerHTML = notes
        .map(
          (h) => `<button class="drawer-item" data-hid="${h.id}">
            <div class="drawer-item-title">${escapeHtml(h.text)}</div>
            <div class="drawer-item-sub">${h.note ? "想法：" + escapeHtml(h.note) : escapeHtml(getChapterTitle(h.chapterIndex))}</div>
          </button>`
        )
        .join("");
      body.querySelectorAll("[data-hid]").forEach((btn) =>
        btn.addEventListener("click", () => {
          const item = notes.find((x) => x.id === btn.dataset.hid);
          if (item) openHighlightEditor(item);
        })
      );
      return;
    }

    if (state.drawerTab === "search") {
      if (!body.dataset.searched) {
        body.innerHTML = `<div class="drawer-empty">输入关键词搜索当前整本书</div>`;
      }
    }
  }

  async function runBookSearch() {
    const q = ($("rd-search-input").value || "").trim();
    const body = $("rd-drawer-body");
    if (!q || !state.epub) return;
    body.dataset.searched = "1";
    body.innerHTML = `<div class="drawer-empty">正在搜索…</div>`;
    const hits = [];
    for (let i = 0; i < state.epub.spine.length; i++) {
      const text = await state.epub.loadChapterPlainText(i);
      const pos = text.indexOf(q);
      if (pos >= 0) {
        const start = Math.max(0, pos - 16);
        const end = Math.min(text.length, pos + q.length + 28);
        hits.push({ chapterIndex: i, title: getChapterTitle(i), snippet: "…" + text.slice(start, end) + "…" });
        if (hits.length >= 40) break;
      }
    }
    if (!hits.length) {
      body.innerHTML = `<div class="drawer-empty">未找到包含「${escapeHtml(q)}」的内容</div>`;
      return;
    }
    body.innerHTML = hits
      .map(
        (h) => `<button class="drawer-item" data-ch="${h.chapterIndex}">
          <div class="drawer-item-title">${escapeHtml(h.title)}</div>
          <div class="drawer-item-sub">${escapeHtml(h.snippet)}</div>
        </button>`
      )
      .join("");
    body.querySelectorAll("[data-ch]").forEach((btn) =>
      btn.addEventListener("click", () => {
        renderChapter(parseInt(btn.dataset.ch, 10), 0);
        toggleDrawer(false);
      })
    );
  }

  function updateBookmarkIcon() {
    if (!state.bookMeta) return;
    const exists = getBookmarks().some(
      (b) => b.bookId === state.bookMeta.id && b.chapterIndex === state.chapterIndex
    );
    $("rd-bookmark").classList.toggle("active", exists);
  }

  function toggleBookmark() {
    if (!state.bookMeta) return;
    const list = getBookmarks();
    const idx = list.findIndex(
      (b) => b.bookId === state.bookMeta.id && b.chapterIndex === state.chapterIndex
    );
    if (idx >= 0) {
      list.splice(idx, 1);
      saveBookmarks(list);
      toast("已移除本章书签");
    } else {
      const pct = state.totalPages <= 1 ? 0 : state.pageIndex / (state.totalPages - 1);
      const snippet = ($("reader-article").textContent || "").trim().slice(0, 48);
      list.unshift({
        id: "bm_" + Date.now(),
        bookId: state.bookMeta.id,
        chapterIndex: state.chapterIndex,
        pct,
        title: getChapterTitle(state.chapterIndex),
        snippet,
        createdAt: Date.now(),
      });
      saveBookmarks(list);
      toast("已添加书签");
    }
    updateBookmarkIcon();
  }

  function addHighlight(color, note) {
    if (!state.selectedText || !state.bookMeta) return;
    const list = getHighlights();
    const entry = {
      id: "hl_" + Date.now(),
      bookId: state.bookMeta.id,
      bookTitle: state.bookMeta.title,
      chapterIndex: state.chapterIndex,
      text: state.selectedText,
      color: color || "yellow",
      note: note || "",
      createdAt: Date.now(),
    };
    if (state.selectedRangeOffsets) {
      entry.startOffset = state.selectedRangeOffsets.start;
      entry.endOffset = state.selectedRangeOffsets.end;
    }
    list.unshift(entry);
    saveHighlights(list);
    window.getSelection()?.removeAllRanges();
    $("selection-popover").classList.add("hidden");
    state.selectedText = "";
    state.selectedRangeOffsets = null;
    renderChapter(state.chapterIndex, state.totalPages <= 1 ? 0 : state.pageIndex / state.totalPages);
    toast(note ? "已保存划线与想法" : "已划线");
  }

  function openHighlightEditor(item) {
    window.FolioApp.openModal(
      "划线与想法",
      `<div class="modal-tip" style="border-left:3px solid var(--accent);padding-left:10px;margin-bottom:10px;">${escapeHtml(item.text)}</div>
       <label class="form-label">我的想法</label>
       <textarea id="hl-note-input" class="form-textarea" placeholder="写下阅读时的思考…">${escapeHtml(item.note || "")}</textarea>
       <div class="btn-row">
         <button id="hl-del-btn" class="btn-block danger">删除</button>
         <button id="hl-save-btn" class="btn-block primary">保存</button>
       </div>`
    );
    $("hl-save-btn").onclick = () => {
      const list = getHighlights();
      const target = list.find((x) => x.id === item.id);
      if (target) target.note = $("hl-note-input").value.trim();
      saveHighlights(list);
      window.FolioApp.closeModal();
      renderChapter(state.chapterIndex, state.totalPages <= 1 ? 0 : state.pageIndex / state.totalPages);
      if (state.drawerOpen) renderDrawer();
      toast("想法已更新");
    };
    $("hl-del-btn").onclick = () => {
      saveHighlights(getHighlights().filter((x) => x.id !== item.id));
      window.FolioApp.closeModal();
      renderChapter(state.chapterIndex, state.totalPages <= 1 ? 0 : state.pageIndex / state.totalPages);
      if (state.drawerOpen) renderDrawer();
      toast("已删除划线");
    };
  }

  function bindEvents() {
    $("rd-back").onclick = () => closeReader(false);
    $("rd-bookmark").onclick = () => toggleBookmark();
    $("rd-more").onclick = () => toggleDrawer(true, "search");
    $("rd-btn-toc").onclick = () => toggleDrawer(true, "toc");
    $("rd-btn-theme").onclick = () => toggleSheet(true, "theme");
    $("rd-btn-font").onclick = () => toggleSheet(true, "font");
    $("rd-prev-ch").onclick = () => renderChapter(state.chapterIndex - 1, 0, -1);
    $("rd-next-ch").onclick = () => renderChapter(state.chapterIndex + 1, 0, 1);
    $("rd-drawer-backdrop").onclick = () => toggleDrawer(false);
    $("rd-search-go").onclick = runBookSearch;

    $("rd-slider").addEventListener("input", (e) => {
      if (!state.epub) return;
      const pct = parseFloat(e.target.value) / 100;
      const idx = Math.min(state.epub.spine.length - 1, Math.floor(pct * state.epub.spine.length));
      renderChapter(idx, 0);
    });

    document.querySelectorAll(".drawer-tabs button").forEach((b) =>
      b.addEventListener("click", () => {
        state.drawerTab = b.dataset.dtab;
        renderDrawer();
      })
    );

    // 排版设置
    $("rd-brightness").addEventListener("input", (e) => {
      const s = getSettings();
      s.brightness = parseInt(e.target.value, 10);
      saveSettings(s);
      applySettingsToDom();
    });
    document.querySelectorAll("#rd-theme-dots button").forEach((b) =>
      b.addEventListener("click", () => {
        const s = getSettings();
        s.theme = b.dataset.theme;
        saveSettings(s);
        applySettingsToDom();
      })
    );
    $("rd-font-dec").onclick = () => {
      const s = getSettings();
      s.fontSize = Math.max(14, s.fontSize - 1);
      saveSettings(s);
      applySettingsToDom();
    };
    $("rd-font-inc").onclick = () => {
      const s = getSettings();
      s.fontSize = Math.min(30, s.fontSize + 1);
      saveSettings(s);
      applySettingsToDom();
    };
    document.querySelectorAll("#rd-font-family button").forEach((b) =>
      b.addEventListener("click", () => {
        const s = getSettings();
        s.fontFamily = b.dataset.ff;
        saveSettings(s);
        applySettingsToDom();
      })
    );
    document.querySelectorAll("#rd-line-height button").forEach((b) =>
      b.addEventListener("click", () => {
        const s = getSettings();
        s.lineHeight = parseFloat(b.dataset.lh);
        saveSettings(s);
        applySettingsToDom();
      })
    );
    document.querySelectorAll("#rd-page-mode button").forEach((b) =>
      b.addEventListener("click", () => {
        const s = getSettings();
        s.pageMode = b.dataset.mode;
        saveSettings(s);
        applySettingsToDom();
      })
    );
    document.querySelectorAll("#rd-indent button").forEach((b) =>
      b.addEventListener("click", () => {
        const s = getSettings();
        s.indent = b.dataset.indent;
        saveSettings(s);
        applySettingsToDom();
      })
    );

    // 滚动模式实时更新进度
    $("reader-viewport").addEventListener("scroll", () => {
      if (state.open && getSettings().pageMode === "scroll") updateFooterStats();
    });

    // 轻点三区翻页 / 呼出菜单 + 左右滑动翻页 + 跟手上下滑动手势
    const vp = $("reader-viewport");
    vp.addEventListener("touchstart", (e) => {
      const t = e.touches[0];
      state.touchStartX = t.clientX;
      state.touchStartY = t.clientY;
      state.dragAxis = null;
      state.dragY = 0;
      const curSel = (window.getSelection()?.toString() || "").trim();
      state.touchStartedWithSelection = curSel.length >= 1;
    }, { passive: true });

    vp.addEventListener("touchmove", (e) => {
      if (!state.open || state.drawerOpen || state.sheetOpen || state.closing) return;
      if (getSettings().pageMode !== "paged") return;
      const sel = (window.getSelection()?.toString() || "").trim();
      if (sel.length > 0) return;

      const t = e.touches[0];
      const dx = t.clientX - state.touchStartX;
      const dy = t.clientY - state.touchStartY;

      if (!state.dragAxis) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx) * 1.2) {
          state.dragAxis = "y";
        } else if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          state.dragAxis = "x";
        }
      }
      if (state.dragAxis === "y" && !state.controlsVisible) {
        if (e.cancelable) e.preventDefault();
        state.dragY = dy;
        if (dy > 0) {
          // 仅在下拉书签期间将底层切换为灰色，防止左右翻页时漏灰
          vp.classList.add("pulling-gray");
          const pullPx = Math.min(115, dy * 0.65);
          const wrap = $("reader-content-wrap");
          wrap.style.transition = "none";
          wrap.style.transform = `translateY(${pullPx}px)`;
          updatePullBookmarkUI(pullPx);
        } else {
          // 上滑：整页跟手往上移（无 alpha 变化），同时恢复底层书架可见
          setShelfShellVisible(true);
          vp.classList.remove("pulling-gray");
          const overlay = $("reader-overlay");
          overlay.style.transition = "none";
          overlay.style.transform = `translateY(${dy}px)`;
        }
      }
    }, { passive: false });

    vp.addEventListener("touchend", (e) => {
      if (!state.open || state.drawerOpen || state.sheetOpen || state.closing) return;
      const sel = (window.getSelection()?.toString() || "").trim();
      if (sel.length > 0) {
        resetDragStyles();
        return;
      }
      const t = e.changedTouches[0];
      const dx = t.clientX - state.touchStartX;
      const dy = t.clientY - state.touchStartY;
      if (getSettings().pageMode !== "paged") return;

      if (state.dragAxis === "y" && !state.controlsVisible) {
        const overlay = $("reader-overlay");
        const wrap = $("reader-content-wrap");
        if (state.dragY > 0) {
          const pullPx = Math.min(115, state.dragY * 0.65);
          wrap.style.transition = "transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)";
          wrap.style.transform = "translateY(0)";
          if (pullPx >= 64) {
            toggleBookmark();
          }
          updatePullBookmarkUI(0, true);
          setTimeout(() => vp.classList.remove("pulling-gray"), 250);
        } else if (state.dragY < -90) {
          overlay.style.transition = "transform 0.22s cubic-bezier(0.22, 0.61, 0.36, 1)";
          overlay.style.transform = "translateY(-100%)";
          state.closing = true;
          setTimeout(() => {
            closeReader(false);
          }, 230);
        } else {
          overlay.style.transition = "transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)";
          overlay.style.transform = "translateY(0)";
          setTimeout(() => {
            if (state.open && !state.closing) setShelfShellVisible(false);
          }, 250);
        }
        state.dragAxis = null;
        state.dragY = 0;
        state.lastDragAt = Date.now();
        return;
      }

      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        if (state.controlsVisible) toggleControls(false);
        turnPage(dx < 0 ? 1 : -1);
        state.lastDragAt = Date.now();
      }
    }, { passive: true });

    vp.addEventListener("click", (e) => {
      if (!state.open || state.drawerOpen || state.closing) return;
      if (state.lastDragAt && Date.now() - state.lastDragAt < 250) return;
      const hlMark = e.target.closest && e.target.closest("mark.folio-hl");
      if (hlMark) {
        const item = getHighlights().find((x) => x.id === hlMark.dataset.hid);
        if (item) openHighlightEditor(item);
        return;
      }
      const sel = (window.getSelection()?.toString() || "").trim();
      if (sel.length > 0) return;
      if (state.touchStartedWithSelection) {
        state.touchStartedWithSelection = false;
        window.getSelection()?.removeAllRanges();
        return;
      }
      if (state.lastSelectionClearedAt && Date.now() - state.lastSelectionClearedAt < 500) return;
      if (state.sheetOpen) {
        toggleSheet(false);
        return;
      }
      const w = window.innerWidth;
      const x = e.clientX;
      if (state.controlsVisible) {
        toggleControls(false);
        if (x < w * 0.28) turnPage(-1);
        else if (x > w * 0.72) turnPage(1);
      } else if (x < w * 0.28) {
        turnPage(-1);
      } else if (x > w * 0.72) {
        turnPage(1);
      } else {
        toggleControls(true);
      }
    });

  function syncSelectionPopover() {
    if (!state.open) return;
    const sel = window.getSelection();
    const text = (sel ? sel.toString() : "").trim();
    const pop = $("selection-popover");
    if (text.length >= 1 && sel.rangeCount > 0) {
      clearTimeout(syncSelectionPopover._hideTimer);
      state.hadSelection = true;
      state.selectedText = text;
      const range = sel.getRangeAt(0);
      const offsets = getRangeOffsets($("reader-article"), range);
      if (offsets) state.selectedRangeOffsets = offsets;
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      pop.classList.remove("hidden");
      const popW = pop.offsetWidth || 240;
      const popH = pop.offsetHeight || 40;
      const centerX = Math.max(popW / 2 + 12, Math.min(window.innerWidth - popW / 2 - 12, rect.left + rect.width / 2));
      let topY = rect.top - popH - 12;
      if (topY < 38) topY = rect.bottom + 12;
      topY = Math.min(window.innerHeight - popH - 20, topY);
      pop.style.left = Math.round(centerX) + "px";
      pop.style.top = Math.round(topY) + "px";
    } else {
      if (state.hadSelection) {
        state.hadSelection = false;
        state.lastSelectionClearedAt = Date.now();
      }
      clearTimeout(syncSelectionPopover._hideTimer);
      syncSelectionPopover._hideTimer = setTimeout(() => {
        const cur = (window.getSelection()?.toString() || "").trim();
        if (cur.length < 1) pop.classList.add("hidden");
      }, 120);
    }
  }

    // 选字划线监听（长按选中 1 个字即弹出）
    document.addEventListener("selectionchange", syncSelectionPopover);
    vp.addEventListener("contextmenu", () => {
      setTimeout(syncSelectionPopover, 40);
    });

    document.querySelectorAll("#selection-popover [data-hl]").forEach((b) =>
      b.addEventListener("click", () => addHighlight(b.dataset.hl, ""))
    );
    $("pop-note").onclick = () => {
      const txt = state.selectedText;
      if (!txt) return;
      $("selection-popover").classList.add("hidden");
      window.FolioApp.openModal(
        "写想法",
        `<div class="modal-tip" style="border-left:3px solid var(--accent);padding-left:10px;margin-bottom:10px;">${escapeHtml(txt)}</div>
         <textarea id="new-note-text" class="form-textarea" placeholder="记录此刻的想法…"></textarea>
         <div class="btn-row">
           <button id="new-note-save" class="btn-block primary">保存想法</button>
         </div>`
      );
      $("new-note-save").onclick = () => {
        const note = $("new-note-text").value.trim();
        addHighlight("yellow", note);
        window.FolioApp.closeModal();
      };
    };
    $("pop-copy").onclick = () => {
      if (state.selectedText) window.FolioStore.shareText(state.selectedText);
      $("selection-popover").classList.add("hidden");
      window.getSelection()?.removeAllRanges();
    };

    window.addEventListener("resize", () => {
      if (state.open && getSettings().pageMode === "paged") layoutPaged();
    });

    window.__folioVolumeKey = (dir) => {
      if (!state.open) return false;
      turnPage(dir === "down" ? 1 : -1);
      return true;
    };
    window.__folioOnBack = () => {
      if (document.getElementById("modal-sheet") && !document.getElementById("modal-sheet").classList.contains("hidden")) {
        window.FolioApp.closeModal();
        return true;
      }
      if (state.drawerOpen) {
        toggleDrawer(false);
        return true;
      }
      if (state.sheetOpen) {
        toggleSheet(false);
        return true;
      }
      if (state.controlsVisible) {
        toggleControls(false);
        return true;
      }
      if (state.open) {
        closeReader();
        return true;
      }
      return false;
    };
  }

  bindEvents();
  window.FolioReader = { openBook, closeReader, isOpen: () => state.open };
})();
