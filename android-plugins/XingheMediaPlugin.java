package com.xinghe.music;

import android.content.Context;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Handler;
import android.os.Looper;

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
 */
@CapacitorPlugin(name = "XingheMedia")
public class XingheMediaPlugin extends Plugin {
    private MediaSession mediaSession;
    private Handler mainHandler;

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
}
