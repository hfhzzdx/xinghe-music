package com.xinghe.music;

import android.content.Context;
import android.content.Intent;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.webkit.WebView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 星河音乐安卓原生媒体会话插件（XingheMedia）
 * - 向系统发布 MediaSession 元数据与播放状态，蓝牙车机（AVRCP）可读取歌名/歌手/歌词
 * - 车载蓝牙歌词：沿用国内音乐 App 的通用做法——开启车载歌词时把当前歌词写入 AVRCP 的 TITLE 位，
 *   每换一句调用一次 setMetadata，车机标题栏即显示当前歌词；关闭时 TITLE 为歌名、ARTIST 为歌手
 * - 不设置播放队列（queue 为空、activeQueueItemId = -1），避免 AOSP AVRCP 的队列一致性检查拦截元数据更新
 * - 车机/蓝牙按键（播放/暂停/上一曲/下一曲）通过 mediaAction 事件回传给前端
 * - 播放期间（isPlaying=true）持有 PARTIAL_WAKE_LOCK + WifiLock、启动 mediaPlayback 前台服务，
 *   并由原生 Handler 每 1.5s 调用一次 window.__xhTick()：WebView 在熄屏/后台会限流甚至冻结 JS 定时器，
 *   改由原生心跳驱动前端看门狗，播放卡住后即使不亮屏也能自动换源续播
 */
@CapacitorPlugin(name = "XingheMedia")
public class XingheMediaPlugin extends Plugin {
    private MediaSession mediaSession;
    private Handler mainHandler;

    // 后台保活 / 心跳
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private Runnable tickTask;
    private boolean ticking = false;
    private boolean fgStarted = false;
    private static final long TICK_MS = 1500L;

    private Handler handler() {
        if (mainHandler == null) mainHandler = new Handler(Looper.getMainLooper());
        return mainHandler;
    }

    private String str(JSObject o, String key) {
        if (o == null) return "";
        String v = o.optString(key, "");
        return "null".equals(v) ? "" : v;
    }

    private void ensureSession() {
        if (mediaSession != null) return;
        Context ctx = getActivity() != null ? getActivity() : getContext();
        mediaSession = new MediaSession(ctx, "XingheMusic");
        try {
            mediaSession.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        } catch (Throwable ignored) { }
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                JSObject d = new JSObject();
                d.put("action", "play");
                notifyListeners("mediaAction", d);
            }

            @Override
            public void onPause() {
                JSObject d = new JSObject();
                d.put("action", "pause");
                notifyListeners("mediaAction", d);
            }

            @Override
            public void onSkipToNext() {
                JSObject d = new JSObject();
                d.put("action", "next");
                notifyListeners("mediaAction", d);
            }

            @Override
            public void onSkipToPrevious() {
                JSObject d = new JSObject();
                d.put("action", "prev");
                notifyListeners("mediaAction", d);
            }

            @Override
            public void onStop() {
                JSObject d = new JSObject();
                d.put("action", "pause");
                notifyListeners("mediaAction", d);
            }
        });
        mediaSession.setActive(true);
    }

    // ---------------- 后台保活：唤醒锁 + 前台服务 + 原生心跳 ----------------
    private void acquireLocks() {
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "xinghe:playback");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                try { wakeLock.acquire(); } catch (Throwable ignored) { }
            }
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "xinghe:playback");
                    wifiLock.setReferenceCounted(false);
                }
            }
            if (wifiLock != null && !wifiLock.isHeld()) {
                try { wifiLock.acquire(); } catch (Throwable ignored) { }
            }
        } catch (Throwable ignored) { }
    }

    private void releaseLocks() {
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Throwable ignored) { }
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (Throwable ignored) { }
    }

    private void startTick() {
        if (tickTask == null) {
            tickTask = new Runnable() {
                @Override
                public void run() {
                    if (!ticking) return;
                    try {
                        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                        if (wv != null) wv.evaluateJavascript("window.__xhTick && window.__xhTick()", null);
                    } catch (Throwable ignored) { }
                    handler().postDelayed(this, TICK_MS);
                }
            };
        }
        if (!ticking) {
            ticking = true;
            handler().postDelayed(tickTask, TICK_MS);
        }
    }

    private void stopTick() {
        ticking = false;
        if (tickTask != null) {
            try { handler().removeCallbacks(tickTask); } catch (Throwable ignored) { }
        }
    }

    private void startForegroundService(String title, String artist) {
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            Intent it = new Intent(ctx, XinghePlayService.class);
            it.putExtra("title", title);
            it.putExtra("text", artist == null || artist.isEmpty() ? "正在播放" : (artist + " · 正在播放"));
            // 首次启动用 startForegroundService；已在运行时用 startService 更新通知，避免后台启动前台服务被系统拦截
            if (Build.VERSION.SDK_INT >= 26 && !fgStarted) ctx.startForegroundService(it);
            else ctx.startService(it);
            fgStarted = true;
        } catch (Throwable ignored) { }
    }

    private void stopForegroundService() {
        try {
            if (!fgStarted) return;
            Context ctx = getContext();
            if (ctx != null) ctx.stopService(new Intent(ctx, XinghePlayService.class));
            fgStarted = false;
        } catch (Throwable ignored) { }
    }

    @PluginMethod
    public void update(PluginCall call) {
        final JSObject data = call.getData();
        handler().post(new Runnable() {
            @Override
            public void run() {
                try {
                    ensureSession();
                    String title = str(data, "title");
                    String artist = str(data, "artist");
                    String album = str(data, "album");
                    String lyric = str(data, "lyric");
                    boolean hasCarLyric = data.optBoolean("hasCarLyric", false);
                    boolean isPlaying = data.optBoolean("isPlaying", false);
                    long position = data.optLong("position", 0L);
                    long duration = data.optLong("duration", 0L);

                    String mTitle = title;
                    String mArtist = artist;
                    if (hasCarLyric && lyric != null && lyric.length() > 0) {
                        // 车载歌词：TITLE 位放当前歌词，ARTIST 位放「歌名 - 歌手」方便车机识别
                        mTitle = lyric;
                        if (title.length() > 0 && artist.length() > 0) mArtist = title + " - " + artist;
                        else if (title.length() > 0) mArtist = title;
                    }

                    MediaMetadata.Builder mb = new MediaMetadata.Builder();
                    mb.putString(MediaMetadata.METADATA_KEY_TITLE, mTitle);
                    mb.putString(MediaMetadata.METADATA_KEY_ARTIST, mArtist);
                    mb.putString(MediaMetadata.METADATA_KEY_ALBUM, album);
                    mb.putString(MediaMetadata.METADATA_KEY_ALBUM_ARTIST, artist);
                    if (duration > 0) mb.putLong(MediaMetadata.METADATA_KEY_DURATION, duration);
                    mediaSession.setMetadata(mb.build());

                    PlaybackState.Builder pb = new PlaybackState.Builder();
                    pb.setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                        | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP
                        | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS);
                    pb.setState(isPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        position > 0 ? position : 0L, isPlaying ? 1.0f : 0.0f);
                    // 不设置 activeQueueItemId（默认 -1）：AOSP AVRCP 在队列为空时不做元数据一致性拦截
                    mediaSession.setPlaybackState(pb.build());
                    mediaSession.setActive(true);

                    // 播放中：保持唤醒 + 前台服务 + 原生心跳；暂停/失败：全部释放
                    if (isPlaying) {
                        acquireLocks();
                        startTick();
                        startForegroundService(title, artist);
                    } else {
                        stopTick();
                        releaseLocks();
                        stopForegroundService();
                    }
                } catch (Throwable ignored) { }
            }
        });
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        handler().post(new Runnable() {
            @Override
            public void run() {
                try {
                    stopTick();
                    releaseLocks();
                    stopForegroundService();
                    if (mediaSession != null) {
                        mediaSession.setActive(false);
                        mediaSession.release();
                        mediaSession = null;
                    }
                } catch (Throwable ignored) { }
            }
        });
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        try {
            stopTick();
            releaseLocks();
            stopForegroundService();
        } catch (Throwable ignored) { }
        super.handleOnDestroy();
    }
}
