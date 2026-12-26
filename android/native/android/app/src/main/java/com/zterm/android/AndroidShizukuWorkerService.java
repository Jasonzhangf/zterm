package com.zterm.android;

import android.os.Process;
import androidx.annotation.Keep;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Shizuku UserService running under UID 2000 (shell) or UID 0 (root if Shizuku
 * runs rooted). Starts {@link AndroidShellWorkerMain} inside this privileged
 * process and hands the loopback port + ephemeral token back strictly over
 * Shizuku's authenticated Binder channel (never logged).
 */
@Keep
public class AndroidShizukuWorkerService extends IZTermShizukuWorker.Stub {
    private final Object lock = new Object();
    private AndroidShellWorkerMain worker;
    private int workerPort = -1;
    private String workerToken = "";

    @Keep
    public AndroidShizukuWorkerService() {}

    @Override
    public String startWorker(int preferredPort) {
        synchronized (lock) {
            try {
                if (worker != null && workerPort > 0 && !workerToken.isEmpty()) {
                    return new JSONObject()
                        .put("ok", true)
                        .put("port", workerPort)
                        .put("token", workerToken)
                        .put("uid", Process.myUid())
                        .put("tier", AndroidShellWorkerMain.tierForUid(Process.myUid()))
                        .toString();
                }
                String token = UUID.randomUUID().toString().replace("-", "")
                    + UUID.randomUUID().toString().replace("-", "");
                int targetPort = (preferredPort >= 1 && preferredPort <= 65535) ? preferredPort : 0;
                AndroidShellWorkerMain instance = new AndroidShellWorkerMain(
                    new AndroidShellWorkerMain.WorkerArgs(targetPort, token)
                );
                int boundPort;
                try {
                    boundPort = instance.startAsync(instance::dispatchRequestDirect);
                } catch (Throwable bindErr) {
                    instance = new AndroidShellWorkerMain(new AndroidShellWorkerMain.WorkerArgs(0, token));
                    boundPort = instance.startAsync(instance::dispatchRequestDirect);
                }
                this.worker = instance;
                this.workerPort = boundPort;
                this.workerToken = token;
                return new JSONObject()
                    .put("ok", true)
                    .put("port", boundPort)
                    .put("token", token)
                    .put("uid", Process.myUid())
                    .put("tier", AndroidShellWorkerMain.tierForUid(Process.myUid()))
                    .toString();
            } catch (Throwable error) {
                try {
                    return new JSONObject()
                        .put("ok", false)
                        .put("error", error.getClass().getSimpleName() + ":" + String.valueOf(error.getMessage()))
                        .toString();
                } catch (JSONException ignored) {
                    return "{\"ok\":false,\"error\":\"shizuku_worker_start_failed\"}";
                }
            }
        }
    }

    @Override
    public String grantSecureSettingsAndEnableAccessibility(String packageName, String componentName) {
        String pkg = (packageName == null || packageName.trim().isEmpty()) ? "com.zterm.android" : packageName.trim();
        String comp = (componentName == null || componentName.trim().isEmpty())
            ? AndroidAccessibilityAutoEnabler.SERVICE_COMPONENT
            : componentName.trim();
        try {
            boolean grantOk = execExitZero("pm", "grant", pkg, "android.permission.WRITE_SECURE_SETTINGS");
            String existing = execStdout("settings", "get", "secure", "enabled_accessibility_services");
            String merged = AndroidAccessibilityAutoEnabler.buildMergedEnabledServicesValue(existing, comp);
            boolean putSvcOk = execExitZero("settings", "put", "secure", "enabled_accessibility_services", merged);
            boolean putEnOk = execExitZero("settings", "put", "secure", "accessibility_enabled", "1");
            return new JSONObject()
                .put("ok", putSvcOk && putEnOk)
                .put("grantOk", grantOk)
                .put("enabledServices", merged)
                .toString();
        } catch (Throwable error) {
            try {
                return new JSONObject()
                    .put("ok", false)
                    .put("error", String.valueOf(error.getMessage()))
                    .toString();
            } catch (JSONException ignored) {
                return "{\"ok\":false,\"error\":\"enable_accessibility_failed\"}";
            }
        }
    }

    @Override
    public void destroy() {
        synchronized (lock) {
            if (worker != null) {
                try {
                    worker.stop();
                } catch (Throwable ignored) {
                }
                worker = null;
            }
            workerPort = -1;
            workerToken = "";
        }
        System.exit(0);
    }

    private static boolean execExitZero(String... cmd) {
        java.lang.Process proc = null;
        try {
            proc = new ProcessBuilder(cmd).redirectErrorStream(true).start();
            if (!proc.waitFor(5, TimeUnit.SECONDS)) {
                proc.destroyForcibly();
                return false;
            }
            return proc.exitValue() == 0;
        } catch (Throwable ignored) {
            return false;
        } finally {
            if (proc != null) {
                proc.destroy();
            }
        }
    }

    private static String execStdout(String... cmd) {
        java.lang.Process proc = null;
        try {
            proc = new ProcessBuilder(cmd).redirectErrorStream(false).start();
            StringBuilder sb = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8)
            )) {
                String line;
                while ((line = reader.readLine()) != null) {
                    if (sb.length() > 0) {
                        sb.append('\n');
                    }
                    sb.append(line);
                }
            }
            if (!proc.waitFor(5, TimeUnit.SECONDS)) {
                proc.destroyForcibly();
            }
            return sb.toString().trim();
        } catch (Throwable ignored) {
            return "";
        } finally {
            if (proc != null) {
                proc.destroy();
            }
        }
    }
}
