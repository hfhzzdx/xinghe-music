package com.xinghe.music;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * 星河音乐后台播放保活前台服务（XinghePlayService）
 * - 播放期间显示常驻通知（低优先级、无声音），属于 mediaPlayback 类型前台服务
 * - 让应用在熄屏 / 退到后台时不被系统冻结或清理，配合插件里的唤醒锁与心跳，保证卡顿后能自动换源续播
 */
public class XinghePlayService extends Service {
    public static final int NOTIF_ID = 0x584801;
    private static final String CHANNEL_ID = "xinghe_playback";

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannel();
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                    NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "播放状态", NotificationManager.IMPORTANCE_LOW);
                    ch.setDescription("保持后台播放与自动续播");
                    ch.setShowBadge(false);
                    ch.setSound(null, null);
                    nm.createNotificationChannel(ch);
                }
            } catch (Throwable ignored) { }
        }
    }

    @SuppressWarnings("deprecation")
    private Notification build(String title, String text) {
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) b = new Notification.Builder(this, CHANNEL_ID);
        else b = new Notification.Builder(this);
        Context app = getApplicationContext();
        Intent launch = app.getPackageManager().getLaunchIntentForPackage(app.getPackageName());
        PendingIntent pi = null;
        if (launch != null) {
            int fl = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) fl |= PendingIntent.FLAG_IMMUTABLE;
            pi = PendingIntent.getActivity(this, 0, launch, fl);
        }
        b.setSmallIcon(app.getApplicationInfo().icon)
            .setContentTitle(title == null || title.isEmpty() ? "星河音乐" : title)
            .setContentText(text == null || text.isEmpty() ? "正在播放" : text)
            .setOngoing(true)
            .setAutoCancel(false)
            .setShowWhen(false);
        if (pi != null) b.setContentIntent(pi);
        if (Build.VERSION.SDK_INT >= 21) b.setVisibility(Notification.VISIBILITY_PUBLIC);
        return b.build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String title = intent != null ? intent.getStringExtra("title") : null;
        String text = intent != null ? intent.getStringExtra("text") : null;
        ensureChannel();
        Notification n = build(title, text);
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIF_ID, n);
            }
        } catch (Throwable t) {
            try { startForeground(NOTIF_ID, n); } catch (Throwable ignored) { }
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        try {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
            else stopForeground(true);
        } catch (Throwable ignored) { }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
