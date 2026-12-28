package com.xinghe.music;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.MediaStore;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.util.Locale;
import android.util.Base64;

/**
 * 星河音乐安卓原生下载插件
 * - chooseDirectory: 系统 SAF 目录选择器，持久化写入权限，之后下载保存到用户所选目录
 * - getDirectory / resetDirectory: 查询 / 恢复默认目录（Download/星河音乐）
 * - download: 原生 HttpURLConnection 下载（不经过 WebView，避免大文件 base64 传输），
 *   默认保存到公共下载目录 Download/星河音乐（Android 10+ 走 MediaStore，无需权限）
 */
@CapacitorPlugin(
    name = "XingheDownload",
    permissions = {
        @Permission(alias = "storage", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE })
    }
)
public class XingheDownloadPlugin extends Plugin {
    private static final String PREFS = "xinghe_download";
    private static final String DEFAULT_SUBDIR = "星河音乐";
    // 歌词不能用 text/plain：Android 10+ MediaStore 会把 text/plain 的 .lrc 强制改名成 .txt，
    // 用通用二进制类型才能保留 .lrc 扩展名（本地播放器与本地库都按同名 .lrc 匹配）
    private static final String LYRIC_MIME = "application/octet-stream";

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private String savedTreeUri() {
        String u = prefs().getString("tree_uri", "");
        return u == null ? "" : u;
    }

    private String savedTreeName() {
        String n = prefs().getString("tree_name", "");
        return n == null ? "" : n;
    }

    @PluginMethod
    public void getDirectory(PluginCall call) {
        JSObject ret = new JSObject();
        String uri = savedTreeUri();
        String name = savedTreeName();
        boolean custom = !uri.isEmpty();
        ret.put("custom", custom);
        ret.put("uri", uri);
        ret.put("name", (custom && !name.isEmpty()) ? name : ("下载/" + DEFAULT_SUBDIR));
        call.resolve(ret);
    }

    @PluginMethod
    public void resetDirectory(PluginCall call) {
        prefs().edit().remove("tree_uri").remove("tree_name").apply();
        JSObject ret = new JSObject();
        ret.put("custom", false);
        ret.put("name", "下载/" + DEFAULT_SUBDIR);
        call.resolve(ret);
    }

    @PluginMethod
    public void chooseDirectory(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, intent, "chooseDirectoryResult");
        } catch (Exception e) {
            call.reject("无法打开目录选择器: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void chooseDirectoryResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("已取消选择");
            return;
        }
        Uri treeUri = result.getData().getData();
        try {
            int flags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            getContext().getContentResolver().takePersistableUriPermission(treeUri, flags);
        } catch (Exception e) {
            // 个别文件管理器不支持持久授权，仍保存 uri 供本次会话尝试使用
        }
        String name = displayName(treeUri);
        prefs().edit().putString("tree_uri", treeUri.toString()).putString("tree_name", name).apply();
        JSObject ret = new JSObject();
        ret.put("uri", treeUri.toString());
        ret.put("name", name);
        call.resolve(ret);
    }

    @PluginMethod
    public void openUrl(PluginCall call) {
        String urlStr = call.getString("url");
        if (urlStr == null || urlStr.trim().isEmpty()) {
            call.reject("缺少链接");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(urlStr.trim()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("无法打开链接: " + e.getMessage());
        }
    }

    private String displayName(Uri treeUri) {
        try {
            String docId = DocumentsContract.getTreeDocumentId(treeUri);
            if (docId != null) {
                int idx = docId.indexOf(':');
                String path = idx >= 0 ? docId.substring(idx + 1) : docId;
                try { path = URLDecoder.decode(path, "UTF-8"); } catch (Exception ignored) {}
                if (path == null || path.isEmpty()) return "存储根目录";
                if (path.startsWith("/")) path = path.substring(1);
                String prefix = idx >= 0 ? docId.substring(0, idx) : "";
                if ("primary".equals(prefix)) return "内部存储/" + path;
                if (!prefix.isEmpty()) return prefix + "/" + path;
                return path;
            }
        } catch (Exception ignored) {}
        return treeUri.toString();
    }

    @PluginMethod
    public void download(PluginCall call) {
        if (Build.VERSION.SDK_INT < 29 && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storagePermCallback");
            return;
        }
        doDownload(call);
    }

    @PermissionCallback
    private void storagePermCallback(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) {
            doDownload(call);
        } else {
            call.reject("需要存储权限才能保存到下载目录");
        }
    }

    private void doDownload(final PluginCall call) {
        final String urlStr = call.getString("url");
        final String filename = call.getString("filename", "music.mp3");
        final String mime = call.getString("mime", "audio/mpeg");
        final String dataStr = call.getString("data");
        final String lyricText = call.getString("lyricText");
        final String lyricFilenameReq = call.getString("lyricFilename");
        if ((urlStr == null || urlStr.isEmpty()) && (dataStr == null || dataStr.isEmpty())) {
            call.reject("缺少下载链接");
            return;
        }
        final String treeUriStr = call.getString("uri");
        final String effectiveTree = (treeUriStr != null && !treeUriStr.isEmpty()) ? treeUriStr : savedTreeUri();
        final Double expectDurObj = call.getDouble("duration");
        final double expectDur = expectDurObj == null ? 0 : expectDurObj;

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                InputStream in;
                if (dataStr != null && !dataStr.isEmpty()) {
                    int comma = dataStr.indexOf(',');
                    if (comma < 0) throw new IOException("无效的文件数据");
                    in = new ByteArrayInputStream(Base64.decode(dataStr.substring(comma + 1), Base64.DEFAULT));
                } else {
                    conn = openConnection(urlStr, 0);
                    int code = conn.getResponseCode();
                    if (code >= 400) throw new IOException("HTTP " + code);
                    in = new BufferedInputStream(conn.getInputStream());
                }
                String[] saved = saveStream(in, filename, mime, effectiveTree);
                String savedName = saved[0];
                String where = saved[1];

                // 试听片段校验：原曲时长正常（≥80 秒或未知）但保存到的音频不足 60 秒 → 判定为试听片段，
                // 删除刚保存的文件且不写歌词，返回 trial 让前端跳过该音源换下一个
                boolean isLocalData = dataStr != null && !dataStr.isEmpty();
                if (!isLocalData) {
                    long durMs = probeDurationMs(saved[2]);
                    if (durMs > 0) {
                        double durSec = durMs / 1000.0;
                        if (durSec < 60 && (expectDur <= 0 || expectDur >= 80)) {
                            deleteSaved(saved[2]);
                            JSObject ret = new JSObject();
                            ret.put("ok", false);
                            ret.put("trial", true);
                            ret.put("duration", Math.round(durSec));
                            ret.put("error", "音源仅返回试听片段（" + Math.round(durSec) + " 秒）");
                            finish(call, ret, null);
                            return;
                        }
                    }
                }

                // 同名 .lrc 歌词与音频保存在同一目录，供本地音乐库扫描时自动匹配
                String lyricPath = "";
                boolean lyricOk = false;
                if (lyricText != null && lyricText.matches("(?s).*\\[\\d{1,3}:\\d{1,2}.*")) {
                    try {
                        String lrcName = (lyricFilenameReq != null && !lyricFilenameReq.isEmpty())
                            ? lyricFilenameReq : (savedName.replaceFirst("\\.[^.]+$", "") + ".lrc");
                        String savedBase = savedName.replaceFirst("\\.[^.]+$", "");
                        String reqBase = filename.replaceFirst("\\.[^.]+$", "");
                        if (lrcName.equals(reqBase + ".lrc") && !savedBase.equals(reqBase)) {
                            lrcName = savedBase + ".lrc";
                        }
                        byte[] lrcBytes = lyricText.getBytes("UTF-8");
                        String[] l = saveStream(new ByteArrayInputStream(lrcBytes), lrcName, LYRIC_MIME, effectiveTree);
                        String actualLrc = l[0];
                        if (actualLrc == null || !actualLrc.toLowerCase(Locale.ROOT).endsWith(".lrc")) {
                            // 个别系统/文件管理器仍按类型改写扩展名，尝试直接改回 .lrc 文件名
                            actualLrc = fixDisplayName(l[2], lrcName, actualLrc);
                        }
                        lyricOk = true;
                        lyricPath = where + "/" + actualLrc;
                    } catch (Exception ignored) { /* 歌词失败不影响音频下载结果 */ }
                }

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("filename", savedName);
                ret.put("dir", where);
                ret.put("path", where + "/" + savedName);
                ret.put("lyricOk", lyricOk);
                ret.put("lyricPath", lyricPath);
                finish(call, ret, null);
            } catch (Exception e) {
                if (conn != null) conn.disconnect();
                String msg = e.getMessage();
                finish(call, null, (msg == null || msg.isEmpty()) ? "下载失败" : msg);
            }
        }, "xinghe-download").start();
    }

    // 将输入流写入用户选择的目录 / 公共下载目录；返回 {实际文件名, 所在目录名, 文件Uri}
    private String[] saveStream(InputStream in, String filename, String mime, String effectiveTree) throws IOException {
        String savedName = filename;
        String where;
        String uriStr = "";
        if (!effectiveTree.isEmpty()) {
            // 用户通过 SAF 选择的目录
            Uri treeUri = Uri.parse(effectiveTree);
            Uri parentDoc = DocumentsContract.buildDocumentUriUsingTree(
                treeUri, DocumentsContract.getTreeDocumentId(treeUri));
            Uri doc = DocumentsContract.createDocument(getContext().getContentResolver(), parentDoc, mime, filename);
            if (doc == null) throw new IOException("无法在所选目录创建文件");
            OutputStream os = getContext().getContentResolver().openOutputStream(doc);
            if (os == null) throw new IOException("无法写入所选目录");
            try { copy(in, os); } finally { os.close(); in.close(); }
            savedName = queryDisplayName(doc, lastName(doc));
            uriStr = doc.toString();
            String dirName = savedTreeName();
            where = dirName.isEmpty() ? displayName(treeUri) : dirName;
        } else if (Build.VERSION.SDK_INT >= 29) {
            // 公共下载目录（MediaStore，无需存储权限）
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + DEFAULT_SUBDIR);
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri item = getContext().getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (item == null) throw new IOException("无法创建下载文件");
            OutputStream os = getContext().getContentResolver().openOutputStream(item);
            if (os == null) throw new IOException("无法写入下载文件");
            try { copy(in, os); } finally { os.close(); in.close(); }
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            getContext().getContentResolver().update(item, values, null, null);
            // 回读 MediaStore 实际分配的文件名（重名时系统会自动加 (1) 等后缀），保证同名歌词与音频对齐
            savedName = queryDisplayName(item, filename);
            uriStr = item.toString();
            where = "下载/" + DEFAULT_SUBDIR;
        } else {
            // Android 9 及以下
            File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), DEFAULT_SUBDIR);
            if (!dir.exists() && !dir.mkdirs()) throw new IOException("无法创建下载目录");
            File outFile = new File(dir, filename);
            String base = filename, ext = "";
            int dot = filename.lastIndexOf('.');
            if (dot > 0) { base = filename.substring(0, dot); ext = filename.substring(dot); }
            int n = 1;
            while (outFile.exists()) { outFile = new File(dir, base + " (" + (n++) + ")" + ext); }
            FileOutputStream fos = new FileOutputStream(outFile);
            try { copy(in, fos); } finally { fos.close(); in.close(); }
            savedName = outFile.getName();
            uriStr = Uri.fromFile(outFile).toString();
            where = "下载/" + DEFAULT_SUBDIR;
        }
        return new String[]{savedName, where, uriStr};
    }

    // 读取刚保存音频的时长（毫秒），失败返回 0（不判定为试听）
    private long probeDurationMs(String uriStr) {
        if (uriStr == null || uriStr.isEmpty()) return 0;
        MediaMetadataRetriever mmr = new MediaMetadataRetriever();
        try {
            Uri uri = Uri.parse(uriStr);
            if ("file".equals(uri.getScheme())) mmr.setDataSource(uri.getPath());
            else mmr.setDataSource(getContext(), uri);
            String d = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (d != null && !d.isEmpty()) return Long.parseLong(d);
        } catch (Exception ignored) {
        } finally {
            try { mmr.release(); } catch (Exception ignored) { }
        }
        return 0;
    }

    // 删除刚保存的试听片段文件
    private void deleteSaved(String uriStr) {
        if (uriStr == null || uriStr.isEmpty()) return;
        try {
            Uri uri = Uri.parse(uriStr);
            if ("file".equals(uri.getScheme())) {
                String p = uri.getPath();
                if (p != null) new File(p).delete();
            } else {
                getContext().getContentResolver().delete(uri, null, null);
            }
        } catch (Exception ignored) { }
    }

    // 查询已保存文件在系统/文件管理器里的真实显示名（MediaStore 与 SAF 文档 URI 均支持 _display_name）
    private String queryDisplayName(Uri uri, String fallback) {
        if (uri == null) return fallback;
        Cursor c = null;
        try {
            c = getContext().getContentResolver().query(uri,
                new String[]{ MediaStore.MediaColumns.DISPLAY_NAME }, null, null, null);
            if (c != null && c.moveToFirst()) {
                String n = c.getString(0);
                if (n != null && !n.isEmpty()) return n;
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) { try { c.close(); } catch (Exception ignored) { } }
        }
        return fallback;
    }

    // 把被系统改名的歌词文件改回期望文件名（如 .txt → .lrc）；失败则返回实际名字
    private String fixDisplayName(String uriStr, String wantName, String actualName) {
        if (uriStr == null || uriStr.isEmpty() || wantName == null || wantName.isEmpty()) return actualName;
        try {
            Uri uri = Uri.parse(uriStr);
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, wantName);
            getContext().getContentResolver().update(uri, v, null, null);
            String n = queryDisplayName(uri, wantName);
            if (n != null && n.toLowerCase(Locale.ROOT).endsWith(".lrc")) return n;
        } catch (Exception ignored) { }
        return actualName;
    }

    private HttpURLConnection openConnection(String urlStr, int depth) throws IOException {
        URL url = new URL(urlStr);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(30000);
        conn.setInstanceFollowRedirects(false);
        conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36");
        int code = conn.getResponseCode();
        if ((code == 301 || code == 302 || code == 303 || code == 307 || code == 308) && depth < 6) {
            String loc = conn.getHeaderField("Location");
            conn.disconnect();
            if (loc == null || loc.isEmpty()) throw new IOException("重定向地址缺失");
            if (loc.startsWith("/")) {
                loc = url.getProtocol() + "://" + url.getHost() + (url.getPort() > 0 ? (":" + url.getPort()) : "") + loc;
            }
            return openConnection(loc, depth + 1);
        }
        return conn;
    }

    private String lastName(Uri docUri) {
        try {
            String id = DocumentsContract.getDocumentId(docUri);
            if (id != null) {
                int slash = id.lastIndexOf('/');
                return slash >= 0 ? id.substring(slash + 1) : id;
            }
        } catch (Exception ignored) {}
        String p = docUri.getLastPathSegment();
        return p == null ? "music.mp3" : p;
    }

    private void copy(InputStream in, OutputStream os) throws IOException {
        byte[] buf = new byte[64 * 1024];
        int n;
        while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
        os.flush();
    }

    private void finish(final PluginCall call, final JSObject ret, final String error) {
        Runnable r = () -> {
            if (error != null) call.reject(error);
            else call.resolve(ret);
        };
        Activity activity = getActivity();
        if (activity != null) activity.runOnUiThread(r);
        else r.run();
    }
}
