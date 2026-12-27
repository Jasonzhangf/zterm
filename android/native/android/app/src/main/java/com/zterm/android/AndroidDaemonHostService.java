package com.zterm.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
import android.os.IBinder;
import android.os.PowerManager;
import android.system.Os;
import android.util.Log;
import androidx.annotation.NonNull;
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
import java.net.HttpURLConnection;
import java.net.URL;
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
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Foreground service owning the local {@code libzterm_daemon_lite.so} child process,
 * the loopback {@link AndroidMediaIpcServer}, and the shared Tier 0 {@link AndroidMediaHostEngine}.
 *
 * Enforces API 29+ baseline, bounded crash-restart supervision, atomic 0600 config
 * persistence (keeping relay passwords and auth tokens out of argv, env vars, and
 * logcat), live status push listeners, and deterministic cleanup on destroy.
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
    static final long NETWORK_RECONNECT_DEBOUNCE_MS = 300L;

    static final String ACTION_START = "com.zterm.android.DAEMON_HOST_START";
    static final String ACTION_STOP = "com.zterm.android.DAEMON_HOST_STOP";
    static final String MODE_STANDARD = "standard";
    static final String MODE_SHIZUKU = "shizuku";
    static final String MODE_ROOT = "root";
    private static final String PREFS_DAEMON_HOST = "zterm_daemon_host";
    private static final String PREF_DAEMON_HOST_ENABLED = "daemon_host_enabled";
    private static final String PREF_PREFERRED_HOST_MODE = "preferred_host_mode";

    static final String EXTRA_PORT = "port";
    static final String EXTRA_HOST_ID = "hostId";
    static final String EXTRA_DEVICE_NAME = "deviceName";
    static final String EXTRA_TIER = "tier";
    static final String EXTRA_SHELL_BACKEND = "shellBackend";
    static final String EXTRA_FULL_FS_ENABLED = "fullFsEnabled";
    static final String EXTRA_DISABLE_RELAY = "disableRelay";

    interface StatusListener {
        void onStatusChanged(HostStatusSnapshot snapshot);
    }

    private static final Set<String> VALID_TIERS = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("standard", "shizuku-adb", "root"))
    );
    private static final Set<String> VALID_MODES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(MODE_STANDARD, MODE_SHIZUKU, MODE_ROOT))
    );

    private static final List<String> SECRET_LOG_MARKERS = Collections.unmodifiableList(
        Arrays.asList(
            "password",
            "authorization:",
            "bearer ",
            "authtoken",
            "auth_token",
            "accesstoken",
            "refreshtoken",
            "signaltoken",
            "media_ipc_token",
            "ipc_token"
        )
    );

    private static final Object STATE_LOCK = new Object();
    private static final CopyOnWriteArrayList<StatusListener> STATUS_LISTENERS = new CopyOnWriteArrayList<>();

    private static String currentState = STATE_STOPPED;
    private static String currentTier = DEFAULT_TIER;
    private static String currentHostId = "";
    private static int currentPort = DEFAULT_PORT;
    private static Integer currentPid = null;
    private static int currentRestartCount = 0;
    private static String currentErrorMessage = null;
    private static volatile AndroidDaemonHostService activeInstance = null;
    private static volatile Context lastAppContext = null;

    private static final AndroidInputLeaseManager SHARED_LEASE_MANAGER =
        new AndroidInputLeaseManager(
            android.os.SystemClock::elapsedRealtime,
            AndroidDaemonHostService::notifyExternalStatusChanged
        );

    private static final AndroidPrivilegedWorkerClient SHARED_WORKER_CLIENT =
        new AndroidPrivilegedWorkerClient(AndroidDaemonHostService::notifyExternalStatusChanged);

    private static final AndroidRootLauncher SHARED_ROOT_LAUNCHER = new AndroidRootLauncher();
    private static final AndroidShizukuLauncher SHARED_SHIZUKU_LAUNCHER =
        new AndroidShizukuLauncher(AndroidDaemonHostService::notifyExternalStatusChanged);
    private static volatile AndroidUnlockManager sharedUnlockManager = null;

    private static AndroidUnlockManager getUnlockManager(Context context) {
        if (sharedUnlockManager == null && context != null) {
            synchronized (STATE_LOCK) {
                if (sharedUnlockManager == null) {
                    sharedUnlockManager = new AndroidUnlockManager(
                        getDaemonHomeDir(context),
                        context.getApplicationContext(),
                        AndroidDaemonHostService::notifyExternalStatusChanged
                    );
                }
            }
        }
        return sharedUnlockManager;
    }

    private volatile boolean stopping = false;
    private volatile Process daemonProcess = null;
    private Thread supervisorThread = null;
    private HostLaunchOptions activeOptions = HostLaunchOptions.defaults();
    private AndroidMediaHostEngine mediaHostEngine = null;
    private AndroidMediaIpcServer mediaIpcServer = null;
    private String mediaIpcToken = "";
    private int mediaIpcPort = 0;
    private PowerManager.WakeLock hostWakeLock = null;
    private WifiManager.WifiLock hostWifiLock = null;
    private ConnectivityManager.NetworkCallback networkCallback = null;
    private ScheduledExecutorService networkReconnectExecutor = null;
    private ScheduledFuture<?> pendingReconnectFuture = null;
    private final Object networkCallbackLock = new Object();

    static final class HostLaunchOptions {
        final int port;
        final String hostId;
        final String deviceName;
        final String relayUrl;
        final String relayUsername;
        final String relayPassword;
        final String relayAccessToken;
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
            this(port, hostId, deviceName, relayUrl, relayUsername, relayPassword, "", disableRelay, tier, shellBackend, fullFsEnabled);
        }

        HostLaunchOptions(
            int port,
            String hostId,
            String deviceName,
            String relayUrl,
            String relayUsername,
            String relayPassword,
            String relayAccessToken,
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
            this.relayAccessToken = relayAccessToken == null ? "" : relayAccessToken.trim();
            this.disableRelay = disableRelay;
            this.tier = normalizeTier(tier);
            this.shellBackend = trimOrEmpty(shellBackend);
            this.fullFsEnabled = fullFsEnabled;
        }

        static HostLaunchOptions defaults() {
            return new HostLaunchOptions(DEFAULT_PORT, "", "", "", "", "", "", true, DEFAULT_TIER, "", false);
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
                json.optString("relayAccessToken", ""),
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
        final boolean mediaProjectionGranted;
        final boolean accessibilityEnabled;
        final boolean localPaused;
        final int activeStreams;
        final String activeInputLeaseHolder;
        final boolean privilegedWorkerConnected;
        final boolean privacyScreenOffActive;
        final boolean privacyScreenOffSupported;
        final boolean rootAvailable;
        final boolean magiskModuleInstalled;
        final boolean unlockCircuitBroken;
        final int unlockConsecutiveFailures;
        final int unlockMaxAttempts;
        final boolean hasSavedUnlockCredential;
        final String preferredMode;
        final boolean shizukuInstalled;
        final boolean shizukuBinderAlive;
        final boolean shizukuPermissionGranted;
        final boolean writeSecureSettingsGranted;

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
            boolean relayConfigured,
            boolean mediaProjectionGranted,
            boolean accessibilityEnabled,
            boolean localPaused,
            int activeStreams,
            String activeInputLeaseHolder,
            boolean privilegedWorkerConnected,
            boolean privacyScreenOffActive,
            boolean privacyScreenOffSupported,
            boolean rootAvailable,
            boolean magiskModuleInstalled,
            boolean unlockCircuitBroken,
            int unlockConsecutiveFailures,
            int unlockMaxAttempts,
            boolean hasSavedUnlockCredential
        ) {
            this(
                supported,
                apiLevel,
                state,
                tier,
                hostId,
                port,
                pid,
                restartCount,
                errorMessage,
                binaryPresent,
                relayConfigured,
                mediaProjectionGranted,
                accessibilityEnabled,
                localPaused,
                activeStreams,
                activeInputLeaseHolder,
                privilegedWorkerConnected,
                privacyScreenOffActive,
                privacyScreenOffSupported,
                rootAvailable,
                magiskModuleInstalled,
                unlockCircuitBroken,
                unlockConsecutiveFailures,
                unlockMaxAttempts,
                hasSavedUnlockCredential,
                MODE_STANDARD,
                false,
                false,
                false,
                false
            );
        }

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
            boolean relayConfigured,
            boolean mediaProjectionGranted,
            boolean accessibilityEnabled,
            boolean localPaused,
            int activeStreams,
            String activeInputLeaseHolder,
            boolean privilegedWorkerConnected,
            boolean privacyScreenOffActive,
            boolean privacyScreenOffSupported,
            boolean rootAvailable,
            boolean magiskModuleInstalled,
            boolean unlockCircuitBroken,
            int unlockConsecutiveFailures,
            int unlockMaxAttempts,
            boolean hasSavedUnlockCredential,
            String preferredMode,
            boolean shizukuInstalled,
            boolean shizukuBinderAlive,
            boolean shizukuPermissionGranted,
            boolean writeSecureSettingsGranted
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
            this.mediaProjectionGranted = mediaProjectionGranted;
            this.accessibilityEnabled = accessibilityEnabled;
            this.localPaused = localPaused;
            this.activeStreams = activeStreams;
            this.activeInputLeaseHolder = activeInputLeaseHolder;
            this.privilegedWorkerConnected = privilegedWorkerConnected;
            this.privacyScreenOffActive = privacyScreenOffActive;
            this.privacyScreenOffSupported = privacyScreenOffSupported;
            this.rootAvailable = rootAvailable;
            this.magiskModuleInstalled = magiskModuleInstalled;
            this.unlockCircuitBroken = unlockCircuitBroken;
            this.unlockConsecutiveFailures = unlockConsecutiveFailures;
            this.unlockMaxAttempts = unlockMaxAttempts;
            this.hasSavedUnlockCredential = hasSavedUnlockCredential;
            this.preferredMode = normalizePreferredMode(preferredMode);
            this.shizukuInstalled = shizukuInstalled;
            this.shizukuBinderAlive = shizukuBinderAlive;
            this.shizukuPermissionGranted = shizukuPermissionGranted;
            this.writeSecureSettingsGranted = writeSecureSettingsGranted;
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
            obj.put("mediaProjectionGranted", mediaProjectionGranted);
            obj.put("accessibilityEnabled", accessibilityEnabled);
            obj.put("localPaused", localPaused);
            obj.put("activeStreams", activeStreams);
            obj.put("activeInputLeaseHolder", activeInputLeaseHolder != null ? activeInputLeaseHolder : JSONObject.NULL);
            obj.put("privilegedWorkerConnected", privilegedWorkerConnected);
            obj.put("privacyScreenOffActive", privacyScreenOffActive);
            obj.put("privacyScreenOffSupported", privacyScreenOffSupported);
            obj.put("rootAvailable", rootAvailable);
            obj.put("magiskModuleInstalled", magiskModuleInstalled);
            obj.put("unlockCircuitBroken", unlockCircuitBroken);
            obj.put("unlockConsecutiveFailures", unlockConsecutiveFailures);
            obj.put("unlockMaxAttempts", unlockMaxAttempts);
            obj.put("hasSavedUnlockCredential", hasSavedUnlockCredential);
            obj.put("preferredMode", preferredMode);
            obj.put("shizukuInstalled", shizukuInstalled);
            obj.put("shizukuBinderAlive", shizukuBinderAlive);
            obj.put("shizukuPermissionGranted", shizukuPermissionGranted);
            obj.put("writeSecureSettingsGranted", writeSecureSettingsGranted);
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

    static void addStatusListener(StatusListener listener) {
        if (listener != null) {
            STATUS_LISTENERS.addIfAbsent(listener);
        }
    }

    static void removeStatusListener(StatusListener listener) {
        if (listener != null) {
            STATUS_LISTENERS.remove(listener);
        }
    }

    static void notifyExternalStatusChanged() {
        Context ctx = lastAppContext;
        if (ctx != null) {
            emitStatus(ctx);
        }
    }

    static boolean isLocalPaused() {
        return SHARED_LEASE_MANAGER.isLocalPaused();
    }

    static void setLocalPause(boolean paused) {
        SHARED_LEASE_MANAGER.setLocalPaused(paused);
        Context ctx = lastAppContext;
        if (ctx != null) {
            AndroidMediaProjectionService.refreshNotification(ctx);
            emitStatus(ctx);
        }
    }

    static JSONObject getPrivilegedActivationInfoJson() throws JSONException {
        return SHARED_WORKER_CLIENT.getActivationInfoJson();
    }

    static JSONObject connectPrivilegedWorker(int port, String token) throws JSONException {
        return SHARED_WORKER_CLIENT.connect(port, token);
    }

    static void disconnectPrivilegedWorker() {
        SHARED_WORKER_CLIENT.disconnect(true);
    }

    static JSONObject startRootWorker(Context context) throws JSONException {
        return SHARED_ROOT_LAUNCHER.startRootWorker(
            context,
            SHARED_WORKER_CLIENT,
            SHARED_WORKER_CLIENT.getPort()
        );
    }

    static void stopRootWorker() {
        SHARED_ROOT_LAUNCHER.stopRootWorker(SHARED_WORKER_CLIENT);
    }

    static String normalizePreferredMode(String rawMode) {
        String candidate = trimOrEmpty(rawMode).toLowerCase(Locale.ROOT);
        return AndroidHostLifecyclePolicy.normalizePreferredMode(candidate, VALID_MODES.contains(candidate));
    }

    static String getPreferredMode(Context context) {
        if (context == null) {
            return MODE_STANDARD;
        }
        try {
            String raw = context.getApplicationContext()
                .getSharedPreferences(PREFS_DAEMON_HOST, Context.MODE_PRIVATE)
                .getString(PREF_PREFERRED_HOST_MODE, MODE_STANDARD);
            return normalizePreferredMode(raw);
        } catch (Throwable ignored) {
            return MODE_STANDARD;
        }
    }

    static JSONObject setPreferredMode(Context context, String rawMode) throws JSONException {
        String mode = normalizePreferredMode(rawMode);
        if (context != null) {
            context.getApplicationContext()
                .getSharedPreferences(PREFS_DAEMON_HOST, Context.MODE_PRIVATE)
                .edit()
                .putString(PREF_PREFERRED_HOST_MODE, mode)
                .apply();
        }
        JSONObject result = new JSONObject().put("ok", true).put("mode", mode);
        boolean shizukuBound = false;
        try {
            shizukuBound = SHARED_SHIZUKU_LAUNCHER.isServiceBound();
        } catch (Throwable ignored) {
        }
        boolean workerConnected = SHARED_WORKER_CLIENT.isConnected();
        boolean workerTierRoot = workerConnected && "root".equals(SHARED_WORKER_CLIENT.getActiveTier());
        AndroidHostLifecyclePolicy.ModeSwitchPlan plan = AndroidHostLifecyclePolicy.resolveModeSwitchPlan(
            mode, shizukuBound, workerConnected, workerTierRoot
        );
        if (plan.stopShizuku) {
            try {
                SHARED_SHIZUKU_LAUNCHER.stopShizukuWorker(context, SHARED_WORKER_CLIENT);
            } catch (Throwable ignored) {
            }
        }
        if (plan.stopRoot) {
            SHARED_ROOT_LAUNCHER.stopRootWorker(SHARED_WORKER_CLIENT);
        }
        if (plan.autoEnableA11y) {
            try {
                JSONObject a11y = AndroidAccessibilityAutoEnabler.tryAutoEnable(
                    context, null, SHARED_SHIZUKU_LAUNCHER, false
                );
                result.put("accessibility", a11y);
            } catch (Throwable ignored) {
            }
        }
        if (plan.startShizuku) {
            JSONObject shizukuResp = startShizukuWorker(context);
            result.put("worker", shizukuResp);
            result.put("ok", shizukuResp.optBoolean("ok", false));
            if (!shizukuResp.optBoolean("ok", false)) {
                result.put("error", shizukuResp.optString("error", "shizuku_worker_start_failed"));
            }
        }
        if (plan.startRoot) {
            JSONObject rootResp = startRootWorker(context);
            result.put("worker", rootResp);
            result.put("ok", rootResp.optBoolean("ok", false));
            if (!rootResp.optBoolean("ok", false)) {
                result.put("error", rootResp.optString("error", "root_worker_start_failed"));
            }
        }
        if (context != null) {
            emitStatus(context);
        }
        return result;
    }

    static JSONObject enableAccessibilityAuto(Context context, boolean openSettingsFallback) throws JSONException {
        JSONObject resp = AndroidAccessibilityAutoEnabler.tryAutoEnable(
            context,
            SHARED_WORKER_CLIENT,
            SHARED_SHIZUKU_LAUNCHER,
            openSettingsFallback
        );
        if (context != null) {
            emitStatus(context);
        }
        return resp;
    }

    static void requestShizukuPermission(AndroidShizukuLauncher.PermissionCallback callback) {
        SHARED_SHIZUKU_LAUNCHER.requestPermission(callback);
    }

    static JSONObject startShizukuWorker(Context context) throws JSONException {
        return SHARED_SHIZUKU_LAUNCHER.startShizukuWorker(
            context,
            SHARED_WORKER_CLIENT,
            SHARED_WORKER_CLIENT.getPort()
        );
    }

    static JSONObject stopShizukuWorker(Context context) throws JSONException {
        return SHARED_SHIZUKU_LAUNCHER.stopShizukuWorker(context, SHARED_WORKER_CLIENT);
    }

    static JSONObject getUnlockStatusJson(Context context) throws JSONException {
        AndroidUnlockManager mgr = getUnlockManager(context);
        if (mgr == null) {
            return new JSONObject().put("unlockSupported", false).put("lockState", "unlocked");
        }
        return mgr.getStatusJson(
            SHARED_WORKER_CLIENT.isConnected(),
            AndroidControlAccessibilityService.isServiceActive()
        );
    }

    static JSONObject configureUnlockPolicyJson(Context context, Integer maxAttempts, boolean clearSaved)
        throws JSONException {
        AndroidUnlockManager mgr = getUnlockManager(context);
        if (mgr == null) {
            return new JSONObject().put("ok", false).put("error", "unlock_manager_unavailable");
        }
        return mgr.configurePolicy(
            maxAttempts,
            clearSaved,
            SHARED_WORKER_CLIENT.isConnected(),
            AndroidControlAccessibilityService.isServiceActive()
        );
    }

    static JSONObject exportMagiskModuleJson(Context context) throws IOException, JSONException {
        String versionName = "0.1.6";
        int versionCode = 1;
        try {
            android.content.pm.PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            if (info.versionName != null && !info.versionName.trim().isEmpty()) {
                versionName = info.versionName.trim();
            }
            versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? (int) Math.min(Integer.MAX_VALUE, info.getLongVersionCode())
                : info.versionCode;
        } catch (Throwable ignored) {
        }
        return AndroidMagiskModuleExporter.exportToAppFiles(context, versionName, versionCode);
    }

    static void handleEmergencyDisconnect() {
        AndroidDaemonHostService instance = activeInstance;
        if (instance != null && instance.mediaHostEngine != null) {
            instance.mediaHostEngine.revokeAllAndStopStreams();
        } else {
            SHARED_LEASE_MANAGER.abort("emergency_disconnect");
        }
        Context ctx = lastAppContext;
        if (ctx != null) {
            emitStatus(ctx);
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
        if (AndroidHostLifecyclePolicy.decideRestartIntensity(pruned.size(), maxRestarts)
            == AndroidHostLifecyclePolicy.RestartDecisionAction.CIRCUIT_BREAK) {
            return new RestartDecision(false, pruned.size(), pruned);
        }
        pruned.add(nowMs);
        return new RestartDecision(true, pruned.size(), pruned);
    }

    /**
     * Backward-compatible 5-arg helper retained for M1 unit tests. Never includes
     * relay passwords, auth tokens, or other secrets.
     */
    static Map<String, String> buildEnvironment(
        File daemonHome,
        HostLaunchOptions opts,
        int apiLevel,
        String externalFileRoot,
        boolean relayConfigured
    ) {
        return buildEnvironment(daemonHome, opts, apiLevel, externalFileRoot, relayConfigured, 0, "", "");
    }

    /**
     * Builds the daemon subprocess environment including external Android media
     * host IPC coordinates when active. Never includes relay passwords or auth tokens.
     */
    static Map<String, String> buildEnvironment(
        File daemonHome,
        HostLaunchOptions opts,
        int apiLevel,
        String externalFileRoot,
        boolean relayConfigured,
        int mediaPort,
        String mediaIpcToken,
        String deviceName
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
        boolean allowFullFs = "root".equals(opts.tier) && opts.fullFsEnabled;
        env.put("ZTERM_ANDROID_FULL_FS", allowFullFs ? "1" : "0");
        env.put("ZTERM_ANDROID_FULL_FS_ENABLED", allowFullFs ? "1" : "0");
        if (externalFileRoot != null && !externalFileRoot.trim().isEmpty()) {
            env.put("ZTERM_ANDROID_FILE_ROOT", externalFileRoot.trim());
        }
        if (!opts.shellBackend.isEmpty()) {
            env.put("ZTERM_ANDROID_SHELL", opts.shellBackend);
        }
        if (opts.disableRelay || !relayConfigured) {
            env.put("ZTERM_DISABLE_RELAY", "1");
        }
        if (deviceName != null && !deviceName.trim().isEmpty()) {
            env.put("ZTERM_DEVICE_NAME", deviceName.trim());
        } else if (!opts.deviceName.isEmpty()) {
            env.put("ZTERM_DEVICE_NAME", opts.deviceName);
        }
        if (mediaPort > 0 && mediaIpcToken != null && !mediaIpcToken.trim().isEmpty()) {
            env.put("ZTERM_EXTERNAL_MEDIA_HOST", "1");
            env.put("ZTERM_MEDIA_RS_PORT", String.valueOf(mediaPort));
            env.put("ZTERM_MEDIA_IPC_TOKEN", mediaIpcToken.trim());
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
        } else if (!opts.relayUrl.isEmpty() || !opts.relayUsername.isEmpty() || !opts.relayPassword.isEmpty() || !opts.relayAccessToken.isEmpty() || !opts.hostId.isEmpty()) {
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
            if (!opts.relayAccessToken.isEmpty()) {
                relayObj.put("accessToken", opts.relayAccessToken);
            }
            if (!opts.hostId.isEmpty()) {
                String daemonHostId = opts.hostId.startsWith("android-host-")
                    ? opts.hostId
                    : "android-host-" + opts.hostId;
                relayObj.put("hostId", daemonHostId);
                relayObj.put("deviceId", daemonHostId);
            } else if (relayObj.optString("hostId", "").trim().isEmpty()) {
                String rawModel = (Build.MODEL != null && !Build.MODEL.trim().isEmpty()) ? Build.MODEL.trim() : "android";
                String sanitizedModel = rawModel.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", "-").replaceAll("^-+|-+$", "");
                if (sanitizedModel.isEmpty()) {
                    sanitizedModel = "device";
                }
                String defaultHostId = "android-host-" + sanitizedModel;
                relayObj.put("hostId", defaultHostId);
                if (relayObj.optString("deviceId", "").trim().isEmpty()) {
                    relayObj.put("deviceId", defaultHostId);
                }
            }
            if (!opts.deviceName.isEmpty()) {
                relayObj.put("deviceName", opts.deviceName);
            } else if (relayObj.optString("deviceName", "").trim().isEmpty()) {
                String fallbackName = ((Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "") + " " + (Build.MODEL != null ? Build.MODEL.trim() : "")).trim();
                relayObj.put("deviceName", !fallbackName.isEmpty() ? fallbackName : relayObj.optString("hostId", "Android Host"));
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
        notifyExternalStatusChanged();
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
        notifyExternalStatusChanged();
    }

    static void recordStoppedState() {
        synchronized (STATE_LOCK) {
            currentState = STATE_STOPPED;
            currentPid = null;
            currentErrorMessage = null;
        }
        notifyExternalStatusChanged();
    }

    static HostStatusSnapshot buildStatusSnapshot(Context context) {
        if (context != null) {
            lastAppContext = context.getApplicationContext();
        }
        int apiLevel = Build.VERSION.SDK_INT;
        boolean supported = isApiSupported(apiLevel);
        boolean binaryPresent = context != null && AndroidHostDiagnostics.isDaemonBinaryPresent(context);
        File ztermDir = context != null ? getDaemonZtermDir(context) : null;
        boolean relayConfigured = hasSavedRelayConfig(ztermDir);
        boolean mediaProjectionGranted = AndroidMediaProjectionService.hasGrant();
        boolean accessibilityEnabled = AndroidControlAccessibilityService.isServiceActive();
        boolean localPaused = SHARED_LEASE_MANAGER.isLocalPaused();
        AndroidDaemonHostService instance = activeInstance;
        int activeStreams = (instance != null && instance.mediaHostEngine != null)
            ? instance.mediaHostEngine.getActiveStreamCount()
            : 0;
        String activeLeaseHolder = SHARED_LEASE_MANAGER.getActiveHolder();
        boolean workerConnected = SHARED_WORKER_CLIENT.isConnected();
        boolean privacyActive = SHARED_WORKER_CLIENT.isPrivacyScreenOffActive();
        boolean privacySupported = SHARED_WORKER_CLIENT.isPrivacyScreenOffSupported();
        boolean rootAvailable = AndroidRootLauncher.isSuBinaryAvailable();
        boolean magiskModuleInstalled = AndroidRootLauncher.isMagiskModuleInstalled();
        AndroidUnlockManager unlockMgr = getUnlockManager(context);
        boolean unlockCircuitBroken = unlockMgr != null && unlockMgr.isCircuitBroken();
        int unlockConsecutiveFailures = unlockMgr != null ? unlockMgr.getConsecutiveFailures() : 0;
        int unlockMaxAttempts = unlockMgr != null ? unlockMgr.getMaxAttempts() : AndroidUnlockManager.DEFAULT_MAX_ATTEMPTS;
        boolean hasSavedUnlockCred = unlockMgr != null && unlockMgr.hasSavedCredentialFile();
        String preferredMode = getPreferredMode(context);
        boolean shizukuInstalled = SHARED_SHIZUKU_LAUNCHER.isInstalled(context);
        boolean shizukuBinderAlive = SHARED_SHIZUKU_LAUNCHER.isBinderAlive();
        boolean shizukuPermissionGranted = SHARED_SHIZUKU_LAUNCHER.isPermissionGranted();
        boolean writeSecureSettingsGranted = AndroidAccessibilityAutoEnabler.isWriteSecureSettingsGranted(context);
        synchronized (STATE_LOCK) {
            String hostId = !currentHostId.isEmpty() ? currentHostId : readSavedHostId(ztermDir);
            String effectiveTier = workerConnected ? SHARED_WORKER_CLIENT.getActiveTier() : currentTier;
            return new HostStatusSnapshot(
                supported,
                apiLevel,
                currentState,
                effectiveTier,
                hostId,
                currentPort,
                currentPid,
                currentRestartCount,
                currentErrorMessage,
                binaryPresent,
                relayConfigured,
                mediaProjectionGranted,
                accessibilityEnabled,
                localPaused,
                activeStreams,
                activeLeaseHolder,
                workerConnected,
                privacyActive,
                privacySupported,
                rootAvailable,
                magiskModuleInstalled,
                unlockCircuitBroken,
                unlockConsecutiveFailures,
                unlockMaxAttempts,
                hasSavedUnlockCred,
                preferredMode,
                shizukuInstalled,
                shizukuBinderAlive,
                shizukuPermissionGranted,
                writeSecureSettingsGranted
            );
        }
    }

    private static void emitStatus(Context context) {
        if (STATUS_LISTENERS.isEmpty() || context == null) {
            return;
        }
        HostStatusSnapshot snapshot = buildStatusSnapshot(context);
        for (StatusListener listener : STATUS_LISTENERS) {
            try {
                listener.onStatusChanged(snapshot);
            } catch (Throwable ignored) {
            }
        }
    }

    static void setDaemonHostEnabled(Context context, boolean enabled) {
        if (context == null) {
            return;
        }
        try {
            context.getApplicationContext()
                .getSharedPreferences(PREFS_DAEMON_HOST, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(PREF_DAEMON_HOST_ENABLED, enabled)
                .apply();
        } catch (Throwable ignored) {
        }
    }

    static boolean isDaemonHostPreviouslyEnabled(Context context) {
        if (context == null) {
            return false;
        }
        try {
            return context.getApplicationContext()
                .getSharedPreferences(PREFS_DAEMON_HOST, Context.MODE_PRIVATE)
                .getBoolean(PREF_DAEMON_HOST_ENABLED, false);
        } catch (Throwable ignored) {
            return false;
        }
    }

    static void startIfPreviouslyEnabled(Context context) {
        if (context == null) {
            return;
        }
        File ztermDir = getDaemonZtermDir(context);
        android.content.SharedPreferences prefs = context.getApplicationContext()
            .getSharedPreferences(PREFS_DAEMON_HOST, Context.MODE_PRIVATE);
        boolean shouldStart = prefs.contains(PREF_DAEMON_HOST_ENABLED)
            ? prefs.getBoolean(PREF_DAEMON_HOST_ENABLED, false)
            : new File(ztermDir, "config.json").exists();
        if (!shouldStart) {
            return;
        }
        HostLaunchOptions opts = new HostLaunchOptions(
            DEFAULT_PORT,
            readSavedHostId(ztermDir),
            "",
            "",
            "",
            "",
            "",
            false,
            DEFAULT_TIER,
            "",
            false
        );
        requestStart(context, opts);
    }

    static void requestStart(Context context, HostLaunchOptions opts) {
        lastAppContext = context.getApplicationContext();
        setDaemonHostEnabled(context, true);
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
        lastAppContext = context.getApplicationContext();
        setDaemonHostEnabled(context, false);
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
        lastAppContext = getApplicationContext();
        activeInstance = this;
        File ztermDir = getDaemonZtermDir(this);
        SHARED_WORKER_CLIENT.setConfigDir(ztermDir);
        new Thread(() -> SHARED_WORKER_CLIENT.tryReconnectSaved(ztermDir), "zterm-priv-reconnect").start();
        ensureNotificationChannel();
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            Log.i(TAG, "Received stop action");
            setDaemonHostEnabled(this, false);
            stopHostAndSelf();
            return START_NOT_STICKY;
        }
        setDaemonHostEnabled(this, true);

        HostLaunchOptions opts = intent != null
            ? HostLaunchOptions.fromIntent(intent)
            : new HostLaunchOptions(
                DEFAULT_PORT,
                readSavedHostId(getDaemonZtermDir(this)),
                "",
                "",
                "",
                "",
                "",
                false,
                DEFAULT_TIER,
                "",
                false
            );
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

        File ztermDir = getDaemonZtermDir(this);
        SHARED_WORKER_CLIENT.setConfigDir(ztermDir);
        if (!SHARED_WORKER_CLIENT.isConnected()) {
            final Context appCtx = getApplicationContext();
            new Thread(() -> {
                String mode = getPreferredMode(appCtx);
                String expectedApk = appCtx.getApplicationInfo() != null ? appCtx.getApplicationInfo().sourceDir : "";
                if (SHARED_WORKER_CLIENT.tryReconnectSaved(ztermDir)) {
                    if (!SHARED_WORKER_CLIENT.isWorkerStale(expectedApk)) {
                        return;
                    }
                    Log.i(TAG, "Privileged worker codePath is stale after APK update; restarting worker");
                    boolean canRelaunchRoot = (MODE_ROOT.equals(mode) || "root".equals(SHARED_WORKER_CLIENT.getActiveTier()))
                        && AndroidRootLauncher.isSuBinaryAvailable();
                    boolean canRelaunchShizuku = MODE_SHIZUKU.equals(mode)
                        && SHARED_SHIZUKU_LAUNCHER.isBinderAlive()
                        && SHARED_SHIZUKU_LAUNCHER.isPermissionGranted();
                    if (!canRelaunchRoot && !canRelaunchShizuku) {
                        return;
                    }
                    SHARED_WORKER_CLIENT.disconnect(true);
                    try {
                        Thread.sleep(250L);
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
                try {
                    if (MODE_ROOT.equals(mode) && AndroidRootLauncher.isSuBinaryAvailable()) {
                        startRootWorker(appCtx);
                    } else if (MODE_SHIZUKU.equals(mode)
                        && SHARED_SHIZUKU_LAUNCHER.isBinderAlive()
                        && SHARED_SHIZUKU_LAUNCHER.isPermissionGranted()) {
                        startShizukuWorker(appCtx);
                    } else if (MODE_STANDARD.equals(mode)
                        && AndroidAccessibilityAutoEnabler.isWriteSecureSettingsGranted(appCtx)) {
                        AndroidAccessibilityAutoEnabler.tryAutoEnable(appCtx, null, SHARED_SHIZUKU_LAUNCHER, false);
                    }
                } catch (Throwable ignored) {
                }
            }, "zterm-priv-reconnect").start();
        }
        acquireKeepAliveLocks();
        ensureNetworkCallbackRegistered();
        ensureMediaIpcServerStarted();
        startSupervisor(binary, opts);
        return START_STICKY;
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
        unregisterNetworkCallback();
        stopMediaIpcServer();
        releaseKeepAliveLocks();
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
        emitStatus(this);
        super.onDestroy();
    }

    private void ensureMediaIpcServerStarted() {
        if (mediaIpcServer != null && mediaIpcServer.isRunning()) {
            return;
        }
        mediaIpcToken = UUID.randomUUID().toString().replace("-", "");
        mediaHostEngine = new AndroidMediaHostEngine(
            getApplicationContext(),
            SHARED_LEASE_MANAGER,
            SHARED_WORKER_CLIENT,
            getUnlockManager(getApplicationContext()),
            () -> emitStatus(this)
        );
        mediaIpcServer = new AndroidMediaIpcServer(mediaIpcToken, mediaHostEngine);
        try {
            mediaIpcPort = mediaIpcServer.start(0);
            Log.i(TAG, "AndroidMediaIpcServer listening on 127.0.0.1:" + mediaIpcPort);
        } catch (IOException error) {
            Log.w(TAG, "Failed to start AndroidMediaIpcServer: " + error.getMessage());
            mediaIpcPort = 0;
            mediaIpcToken = "";
            mediaIpcServer = null;
        }
    }

    private void stopMediaIpcServer() {
        AndroidMediaHostEngine engine = mediaHostEngine;
        mediaHostEngine = null;
        if (engine != null) {
            engine.stopAll();
        }
        AndroidMediaIpcServer server = mediaIpcServer;
        mediaIpcServer = null;
        if (server != null) {
            server.stop();
        }
        mediaIpcPort = 0;
        mediaIpcToken = "";
    }

    private void stopHostAndSelf() {
        stopping = true;
        Process proc = daemonProcess;
        daemonProcess = null;
        destroyProcessCleanly(proc, STOP_WAIT_TIMEOUT_MS);
        unregisterNetworkCallback();
        stopMediaIpcServer();
        releaseKeepAliveLocks();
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
        String resolvedDeviceName = !opts.deviceName.isEmpty()
            ? opts.deviceName
            : (Build.MODEL != null ? Build.MODEL : "android-host");
        List<Long> restartTimestamps = new ArrayList<>();

        while (!stopping) {
            Process proc = null;
            try {
                ProcessBuilder pb = new ProcessBuilder(buildLaunchCommand(binary.getAbsolutePath()));
                pb.directory(daemonHome);
                pb.redirectErrorStream(true);
                Map<String, String> env = pb.environment();
                String effectiveTier = SHARED_WORKER_CLIENT.isConnected()
                    ? SHARED_WORKER_CLIENT.getActiveTier()
                    : opts.tier;
                HostLaunchOptions effectiveOpts = effectiveTier.equals(opts.tier)
                    ? opts
                    : new HostLaunchOptions(
                        opts.port, opts.hostId, opts.deviceName, opts.relayUrl, opts.relayUsername,
                        opts.relayPassword, opts.disableRelay, effectiveTier, opts.shellBackend, opts.fullFsEnabled
                    );
                env.putAll(buildEnvironment(
                    daemonHome,
                    effectiveOpts,
                    Build.VERSION.SDK_INT,
                    externalRoot,
                    relayConfigured,
                    mediaIpcPort,
                    mediaIpcToken,
                    resolvedDeviceName
                ));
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
                emitStatus(this);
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
                emitStatus(this);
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

    private synchronized void acquireKeepAliveLocks() {
        try {
            if (hostWakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    hostWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "zterm:android-daemon-host");
                    hostWakeLock.setReferenceCounted(false);
                }
            }
            if (hostWakeLock != null && !hostWakeLock.isHeld()) {
                hostWakeLock.acquire();
            }
        } catch (Throwable error) {
            Log.w(TAG, "Failed to acquire host WakeLock: " + error.getMessage());
        }
        try {
            if (hostWifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                        ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                        : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    hostWifiLock = wm.createWifiLock(mode, "zterm:android-daemon-host-wifi");
                    hostWifiLock.setReferenceCounted(false);
                }
            }
            if (hostWifiLock != null && !hostWifiLock.isHeld()) {
                hostWifiLock.acquire();
            }
        } catch (Throwable error) {
            Log.w(TAG, "Failed to acquire host WifiLock: " + error.getMessage());
        }
    }

    private synchronized void releaseKeepAliveLocks() {
        try {
            if (hostWakeLock != null && hostWakeLock.isHeld()) {
                hostWakeLock.release();
            }
        } catch (Throwable ignored) {
        } finally {
            hostWakeLock = null;
        }
        try {
            if (hostWifiLock != null && hostWifiLock.isHeld()) {
                hostWifiLock.release();
            }
        } catch (Throwable ignored) {
        } finally {
            hostWifiLock = null;
        }
    }

    private void startAsForeground(Notification notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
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
        boolean hasUrlAndHost = !relayObj.optString("relayUrl", "").trim().isEmpty()
            && !relayObj.optString("hostId", "").trim().isEmpty();
        boolean hasPasswordAuth = !relayObj.optString("username", "").trim().isEmpty()
            && !relayObj.optString("password", "").isEmpty();
        boolean hasAccessToken = !relayObj.optString("accessToken", "").trim().isEmpty();
        return hasUrlAndHost && (hasPasswordAuth || hasAccessToken);
    }

    private static void applyOwnerOnlyPermissions(File file) {
        try {
            Os.chmod(file.getAbsolutePath(), 0600);
        } catch (Throwable ignored) {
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

    static String readSavedAuthToken(File ztermDir) {
        if (ztermDir == null) {
            return "";
        }
        File configFile = new File(ztermDir, "config.json");
        if (!configFile.exists() || !configFile.isFile()) {
            return "";
        }
        try {
            JSONObject root = readJsonObjectQuietly(configFile);
            JSONObject ztermObj = root.optJSONObject("zterm");
            JSONObject androidObj = ztermObj != null ? ztermObj.optJSONObject("android") : null;
            JSONObject daemonObj = androidObj != null ? androidObj.optJSONObject("daemon") : null;
            if (daemonObj != null) {
                String token = daemonObj.optString("authToken", "").trim();
                if (!token.isEmpty()) {
                    return token;
                }
            }
            JSONObject mobileObj = root.optJSONObject("mobile");
            JSONObject mobileDaemon = mobileObj != null ? mobileObj.optJSONObject("daemon") : null;
            if (mobileDaemon != null) {
                return mobileDaemon.optString("authToken", "").trim();
            }
        } catch (Throwable ignored) {
        }
        return "";
    }

    static boolean shouldNotifyRelayReconnect(boolean daemonRunning, boolean stopping) {
        return daemonRunning && !stopping;
    }

    static int postRelayReconnect(int port, String authToken) {
        int safePort = validatePort(port);
        HttpURLConnection conn = null;
        try {
            URL url = new URL("http://127.0.0.1:" + safePort + "/v1/relay/reconnect");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(1_500);
            conn.setReadTimeout(2_000);
            conn.setDoOutput(false);
            conn.setFixedLengthStreamingMode(0);
            if (authToken != null && !authToken.trim().isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + authToken.trim());
            }
            return conn.getResponseCode();
        } catch (Throwable ignored) {
            return -1;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private void ensureNetworkCallbackRegistered() {
        synchronized (networkCallbackLock) {
            if (networkCallback != null) {
                return;
            }
            try {
                ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm == null) {
                    return;
                }
                if (networkReconnectExecutor == null || networkReconnectExecutor.isShutdown()) {
                    networkReconnectExecutor = Executors.newSingleThreadScheduledExecutor(r -> {
                        Thread t = new Thread(r, "zterm-daemon-net-reconnect");
                        t.setDaemon(true);
                        return t;
                    });
                }
                ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
                    @Override
                    public void onAvailable(@NonNull Network network) {
                        scheduleRelayReconnect("available");
                    }

                    @Override
                    public void onLost(@NonNull Network network) {
                        scheduleRelayReconnect("lost");
                    }

                    @Override
                    public void onCapabilitiesChanged(@NonNull Network network, @NonNull NetworkCapabilities caps) {
                        scheduleRelayReconnect("capabilities");
                    }
                };
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    cm.registerDefaultNetworkCallback(cb);
                } else {
                    cm.registerNetworkCallback(new NetworkRequest.Builder().build(), cb);
                }
                networkCallback = cb;
            } catch (Throwable error) {
                Log.w(TAG, "Failed to register network callback: " + error.getClass().getSimpleName());
            }
        }
    }

    private void unregisterNetworkCallback() {
        ConnectivityManager.NetworkCallback cb;
        ScheduledExecutorService exec;
        synchronized (networkCallbackLock) {
            if (pendingReconnectFuture != null) {
                pendingReconnectFuture.cancel(false);
                pendingReconnectFuture = null;
            }
            cb = networkCallback;
            networkCallback = null;
            exec = networkReconnectExecutor;
            networkReconnectExecutor = null;
        }
        if (cb != null) {
            try {
                ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    cm.unregisterNetworkCallback(cb);
                }
            } catch (Throwable ignored) {
            }
        }
        if (exec != null) {
            exec.shutdownNow();
        }
    }

    private void scheduleRelayReconnect(String reason) {
        if (!shouldNotifyRelayReconnect(daemonProcess != null, stopping)) {
            return;
        }
        synchronized (networkCallbackLock) {
            if (networkReconnectExecutor == null || networkReconnectExecutor.isShutdown()) {
                return;
            }
            if (pendingReconnectFuture != null) {
                pendingReconnectFuture.cancel(false);
            }
            pendingReconnectFuture = networkReconnectExecutor.schedule(() -> {
                if (!shouldNotifyRelayReconnect(daemonProcess != null, stopping)) {
                    return;
                }
                int port = activeOptions != null ? activeOptions.port : DEFAULT_PORT;
                String authToken = readSavedAuthToken(getDaemonZtermDir(this));
                int status = postRelayReconnect(port, authToken);
                Log.i(TAG, "Triggered daemon relay reconnect (" + reason + ") status=" + status);
            }, NETWORK_RECONNECT_DEBOUNCE_MS, TimeUnit.MILLISECONDS);
        }
    }

    private static String trimOrEmpty(String value) {
        return value == null ? "" : value.trim();
    }
}
