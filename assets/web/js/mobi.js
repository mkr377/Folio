/* 零依赖纯 JS MOBI / PRC / 无 DRM AZW 解析器（PalmDOC LZ77 + HUFF/CDIC + EXTH + 图片 + 智能分章） */
(function () {
  const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

  function readAscii(bytes, start, len) {
    let s = "";
    const end = Math.min(bytes.length, start + len);
    for (let i = start; i < end; i++) {
      const c = bytes[i];
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  function decodeBytes(bytes, encodingCode) {
    if (!bytes || !bytes.length) return "";
    if (encodingCode === 1252) {
      try {
        return new TextDecoder("windows-1252").decode(bytes);
      } catch (_) {
        let out = "";
        for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
        return out;
      }
    }
    const text = utf8Decoder.decode(bytes);
    // 兼容部分未标明编码的中文 GBK/GB18030 MOBI
    let bad = 0;
    const sampleLen = Math.min(text.length, 4096);
    for (let i = 0; i < sampleLen; i++) {
      if (text.charCodeAt(i) === 0xfffd) bad++;
    }
    if (bad > 8 && bad / Math.max(1, sampleLen) > 0.02) {
      try {
        return new TextDecoder("gb18030").decode(bytes);
      } catch (_) {}
    }
    return text;
  }

  function isMobiBuffer(arrayBuffer) {
    if (!arrayBuffer || arrayBuffer.byteLength < 78) return false;
    const bytes = new Uint8Array(arrayBuffer, 0, Math.min(80, arrayBuffer.byteLength));
    const ident = readAscii(bytes, 60, 8);
    return ident === "BOOKMOBI" || ident === "TEXtREAd";
  }

  function parsePalmDbRecords(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes.length < 78) throw new Error("无效的 MOBI 文件（文件头不完整）");
    const ident = readAscii(bytes, 60, 8);
    if (ident !== "BOOKMOBI" && ident !== "TEXtREAd") {
      throw new Error("无效的 MOBI 文件（缺少 PalmDB 标识）");
    }
    const pdbName = decodeBytes(bytes.subarray(0, 32), 65001).replace(/\0+$/, "").trim();
    const numRecords = view.getUint16(76, false);
    if (!numRecords || 78 + numRecords * 8 > bytes.length) {
      throw new Error("无效的 MOBI 文件（记录表损坏）");
    }
    const offsets = new Uint32Array(numRecords);
    for (let i = 0; i < numRecords; i++) {
      offsets[i] = view.getUint32(78 + i * 8, false);
    }
    const getRecord = (idx) => {
      if (idx < 0 || idx >= numRecords) return null;
      const start = offsets[idx];
      const end = idx + 1 < numRecords ? offsets[idx + 1] : bytes.length;
      if (start > bytes.length || end < start) return null;
      return bytes.subarray(start, Math.min(end, bytes.length));
    };
    return { ident, pdbName, numRecords, offsets, getRecord };
  }

  function readTrailingVarInt(bytes, end) {
    let val = 0;
    let shift = 0;
    let pos = end - 1;
    const minPos = Math.max(0, end - 4);
    while (pos >= minPos) {
      const b = bytes[pos];
      val |= (b & 0x7f) << shift;
      shift += 7;
      if (b & 0x80) break;
      pos--;
    }
    return val;
  }

  function stripExtraTrailingData(rec, flags) {
    if (!flags || !rec || !rec.length) return rec;
    let end = rec.length;
    let f = flags >> 1;
    while (f > 0 && end > 0) {
      if (f & 1) {
        const size = readTrailingVarInt(rec, end);
        if (size > 0 && size <= end) end -= size;
        else break;
      }
      f >>= 1;
    }
    if ((flags & 1) && end > 0) {
      const overlap = (rec[end - 1] & 0x03) + 1;
      if (overlap <= end) end -= overlap;
    }
    return rec.subarray(0, end);
  }

  function decompressPalmDoc(src) {
    const out = [];
    let i = 0;
    const len = src.length;
    while (i < len) {
      const c = src[i++];
      if (c === 0x00 || (c >= 0x09 && c <= 0x7f)) {
        out.push(c);
      } else if (c >= 0x01 && c <= 0x08) {
        const count = Math.min(c, len - i);
        for (let k = 0; k < count; k++) out.push(src[i++]);
      } else if (c >= 0x80 && c <= 0xbf) {
        if (i >= len) break;
        const c2 = src[i++];
        const pair = (c << 8) | c2;
        const dist = (pair >> 3) & 0x07ff;
        const copyLen = (c2 & 0x07) + 3;
        if (dist === 0 || dist > out.length) continue;
        for (let k = 0; k < copyLen; k++) {
          out.push(out[out.length - dist]);
        }
      } else {
        out.push(0x20, c ^ 0x80);
      }
    }
    return new Uint8Array(out);
  }

  function createHuffCdicDecoder(pdb, huffIndex, huffCount) {
    if (!huffCount || huffIndex <= 0) {
      throw new Error("MOBI 缺少 HUFF/CDIC 字典记录");
    }
    const huffRec = pdb.getRecord(huffIndex);
    if (!huffRec || readAscii(huffRec, 0, 4) !== "HUFF") {
      throw new Error("无效的 HUFF 压缩头");
    }
    const hv = new DataView(huffRec.buffer, huffRec.byteOffset, huffRec.byteLength);
    const off1 = hv.getUint32(16, false);
    const off2 = hv.getUint32(20, false);

    const dict1 = new Array(256);
    for (let i = 0; i < 256; i++) {
      const v = hv.getUint32(off1 + i * 4, false);
      dict1[i] = {
        codelen: v & 0x1f,
        term: (v & 0x80) !== 0,
        maxcode: v >>> 8,
      };
    }

    const mincode = new Array(33).fill(0n);
    const maxcode = new Array(33).fill(0n);
    for (let bits = 1; bits <= 32; bits++) {
      const base = off2 + (bits - 1) * 8;
      const mn = BigInt(hv.getUint32(base, false));
      const mx = BigInt(hv.getUint32(base + 4, false));
      const shift = BigInt(32 - bits);
      mincode[bits] = mn << shift;
      maxcode[bits] = ((mx + 1n) << shift) - 1n;
    }

    const dict2 = [];
    let codeLength = 0;
    for (let r = 1; r < huffCount; r++) {
      const cdic = pdb.getRecord(huffIndex + r);
      if (!cdic || readAscii(cdic, 0, 4) !== "CDIC") continue;
      const cv = new DataView(cdic.buffer, cdic.byteOffset, cdic.byteLength);
      const phrases = cv.getUint32(8, false);
      codeLength = cv.getUint32(12, false);
      const count = Math.min(1 << codeLength, phrases - dict2.length);
      for (let i = 0; i < count; i++) {
        const off = cv.getUint16(16 + i * 2, false);
        const entryPos = 16 + off;
        if (entryPos + 2 > cdic.length) {
          dict2.push({ data: new Uint8Array(0), flag: true });
          continue;
        }
        const blen = cv.getUint16(entryPos, false);
        const flag = (blen & 0x8000) !== 0;
        const slen = blen & 0x7fff;
        const slice = cdic.subarray(entryPos + 2, Math.min(cdic.length, entryPos + 2 + slen));
        dict2.push({ data: slice, flag });
      }
    }

    const unpack = (src, depth) => {
      if (depth > 32) return new Uint8Array(0);
      const out = [];
      let bitsLeft = src.length * 8;
      let pos = 0;
      const readU64 = (bytePos) => {
        let v = 0n;
        for (let k = 0; k < 8; k++) {
          const b = bytePos + k < src.length ? BigInt(src[bytePos + k]) : 0n;
          v = (v << 8n) | b;
        }
        return v;
      };
      let x = readU64(0);
      let n = 32;

      while (true) {
        if (n <= 0) {
          pos += 4;
          x = readU64(pos);
          n += 32;
        }
        const code = Number((x >> BigInt(n)) & 0xffffffffn);
        const d1 = dict1[code >>> 24];
        let codelen = d1.codelen;
        let maxc = BigInt(d1.maxcode);
        if (!d1.term) {
          while (codelen < 32 && BigInt(code) < mincode[codelen]) {
            codelen++;
          }
          maxc = maxcode[codelen];
        }
        n -= codelen;
        bitsLeft -= codelen;
        if (bitsLeft < 0) break;

        const r = Number((maxc - BigInt(code)) >> BigInt(32 - codelen));
        const entry = dict2[r];
        if (!entry) break;
        if (!entry.flag) {
          entry.data = unpack(entry.data, depth + 1);
          entry.flag = true;
        }
        for (let k = 0; k < entry.data.length; k++) out.push(entry.data[k]);
      }
      return new Uint8Array(out);
    };

    return (src) => unpack(src, 0);
  }

  function detectImageMime(bytes) {
    if (!bytes || bytes.length < 12) return "";
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
    if (
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return "image/webp";
    }
    return "";
  }

  function bytesToDataUrl(bytes, mime) {
    if (!bytes || !mime || bytes.length > 2.5 * 1024 * 1024) return "";
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return `data:${mime};base64,${btoa(bin)}`;
  }

  function parseExth(r0, exthStart, encodingCode) {
    const meta = {
      authors: [],
      title: "",
      coverOffset: -1,
      thumbOffset: -1,
      kf8Boundary: -1,
    };
    if (exthStart + 12 > r0.length || readAscii(r0, exthStart, 4) !== "EXTH") return meta;
    const v = new DataView(r0.buffer, r0.byteOffset, r0.byteLength);
    const count = v.getUint32(exthStart + 8, false);
    let pos = exthStart + 12;
    for (let i = 0; i < count && pos + 8 <= r0.length; i++) {
      const type = v.getUint32(pos, false);
      const len = v.getUint32(pos + 4, false);
      if (len < 8 || pos + len > r0.length) break;
      const data = r0.subarray(pos + 8, pos + len);
      if (type === 100) {
        const a = decodeBytes(data, encodingCode).trim();
        if (a) meta.authors.push(a);
      } else if (type === 503) {
        const t = decodeBytes(data, encodingCode).trim();
        if (t) meta.title = t;
      } else if (type === 201 && data.length >= 4) {
        meta.coverOffset = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, false);
      } else if (type === 202 && data.length >= 4) {
        meta.thumbOffset = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, false);
      } else if (type === 121 && data.length >= 4) {
        meta.kf8Boundary = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, false);
      }
      pos += len;
    }
    return meta;
  }

  function extractFileposToc(rawHtml) {
    const entries = [];
    const seenPos = new Set();
    const re = /<a\b[^>]*\bfilepos\s*=\s*["']?0*(\d+)["']?[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(rawHtml)) !== null) {
      const pos = parseInt(m[1], 10);
      const label = m[2].replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();
      if (!Number.isFinite(pos) || pos <= 0 || !label || label.length > 80 || seenPos.has(pos)) continue;
      seenPos.add(pos);
      entries.push({ filepos: pos, label });
    }
    entries.sort((a, b) => a.filepos - b.filepos);
    return entries;
  }

  function utf8ByteOffsetToCharIndex(str, targetBytes) {
    if (targetBytes <= 0) return 0;
    let bytes = 0;
    for (let i = 0; i < str.length; i++) {
      const cp = str.codePointAt(i);
      const step = cp > 0xffff ? 2 : 1;
      const b = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
      if (bytes + b > targetBytes) return i;
      bytes += b;
      if (step === 2) i++;
    }
    return str.length;
  }

  function cleanTitleGuess(htmlChunk, fallbackLabel) {
    if (!htmlChunk) return fallbackLabel;
    const heading = htmlChunk.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i);
    if (heading) {
      const t = heading[1].replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();
      if (t && t.length <= 60) return t;
    }
    const plain = htmlChunk
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]+>/g, "\n")
      .replace(/&nbsp;/gi, " ");
    const lines = plain.split(/\n+/).map((s) => s.trim()).filter(Boolean);
    if (lines.length && lines[0].length <= 42 && !/[。！？!?；;]$/.test(lines[0])) {
      return lines[0];
    }
    return fallbackLabel;
  }

  function splitLargeHtmlChunk(html, baseLabel) {
    const MAX_CHARS = 22000;
    if (html.length <= MAX_CHARS) return [{ html, label: baseLabel }];
    const parts = [];
    let cursor = 0;
    let sub = 1;
    while (cursor < html.length) {
      let end = Math.min(html.length, cursor + MAX_CHARS);
      if (end < html.length) {
        const searchWin = html.slice(cursor + Math.floor(MAX_CHARS * 0.55), end);
        const lastBreak = Math.max(
          searchWin.lastIndexOf("</p>"),
          searchWin.lastIndexOf("</div>"),
          searchWin.lastIndexOf("<br"),
          searchWin.lastIndexOf("\n")
        );
        if (lastBreak > 0) {
          const offset = cursor + Math.floor(MAX_CHARS * 0.55) + lastBreak;
          const closeGt = html.indexOf(">", offset);
          end = closeGt > offset && closeGt - offset < 16 ? closeGt + 1 : offset;
        }
      }
      const slice = html.slice(cursor, end).trim();
      if (slice) {
        parts.push({
          html: slice,
          label: sub === 1 ? baseLabel : `${baseLabel}（续 ${sub}）`,
        });
        sub++;
      }
      if (end <= cursor) break;
      cursor = end;
    }
    return parts.length ? parts : [{ html, label: baseLabel }];
  }

  function extractBodyContent(rawHtml) {
    const bodyMatch = rawHtml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch) {
      const start = rawHtml.indexOf(bodyMatch[1]);
      return { content: bodyMatch[1], offsetChars: start >= 0 ? start : 0 };
    }
    return { content: rawHtml, offsetChars: 0 };
  }

  function isPlainTextOnly(str) {
    return !/<(?:p|div|br|h[1-6]|body|html|mbp:pagebreak|img)\b/i.test(str);
  }

  function plainTextToHtml(text) {
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return text
      .split(/\r?\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => `<p>${esc(line)}</p>`)
      .join("\n");
  }

  function splitIntoChapters(rawHtml, fullBytesLen) {
    const fileposToc = extractFileposToc(rawHtml);
    let working = rawHtml;
    let bodyOffset = 0;

    if (isPlainTextOnly(working)) {
      working = plainTextToHtml(working);
    } else {
      const extracted = extractBodyContent(working);
      working = extracted.content;
      bodyOffset = extracted.offsetChars;
    }

    const rawChapters = [];

    // 1. 优先按 <mbp:pagebreak> 切分（标准 MOBI 章节分页符）
    const pbRe = /<mbp:pagebreak\b[^>]*\/?>/gi;
    const pbMatches = [];
    let pm;
    while ((pm = pbRe.exec(working)) !== null) {
      pbMatches.push({ start: pm.index, end: pm.index + pm[0].length });
    }
    if (pbMatches.length >= 1) {
      let cur = 0;
      const cuts = [...pbMatches, { start: working.length, end: working.length }];
      for (const c of cuts) {
        const chunk = working.slice(cur, c.start).trim();
        const plainLen = chunk.replace(/<[^>]+>/g, "").trim().length;
        if (plainLen > 0 || /<img\b/i.test(chunk)) {
          rawChapters.push({ html: chunk, startChar: bodyOffset + cur, endChar: bodyOffset + c.start });
        }
        cur = c.end;
      }
    }

    // 2. 若没有 pagebreak 且有多个有效的 filepos 锚点，按 filepos 精确切章
    if (rawChapters.length <= 1 && fileposToc.length >= 2 && fullBytesLen > 0) {
      const points = [];
      for (const t of fileposToc) {
        if (t.filepos >= fullBytesLen) continue;
        const ci = utf8ByteOffsetToCharIndex(rawHtml, t.filepos);
        const rel = ci - bodyOffset;
        if (rel >= 0 && rel < working.length) {
          // 尽量对齐到当前标签开始位置，避免从标签中间切开
          const lt = working.lastIndexOf("<", rel);
          const gt = working.lastIndexOf(">", rel);
          const safeRel = lt > gt && rel - lt < 40 ? lt : rel;
          if (!points.length || safeRel - points[points.length - 1].pos > 40) {
            points.push({ pos: safeRel, label: t.label });
          }
        }
      }
      if (points.length >= 2) {
        rawChapters.length = 0;
        if (points[0].pos > 80) {
          const pre = working.slice(0, points[0].pos).trim();
          if (pre.replace(/<[^>]+>/g, "").trim().length > 0 || /<img\b/i.test(pre)) {
            rawChapters.push({ html: pre, startChar: bodyOffset, endChar: bodyOffset + points[0].pos, label: "序言" });
          }
        }
        for (let i = 0; i < points.length; i++) {
          const s = points[i].pos;
          const e = i + 1 < points.length ? points[i + 1].pos : working.length;
          const chunk = working.slice(s, e).trim();
          if (chunk.replace(/<[^>]+>/g, "").trim().length > 0 || /<img\b/i.test(chunk)) {
            rawChapters.push({ html: chunk, startChar: bodyOffset + s, endChar: bodyOffset + e, label: points[i].label });
          }
        }
      }
    }

    // 3. 若仍未分章，按 <h1>/<h2>/<h3> 标题拆分
    if (rawChapters.length <= 1) {
      const hRe = /<h[1-3]\b[^>]*>/gi;
      const hStarts = [];
      let hm;
      while ((hm = hRe.exec(working)) !== null) {
        if (!hStarts.length || hm.index - hStarts[hStarts.length - 1] > 80) {
          hStarts.push(hm.index);
        }
      }
      if (hStarts.length >= 2) {
        rawChapters.length = 0;
        if (hStarts[0] > 80) {
          const pre = working.slice(0, hStarts[0]).trim();
          if (pre.replace(/<[^>]+>/g, "").trim().length > 0) {
            rawChapters.push({ html: pre, startChar: bodyOffset, endChar: bodyOffset + hStarts[0] });
          }
        }
        for (let i = 0; i < hStarts.length; i++) {
          const s = hStarts[i];
          const e = i + 1 < hStarts.length ? hStarts[i + 1] : working.length;
          const chunk = working.slice(s, e).trim();
          if (chunk) rawChapters.push({ html: chunk, startChar: bodyOffset + s, endChar: bodyOffset + e });
        }
      }
    }

    // 4. 兜底整篇作为一章，再由大章切分器拆成适合移动端的流畅章节
    if (!rawChapters.length) {
      rawChapters.push({ html: working, startChar: bodyOffset, endChar: bodyOffset + working.length });
    }

    // 若按 pagebreak 切分了，尝试用 fileposToc 校准章节标题
    const tocCharMap = [];
    if (fileposToc.length && fullBytesLen > 0) {
      for (const t of fileposToc) {
        if (t.filepos < fullBytesLen) {
          tocCharMap.push({ charPos: utf8ByteOffsetToCharIndex(rawHtml, t.filepos), label: t.label });
        }
      }
    }

    const chapters = [];
    const toc = [];
    rawChapters.forEach((ch, idx) => {
      let label = ch.label || "";
      if (!label && tocCharMap.length) {
        const hit = tocCharMap.find(
          (t) => t.charPos >= ch.startChar - 32 && t.charPos <= Math.min(ch.endChar, ch.startChar + 240)
        );
        if (hit) label = hit.label;
      }
      if (!label) label = cleanTitleGuess(ch.html, `第 ${idx + 1} 节`);
      const pieces = splitLargeHtmlChunk(ch.html, label);
      pieces.forEach((p, pi) => {
        const chIdx = chapters.length;
        chapters.push({ id: "mobi_ch_" + chIdx, html: p.html, label: p.label });
        if (pi === 0 || pieces.length <= 4) {
          toc.push({ label: p.label, chapterIndex: chIdx });
        }
      });
    });

    return { chapters, toc };
  }

  async function openMobiFromBuffer(arrayBuffer) {
    const pdb = parsePalmDbRecords(arrayBuffer);
    const r0 = pdb.getRecord(0);
    if (!r0 || r0.length < 16) throw new Error("无效的 MOBI 文件（缺少 Record 0）");

    const v0 = new DataView(r0.buffer, r0.byteOffset, r0.byteLength);
    const compression = v0.getUint16(0, false);
    const textRecordCount = v0.getUint16(8, false);
    const encryptionType = v0.getUint16(12, false);
    if (encryptionType !== 0) {
      throw new Error("该 MOBI/AZW 文件受 DRM 加密保护，暂不支持直接阅读");
    }

    let encodingCode = 65001;
    let firstImageIndex = 0xffffffff;
    let huffRecIndex = 0;
    let huffRecCount = 0;
    let extraFlags = 0;
    let headerTitle = "";
    let exthMeta = { authors: [], title: "", coverOffset: -1, thumbOffset: -1, kf8Boundary: -1 };

    if (r0.length >= 24 && readAscii(r0, 16, 4) === "MOBI") {
      const mobiHeaderLen = v0.getUint32(20, false);
      encodingCode = v0.getUint32(28, false) || 65001;
      if (r0.length >= 92) {
        const fnOff = v0.getUint32(84, false);
        const fnLen = v0.getUint32(88, false);
        if (fnOff > 0 && fnLen > 0 && fnOff + fnLen <= r0.length) {
          headerTitle = decodeBytes(r0.subarray(fnOff, fnOff + fnLen), encodingCode).trim();
        }
      }
      if (r0.length >= 112) firstImageIndex = v0.getUint32(108, false);
      if (r0.length >= 120) {
        huffRecIndex = v0.getUint32(112, false);
        huffRecCount = v0.getUint32(116, false);
      }
      if (r0.length >= 132) {
        const exthFlags = v0.getUint32(128, false);
        if ((exthFlags & 0x40) !== 0 && 16 + mobiHeaderLen + 12 <= r0.length) {
          exthMeta = parseExth(r0, 16 + mobiHeaderLen, encodingCode);
        }
      }
      if (mobiHeaderLen >= 228 && r0.length >= 244) {
        extraFlags = v0.getUint16(242, false);
      }
    }

    let decompressFn;
    if (compression === 1) {
      decompressFn = (b) => b;
    } else if (compression === 2) {
      decompressFn = decompressPalmDoc;
    } else if (compression === 17480) {
      decompressFn = createHuffCdicDecoder(pdb, huffRecIndex, huffRecCount);
    } else {
      throw new Error("不支持的 MOBI 压缩方式：" + compression);
    }

    const maxRec = Math.min(textRecordCount, pdb.numRecords - 1);
    if (maxRec <= 0) throw new Error("MOBI 正文记录为空");

    const chunks = [];
    let totalBytes = 0;
    for (let i = 1; i <= maxRec; i++) {
      const rawRec = pdb.getRecord(i);
      if (!rawRec) continue;
      const trimmed = stripExtraTrailingData(rawRec, extraFlags);
      const dec = decompressFn(trimmed);
      chunks.push(dec);
      totalBytes += dec.length;
    }
    if (!totalBytes) throw new Error("MOBI 正文解压内容为空");

    const fullBytes = new Uint8Array(totalBytes);
    let writePos = 0;
    for (const c of chunks) {
      fullBytes.set(c, writePos);
      writePos += c.length;
    }
    const rawHtml = decodeBytes(fullBytes, encodingCode);

    const title = exthMeta.title || headerTitle || pdb.pdbName || "未命名书籍";
    const author = exthMeta.authors.length ? exthMeta.authors.join(" / ") : "佚名";

    // 提取封面图
    let cover = "";
    const tryCoverRec = (recIdx) => {
      if (recIdx < 0 || recIdx >= pdb.numRecords) return "";
      const b = pdb.getRecord(recIdx);
      const mime = detectImageMime(b);
      return mime ? bytesToDataUrl(b, mime) : "";
    };
    if (firstImageIndex !== 0xffffffff && firstImageIndex < pdb.numRecords) {
      if (exthMeta.coverOffset >= 0 && exthMeta.coverOffset !== 0xffffffff) {
        cover = tryCoverRec(firstImageIndex + exthMeta.coverOffset);
      }
      if (!cover && exthMeta.thumbOffset >= 0 && exthMeta.thumbOffset !== 0xffffffff) {
        cover = tryCoverRec(firstImageIndex + exthMeta.thumbOffset);
      }
      if (!cover) {
        const scanEnd = Math.min(pdb.numRecords, firstImageIndex + 4);
        for (let idx = firstImageIndex; idx < scanEnd; idx++) {
          cover = tryCoverRec(idx);
          if (cover) break;
        }
      }
    }

    const { chapters, toc } = splitIntoChapters(rawHtml, fullBytes.length);
    if (!chapters.length) throw new Error("MOBI 正文目录为空");

    const spine = chapters.map((c) => ({ id: c.id, href: c.id, fullPath: c.id }));
    const blobUrls = [];
    const imageUrlCache = new Map();

    function resolveImageBlobUrl(oneBasedIndex) {
      if (firstImageIndex === 0xffffffff || !Number.isFinite(oneBasedIndex) || oneBasedIndex < 1) return "";
      const recIdx = firstImageIndex + oneBasedIndex - 1;
      if (imageUrlCache.has(recIdx)) return imageUrlCache.get(recIdx);
      const b = pdb.getRecord(recIdx);
      const mime = detectImageMime(b);
      if (!mime) return "";
      const url = URL.createObjectURL(new Blob([b], { type: mime }));
      blobUrls.push(url);
      imageUrlCache.set(recIdx, url);
      return url;
    }

    async function loadChapterHtml(chapterIndex) {
      const ch = chapters[chapterIndex];
      if (!ch) return "";
      const doc = new DOMParser().parseFromString(ch.html, "text/html");
      const body = doc.body;
      if (!body) return "<p>（章节解析失败）</p>";

      body.querySelectorAll("script, style, link, meta, iframe").forEach((n) => n.remove());

      // 解析 MOBI <img recindex="00001"> 及 KF8 kindle:embed:xxxx 图片引用
      body.querySelectorAll("img").forEach((img) => {
        const recAttr = img.getAttribute("recindex");
        const srcAttr = img.getAttribute("src") || "";
        let idx = NaN;
        if (recAttr && /^\d+$/.test(recAttr.trim())) {
          idx = parseInt(recAttr.trim(), 10);
        } else {
          const m = srcAttr.match(/^kindle:embed:([0-9a-z]+)/i);
          if (m) idx = parseInt(m[1], 32);
        }
        if (Number.isFinite(idx) && idx >= 1) {
          const blobUrl = resolveImageBlobUrl(idx);
          if (blobUrl) {
            img.setAttribute("src", blobUrl);
            img.removeAttribute("recindex");
            img.style.maxWidth = "100%";
            img.style.height = "auto";
            img.style.display = "block";
            img.style.margin = "12px auto";
            return;
          }
        }
        if (!srcAttr || /^kindle:/i.test(srcAttr)) img.remove();
      });

      // 清理破坏精排的内联样式与旧式 <font>/<center> 颜色属性
      body.querySelectorAll("[style]").forEach((el) => {
        el.style.color = "";
        el.style.backgroundColor = "";
        el.style.fontFamily = "";
        el.style.fontSize = "";
        el.style.lineHeight = "";
      });
      body.querySelectorAll("font").forEach((el) => {
        el.removeAttribute("color");
        el.removeAttribute("face");
        el.removeAttribute("size");
      });

      return body.innerHTML;
    }

    async function loadChapterPlainText(chapterIndex) {
      const ch = chapters[chapterIndex];
      if (!ch) return "";
      const doc = new DOMParser().parseFromString(ch.html, "text/html");
      return (doc.body ? doc.body.textContent : "").replace(/\s+/g, " ").trim();
    }

    function dispose() {
      imageUrlCache.clear();
      while (blobUrls.length) URL.revokeObjectURL(blobUrls.pop());
    }

    return { title, author, cover, spine, toc, loadChapterHtml, loadChapterPlainText, dispose };
  }

  window.FolioMobi = { isMobiBuffer, openMobiFromBuffer };
})();
