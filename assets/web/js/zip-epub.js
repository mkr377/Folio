/* 零依赖纯 JS ZIP / EPUB2 & EPUB3 解析器（基于原生 DecompressionStream，可直复用到 iOS WKWebView） */
(function () {
  const td = new TextDecoder("utf-8");

  function findEocd(view) {
    const minPos = Math.max(0, view.byteLength - 65557);
    for (let i = view.byteLength - 22; i >= minPos; i--) {
      if (view.getUint32(i, true) === 0x06054b50) return i;
    }
    throw new Error("无效的 EPUB 文件（未找到 ZIP 目录）");
  }

  function parseZipIndex(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    const eocd = findEocd(view);
    const count = view.getUint16(eocd + 10, true);
    let offset = view.getUint32(eocd + 16, true);
    const entries = new Map();

    for (let i = 0; i < count; i++) {
      if (view.getUint32(offset, true) !== 0x02014b50) break;
      const method = view.getUint16(offset + 10, true);
      const compSize = view.getUint32(offset + 20, true);
      const nameLen = view.getUint16(offset + 28, true);
      const extraLen = view.getUint16(offset + 30, true);
      const commentLen = view.getUint16(offset + 32, true);
      const localOffset = view.getUint32(offset + 42, true);
      const name = td.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
      entries.set(name, { name, method, compSize, localOffset });
      offset += 46 + nameLen + extraLen + commentLen;
    }
    return { view, bytes, entries };
  }

  async function inflateRaw(compressedBytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("当前 WebView 不支持 DecompressionStream 解压");
    }
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    const resp = new Response(ds.readable);
    return new Uint8Array(await resp.arrayBuffer());
  }

  async function readEntryBytes(zip, entry) {
    if (!entry) return null;
    const { view, bytes } = zip;
    const lo = entry.localOffset;
    if (view.getUint32(lo, true) !== 0x04034b50) return null;
    const nameLen = view.getUint16(lo + 26, true);
    const extraLen = view.getUint16(lo + 28, true);
    const dataStart = lo + 30 + nameLen + extraLen;
    const slice = bytes.subarray(dataStart, dataStart + entry.compSize);
    if (entry.method === 0) return slice.slice();
    if (entry.method === 8) return await inflateRaw(slice);
    throw new Error("不支持的压缩方式: " + entry.method);
  }

  async function readEntryText(zip, name) {
    const entry = findEntry(zip.entries, name);
    if (!entry) return "";
    const data = await readEntryBytes(zip, entry);
    return data ? td.decode(data) : "";
  }

  function findEntry(entries, path) {
    if (!path) return null;
    const normalized = normalizePath(path);
    if (entries.has(normalized)) return entries.get(normalized);
    const decoded = safeDecode(normalized);
    if (entries.has(decoded)) return entries.get(decoded);
    const lower = decoded.toLowerCase();
    for (const [k, v] of entries.entries()) {
      if (k.toLowerCase() === lower || safeDecode(k).toLowerCase() === lower) return v;
    }
    return null;
  }

  function safeDecode(s) {
    try { return decodeURIComponent(s); } catch (_) { return s; }
  }

  function normalizePath(p) {
    const parts = String(p || "").replace(/\\/g, "/").replace(/^\/+/, "").split("/");
    const out = [];
    for (const seg of parts) {
      if (!seg || seg === ".") continue;
      if (seg === "..") out.pop();
      else out.push(seg);
    }
    return out.join("/");
  }

  function resolveRelative(baseFile, href) {
    if (!href) return "";
    const clean = href.split("#")[0];
    if (!clean || /^https?:|^data:|^blob:/i.test(clean)) return "";
    const dir = baseFile.includes("/") ? baseFile.slice(0, baseFile.lastIndexOf("/") + 1) : "";
    return normalizePath(dir + safeDecode(clean));
  }

  function parseXml(xmlText) {
    return new DOMParser().parseFromString(xmlText, "application/xml");
  }

  function parseHtml(htmlText) {
    return new DOMParser().parseFromString(htmlText, "text/html");
  }

  function mimeFromPath(p) {
    const l = String(p).toLowerCase();
    if (l.endsWith(".png")) return "image/png";
    if (l.endsWith(".jpg") || l.endsWith(".jpeg")) return "image/jpeg";
    if (l.endsWith(".gif")) return "image/gif";
    if (l.endsWith(".webp")) return "image/webp";
    if (l.endsWith(".svg")) return "image/svg+xml";
    return "application/octet-stream";
  }

  async function extractCoverDataUrl(zip, opfPath, opfDoc, manifest) {
    let coverHref = "";
    for (const item of manifest.values()) {
      if ((item.properties || "").split(/\s+/).includes("cover-image")) {
        coverHref = item.href;
        break;
      }
    }
    if (!coverHref) {
      const metaCover = opfDoc.querySelector('meta[name="cover"]');
      if (metaCover) {
        const cid = metaCover.getAttribute("content");
        if (cid && manifest.has(cid)) coverHref = manifest.get(cid).href;
      }
    }
    if (!coverHref) {
      for (const item of manifest.values()) {
        if (/^image\//.test(item.mediaType || "") && /cover/i.test(item.id + " " + item.href)) {
          coverHref = item.href;
          break;
        }
      }
    }
    if (!coverHref) return "";
    const full = resolveRelative(opfPath, coverHref);
    const bytes = await readEntryBytes(zip, findEntry(zip.entries, full));
    if (!bytes || bytes.length > 2.5 * 1024 * 1024) return "";
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return `data:${mimeFromPath(full)};base64,${btoa(bin)}`;
  }

  async function parseToc(zip, opfPath, manifest, spine) {
    const toc = [];
    // EPUB3 nav
    let navItem = null;
    for (const item of manifest.values()) {
      if ((item.properties || "").split(/\s+/).includes("nav")) {
        navItem = item;
        break;
      }
    }
    if (navItem) {
      const navPath = resolveRelative(opfPath, navItem.href);
      const navText = await readEntryText(zip, navPath);
      if (navText) {
        const doc = parseHtml(navText);
        const links = doc.querySelectorAll('nav[epub\\:type="toc"] a, nav a');
        links.forEach((a) => {
          const label = (a.textContent || "").replace(/\s+/g, " ").trim();
          const href = resolveRelative(navPath, a.getAttribute("href") || "");
          const idx = spine.findIndex((s) => s.fullPath === href);
          if (label && idx >= 0) toc.push({ label, chapterIndex: idx });
        });
      }
    }
    // EPUB2 ncx fallback
    if (!toc.length) {
      let ncxItem = null;
      for (const item of manifest.values()) {
        if (item.mediaType === "application/x-dtbncx+xml" || /\.ncx$/i.test(item.href)) {
          ncxItem = item;
          break;
        }
      }
      if (ncxItem) {
        const ncxPath = resolveRelative(opfPath, ncxItem.href);
        const ncxText = await readEntryText(zip, ncxPath);
        if (ncxText) {
          const doc = parseXml(ncxText);
          doc.querySelectorAll("navPoint").forEach((np) => {
            const labelEl = np.querySelector("navLabel > text");
            const contentEl = np.querySelector("content");
            const label = labelEl ? labelEl.textContent.replace(/\s+/g, " ").trim() : "";
            const src = contentEl ? resolveRelative(ncxPath, contentEl.getAttribute("src") || "") : "";
            const idx = spine.findIndex((s) => s.fullPath === src);
            if (label && idx >= 0) toc.push({ label, chapterIndex: idx });
          });
        }
      }
    }
    if (!toc.length) {
      spine.forEach((s, i) => toc.push({ label: `第 ${i + 1} 节`, chapterIndex: i }));
    }
    return toc;
  }

  async function openEpubFromUrl(url) {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("无法读取电子书文件 (" + resp.status + ")");
    const buf = await resp.arrayBuffer();
    return openEpubFromBuffer(buf);
  }

  async function openEpubFromBuffer(arrayBuffer) {
    if (window.FolioMobi && window.FolioMobi.isMobiBuffer(arrayBuffer)) {
      return window.FolioMobi.openMobiFromBuffer(arrayBuffer);
    }
    const zip = parseZipIndex(arrayBuffer);
    const containerXml = await readEntryText(zip, "META-INF/container.xml");
    if (!containerXml) throw new Error("EPUB 缺少 container.xml");
    const cDoc = parseXml(containerXml);
    const rootfile = cDoc.querySelector("rootfile");
    const opfPath = rootfile ? normalizePath(rootfile.getAttribute("full-path")) : "";
    if (!opfPath) throw new Error("EPUB 缺少 OPF 入口");
    const opfXml = await readEntryText(zip, opfPath);
    const opfDoc = parseXml(opfXml);

    const titleEl = opfDoc.getElementsByTagName("dc:title")[0] || opfDoc.querySelector("title");
    const creatorEl = opfDoc.getElementsByTagName("dc:creator")[0] || opfDoc.querySelector("creator");
    const title = titleEl ? titleEl.textContent.trim() : "未命名书籍";
    const author = creatorEl ? creatorEl.textContent.trim() : "佚名";

    const manifest = new Map();
    opfDoc.querySelectorAll("manifest > item").forEach((el) => {
      manifest.set(el.getAttribute("id"), {
        id: el.getAttribute("id"),
        href: el.getAttribute("href"),
        mediaType: el.getAttribute("media-type") || "",
        properties: el.getAttribute("properties") || "",
      });
    });

    const spine = [];
    opfDoc.querySelectorAll("spine > itemref").forEach((ref) => {
      const idref = ref.getAttribute("idref");
      const item = manifest.get(idref);
      if (item && /html|xhtml|xml/i.test(item.mediaType || item.href)) {
        spine.push({
          id: idref,
          href: item.href,
          fullPath: resolveRelative(opfPath, item.href),
        });
      }
    });
    if (!spine.length) throw new Error("EPUB 正文目录为空");

    const cover = await extractCoverDataUrl(zip, opfPath, opfDoc, manifest);
    const toc = await parseToc(zip, opfPath, manifest, spine);
    const blobUrls = [];

    async function loadChapterHtml(chapterIndex) {
      const item = spine[chapterIndex];
      if (!item) return "";
      const raw = await readEntryText(zip, item.fullPath);
      if (!raw) return "<p>（本章内容为空）</p>";
      const doc = parseHtml(raw);
      const body = doc.body;
      if (!body) return "<p>（章节解析失败）</p>";

      body.querySelectorAll("script, style, link, meta, iframe").forEach((n) => n.remove());
      // 先处理 SVG 包裹的封面图（把外层 <svg> 整体替换为 <img>，避免 HTML5 下 img 在 svg 内不显示）
      const svgs = Array.from(body.querySelectorAll("svg"));
      for (const svg of svgs) {
        const imgNode = svg.querySelector("image");
        if (!imgNode) continue;
        const attr =
          imgNode.getAttribute("xlink:href") ||
          imgNode.getAttribute("href") ||
          imgNode.getAttributeNS("http://www.w3.org/1999/xlink", "href");
        if (!attr) continue;
        let src = attr;
        if (!/^data:|^https?:/i.test(attr)) {
          const imgPath = resolveRelative(item.fullPath, attr);
          const bytes = await readEntryBytes(zip, findEntry(zip.entries, imgPath));
          if (bytes) {
            src = URL.createObjectURL(new Blob([bytes], { type: mimeFromPath(imgPath) }));
            blobUrls.push(src);
          } else {
            continue;
          }
        }
        const repl = doc.createElement("img");
        repl.src = src;
        repl.style.maxWidth = "100%";
        repl.style.maxHeight = "100%";
        repl.style.objectFit = "contain";
        repl.style.display = "block";
        repl.style.margin = "0 auto";
        svg.parentNode && svg.parentNode.replaceChild(repl, svg);
      }

      const imgs = Array.from(body.querySelectorAll("img"));
      for (const img of imgs) {
        const attr = img.getAttribute("src");
        if (!attr || /^data:|^blob:|^https?:/i.test(attr)) continue;
        const imgPath = resolveRelative(item.fullPath, attr);
        const bytes = await readEntryBytes(zip, findEntry(zip.entries, imgPath));
        if (bytes) {
          const url = URL.createObjectURL(new Blob([bytes], { type: mimeFromPath(imgPath) }));
          blobUrls.push(url);
          img.setAttribute("src", url);
        }
      }
      // 清除容易破坏精排字号/背景的 inline style
      body.querySelectorAll("[style]").forEach((el) => {
        el.style.color = "";
        el.style.backgroundColor = "";
        el.style.fontFamily = "";
        el.style.fontSize = "";
        el.style.lineHeight = "";
      });
      return body.innerHTML;
    }

    async function loadChapterPlainText(chapterIndex) {
      const item = spine[chapterIndex];
      if (!item) return "";
      const raw = await readEntryText(zip, item.fullPath);
      if (!raw) return "";
      const doc = parseHtml(raw);
      return (doc.body ? doc.body.textContent : "").replace(/\s+/g, " ").trim();
    }

    function dispose() {
      while (blobUrls.length) URL.revokeObjectURL(blobUrls.pop());
    }

    return { title, author, cover, spine, toc, loadChapterHtml, loadChapterPlainText, dispose };
  }

  window.FolioEpub = { openEpubFromUrl, openEpubFromBuffer };
})();
