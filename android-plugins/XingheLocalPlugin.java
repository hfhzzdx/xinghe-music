package com.xinghe.music;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 星河音乐安卓本地音乐库插件（XingheLocal）
 * - pickFolder: 系统 SAF 目录选择器（ACTION_OPEN_DOCUMENT_TREE），持久化读取授权，递归扫描该目录
 *   及其子目录下的音频文件（mp3/flac/m4a/aac/ogg/opus/wav/wma/ape/aiff/mka）与同名 .lrc 歌词
 * - pickFiles: ACTION_OPEN_DOCUMENT 多选音频与 .lrc 歌词，同样持久化授权并合并进本地库
 * - scanFolder: 重新扫描已保存的目录 + 已导入文件（下次打开自动调用，断网可用）
 * - clearLibrary: 清空记住的目录与导入记录（不删除用户文件）
 * - 本地内置 127.0.0.1 回环 HTTP 流媒体服务，支持 Range/206：WebView 音频可直接流式播放与拖动，
 *   不把整首歌读进内存；只监听本机回环地址，且只能访问已扫描到的音频
 */
@CapacitorPlugin(name = "XingheLocal")
public class XingheLocalPlugin extends Plugin {
    private static final String PREFS = "xinghe_local";
    private static final String[] AUDIO_EXTS = {
        "mp3", "flac", "m4a", "aac", "ogg", "oga", "opus", "wav", "wma", "aiff", "aif", "ape", "mka"
    };
    private static final java.util.regex.Pattern LRC_TIME = java.util.regex.Pattern.compile("\\[\\d{1,3}:\\d{1,2}");

    private final Object scanLock = new Object();
    private final Map<Integer, StreamInfo> streams = new ConcurrentHashMap<>();
    private final AtomicInteger nextStreamId = new AtomicInteger(1);
    private ServerSocket serverSocket;
    private int serverPort = 0;
    private final Object serverLock = new Object();

    private static class Entry {
        String path;
        String name;
        Uri uri;
        long size;
        long mtime;
        String lyricText;
    }

    private static class StreamInfo {
        Uri uri;
        long size;
        String mime;
    }

    private SharedPreferences prefs() {
        return getContext().getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private ContentResolver resolver() {
        return getContext().getApplicationContext().getContentResolver();
    }

    @PluginMethod
    public void getState(PluginCall call) {
        String folderUri = prefs().getString("folder_uri", "");
        ArrayList<String> imports = loadImportUris();
        JSObject ret = new JSObject();
        ret.put("hasFolder", folderUri != null && !folderUri.isEmpty());
        ret.put("folderName", prefs().getString("folder_name", ""));
        ret.put("importCount", imports.size());
        call.resolve(ret);
    }

    @PluginMethod
    public void clearLibrary(PluginCall call) {
        prefs().edit().remove("folder_uri").remove("folder_name").remove("import_uris").apply();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void pickFolder(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, intent, "pickFolderResult");
        } catch (Exception e) {
            call.reject("无法打开文件夹选择器: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void pickFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("已取消选择");
            return;
        }
        Uri treeUri = result.getData().getData();
        try {
            resolver().takePersistableUriPermission(treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception ignored) { }
        String name = displayName(treeUri);
        prefs().edit()
            .putString("folder_uri", treeUri.toString())
            .putString("folder_name", name)
            .remove("import_uris")
            .apply();
        scanAsync(call, name, 0);
    }

    @PluginMethod
    public void pickFiles(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, intent, "pickFilesResult");
        } catch (Exception e) {
            call.reject("无法打开文件选择器: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void pickFilesResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("已取消选择");
            return;
        }
        Intent data = result.getData();
        List<Uri> uris = new ArrayList<>();
        try {
            if (data.getClipData() != null) {
                int count = data.getClipData().getItemCount();
                for (int i = 0; i < count; i++) {
                    Uri u = data.getClipData().getItemAt(i).getUri();
                    if (u != null) uris.add(u);
                }
            } else if (data.getData() != null) {
                uris.add(data.getData());
            }
        } catch (Exception e) {
            call.reject("读取所选文件失败: " + e.getMessage());
            return;
        }
        if (uris.isEmpty()) {
            call.reject("未选择文件");
            return;
        }
        ArrayList<String> existing = loadImportUris();
        Set<String> seen = new HashSet<>(existing);
        int added = 0;
        for (Uri u : uris) {
            try {
                resolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) { }
            String s = u.toString();
            if (!seen.contains(s)) {
                existing.add(s);
                seen.add(s);
                added++;
            }
        }
        saveImportUris(existing);
        scanAsync(call, null, added);
    }

    @PluginMethod
    public void scanFolder(PluginCall call) {
        scanAsync(call, null, 0);
    }

    private ArrayList<String> loadImportUris() {
        ArrayList<String> out = new ArrayList<>();
        String raw = prefs().getString("import_uris", "");
        if (raw != null && !raw.isEmpty()) {
            try {
                JSONArray arr = new JSONArray(raw);
                for (int i = 0; i < arr.length(); i++) {
                    String s = arr.optString(i, "");
                    if (s != null && !s.isEmpty()) out.add(s);
                }
            } catch (Exception ignored) { }
        }
        return out;
    }

    private void saveImportUris(List<String> list) {
        try {
            JSONArray arr = new JSONArray();
            for (String s : list) arr.put(s);
            prefs().edit().putString("import_uris", arr.toString()).apply();
        } catch (Exception ignored) { }
    }

    private void scanAsync(final PluginCall call, final String folderNameOverride, final int added) {
        final String folderUri = prefs().getString("folder_uri", "");
        final ArrayList<String> imports = loadImportUris();
        if ((folderUri == null || folderUri.isEmpty()) && imports.isEmpty()) {
            call.reject("尚未选择音乐文件夹");
            return;
        }
        new Thread(() -> {
            try {
                synchronized (scanLock) {
                    openServer();
                    ScanResult sr = scanAll(folderUri, imports);
                    JSArray arr = new JSArray();
                    for (Entry e : sr.entries) {
                        JSObject o = new JSObject();
                        o.put("path", e.path);
                        o.put("size", e.size);
                        o.put("mtime", e.mtime);
                        o.put("url", addStream(e.uri, e.size, e.name));
                        o.put("lyricText", e.lyricText == null ? "" : e.lyricText);
                        arr.put(o);
                    }
                    JSObject ret = new JSObject();
                    String name = folderNameOverride != null ? folderNameOverride : prefs().getString("folder_name", "");
                    ret.put("name", name == null ? "" : name);
                    ret.put("entries", arr);
                    ret.put("added", added);
                    ret.put("hasFolder", folderUri != null && !folderUri.isEmpty());
                    ret.put("importCount", imports.size());
                    finish(call, ret, null);
                }
            } catch (Exception e) {
                String msg = e.getMessage();
                finish(call, null, "扫描本地音乐失败: " + (msg == null ? e.toString() : msg));
            }
        }, "xinghe-local-scan").start();
    }

    private static class ScanResult {
        List<Entry> entries = new ArrayList<>();
    }

    private ScanResult scanAll(String folderUri, List<String> imports) {
        ScanResult sr = new ScanResult();
        Map<String, String> lrcMap = new ConcurrentHashMap<>();
        Map<String, String> txtMap = new ConcurrentHashMap<>();
        Set<String> seenUris = new HashSet<>();
        if (folderUri != null && !folderUri.isEmpty()) {
            try {
                Uri treeUri = Uri.parse(folderUri);
                String rootId = DocumentsContract.getTreeDocumentId(treeUri);
                walkTree(treeUri, rootId, "", sr.entries, lrcMap, txtMap, seenUris, 0);
            } catch (Exception ignored) { }
        }
        for (String s : imports) {
            try {
                Uri u = Uri.parse(s);
                scanImported(u, sr.entries, lrcMap, txtMap, seenUris);
            } catch (Exception ignored) { }
        }
        for (Entry e : sr.entries) {
            String key = stripExt(e.path).toLowerCase(Locale.ROOT);
            String txt = lrcMap.get(key);
            // 兼容旧版本下载的歌词被系统改名为同名 .txt（内容含 LRC 时间轴才算歌词），.lrc 始终优先
            if (txt == null || txt.isEmpty()) txt = txtMap.get(key);
            if (txt != null && !txt.isEmpty()) e.lyricText = txt;
        }
        return sr;
    }

    private void walkTree(Uri treeUri, String parentDocId, String prefix, List<Entry> out,
                          Map<String, String> lrcMap, Map<String, String> txtMap, Set<String> seenUris, int depth) {
        if (depth > 16) return;
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        Cursor c = null;
        try {
            c = resolver().query(children, new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED
            }, null, null, null);
            if (c == null) return;
            while (c.moveToNext()) {
                String docId = c.getString(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                long size = c.isNull(3) ? 0 : c.getLong(3);
                long mtime = c.isNull(4) ? 0 : c.getLong(4);
                if (docId == null || name == null || name.startsWith(".")) continue;
                String rel = prefix.isEmpty() ? name : (prefix + "/" + name);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    walkTree(treeUri, docId, rel, out, lrcMap, txtMap, seenUris, depth + 1);
                    continue;
                }
                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                classifyAndAdd(docUri, rel, name, size, mtime, out, lrcMap, txtMap, seenUris);
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) {
                try { c.close(); } catch (Exception ignored) { }
            }
        }
    }

    private void scanImported(Uri uri, List<Entry> out, Map<String, String> lrcMap, Map<String, String> txtMap, Set<String> seenUris) {
        String name = null;
        long size = 0;
        long mtime = 0;
        Cursor c = null;
        try {
            c = resolver().query(uri, new String[]{
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_SIZE,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED
            }, null, null, null);
            if (c != null && c.moveToFirst()) {
                name = c.getString(0);
                size = c.isNull(1) ? 0 : c.getLong(1);
                mtime = c.isNull(2) ? 0 : c.getLong(2);
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) {
                try { c.close(); } catch (Exception ignored) { }
            }
        }
        if (name == null || name.isEmpty()) {
            String seg = uri.getLastPathSegment();
            name = seg == null ? "" : seg;
        }
        if (name.isEmpty()) return;
        String rel = relFromDoc(uri, name);
        classifyAndAdd(uri, rel, name, size, mtime, out, lrcMap, txtMap, seenUris);
    }

    private void classifyAndAdd(Uri uri, String rel, String name, long size, long mtime,
                                List<Entry> out, Map<String, String> lrcMap, Map<String, String> txtMap, Set<String> seenUris) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".lrc")) {
            String key = stripExt(rel).toLowerCase(Locale.ROOT);
            if (!lrcMap.containsKey(key)) {
                String txt = readText(uri);
                if (txt != null && !txt.isEmpty()) lrcMap.put(key, txt);
            }
            return;
        }
        // 兼容旧版下载的歌词被系统改名为同名 .txt：只有包含 LRC 时间轴才当歌词，且优先级低于 .lrc
        if (lower.endsWith(".txt")) {
            String key = stripExt(rel).toLowerCase(Locale.ROOT);
            if (!lrcMap.containsKey(key) && !txtMap.containsKey(key)) {
                String txt = readText(uri);
                if (txt != null && LRC_TIME.matcher(txt).find()) txtMap.put(key, txt);
            }
            return;
        }
        if (!isAudioName(lower)) return;
        String key = uri.toString();
        if (!seenUris.add(key)) return;
        Entry e = new Entry();
        e.path = rel;
        e.name = name;
        e.uri = uri;
        e.size = size;
        e.mtime = mtime;
        out.add(e);
    }

    private static boolean isAudioName(String lower) {
        int dot = lower.lastIndexOf('.');
        if (dot < 0) return false;
        String ext = lower.substring(dot + 1);
        for (String x : AUDIO_EXTS) {
            if (x.equals(ext)) return true;
        }
        return false;
    }

    private static String stripExt(String rel) {
        int slash = rel.lastIndexOf('/');
        int dot = rel.lastIndexOf('.');
        return dot > slash ? rel.substring(0, dot) : rel;
    }

    private String relFromDoc(Uri uri, String name) {
        try {
            String id = DocumentsContract.getDocumentId(uri);
            if (id != null) {
                int colon = id.indexOf(':');
                String p = colon >= 0 ? id.substring(colon + 1) : id;
                while (p.startsWith("/")) p = p.substring(1);
                if (!p.isEmpty()) {
                    String[] segs = p.split("/");
                    String last = segs[segs.length - 1];
                    if (last.equals(name)) return p;
                }
            }
        } catch (Exception ignored) { }
        return name;
    }

    private String readText(Uri uri) {
        InputStream in = null;
        try {
            in = resolver().openInputStream(uri);
            if (in == null) return "";
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            int total = 0;
            int limit = 1024 * 1024;
            while (total < limit && (n = in.read(buf)) > 0) {
                int w = Math.min(n, limit - total);
                bos.write(buf, 0, w);
                total += w;
            }
            return decodeText(bos.toByteArray());
        } catch (Exception e) {
            return "";
        } finally {
            if (in != null) {
                try { in.close(); } catch (Exception ignored) { }
            }
        }
    }

    private static String decodeText(byte[] data) {
        try {
            CharsetDecoder dec = StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
            String s = dec.decode(ByteBuffer.wrap(data)).toString();
            if (s.startsWith("\uFEFF")) s = s.substring(1);
            return s;
        } catch (CharacterCodingException e) {
            try {
                String s = new String(data, Charset.forName("GBK"));
                if (s.startsWith("\uFEFF")) s = s.substring(1);
                return s;
            } catch (Exception e2) {
                return new String(data, StandardCharsets.UTF_8);
            }
        }
    }

    private String displayName(Uri treeUri) {
        try {
            String docId = DocumentsContract.getTreeDocumentId(treeUri);
            if (docId != null) {
                int idx = docId.indexOf(':');
                String path = idx >= 0 ? docId.substring(idx + 1) : docId;
                if (path == null || path.isEmpty()) return "存储根目录";
                if (path.startsWith("/")) path = path.substring(1);
                String prefix = idx >= 0 ? docId.substring(0, idx) : "";
                if ("primary".equals(prefix)) return "内部存储/" + path;
                if (!prefix.isEmpty()) return prefix + "/" + path;
                return path;
            }
        } catch (Exception ignored) { }
        String seg = treeUri.getLastPathSegment();
        return seg == null ? "音乐文件夹" : seg;
    }

    // ---------------- 本机回环 HTTP 音频流服务（支持 Range） ----------------

    private void openServer() throws IOException {
        synchronized (serverLock) {
            if (serverSocket != null && !serverSocket.isClosed() && serverPort > 0) return;
            final ServerSocket ss = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
            serverSocket = ss;
            serverPort = ss.getLocalPort();
            Thread accept = new Thread(() -> {
                while (!ss.isClosed()) {
                    try {
                        final Socket sock = ss.accept();
                        Thread t = new Thread(() -> handleClient(sock), "xinghe-local-http");
                        t.setDaemon(true);
                        t.start();
                    } catch (Exception e) {
                        if (ss.isClosed()) break;
                    }
                }
            }, "xinghe-local-http-accept");
            accept.setDaemon(true);
            accept.start();
        }
    }

    private String addStream(Uri uri, long size, String name) {
        int id = nextStreamId.getAndIncrement();
        StreamInfo info = new StreamInfo();
        info.uri = uri;
        info.size = size;
        String mime = null;
        try { mime = resolver().getType(uri); } catch (Exception ignored) { }
        if (mime == null || mime.isEmpty() || "application/octet-stream".equals(mime)) {
            mime = mimeForName(name);
        }
        info.mime = mime;
        streams.put(id, info);
        return "http://127.0.0.1:" + serverPort + "/f/" + id;
    }

    private void handleClient(Socket sock) {
        try {
            sock.setSoTimeout(15000);
            InputStream in = new BufferedInputStream(sock.getInputStream());
            OutputStream out = sock.getOutputStream();
            String reqLine = readLine(in);
            if (reqLine == null || reqLine.isEmpty()) return;
            String[] parts = reqLine.split(" ");
            String method = parts.length >= 1 ? parts[0] : "GET";
            String path = parts.length >= 2 ? parts[1] : "/";
            int q = path.indexOf('?');
            if (q >= 0) path = path.substring(0, q);
            long rangeStart = -1;
            long rangeEnd = -1;
            boolean hasRange = false;
            while (true) {
                String line = readLine(in);
                if (line == null || line.isEmpty()) break;
                int idx = line.indexOf(':');
                if (idx <= 0) continue;
                String k = line.substring(0, idx).trim().toLowerCase(Locale.ROOT);
                String v = line.substring(idx + 1).trim();
                if ("range".equals(k)) {
                    try {
                        int eq = v.indexOf('=');
                        String spec = eq >= 0 ? v.substring(eq + 1).trim() : v;
                        int comma = spec.indexOf(',');
                        if (comma >= 0) spec = spec.substring(0, comma);
                        int dash = spec.indexOf('-');
                        if (dash >= 0) {
                            String s1 = spec.substring(0, dash).trim();
                            String s2 = spec.substring(dash + 1).trim();
                            if (!s1.isEmpty()) rangeStart = Long.parseLong(s1);
                            if (!s2.isEmpty()) rangeEnd = Long.parseLong(s2);
                            hasRange = true;
                        }
                    } catch (Exception ignored) { }
                }
            }
            if ("OPTIONS".equalsIgnoreCase(method)) {
                writeHeaders(out, 204, "No Content", "text/plain", 0, null, false);
                return;
            }
            if (!path.startsWith("/f/") || path.length() <= 3) {
                writeHeaders(out, 404, "Not Found", "text/plain", 0, null, true);
                return;
            }
            int id;
            try { id = Integer.parseInt(path.substring(3)); } catch (Exception e) { id = -1; }
            StreamInfo info = id >= 0 ? streams.get(id) : null;
            if (info == null) {
                writeHeaders(out, 404, "Not Found", "text/plain", 0, null, true);
                return;
            }
            long total = info.size;
            if (total <= 0) {
                AssetFileDescriptor afd = null;
                try {
                    afd = resolver().openAssetFileDescriptor(info.uri, "r");
                    if (afd != null) total = afd.getLength();
                } catch (Exception ignored) {
                } finally {
                    if (afd != null) try { afd.close(); } catch (Exception ignored) { }
                }
            }
            boolean head = "HEAD".equalsIgnoreCase(method);
            String mime = info.mime == null ? "application/octet-stream" : info.mime;
            if (hasRange && total > 0) {
                long start = rangeStart >= 0 ? rangeStart : 0;
                long end = rangeEnd >= 0 ? rangeEnd : (total - 1);
                if (end >= total) end = total - 1;
                if (start < 0 || start > end || start >= total) {
                    writeHeaders(out, 416, "Range Not Satisfiable", mime, 0, "bytes */" + total, false);
                    return;
                }
                long length = end - start + 1;
                writeHeaders(out, 206, "Partial Content", mime, length, "bytes " + start + "-" + end + "/" + total, true);
                if (!head) streamRange(info.uri, start, length, out);
                return;
            }
            if (total > 0) {
                writeHeaders(out, 200, "OK", mime, total, null, true);
                if (!head) streamRange(info.uri, 0, total, out);
            } else {
                writeHeaders(out, 200, "OK", mime, 0, null, false);
                if (!head) streamRange(info.uri, 0, -1, out);
            }
        } catch (Exception ignored) {
        } finally {
            try { sock.close(); } catch (Exception ignored) { }
        }
    }

    private void streamRange(Uri uri, long start, long length, OutputStream out) throws IOException {
        InputStream in = null;
        try {
            in = resolver().openInputStream(uri);
            if (in == null) return;
            if (start > 0) skipFully(in, start);
            byte[] buf = new byte[64 * 1024];
            long remain = length;
            while (remain != 0) {
                int want = remain > 0 ? (int) Math.min(buf.length, remain) : buf.length;
                int n = in.read(buf, 0, want);
                if (n <= 0) break;
                out.write(buf, 0, n);
                if (remain > 0) remain -= n;
            }
            out.flush();
        } catch (Exception ignored) {
        } finally {
            if (in != null) {
                try { in.close(); } catch (Exception ignored) { }
            }
        }
    }

    private static void skipFully(InputStream in, long skip) throws IOException {
        long remain = skip;
        byte[] buf = new byte[8192];
        while (remain > 0) {
            long s = in.skip(remain);
            if (s <= 0) {
                int n = in.read(buf, 0, (int) Math.min(buf.length, remain));
                if (n <= 0) break;
                remain -= n;
            } else {
                remain -= s;
            }
        }
    }

    private void writeHeaders(OutputStream out, int code, String status, String mime, long contentLength,
                              String contentRange, boolean includeLength) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(" ").append(status).append("\r\n");
        sb.append("Content-Type: ").append(mime == null ? "application/octet-stream" : mime).append("\r\n");
        if (includeLength) sb.append("Content-Length: ").append(contentLength).append("\r\n");
        if (contentRange != null) sb.append("Content-Range: ").append(contentRange).append("\r\n");
        sb.append("Accept-Ranges: bytes\r\n");
        sb.append("Access-Control-Allow-Origin: *\r\n");
        sb.append("Access-Control-Allow-Headers: Range, Content-Type\r\n");
        sb.append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n");
        sb.append("Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        out.flush();
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        int b;
        boolean any = false;
        while ((b = in.read()) >= 0) {
            any = true;
            if (b == '\n') break;
            if (b != '\r') bos.write(b);
            if (bos.size() > 8192) break;
        }
        if (!any) return null;
        return new String(bos.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String mimeForName(String name) {
        String l = name == null ? "" : name.toLowerCase(Locale.ROOT);
        if (l.endsWith(".mp3")) return "audio/mpeg";
        if (l.endsWith(".flac")) return "audio/flac";
        if (l.endsWith(".m4a")) return "audio/mp4";
        if (l.endsWith(".aac")) return "audio/aac";
        if (l.endsWith(".ogg") || l.endsWith(".oga") || l.endsWith(".opus")) return "audio/ogg";
        if (l.endsWith(".wav")) return "audio/wav";
        if (l.endsWith(".wma")) return "audio/x-ms-wma";
        if (l.endsWith(".ape") || l.endsWith(".aiff") || l.endsWith(".aif")) return "audio/x-ape";
        if (l.endsWith(".mka")) return "audio/x-matroska";
        return "application/octet-stream";
    }

    private void finish(final PluginCall call, final JSObject ret, final String error) {
        if (call == null) return;
        Runnable r = () -> {
            if (error != null) call.reject(error);
            else call.resolve(ret);
        };
        try {
            new Handler(Looper.getMainLooper()).post(r);
        } catch (Exception e) {
            r.run();
        }
    }
}
