package com.zterm.android;

import android.content.Context;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Tier 2 Root launcher for {@link AndroidShellWorkerMain} (UID 0).
 *
 * Uses a 0600 temp {@code --token-file} that the worker reads and immediately
 * deletes so the RPC token never appears in {@code ps} argv or logcat.
 * Never invokes {@code su} automatically during passive status checks.
 */
final class AndroidRootLauncher {
    static final String MAGISK_MODULE_PROP_PATH = "/data/adb/modules/zterm-android-daemon/module.prop";
    private static final List<String> SU_PATHS = Collections.unmodifiableList(
        Arrays.asList("/system/bin/su", "/system/xbin/su", "/sbin/su")
    );
    private static final long START_POLL_TIMEOUT_MS = 5_000L;
    private static final long START_POLL_INTERVAL_MS = 200L;

    private final Object lock = new Object();
    private Process rootProcess = null;
    private int activePort = 0;

    static boolean isSuBinaryAvailable() {
        for (String path : SU_PATHS) {
            File f = new File(path);
            if (f.exists() && f.isFile()) {
                return true;
            }
        }
        return false;
    }

    static boolean isMagiskModuleInstalled() {
        File prop = new File(MAGISK_MODULE_PROP_PATH);
        return prop.exists() && prop.isFile();
    }

    static String[] buildSuCommand(boolean userDebugZeroStyle, String shellCommand) {
        if (userDebugZeroStyle) {
            return new String[]{"su", "0", "sh", "-c", shellCommand};
        }
        return new String[]{"su", "-c", shellCommand};
    }

    static String buildWorkerShellCommand(int port, String tokenFilePath) {
        return "APK_PATH=$(pm path com.zterm.android | cut -d: -f2); "
            + "CLASSPATH=\"$APK_PATH\" exec app_process /system/bin com.zterm.android.AndroidShellWorkerMain "
            + "--port " + port + " --apk-path \"$APK_PATH\" --token-file '" + tokenFilePath.replace("'", "'\\''") + "'";
    }

    JSONObject startRootWorker(Context context, AndroidPrivilegedWorkerClient workerClient, int preferredPort)
        throws JSONException {
        if (!isSuBinaryAvailable()) {
            return new JSONObject().put("ok", false).put("error", "su_not_available");
        }
        int port = (preferredPort >= 1 && preferredPort <= 65535)
            ? preferredPort
            : AndroidPrivilegedWorkerClient.DEFAULT_PORT;
        String token = UUID.randomUUID().toString().replace("-", "");
        File configDir = AndroidDaemonHostService.getDaemonHomeDir(context);
        if (!configDir.exists() && !configDir.mkdirs()) {
            return new JSONObject().put("ok", false).put("error", "data_dir_create_failed");
        }
        File tokenFile = new File(configDir, ".worker-tok-" + UUID.randomUUID());
        try {
            writeOwnerOnlyTokenFile(tokenFile, token);
        } catch (IOException error) {
            return new JSONObject().put("ok", false).put("error", "token_file_write_failed");
        }

        String shellCmd = buildWorkerShellCommand(port, tokenFile.getAbsolutePath());
        boolean[] styles = new boolean[]{true, false};
        for (boolean zeroStyle : styles) {
            Process proc = null;
            try {
                if (!tokenFile.exists()) {
                    writeOwnerOnlyTokenFile(tokenFile, token);
                }
                proc = new ProcessBuilder(buildSuCommand(zeroStyle, shellCmd))
                    .redirectErrorStream(true)
                    .start();
                long deadline = System.currentTimeMillis() + START_POLL_TIMEOUT_MS;
                while (System.currentTimeMillis() < deadline) {
                    JSONObject connectResp = workerClient.connect(port, token);
                    if (connectResp.optBoolean("ok", false)) {
                        synchronized (lock) {
                            this.rootProcess = proc;
                            this.activePort = port;
                        }
                        if (tokenFile.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            tokenFile.delete();
                        }
                        return connectResp;
                    }
                    if (!isProcessAlive(proc)) {
                        break;
                    }
                    Thread.sleep(START_POLL_INTERVAL_MS);
                }
                AndroidDaemonHostService.destroyProcessCleanly(proc, 1_000L);
            } catch (InterruptedException interrupted) {
                AndroidDaemonHostService.destroyProcessCleanly(proc, 1_000L);
                Thread.currentThread().interrupt();
                break;
            } catch (Throwable ignored) {
                AndroidDaemonHostService.destroyProcessCleanly(proc, 1_000L);
            }
        }
        if (tokenFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            tokenFile.delete();
        }
        return new JSONObject().put("ok", false).put("error", "root_worker_start_failed");
    }

    void stopRootWorker(AndroidPrivilegedWorkerClient workerClient) {
        if (workerClient != null) {
            workerClient.disconnect(true);
        }
        Process proc;
        synchronized (lock) {
            proc = this.rootProcess;
            this.rootProcess = null;
            this.activePort = 0;
        }
        AndroidDaemonHostService.destroyProcessCleanly(proc, 2_000L);
    }

    int getActivePort() {
        synchronized (lock) {
            return activePort;
        }
    }

    private static boolean isProcessAlive(Process proc) {
        try {
            return !proc.waitFor(1L, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    private static void writeOwnerOnlyTokenFile(File file, String token) throws IOException {
        try (FileOutputStream out = new FileOutputStream(file, false)) {
            out.write((token + "\n").getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        }
        try {
            android.system.Os.chmod(file.getAbsolutePath(), 0600);
        } catch (Throwable ignored) {
            //noinspection ResultOfMethodCallIgnored
            file.setReadable(false, false);
            //noinspection ResultOfMethodCallIgnored
            file.setWritable(false, false);
            //noinspection ResultOfMethodCallIgnored
            file.setReadable(true, true);
            //noinspection ResultOfMethodCallIgnored
            file.setWritable(true, true);
        }
    }
}
