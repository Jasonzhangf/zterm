package com.zterm.android;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

/**
 * Foreground service holding the user-authorized {@code MediaProjection} grant
 * for Tier 0 screen streaming and AudioPlaybackCapture.
 *
 * Shows a persistent notification with emergency Pause/Resume and Disconnect
 * actions so the local user can always interrupt remote control immediately.
 */
public class AndroidMediaProjectionService extends Service {
    private static final String TAG = "ZTermMediaProjSvc";
    private static final String CHANNEL_ID = "zterm_android_media_projection";
    private static final int NOTIFICATION_ID = 0x7ACC;

    static final String ACTION_START = "com.zterm.android.MEDIA_PROJECTION_START";
    static final String ACTION_STOP = "com.zterm.android.MEDIA_PROJECTION_STOP";
    static final String ACTION_TOGGLE_PAUSE = "com.zterm.android.MEDIA_PROJECTION_TOGGLE_PAUSE";

    private static final Object GRANT_LOCK = new Object();
    private static int grantedResultCode = Activity.RESULT_CANCELED;
    private static Intent grantedData = null;
    private static volatile AndroidMediaProjectionService activeInstance = null;

    static void storeGrant(Context context, int resultCode, Intent data) {
        if (resultCode != Activity.RESULT_OK || data == null) {
            return;
        }
        synchronized (GRANT_LOCK) {
            grantedResultCode = resultCode;
            grantedData = (Intent) data.clone();
        }
        start(context);
        AndroidDaemonHostService.notifyExternalStatusChanged();
    }

    static boolean hasGrant() {
        synchronized (GRANT_LOCK) {
            return grantedResultCode == Activity.RESULT_OK && grantedData != null;
        }
    }

    static Intent cloneGrantData() {
        synchronized (GRANT_LOCK) {
            return grantedData != null ? (Intent) grantedData.clone() : null;
        }
    }

    static int getGrantResultCode() {
        synchronized (GRANT_LOCK) {
            return grantedResultCode;
        }
    }

    static void clearGrant() {
        synchronized (GRANT_LOCK) {
            grantedResultCode = Activity.RESULT_CANCELED;
            grantedData = null;
        }
    }

    static MediaProjection acquireProjectionForAudio(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return null;
        }
        Intent data = cloneGrantData();
        int code = getGrantResultCode();
        if (code != Activity.RESULT_OK || data == null || context == null) {
            return null;
        }
        MediaProjectionManager mgr =
            (MediaProjectionManager) context.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (mgr == null) {
            return null;
        }
        try {
            return mgr.getMediaProjection(code, data);
        } catch (Throwable error) {
            Log.w(TAG, "Unable to obtain MediaProjection for audio capture: " + error.getMessage());
            return null;
        }
    }

    static void start(Context context) {
        Intent intent = new Intent(context, AndroidMediaProjectionService.class);
        intent.setAction(ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent);
        } else {
            context.startService(intent);
        }
    }

    static void stop(Context context) {
        clearGrant();
        Intent intent = new Intent(context, AndroidMediaProjectionService.class);
        intent.setAction(ACTION_STOP);
        try {
            context.stopService(intent);
        } catch (Throwable ignored) {
        }
        AndroidDaemonHostService.notifyExternalStatusChanged();
    }

    static void refreshNotification(Context context) {
        AndroidMediaProjectionService svc = activeInstance;
        if (svc == null) {
            return;
        }
        try {
            NotificationManager manager = (NotificationManager) svc.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) {
                manager.notify(NOTIFICATION_ID, svc.buildNotification());
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeInstance = this;
        ensureNotificationChannel();
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            Log.i(TAG, "Emergency disconnect triggered from MediaProjection notification");
            AndroidDaemonHostService.handleEmergencyDisconnect();
            clearGrant();
            stopForegroundSafely();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_TOGGLE_PAUSE.equals(action)) {
            boolean nextPaused = !AndroidDaemonHostService.isLocalPaused();
            AndroidDaemonHostService.setLocalPause(nextPaused);
            startAsForeground(buildNotification());
            return START_NOT_STICKY;
        }

        if (!hasGrant()) {
            startAsForeground(buildNotification());
            stopForegroundSafely();
            stopSelf();
            return START_NOT_STICKY;
        }
        startAsForeground(buildNotification());
        AndroidDaemonHostService.notifyExternalStatusChanged();
        return START_NOT_STICKY;
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        stopForegroundSafely();
        AndroidDaemonHostService.notifyExternalStatusChanged();
        super.onDestroy();
    }

    private void startAsForeground(Notification notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void stopForegroundSafely() {
        try {
            stopForeground(true);
        } catch (Throwable ignored) {
        }
    }

    private Notification buildNotification() {
        boolean paused = AndroidDaemonHostService.isLocalPaused();
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }

        Intent pauseIntent = new Intent(this, AndroidMediaProjectionService.class);
        pauseIntent.setAction(ACTION_TOGGLE_PAUSE);
        PendingIntent pausePending = PendingIntent.getService(this, 10, pauseIntent, piFlags);

        Intent stopIntent = new Intent(this, AndroidMediaProjectionService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPending = PendingIntent.getService(this, 11, stopIntent, piFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(paused ? "远程控制已暂停" : "正在被远程控制 — 点击暂停/断开")
            .setContentText(paused ? "本机已暂停远端输入，点击恢复或断开" : "屏幕共享活跃中，可随时暂停或断开")
            .setSmallIcon(android.R.drawable.presence_video_online)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .addAction(0, paused ? "恢复远控" : "暂停远控", pausePending)
            .addAction(0, "断开远控", stopPending)
            .build();
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "远程屏幕控制",
            NotificationManager.IMPORTANCE_LOW
        );
        manager.createNotificationChannel(channel);
    }
}
