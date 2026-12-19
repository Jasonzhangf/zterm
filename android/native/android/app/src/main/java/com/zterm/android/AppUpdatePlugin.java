package com.zterm.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {
    private static final String TAG = "AppUpdatePlugin";
    private static final String UPDATE_NOTIFICATION_CHANNEL_ID = "zterm_update_downloads";
    private static final int UPDATE_NOTIFICATION_ID = 42081;

    private interface DownloadProgressCallback {
        void onProgress(long downloadedBytes, long totalBytes, int percent, boolean resumed);
    }

    private final AtomicBoolean backgroundDownloading = new AtomicBoolean(false);
    private volatile JSObject latestBackgroundState = buildIdleDownloadState();

    private static JSObject buildIdleDownloadState() {
        JSObject state = new JSObject();
        state.put("status", "idle");
        state.put("downloadedBytes", 0L);
        state.put("totalBytes", 0L);
        state.put("percent", 0);
        return state;
    }

    @PluginMethod
    public void canRequestPackageInstalls(PluginCall call) {
        JSObject result = new JSObject();
        result.put("allowed", canInstallPackages());
        call.resolve(result);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("无法打开安装权限设置", error);
        }
    }

    @PluginMethod
    public void backupCurrentApk(PluginCall call) {
        new Thread(() -> {
            try {
                JSObject result = backupCurrentApkInternal();
                call.resolve(result);
            } catch (Exception error) {
                Log.e(TAG, "backupCurrentApk failed", error);
                call.reject(error.getMessage(), error);
            }
        }).start();
    }

    @PluginMethod
    public void rollbackToBackup(PluginCall call) {
        String filePath = call.getString("filePath", "").trim();
        String sha256 = call.getString("sha256", "").trim().toLowerCase(Locale.US);
        if (filePath.isEmpty()) {
            call.reject("回滚备份 filePath 不能为空");
            return;
        }

        new Thread(() -> {
            try {
                File backupFile = new File(filePath);
                if (!backupFile.exists() || !backupFile.isFile()) {
                    throw new IllegalStateException("回滚备份文件不存在");
                }
                if (!sha256.isEmpty()) {
                    String actualSha256 = computeSha256(backupFile);
                    if (!sha256.equals(actualSha256)) {
                        throw new IllegalStateException("回滚备份校验失败：SHA-256 不匹配");
                    }
                }

                getActivity().runOnUiThread(() -> {
                    try {
                        installApk(backupFile);
                        call.resolve();
                    } catch (Exception error) {
                        call.reject("调起回滚安装失败", error);
                    }
                });
            } catch (Exception error) {
                Log.e(TAG, "rollbackToBackup failed", error);
                call.reject(error.getMessage(), error);
            }
        }).start();
    }

    @PluginMethod
    public void getRollbackBackupInfo(PluginCall call) {
        try {
            JSObject result = resolveLatestRollbackBackup();
            if (result == null) {
                call.resolve();
                return;
            }
            call.resolve(result);
        } catch (Exception error) {
            call.reject("读取回滚备份信息失败", error);
        }
    }

    @PluginMethod
    public void downloadRollbackApk(PluginCall call) {
        String url = call.getString("url", "").trim();
        String sha256 = call.getString("sha256", "").trim().toLowerCase(Locale.US);
        String expectedPackageName = call.getString("expectedPackageName", "").trim();
        long expectedVersionCode = call.getLong("expectedVersionCode", -1L);
        String expectedVersionName = call.getString("expectedVersionName", "").trim();

        if (url.isEmpty()) {
            call.reject("回退 APK URL 不能为空");
            return;
        }

        new Thread(() -> {
            File targetFile = null;
            try {
                targetFile = downloadApk(url, sha256);
                String resolvedPackageName = resolvePackageName(targetFile);

                if (!expectedPackageName.isEmpty() && !expectedPackageName.equals(resolvedPackageName)) {
                    throw new IllegalStateException("回退 APK 包名校验失败");
                }

                PackageInfo packageInfo = readPackageArchiveInfo(targetFile);
                if (packageInfo == null) {
                    throw new IllegalStateException("无法解析回退 APK 元信息");
                }
                long resolvedVersionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? packageInfo.getLongVersionCode()
                    : packageInfo.versionCode;
                String resolvedVersionName = packageInfo.versionName != null
                    ? packageInfo.versionName
                    : String.valueOf(resolvedVersionCode);

                if (expectedVersionCode > 0 && expectedVersionCode != resolvedVersionCode) {
                    throw new IllegalStateException(
                        "回退 APK versionCode 不匹配：期望 " + expectedVersionCode
                            + " 实际 " + resolvedVersionCode);
                }
                if (!expectedVersionName.isEmpty() && !expectedVersionName.equals(resolvedVersionName)) {
                    throw new IllegalStateException(
                        "回退 APK versionName 不匹配：期望 " + expectedVersionName
                            + " 实际 " + resolvedVersionName);
                }

                if (!canInstallPackages()) {
                    getActivity().runOnUiThread(() -> {
                        try {
                            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            getActivity().startActivity(intent);
                            call.reject("需要先允许安装未知来源应用");
                        } catch (Exception error) {
                            call.reject("无法打开安装权限设置", error);
                        }
                    });
                    return;
                }

                File finalTargetFile = targetFile;
                long finalVersionCode = resolvedVersionCode;
                String finalVersionName = resolvedVersionName;
                getActivity().runOnUiThread(() -> {
                    try {
                        installApk(finalTargetFile);
                        JSObject result = new JSObject();
                        result.put("filePath", finalTargetFile.getAbsolutePath());
                        result.put("sha256", computeSha256(finalTargetFile));
                        result.put("versionCode", finalVersionCode);
                        result.put("versionName", finalVersionName);
                        result.put("packageName", resolvedPackageName);
                        call.resolve(result);
                    } catch (Exception error) {
                        call.reject("调起回退安装失败", error);
                    }
                });
            } catch (Exception error) {
                Log.e(TAG, "downloadRollbackApk failed", error);
                if (targetFile != null && targetFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    targetFile.delete();
                }
                call.reject(error.getMessage(), error);
            }
        }).start();
    }

    @PluginMethod
    public void getRollbackApkBaseInfo(PluginCall call) {
        try {
            JSObject result = resolveRollbackApkBaseInfo();
            if (result == null) {
                call.resolve();
                return;
            }
            call.resolve(result);
        } catch (Exception error) {
            call.reject("读取回退 APK 基线信息失败", error);
        }
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String url = call.getString("url", "").trim();
        String sha256 = call.getString("sha256", "").trim().toLowerCase(Locale.US);
        String expectedPackageName = call.getString("expectedPackageName", "").trim();
        long expectedVersionCode = call.getLong("expectedVersionCode", -1L);
        String expectedVersionName = call.getString("expectedVersionName", "").trim();

        if (url.isEmpty()) {
            call.reject("升级包 URL 不能为空");
            return;
        }

        new Thread(() -> {
            File targetFile = null;
            try {
                targetFile = downloadApk(url, sha256);
                String resolvedPackageName = resolvePackageName(targetFile);

                if (!expectedPackageName.isEmpty() && !expectedPackageName.equals(resolvedPackageName)) {
                    throw new IllegalStateException("升级包包名校验失败");
                }

                PackageInfo packageInfo = readPackageArchiveInfo(targetFile);
                long resolvedVersionCode = packageInfo != null
                    ? (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                        ? packageInfo.getLongVersionCode()
                        : packageInfo.versionCode)
                    : -1L;
                String resolvedVersionName = packageInfo != null && packageInfo.versionName != null
                    ? packageInfo.versionName
                    : String.valueOf(resolvedVersionCode);

                if (expectedVersionCode > 0 && expectedVersionCode != resolvedVersionCode) {
                    throw new IllegalStateException(
                        "升级包 versionCode 不匹配：期望 " + expectedVersionCode
                            + " 实际 " + resolvedVersionCode
                            + "（请勿重复安装旧版本，升级清单可能已变更）");
                }
                if (!expectedVersionName.isEmpty() && !expectedVersionName.equals(resolvedVersionName)) {
                    throw new IllegalStateException(
                        "升级包 versionName 不匹配：期望 " + expectedVersionName
                            + " 实际 " + resolvedVersionName);
                }

                long installedVersionCode = getInstalledVersionCode();
                if (resolvedVersionCode <= installedVersionCode) {
                    throw new IllegalStateException(
                        "升级包版本不高于当前已安装版本：当前 " + installedVersionCode
                            + " 升级包 " + resolvedVersionCode
                            + "（升级清单或 APK 元信息不一致，请勿使用旧包覆盖）");
                }

                if (!canInstallPackages()) {
                    getActivity().runOnUiThread(() -> {
                        try {
                            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            getActivity().startActivity(intent);
                            call.reject("需要先允许安装未知来源应用");
                        } catch (Exception error) {
                            call.reject("无法打开安装权限设置", error);
                        }
                    });
                    return;
                }

                File finalTargetFile = targetFile;
                getActivity().runOnUiThread(() -> {
                    try {
                        installApk(finalTargetFile);
                        JSObject result = new JSObject();
                        result.put("filePath", finalTargetFile.getAbsolutePath());
                        result.put("sha256", computeSha256(finalTargetFile));
                        result.put("versionCode", resolvedVersionCode);
                        result.put("versionName", resolvedVersionName);
                        result.put("packageName", resolvedPackageName);
                        call.resolve(result);
                    } catch (Exception error) {
                        call.reject("调起安装失败", error);
                    }
                });
            } catch (Exception error) {
                Log.e(TAG, "downloadAndInstall failed", error);
                if (targetFile != null && targetFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    targetFile.delete();
                }
                call.reject(error.getMessage(), error);
            }
        }).start();
    }

    @PluginMethod
    public void getBackgroundDownloadState(PluginCall call) {
        JSObject current = latestBackgroundState;
        if ("idle".equals(current.getString("status", "idle"))) {
            JSObject persisted = readPersistedStagedReadyState();
            if (persisted != null) {
                latestBackgroundState = persisted;
                current = persisted;
            }
        }
        call.resolve(current);
    }

    private File getStagedReadyMetaFile() {
        File updatesDir = new File(getContext().getCacheDir(), "updates");
        return new File(updatesDir, "staged-ready.json");
    }

    private void writePersistedStagedReadyState(
        long versionCode,
        String versionName,
        String filePath,
        String sha256,
        long downloadedBytes,
        long totalBytes
    ) {
        try {
            File metaFile = getStagedReadyMetaFile();
            File parent = metaFile.getParentFile();
            if (parent != null && !parent.exists()) {
                //noinspection ResultOfMethodCallIgnored
                parent.mkdirs();
            }
            JSONObject obj = new JSONObject();
            obj.put("versionCode", versionCode);
            obj.put("versionName", versionName);
            obj.put("filePath", filePath);
            obj.put("sha256", sha256);
            obj.put("downloadedBytes", downloadedBytes);
            obj.put("totalBytes", totalBytes);
            obj.put("stagedAt", System.currentTimeMillis());
            try (FileOutputStream fos = new FileOutputStream(metaFile)) {
                fos.write(obj.toString().getBytes(StandardCharsets.UTF_8));
            }
        } catch (Throwable error) {
            Log.w(TAG, "writePersistedStagedReadyState failed", error);
        }
    }

    private void clearPersistedStagedReadyState() {
        try {
            File metaFile = getStagedReadyMetaFile();
            if (metaFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                metaFile.delete();
            }
        } catch (Throwable ignored) {}
    }

    private JSObject readPersistedStagedReadyState() {
        File metaFile = getStagedReadyMetaFile();
        if (!metaFile.exists() || !metaFile.isFile()) {
            return null;
        }
        try (FileInputStream fis = new FileInputStream(metaFile)) {
            byte[] buf = new byte[(int) Math.min(metaFile.length(), 64 * 1024)];
            int read = fis.read(buf);
            if (read <= 0) {
                clearPersistedStagedReadyState();
                return null;
            }
            JSONObject obj = new JSONObject(new String(buf, 0, read, StandardCharsets.UTF_8));
            long versionCode = obj.optLong("versionCode", -1L);
            String versionName = obj.optString("versionName", "");
            String filePath = obj.optString("filePath", "");
            String sha256 = obj.optString("sha256", "");
            long downloadedBytes = obj.optLong("downloadedBytes", 0L);
            long totalBytes = obj.optLong("totalBytes", downloadedBytes);
            File apkFile = new File(filePath);
            if (
                versionCode <= 0
                || filePath.isEmpty()
                || !apkFile.exists()
                || !apkFile.isFile()
                || apkFile.length() <= 0
                || versionCode <= getInstalledVersionCode()
            ) {
                clearPersistedStagedReadyState();
                return null;
            }
            JSObject state = new JSObject();
            state.put("status", "ready");
            state.put("versionCode", versionCode);
            state.put("versionName", versionName);
            state.put("downloadedBytes", downloadedBytes > 0 ? downloadedBytes : apkFile.length());
            state.put("totalBytes", totalBytes > 0 ? totalBytes : apkFile.length());
            state.put("percent", 100);
            state.put("resumed", true);
            state.put("silent", false);
            state.put("stagedFromDisk", true);
            state.put("filePath", apkFile.getAbsolutePath());
            state.put("sha256", sha256);
            return state;
        } catch (Throwable error) {
            Log.w(TAG, "readPersistedStagedReadyState failed", error);
            clearPersistedStagedReadyState();
            return null;
        }
    }

    @PluginMethod
    public void startBackgroundDownload(PluginCall call) {
        String url = call.getString("url", "").trim();
        String sha256 = call.getString("sha256", "").trim().toLowerCase(Locale.US);
        String expectedPackageName = call.getString("expectedPackageName", "").trim();
        long expectedVersionCode = call.getLong("expectedVersionCode", -1L);
        String expectedVersionName = call.getString("expectedVersionName", "").trim();
        boolean silent = Boolean.TRUE.equals(call.getBoolean("silent", false));

        if (url.isEmpty()) {
            call.reject("升级包 URL 不能为空");
            return;
        }

        if (!backgroundDownloading.compareAndSet(false, true)) {
            JSObject already = new JSObject();
            already.put("started", true);
            already.put("alreadyDownloading", true);
            call.resolve(already);
            return;
        }

        JSObject accepted = new JSObject();
        accepted.put("started", true);
        accepted.put("alreadyDownloading", false);
        call.resolve(accepted);

        new Thread(() -> {
            try {
                emitBackgroundDownloadState(
                    "downloading",
                    expectedVersionCode,
                    expectedVersionName,
                    0L,
                    0L,
                    0,
                    false,
                    silent,
                    null,
                    null,
                    null
                );
                if (!silent) {
                    updateDownloadNotification(
                        "正在后台下载 ZTerm " + expectedVersionName,
                        "准备断点续传下载…",
                        0,
                        true,
                        false
                    );
                }

                File targetFile = downloadApkResumable(url, sha256, (downloaded, total, percent, resumed) -> {
                    emitBackgroundDownloadState(
                        "downloading",
                        expectedVersionCode,
                        expectedVersionName,
                        downloaded,
                        total,
                        percent,
                        resumed,
                        silent,
                        null,
                        null,
                        null
                    );
                    if (!silent) {
                        String detail = total > 0
                            ? String.format(Locale.US, "%d%% (%.1f / %.1f MB)%s",
                                percent,
                                downloaded / (1024.0 * 1024.0),
                                total / (1024.0 * 1024.0),
                                resumed ? " · 已续传" : "")
                            : String.format(Locale.US, "已下载 %.1f MB", downloaded / (1024.0 * 1024.0));
                        updateDownloadNotification(
                            "正在后台下载 ZTerm " + expectedVersionName,
                            detail,
                            percent,
                            true,
                            false
                        );
                    }
                });

                emitBackgroundDownloadState(
                    "verifying",
                    expectedVersionCode,
                    expectedVersionName,
                    targetFile.length(),
                    targetFile.length(),
                    100,
                    false,
                    silent,
                    null,
                    null,
                    null
                );

                String resolvedPackageName = resolvePackageName(targetFile);
                if (!expectedPackageName.isEmpty() && !expectedPackageName.equals(resolvedPackageName)) {
                    throw new IllegalStateException("升级包包名校验失败");
                }
                PackageInfo packageInfo = readPackageArchiveInfo(targetFile);
                long resolvedVersionCode = packageInfo != null
                    ? (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                        ? packageInfo.getLongVersionCode()
                        : packageInfo.versionCode)
                    : -1L;
                String resolvedVersionName = packageInfo != null && packageInfo.versionName != null
                    ? packageInfo.versionName
                    : expectedVersionName;

                if (expectedVersionCode > 0 && expectedVersionCode != resolvedVersionCode) {
                    throw new IllegalStateException(
                        "升级包 versionCode 不匹配：期望 " + expectedVersionCode
                            + " 实际 " + resolvedVersionCode);
                }
                if (!expectedVersionName.isEmpty() && !expectedVersionName.equals(resolvedVersionName)) {
                    throw new IllegalStateException(
                        "升级包 versionName 不匹配：期望 " + expectedVersionName
                            + " 实际 " + resolvedVersionName);
                }
                long installedVersionCode = getInstalledVersionCode();
                if (resolvedVersionCode <= installedVersionCode) {
                    throw new IllegalStateException(
                        "升级包版本不高于当前已安装版本：当前 " + installedVersionCode
                            + " 升级包 " + resolvedVersionCode);
                }

                String verifiedSha256 = computeSha256(targetFile);
                writePersistedStagedReadyState(
                    resolvedVersionCode,
                    resolvedVersionName,
                    targetFile.getAbsolutePath(),
                    verifiedSha256,
                    targetFile.length(),
                    targetFile.length()
                );
                emitBackgroundDownloadState(
                    "ready",
                    resolvedVersionCode,
                    resolvedVersionName,
                    targetFile.length(),
                    targetFile.length(),
                    100,
                    false,
                    silent,
                    targetFile.getAbsolutePath(),
                    verifiedSha256,
                    null
                );
                if (!silent) {
                    updateDownloadNotification(
                        "ZTerm " + resolvedVersionName + " 已下载完成",
                        "点击打开 ZTerm 立即安装升级",
                        100,
                        false,
                        true
                    );
                }
            } catch (Exception error) {
                Log.e(TAG, "startBackgroundDownload failed", error);
                String msg = error.getMessage() != null ? error.getMessage() : "后台下载升级包失败";
                emitBackgroundDownloadState(
                    "error",
                    expectedVersionCode,
                    expectedVersionName,
                    0L,
                    0L,
                    0,
                    false,
                    silent,
                    null,
                    null,
                    msg
                );
                if (!silent) {
                    updateDownloadNotification(
                        "ZTerm 升级包下载中断",
                        "下次点击将从断点继续下载",
                        0,
                        false,
                        false
                    );
                }
            } finally {
                backgroundDownloading.set(false);
            }
        }).start();
    }

    @PluginMethod
    public void installDownloadedApk(PluginCall call) {
        String filePath = call.getString("filePath", "").trim();
        String expectedSha256 = call.getString("sha256", "").trim().toLowerCase(Locale.US);
        if (filePath.isEmpty()) {
            String cachedPath = latestBackgroundState.getString("filePath", "");
            filePath = cachedPath != null ? cachedPath.trim() : "";
        }
        if (filePath.isEmpty()) {
            call.reject("未找到已下载的升级包");
            return;
        }
        String finalPath = filePath;
        new Thread(() -> {
            try {
                File apkFile = new File(finalPath);
                if (!apkFile.exists() || !apkFile.isFile()) {
                    throw new IllegalStateException("升级包缓存文件不存在，请重新下载");
                }
                if (!expectedSha256.isEmpty()) {
                    String actualSha = computeSha256(apkFile);
                    if (!expectedSha256.equals(actualSha)) {
                        throw new IllegalStateException("升级包校验失败：SHA-256 不匹配");
                    }
                }
                if (!canInstallPackages()) {
                    getActivity().runOnUiThread(() -> {
                        try {
                            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            getActivity().startActivity(intent);
                            call.reject("需要先允许安装未知来源应用");
                        } catch (Exception error) {
                            call.reject("无法打开安装权限设置", error);
                        }
                    });
                    return;
                }
                getActivity().runOnUiThread(() -> {
                    try {
                        clearDownloadNotification();
                        clearPersistedStagedReadyState();
                        latestBackgroundState = buildIdleDownloadState();
                        installApk(apkFile);
                        call.resolve();
                    } catch (Exception error) {
                        call.reject("调起安装失败", error);
                    }
                });
            } catch (Exception error) {
                Log.e(TAG, "installDownloadedApk failed", error);
                call.reject(error.getMessage(), error);
            }
        }).start();
    }

    private void emitBackgroundDownloadState(
        String status,
        long versionCode,
        String versionName,
        long downloadedBytes,
        long totalBytes,
        int percent,
        boolean resumed,
        boolean silent,
        String filePath,
        String sha256,
        String error
    ) {
        JSObject payload = new JSObject();
        payload.put("status", status);
        payload.put("versionCode", versionCode);
        payload.put("versionName", versionName);
        payload.put("downloadedBytes", downloadedBytes);
        payload.put("totalBytes", totalBytes);
        payload.put("percent", percent);
        payload.put("resumed", resumed);
        payload.put("silent", silent);
        if (filePath != null) payload.put("filePath", filePath);
        if (sha256 != null) payload.put("sha256", sha256);
        if (error != null) payload.put("error", error);
        latestBackgroundState = payload;
        notifyListeners("updateDownloadProgress", payload);
    }

    private void updateDownloadNotification(
        String title,
        String content,
        int percent,
        boolean ongoing,
        boolean ready
    ) {
        try {
            Context ctx = getContext();
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel channel = new NotificationChannel(
                    UPDATE_NOTIFICATION_CHANNEL_ID,
                    "应用更新下载",
                    NotificationManager.IMPORTANCE_LOW
                );
                channel.setDescription("ZTerm 后台断点续传更新下载进度");
                nm.createNotificationChannel(channel);
            }
            Intent launchIntent = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
            PendingIntent pendingIntent = null;
            if (launchIntent != null) {
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT
                    | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
                pendingIntent = PendingIntent.getActivity(ctx, UPDATE_NOTIFICATION_ID, launchIntent, flags);
            }
            Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(ctx, UPDATE_NOTIFICATION_CHANNEL_ID)
                : new Notification.Builder(ctx);
            builder.setSmallIcon(ctx.getApplicationInfo().icon)
                .setContentTitle(title)
                .setContentText(content)
                .setOngoing(ongoing)
                .setAutoCancel(!ongoing)
                .setOnlyAlertOnce(!ready);
            if (ongoing) {
                builder.setProgress(100, Math.max(0, Math.min(100, percent)), percent <= 0);
            } else {
                builder.setProgress(0, 0, false);
            }
            if (pendingIntent != null) {
                builder.setContentIntent(pendingIntent);
            }
            nm.notify(UPDATE_NOTIFICATION_ID, builder.build());
        } catch (Throwable ignored) {
            // Notification permission may be denied; background download still proceeds.
        }
    }

    private void clearDownloadNotification() {
        try {
            NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(UPDATE_NOTIFICATION_ID);
            }
        } catch (Throwable ignored) {}
    }

    private boolean canInstallPackages() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return true;
        }
        return getContext().getPackageManager().canRequestPackageInstalls();
    }

    private File downloadApk(String sourceUrl, String expectedSha256) throws Exception {
        return downloadApkResumable(sourceUrl, expectedSha256, null);
    }

    private String resolveCacheKey(String sourceUrl, String expectedSha256) throws Exception {
        if (expectedSha256 != null && expectedSha256.length() >= 16) {
            return expectedSha256.substring(0, 16);
        }
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        return toHex(md.digest(sourceUrl.getBytes(StandardCharsets.UTF_8))).substring(0, 16);
    }

    private long parseTotalBytesFromContentRange(String contentRange, long fallbackTotal) {
        if (contentRange != null) {
            int slash = contentRange.lastIndexOf('/');
            if (slash >= 0 && slash + 1 < contentRange.length()) {
                try {
                    long parsed = Long.parseLong(contentRange.substring(slash + 1).trim());
                    if (parsed > 0) return parsed;
                } catch (NumberFormatException ignored) {}
            }
        }
        return fallbackTotal;
    }

    private File downloadApkResumable(
        String sourceUrl,
        String expectedSha256,
        DownloadProgressCallback progressCallback
    ) throws Exception {
        File updatesDir = new File(getContext().getCacheDir(), "updates");
        if (!updatesDir.exists() && !updatesDir.mkdirs()) {
            throw new IllegalStateException("无法创建升级缓存目录");
        }
        String cacheKey = resolveCacheKey(sourceUrl, expectedSha256);
        File finalFile = new File(updatesDir, "apk-" + cacheKey + ".apk");
        File partFile = new File(updatesDir, "apk-" + cacheKey + ".part");

        // Instant reuse if already downloaded and verified.
        if (finalFile.exists() && finalFile.isFile() && finalFile.length() > 0) {
            if (expectedSha256.isEmpty() || expectedSha256.equals(computeSha256(finalFile))) {
                if (progressCallback != null) {
                    progressCallback.onProgress(finalFile.length(), finalFile.length(), 100, true);
                }
                return finalFile;
            }
            //noinspection ResultOfMethodCallIgnored
            finalFile.delete();
        }

        Exception lastError = null;
        int maxAttempts = 3;
        for (int attempt = 1; attempt <= maxAttempts; attempt++) {
            HttpURLConnection connection = null;
            InputStream inputStream = null;
            FileOutputStream outputStream = null;
            try {
                long existingBytes = partFile.exists() && partFile.isFile() ? partFile.length() : 0L;
                URL url = new URL(sourceUrl);
                connection = (HttpURLConnection) url.openConnection();
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(45000);
                connection.setInstanceFollowRedirects(true);
                if (existingBytes > 0) {
                    connection.setRequestProperty("Range", "bytes=" + existingBytes + "-");
                }
                connection.connect();

                int statusCode = connection.getResponseCode();
                if (statusCode == 416 && existingBytes > 0) {
                    // Partial file may already be complete or stale; verify SHA or reset.
                    if (!expectedSha256.isEmpty() && expectedSha256.equals(computeSha256(partFile))) {
                        break;
                    }
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                    continue;
                }
                if (statusCode != 200 && statusCode != 206) {
                    String reasonMessage = connection.getResponseMessage();
                    throw new IllegalStateException(
                        "下载升级包失败：HTTP " + statusCode
                            + (reasonMessage != null && !reasonMessage.isEmpty() ? " " + reasonMessage : "")
                            + " (URL: " + sourceUrl + ")"
                    );
                }

                boolean append = statusCode == 206 && existingBytes > 0;
                long downloaded = append ? existingBytes : 0L;
                long contentLen = connection.getContentLengthLong();
                long totalBytes = statusCode == 206
                    ? parseTotalBytesFromContentRange(
                        connection.getHeaderField("Content-Range"),
                        contentLen > 0 ? downloaded + contentLen : 0L
                    )
                    : Math.max(0L, contentLen);

                inputStream = connection.getInputStream();
                outputStream = new FileOutputStream(partFile, append);
                byte[] buffer = new byte[32 * 1024];
                int read;
                long lastEmitAt = 0L;
                int lastEmitPercent = -1;
                if (progressCallback != null) {
                    int initPct = totalBytes > 0 ? (int) Math.min(99, (downloaded * 100L) / totalBytes) : 0;
                    progressCallback.onProgress(downloaded, totalBytes, initPct, append);
                    lastEmitAt = System.currentTimeMillis();
                    lastEmitPercent = initPct;
                }
                while ((read = inputStream.read(buffer)) >= 0) {
                    if (read == 0) continue;
                    outputStream.write(buffer, 0, read);
                    downloaded += read;
                    if (progressCallback != null) {
                        long now = System.currentTimeMillis();
                        int pct = totalBytes > 0 ? (int) Math.min(99, (downloaded * 100L) / totalBytes) : 0;
                        if (now - lastEmitAt >= 300L || (pct != lastEmitPercent && pct - lastEmitPercent >= 2)) {
                            progressCallback.onProgress(downloaded, totalBytes, pct, append);
                            lastEmitAt = now;
                            lastEmitPercent = pct;
                        }
                    }
                }
                outputStream.flush();
                lastError = null;
                break;
            } catch (Exception err) {
                lastError = err;
                Log.w(TAG, "downloadApkResumable attempt " + attempt + "/" + maxAttempts + " failed: " + err.getMessage());
                if (attempt < maxAttempts) {
                    try {
                        Thread.sleep(1500L);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        throw err;
                    }
                }
            } finally {
                if (outputStream != null) {
                    try { outputStream.close(); } catch (Exception ignored) {}
                }
                if (inputStream != null) {
                    try { inputStream.close(); } catch (Exception ignored) {}
                }
                if (connection != null) {
                    connection.disconnect();
                }
            }
        }

        if (lastError != null) {
            // Keep partFile on disk so the next attempt resumes from the exact byte offset!
            throw lastError;
        }

        String actualSha256 = computeSha256(partFile);
        if (!expectedSha256.isEmpty() && !expectedSha256.equals(actualSha256)) {
            //noinspection ResultOfMethodCallIgnored
            partFile.delete();
            throw new IllegalStateException(
                "升级包校验失败：SHA-256 不匹配 (expected=" + expectedSha256 + " actual=" + actualSha256 + ", URL: " + sourceUrl + ")"
            );
        }
        if (finalFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            finalFile.delete();
        }
        if (!partFile.renameTo(finalFile)) {
            copyFile(partFile, finalFile);
            //noinspection ResultOfMethodCallIgnored
            partFile.delete();
        }
        return finalFile;
    }


    private JSObject backupCurrentApkInternal() throws Exception {
        File rollbackDir = getRollbackDir();
        deleteRollbackBackups(rollbackDir);

        ApplicationInfo applicationInfo = getContext().getApplicationInfo();
        String sourceApkPath = applicationInfo != null ? applicationInfo.sourceDir : null;
        if (sourceApkPath == null || sourceApkPath.isEmpty()) {
            throw new IllegalStateException("无法定位当前安装包路径");
        }

        PackageManager packageManager = getContext().getPackageManager();
        PackageInfo packageInfo;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            packageInfo = packageManager.getPackageInfo(
                getContext().getPackageName(),
                PackageManager.PackageInfoFlags.of(0)
            );
        } else {
            //noinspection deprecation
            packageInfo = packageManager.getPackageInfo(getContext().getPackageName(), 0);
        }

        long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            ? packageInfo.getLongVersionCode()
            : packageInfo.versionCode;
        String versionName = packageInfo.versionName != null ? packageInfo.versionName : String.valueOf(versionCode);
        long backedUpAt = System.currentTimeMillis();
        File sourceFile = new File(sourceApkPath);
        File backupFile = new File(rollbackDir, "rollback-" + versionCode + "-" + backedUpAt + ".apk");
        copyFile(sourceFile, backupFile);
        String sha256 = computeSha256(backupFile);

        JSObject result = new JSObject();
        result.put("versionCode", versionCode);
        result.put("versionName", versionName);
        result.put("filePath", backupFile.getAbsolutePath());
        result.put("sha256", sha256);
        result.put("backedUpAt", backedUpAt);
        return result;
    }

    private File getRollbackDir() throws Exception {
        File rollbackDir = new File(getContext().getFilesDir(), "rollback");
        if (!rollbackDir.exists() && !rollbackDir.mkdirs()) {
            throw new IllegalStateException("无法创建回滚备份目录");
        }
        return rollbackDir;
    }

    private void deleteRollbackBackups(File rollbackDir) {
        File[] files = rollbackDir.listFiles();
        if (files == null) {
            return;
        }
        for (File file : files) {
            if (file != null && file.isFile()) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        }
    }

    private JSObject resolveLatestRollbackBackup() throws Exception {
        File rollbackDir = getRollbackDir();
        File[] files = rollbackDir.listFiles((dir, name) -> name.endsWith(".apk"));
        if (files == null || files.length == 0) {
            return null;
        }
        File latest = files[0];
        for (File file : files) {
            if (file.lastModified() > latest.lastModified()) {
                latest = file;
            }
        }

        PackageManager packageManager = getContext().getPackageManager();
        PackageInfo packageInfo;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            packageInfo = packageManager.getPackageArchiveInfo(
                latest.getAbsolutePath(),
                PackageManager.PackageInfoFlags.of(0)
            );
        } else {
            //noinspection deprecation
            packageInfo = packageManager.getPackageArchiveInfo(latest.getAbsolutePath(), 0);
        }
        if (packageInfo == null) {
            return null;
        }
        long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            ? packageInfo.getLongVersionCode()
            : packageInfo.versionCode;
        String versionName = packageInfo.versionName != null ? packageInfo.versionName : String.valueOf(versionCode);

        JSObject result = new JSObject();
        result.put("versionCode", versionCode);
        result.put("versionName", versionName);
        result.put("filePath", latest.getAbsolutePath());
        result.put("sha256", computeSha256(latest));
        result.put("backedUpAt", latest.lastModified());
        return result;
    }

    private void copyFile(File source, File target) throws Exception {
        InputStream inputStream = null;
        FileOutputStream outputStream = null;
        try {
            inputStream = new FileInputStream(source);
            outputStream = new FileOutputStream(target);
            byte[] buffer = new byte[8192];
            int read;
            while ((read = inputStream.read(buffer)) >= 0) {
                if (read == 0) {
                    continue;
                }
                outputStream.write(buffer, 0, read);
            }
            outputStream.flush();
        } finally {
            if (outputStream != null) {
                try { outputStream.close(); } catch (Exception ignored) {}
            }
            if (inputStream != null) {
                try { inputStream.close(); } catch (Exception ignored) {}
            }
        }
    }

    private void installApk(File file) throws Exception {
        Uri uri = FileProvider.getUriForFile(
            getContext(),
            getContext().getPackageName() + ".fileprovider",
            file
        );
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);
        getActivity().startActivity(intent);
        terminateCurrentProcessAfterInstallerHandoff();
    }

    private void terminateCurrentProcessAfterInstallerHandoff() {
        getActivity().getWindow().getDecorView().postDelayed(() -> {
            try {
                getActivity().finishAndRemoveTask();
            } catch (Exception error) {
                Log.w(TAG, "failed to finish activity after installer handoff", error);
            }
            android.os.Process.killProcess(android.os.Process.myPid());
        }, 750L);
    }

    private String resolvePackageName(File apkFile) throws Exception {
        PackageManager packageManager = getContext().getPackageManager();
        PackageInfo packageInfo;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            packageInfo = packageManager.getPackageArchiveInfo(
                apkFile.getAbsolutePath(),
                PackageManager.PackageInfoFlags.of(0)
            );
        } else {
            //noinspection deprecation
            packageInfo = packageManager.getPackageArchiveInfo(apkFile.getAbsolutePath(), 0);
        }

        if (packageInfo == null || packageInfo.packageName == null || packageInfo.packageName.isEmpty()) {
            throw new IllegalStateException("无法解析升级包包名");
        }

        return packageInfo.packageName;
    }

    private PackageInfo readPackageArchiveInfo(File apkFile) {
        PackageManager packageManager = getContext().getPackageManager();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return packageManager.getPackageArchiveInfo(
                apkFile.getAbsolutePath(),
                PackageManager.PackageInfoFlags.of(0)
            );
        }
        //noinspection deprecation
        return packageManager.getPackageArchiveInfo(apkFile.getAbsolutePath(), 0);
    }

    private long getInstalledVersionCode() throws Exception {
        PackageManager packageManager = getContext().getPackageManager();
        PackageInfo packageInfo;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            packageInfo = packageManager.getPackageInfo(
                getContext().getPackageName(),
                PackageManager.PackageInfoFlags.of(0)
            );
        } else {
            //noinspection deprecation
            packageInfo = packageManager.getPackageInfo(getContext().getPackageName(), 0);
        }
        if (packageInfo == null) {
            throw new IllegalStateException("无法读取当前已安装版本");
        }
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            ? packageInfo.getLongVersionCode()
            : packageInfo.versionCode;
    }

    private JSObject resolveRollbackApkBaseInfo() {
        File updatesDir = new File(getContext().getCacheDir(), "updates");
        if (!updatesDir.exists() || !updatesDir.isDirectory()) {
            return null;
        }
        File[] files = updatesDir.listFiles((dir, name) -> name.startsWith("rollback-") && name.endsWith(".apk"));
        if (files == null || files.length == 0) {
            return null;
        }
        File latest = files[0];
        for (File file : files) {
            if (file.lastModified() > latest.lastModified()) {
                latest = file;
            }
        }
        PackageInfo packageInfo = readPackageArchiveInfo(latest);
        if (packageInfo == null) {
            return null;
        }
        long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            ? packageInfo.getLongVersionCode()
            : packageInfo.versionCode;
        String versionName = packageInfo.versionName != null ? packageInfo.versionName : String.valueOf(versionCode);
        JSObject result = new JSObject();
        result.put("baseVersionCode", versionCode);
        result.put("baseVersionName", versionName);
        return result;
    }

    private String computeSha256(File file) throws Exception {
        InputStream inputStream = null;
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            inputStream = new java.io.FileInputStream(file);
            byte[] buffer = new byte[8192];
            int read;
            while ((read = inputStream.read(buffer)) >= 0) {
                if (read == 0) {
                    continue;
                }
                digest.update(buffer, 0, read);
            }
            return toHex(digest.digest());
        } finally {
            if (inputStream != null) {
                try {
                    inputStream.close();
                } catch (Exception ignored) {}
            }
        }
    }

    private String toHex(byte[] bytes) {
        StringBuilder builder = new StringBuilder(bytes.length * 2);
        for (byte item : bytes) {
            builder.append(String.format(Locale.US, "%02x", item));
        }
        return builder.toString();
    }
}
