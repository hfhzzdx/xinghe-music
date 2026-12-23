package com.xinghe.music;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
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
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;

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
        if (urlStr == null || urlStr.isEmpty()) {
            call.reject("缺少下载链接");
            return;
        }
        final String treeUriStr = call.getString("uri");
        final String effectiveTree = (treeUriStr != null && !treeUriStr.isEmpty()) ? treeUriStr : savedTreeUri();

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                conn = openConnection(urlStr, 0);
                int code = conn.getResponseCode();
                if (code >= 400) throw new IOException("HTTP " + code);
                InputStream in = new BufferedInputStream(conn.getInputStream());

                String savedName = filename;
                String where;
                if (!effectiveTree.isEmpty()) {
                    // 用户通过 SAF 选择的目录
                    Uri treeUri = Uri.parse(effectiveTree);
                    Uri parentDoc = DocumentsContract.buildDocumentUriUsingTree(
                        treeUri, DocumentsContract.getTreeDocumentId(treeUri));
                    Uri doc = DocumentsContract.createDocument(getContext().getContentResolver(), parentDoc, mime, filename);
                    if (doc == null) throw new IOException("无法在所选目录创建文件");
                    OutputStream os = getContext().getContentResolver().openOutputStream(doc);
                    if (os == null) throw new IOException("无法写入所选目录");
                    copy(in, os);
                    os.close();
                    in.close();
                    savedName = lastName(doc);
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
                    copy(in, os);
                    os.close();
                    in.close();
                    values.clear();
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    getContext().getContentResolver().update(item, values, null, null);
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
                    copy(in, fos);
                    fos.close();
                    in.close();
                    savedName = outFile.getName();
                    where = "下载/" + DEFAULT_SUBDIR;
                }

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("filename", savedName);
                ret.put("dir", where);
                ret.put("path", where + "/" + savedName);
                finish(call, ret, null);
            } catch (Exception e) {
                if (conn != null) conn.disconnect();
                String msg = e.getMessage();
                finish(call, null, (msg == null || msg.isEmpty()) ? "下载失败" : msg);
            }
        }, "xinghe-download").start();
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
