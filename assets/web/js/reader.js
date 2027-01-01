/* 微信读书级精排阅读器核心（分页/滚动、主题排版、划线写想法、书签、目录、全文搜索） */
(function () {
  const { getItem, setItem, toast, setThemeColors, setImmersive, setWebInputFocused, escapeHtml } = window.FolioStore;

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
    sliderDragging: false,
    brightnessDragging: false,
    renderSeq: 0,
    openSeq: 0,
  };

  function syncRangeTrack(el, val) {
    if (!el) return;
    const min = parseFloat(el.min || "0");
    const max = parseFloat(el.max || "100");
    const num = typeof val === "number" ? val : parseFloat(el.value || "0");
    const pct = max > min ? Math.max(0, Math.min(100, ((num - min) / (max - min)) * 100)) : 0;
    el.style.setProperty("--slider-pct", pct.toFixed(2) + "%");
  }

  function bindTouchSlider(el, handlers) {
    if (!el) return;
    let activeTouchId = null;
    let lastTouchEndAt = 0;

    function computeValueFromClientX(clientX) {
      const rect = el.getBoundingClientRect();
      const thumbR = 10;
      const trackLeft = rect.left + thumbR;
      const trackWidth = Math.max(1, rect.width - thumbR * 2);
      const ratio = Math.max(0, Math.min(1, (clientX - trackLeft) / trackWidth));
      const min = parseFloat(el.min || "0");
      const max = parseFloat(el.max || "100");
      const step = parseFloat(el.step || "1");
      let val = min + ratio * (max - min);
      if (step > 0) {
        val = Math.round((val - min) / step) * step + min;
      }
      val = Math.max(min, Math.min(max, val));
      const decimals = step < 1 ? Math.min(4, (String(step).split(".")[1] || "").length) : 0;
      return Number(val.toFixed(decimals));
    }

    function applyValue(val, isStart) {
      el.value = String(val);
      syncRangeTrack(el, val);
      if (isStart && handlers.onStart) handlers.onStart(val);
      if (handlers.onMove) handlers.onMove(val);
    }

    function findTouch(touchList) {
      if (activeTouchId == null) return touchList[0] || null;
      for (let i = 0; i < touchList.length; i++) {
        if (touchList[i].identifier === activeTouchId) return touchList[i];
      }
      return null;
    }

    el.addEventListener("touchstart", (e) => {
      if (!e.changedTouches || !e.changedTouches.length) return;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      const t = e.changedTouches[0];
      activeTouchId = t.identifier;
      el.classList.add("dragging");
      applyValue(computeValueFromClientX(t.clientX), true);
    }, { passive: false });

    el.addEventListener("touchmove", (e) => {
      const t = findTouch(e.touches);
      if (!t) return;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      applyValue(computeValueFromClientX(t.clientX), false);
    }, { passive: false });

    function finishTouch(e) {
      if (activeTouchId == null) return;
      const t = findTouch(e.changedTouches);
      if (!t) return;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      const val = computeValueFromClientX(t.clientX);
      activeTouchId = null;
      lastTouchEndAt = Date.now();
      el.classList.remove("dragging");
      el.value = String(val);
      syncRangeTrack(el, val);
      if (handlers.onCommit) handlers.onCommit(val);
    }

    el.addEventListener("touchend", finishTouch, { passive: false });
    el.addEventListener("touchcancel", finishTouch, { passive: false });

    // 桌面端鼠标/键盘兼容（触摸结束 400ms 内忽略浏览器合成事件，防止重复提交）
    el.addEventListener("input", () => {
      if (activeTouchId != null || Date.now() - lastTouchEndAt < 400) return;
      const val = parseFloat(el.value);
      syncRangeTrack(el, val);
      if (!el.classList.contains("dragging")) {
        el.classList.add("dragging");
        if (handlers.onStart) handlers.onStart(val);
      }
      if (handlers.onMove) handlers.onMove(val);
    });

    el.addEventListener("change", () => {
      if (activeTouchId != null || Date.now() - lastTouchEndAt < 400) return;
      const val = parseFloat(el.value);
      el.classList.remove("dragging");
      syncRangeTrack(el, val);
      if (handlers.onCommit) handlers.onCommit(val);
    });

    window.addEventListener("mouseup", () => {
      if (activeTouchId != null || !el.classList.contains("dragging")) return;
      const val = parseFloat(el.value);
      el.classList.remove("dragging");
      syncRangeTrack(el, val);
      if (handlers.onCommit) handlers.onCommit(val);
    });
  }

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

  function applySettingsToDom(skipLayout) {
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
      if (!skipLayout) layoutPaged();
    }

    $("rd-font-val").textContent = String(s.fontSize);
    if (!state.brightnessDragging) {
      const bVal = s.brightness || 100;
      $("rd-brightness").value = String(bVal);
      syncRangeTrack($("rd-brightness"), bVal);
    }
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
    if (!state.sliderDragging) {
      $("rd-progress-pct").textContent = overall + "%";
      $("rd-slider").value = String(overall);
      syncRangeTrack($("rd-slider"), overall);
    }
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

  function refreshCurrentChapterHighlights() {
    const article = $("reader-article");
    if (!article) return;
    const marks = article.querySelectorAll("mark.folio-hl");
    marks.forEach((mark) => {
      const parent = mark.parentNode;
      if (!parent) return;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
    });
    article.normalize();
    applyHighlightsToArticle();
  }

  function findHighlightMarkElement(highlightId, highlightText) {
    const article = $("reader-article");
    if (!article) return null;
    if (highlightId) {
      const marks = article.querySelectorAll("mark.folio-hl");
      for (let i = 0; i < marks.length; i++) {
        if (marks[i].dataset.hid === highlightId) return marks[i];
      }
    }
    if (highlightText) {
      const needle = highlightText.trim().slice(0, 24);
      if (needle) {
        const marks = article.querySelectorAll("mark.folio-hl");
        for (let i = 0; i < marks.length; i++) {
          if ((marks[i].textContent || "").includes(needle)) return marks[i];
        }
      }
    }
    return null;
  }

  function focusHighlightInCurrentChapter(highlightId, highlightText) {
    const mark = findHighlightMarkElement(highlightId, highlightText);
    if (!mark) return false;
    const s = getSettings();
    const vp = $("reader-viewport");
    const article = $("reader-article");
    if (s.pageMode === "scroll") {
      const vpRect = vp.getBoundingClientRect();
      const markRect = mark.getBoundingClientRect();
      const targetTop = Math.max(0, vp.scrollTop + markRect.top - vpRect.top - vp.clientHeight * 0.28);
      vp.scrollTop = targetTop;
      updateFooterStats();
    } else {
      const pageStep = parseFloat(vp.dataset.pageStep || "0");
      if (pageStep > 0) {
        const articleRect = article.getBoundingClientRect();
        const markRect = mark.getBoundingClientRect();
        const offsetX = markRect.left - articleRect.left;
        const targetPage = Math.max(0, Math.min(state.totalPages - 1, Math.floor((offsetX + 4) / pageStep)));
        state.pageIndex = targetPage;
        setArticleTransform(state.pageIndex * pageStep, false);
        updateFooterStats();
      }
    }
    const hid = mark.dataset.hid;
    const group = hid
      ? Array.from(article.querySelectorAll("mark.folio-hl")).filter((m) => m.dataset.hid === hid)
      : [mark];
    group.forEach((m) => {
      m.classList.remove("hl-flash");
      void m.offsetWidth;
      m.classList.add("hl-flash");
      setTimeout(() => m.classList.remove("hl-flash"), 1350);
    });
    return true;
  }

  async function jumpToHighlight(item) {
    if (!item || !state.epub) return;
    toggleDrawer(false);
    toggleControls(false);
    const targetCh = typeof item.chapterIndex === "number" ? item.chapterIndex : 0;
    if (targetCh === state.chapterIndex) {
      if (!focusHighlightInCurrentChapter(item.id, item.text)) {
        refreshCurrentChapterHighlights();
        focusHighlightInCurrentChapter(item.id, item.text);
      }
      return;
    }
    await renderChapter(targetCh, 0, 0, { highlightId: item.id, highlightText: item.text || "" });
  }

  async function renderChapter(idx, targetPct, slideDir, opts) {
    if (!state.epub) return;
    const seq = ++state.renderSeq;
    const maxIdx = state.epub.spine.length - 1;
    idx = Math.max(0, Math.min(maxIdx, idx));
    state.chapterIndex = idx;
    const html = await state.epub.loadChapterHtml(idx);
    if (seq !== state.renderSeq || !state.epub) return;
    const article = $("reader-article");
    article.style.transition = "none";
    article.style.transform = "translateX(0px)";
    article.innerHTML = html || "<p>（本章暂无文字）</p>";
    applyHighlightsToArticle();
    $("reader-viewport").scrollTop = 0;

    const s = getSettings();
    const hlId = opts && opts.highlightId ? opts.highlightId : "";
    const hlText = opts && opts.highlightText ? opts.highlightText : "";
    if (s.pageMode === "scroll") {
      applySettingsToDom(true);
      if (hlId || hlText) {
        requestAnimationFrame(() => {
          if (seq !== state.renderSeq) return;
          if (!focusHighlightInCurrentChapter(hlId, hlText)) updateFooterStats();
        });
      } else if (targetPct === "last" || (typeof targetPct === "number" && targetPct > 0)) {
        requestAnimationFrame(() => {
          if (seq !== state.renderSeq) return;
          const vp = $("reader-viewport");
          const ratio = targetPct === "last" ? 1 : Math.min(1, targetPct);
          vp.scrollTop = ratio * Math.max(0, vp.scrollHeight - vp.clientHeight);
          updateFooterStats();
        });
      } else {
        updateFooterStats();
      }
    } else {
      state.pageIndex = targetPct === "last" ? 9999 : 0;
      applySettingsToDom(true);
      layoutPaged(false, 0);
      if (hlId || hlText) {
        focusHighlightInCurrentChapter(hlId, hlText);
      } else if (typeof targetPct === "number" && targetPct > 0) {
        const nextPage = Math.min(
          state.totalPages - 1,
          Math.round(Math.min(1, targetPct) * Math.max(0, state.totalPages - 1))
        );
        if (nextPage !== state.pageIndex) {
          state.pageIndex = nextPage;
          const pageStep = parseFloat($("reader-viewport").dataset.pageStep || "0");
          setArticleTransform(state.pageIndex * pageStep, false);
          updateFooterStats();
        }
      }
      if (slideDir) {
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
    const openSeq = ++state.openSeq;
    try {
      if (!bookMeta || !bookMeta.url) {
        throw new Error("未找到书籍文件地址");
      }
      // 点书瞬间立刻用不透明阅读底板遮盖书架，杜绝解析期间卡在首页及半透明重影残留
      const s = getSettings();
      const bar = THEME_SYS_BAR[s.theme] || THEME_SYS_BAR.paper;
      resetDragStyles();
      resetSliderDragState();
      overlay.setAttribute("data-theme", s.theme);
      overlay.style.transition = "none";
      overlay.style.opacity = "1";
      overlay.classList.remove("hidden", "closing-up");
      if (opts && opts.closeModalAfterCover && window.FolioApp && window.FolioApp.closeModal) {
        window.FolioApp.closeModal();
      }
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

      // 先让浏览器把阅读底板完整绘制一帧，避免同步解压 EPUB 造成点击冻结感
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (openSeq !== state.openSeq) return;

      const epub = await window.FolioEpub.openEpubFromUrl(bookMeta.url);
      if (openSeq !== state.openSeq) {
        if (epub && epub.dispose) epub.dispose();
        return;
      }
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
      const renderOpts = opts && (opts.highlightId || opts.highlightText)
        ? { highlightId: opts.highlightId || "", highlightText: opts.highlightText || "" }
        : null;
      await renderChapter(targetChapter, targetPct, 0, renderOpts);
      if (openSeq !== state.openSeq) return;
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
      resetSliderDragState();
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

  function resetSliderDragState() {
    state.sliderDragging = false;
    state.brightnessDragging = false;
    const s1 = $("rd-slider");
    const s2 = $("rd-brightness");
    const bubble = $("rd-slider-bubble");
    if (s1) s1.classList.remove("dragging");
    if (s2) s2.classList.remove("dragging");
    if (bubble) bubble.classList.remove("show");
  }

  function toggleControls(force) {
    state.controlsVisible = typeof force === "boolean" ? force : !state.controlsVisible;
    if (!state.controlsVisible) resetSliderDragState();
    $("reader-header").classList.toggle("open", state.controlsVisible);
    $("reader-footer").classList.toggle("open", state.controlsVisible && !state.sheetOpen);
  }

  function toggleSheet(force, mode) {
    state.sheetOpen = typeof force === "boolean" ? force : !state.sheetOpen;
    if (!state.sheetOpen) resetSliderDragState();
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
          if (item) jumpToHighlight(item);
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
    refreshCurrentChapterHighlights();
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
      refreshCurrentChapterHighlights();
      if (state.drawerOpen) renderDrawer();
      toast("想法已更新");
    };
    $("hl-del-btn").onclick = () => {
      saveHighlights(getHighlights().filter((x) => x.id !== item.id));
      window.FolioApp.closeModal();
      refreshCurrentChapterHighlights();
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

    function calcProgressTarget(sliderVal) {
      const totalCh = Math.max(1, state.epub ? state.epub.spine.length : 1);
      const clamped = Math.max(0, Math.min(100, Number(sliderVal) || 0));
      if (clamped >= 99.95) {
        return { idx: totalCh - 1, pctInCh: "last", displayPct: 100 };
      }
      if (clamped <= 0.05) {
        return { idx: 0, pctInCh: 0, displayPct: 0 };
      }
      const exact = (clamped / 100) * totalCh;
      const idx = Math.min(totalCh - 1, Math.floor(exact));
      const pctInCh = Math.max(0, Math.min(0.999, exact - idx));
      return { idx, pctInCh, displayPct: Math.round(clamped) };
    }

    function showSliderBubble(val) {
      const bubble = $("rd-slider-bubble");
      if (!bubble || !state.epub) return;
      const target = calcProgressTarget(val);
      const title = getChapterTitle(target.idx);
      bubble.textContent = `${title} · ${target.displayPct}%`;
      bubble.classList.add("show");
      $("rd-progress-pct").textContent = target.displayPct + "%";
    }

    function hideSliderBubble() {
      const bubble = $("rd-slider-bubble");
      if (bubble) bubble.classList.remove("show");
    }

    bindTouchSlider($("rd-slider"), {
      onStart: (val) => {
        if (!state.epub) return;
        state.sliderDragging = true;
        showSliderBubble(val);
      },
      onMove: (val) => {
        if (!state.epub) return;
        showSliderBubble(val);
      },
      onCommit: (val) => {
        state.sliderDragging = false;
        hideSliderBubble();
        if (!state.epub) return;
        const target = calcProgressTarget(val);
        renderChapter(target.idx, target.pctInCh);
      },
    });

    document.querySelectorAll(".drawer-tabs button").forEach((b) =>
      b.addEventListener("click", () => {
        state.drawerTab = b.dataset.dtab;
        renderDrawer();
      })
    );

    // 排版设置
    bindTouchSlider($("rd-brightness"), {
      onStart: () => {
        state.brightnessDragging = true;
      },
      onMove: (val) => {
        const b = Math.round(val);
        $("reader-brightness-mask").style.opacity = String(Math.max(0, (100 - b) / 120));
      },
      onCommit: (val) => {
        state.brightnessDragging = false;
        const s = getSettings();
        s.brightness = Math.round(val);
        saveSettings(s);
        $("reader-brightness-mask").style.opacity = String(Math.max(0, (100 - s.brightness) / 120));
      },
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
      if (sel.length > 0 || state.touchStartedWithSelection) {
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

  function isEditableElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
      const t = (el.type || "").toLowerCase();
      return t !== "range" && t !== "checkbox" && t !== "radio" && t !== "button" && t !== "submit";
    }
    return !!el.isContentEditable;
  }

  function isRangeInsideArticle(range, article) {
    if (!range || !article) return false;
    const startNode = range.startContainer;
    const endNode = range.endContainer;
    return article.contains(startNode) && article.contains(endNode);
  }

  function pickVisibleSelectionRect(range) {
    const rects = Array.from(range.getClientRects ? range.getClientRects() : []).filter(
      (r) => r.width > 0.5 && r.height > 0.5
    );
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const visible = rects.filter((r) => r.right > 0 && r.left < vw && r.bottom > 0 && r.top < vh);
    if (visible.length) {
      let left = Infinity;
      let right = -Infinity;
      let top = Infinity;
      let bottom = -Infinity;
      visible.forEach((r) => {
        if (r.left < left) left = r.left;
        if (r.right > right) right = r.right;
        if (r.top < top) top = r.top;
        if (r.bottom > bottom) bottom = r.bottom;
      });
      return { left, right, top, bottom, width: right - left, height: bottom - top };
    }
    return range.getBoundingClientRect();
  }

  function syncSelectionPopover() {
    if (!state.open || state.drawerOpen) {
      $("selection-popover").classList.add("hidden");
      return;
    }
    const sel = window.getSelection();
    const text = (sel ? sel.toString() : "").trim();
    const pop = $("selection-popover");
    const article = $("reader-article");
    if (text.length >= 1 && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (!isRangeInsideArticle(range, article)) {
        pop.classList.add("hidden");
        return;
      }
      clearTimeout(syncSelectionPopover._hideTimer);
      state.hadSelection = true;
      state.selectedText = text;
      const offsets = getRangeOffsets(article, range);
      if (offsets) state.selectedRangeOffsets = offsets;
      const rect = pickVisibleSelectionRect(range);
      if (!rect || (rect.width === 0 && rect.height === 0)) return;
      pop.classList.remove("hidden");
      const popW = pop.offsetWidth || 240;
      const popH = pop.offsetHeight || 40;
      const centerX = Math.max(popW / 2 + 12, Math.min(window.innerWidth - popW / 2 - 12, rect.left + rect.width / 2));
      let topY = rect.top - popH - 14;
      if (topY < 42) topY = rect.bottom + 14;
      topY = Math.max(42, Math.min(window.innerHeight - popH - 24, topY));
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
      }, 160);
    }
  }

    let selSyncRaf = 0;
    function scheduleSyncSelectionPopover() {
      if (selSyncRaf) return;
      selSyncRaf = requestAnimationFrame(() => {
        selSyncRaf = 0;
        syncSelectionPopover();
      });
    }

    // 选字划线监听（长按选中 1 个字即弹出，rAF 合并高频事件防止拖动水滴卡顿）
    document.addEventListener("selectionchange", scheduleSyncSelectionPopover);
    vp.addEventListener("contextmenu", (e) => {
      if (!state.open) return;
      e.preventDefault();
      setTimeout(scheduleSyncSelectionPopover, 40);
    });

    // 同步输入框聚焦状态给原生层：阅读正文屏蔽系统选字菜单，输入框放行系统粘贴/复制
    document.addEventListener("focusin", (e) => {
      setWebInputFocused(isEditableElement(e.target));
    });
    document.addEventListener("focusout", () => {
      setTimeout(() => {
        setWebInputFocused(isEditableElement(document.activeElement));
      }, 0);
    });

    // 阻止按下自定义选字气泡时清空正文选区导致点击失灵（iOS/Android 关键修复）
    const selPop = $("selection-popover");
    const swallowPopDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    selPop.addEventListener("mousedown", swallowPopDown);
    selPop.addEventListener("touchstart", swallowPopDown, { passive: false });

    const bindPopAction = (btn, fn) => {
      if (!btn) return;
      let handledByTouch = false;
      btn.addEventListener("touchend", (e) => {
        e.preventDefault();
        e.stopPropagation();
        handledByTouch = true;
        fn();
        setTimeout(() => { handledByTouch = false; }, 350);
      }, { passive: false });
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (handledByTouch) return;
        fn();
      });
    };

    document.querySelectorAll("#selection-popover [data-hl]").forEach((b) =>
      bindPopAction(b, () => addHighlight(b.dataset.hl, ""))
    );
    bindPopAction($("pop-note"), () => {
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
    });
    bindPopAction($("pop-copy"), () => {
      if (state.selectedText) window.FolioStore.shareText(state.selectedText);
      $("selection-popover").classList.add("hidden");
      window.getSelection()?.removeAllRanges();
    });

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
