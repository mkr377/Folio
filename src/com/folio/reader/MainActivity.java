package com.folio.reader;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import android.provider.OpenableColumns;
import android.view.ActionMode;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

public class MainActivity extends Activity {
    private static final int REQ_PICK_EPUB = 1001;
    private static final String APP_ORIGIN = "https://folio.local";
    private static final String MOBILE_CHROME_UA =
            "Mozilla/5.0 (Linux; Android 10; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    private static final String ZLIB_DEFAULT_DOMAIN = "zh.declaude.ru";
    private static final String[] ZLIB_PRESET_DOMAINS = new String[]{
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
            "z-lib.fo"
    };
    private static final String[] ZLIB_AUTO_PROBE_CANDIDATES = new String[]{
            "zh.declaude.ru",
            "z-lib.by",
            "zlib.ch",
            "zliba.ru",
            "z-lib.gd",
            "z-library.sk",
            "1lib.sk",
            "z-lib.gl"
    };
    private static final Set<String> ZLIB_DEPRECATED_DOMAINS = new HashSet<>(Arrays.asList(
            "z-library.ec", "singlelogin.se", "z-lib.fm", "zh.z-lib.fm", "z-lib.org", "z-lib.is", "z-lib.io"
    ));
    private static final String[] ZLIB_COOKIE_SYNC_HOSTS = new String[]{
            "zh.declaude.ru", "z-library.sk", "zh.z-library.sk", "1lib.sk", "z-lib.gd", "zh.z-lib.gd"
    };
    private static final String BAIDU_PAN_UA = "pan.baidu.com";
    private static final int BAIDU_SLICE_BYTES = 4 * 1024 * 1024;

    private static String detectBookExtension(byte[] hdr, int len, long totalBytes) {
        if (totalBytes < 1024 || hdr == null || len < 2) return null;
        if (hdr[0] == 0x50 && hdr[1] == 0x4B) return ".epub";
        if (len >= 68) {
            String ident = new String(hdr, 60, 8, StandardCharsets.US_ASCII);
            if ("BOOKMOBI".equals(ident) || "TEXtREAd".equals(ident)) return ".mobi";
        }
        return null;
    }

    private File findLocalBookFile(String safeId) {
        File epub = new File(booksDir, safeId + ".epub");
        if (epub.exists() && epub.isFile()) return epub;
        File mobi = new File(booksDir, safeId + ".mobi");
        if (mobi.exists() && mobi.isFile()) return mobi;
        return null;
    }

    private void deleteOtherBookVariants(String safeId, String keepExt) {
        for (String ext : new String[]{".epub", ".mobi"}) {
            if (!ext.equals(keepExt)) {
                File old = new File(booksDir, safeId + ext);
                if (old.exists()) old.delete();
            }
        }
    }

    private static String md5Hex(byte[] data, int offset, int len) throws Exception {
        MessageDigest md = MessageDigest.getInstance("MD5");
        md.update(data, offset, len);
        byte[] digest = md.digest();
        StringBuilder sb = new StringBuilder(32);
        for (byte b : digest) sb.append(String.format(Locale.US, "%02x", b & 0xff));
        return sb.toString();
    }

    private static String baiduErrMsg(String stage, JSONObject j) {
        int errno = j.optInt("errno", j.optInt("error_code", -1));
        if (errno == -6 || errno == 110 || errno == 111) return "百度网盘授权已失效，请重新授权";
        if (errno == -10) return "百度网盘存储空间不足";
        if (errno == -9 || errno == 31066) return "网盘中未找到该文件";
        String msg = j.optString("errmsg", j.optString("error_msg", ""));
        return stage + "失败（errno=" + errno + (msg.isEmpty() ? "" : ", " + msg) + "）";
    }

    private static String readAllUtf8(InputStream is) throws IOException {
        if (is == null) return "";
        try (ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) != -1) bos.write(buf, 0, n);
            return bos.toString("UTF-8");
        }
    }

    private JSONObject baiduPostForm(String urlStr, Map<String, String> params) throws Exception {
        StringBuilder form = new StringBuilder();
        for (Map.Entry<String, String> e : params.entrySet()) {
            if (form.length() > 0) form.append('&');
            form.append(URLEncoder.encode(e.getKey(), "UTF-8"))
                    .append('=')
                    .append(URLEncoder.encode(e.getValue() == null ? "" : e.getValue(), "UTF-8"));
        }
        byte[] payload = form.toString().getBytes(StandardCharsets.UTF_8);
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(25000);
            conn.setDoOutput(true);
            conn.setRequestProperty("User-Agent", BAIDU_PAN_UA);
            conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
            conn.setRequestProperty("Content-Length", String.valueOf(payload.length));
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload);
            }
            int code = conn.getResponseCode();
            String resp = readAllUtf8(code >= 200 && code < 400 ? conn.getInputStream() : conn.getErrorStream());
            return new JSONObject(resp);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private String baiduUploadSlice(String encodedToken, String remotePath, String uploadId,
                                    int partSeq, byte[] data, int offset, int len) throws Exception {
        String urlStr = "https://d.pcs.baidu.com/rest/2.0/pcs/superfile2?method=upload"
                + "&access_token=" + encodedToken
                + "&type=tmpfile"
                + "&path=" + URLEncoder.encode(remotePath, "UTF-8")
                + "&uploadid=" + URLEncoder.encode(uploadId, "UTF-8")
                + "&partseq=" + partSeq;
        String boundary = "----FolioBaiduBoundary" + Long.toHexString(System.currentTimeMillis());
        byte[] head = ("--" + boundary + "\r\n"
                + "Content-Disposition: form-data; name=\"file\"; filename=\"part" + partSeq + "\"\r\n"
                + "Content-Type: application/octet-stream\r\n\r\n").getBytes(StandardCharsets.UTF_8);
        byte[] tail = ("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8);

        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(180000);
            conn.setDoOutput(true);
            conn.setFixedLengthStreamingMode(head.length + len + tail.length);
            conn.setRequestProperty("User-Agent", BAIDU_PAN_UA);
            conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(head);
                os.write(data, offset, len);
                os.write(tail);
                os.flush();
            }
            int code = conn.getResponseCode();
            String resp = readAllUtf8(code >= 200 && code < 400 ? conn.getInputStream() : conn.getErrorStream());
            JSONObject j = new JSONObject(resp);
            if (j.has("error_code") && j.optInt("error_code", 0) != 0) {
                throw new IOException(baiduErrMsg("分片上传", j));
            }
            String serverMd5 = j.optString("md5", "");
            if (serverMd5.isEmpty()) throw new IOException("分片上传未返回校验 MD5（HTTP " + code + "）");
            return serverMd5;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private JSONObject baiduUploadSync(String accessToken, String remotePath, File srcFile, byte[] memBytes) throws Exception {
        if (accessToken == null || accessToken.trim().isEmpty()) {
            throw new IOException("尚未完成百度网盘授权");
        }
        String path = (remotePath == null || remotePath.trim().isEmpty()) ? "/apps/Folio/folio_sync.json" : remotePath.trim();
        if (!path.startsWith("/")) path = "/" + path;
        long totalSize = srcFile != null ? srcFile.length() : (memBytes != null ? memBytes.length : 0);
        if (totalSize <= 0) throw new IOException("待上传文件内容为空");

        // 1. 计算每片（4MB）MD5 列表
        List<String> blockMd5s = new ArrayList<>();
        if (srcFile != null) {
            byte[] buf = new byte[(int) Math.min(BAIDU_SLICE_BYTES, Math.max(4096, totalSize))];
            try (FileInputStream fis = new FileInputStream(srcFile)) {
                while (true) {
                    int filled = 0;
                    while (filled < buf.length) {
                        int n = fis.read(buf, filled, buf.length - filled);
                        if (n == -1) break;
                        filled += n;
                    }
                    if (filled <= 0) break;
                    blockMd5s.add(md5Hex(buf, 0, filled));
                }
            }
        } else {
            for (int off = 0; off < memBytes.length; off += BAIDU_SLICE_BYTES) {
                int len = Math.min(BAIDU_SLICE_BYTES, memBytes.length - off);
                blockMd5s.add(md5Hex(memBytes, off, len));
            }
        }

        JSONArray blockArr = new JSONArray(blockMd5s);
        String encodedToken = URLEncoder.encode(accessToken.trim(), "UTF-8");

        // 2. precreate 预上传
        Map<String, String> preParams = new HashMap<>();
        preParams.put("path", path);
        preParams.put("size", String.valueOf(totalSize));
        preParams.put("isdir", "0");
        preParams.put("autoinit", "1");
        preParams.put("rtype", "3");
        preParams.put("block_list", blockArr.toString());
        JSONObject preRes = baiduPostForm(
                "https://pan.baidu.com/rest/2.0/xpan/file?method=precreate&access_token=" + encodedToken,
                preParams
        );
        if (preRes.optInt("errno", -1) != 0) {
            throw new IOException(baiduErrMsg("预上传", preRes));
        }

        // 秒传命中时直接完成
        if (preRes.optInt("return_type", 1) == 2 && preRes.has("info")) {
            JSONObject info = preRes.optJSONObject("info");
            JSONObject out = new JSONObject();
            out.put("path", info != null ? info.optString("path", path) : path);
            out.put("size", totalSize);
            out.put("fs_id", info != null ? info.optLong("fs_id", 0) : 0);
            out.put("rapid", true);
            return out;
        }

        String uploadId = preRes.optString("uploadid", "");
        if (uploadId.isEmpty()) throw new IOException("百度网盘预上传未返回 uploadid");

        // 3. 分片上传（superfile2）
        List<String> uploadedMd5s = new ArrayList<>(blockMd5s);
        if (srcFile != null) {
            byte[] buf = new byte[(int) Math.min(BAIDU_SLICE_BYTES, Math.max(4096, totalSize))];
            try (FileInputStream fis = new FileInputStream(srcFile)) {
                int partSeq = 0;
                while (partSeq < blockMd5s.size()) {
                    int filled = 0;
                    while (filled < buf.length) {
                        int n = fis.read(buf, filled, buf.length - filled);
                        if (n == -1) break;
                        filled += n;
                    }
                    if (filled <= 0) break;
                    String md5 = baiduUploadSlice(encodedToken, path, uploadId, partSeq, buf, 0, filled);
                    uploadedMd5s.set(partSeq, md5);
                    partSeq++;
                }
            }
        } else {
            int partSeq = 0;
            for (int off = 0; off < memBytes.length; off += BAIDU_SLICE_BYTES) {
                int len = Math.min(BAIDU_SLICE_BYTES, memBytes.length - off);
                String md5 = baiduUploadSlice(encodedToken, path, uploadId, partSeq, memBytes, off, len);
                uploadedMd5s.set(partSeq, md5);
                partSeq++;
            }
        }

        // 4. create 合并文件（rtype=3 覆盖同名文件）
        Map<String, String> createParams = new HashMap<>();
        createParams.put("path", path);
        createParams.put("size", String.valueOf(totalSize));
        createParams.put("isdir", "0");
        createParams.put("rtype", "3");
        createParams.put("uploadid", uploadId);
        createParams.put("block_list", new JSONArray(uploadedMd5s).toString());
        JSONObject createRes = baiduPostForm(
                "https://pan.baidu.com/rest/2.0/xpan/file?method=create&access_token=" + encodedToken,
                createParams
        );
        if (createRes.optInt("errno", -1) != 0) {
            throw new IOException(baiduErrMsg("创建文件", createRes));
        }

        JSONObject out = new JSONObject();
        out.put("path", createRes.optString("path", path));
        out.put("size", createRes.optLong("size", totalSize));
        out.put("fs_id", createRes.optLong("fs_id", 0));
        return out;
    }

    private JSONObject baiduGetJson(String urlStr) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(20000);
            conn.setRequestProperty("User-Agent", BAIDU_PAN_UA);
            int code = conn.getResponseCode();
            String resp = readAllUtf8(code >= 200 && code < 400 ? conn.getInputStream() : conn.getErrorStream());
            return new JSONObject(resp);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static class BaiduDirCacheEntry {
        final long ts;
        final Map<String, Long> map;
        BaiduDirCacheEntry(long ts, Map<String, Long> map) {
            this.ts = ts;
            this.map = map;
        }
    }

    private final ConcurrentHashMap<String, BaiduDirCacheEntry> baiduDirCache = new ConcurrentHashMap<>();

    private long resolveBaiduFsId(String dir, String targetName, String fullPath, String safeId, String encodedToken, boolean forceRefresh) throws Exception {
        long now = System.currentTimeMillis();
        if (!forceRefresh) {
            BaiduDirCacheEntry cached = baiduDirCache.get(dir);
            if (cached != null && now - cached.ts < 60000L) {
                Long fid = cached.map.get(targetName);
                if (fid == null) fid = cached.map.get(fullPath);
                if (fid == null) fid = cached.map.get(safeId + ".epub");
                if (fid == null) fid = cached.map.get(safeId + ".mobi");
                if (fid != null && fid != 0L) return fid;
            }
        }
        String listUrl = "https://pan.baidu.com/rest/2.0/xpan/file?method=list"
                + "&dir=" + URLEncoder.encode(dir, "UTF-8")
                + "&limit=1000&access_token=" + encodedToken;
        JSONObject listJson = baiduGetJson(listUrl);
        if (listJson.optInt("errno", -1) != 0) {
            throw new IOException(baiduErrMsg("查找网盘书籍", listJson));
        }
        JSONArray list = listJson.optJSONArray("list");
        Map<String, Long> map = new HashMap<>();
        long fsId = 0;
        if (list != null) {
            for (int i = 0; i < list.length(); i++) {
                JSONObject item = list.optJSONObject(i);
                if (item == null) continue;
                long fid = item.optLong("fs_id", 0);
                if (fid == 0) continue;
                String fn = item.optString("server_filename", "");
                String fp = item.optString("path", "");
                if (!fn.isEmpty()) map.put(fn, fid);
                if (!fp.isEmpty()) map.put(fp, fid);
                if (fsId == 0 && (targetName.equals(fn) || fullPath.equals(fp))) {
                    fsId = fid;
                }
            }
        }
        baiduDirCache.put(dir, new BaiduDirCacheEntry(now, map));
        if (fsId == 0) {
            Long f1 = map.get(safeId + ".epub");
            Long f2 = map.get(safeId + ".mobi");
            if (f1 != null && f1 != 0) fsId = f1;
            else if (f2 != null && f2 != 0) fsId = f2;
        }
        return fsId;
    }

    private int streamBaiduRangeSegment(
            String startUrl,
            long startPos,
            long endPos,
            final RandomAccessFile sharedRaf,
            final Object writeLock,
            final long[] segCursors,
            final int segIdx,
            final AtomicLong downloaded,
            final long totalSize,
            final AtomicInteger lastPct,
            final AtomicLong lastEmitMs,
            final String safeId
    ) {
        HttpURLConnection c = null;
        int code = 0;
        try {
            String cur = startUrl;
            for (int hop = 0; hop < 6; hop++) {
                c = (HttpURLConnection) new URL(cur).openConnection();
                c.setConnectTimeout(15000);
                c.setReadTimeout(60000);
                c.setInstanceFollowRedirects(false);
                c.setRequestProperty("User-Agent", BAIDU_PAN_UA);
                c.setRequestProperty("Range", "bytes=" + startPos + "-" + endPos);
                code = c.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = c.getHeaderField("Location");
                    c.disconnect();
                    c = null;
                    if (loc == null || loc.isEmpty()) break;
                    cur = new URL(new URL(cur), loc).toString();
                    continue;
                }
                break;
            }
            if (c != null && (code == 206 || (code == 200 && startPos == 0))) {
                try (InputStream is = c.getInputStream()) {
                    byte[] buf = new byte[32768];
                    int n;
                    while ((n = is.read(buf)) != -1) {
                        int take;
                        long writePos;
                        long doneNow;
                        synchronized (writeLock) {
                            writePos = segCursors[segIdx];
                            long remain = endPos - writePos + 1;
                            if (remain <= 0) break;
                            take = (int) Math.min(n, remain);
                            sharedRaf.seek(writePos);
                            sharedRaf.write(buf, 0, take);
                            segCursors[segIdx] = writePos + take;
                            doneNow = downloaded.addAndGet(take);
                        }
                        int pct = (int) Math.min(99, (doneNow * 100L) / totalSize);
                        long now = System.currentTimeMillis();
                        if (pct != lastPct.get() && (now - lastEmitMs.get() >= 80L || pct == 99)) {
                            lastPct.set(pct);
                            lastEmitMs.set(now);
                            notifyDownloadProgress(safeId, pct);
                        }
                        if (writePos + take > endPos) break;
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.disconnect();
        }
        return code;
    }

    private String probeBaiduDirectUrl(String initialUrl, long[] outTotalSize) {
        HttpURLConnection probeConn = null;
        String finalUrl = initialUrl;
        try {
            for (int hop = 0; hop < 8; hop++) {
                probeConn = (HttpURLConnection) new URL(finalUrl).openConnection();
                probeConn.setConnectTimeout(12000);
                probeConn.setReadTimeout(12000);
                probeConn.setInstanceFollowRedirects(false);
                probeConn.setRequestProperty("User-Agent", BAIDU_PAN_UA);
                probeConn.setRequestProperty("Range", "bytes=0-0");
                int code = probeConn.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = probeConn.getHeaderField("Location");
                    probeConn.disconnect();
                    probeConn = null;
                    if (loc == null || loc.isEmpty()) return null;
                    finalUrl = new URL(new URL(finalUrl), loc).toString();
                    continue;
                }
                if (code == 206) {
                    String cr = probeConn.getHeaderField("Content-Range");
                    if (cr != null && cr.contains("/") && outTotalSize != null && outTotalSize.length > 0) {
                        try {
                            long parsed = Long.parseLong(cr.substring(cr.lastIndexOf('/') + 1).trim());
                            if (parsed > 0) outTotalSize[0] = parsed;
                        } catch (Exception ignored) {}
                    }
                    return finalUrl;
                }
                return null;
            }
        } catch (Exception ignored) {
            return null;
        } finally {
            if (probeConn != null) probeConn.disconnect();
        }
        return null;
    }

    private boolean tryParallelRangeDownloadBaidu(String initialUrl, long hintedSize, File tmp, final String safeId, final long fsId, final String encodedToken) {
        long[] sizeBox = new long[]{hintedSize};
        String probedUrl = probeBaiduDirectUrl(initialUrl, sizeBox);
        final long totalSize = sizeBox[0];
        if (probedUrl == null || totalSize < 256L * 1024L) return false;

        // 整书仅切 2~3 个大段（20MB 全程仅发 3 次 Range 请求，避免高频切片风控），流式写盘 + 字节级断点续传
        int segCount = (int) Math.min(3L, Math.max(2L, totalSize / (512L * 1024L)));
        long segSize = (totalSize + segCount - 1L) / segCount;
        final List<long[]> segBounds = new ArrayList<>();
        for (long off = 0; off < totalSize; ) {
            long end = Math.min(totalSize - 1, off + segSize - 1);
            segBounds.add(new long[]{off, end});
            off = end + 1;
        }
        final int actualSegs = segBounds.size();
        if (actualSegs < 2) return false;

        final long[] segCursors = new long[actualSegs];
        final long[] segEnds = new long[actualSegs];
        for (int i = 0; i < actualSegs; i++) {
            segCursors[i] = segBounds.get(i)[0];
            segEnds[i] = segBounds.get(i)[1];
        }

        RandomAccessFile raf = null;
        ExecutorService pool = Executors.newFixedThreadPool(actualSegs);
        try {
            raf = new RandomAccessFile(tmp, "rw");
            raf.setLength(totalSize);
            final RandomAccessFile sharedRaf = raf;
            final Object writeLock = new Object();
            final Object urlLock = new Object();
            final String[] activeUrlBox = new String[]{probedUrl};
            final String[] activeDlinkBox = new String[]{initialUrl};
            final long[] lastRefreshBox = new long[]{0L};
            final AtomicLong downloaded = new AtomicLong(0);
            final AtomicInteger lastPct = new AtomicInteger(-1);
            final AtomicLong lastEmitMs = new AtomicLong(0);
            final AtomicInteger throttleHits = new AtomicInteger(0);
            final AtomicBoolean stopParallel = new AtomicBoolean(false);
            final CountDownLatch latch = new CountDownLatch(actualSegs);

            final Runnable refreshDirect = () -> {
                long now = System.currentTimeMillis();
                String dlToProbe;
                synchronized (urlLock) {
                    if (now - lastRefreshBox[0] < 4000L) return;
                    lastRefreshBox[0] = now;
                    dlToProbe = activeDlinkBox[0];
                }
                try {
                    String metaUrl = "https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas"
                            + "&fsids=" + URLEncoder.encode("[" + fsId + "]", "UTF-8")
                            + "&dlink=1&access_token=" + encodedToken;
                    JSONObject mj = baiduGetJson(metaUrl);
                    JSONArray ml = mj.optJSONArray("list");
                    if (mj.optInt("errno", -1) == 0 && ml != null && ml.length() > 0 && ml.optJSONObject(0) != null) {
                        String freshDl = ml.optJSONObject(0).optString("dlink", "");
                        if (!freshDl.isEmpty()) {
                            dlToProbe = freshDl + (freshDl.contains("?") ? "&" : "?") + "access_token=" + encodedToken;
                            synchronized (urlLock) {
                                activeDlinkBox[0] = dlToProbe;
                            }
                        }
                    }
                } catch (Exception ignored) {}
                String nextDirect = probeBaiduDirectUrl(dlToProbe, null);
                if (nextDirect != null && !nextDirect.isEmpty()) {
                    synchronized (urlLock) {
                        activeUrlBox[0] = nextDirect;
                    }
                }
            };

            // 阶段 1：4 段并发长流写盘（任何字节断流均从当前游标无缝续传，限流时平滑降级为阶段 2 单连接续传）
            for (int seg = 0; seg < actualSegs; seg++) {
                final int segIdx = seg;
                pool.execute(() -> {
                    try {
                        int consecutiveStalls = 0;
                        for (int attempt = 0; attempt < 5; attempt++) {
                            long beforePos;
                            synchronized (writeLock) { beforePos = segCursors[segIdx]; }
                            if (beforePos > segEnds[segIdx] || stopParallel.get()) return;

                            if (attempt > 0) {
                                try { Thread.sleep(Math.min(3000L, 800L * attempt)); } catch (InterruptedException ignored) {}
                                if (attempt >= 2) refreshDirect.run();
                            }
                            String u;
                            synchronized (urlLock) { u = activeUrlBox[0]; }
                            int code = streamBaiduRangeSegment(
                                    u, beforePos, segEnds[segIdx], sharedRaf, writeLock,
                                    segCursors, segIdx, downloaded, totalSize, lastPct, lastEmitMs, safeId
                            );

                            long afterPos;
                            synchronized (writeLock) { afterPos = segCursors[segIdx]; }
                            if (afterPos > segEnds[segIdx]) return;

                            if (afterPos > beforePos) {
                                consecutiveStalls = 0;
                            } else {
                                consecutiveStalls++;
                                if (code == 403 || code == 429 || code == 503) {
                                    refreshDirect.run();
                                }
                                if (code == 403 || code == 429 || consecutiveStalls >= 2) {
                                    if (throttleHits.incrementAndGet() >= 2) {
                                        stopParallel.set(true);
                                    }
                                    return;
                                }
                            }
                        }
                    } catch (Exception e) {
                        stopParallel.set(true);
                    } finally {
                        latch.countDown();
                    }
                });
            }
            latch.await();

            // 阶段 2：单连接字节级断点续传补完剩余区段（绝不清空已下内容、进度绝不回 0%）
            boolean hasRemaining = false;
            for (int i = 0; i < actualSegs; i++) {
                if (segCursors[i] <= segEnds[i]) { hasRemaining = true; break; }
            }
            if (hasRemaining) {
                synchronized (urlLock) { lastRefreshBox[0] = 0L; }
                refreshDirect.run();
                for (int segIdx = 0; segIdx < actualSegs; segIdx++) {
                    int stallCount = 0;
                    while (segCursors[segIdx] <= segEnds[segIdx]) {
                        long beforePos = segCursors[segIdx];
                        String u;
                        synchronized (urlLock) { u = activeUrlBox[0]; }
                        int code = streamBaiduRangeSegment(
                                u, beforePos, segEnds[segIdx], sharedRaf, writeLock,
                                segCursors, segIdx, downloaded, totalSize, lastPct, lastEmitMs, safeId
                        );
                        if (segCursors[segIdx] > segEnds[segIdx]) break;
                        if (segCursors[segIdx] > beforePos) {
                            stallCount = 0;
                            try { Thread.sleep(400L); } catch (InterruptedException ignored) {}
                        } else {
                            stallCount++;
                            Log.d("FolioBaidu", "rescue stall seg=" + segIdx + " pos=" + beforePos + "/" + segEnds[segIdx] + " code=" + code + " count=" + stallCount);
                            if (stallCount >= 8) {
                                raf.close();
                                raf = null;
                                tmp.delete();
                                return false;
                            }
                            try { Thread.sleep(Math.min(5000L, 1000L * stallCount)); } catch (InterruptedException ignored) {}
                            if (stallCount >= 2 || code == 403 || code == 429) {
                                synchronized (urlLock) { lastRefreshBox[0] = 0L; }
                                refreshDirect.run();
                            }
                        }
                    }
                }
            }

            raf.close();
            raf = null;
            if (downloaded.get() < totalSize) {
                tmp.delete();
                return false;
            }
            return true;
        } catch (Exception e) {
            tmp.delete();
            return false;
        } finally {
            pool.shutdownNow();
            if (raf != null) {
                try { raf.close(); } catch (Exception ignored) {}
            }
        }
    }

    private JSONObject baiduDownloadBookSync(String accessToken, String remotePath, final String safeId) throws Exception {
        if (accessToken == null || accessToken.trim().isEmpty()) {
            throw new IOException("尚未完成百度网盘授权");
        }
        String path = (remotePath == null ? "" : remotePath.trim());
        if (path.isEmpty() || !path.startsWith("/")) {
            throw new IOException("缺少有效的网盘文件路径");
        }
        String encodedToken = URLEncoder.encode(accessToken.trim(), "UTF-8");
        int slash = path.lastIndexOf('/');
        String dir = slash > 0 ? path.substring(0, slash) : "/";
        String targetName = path.substring(slash + 1);

        // 1. 优先命中 60 秒目录缓存获取 fs_id
        long fsId = resolveBaiduFsId(dir, targetName, path, safeId, encodedToken, false);
        if (fsId == 0) {
            fsId = resolveBaiduFsId(dir, targetName, path, safeId, encodedToken, true);
        }
        if (fsId == 0) {
            throw new IOException("网盘中未找到该书籍文件（可能已被删除或尚未上传完成）");
        }

        // 2. 获取 dlink（若缓存 fs_id 失效则强刷一次目录重试）
        String metaUrl = "https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas"
                + "&fsids=" + URLEncoder.encode("[" + fsId + "]", "UTF-8")
                + "&dlink=1&access_token=" + encodedToken;
        JSONObject metaJson = baiduGetJson(metaUrl);
        JSONArray metaList = metaJson.optJSONArray("list");
        String dlink = (metaJson.optInt("errno", -1) == 0 && metaList != null && metaList.length() > 0 && metaList.optJSONObject(0) != null)
                ? metaList.optJSONObject(0).optString("dlink", "") : "";
        if (dlink.isEmpty()) {
            fsId = resolveBaiduFsId(dir, targetName, path, safeId, encodedToken, true);
            if (fsId == 0) throw new IOException("网盘中未找到该书籍文件（可能已被删除或尚未上传完成）");
            metaUrl = "https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas"
                    + "&fsids=" + URLEncoder.encode("[" + fsId + "]", "UTF-8")
                    + "&dlink=1&access_token=" + encodedToken;
            metaJson = baiduGetJson(metaUrl);
            if (metaJson.optInt("errno", -1) != 0) {
                throw new IOException(baiduErrMsg("获取网盘直链", metaJson));
            }
            metaList = metaJson.optJSONArray("list");
            dlink = (metaList != null && metaList.length() > 0 && metaList.optJSONObject(0) != null)
                    ? metaList.optJSONObject(0).optString("dlink", "") : "";
        }
        if (dlink.isEmpty()) throw new IOException("未获取到百度网盘下载链接");
        long hintedSize = (metaList != null && metaList.length() > 0 && metaList.optJSONObject(0) != null)
                ? metaList.optJSONObject(0).optLong("size", 0) : 0;

        // 3. 优先尝试 4 并发 Range 分片 + 断点补洞下载；不适用或彻底失败时回落单连接流式下载
        String currentUrl = dlink + (dlink.contains("?") ? "&" : "?") + "access_token=" + encodedToken;
        File tmp = new File(booksDir, safeId + ".part");
        if (tryParallelRangeDownloadBaidu(currentUrl, hintedSize, tmp, safeId, fsId, encodedToken)) {
            byte[] header = new byte[68];
            int headerLen = 0;
            long total = tmp.length();
            try (FileInputStream fis = new FileInputStream(tmp)) {
                headerLen = Math.max(0, fis.read(header));
            }
            String ext = detectBookExtension(header, headerLen, total);
            if (ext != null) {
                File out = new File(booksDir, safeId + ext);
                deleteOtherBookVariants(safeId, ext);
                if (out.exists()) out.delete();
                tmp.renameTo(out);
                JSONObject res = new JSONObject();
                res.put("id", safeId);
                res.put("format", ext.substring(1));
                res.put("size", total);
                res.put("url", APP_ORIGIN + "/books/" + safeId + ext);
                return res;
            }
            tmp.delete();
        }

        HttpURLConnection conn = null;
        try {
            int code = 0;
            for (int hop = 0; hop < 8; hop++) {
                conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(120000);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestProperty("User-Agent", BAIDU_PAN_UA);
                code = conn.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (loc == null || loc.isEmpty()) break;
                    currentUrl = new URL(new URL(currentUrl), loc).toString();
                    continue;
                }
                break;
            }
            if (code < 200 || code >= 300 || conn == null) {
                throw new IOException("网盘下载响应异常 HTTP " + code);
            }
            long totalLen = conn.getContentLengthLong();
            long total = 0;
            int lastPct = -1;
            long lastEmit = 0;
            byte[] header = new byte[68];
            int headerLen = 0;
            try (InputStream is = conn.getInputStream();
                 OutputStream os = new FileOutputStream(tmp)) {
                byte[] buf = new byte[32768];
                int n;
                while ((n = is.read(buf)) != -1) {
                    if (headerLen < header.length) {
                        int take = Math.min(header.length - headerLen, n);
                        System.arraycopy(buf, 0, header, headerLen, take);
                        headerLen += take;
                    }
                    os.write(buf, 0, n);
                    total += n;
                    if (totalLen > 0) {
                        int pct = (int) Math.min(99, (total * 100L) / totalLen);
                        long now = System.currentTimeMillis();
                        if (pct != lastPct && now - lastEmit >= 80) {
                            lastPct = pct;
                            lastEmit = now;
                            notifyDownloadProgress(safeId, pct);
                        }
                    } else {
                        long now = System.currentTimeMillis();
                        if (now - lastEmit >= 180) {
                            lastEmit = now;
                            int est = (int) Math.min(92, 15 + (total * 77L) / (total + 512L * 1024L));
                            if (est != lastPct) {
                                lastPct = est;
                                notifyDownloadProgress(safeId, est);
                            }
                        }
                    }
                }
            }
            String ext = detectBookExtension(header, headerLen, total);
            if (ext == null) {
                tmp.delete();
                throw new IOException("网盘下载的文件不是有效的 EPUB 或 MOBI 格式");
            }
            File out = new File(booksDir, safeId + ext);
            deleteOtherBookVariants(safeId, ext);
            if (out.exists()) out.delete();
            tmp.renameTo(out);
            JSONObject res = new JSONObject();
            res.put("id", safeId);
            res.put("format", ext.substring(1));
            res.put("size", total);
            res.put("url", APP_ORIGIN + "/books/" + safeId + ext);
            return res;
        } catch (Exception e) {
            if (tmp.exists()) tmp.delete();
            throw e;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private WebView webView;
    private File booksDir;
    private File storeDir;
    private ExecutorService executor;
    private volatile boolean volumePagingEnabled = true;
    private volatile boolean readingImmersive = false;
    private volatile boolean webInputFocused = false;
    private volatile String pendingImportTargetBookId = "";

    private boolean shouldSuppressSelectionMenu() {
        return readingImmersive && !webInputFocused;
    }

    private void syncSelectionMenuSuppression() {
        if (webView instanceof FolioWebView) {
            ((FolioWebView) webView).suppressSelectionMenu = shouldSuppressSelectionMenu();
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        booksDir = new File(getFilesDir(), "books");
        storeDir = new File(getFilesDir(), "store");
        if (!booksDir.exists()) booksDir.mkdirs();
        if (!storeDir.exists()) storeDir.mkdirs();
        executor = Executors.newCachedThreadPool();

        webView = new FolioWebView(this);
        webView.setBackgroundColor(Color.parseColor("#F7F6F2"));
        setContentView(webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setDatabaseEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                if (cm != null && cm.message() != null) {
                    Log.d("FolioZlib", "JS[" + cm.lineNumber() + "]: " + cm.message());
                }
                return super.onConsoleMessage(cm);
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && "https".equals(uri.getScheme()) && "folio.local".equals(uri.getHost())) {
                    String path = uri.getPath();
                    if (path == null) return null;
                    if (path.startsWith("/app/")) {
                        return serveAsset("web/" + path.substring(5));
                    }
                    if (path.startsWith("/books/")) {
                        return serveBookFile(path.substring(7));
                    }
                    if ("/cover".equals(path)) {
                        return serveCoverProxy(uri.getQueryParameter("url"));
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                if ("folio".equals(uri.getScheme())) {
                    dispatchOAuth(uri.toString());
                    return true;
                }
                if ("https".equals(uri.getScheme()) && "folio.local".equals(uri.getHost())) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                }
                return true;
            }
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                syncZlibCookiesFromManager();
            }
        });

        applyThemeColors("#F7F6F2", "#FFFFFF", true);
        setupEdgeToEdge();
        webView.loadUrl(APP_ORIGIN + "/app/index.html");
        handleIncomingIntent(getIntent());
    }

    private void setupEdgeToEdge() {
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams lp = w.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            w.setAttributes(lp);
        }
        w.setStatusBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 30) {
            w.setDecorFitsSystemWindows(false);
        } else {
            View decor = w.getDecorView();
            decor.setSystemUiVisibility(decor.getSystemUiVisibility()
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null) return;
        if ("folio".equals(data.getScheme())) {
            dispatchOAuth(data.toString());
        } else if (ContentResolver.SCHEME_CONTENT.equals(data.getScheme())
                || ContentResolver.SCHEME_FILE.equals(data.getScheme())) {
            importUriAsync(data);
        }
    }

    private boolean isZlibDeprecated(String host) {
        if (host == null) return true;
        String h = host.trim().toLowerCase(Locale.US);
        return h.isEmpty() || ZLIB_DEPRECATED_DOMAINS.contains(h);
    }

    private String sanitizeZlibDomain(String input) {
        if (input == null) return ZLIB_DEFAULT_DOMAIN;
        String s = input.trim().toLowerCase(Locale.US)
                .replaceAll("^https?://", "")
                .replaceAll("/.*$", "")
                .replaceAll(":\\d+$", "")
                .replaceAll("^www\\.", "");
        if (!s.matches("^[a-z0-9.-]+\\.[a-z]{2,}$") || ZLIB_DEPRECATED_DOMAINS.contains(s)) {
            return ZLIB_DEFAULT_DOMAIN;
        }
        return s;
    }

    private String readStoredZlibDomain() {
        try {
            File f = new File(storeDir, "zlibrary_config.json");
            if (!f.exists()) return "";
            String raw;
            try (FileInputStream fis = new FileInputStream(f);
                 ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[4096];
                int n;
                while ((n = fis.read(buf)) != -1) bos.write(buf, 0, n);
                raw = bos.toString("UTF-8");
            }
            JSONObject cfg = new JSONObject(raw);
            String d = cfg.optString("domain", "").trim().toLowerCase(Locale.US);
            if (!d.isEmpty() && !ZLIB_DEPRECATED_DOMAINS.contains(d)) return d;
        } catch (Exception ignored) {}
        return "";
    }

    private String readSnippet(InputStream is, int maxBytes) {
        if (is == null) return "";
        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[2048];
            int total = 0;
            int n;
            while (total < maxBytes && (n = is.read(buf, 0, Math.min(buf.length, maxBytes - total))) != -1) {
                bos.write(buf, 0, n);
                total += n;
            }
            return bos.toString("UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    private JSONObject probeZlibDomainSync(String rawDomain) {
        long start = System.currentTimeMillis();
        JSONObject out = new JSONObject();
        String input = rawDomain == null ? "" : rawDomain.trim().toLowerCase(Locale.US)
                .replaceAll("^https?://", "").replaceAll("/.*$", "").replaceAll(":\\d+$", "").replaceAll("^www\\.", "");
        try {
            out.put("input", input);
            out.put("ok", false);
            if (!input.matches("^[a-z0-9.-]+\\.[a-z]{2,}$") || ZLIB_DEPRECATED_DOMAINS.contains(input)) {
                out.put("error", "域名已失效或格式不正确");
                return out;
            }
            String currentUrl = "https://" + input + "/";
            String finalHost = input;
            int homeCode = 0;
            String homeBody = "";
            String zBackend = "";
            String serverHdr = "";
            HttpURLConnection conn = null;
            try {
                for (int hop = 0; hop < 6; hop++) {
                    conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                    conn.setRequestMethod("GET");
                    conn.setConnectTimeout(4500);
                    conn.setReadTimeout(5000);
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestProperty("User-Agent", MOBILE_CHROME_UA);
                    conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,*/*;q=0.8");
                    homeCode = conn.getResponseCode();
                    if (homeCode == 301 || homeCode == 302 || homeCode == 303 || homeCode == 307 || homeCode == 308) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        conn = null;
                        if (loc == null || loc.isEmpty()) break;
                        String nextUrl = new URL(new URL(currentUrl), loc).toString();
                        if (nextUrl.equals(currentUrl)) break;
                        currentUrl = nextUrl;
                        String h = Uri.parse(currentUrl).getHost();
                        if (h != null && !h.isEmpty()) finalHost = h.toLowerCase(Locale.US);
                        continue;
                    }
                    zBackend = conn.getHeaderField("X-Zbackend");
                    serverHdr = conn.getHeaderField("Server");
                    InputStream is = (homeCode >= 200 && homeCode < 400) ? conn.getInputStream() : conn.getErrorStream();
                    homeBody = readSnippet(is, 12288);
                    break;
                }
            } finally {
                if (conn != null) conn.disconnect();
            }

            if (finalHost.isEmpty() || ZLIB_DEPRECATED_DOMAINS.contains(finalHost)) {
                out.put("error", "跳转到了已失效域名");
                return out;
            }
            String lowBody = homeBody == null ? "" : homeBody.toLowerCase(Locale.US);
            if (lowBody.contains("suspected phishing") || lowBody.contains("domain seized")
                    || (homeCode == 403 && !lowBody.contains("diamwall") && !lowBody.contains("just a moment"))) {
                out.put("error", "首页被拦截或标记为失效（HTTP " + homeCode + "）");
                return out;
            }

            boolean apiOk = false;
            HttpURLConnection apiConn = null;
            try {
                apiConn = (HttpURLConnection) new URL("https://" + finalHost + "/eapi/info/ok").openConnection();
                apiConn.setRequestMethod("GET");
                apiConn.setConnectTimeout(3500);
                apiConn.setReadTimeout(4000);
                apiConn.setInstanceFollowRedirects(false);
                apiConn.setRequestProperty("User-Agent", MOBILE_CHROME_UA);
                int apiCode = apiConn.getResponseCode();
                if (apiCode == 200) {
                    String apiBody = readSnippet(apiConn.getInputStream(), 1024);
                    if (apiBody.contains("\"success\":1")) apiOk = true;
                }
            } catch (Exception ignored) {
            } finally {
                if (apiConn != null) apiConn.disconnect();
            }

            boolean looksLikeZlib = apiOk
                    || (zBackend != null && !zBackend.isEmpty())
                    || lowBody.contains("z-library")
                    || lowBody.contains("z-bookcard")
                    || lowBody.contains("checking your browser")
                    || lowBody.contains("diamwall")
                    || (serverHdr != null && serverHdr.toLowerCase(Locale.US).contains("diamwall"));

            if (!looksLikeZlib || homeCode <= 0 || homeCode == 404 || homeCode == 526 || homeCode == 525 || homeCode == 522) {
                out.put("error", "非有效 Z-Library 站点（HTTP " + homeCode + "）");
                return out;
            }

            out.put("ok", true);
            out.put("host", finalHost);
            out.put("redirected", !finalHost.equalsIgnoreCase(input));
            out.put("apiDirect", apiOk);
            out.put("homeStatus", homeCode);
            out.put("latencyMs", System.currentTimeMillis() - start);
            return out;
        } catch (Exception e) {
            try {
                out.put("error", e.getMessage() == null ? "连接失败" : e.getMessage());
                out.put("latencyMs", System.currentTimeMillis() - start);
            } catch (Exception ignored) {}
            return out;
        }
    }

    private void findFirstWorkingZlibDomainAsync(final String preferredHost, final java.util.function.Consumer<JSONObject> callback) {
        final LinkedHashSet<String> candidates = new LinkedHashSet<>();
        String pref = sanitizeZlibDomain(preferredHost);
        if (!pref.isEmpty()) candidates.add(pref);
        String stored = readStoredZlibDomain();
        if (!stored.isEmpty()) candidates.add(stored);
        for (String d : ZLIB_AUTO_PROBE_CANDIDATES) candidates.add(d);

        final List<String> list = new ArrayList<>(candidates);
        final AtomicBoolean done = new AtomicBoolean(false);
        final int[] remaining = new int[]{list.size()};

        for (final String candidate : list) {
            executor.execute(() -> {
                JSONObject res = probeZlibDomainSync(candidate);
                boolean ok = res.optBoolean("ok", false);
                if (ok && done.compareAndSet(false, true)) {
                    runOnUiThread(() -> callback.accept(res));
                    return;
                }
                synchronized (remaining) {
                    remaining[0]--;
                    if (remaining[0] <= 0 && done.compareAndSet(false, true)) {
                        runOnUiThread(() -> callback.accept(null));
                    }
                }
            });
        }
    }

    private void notifyZlibDomainChanged(final String host) {
        if (host == null || host.isEmpty() || isZlibDeprecated(host)) return;
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(
                        "window.__folioZlibDomainChanged && window.__folioZlibDomainChanged("
                                + JSONObject.quote(host) + ");", null);
            }
        });
    }

    private void showZlibDomainPickerDialog(final String currentHost, final java.util.function.Consumer<String> onDomainSelected) {
        final List<String> items = new ArrayList<>();
        items.add("自动检测可用域名（推荐）");
        for (String d : ZLIB_PRESET_DOMAINS) items.add(d);
        items.add("输入自定义域名/网址…");
        final String[] presets = items.toArray(new String[0]);

        new AlertDialog.Builder(MainActivity.this)
                .setTitle("切换 Z-Library 域名")
                .setItems(presets, (dialogInterface, which) -> {
                    if (which == 0) {
                        Toast.makeText(MainActivity.this, "正在检测当前网络可用的 Z-Library 域名…", Toast.LENGTH_SHORT).show();
                        findFirstWorkingZlibDomainAsync(currentHost, res -> {
                            if (res != null && res.optBoolean("ok", false)) {
                                String host = res.optString("host", ZLIB_DEFAULT_DOMAIN);
                                long ms = res.optLong("latencyMs", 0);
                                notifyZlibDomainChanged(host);
                                Toast.makeText(MainActivity.this, "已切换到可用域名：" + host + "（" + ms + "ms）", Toast.LENGTH_SHORT).show();
                                onDomainSelected.accept(host);
                            } else {
                                Toast.makeText(MainActivity.this, "暂未检测到可用域名，请检查网络或手动输入", Toast.LENGTH_LONG).show();
                            }
                        });
                    } else if (which == presets.length - 1) {
                        final EditText input = new EditText(MainActivity.this);
                        input.setHint("例如 zh.declaude.ru、z-lib.by 或完整网址");
                        new AlertDialog.Builder(MainActivity.this)
                                .setTitle("输入可用域名或网址")
                                .setView(input)
                                .setPositiveButton("打开", (d2, w2) -> {
                                    String raw = input.getText().toString().trim();
                                    if (!raw.isEmpty()) onDomainSelected.accept(raw);
                                })
                                .setNegativeButton("取消", null)
                                .show();
                    } else {
                        String host = presets[which];
                        notifyZlibDomainChanged(host);
                        onDomainSelected.accept(host);
                    }
                })
                .show();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void showZlibWebLoginDialog(final String initialDomain) {
        final String startDomain = sanitizeZlibDomain(initialDomain);
        final Dialog dlg = new Dialog(this, android.R.style.Theme_DeviceDefault_Light_NoActionBar);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(30, 24, 20, 24);
        bar.setBackgroundColor(Color.parseColor("#F8F6F1"));

        final TextView title = new TextView(this);
        title.setText("登录 Z-Library（" + startDomain + "）");
        title.setTextSize(14);
        title.setSingleLine(true);
        title.setTextColor(Color.parseColor("#1F2937"));
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        bar.addView(title, tlp);

        final WebView loginWv = new WebView(this);
        final String[] activeDomain = new String[]{startDomain};
        final Set<String> triedDomains = new LinkedHashSet<>();
        triedDomains.add(startDomain);
        final int[] autoFallbackCount = new int[]{0};

        TextView switchBtn = new TextView(this);
        switchBtn.setText("换域名");
        switchBtn.setTextSize(13);
        switchBtn.setTextColor(Color.parseColor("#2563EB"));
        switchBtn.setPadding(16, 10, 14, 10);
        switchBtn.setOnClickListener(v -> showZlibDomainPickerDialog(activeDomain[0], raw -> {
            String targetUrl;
            if (raw.startsWith("http://") || raw.startsWith("https://")) {
                targetUrl = raw;
                String h = Uri.parse(raw).getHost();
                if (h != null && !h.isEmpty()) activeDomain[0] = h;
            } else {
                String host = raw.replaceAll("/.*$", "");
                activeDomain[0] = host;
                targetUrl = "https://" + host + "/";
            }
            triedDomains.add(activeDomain[0]);
            title.setText("登录 Z-Library（" + activeDomain[0] + "）");
            loginWv.loadUrl(targetUrl);
        }));
        bar.addView(switchBtn);

        TextView closeBtn = new TextView(this);
        closeBtn.setText("关闭");
        closeBtn.setTextSize(14);
        closeBtn.setTextColor(Color.parseColor("#2563EB"));
        closeBtn.setPadding(16, 10, 16, 10);
        closeBtn.setOnClickListener(v -> dlg.dismiss());
        bar.addView(closeBtn);
        root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        WebSettings ws = loginWv.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setUserAgentString(MOBILE_CHROME_UA);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(loginWv, true);

        final boolean[] captured = {false};
        final Runnable tryFallbackDomain = () -> {
            if (captured[0] || autoFallbackCount[0] >= 3) return;
            autoFallbackCount[0]++;
            title.setText("当前域名不可用，正在自动探测…");
            findFirstWorkingZlibDomainAsync(activeDomain[0], res -> {
                if (captured[0]) return;
                String nextHost = null;
                if (res != null && res.optBoolean("ok", false)) {
                    String h = res.optString("host", "");
                    if (!h.isEmpty() && !triedDomains.contains(h)) nextHost = h;
                }
                if (nextHost == null) {
                    for (String cand : ZLIB_AUTO_PROBE_CANDIDATES) {
                        if (!triedDomains.contains(cand)) {
                            nextHost = cand;
                            break;
                        }
                    }
                }
                if (nextHost != null) {
                    triedDomains.add(nextHost);
                    activeDomain[0] = nextHost;
                    notifyZlibDomainChanged(nextHost);
                    title.setText("登录 Z-Library（" + nextHost + "）");
                    Toast.makeText(MainActivity.this, "已自动切换到可用域名：" + nextHost, Toast.LENGTH_SHORT).show();
                    loginWv.loadUrl("https://" + nextHost + "/");
                } else {
                    title.setText("连接失败 · 可点右上角「换域名」");
                }
            });
        };

        loginWv.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && request.isForMainFrame()) {
                    tryFallbackDomain.run();
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                super.onReceivedHttpError(view, request, errorResponse);
                if (request != null && request.isForMainFrame() && errorResponse != null) {
                    int code = errorResponse.getStatusCode();
                    if (code == 403 || code == 522 || code == 525 || code == 526) {
                        tryFallbackDomain.run();
                    }
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url == null) return;
                try {
                    String h = Uri.parse(url).getHost();
                    if (h != null && !h.isEmpty() && !h.equalsIgnoreCase(activeDomain[0]) && !isZlibDeprecated(h)) {
                        activeDomain[0] = h;
                        title.setText("登录 Z-Library（" + h + "）");
                        notifyZlibDomainChanged(h);
                    }
                } catch (Exception ignored) {}
                if (captured[0]) return;
                String cookies = CookieManager.getInstance().getCookie(url);
                if (cookies == null) return;
                String uid = "";
                String ukey = "";
                for (String part : cookies.split(";")) {
                    String p = part.trim();
                    if (p.startsWith("remix_userid=")) uid = p.substring("remix_userid=".length()).trim();
                    else if (p.startsWith("remix_userkey=")) ukey = p.substring("remix_userkey=".length()).trim();
                }
                if (!uid.isEmpty() && !ukey.isEmpty() && !"null".equalsIgnoreCase(uid)) {
                    captured[0] = true;
                    CookieManager.getInstance().flush();
                    String host = activeDomain[0];
                    try {
                        String h = Uri.parse(url).getHost();
                        if (h != null && !h.isEmpty() && !isZlibDeprecated(h)) host = h;
                    } catch (Exception ignored) {}
                    final String finalHost = host;
                    final String finalUid = uid;
                    final String finalUkey = ukey;
                    runOnUiThread(() -> {
                        if (webView != null) {
                            String js = "window.__folioZlibCookieCaptured && window.__folioZlibCookieCaptured("
                                    + JSONObject.quote(finalHost) + ","
                                    + JSONObject.quote(finalUid) + ","
                                    + JSONObject.quote(finalUkey) + ", false)";
                            webView.evaluateJavascript(js, null);
                        }
                        dlg.dismiss();
                    });
                }
            }
        });

        root.addView(loginWv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        dlg.setContentView(root);
        dlg.setOnDismissListener(d -> {
            loginWv.stopLoading();
            loginWv.destroy();
        });
        dlg.show();
        loginWv.loadUrl("https://" + startDomain + "/");
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void showWebBookBrowserDialog(final String initialUrl, final String targetBookId, final String hintTitle) {
        String safeInitialUrl = initialUrl;
        String initHost = "";
        try {
            Uri parsedInit = Uri.parse(initialUrl);
            initHost = parsedInit.getHost() == null ? "" : parsedInit.getHost().toLowerCase(Locale.US);
            if (!initHost.isEmpty() && isZlibDeprecated(initHost)) {
                safeInitialUrl = parsedInit.buildUpon().authority(ZLIB_DEFAULT_DOMAIN).build().toString();
                initHost = ZLIB_DEFAULT_DOMAIN;
            }
        } catch (Exception ignored) {}
        final String startUrl = safeInitialUrl;
        final String[] activeHost = new String[]{initHost.isEmpty() ? ZLIB_DEFAULT_DOMAIN : initHost};
        final Set<String> triedHosts = new LinkedHashSet<>();
        triedHosts.add(activeHost[0]);
        final int[] autoFallbackCount = new int[]{0};
        final boolean[] redirectSearchRestored = new boolean[]{false};

        final Dialog dlg = new Dialog(this, android.R.style.Theme_DeviceDefault_Light_NoActionBar);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(24, 22, 20, 22);
        bar.setBackgroundColor(Color.parseColor("#F8F6F1"));

        final WebView browserWv = new WebView(this);

        TextView backBtn = new TextView(this);
        backBtn.setText("返回");
        backBtn.setTextSize(14);
        backBtn.setTextColor(Color.parseColor("#2563EB"));
        backBtn.setPadding(16, 10, 20, 10);
        backBtn.setOnClickListener(v -> {
            if (browserWv.canGoBack()) browserWv.goBack();
            else dlg.dismiss();
        });
        bar.addView(backBtn);

        final TextView title = new TextView(this);
        final String baseLabel = (hintTitle != null && !hintTitle.trim().isEmpty())
                ? "找书：" + hintTitle.trim() + "（点下载 EPUB/MOBI 自动入架）"
                : "网页找书（点下载 EPUB/MOBI 自动入架）";
        title.setText(baseLabel);
        title.setTextSize(13);
        title.setSingleLine(true);
        title.setTextColor(Color.parseColor("#1F2937"));
        bar.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        final java.util.function.Function<String, String> buildSearchUrlForHost = (host) -> {
            String q = hintTitle == null ? "" : Uri.encode(hintTitle.trim());
            return q.isEmpty() ? ("https://" + host + "/") : ("https://" + host + "/s/" + q);
        };

        TextView switchBtn = new TextView(this);
        switchBtn.setText("换域名");
        switchBtn.setTextSize(13);
        switchBtn.setTextColor(Color.parseColor("#2563EB"));
        switchBtn.setPadding(16, 10, 14, 10);
        switchBtn.setOnClickListener(v -> showZlibDomainPickerDialog(activeHost[0], raw -> {
            String targetUrl;
            if (raw.startsWith("http://") || raw.startsWith("https://")) {
                targetUrl = raw;
                String h = Uri.parse(raw).getHost();
                if (h != null && !h.isEmpty()) activeHost[0] = h;
            } else {
                String host = raw.replaceAll("/.*$", "");
                activeHost[0] = host;
                targetUrl = buildSearchUrlForHost.apply(host);
            }
            triedHosts.add(activeHost[0]);
            redirectSearchRestored[0] = false;
            browserWv.loadUrl(targetUrl);
        }));
        bar.addView(switchBtn);

        TextView closeBtn = new TextView(this);
        closeBtn.setText("关闭");
        closeBtn.setTextSize(14);
        closeBtn.setTextColor(Color.parseColor("#2563EB"));
        closeBtn.setPadding(14, 10, 16, 10);
        closeBtn.setOnClickListener(v -> dlg.dismiss());
        bar.addView(closeBtn);
        root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        WebSettings ws = browserWv.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        ws.setSupportZoom(true);
        ws.setBuiltInZoomControls(true);
        ws.setDisplayZoomControls(false);
        ws.setUserAgentString(MOBILE_CHROME_UA);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(browserWv, true);

        final boolean[] syncedZlib = {false};
        final boolean[] downloading = {false};

        final Runnable tryFallbackHost = () -> {
            if (autoFallbackCount[0] >= 3) return;
            autoFallbackCount[0]++;
            title.setText("当前域名不可用，自动切换中…");
            findFirstWorkingZlibDomainAsync(activeHost[0], res -> {
                String nextHost = null;
                if (res != null && res.optBoolean("ok", false)) {
                    String h = res.optString("host", "");
                    if (!h.isEmpty() && !triedHosts.contains(h)) nextHost = h;
                }
                if (nextHost == null) {
                    for (String cand : ZLIB_AUTO_PROBE_CANDIDATES) {
                        if (!triedHosts.contains(cand)) {
                            nextHost = cand;
                            break;
                        }
                    }
                }
                if (nextHost != null) {
                    triedHosts.add(nextHost);
                    activeHost[0] = nextHost;
                    redirectSearchRestored[0] = false;
                    notifyZlibDomainChanged(nextHost);
                    title.setText(baseLabel);
                    Toast.makeText(MainActivity.this, "已自动切换到可用域名：" + nextHost, Toast.LENGTH_SHORT).show();
                    browserWv.loadUrl(buildSearchUrlForHost.apply(nextHost));
                } else {
                    title.setText("加载失败 · 点右上角「换域名」重试");
                }
            });
        };

        browserWv.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (u == null) return false;
                String scheme = u.getScheme();
                if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                    return false;
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && request.isForMainFrame()) {
                    tryFallbackHost.run();
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                super.onReceivedHttpError(view, request, errorResponse);
                if (request != null && request.isForMainFrame() && errorResponse != null) {
                    int code = errorResponse.getStatusCode();
                    if (code == 403 || code == 522 || code == 525 || code == 526) {
                        tryFallbackHost.run();
                    }
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url == null) return;
                CookieManager.getInstance().flush();
                try {
                    Uri parsed = Uri.parse(url);
                    String h = parsed.getHost();
                    String path = parsed.getPath();
                    if (h != null && !h.isEmpty() && !h.equalsIgnoreCase(activeHost[0]) && !isZlibDeprecated(h)) {
                        activeHost[0] = h.toLowerCase(Locale.US);
                        notifyZlibDomainChanged(activeHost[0]);
                        // 若导航域 302 跳转到新工作域根路径导致搜索词丢失，自动补回搜索路径
                        if (!redirectSearchRestored[0]
                                && hintTitle != null && !hintTitle.trim().isEmpty()
                                && (path == null || path.isEmpty() || "/".equals(path))) {
                            redirectSearchRestored[0] = true;
                            browserWv.loadUrl(buildSearchUrlForHost.apply(activeHost[0]));
                            return;
                        }
                    }
                } catch (Exception ignored) {}
                if (!syncedZlib[0]) {
                    String cookies = CookieManager.getInstance().getCookie(url);
                    if (cookies != null && cookies.contains("remix_userid=") && cookies.contains("remix_userkey=")) {
                        String uid = "";
                        String ukey = "";
                        for (String part : cookies.split(";")) {
                            String p = part.trim();
                            if (p.startsWith("remix_userid=")) uid = p.substring("remix_userid=".length()).trim();
                            else if (p.startsWith("remix_userkey=")) ukey = p.substring("remix_userkey=".length()).trim();
                        }
                        if (!uid.isEmpty() && !ukey.isEmpty() && !"null".equalsIgnoreCase(uid)) {
                            syncedZlib[0] = true;
                            String host = "";
                            try {
                                host = Uri.parse(url).getHost();
                            } catch (Exception ignored) {}
                            final String finalHost = (host == null || isZlibDeprecated(host)) ? activeHost[0] : host;
                            final String finalUid = uid;
                            final String finalUkey = ukey;
                            runOnUiThread(() -> {
                                if (webView != null) {
                                    String js = "window.__folioZlibCookieCaptured && window.__folioZlibCookieCaptured("
                                            + JSONObject.quote(finalHost) + ","
                                            + JSONObject.quote(finalUid) + ","
                                            + JSONObject.quote(finalUkey) + ", true)";
                                    webView.evaluateJavascript(js, null);
                                }
                            });
                        }
                    }
                }
            }
        });

        browserWv.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(final String url, final String userAgent,
                                        final String contentDisposition, final String mimetype, long contentLength) {
                if (downloading[0]) {
                    Toast.makeText(MainActivity.this, "正在下载中，请稍候…", Toast.LENGTH_SHORT).show();
                    return;
                }
                downloading[0] = true;
                final String referer = browserWv.getUrl();
                final String cookie = CookieManager.getInstance().getCookie(url);
                final String guessedName = URLUtil.guessFileName(url, contentDisposition, mimetype);
                Toast.makeText(MainActivity.this, "正在接收下载到 Folio 书架…", Toast.LENGTH_SHORT).show();

                executor.execute(() -> {
                    HttpURLConnection conn = null;
                    try {
                        String id = (targetBookId != null && !targetBookId.trim().isEmpty())
                                ? targetBookId.replaceAll("[^a-zA-Z0-9_-]", "")
                                : "web_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
                        if (id.isEmpty()) {
                            id = "web_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
                        }
                        File tmp = new File(booksDir, id + ".part");
                        String currentUrl = url;
                        int code = 0;
                        String finalDisp = contentDisposition;
                        for (int hop = 0; hop < 8; hop++) {
                            conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                            conn.setConnectTimeout(15000);
                            conn.setReadTimeout(60000);
                            conn.setInstanceFollowRedirects(false);
                            conn.setRequestProperty("User-Agent",
                                    (userAgent != null && !userAgent.isEmpty()) ? userAgent : MOBILE_CHROME_UA);
                            if (referer != null && !referer.isEmpty()) {
                                conn.setRequestProperty("Referer", referer);
                            }
                            String mergedCookie = mergeCookies(CookieManager.getInstance().getCookie(currentUrl), cookie);
                            if (!mergedCookie.isEmpty()) {
                                conn.setRequestProperty("Cookie", mergedCookie);
                            }
                            code = conn.getResponseCode();
                            if (code >= 300 && code < 400) {
                                String loc = conn.getHeaderField("Location");
                                conn.disconnect();
                                if (loc == null || loc.isEmpty()) break;
                                currentUrl = new URL(new URL(currentUrl), loc).toString();
                                continue;
                            }
                            String cd = conn.getHeaderField("Content-Disposition");
                            if (cd != null && !cd.isEmpty()) finalDisp = cd;
                            break;
                        }
                        if (code < 200 || code >= 300 || conn == null) {
                            throw new IOException("下载响应异常 HTTP " + code);
                        }
                        long totalLen = conn.getContentLengthLong();
                        long total = 0;
                        int lastPct = -1;
                        long lastEmit = 0;
                        byte[] header = new byte[68];
                        int headerLen = 0;
                        try (InputStream is = conn.getInputStream();
                             OutputStream os = new FileOutputStream(tmp)) {
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = is.read(buf)) != -1) {
                                if (headerLen < header.length) {
                                    int take = Math.min(header.length - headerLen, n);
                                    System.arraycopy(buf, 0, header, headerLen, take);
                                    headerLen += take;
                                }
                                os.write(buf, 0, n);
                                total += n;
                                if (totalLen > 0) {
                                    int pct = (int) Math.min(99, (total * 100L) / totalLen);
                                    long now = System.currentTimeMillis();
                                    if (pct != lastPct && now - lastEmit >= 80) {
                                        lastPct = pct;
                                        lastEmit = now;
                                        notifyDownloadProgress(id, pct);
                                    }
                                }
                            }
                        }
                        String ext = detectBookExtension(header, headerLen, total);
                        if (ext == null) {
                            tmp.delete();
                            throw new IOException("该文件不是有效的 EPUB 或 MOBI 格式，请选择 EPUB/MOBI 版本下载");
                        }
                        File out = new File(booksDir, id + ext);
                        deleteOtherBookVariants(id, ext);
                        if (out.exists()) out.delete();
                        tmp.renameTo(out);
                        String fallbackMime = ".mobi".equals(ext) ? "application/x-mobipocket-ebook" : "application/epub+zip";
                        String fileName = URLUtil.guessFileName(currentUrl, finalDisp, fallbackMime);
                        if (fileName == null || fileName.isEmpty() || "downloadfile.bin".equalsIgnoreCase(fileName)) {
                            fileName = (guessedName != null && !guessedName.isEmpty()) ? guessedName : (id + ext);
                        }
                        JSONObject info = new JSONObject();
                        info.put("id", id);
                        info.put("targetBookId", targetBookId == null ? "" : targetBookId);
                        info.put("fileName", fileName);
                        info.put("format", ext.substring(1));
                        info.put("size", total);
                        info.put("url", APP_ORIGIN + "/books/" + id + ext);
                        final String payload = info.toString();
                        runOnUiThread(() -> {
                            downloading[0] = false;
                            if (webView != null) {
                                webView.evaluateJavascript(
                                        "window.__folioBookImported && window.__folioBookImported(" + payload + ");", null);
                            }
                            dlg.dismiss();
                        });
                    } catch (Exception e) {
                        final String msg = e.getMessage() == null ? "网页下载失败" : e.getMessage();
                        runOnUiThread(() -> {
                            downloading[0] = false;
                            Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show();
                        });
                    } finally {
                        if (conn != null) conn.disconnect();
                    }
                });
            }
        });

        root.addView(browserWv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        dlg.setContentView(root);
        dlg.setOnDismissListener(d -> {
            browserWv.stopLoading();
            browserWv.destroy();
        });
        dlg.show();
        browserWv.loadUrl(startUrl);
    }

    private void syncZlibCookiesFromManager() {
        LinkedHashSet<String> hosts = new LinkedHashSet<>();
        String stored = readStoredZlibDomain();
        if (!stored.isEmpty()) hosts.add(stored);
        for (String h : ZLIB_PRESET_DOMAINS) hosts.add(h);
        // 兼容老版本在已弃用域名留下的 Cookie 迁移（不保留失效域名本身）
        hosts.add("z-library.ec");

        CookieManager cm = CookieManager.getInstance();
        for (String h : hosts) {
            String ck = cm.getCookie("https://" + h + "/");
            if (ck != null && ck.contains("remix_userid=") && ck.contains("remix_userkey=")) {
                String uid = "";
                String ukey = "";
                for (String part : ck.split(";")) {
                    String p = part.trim();
                    if (p.startsWith("remix_userid=")) uid = p.substring("remix_userid=".length()).trim();
                    else if (p.startsWith("remix_userkey=")) ukey = p.substring("remix_userkey=".length()).trim();
                }
                if (!uid.isEmpty() && !ukey.isEmpty() && !"null".equalsIgnoreCase(uid)) {
                    final String fh = isZlibDeprecated(h) ? (stored.isEmpty() ? ZLIB_DEFAULT_DOMAIN : stored) : h;
                    final String fuid = uid, fukey = ukey;
                    runOnUiThread(() -> {
                        if (webView != null) {
                            String js = "window.__folioZlibCookieCaptured && window.__folioZlibCookieCaptured("
                                    + JSONObject.quote(fh) + ","
                                    + JSONObject.quote(fuid) + ","
                                    + JSONObject.quote(fukey) + ", true)";
                            webView.evaluateJavascript(js, null);
                        }
                    });
                    return;
                }
            }
        }
    }

    private void notifyJsHttp(final String reqId, final int status, final String body, final String err) {
        runOnUiThread(() -> {
            if (webView == null) return;
            String js = "window.__folioNativeCallback && window.__folioNativeCallback("
                    + JSONObject.quote(reqId) + ","
                    + status + ","
                    + JSONObject.quote(body == null ? "" : body) + ","
                    + JSONObject.quote(err == null ? "" : err) + ");";
            webView.evaluateJavascript(js, null);
        });
    }

    @SuppressLint("SetJavaScriptEnabled")
    private WebView createHiddenWebView() {
        WebView bg = new WebView(this);
        bg.setFocusable(false);
        bg.setClickable(false);
        bg.setAlpha(0f);
        WebSettings ws = bg.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setLoadsImagesAutomatically(false);
        ws.setBlockNetworkImage(true);
        ws.setUserAgentString(MOBILE_CHROME_UA);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(bg, true);
        ViewGroup content = findViewById(android.R.id.content);
        if (content != null) {
            content.addView(bg, 0, new FrameLayout.LayoutParams(1, 1));
        }
        return bg;
    }

    private void destroyHiddenWebView(final WebView bg) {
        runOnUiThread(() -> {
            if (bg == null) return;
            try {
                bg.stopLoading();
                ViewGroup parent = (ViewGroup) bg.getParent();
                if (parent != null) parent.removeView(bg);
                bg.destroy();
            } catch (Exception ignored) {}
        });
    }

    private String unwrapEvalString(String raw) {
        if (raw == null || "null".equals(raw)) return "";
        try {
            Object v = new org.json.JSONTokener(raw).nextValue();
            return v == null || v == JSONObject.NULL ? "" : String.valueOf(v);
        } catch (Exception e) {
            return raw;
        }
    }

    private void injectCookieToHost(CookieManager cm, String host, String uid, String ukey) {
        if (host == null || host.isEmpty()) return;
        String origin = "https://" + host;
        cm.setCookie(origin, "remix_userid=" + uid + "; path=/; Secure");
        cm.setCookie(origin, "remix_userkey=" + ukey + "; path=/; Secure");
        String[] parts = host.split("\\.");
        if (parts.length >= 2) {
            String rootDomain = "." + parts[parts.length - 2] + "." + parts[parts.length - 1];
            cm.setCookie(origin, "remix_userid=" + uid + "; domain=" + rootDomain + "; path=/; Secure");
            cm.setCookie(origin, "remix_userkey=" + ukey + "; domain=" + rootDomain + "; path=/; Secure");
        }
    }

    private void injectStoredZlibCookies(String targetUrl) {
        if (targetUrl == null || (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://"))) return;
        try {
            File f = new File(storeDir, "zlibrary_config.json");
            if (!f.exists()) return;
            String raw;
            try (FileInputStream fis = new FileInputStream(f);
                 ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[4096];
                int n;
                while ((n = fis.read(buf)) != -1) bos.write(buf, 0, n);
                raw = bos.toString("UTF-8");
            }
            JSONObject cfg = new JSONObject(raw);
            String uid = cfg.optString("userId", "").trim();
            String ukey = cfg.optString("userKey", "").trim();
            if (uid.isEmpty() || ukey.isEmpty()) return;
            Uri u = Uri.parse(targetUrl);
            String host = u.getHost();
            if (host == null || host.isEmpty()) return;
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            injectCookieToHost(cm, host, uid, ukey);
            // 同步注入核心跳转目标域名，防止跨站重定向到 z-library.sk 等主域时丢失登录态
            for (String h : ZLIB_COOKIE_SYNC_HOSTS) {
                if (!h.equalsIgnoreCase(host)) injectCookieToHost(cm, h, uid, ukey);
            }
            cm.flush();
            Log.d("FolioZlib", "injected zlib cookies to host=" + host + " (+sync hosts) uid=" + uid);
        } catch (Exception ignored) {}
    }

    private void runBgWebEval(final String reqId, final String url, final String jsScript, final int timeoutMs) {
        injectStoredZlibCookies(url);
        final WebView bg = createHiddenWebView();
        final AtomicBoolean finished = new AtomicBoolean(false);
        final Handler handler = new Handler(Looper.getMainLooper());
        final int maxWait = Math.max(5000, Math.min(timeoutMs > 0 ? timeoutMs : 14000, 22000));

        final Runnable timeoutTask = () -> {
            if (finished.compareAndSet(false, true)) {
                String cur = bg.getUrl();
                String curTitle = bg.getTitle();
                destroyHiddenWebView(bg);
                Log.d("FolioZlib", "bgWebEval timeout url=" + url + " cur=" + cur + " title=" + curTitle);
                notifyJsHttp(reqId, 408, "", "后台浏览器超时");
            }
        };
        handler.postDelayed(timeoutTask, maxWait);

        final Runnable[] pollHolder = new Runnable[1];
        pollHolder[0] = () -> {
            if (finished.get()) return;
            bg.evaluateJavascript(jsScript, raw -> {
                if (finished.get()) return;
                String val = unwrapEvalString(raw);
                if (!val.isEmpty() && !"__WAIT__".equals(val)) {
                    if (finished.compareAndSet(false, true)) {
                        handler.removeCallbacks(timeoutTask);
                        destroyHiddenWebView(bg);
                        Log.d("FolioZlib", "bgWebEval done url=" + url + " len=" + val.length() + " head=" + val.substring(0, Math.min(600, val.length())));
                        notifyJsHttp(reqId, 200, val, "");
                    }
                } else {
                    handler.postDelayed(pollHolder[0], 500);
                }
            });
        };

        final AtomicBoolean pollingStarted = new AtomicBoolean(false);
        // 不必死等所有慢速子脚本触发 onPageFinished，1.5s 后提前尝试检测 DOM
        handler.postDelayed(() -> {
            if (!finished.get() && pollingStarted.compareAndSet(false, true)) {
                pollHolder[0].run();
            }
        }, 1500);

        bg.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String loadedUrl) {
                super.onPageFinished(view, loadedUrl);
                CookieManager.getInstance().flush();
                Log.d("FolioZlib", "bgWebEval onPageFinished url=" + loadedUrl);
                if (!finished.get() && pollingStarted.compareAndSet(false, true)) {
                    handler.postDelayed(pollHolder[0], 250);
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && request.isForMainFrame() && finished.compareAndSet(false, true)) {
                    handler.removeCallbacks(timeoutTask);
                    destroyHiddenWebView(bg);
                    String desc = (error != null && error.getDescription() != null)
                            ? error.getDescription().toString() : "连接失败";
                    Log.d("FolioZlib", "bgWebEval mainFrame error url=" + url + " err=" + desc);
                    notifyJsHttp(reqId, 502, "", desc);
                }
            }
        });
        Log.d("FolioZlib", "bgWebEval load url=" + url);
        bg.loadUrl(url);
    }

    private static class ChunkDownloadSink {
        private final File tmpFile;
        private FileOutputStream fos;
        private long total = 0;
        private final byte[] header = new byte[68];
        private int headerLen = 0;
        private final ChunkCallback callback;

        interface ChunkCallback {
            void onDone(String status);
        }

        ChunkDownloadSink(File tmpFile, ChunkCallback callback) throws IOException {
            this.tmpFile = tmpFile;
            this.callback = callback;
            this.fos = new FileOutputStream(tmpFile);
        }

        @JavascriptInterface
        public void writeBase64(String b64) {
            if (fos == null || b64 == null || b64.isEmpty()) return;
            try {
                byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                if (headerLen < header.length) {
                    int take = Math.min(header.length - headerLen, bytes.length);
                    System.arraycopy(bytes, 0, header, headerLen, take);
                    headerLen += take;
                }
                fos.write(bytes);
                total += bytes.length;
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void finish(String status) {
            closeQuietly();
            if (callback != null) callback.onDone(status == null ? "" : status);
        }

        void closeQuietly() {
            if (fos != null) {
                try { fos.close(); } catch (Exception ignored) {}
                fos = null;
            }
        }

        String detectedExtension() {
            return detectBookExtension(header, headerLen, total);
        }
    }

    private void notifyDownloadProgress(final String bookId, final int percent) {
        runOnUiThread(() -> {
            if (webView == null) return;
            String js = "window.__folioDownloadProgress && window.__folioDownloadProgress("
                    + JSONObject.quote(bookId) + "," + percent + ");";
            webView.evaluateJavascript(js, null);
        });
    }

    @SuppressLint("AddJavascriptInterface")
    private void runBgWebDownloadBook(final String reqId, final String pageUrl, final String dlUrl, final String bookId) {
        injectStoredZlibCookies(pageUrl);
        injectStoredZlibCookies(dlUrl);
        final String safeId = bookId.replaceAll("[^a-zA-Z0-9_-]", "");
        final File tmp = new File(booksDir, safeId + ".part");
        final WebView bg = createHiddenWebView();
        final AtomicBoolean finished = new AtomicBoolean(false);
        final AtomicBoolean downloadStarted = new AtomicBoolean(false);
        final Handler handler = new Handler(Looper.getMainLooper());

        // 阶段 1 超时：25 秒内若仍未触发文件流下载，快速失败切下一候选
        final Runnable startTimeoutTask = () -> {
            if (!downloadStarted.get() && finished.compareAndSet(false, true)) {
                Log.d("FolioZlib", "bgWebDownload start-timeout (25s) pageUrl=" + pageUrl + " cur=" + bg.getUrl() + " title=" + bg.getTitle());
                destroyHiddenWebView(bg);
                notifyJsHttp(reqId, 408, "", "获取下载流超时");
            }
        };
        // 阶段 2 兜底超时：未触发原生流前的等待上限；进入原生流下载后改由 60s 读活跃超时保障大文件不断流
        final Runnable timeoutTask = () -> {
            if (finished.compareAndSet(false, true)) {
                Log.d("FolioZlib", "bgWebDownload total-timeout pageUrl=" + pageUrl + " started=" + downloadStarted.get());
                destroyHiddenWebView(bg);
                notifyJsHttp(reqId, 408, "", "后台网页下载超时");
            }
        };
        handler.postDelayed(startTimeoutTask, 25000);
        handler.postDelayed(timeoutTask, 90000);

        bg.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (finished.get() || !downloadStarted.compareAndSet(false, true)) return;
            handler.removeCallbacks(startTimeoutTask);
            // 已触发文件流下载，放宽总上限至 60 分钟（由单次 readTimeout 60s 检测真正卡死）
            handler.removeCallbacks(timeoutTask);
            handler.postDelayed(timeoutTask, 3600000);
            Log.d("FolioZlib", "bgWebDownload onDownloadStart url=" + url + " mime=" + mimetype + " len=" + contentLength);
            final String cookie = CookieManager.getInstance().getCookie(url);
            final String ref = bg.getUrl() != null ? bg.getUrl() : pageUrl;
            // 文件流已交由原生线程高速下载，立即停止隐藏 WebView 继续加载耗资源
            bg.stopLoading();
            executor.execute(() -> {
                HttpURLConnection conn = null;
                try {
                    String currentUrl = url;
                    int code = 0;
                    for (int hop = 0; hop < 6; hop++) {
                        conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(60000);
                        conn.setInstanceFollowRedirects(false);
                        conn.setRequestProperty("User-Agent", userAgent != null ? userAgent : MOBILE_CHROME_UA);
                        if (ref != null && !ref.isEmpty()) conn.setRequestProperty("Referer", ref);
                        String ck = CookieManager.getInstance().getCookie(currentUrl);
                        String merged = mergeCookies(ck, cookie);
                        if (!merged.isEmpty()) conn.setRequestProperty("Cookie", merged);
                        code = conn.getResponseCode();
                        Log.d("FolioZlib", "bgWebDownload hop=" + hop + " code=" + code + " url=" + currentUrl);
                        if (code >= 300 && code < 400) {
                            String loc = conn.getHeaderField("Location");
                            if (loc == null || loc.isEmpty()) break;
                            String nextUrl = new URL(new URL(currentUrl), loc).toString();
                            conn.disconnect();
                            currentUrl = nextUrl;
                            continue;
                        }
                        break;
                    }
                    if (code >= 200 && code < 300 && conn != null) {
                        long expectedLen = conn.getContentLengthLong();
                        if (expectedLen <= 0 && contentLength > 0) expectedLen = contentLength;
                        long total = 0;
                        int lastPct = -1;
                        long lastEmit = 0;
                        byte[] header = new byte[68];
                        int headerLen = 0;
                        try (InputStream is = conn.getInputStream();
                             OutputStream os = new FileOutputStream(tmp)) {
                            byte[] buf = new byte[32768];
                            int n;
                            while ((n = is.read(buf)) != -1) {
                                if (headerLen < header.length) {
                                    int take = Math.min(header.length - headerLen, n);
                                    System.arraycopy(buf, 0, header, headerLen, take);
                                    headerLen += take;
                                }
                                os.write(buf, 0, n);
                                total += n;
                                if (expectedLen > 0) {
                                    int pct = (int) Math.min(99, (total * 100L) / expectedLen);
                                    long now = System.currentTimeMillis();
                                    if (pct != lastPct && now - lastEmit >= 80) {
                                        lastPct = pct;
                                        lastEmit = now;
                                        notifyDownloadProgress(safeId, pct);
                                    }
                                } else {
                                    long now = System.currentTimeMillis();
                                    if (now - lastEmit >= 180) {
                                        lastEmit = now;
                                        // 无 Content-Length 时按已接收体积平滑估算（上限 92%）
                                        int est = (int) Math.min(92, 15 + (total * 77L) / (total + 512L * 1024L));
                                        if (est != lastPct) {
                                            lastPct = est;
                                            notifyDownloadProgress(safeId, est);
                                        }
                                    }
                                }
                            }
                        }
                        String ext = detectBookExtension(header, headerLen, total);
                        Log.d("FolioZlib", "bgWebDownload stream read total=" + total + " ext=" + ext);
                        if (ext != null) {
                            File out = new File(booksDir, safeId + ext);
                            deleteOtherBookVariants(safeId, ext);
                            if (out.exists()) out.delete();
                            tmp.renameTo(out);
                            Log.d("FolioZlib", "bgWebDownload native stream OK size=" + total + " id=" + safeId + " ext=" + ext);
                            if (finished.compareAndSet(false, true)) {
                                handler.removeCallbacks(timeoutTask);
                                destroyHiddenWebView(bg);
                                JSONObject res = new JSONObject();
                                res.put("id", safeId);
                                res.put("format", ext.substring(1));
                                res.put("size", total);
                                res.put("url", APP_ORIGIN + "/books/" + safeId + ext);
                                notifyJsHttp(reqId, 200, res.toString(), "");
                            }
                            return;
                        }
                        tmp.delete();
                    }
                    if (!finished.get()) {
                        Log.d("FolioZlib", "bgWebDownload fallback to fetchBinaryInWebView code=" + code);
                        runOnUiThread(() -> fetchBinaryInWebView(bg, url, safeId, tmp, reqId, finished, handler, timeoutTask));
                    }
                } catch (Exception e) {
                    Log.d("FolioZlib", "bgWebDownload stream err=" + e.getMessage());
                    if (!finished.get()) {
                        runOnUiThread(() -> fetchBinaryInWebView(bg, url, safeId, tmp, reqId, finished, handler, timeoutTask));
                    }
                } finally {
                    if (conn != null) conn.disconnect();
                }
            });
        });

        final String clickJs =
                "(function(){"
                + "try{"
                + "  if(location.href === 'about:blank') return '__WAIT__';"
                + "  var body = document.body ? document.body.innerText : '';"
                + "  if(/daily limit reached|每日下载限额|下载次数已达上限/i.test(body)) return 'LIMIT_REACHED';"
                + "  if(/just a moment|checking your browser|diamwall/i.test((document.title||'') + ' ' + body.slice(0,300))) return '__WAIT__';"
                + "  var btn = document.querySelector('a.addDownloadedBook[href*=\"/dl/\"], a.dlButton[href*=\"/dl/\"], a[href*=\"/dl/\"]');"
                + "  if(!btn){"
                + "    var hosts = document.querySelectorAll('*');"
                + "    for(var i=0;i<hosts.length;i++){"
                + "      var sr = hosts[i].shadowRoot;"
                + "      if(sr){ var b = sr.querySelector('a[href*=\"/dl/\"]'); if(b){ btn = b; break; } }"
                + "    }"
                + "  }"
                + "  if(btn){"
                + "    var h = btn.getAttribute('href') || '';"
                + "    window.__zlClickCnt = (window.__zlClickCnt || 0) + 1;"
                + "    if(window.__zlClickCnt === 1){ btn.removeAttribute('target'); btn.click(); return 'CLICKED:' + h; }"
                + "    if(window.__zlClickCnt === 8){ location.assign(btn.href); return 'ASSIGNED:' + h; }"
                + "    return 'WAITING_DL:' + window.__zlClickCnt;"
                + "  }"
                + "  var fb = " + JSONObject.quote(dlUrl == null ? "" : dlUrl) + ";"
                + "  if(fb && document.readyState === 'complete' && body.length > 80){"
                + "    window.__zlFbCnt = (window.__zlFbCnt || 0) + 1;"
                + "    if(window.__zlFbCnt === 1){"
                + "      var a = document.createElement('a'); a.href = fb; document.body.appendChild(a); a.click();"
                + "      return 'FALLBACK_CLICKED:' + fb;"
                + "    }"
                + "    return 'WAITING_FB:' + window.__zlFbCnt;"
                + "  }"
                + "  return '__WAIT__';"
                + "}catch(e){ return 'ERR:' + e.message; }"
                + "})()";

        final Runnable[] clickPoll = new Runnable[1];
        clickPoll[0] = () -> {
            if (finished.get() || downloadStarted.get()) return;
            bg.evaluateJavascript(clickJs, raw -> {
                if (finished.get() || downloadStarted.get()) return;
                String v = unwrapEvalString(raw);
                if (!v.startsWith("WAITING_")) {
                    Log.d("FolioZlib", "bgWebDownload clickPoll res=" + v + " curUrl=" + bg.getUrl());
                }
                if ("LIMIT_REACHED".equals(v)) {
                    if (finished.compareAndSet(false, true)) {
                        handler.removeCallbacks(startTimeoutTask);
                        handler.removeCallbacks(timeoutTask);
                        destroyHiddenWebView(bg);
                        notifyJsHttp(reqId, 429, "", "Z-Library 今日下载额度已用完");
                    }
                    return;
                }
                handler.postDelayed(clickPoll[0], 450);
            });
        };

        final AtomicBoolean pollingActive = new AtomicBoolean(false);
        bg.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String loadedUrl) {
                super.onPageFinished(view, loadedUrl);
                CookieManager.getInstance().flush();
                if (loadedUrl != null && (loadedUrl.startsWith("http://") || loadedUrl.startsWith("https://"))) {
                    injectStoredZlibCookies(loadedUrl);
                }
                Log.d("FolioZlib", "bgWebDownload onPageFinished url=" + loadedUrl);
                if (!finished.get() && !downloadStarted.get() && !"about:blank".equals(loadedUrl)) {
                    if (pollingActive.compareAndSet(false, true)) {
                        handler.postDelayed(clickPoll[0], 150);
                    }
                }
            }
        });
        handler.postDelayed(() -> {
            if (!finished.get() && !downloadStarted.get() && pollingActive.compareAndSet(false, true)) {
                clickPoll[0].run();
            }
        }, 2500);
        String entryUrl = (pageUrl != null && !pageUrl.isEmpty()) ? pageUrl : dlUrl;
        Log.d("FolioZlib", "bgWebDownload load entryUrl=" + entryUrl + " dlUrl=" + dlUrl);
        bg.loadUrl(entryUrl);
    }

    @SuppressLint("AddJavascriptInterface")
    private void fetchBinaryInWebView(final WebView bg, final String fileUrl, final String safeId,
                                      final File tmp, final String reqId,
                                      final AtomicBoolean finished, final Handler handler, final Runnable timeoutTask) {
        if (finished.get()) return;
        final ChunkDownloadSink[] sinkHolder = new ChunkDownloadSink[1];
        try {
            sinkHolder[0] = new ChunkDownloadSink(tmp, status -> {
                if (finished.get()) {
                    tmp.delete();
                    return;
                }
                String ext = sinkHolder[0].detectedExtension();
                if ("OK".equals(status) && ext != null) {
                    File out = new File(booksDir, safeId + ext);
                    deleteOtherBookVariants(safeId, ext);
                    if (out.exists()) out.delete();
                    tmp.renameTo(out);
                    if (finished.compareAndSet(false, true)) {
                        handler.removeCallbacks(timeoutTask);
                        destroyHiddenWebView(bg);
                        try {
                            JSONObject res = new JSONObject();
                            res.put("id", safeId);
                            res.put("format", ext.substring(1));
                            res.put("size", out.length());
                            res.put("url", APP_ORIGIN + "/books/" + safeId + ext);
                            notifyJsHttp(reqId, 200, res.toString(), "");
                        } catch (Exception ex) {
                            notifyJsHttp(reqId, 500, "", "结果序列化失败");
                        }
                    }
                } else {
                    tmp.delete();
                    if (finished.compareAndSet(false, true)) {
                        handler.removeCallbacks(timeoutTask);
                        destroyHiddenWebView(bg);
                        notifyJsHttp(reqId, 502, "", "下载失败：" + (status.isEmpty() ? "未获取到有效 EPUB/MOBI" : status));
                    }
                }
            });
        } catch (IOException e) {
            if (finished.compareAndSet(false, true)) {
                handler.removeCallbacks(timeoutTask);
                destroyHiddenWebView(bg);
                notifyJsHttp(reqId, 500, "", "创建本地文件失败");
            }
            return;
        }
        bg.addJavascriptInterface(sinkHolder[0], "FolioDlSink");
        String js = "(async function(){"
                + "try{"
                + "  var r = await fetch(" + JSONObject.quote(fileUrl) + ", {credentials:'include'});"
                + "  if(!r.ok){ window.FolioDlSink.finish('HTTP_' + r.status); return; }"
                + "  var buf = await r.arrayBuffer();"
                + "  var u8 = new Uint8Array(buf);"
                + "  var isZip = u8.length >= 1024 && u8[0] === 80 && u8[1] === 75;"
                + "  var ident = u8.length >= 68 ? String.fromCharCode.apply(null, u8.subarray(60, 68)) : '';"
                + "  var isMobi = u8.length >= 1024 && (ident === 'BOOKMOBI' || ident === 'TEXtREAd');"
                + "  if(!isZip && !isMobi){ window.FolioDlSink.finish('UNSUPPORTED_FMT'); return; }"
                + "  var chunk = 65536;"
                + "  for(var i=0;i<u8.length;i+=chunk){"
                + "    var sub = u8.subarray(i, Math.min(i+chunk, u8.length));"
                + "    var bin = '';"
                + "    for(var j=0;j<sub.length;j++) bin += String.fromCharCode(sub[j]);"
                + "    window.FolioDlSink.writeBase64(btoa(bin));"
                + "  }"
                + "  window.FolioDlSink.finish('OK');"
                + "}catch(e){ window.FolioDlSink.finish('ERR_' + (e && e.message || 'fetch')); }"
                + "})()";
        bg.evaluateJavascript(js, null);
    }

    private String mergeCookies(String baseCookie, String overrideCookie) {
        Map<String, String> map = new HashMap<>();
        String[] sources = new String[]{baseCookie, overrideCookie};
        for (String src : sources) {
            if (src == null || src.trim().isEmpty()) continue;
            for (String part : src.split(";")) {
                String p = part.trim();
                int eq = p.indexOf('=');
                if (eq > 0) {
                    String k = p.substring(0, eq).trim();
                    String v = p.substring(eq + 1).trim();
                    if (!k.isEmpty()) map.put(k, v);
                }
            }
        }
        if (map.isEmpty()) return "";
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> e : map.entrySet()) {
            if (sb.length() > 0) sb.append("; ");
            sb.append(e.getKey()).append('=').append(e.getValue());
        }
        return sb.toString();
    }

    private void dispatchOAuth(final String url) {
        runOnUiThread(() -> {
            String js = "window.__folioOAuthCallback && window.__folioOAuthCallback(" + JSONObject.quote(url) + ");";
            webView.evaluateJavascript(js, null);
        });
    }

    private WebResourceResponse serveAsset(String assetPath) {
        if (assetPath.isEmpty() || assetPath.endsWith("/")) {
            assetPath = assetPath + "index.html";
        }
        try {
            InputStream is = getAssets().open(assetPath);
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Cache-Control", "no-cache");
            return new WebResourceResponse(guessMime(assetPath), "UTF-8", 200, "OK", headers, is);
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null,
                    new ByteArrayInputStream("Not Found".getBytes(StandardCharsets.UTF_8)));
        }
    }

    private WebResourceResponse serveCoverProxy(String rawUrl) {
        if (rawUrl == null || (!rawUrl.startsWith("https://") && !rawUrl.startsWith("http://"))) {
            return new WebResourceResponse("text/plain", "UTF-8", 400, "Bad Request", null,
                    new ByteArrayInputStream(new byte[0]));
        }
        try {
            HttpURLConnection conn = (HttpURLConnection) new URL(rawUrl).openConnection();
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(10000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent",
                    "Mozilla/5.0 (Linux; Android 10; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36");
            conn.setRequestProperty("Referer", "https://book.douban.com/");
            int code = conn.getResponseCode();
            if (code >= 200 && code < 300) {
                String ct = conn.getContentType();
                if (ct == null || ct.isEmpty()) ct = "image/jpeg";
                int semi = ct.indexOf(';');
                if (semi > 0) ct = ct.substring(0, semi).trim();
                Map<String, String> headers = new HashMap<>();
                headers.put("Access-Control-Allow-Origin", "*");
                headers.put("Cache-Control", "public, max-age=86400");
                return new WebResourceResponse(ct, null, 200, "OK", headers, conn.getInputStream());
            }
            conn.disconnect();
            return new WebResourceResponse("text/plain", "UTF-8", code, "Error", null,
                    new ByteArrayInputStream(new byte[0]));
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "UTF-8", 500, "Error", null,
                    new ByteArrayInputStream(new byte[0]));
        }
    }

    private WebResourceResponse serveBookFile(String rawName) {
        String safe = rawName.replaceAll("[^a-zA-Z0-9._-]", "");
        File f = new File(booksDir, safe);
        if (!f.exists() || !f.isFile()) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null,
                    new ByteArrayInputStream("Book not found".getBytes(StandardCharsets.UTF_8)));
        }
        try {
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Content-Length", String.valueOf(f.length()));
            headers.put("Cache-Control", "no-store");
            String mime = safe.toLowerCase(Locale.US).endsWith(".mobi")
                    ? "application/x-mobipocket-ebook" : "application/epub+zip";
            return new WebResourceResponse(mime, null, 200, "OK", headers, new FileInputStream(f));
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "UTF-8", 500, "Error", null,
                    new ByteArrayInputStream("Read error".getBytes(StandardCharsets.UTF_8)));
        }
    }

    private String guessMime(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".epub")) return "application/epub+zip";
        if (lower.endsWith(".mobi") || lower.endsWith(".prc") || lower.endsWith(".azw") || lower.endsWith(".azw3"))
            return "application/x-mobipocket-ebook";
        return "application/octet-stream";
    }

    private void applyThemeColors(final String bgHex, final String navHex, final boolean lightIcons) {
        runOnUiThread(() -> {
            try {
                int bg = Color.parseColor(bgHex);
                int nav = Color.parseColor(navHex);
                Window w = getWindow();
                w.setStatusBarColor(bg);
                w.setNavigationBarColor(nav);
                webView.setBackgroundColor(bg);
                View decor = w.getDecorView();
                int flags = decor.getSystemUiVisibility();
                if (lightIcons) {
                    flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    if (Build.VERSION.SDK_INT >= 26) {
                        flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    }
                } else {
                    flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    if (Build.VERSION.SDK_INT >= 26) {
                        flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    }
                }
                decor.setSystemUiVisibility(flags);
            } catch (Exception ignored) {
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_PICK_EPUB) {
            final String targetId = pendingImportTargetBookId;
            pendingImportTargetBookId = "";
            if (resultCode == RESULT_OK && data != null) {
                Uri uri = data.getData();
                if (uri != null) {
                    importUriAsync(uri, targetId);
                }
            }
        }
    }

    private void importUriAsync(final Uri uri) {
        importUriAsync(uri, "");
    }

    private void importUriAsync(final Uri uri, final String targetBookId) {
        executor.execute(() -> {
            try {
                String fileName = queryDisplayName(uri);
                if (fileName == null || fileName.trim().isEmpty()) {
                    fileName = "book-" + System.currentTimeMillis() + ".epub";
                }
                String safeTarget = targetBookId == null ? "" : targetBookId.replaceAll("[^a-zA-Z0-9_-]", "");
                String id = !safeTarget.isEmpty()
                        ? safeTarget
                        : "b_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
                File tmp = new File(booksDir, id + ".part");
                long total = 0;
                byte[] header = new byte[68];
                int headerLen = 0;
                try (InputStream is = getContentResolver().openInputStream(uri);
                     OutputStream os = new FileOutputStream(tmp)) {
                    if (is == null) throw new IOException("Cannot open input stream");
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = is.read(buf)) != -1) {
                        if (headerLen < header.length) {
                            int take = Math.min(header.length - headerLen, n);
                            System.arraycopy(buf, 0, header, headerLen, take);
                            headerLen += take;
                        }
                        os.write(buf, 0, n);
                        total += n;
                    }
                }
                String ext = detectBookExtension(header, headerLen, total);
                if (ext == null) {
                    tmp.delete();
                    throw new IOException("所选文件不是有效的 EPUB 或 MOBI 格式（当前支持 EPUB / MOBI）");
                }
                File out = new File(booksDir, id + ext);
                deleteOtherBookVariants(id, ext);
                if (out.exists()) out.delete();
                tmp.renameTo(out);
                JSONObject info = new JSONObject();
                info.put("id", id);
                info.put("targetBookId", targetBookId == null ? "" : targetBookId);
                info.put("fileName", fileName);
                info.put("format", ext.substring(1));
                info.put("size", total);
                info.put("url", APP_ORIGIN + "/books/" + id + ext);
                final String payload = info.toString();
                runOnUiThread(() ->
                        webView.evaluateJavascript("window.__folioBookImported && window.__folioBookImported(" + payload + ");", null));
            } catch (Exception e) {
                final String msg = e.getMessage() == null ? "导入失败" : e.getMessage();
                runOnUiThread(() ->
                        webView.evaluateJavascript("window.__folioImportError && window.__folioImportError(" + JSONObject.quote(msg) + ");", null));
            }
        });
    }

    private String queryDisplayName(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) return c.getString(idx);
            }
        } catch (Exception ignored) {
        }
        String last = uri.getLastPathSegment();
        if (last != null && last.contains("/")) {
            last = last.substring(last.lastIndexOf('/') + 1);
        }
        return last;
    }

    private static class FolioWebView extends WebView {
        volatile boolean suppressSelectionMenu = false;

        public FolioWebView(Context ctx) {
            super(ctx);
        }

        private ActionMode.Callback wrapCallback(final ActionMode.Callback orig) {
            if (!suppressSelectionMenu || orig == null) {
                return orig;
            }
            if (Build.VERSION.SDK_INT >= 23 && orig instanceof ActionMode.Callback2) {
                final ActionMode.Callback2 orig2 = (ActionMode.Callback2) orig;
                return new ActionMode.Callback2() {
                    @Override
                    public boolean onCreateActionMode(ActionMode mode, Menu menu) {
                        boolean res = orig2.onCreateActionMode(mode, menu);
                        if (menu != null) menu.clear();
                        return res;
                    }

                    @Override
                    public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
                        boolean res = orig2.onPrepareActionMode(mode, menu);
                        if (menu != null) menu.clear();
                        return res;
                    }

                    @Override
                    public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
                        return false;
                    }

                    @Override
                    public void onDestroyActionMode(ActionMode mode) {
                        orig2.onDestroyActionMode(mode);
                    }

                    @Override
                    public void onGetContentRect(ActionMode mode, View view, Rect outRect) {
                        // 将系统 FloatingToolbar 锚点移至屏外，避免国产 ROM 异步注入 AI/翻译菜单或空浮条闪现（不影响蓝色选区拖柄）
                        if (outRect != null) {
                            outRect.set(-10000, -10000, -10000, -10000);
                        }
                    }
                };
            }
            return new ActionMode.Callback() {
                @Override
                public boolean onCreateActionMode(ActionMode mode, Menu menu) {
                    boolean res = orig.onCreateActionMode(mode, menu);
                    if (menu != null) menu.clear();
                    return res;
                }

                @Override
                public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
                    boolean res = orig.onPrepareActionMode(mode, menu);
                    if (menu != null) menu.clear();
                    return res;
                }

                @Override
                public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
                    return false;
                }

                @Override
                public void onDestroyActionMode(ActionMode mode) {
                    orig.onDestroyActionMode(mode);
                }
            };
        }

        @Override
        public ActionMode startActionMode(ActionMode.Callback callback) {
            return super.startActionMode(wrapCallback(callback));
        }

        @Override
        public ActionMode startActionMode(ActionMode.Callback callback, int type) {
            return super.startActionMode(wrapCallback(callback), type);
        }
    }

    @Override
    public void onActionModeStarted(final ActionMode mode) {
        // 阅读正文选字时清空系统默认菜单项（含异步 TextClassifier 兜底），但保留 ActionMode 与选区拖柄；输入框聚焦时放行系统粘贴/复制
        if (shouldSuppressSelectionMenu() && mode != null && mode.getMenu() != null) {
            mode.getMenu().clear();
            if (webView != null) {
                webView.post(() -> {
                    if (shouldSuppressSelectionMenu() && mode.getMenu() != null) {
                        mode.getMenu().clear();
                    }
                });
            }
        }
        super.onActionModeStarted(mode);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            webView.evaluateJavascript("window.__folioOnBack ? window.__folioOnBack() : false", value -> {
                if (!"true".equals(value)) {
                    moveTaskToBack(true);
                }
            });
            return true;
        }
        if (volumePagingEnabled && (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || keyCode == KeyEvent.KEYCODE_VOLUME_UP)) {
            final String dir = keyCode == KeyEvent.KEYCODE_VOLUME_DOWN ? "down" : "up";
            webView.evaluateJavascript("window.__folioVolumeKey ? window.__folioVolumeKey('" + dir + "') : false", value -> {
                // handled inside reader when open
            });
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        if (executor != null) executor.shutdownNow();
        if (webView != null) webView.destroy();
        super.onDestroy();
    }

    private class AndroidBridge {
        @JavascriptInterface
        public void pickEpub() {
            pickEpubForBook("");
        }

        @JavascriptInterface
        public void pickEpubForBook(final String targetBookId) {
            pendingImportTargetBookId = targetBookId == null ? "" : targetBookId;
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                        "application/epub+zip",
                        "application/x-mobipocket-ebook",
                        "application/vnd.amazon.ebook",
                        "application/octet-stream",
                        "*/*"
                });
                try {
                    startActivityForResult(intent, REQ_PICK_EPUB);
                } catch (Exception e) {
                    pendingImportTargetBookId = "";
                    Toast.makeText(MainActivity.this, "无法打开文件选择器", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public String getStore(String key) {
            File f = storeFile(key);
            if (!f.exists()) return "";
            try (FileInputStream fis = new FileInputStream(f);
                 ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = fis.read(buf)) != -1) bos.write(buf, 0, n);
                return bos.toString("UTF-8");
            } catch (IOException e) {
                return "";
            }
        }

        @JavascriptInterface
        public void setStore(String key, String value) {
            File f = storeFile(key);
            File tmp = new File(storeDir, f.getName() + ".tmp");
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write((value == null ? "" : value).getBytes(StandardCharsets.UTF_8));
                fos.flush();
            } catch (IOException ignored) {
                return;
            }
            if (f.exists()) f.delete();
            tmp.renameTo(f);
        }

        @JavascriptInterface
        public boolean deleteBook(String id) {
            String safe = id.replaceAll("[^a-zA-Z0-9_-]", "");
            boolean ok = true;
            for (String ext : new String[]{".epub", ".mobi"}) {
                File f = new File(booksDir, safe + ext);
                if (f.exists() && !f.delete()) ok = false;
            }
            return ok;
        }

        @JavascriptInterface
        public String listLocalBooks() {
            JSONArray arr = new JSONArray();
            File[] files = booksDir.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (!f.isFile()) continue;
                    String name = f.getName();
                    if (name.endsWith(".epub") || name.endsWith(".mobi")) {
                        try {
                            JSONObject o = new JSONObject();
                            o.put("id", name.substring(0, name.length() - 5));
                            o.put("format", name.endsWith(".mobi") ? "mobi" : "epub");
                            o.put("fileName", name);
                            o.put("size", f.length());
                            o.put("url", APP_ORIGIN + "/books/" + name);
                            arr.put(o);
                        } catch (Exception ignored) {
                        }
                    }
                }
            }
            return arr.toString();
        }

        @JavascriptInterface
        public void setThemeColors(String bgHex, String navHex, boolean lightIcons) {
            applyThemeColors(bgHex, navHex, lightIcons);
        }

        @JavascriptInterface
        public void setImmersive(final boolean enabled) {
            readingImmersive = enabled;
            if (!enabled) webInputFocused = false;
            runOnUiThread(() -> {
                syncSelectionMenuSuppression();
                Window w = getWindow();
                if (Build.VERSION.SDK_INT >= 30) {
                    WindowInsetsController ctrl = w.getInsetsController();
                    if (ctrl != null) {
                        if (enabled) {
                            ctrl.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                            ctrl.hide(WindowInsets.Type.statusBars());
                        } else {
                            ctrl.show(WindowInsets.Type.statusBars());
                        }
                    }
                } else {
                    View decor = w.getDecorView();
                    int flags = decor.getSystemUiVisibility();
                    if (enabled) {
                        flags |= View.SYSTEM_UI_FLAG_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
                    } else {
                        flags &= ~(View.SYSTEM_UI_FLAG_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
                    }
                    decor.setSystemUiVisibility(flags);
                }
            });
        }

        @JavascriptInterface
        public void setWebInputFocused(final boolean focused) {
            webInputFocused = focused;
            runOnUiThread(MainActivity.this::syncSelectionMenuSuppression);
        }

        @JavascriptInterface
        public void setVolumePaging(boolean enabled) {
            volumePagingEnabled = enabled;
        }

        @JavascriptInterface
        public void openExternalUrl(String url) {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "无法打开浏览器", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @SuppressLint("SetJavaScriptEnabled")
        @JavascriptInterface
        public void startBaiduOAuth(final String authUrl) {
            runOnUiThread(() -> {
                final Dialog dialog = new Dialog(MainActivity.this, android.R.style.Theme_DeviceDefault_Light_NoActionBar);
                LinearLayout root = new LinearLayout(MainActivity.this);
                root.setOrientation(LinearLayout.VERTICAL);
                root.setBackgroundColor(Color.WHITE);

                LinearLayout topBar = new LinearLayout(MainActivity.this);
                topBar.setOrientation(LinearLayout.HORIZONTAL);
                topBar.setGravity(Gravity.CENTER_VERTICAL);
                topBar.setBackgroundColor(Color.parseColor("#F7F6F2"));
                int pad = (int) (12 * getResources().getDisplayMetrics().density);
                topBar.setPadding(pad, pad, pad, pad);

                TextView title = new TextView(MainActivity.this);
                title.setText("百度网盘授权");
                title.setTextColor(Color.parseColor("#1F2328"));
                title.setTextSize(16);
                LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                topBar.addView(title, tp);

                TextView closeBtn = new TextView(MainActivity.this);
                closeBtn.setText("关闭");
                closeBtn.setTextColor(Color.parseColor("#1B88EE"));
                closeBtn.setTextSize(15);
                closeBtn.setPadding(pad, pad / 3, pad / 2, pad / 3);
                closeBtn.setOnClickListener(v -> dialog.dismiss());
                topBar.addView(closeBtn);

                root.addView(topBar, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

                final WebView authWeb = new WebView(MainActivity.this);
                WebSettings ws = authWeb.getSettings();
                ws.setJavaScriptEnabled(true);
                ws.setDomStorageEnabled(true);
                ws.setUseWideViewPort(true);
                ws.setLoadWithOverviewMode(true);

                final boolean[] handled = {false};
                authWeb.setWebViewClient(new WebViewClient() {
                    private boolean checkUrl(String url) {
                        if (url == null || handled[0]) return false;
                        if (url.contains("login_success") && url.contains("access_token=")) {
                            handled[0] = true;
                            dialog.dismiss();
                            dispatchOAuth(url);
                            return true;
                        }
                        if (url.startsWith("folio://oauth")) {
                            handled[0] = true;
                            dialog.dismiss();
                            dispatchOAuth(url);
                            return true;
                        }
                        return false;
                    }

                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        return checkUrl(request.getUrl() != null ? request.getUrl().toString() : null);
                    }

                    @Override
                    public void onPageStarted(WebView view, String url, Bitmap favicon) {
                        checkUrl(url);
                    }
                });

                root.addView(authWeb, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
                dialog.setContentView(root);
                dialog.setOnDismissListener(d -> authWeb.destroy());
                Window win = dialog.getWindow();
                if (win != null) {
                    win.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT);
                }
                dialog.show();
                authWeb.loadUrl(authUrl);
            });
        }

        @JavascriptInterface
        public void shareText(String text) {
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_SEND);
                i.setType("text/plain");
                i.putExtra(Intent.EXTRA_TEXT, text);
                try {
                    startActivity(Intent.createChooser(i, "分享摘录"));
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public void showToast(String msg) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
        }

        @JavascriptInterface
        public void httpRequest(final String reqId, final String method, final String urlStr, final String headersJson, final String body) {
            executor.execute(() -> {
                HttpURLConnection conn = null;
                try {
                    String currentUrl = urlStr;
                    String reqMethod = method == null ? "GET" : method;
                    int code = 0;
                    for (int hop = 0; hop < 5; hop++) {
                        conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                        conn.setRequestMethod(reqMethod);
                        conn.setConnectTimeout(8000);
                        conn.setReadTimeout(12000);
                        conn.setInstanceFollowRedirects(false);
                        conn.setRequestProperty("User-Agent", MOBILE_CHROME_UA);
                        String extraCookie = "";
                        if (headersJson != null && !headersJson.isEmpty()) {
                            JSONObject h = new JSONObject(headersJson);
                            Iterator<String> it = h.keys();
                            while (it.hasNext()) {
                                String k = it.next();
                                String v = h.optString(k, "");
                                if ("cookie".equalsIgnoreCase(k)) {
                                    extraCookie = v;
                                } else {
                                    conn.setRequestProperty(k, v);
                                }
                            }
                        }
                        String webCookie = CookieManager.getInstance().getCookie(currentUrl);
                        String mergedCookie = mergeCookies(webCookie, extraCookie);
                        if (!mergedCookie.isEmpty()) {
                            conn.setRequestProperty("Cookie", mergedCookie);
                        }
                        if (body != null && !body.isEmpty() && ("POST".equalsIgnoreCase(reqMethod) || "PUT".equalsIgnoreCase(reqMethod))) {
                            conn.setDoOutput(true);
                            try (OutputStream os = conn.getOutputStream()) {
                                os.write(body.getBytes(StandardCharsets.UTF_8));
                            }
                        }
                        code = conn.getResponseCode();
                        if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                            String loc = conn.getHeaderField("Location");
                            if (loc == null || loc.isEmpty()) break;
                            String nextUrl = new URL(new URL(currentUrl), loc).toString();
                            if (nextUrl.equals(currentUrl)) break;
                            conn.disconnect();
                            currentUrl = nextUrl;
                            if (code == 303) reqMethod = "GET";
                            continue;
                        }
                        break;
                    }
                    InputStream is = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
                    String resp = readAll(is);
                    callbackHttp(reqId, code, resp, "");
                } catch (Exception e) {
                    callbackHttp(reqId, 0, "", e.getMessage() == null ? "网络请求失败" : e.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            });
        }

        @JavascriptInterface
        public void downloadBook(final String reqId, final String urlStr, final String bookId, final String headersJson) {
            executor.execute(() -> {
                HttpURLConnection conn = null;
                try {
                    String safeId = bookId.replaceAll("[^a-zA-Z0-9_-]", "");
                    File tmp = new File(booksDir, safeId + ".part");
                    String currentUrl = urlStr;
                    int code = 0;
                    for (int hop = 0; hop < 6; hop++) {
                        conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                        conn.setConnectTimeout(10000);
                        conn.setReadTimeout(25000);
                        conn.setInstanceFollowRedirects(false);
                        conn.setRequestProperty("User-Agent", MOBILE_CHROME_UA);
                        String extraCookie = "";
                        if (headersJson != null && !headersJson.isEmpty()) {
                            JSONObject h = new JSONObject(headersJson);
                            Iterator<String> it = h.keys();
                            while (it.hasNext()) {
                                String k = it.next();
                                String v = h.optString(k, "");
                                if ("cookie".equalsIgnoreCase(k)) {
                                    extraCookie = v;
                                } else {
                                    conn.setRequestProperty(k, v);
                                }
                            }
                        }
                        String webCookie = CookieManager.getInstance().getCookie(currentUrl);
                        String mergedCookie = mergeCookies(webCookie, extraCookie);
                        if (!mergedCookie.isEmpty()) {
                            conn.setRequestProperty("Cookie", mergedCookie);
                        }
                        code = conn.getResponseCode();
                        if (code >= 300 && code < 400) {
                            String loc = conn.getHeaderField("Location");
                            if (loc == null || loc.isEmpty()) break;
                            String nextUrl = new URL(new URL(currentUrl), loc).toString();
                            if (nextUrl.equals(currentUrl)) break;
                            conn.disconnect();
                            currentUrl = nextUrl;
                            continue;
                        }
                        break;
                    }
                    if (code < 200 || code >= 300 || conn == null) {
                        callbackHttp(reqId, code, "", "下载失败 HTTP " + code);
                        return;
                    }
                    long totalLen = conn.getContentLengthLong();
                    long total = 0;
                    int lastPct = -1;
                    long lastEmit = 0;
                    byte[] header = new byte[68];
                    int headerLen = 0;
                    try (InputStream is = conn.getInputStream();
                         OutputStream os = new FileOutputStream(tmp)) {
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = is.read(buf)) != -1) {
                            if (headerLen < header.length) {
                                int take = Math.min(header.length - headerLen, n);
                                System.arraycopy(buf, 0, header, headerLen, take);
                                headerLen += take;
                            }
                            os.write(buf, 0, n);
                            total += n;
                            if (totalLen > 0) {
                                int pct = (int) Math.min(99, (total * 100L) / totalLen);
                                long now = System.currentTimeMillis();
                                if (pct != lastPct && now - lastEmit >= 80) {
                                    lastPct = pct;
                                    lastEmit = now;
                                    notifyDownloadProgress(safeId, pct);
                                }
                            } else {
                                long now = System.currentTimeMillis();
                                if (now - lastEmit >= 180) {
                                    lastEmit = now;
                                    int est = (int) Math.min(92, 15 + (total * 77L) / (total + 512L * 1024L));
                                    if (est != lastPct) {
                                        lastPct = est;
                                        notifyDownloadProgress(safeId, est);
                                    }
                                }
                            }
                        }
                    }
                    String ext = detectBookExtension(header, headerLen, total);
                    if (ext == null) {
                        tmp.delete();
                        callbackHttp(reqId, code, "", "下载内容不是有效的 EPUB 或 MOBI 文件");
                        return;
                    }
                    File out = new File(booksDir, safeId + ext);
                    deleteOtherBookVariants(safeId, ext);
                    if (out.exists()) out.delete();
                    tmp.renameTo(out);
                    JSONObject res = new JSONObject();
                    res.put("id", safeId);
                    res.put("format", ext.substring(1));
                    res.put("size", total);
                    res.put("url", APP_ORIGIN + "/books/" + safeId + ext);
                    callbackHttp(reqId, 200, res.toString(), "");
                } catch (Exception e) {
                    callbackHttp(reqId, 0, "", e.getMessage() == null ? "下载失败" : e.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            });
        }

        private File storeFile(String key) {
            String safe = key.replaceAll("[^a-zA-Z0-9._-]", "_");
            return new File(storeDir, safe + ".json");
        }

        @JavascriptInterface
        public void openZlibWebLogin(final String domainInput) {
            final String domain = sanitizeZlibDomain(domainInput);
            runOnUiThread(() -> showZlibWebLoginDialog(domain));
        }

        @JavascriptInterface
        public void probeZlibDomain(final String reqId, final String domainInput) {
            executor.execute(() -> {
                JSONObject res = probeZlibDomainSync(domainInput);
                boolean ok = res.optBoolean("ok", false);
                callbackHttp(reqId, ok ? 200 : 502, res.toString(), ok ? "" : res.optString("error", "域名不可用"));
            });
        }

        @JavascriptInterface
        public void baiduUploadText(final String reqId, final String accessToken, final String remotePath, final String textContent) {
            executor.execute(() -> {
                try {
                    byte[] data = (textContent == null ? "" : textContent).getBytes(StandardCharsets.UTF_8);
                    JSONObject res = baiduUploadSync(accessToken, remotePath, null, data);
                    callbackHttp(reqId, 200, res.toString(), "");
                } catch (Exception e) {
                    callbackHttp(reqId, 500, "", e.getMessage() == null ? "上传同步文件失败" : e.getMessage());
                }
            });
        }

        @JavascriptInterface
        public void baiduUploadBook(final String reqId, final String accessToken, final String bookId, final String remotePath) {
            executor.execute(() -> {
                try {
                    String safeId = (bookId == null ? "" : bookId).replaceAll("[^a-zA-Z0-9_-]", "");
                    File f = findLocalBookFile(safeId);
                    if (f == null || !f.exists()) {
                        callbackHttp(reqId, 404, "", "本地未找到电子书文件");
                        return;
                    }
                    String targetPath = remotePath;
                    if (targetPath == null || targetPath.trim().isEmpty()) {
                        targetPath = "/apps/Folio/books/" + f.getName();
                    }
                    JSONObject res = baiduUploadSync(accessToken, targetPath, f, null);
                    res.put("fileName", f.getName());
                    res.put("format", f.getName().endsWith(".mobi") ? "mobi" : "epub");
                    callbackHttp(reqId, 200, res.toString(), "");
                } catch (Exception e) {
                    callbackHttp(reqId, 500, "", e.getMessage() == null ? "上传书籍到网盘失败" : e.getMessage());
                }
            });
        }

        @JavascriptInterface
        public void baiduDownloadBook(final String reqId, final String accessToken, final String remotePath, final String bookId) {
            executor.execute(() -> {
                try {
                    String safeId = (bookId == null ? "" : bookId).replaceAll("[^a-zA-Z0-9_-]", "");
                    if (safeId.isEmpty()) throw new IOException("无效书籍 ID");
                    JSONObject res = baiduDownloadBookSync(accessToken, remotePath, safeId);
                    callbackHttp(reqId, 200, res.toString(), "");
                } catch (Exception e) {
                    callbackHttp(reqId, 500, "", e.getMessage() == null ? "从网盘下载书籍失败" : e.getMessage());
                }
            });
        }

        @JavascriptInterface
        public void openWebBookBrowser(final String url, final String targetBookId, final String title) {
            if (url == null || (!url.startsWith("http://") && !url.startsWith("https://"))) return;
            runOnUiThread(() -> showWebBookBrowserDialog(url, targetBookId, title));
        }

        @JavascriptInterface
        public void bgWebEval(final String reqId, final String url, final String jsScript, final int timeoutMs) {
            if (url == null || (!url.startsWith("http://") && !url.startsWith("https://"))) {
                callbackHttp(reqId, 400, "", "无效 URL");
                return;
            }
            runOnUiThread(() -> runBgWebEval(reqId, url, jsScript, timeoutMs));
        }

        @JavascriptInterface
        public void bgWebDownloadBook(final String reqId, final String pageUrl, final String dlUrl, final String bookId) {
            if (dlUrl == null || (!dlUrl.startsWith("http://") && !dlUrl.startsWith("https://"))) {
                callbackHttp(reqId, 400, "", "无效下载 URL");
                return;
            }
            runOnUiThread(() -> runBgWebDownloadBook(reqId, pageUrl, dlUrl, bookId));
        }

        private String readAll(InputStream is) throws IOException {
            if (is == null) return "";
            try (ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = is.read(buf)) != -1) bos.write(buf, 0, n);
                return bos.toString("UTF-8");
            }
        }

        private void callbackHttp(final String reqId, final int status, final String body, final String err) {
            notifyJsHttp(reqId, status, body, err);
        }
    }
}
