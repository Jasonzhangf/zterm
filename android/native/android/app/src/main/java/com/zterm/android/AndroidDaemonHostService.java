package com.zterm.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Environment;
import android.os.IBinder;
import android.system.Os;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Foreground service owning the local {@code libzterm_daemon_lite.so} child process.
 *
 * Enforces API 29+ baseline, bounded crash-restart supervision, atomic 0600 config
 * persistence (keeping relay passwords and auth tokens out of argv, env vars, and
 * logcat), and deterministic process cleanup on destroy.
 */
public class AndroidDaemonHostService extends Service {
    private static final String TAG = "ZTermDaemonHost";
    private static final String CHANNEL_ID = "zterm_android_daemon_host";
    private static final int NOTIFICATION_ID = 0x7ACB;

    static final int MIN_SUPPORTED_API_LEVEL = AndroidHostDiagnostics.MIN_SUPPORTED_API_LEVEL;
    static final int DEFAULT_PORT = 3333;
    static final String DEFAULT_TIER = "standard";
    static final String STATE_STOPPED = "stopped";
    static final String STATE_STARTING = "starting";
    static final String STATE_RUNNING = "running";
    static final String STATE_ERROR = "error";

    static final int MAX_RESTARTS_IN_WINDOW = 3;
    static final long RESTART_WINDOW_MS = 60_000L;
    static final long RESTART_BACKOFF_MS = 1_500L;
    static final long STOP_WAIT_TIMEOUT_MS = 3_000L;

    static final String ACTION_START = "com.zterm.android.DAEMON_HOST_START";
    static final String ACTION_STOP = "com.zterm.android.DAEMON_HOST_STOP";

    static final String EXTRA_PORT = "port";
    static final String EXTRA_HOST_ID = "hostId";
    static final String EXTRA_DEVICE_NAME = "deviceName";
    static final String EXTRA_TIER = "tier";
    static final String EXTRA_SHELL_BACKEND = "shellBackend";
    static final String EXTRA_FULL_FS_ENABLED = "fullFsEnabled";
    static final String EXTRA_DISABLE_RELAY = "disableRelay";

    private static final Set<String> VALID_TIERS = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("standard", "shizuku-adb", "root"))
    );

    private static final List<String> SECRET_LOG_MARKERS = Collections.unmodifiableList(
        Arrays.asList("password", "authorization:", "bearer ", "authtoken", "auth_token", "accesstoken", "refreshtoken", "signaltoken")
    );

    private static final Object STATE_LOCK = new Object();
    private static String currentState = STATE_STOPPED;
    private static String currentTier = DEFAULT_TIER;
    private static String currentHostId = "";
    private static int currentPort = DEFAULT_PORT;
    private static Integer currentPid = null;
    private static int currentRestartCount = 0;
    private static String currentErrorMessage = null;
    private static volatile AndroidDaemonHostService activeInstance = null;

    private volatile boolean stopping = false;
    private volatile Process daemonProcess = null;
    private Thread supervisorThread = null;
    private HostLaunchOptions activeOptions = HostLaunchOptions.defaults();

    static final class HostLaunchOptions {
        final int port;
        final String hostId;
        final String deviceName;
        final String relayUrl;
        final String relayUsername;
        final String relayPassword;
        final boolean disableRelay;
        final String tier;
        final String shellBackend;
        final boolean fullFsEnabled;

        HostLaunchOptions(
            int port,
            String hostId,
            String deviceName,
            String relayUrl,
            String relayUsername,
            String relayPassword,
            boolean disableRelay,
            String tier,
            String shellBackend,
            boolean fullFsEnabled
        ) {
            this.port = validatePort(port);
            this.hostId = trimOrEmpty(hostId);
            this.deviceName = trimOrEmpty(deviceName);
            this.relayUrl = trimOrEmpty(relayUrl);
            this.relayUsername = trimOrEmpty(relayUsername);
            this.relayPassword = relayPassword == null ? "" : relayPassword;
            this.disableRelay = disableRelay;
            this.tier = normalizeTier(tier);
            this.shellBackend = trimOrEmpty(shellBackend);
            this.fullFsEnabled = fullFsEnabled;
        }

        static HostLaunchOptions defaults() {
            return new HostLaunchOptions(DEFAULT_PORT, "", "", "", "", "", true, DEFAULT_TIER, "", false);
        }

        static HostLaunchOptions fromJson(JSONObject json) {
            if (json == null) {
                return defaults();
            }
            return new HostLaunchOptions(
                json.optInt("port", DEFAULT_PORT),
                json.optString("hostId", ""),
                json.optString("deviceName", ""),
                json.optString("relayUrl", ""),
                json.optString("relayUsername", ""),
                json.optString("relayPassword", ""),
                json.optBoolean("disableRelay", false),
                json.optString("tier", DEFAULT_TIER),
                json.optString("shellBackend", ""),
                json.optBoolean("fullFsEnabled", false)
            );
        }

        static HostLaunchOptions fromIntent(Intent intent) {
            if (intent == null) {
                return defaults();
            }
            return new HostLaunchOptions(
                intent.getIntExtra(EXTRA_PORT, DEFAULT_PORT),
                intent.getStringExtra(EXTRA_HOST_ID),
                intent.getStringExtra(EXTRA_DEVICE_NAME),
                "",
                "",
                "",
                intent.getBooleanExtra(EXTRA_DISABLE_RELAY, false),
                intent.getStringExtra(EXTRA_TIER),
                intent.getStringExtra(EXTRA_SHELL_BACKEND),
                intent.getBooleanExtra(EXTRA_FULL_FS_ENABLED, false)
            );
        }

        Intent populateNonSecretExtras(Intent intent) {
            intent.putExtra(EXTRA_PORT, port);
            intent.putExtra(EXTRA_HOST_ID, hostId);
            intent.putExtra(EXTRA_DEVICE_NAME, deviceName);
            intent.putExtra(EXTRA_TIER, tier);
            intent.putExtra(EXTRA_SHELL_BACKEND, shellBackend);
            intent.putExtra(EXTRA_FULL_FS_ENABLED, fullFsEnabled);
            intent.putExtra(EXTRA_DISABLE_RELAY, disableRelay);
            return intent;
        }
    }

    static final class HostStatusSnapshot {
        final boolean supported;
        final int apiLevel;
        final String state;
        final String tier;
        final String hostId;
        final int port;
        final Integer pid;
        final int restartCount;
        final String errorMessage;
        final boolean binaryPresent;
        final boolean relayConfigured;

        HostStatusSnapshot(
            boolean supported,
            int apiLevel,
            String state,
            String tier,
            String hostId,
            int port,
            Integer pid,
            int restartCount,
            String errorMessage,
            boolean binaryPresent,
            boolean relayConfigured
        ) {
            this.supported = supported;
            this.apiLevel = apiLevel;
            this.state = state;
            this.tier = tier;
            this.hostId = hostId;
            this.port = port;
            this.pid = pid;
            this.restartCount = restartCount;
            this.errorMessage = errorMessage;
            this.binaryPresent = binaryPresent;
            this.relayConfigured = relayConfigured;
        }

        JSONObject toJson() throws JSONException {
            JSONObject obj = new JSONObject();
            obj.put("supported", supported);
            obj.put("apiLevel", apiLevel);
            obj.put("state", state);
            obj.put("tier", tier);
            obj.put("hostId", hostId);
            obj.put("port", port);
            obj.put("pid", pid != null ? pid : JSONObject.NULL);
            obj.put("restartCount", restartCount);
            obj.put("errorMessage", errorMessage != null ? errorMessage : JSONObject.NULL);
            obj.put("binaryPresent", binaryPresent);
            obj.put("relayConfigured", relayConfigured);
            return obj;
        }
    }

    static final class RestartDecision {
        final boolean shouldRestart;
        final int restartsInWindow;
        final List<Long> updatedTimestampsMs;

        RestartDecision(boolean shouldRestart, int restartsInWindow, List<Long> updatedTimestampsMs) {
            this.shouldRestart = shouldRestart;
            this.restartsInWindow = restartsInWindow;
            this.updatedTimestampsMs = Collections.unmodifiableList(updatedTimestampsMs);
        }
    }

    static boolean isApiSupported(int apiLevel) {
        return apiLevel >= MIN_SUPPORTED_API_LEVEL;
    }

    static int validatePort(int port) {
        return (port >= 1 && port <= 65535) ? port : DEFAULT_PORT;
    }

    static String normalizeTier(String tier) {
        String candidate = trimOrEmpty(tier).toLowerCase(Locale.ROOT);
        return VALID_TIERS.contains(candidate) ? candidate : DEFAULT_TIER;
    }

    static List<String> buildLaunchCommand(String binaryPath) {
        return Arrays.asList(binaryPath, "run");
    }

    /**
     * Pure restart-budget evaluator: allows at most {@code maxRestarts} restarts
     * within {@code windowMs} (inclusive boundary {@code nowMs - windowMs}).
     */
    static RestartDecision evaluateRestartDecision(
        List<Long> previousRestartTimestampsMs,
        long nowMs,
        int maxRestarts,
        long windowMs
    ) {
        long cutoff = nowMs - windowMs;
        List<Long> pruned = new ArrayList<>();
        if (previousRestartTimestampsMs != null) {
            for (Long ts : previousRestartTimestampsMs) {
                if (ts != null && ts >= cutoff && ts <= nowMs) {
                    pruned.add(ts);
                }
            }
        }
        if (pruned.size() >= maxRestarts) {
            return new RestartDecision(false, pruned.size(), pruned);
        }
        pruned.add(nowMs);
        return new RestartDecision(true, pruned.size(), pruned);
    }

    /**
     * Builds the daemon subprocess environment. Never includes relay passwords,
     * auth tokens, or other secrets.
     */
    static Map<String, String> buildEnvironment(
        File daemonHome,
        HostLaunchOptions opts,
        int apiLevel,
        String externalFileRoot,
        boolean relayConfigured
    ) {
        File ztermDir = new File(daemonHome, ".zterm");
        Map<String, String> env = new LinkedHashMap<>();
        env.put("HOME", daemonHome.getAbsolutePath());
        env.put("ZTERM_HOME", ztermDir.getAbsolutePath());
        env.put("ZTERM_DATA_DIR", daemonHome.getAbsolutePath());
        env.put("ZTERM_HOST", "0.0.0.0");
        env.put("ZTERM_PORT", String.valueOf(opts.port));
        env.put("ZTERM_ANDROID_HOST_ENABLED", "1");
        env.put("ZTERM_ANDROID_HOST_TIER", opts.tier);
        env.put("ZTERM_ANDROID_API_LEVEL", String.valueOf(apiLevel));
        env.put("ZTERM_ANDROID_FULL_FS", opts.fullFsEnabled ? "1" : "0");
        if (externalFileRoot != null && !externalFileRoot.trim().isEmpty()) {
            env.put("ZTERM_ANDROID_FILE_ROOT", externalFileRoot.trim());
        }
        if (!opts.shellBackend.isEmpty()) {
            env.put("ZTERM_ANDROID_SHELL", opts.shellBackend);
        }
        if (opts.disableRelay || !relayConfigured) {
            env.put("ZTERM_DISABLE_RELAY", "1");
        }
        return env;
    }

    static String sanitizeLogLine(String line) {
        if (line == null) {
            return "";
        }
        String lower = line.toLowerCase(Locale.ROOT);
        for (String marker : SECRET_LOG_MARKERS) {
            if (lower.contains(marker)) {
                return "[redacted sensitive daemon output]";
            }
        }
        return line;
    }

    static File getDaemonHomeDir(Context context) {
        return new File(context.getFilesDir(), "zterm-daemon");
    }

    static File getDaemonZtermDir(Context context) {
        return new File(getDaemonHomeDir(context), ".zterm");
    }

    /**
     * Atomically writes {@code config.json} with owner-only (0600) permissions.
     * Returns true when a complete relay credential block is configured.
     */
    static boolean writeConfigFileAtomic(File ztermDir, HostLaunchOptions opts) throws IOException, JSONException {
        if (!ztermDir.exists() && !ztermDir.mkdirs()) {
            throw new IOException("Unable to create daemon config directory: " + ztermDir.getAbsolutePath());
        }
        File configFile = new File(ztermDir, "config.json");
        JSONObject root = readJsonObjectQuietly(configFile);
        JSONObject ztermObj = ensureObject(root, "zterm");
        JSONObject androidObj = ensureObject(ztermObj, "android");
        JSONObject daemonObj = ensureObject(androidObj, "daemon");
        daemonObj.put("host", "0.0.0.0");
        daemonObj.put("port", opts.port);

        boolean relayConfigured;
        if (opts.disableRelay) {
            androidObj.remove("relay");
            relayConfigured = false;
        } else if (!opts.relayUrl.isEmpty() || !opts.relayUsername.isEmpty() || !opts.relayPassword.isEmpty() || !opts.hostId.isEmpty()) {
            JSONObject relayObj = ensureObject(androidObj, "relay");
            if (!opts.relayUrl.isEmpty()) {
                relayObj.put("relayUrl", opts.relayUrl);
            }
            if (!opts.relayUsername.isEmpty()) {
                relayObj.put("username", opts.relayUsername);
            }
            if (!opts.relayPassword.isEmpty()) {
                relayObj.put("password", opts.relayPassword);
            }
            if (!opts.hostId.isEmpty()) {
                relayObj.put("hostId", opts.hostId);
                relayObj.put("deviceId", opts.hostId);
            }
            if (!opts.deviceName.isEmpty()) {
                relayObj.put("deviceName", opts.deviceName);
            } else if (!opts.hostId.isEmpty() && relayObj.optString("deviceName", "").trim().isEmpty()) {
                relayObj.put("deviceName", opts.hostId);
            }
            relayConfigured = isRelayObjectComplete(relayObj);
        } else {
            relayConfigured = hasCompleteRelayConfig(androidObj.optJSONObject("relay"));
        }

        File tmpFile = new File(ztermDir, "config.json.tmp-" + UUID.randomUUID());
        byte[] payload = (root.toString(2) + "\n").getBytes(StandardCharsets.UTF_8);
        boolean renamed = false;
        try {
            try (FileOutputStream out = new FileOutputStream(tmpFile, false)) {
                out.write(payload);
                out.getFD().sync();
            }
            applyOwnerOnlyPermissions(tmpFile);
            if (!tmpFile.renameTo(configFile)) {
                if (configFile.exists() && !configFile.delete()) {
                    throw new IOException("Unable to replace existing daemon config.json");
                }
                if (!tmpFile.renameTo(configFile)) {
                    throw new IOException("Unable to commit daemon config.json");
                }
            }
            renamed = true;
            applyOwnerOnlyPermissions(configFile);
        } finally {
            if (!renamed && tmpFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
            }
        }
        return relayConfigured;
    }

    static boolean hasSavedRelayConfig(File ztermDir) {
        if (ztermDir == null) {
            return false;
        }
        File configFile = new File(ztermDir, "config.json");
        if (!configFile.exists() || !configFile.isFile()) {
            return false;
        }
        try {
            JSONObject root = readJsonObjectQuietly(configFile);
            JSONObject ztermObj = root.optJSONObject("zterm");
            JSONObject androidObj = ztermObj != null ? ztermObj.optJSONObject("android") : null;
            return hasCompleteRelayConfig(androidObj != null ? androidObj.optJSONObject("relay") : null);
        } catch (Throwable ignored) {
            return false;
        }
    }

    static String readSavedHostId(File ztermDir) {
        if (ztermDir == null) {
            return "";
        }
        File daemonIdFile = new File(ztermDir, "daemon-id");
        if (daemonIdFile.exists() && daemonIdFile.isFile()) {
            String value = readTextQuietly(daemonIdFile).trim();
            if (!value.isEmpty()) {
                return value;
            }
        }
        File configFile = new File(ztermDir, "config.json");
        if (configFile.exists() && configFile.isFile()) {
            try {
                JSONObject root = readJsonObjectQuietly(configFile);
                JSONObject ztermObj = root.optJSONObject("zterm");
                JSONObject androidObj = ztermObj != null ? ztermObj.optJSONObject("android") : null;
                JSONObject relayObj = androidObj != null ? androidObj.optJSONObject("relay") : null;
                if (relayObj != null) {
                    return relayObj.optString("hostId", "").trim();
                }
            } catch (Throwable ignored) {
                return "";
            }
        }
        return "";
    }

    static void recordErrorState(String tier, String hostId, int port, String message) {
        synchronized (STATE_LOCK) {
            currentState = STATE_ERROR;
            currentTier = normalizeTier(tier);
            if (hostId != null) {
                currentHostId = hostId.trim();
            }
            currentPort = validatePort(port);
            currentPid = null;
            currentErrorMessage = message;
        }
    }

    static void recordStartingState(HostLaunchOptions opts) {
        synchronized (STATE_LOCK) {
            currentState = STATE_STARTING;
            currentTier = opts.tier;
            currentHostId = opts.hostId;
            currentPort = opts.port;
            currentPid = null;
            currentRestartCount = 0;
            currentErrorMessage = null;
        }
    }

    static void recordStoppedState() {
        synchronized (STATE_LOCK) {
            currentState = STATE_STOPPED;
            currentPid = null;
            currentErrorMessage = null;
        }
    }

    static HostStatusSnapshot buildStatusSnapshot(Context context) {
        int apiLevel = Build.VERSION.SDK_INT;
        boolean supported = isApiSupported(apiLevel);
        boolean binaryPresent = AndroidHostDiagnostics.isDaemonBinaryPresent(context);
        File ztermDir = getDaemonZtermDir(context);
        boolean relayConfigured = hasSavedRelayConfig(ztermDir);
        synchronized (STATE_LOCK) {
            String hostId = !currentHostId.isEmpty() ? currentHostId : readSavedHostId(ztermDir);
            return new HostStatusSnapshot(
                supported,
                apiLevel,
                currentState,
                currentTier,
                hostId,
                currentPort,
                currentPid,
                currentRestartCount,
                currentErrorMessage,
                binaryPresent,
                relayConfigured
            );
        }
    }

    static void requestStart(Context context, HostLaunchOptions opts) {
        Intent intent = new Intent(context, AndroidDaemonHostService.class);
        intent.setAction(ACTION_START);
        opts.populateNonSecretExtras(intent);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent);
        } else {
            context.startService(intent);
        }
    }

    static void requestStop(Context context) {
        AndroidDaemonHostService instance = activeInstance;
        if (instance != null) {
            instance.stopping = true;
        }
        Intent intent = new Intent(context, AndroidDaemonHostService.class);
        intent.setAction(ACTION_STOP);
        try {
            context.stopService(intent);
        } catch (Throwable ignored) {
        }
        if (instance == null) {
            recordStoppedState();
        }
    }

    static void destroyProcessCleanly(Process process, long waitMs) {
        if (process == null) {
            return;
        }
        try {
            process.destroy();
            if (!process.waitFor(waitMs, TimeUnit.MILLISECONDS)) {
                process.destroyForcibly();
                process.waitFor(1_000L, TimeUnit.MILLISECONDS);
            }
        } catch (InterruptedException interrupted) {
            process.destroyForcibly();
            Thread.currentThread().interrupt();
        } catch (Throwable ignored) {
            try {
                process.destroyForcibly();
            } catch (Throwable ignoredAgain) {
            }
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
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            Log.i(TAG, "Received stop action");
            stopHostAndSelf();
            return START_NOT_STICKY;
        }

        HostLaunchOptions opts = HostLaunchOptions.fromIntent(intent);
        activeOptions = opts;
        startAsForeground(buildNotification("Starting on port " + opts.port + " (" + opts.tier + ")"));

        if (!isApiSupported(Build.VERSION.SDK_INT)) {
            recordErrorState(
                opts.tier,
                opts.hostId,
                opts.port,
                "Android Host requires API 29+ (current API " + Build.VERSION.SDK_INT + ")."
            );
            stopForegroundSafely();
            stopSelf();
            return START_NOT_STICKY;
        }

        File binary = AndroidHostDiagnostics.resolveDaemonBinary(this);
        if (binary == null || !binary.exists() || !binary.isFile() || !binary.canExecute()) {
            recordErrorState(
                opts.tier,
                opts.hostId,
                opts.port,
                AndroidHostDiagnostics.DAEMON_BINARY_NAME + " is missing or not executable."
            );
            stopForegroundSafely();
            stopSelf();
            return START_NOT_STICKY;
        }

        startSupervisor(binary, opts);
        return START_NOT_STICKY;
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        stopping = true;
        Process proc = daemonProcess;
        daemonProcess = null;
        Thread sup = supervisorThread;
        supervisorThread = null;
        if (sup != null) {
            sup.interrupt();
        }
        destroyProcessCleanly(proc, STOP_WAIT_TIMEOUT_MS);
        if (sup != null) {
            try {
                sup.join(1_500L);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
        }
        synchronized (STATE_LOCK) {
            currentPid = null;
            if (!STATE_ERROR.equals(currentState)) {
                currentState = STATE_STOPPED;
                currentErrorMessage = null;
            }
        }
        stopForegroundSafely();
        if (activeInstance == this) {
            activeInstance = null;
        }
        super.onDestroy();
    }

    private void stopHostAndSelf() {
        stopping = true;
        Process proc = daemonProcess;
        daemonProcess = null;
        destroyProcessCleanly(proc, STOP_WAIT_TIMEOUT_MS);
        recordStoppedState();
        stopForegroundSafely();
        stopSelf();
    }

    private synchronized void startSupervisor(File binary, HostLaunchOptions opts) {
        if (supervisorThread != null && supervisorThread.isAlive()) {
            Log.i(TAG, "Daemon supervisor already active; ignoring duplicate start");
            return;
        }
        stopping = false;
        recordStartingState(opts);
        Thread thread = new Thread(() -> runSupervisorLoop(binary, opts), "zterm-daemon-host-sup");
        thread.setDaemon(true);
        supervisorThread = thread;
        thread.start();
    }

    private void runSupervisorLoop(File binary, HostLaunchOptions opts) {
        File daemonHome = getDaemonHomeDir(this);
        File ztermDir = getDaemonZtermDir(this);
        if (!ztermDir.exists() && !ztermDir.mkdirs()) {
            recordErrorState(opts.tier, opts.hostId, opts.port, "Unable to create daemon data directory.");
            stopSelf();
            return;
        }
        String externalRoot = resolveExternalRootPath();
        boolean relayConfigured = hasSavedRelayConfig(ztermDir);
        List<Long> restartTimestamps = new ArrayList<>();

        while (!stopping) {
            Process proc = null;
            try {
                ProcessBuilder pb = new ProcessBuilder(buildLaunchCommand(binary.getAbsolutePath()));
                pb.directory(daemonHome);
                pb.redirectErrorStream(true);
                Map<String, String> env = pb.environment();
                env.putAll(buildEnvironment(daemonHome, opts, Build.VERSION.SDK_INT, externalRoot, relayConfigured));
                proc = pb.start();
                daemonProcess = proc;
                Integer pid = readProcessPid(proc);
                synchronized (STATE_LOCK) {
                    currentState = STATE_RUNNING;
                    currentTier = opts.tier;
                    currentPort = opts.port;
                    currentPid = pid;
                    currentErrorMessage = null;
                }
                updateNotification("Running on port " + opts.port + " (" + opts.tier + ")");
                Log.i(TAG, "Started zterm-daemon-lite (port=" + opts.port + ", tier=" + opts.tier + ", pid=" + pid + ")");

                drainSanitizedOutput(proc);
                int exitCode = proc.waitFor();
                daemonProcess = null;
                if (stopping) {
                    break;
                }

                Log.w(TAG, "zterm-daemon-lite exited unexpectedly with code=" + exitCode);
                RestartDecision decision = evaluateRestartDecision(
                    restartTimestamps,
                    System.currentTimeMillis(),
                    MAX_RESTARTS_IN_WINDOW,
                    RESTART_WINDOW_MS
                );
                restartTimestamps = new ArrayList<>(decision.updatedTimestampsMs);
                synchronized (STATE_LOCK) {
                    currentPid = null;
                    currentRestartCount = decision.restartsInWindow;
                }
                if (!decision.shouldRestart) {
                    recordErrorState(
                        opts.tier,
                        opts.hostId,
                        opts.port,
                        "Daemon crashed repeatedly (" + MAX_RESTARTS_IN_WINDOW + " restarts in 60s, exit=" + exitCode + ")."
                    );
                    updateNotification("Error: repeated daemon crashes");
                    stopSelf();
                    return;
                }
                synchronized (STATE_LOCK) {
                    currentState = STATE_STARTING;
                }
                updateNotification("Restarting (" + decision.restartsInWindow + "/" + MAX_RESTARTS_IN_WINDOW + ")");
                Thread.sleep(RESTART_BACKOFF_MS);
            } catch (InterruptedException interrupted) {
                destroyProcessCleanly(proc, STOP_WAIT_TIMEOUT_MS);
                daemonProcess = null;
                Thread.currentThread().interrupt();
                break;
            } catch (Throwable error) {
                destroyProcessCleanly(proc, STOP_WAIT_TIMEOUT_MS);
                daemonProcess = null;
                if (stopping) {
                    break;
                }
                String msg = error.getMessage() != null ? error.getMessage() : error.getClass().getSimpleName();
                Log.e(TAG, "Failed to launch zterm-daemon-lite: " + sanitizeLogLine(msg));
                recordErrorState(opts.tier, opts.hostId, opts.port, "Launch failed: " + sanitizeLogLine(msg));
                updateNotification("Error launching daemon");
                stopSelf();
                return;
            }
        }
    }

    private void drainSanitizedOutput(Process proc) {
        try (BufferedReader reader = new BufferedReader(
            new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8)
        )) {
            String line;
            while ((line = reader.readLine()) != null) {
                Log.i(TAG, "[daemon] " + sanitizeLogLine(line));
            }
        } catch (IOException ignored) {
        }
    }

    private String resolveExternalRootPath() {
        try {
            File ext = Environment.getExternalStorageDirectory();
            return ext != null ? ext.getAbsolutePath() : "";
        } catch (Throwable ignored) {
            return "";
        }
    }

    private void startAsForeground(Notification notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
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

    private void updateNotification(String text) {
        try {
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) {
                manager.notify(NOTIFICATION_ID, buildNotification(text));
            }
        } catch (Throwable ignored) {
        }
    }

    private Notification buildNotification(String text) {
        Intent stopIntent = new Intent(this, AndroidDaemonHostService.class);
        stopIntent.setAction(ACTION_STOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent stopPending = PendingIntent.getService(this, 1, stopIntent, piFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("zterm Android Host")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .addAction(0, "Stop Host", stopPending)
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
            "Android Host Daemon",
            NotificationManager.IMPORTANCE_LOW
        );
        manager.createNotificationChannel(channel);
    }

    private static Integer readProcessPid(Process process) {
        if (process == null) {
            return null;
        }
        try {
            Method pidMethod = process.getClass().getMethod("pid");
            Object result = pidMethod.invoke(process);
            if (result instanceof Number) {
                return ((Number) result).intValue();
            }
        } catch (Throwable ignored) {
        }
        try {
            Field pidField = process.getClass().getDeclaredField("pid");
            pidField.setAccessible(true);
            Object value = pidField.get(process);
            if (value instanceof Number) {
                return ((Number) value).intValue();
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    private static boolean hasCompleteRelayConfig(JSONObject relayObj) {
        return relayObj != null && isRelayObjectComplete(relayObj);
    }

    private static boolean isRelayObjectComplete(JSONObject relayObj) {
        return !relayObj.optString("relayUrl", "").trim().isEmpty()
            && !relayObj.optString("username", "").trim().isEmpty()
            && !relayObj.optString("password", "").isEmpty()
            && !relayObj.optString("hostId", "").trim().isEmpty();
    }

    private static void applyOwnerOnlyPermissions(File file) {
        try {
            Os.chmod(file.getAbsolutePath(), 0600);
        } catch (Throwable ignored) {
            // JVM unit test fallback where android.system.Os is stubbed.
            //noinspection ResultOfMethodCallIgnored
            file.setReadable(false, false);
            //noinspection ResultOfMethodCallIgnored
            file.setWritable(false, false);
            //noinspection ResultOfMethodCallIgnored
            file.setExecutable(false, false);
            //noinspection ResultOfMethodCallIgnored
            file.setReadable(true, true);
            //noinspection ResultOfMethodCallIgnored
            file.setWritable(true, true);
        }
    }

    private static JSONObject ensureObject(JSONObject parent, String key) throws JSONException {
        JSONObject existing = parent.optJSONObject(key);
        if (existing != null) {
            return existing;
        }
        JSONObject created = new JSONObject();
        parent.put(key, created);
        return created;
    }

    private static JSONObject readJsonObjectQuietly(File file) {
        if (!file.exists() || !file.isFile()) {
            return new JSONObject();
        }
        try {
            String text = readTextQuietly(file).trim();
            if (text.isEmpty()) {
                return new JSONObject();
            }
            return new JSONObject(text);
        } catch (Throwable ignored) {
            return new JSONObject();
        }
    }

    private static String readTextQuietly(File file) {
        StringBuilder sb = new StringBuilder();
        try (FileInputStream in = new FileInputStream(file);
             InputStreamReader reader = new InputStreamReader(in, StandardCharsets.UTF_8)) {
            char[] buf = new char[1024];
            int n;
            while ((n = reader.read(buf)) != -1) {
                sb.append(buf, 0, n);
            }
        } catch (Throwable ignored) {
            return "";
        }
        return sb.toString();
    }

    private static String trimOrEmpty(String value) {
        return value == null ? "" : value.trim();
    }
}
