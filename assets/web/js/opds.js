/* 合法公版书聚合 & 标准 OPDS 1.2 书库解析器 */
(function () {
  const { httpRequest } = window.FolioStore;

  const DEFAULT_SOURCES = [
    {
      id: "gutenberg_zh",
      name: "古登堡中文",
      type: "gutendex",
      url: "https://gutendex.com/books/?languages=zh",
      desc: "Project Gutenberg 中文公版经典（直连 EPUB）",
      builtin: true,
    },
  ];

  async function searchGutendex(query) {
    const q = (query || "").trim();
    const url = "https://gutendex.com/books/?languages=zh" + (q ? "&search=" + encodeURIComponent(q) : "");
    const res = await httpRequest("GET", url);
    if (res.status < 200 || res.status >= 300) throw new Error("古登堡接口响应异常 HTTP " + res.status);
    const data = JSON.parse(res.body);
    return (data.results || []).map((b) => {
      const f = b.formats || {};
      const epubUrl = f["application/epub+zip"] || "";
      return {
        id: "gt_" + b.id,
        title: b.title || "未命名",
        author: (b.authors || []).map((a) => a.name).join(" / ") || "佚名",
        cover: f["image/jpeg"] || "",
        summary: (b.subjects || []).slice(0, 2).join(" · ") || "Project Gutenberg 中文公版书",
        epubUrl,
        webUrl: `https://www.gutenberg.org/ebooks/${b.id}`,
        source: "古登堡中文",
      };
    });
  }

  async function searchWikisource(query) {
    const q = (query || "").trim() || "红楼梦";
    const url =
      "https://zh.wikisource.org/w/api.php?action=query&list=search&format=json&srlimit=15&srsearch=" +
      encodeURIComponent(q);
    const res = await httpRequest("GET", url);
    if (res.status < 200 || res.status >= 300) throw new Error("维基文库接口响应异常 HTTP " + res.status);
    const data = JSON.parse(res.body);
    const hits = (data.query && data.query.search) || [];
    return hits.map((h) => ({
      id: "ws_" + h.pageid,
      title: h.title,
      author: "维基文库 · 公版",
      cover: "",
      summary: (h.snippet || "").replace(/<[^>]+>/g, ""),
      epubUrl: "",
      webUrl: "https://zh.wikisource.org/wiki/" + encodeURIComponent(h.title),
      source: "维基文库",
    }));
  }

  function resolveUrl(base, href) {
    try {
      return new URL(href, base).toString();
    } catch (_) {
      return href;
    }
  }

  async function fetchOpdsFeed(feedUrl, query) {
    let target = feedUrl;
    if (query && query.trim()) {
      const sep = feedUrl.includes("?") ? "&" : "?";
      target = feedUrl + sep + "query=" + encodeURIComponent(query.trim());
    }
    const res = await httpRequest("GET", target, {
      Accept: "application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5",
    });
    if (res.status < 200 || res.status >= 300) throw new Error("OPDS 拉取失败 HTTP " + res.status);
    const doc = new DOMParser().parseFromString(res.body, "application/xml");
    const entries = Array.from(doc.querySelectorAll("entry"));
    return entries.map((e, i) => {
      const title = (e.querySelector("title")?.textContent || "未命名").trim();
      const author = (e.querySelector("author > name")?.textContent || "佚名").trim();
      const summary = (e.querySelector("summary, content")?.textContent || "").replace(/<[^>]+>/g, "").trim();
      let epubUrl = "";
      let cover = "";
      let webUrl = "";
      e.querySelectorAll("link").forEach((l) => {
        const type = (l.getAttribute("type") || "").toLowerCase();
        const rel = (l.getAttribute("rel") || "").toLowerCase();
        const href = resolveUrl(target, l.getAttribute("href") || "");
        if (!epubUrl && type.includes("epub")) epubUrl = href;
        if (!cover && (rel.includes("image") || rel.includes("cover") || type.startsWith("image/"))) cover = href;
        if (!webUrl && rel === "alternate") webUrl = href;
      });
      return {
        id: "opds_" + i + "_" + Date.now(),
        title,
        author,
        cover,
        summary,
        epubUrl,
        webUrl,
        source: "OPDS",
      };
    });
  }

  function explainNetworkError(err, sourceName) {
    const msg = String((err && err.message) || err || "");
    if (/reset/i.test(msg)) {
      return `${sourceName} 连接被重置（当前网络无法直连该境外站，请开启网络代理或改用本地/内网 OPDS 书库）`;
    }
    if (/timed?\s*out/i.test(msg)) {
      return `${sourceName} 连接超时（请检查网络或代理后重试）`;
    }
    if (/unknown\s*host|resolve/i.test(msg)) {
      return `${sourceName} 域名解析失败（请检查网络连接）`;
    }
    return `${sourceName} 请求失败：${msg}`;
  }

  window.FolioOpds = {
    DEFAULT_SOURCES,
    searchGutendex,
    searchWikisource,
    fetchOpdsFeed,
    explainNetworkError,
  };
})();
