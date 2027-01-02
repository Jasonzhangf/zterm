package com.zterm.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Binder;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.net.URI;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.URISyntaxException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

/**
 * AndroidConnectionService - native Android foreground service that owns the
 * Android client physical connection lifecycle.
 *
 * The service owns, per daemon target:
 *   - bind/release target (typed command)
 *   - desired route policy (typed command)
 *   - WebSocket URL and auth query construction
 *   - WebSocket open, frame send, close
 *   - mux handshake (mux-hello / mux-ready)
 *   - target-level heartbeat (mux-ping / mux-pong and activity)
 *   - generation retire/reject
 *   - reconnect/backoff timer
 *
 * The service does NOT own:
 *   - Activity/WebView lifecycle
 *   - terminal channel business payload
 *   - buffer/render/input/file/remote-window semantics
 *
 * UI/React consumes snapshots and typed server-frame/channel events. The only
 * UI command that may change route behavior is
 * {@link AndroidConnectionCommand.Type#SET_ROUTE_POLICY}.
 */
public class AndroidConnectionService extends Service {
    private static final String TAG = "ZTermConnSvc";
    private static final String CHANNEL_ID = "zterm_android_connection";
    private static final int NOTIFICATION_ID = 0x7ACA;

    static final String ACTION_COMMAND = "com.zterm.android.CONNECTION_COMMAND";
    static final String ACTION_BIND = "com.zterm.android.CONNECTION_BIND";
    static final String ACTION_RELEASE = "com.zterm.android.CONNECTION_RELEASE";
    static final String ACTION_ROUTE_POLICY = "com.zterm.android.CONNECTION_ROUTE_POLICY";
    static final String ACTION_STOP = "com.zterm.android.CONNECTION_STOP";

    static final String EXTRA_TARGET = "target";
    static final String EXTRA_ROUTE_POLICY = "routePolicy";
    static final String EXTRA_REASON = "reason";

    private static final long HEARTBEAT_INTERVAL_MS = 10_000L;
    private static final long HEARTBEAT_BACKGROUND_INTERVAL_MS = 25_000L;
    private static final long HEARTBEAT_WAKELOCK_LEASE_MS = 3_500L;
    private static final long FOREGROUND_RESUME_SILENCE_MS = 2_000L;
    private static final long FOREGROUND_RESUME_PROBE_TIMEOUT_MS = 1_000L;
    static final long STALE_CONNECTING_AGE_MS = 15_000L;
    static final long ATTEMPT_WATCHDOG_TIMEOUT_MS = 18_000L;
    static final long VPN_SOFT_PROBE_TIMEOUT_MS = 1_500L;
    private static final long ROUTE_PROBE_FOREGROUND_INTERVAL_MS = 45_000L;
    private static final long ROUTE_PROBE_BACKGROUND_INTERVAL_MS = 120_000L;
    private static final long STANDBY_REPLY_TIMEOUT_MS = 3_000L;
    private static final int HEARTBEAT_MISSES_BEFORE_RECONNECT = 2;
    static final long INITIAL_BACKOFF_MS = 300L;
    static final long MAX_BACKOFF_MS = 15_000L;
    /** WakeLock must outlast max backoff + full heartbeat budget + margin. */
    static final long NETWORK_RECOVERY_WAKELOCK_TIMEOUT_MS =
        MAX_BACKOFF_MS + HEARTBEAT_MISSES_BEFORE_RECONNECT * HEARTBEAT_INTERVAL_MS + 5_000L;

    static long computeBackoffDelayMs(int backoffIndex) {
        int clampedShift = Math.max(0, Math.min(backoffIndex, 6));
        return Math.min(INITIAL_BACKOFF_MS * (1L << clampedShift), MAX_BACKOFF_MS);
    }
    static final int SEND_RETRY_MAX = 3;
    static final long SEND_RETRY_DELAY_MS = 200L;
    static final long PHYSICAL_ERROR_DEBOUNCE_MS = 5_000L;
    static final long SERVER_ACTIVITY_SNAPSHOT_THROTTLE_MS = 2_000L;
    static final long WEBSOCKET_CANDIDATE_TIMEOUT_MS = 2_500L;
    static final long TAILSCALE_CANDIDATE_TIMEOUT_MS = 1_500L;
    static final long TAILSCALE_LIVENESS_PROBE_TIMEOUT_MS = 1_500L;
    static final long WEBRTC_PRIORITY_HOLD_MS = 2_400L;
    static final long WS_RELAY_CANDIDATE_TIMEOUT_MS = 4_000L;
    static final long RTC_DIRECT_CANDIDATE_TIMEOUT_MS = 4_500L;
    static final long RTC_RELAY_CANDIDATE_TIMEOUT_MS = 12_000L;
    static final long DIRECT_FIRST_WINDOW_MS = 600L;
    private static final int MUX_PROTOCOL_VERSION = 1;
    private static final int MAX_NOTIFICATION_SESSION_ACTIONS = 3;
    private static final int NOTIFICATION_PULSE_UPDATES = 6;
    private static final long NOTIFICATION_PULSE_INTERVAL_MS = 350L;

    private static final Object LISTENER_LOCK = new Object();
    private static final List<AndroidConnectionServiceListener> STATIC_LISTENERS = new ArrayList<>();
    private static final Map<String, AndroidConnectionServiceSnapshot> LAST_SNAPSHOTS =
        new ConcurrentHashMap<>();
    private static volatile AndroidConnectionService activeInstance;

    static boolean isRunning() {
        return activeInstance != null;
    }

    static boolean applyCommandIfRunning(AndroidConnectionCommand command) {
        AndroidConnectionService instance = activeInstance;
        return instance != null && instance.applyCommand(command);
    }

    static void notifyForegroundPause() {
        AndroidConnectionService instance = activeInstance;
        if (instance == null) {
            return;
        }
        instance.uiForeground = false;
    }

    static void notifyUiAttached(AndroidConnectionServiceListener listener) {
        AndroidConnectionService instance = activeInstance;
        if (instance == null || instance.workerHandler == null || listener == null) {
            return;
        }
        instance.uiForeground = true;
        instance.workerHandler.post(() -> {
            for (TargetRuntime runtime : instance.targets.values()) {
                if (runtime.stateMachine != null) {
                    AndroidConnectionServiceSnapshot snap = runtime.stateMachine.readSnapshot();
                    if (snap != null) {
                        listener.onEvent(AndroidConnectionServiceEventEnvelope.stateChanged(snap));
                    }
                }
            }
        });
    }

    static void notifyForegroundResume() {
        AndroidConnectionService instance = activeInstance;
        if (instance == null || instance.workerHandler == null) {
            return;
        }
        instance.uiForeground = true;
        instance.workerHandler.post(() -> {
            for (TargetRuntime runtime : instance.targets.values()) {
                runtime.probeOnForegroundResume();
            }
        });
    }

    private Handler workerHandler;
    private java.util.function.BiConsumer<Runnable, Long> sendRetryScheduler;
    private HandlerThread workerThread;
    private NotificationManager notificationManager;
    private PowerManager.WakeLock wakeLock;
    private PowerManager powerManager;
    private android.net.ConnectivityManager connectivityManager;
    private android.net.ConnectivityManager.NetworkCallback networkCallback;
    private android.net.Network activeDefaultNetwork;
    private boolean activeNetworkHasVpn;
    private volatile String activeNetworkFingerprint = "unknown";
    private long networkGeneration;
    private FallbackCachingDns fallbackCachingDns;
    private OkHttpClient httpClient;
    private final Map<String, TargetRuntime> targets = new ConcurrentHashMap<>();
    final AndroidRouteProfileStore routeProfileStore = new AndroidRouteProfileStore();
    private final Map<String, String> policyByTargetKey = new ConcurrentHashMap<>();
    private String defaultPolicyKey;
    private final Map<String, Integer> notificationPulseUpdateCounts = new ConcurrentHashMap<>();
    private final Map<String, Long> notificationPulseGenerations = new ConcurrentHashMap<>();
    private String clientInstanceId;
    private volatile boolean uiBound;
    private volatile boolean uiForeground = true;

    /** Maximum per-channel pending frame window for transient transport outages. */
    static final int TARGET_RUNTIME_MAX_PENDING_FRAMES_PER_CHANNEL = 256;
    /** Send flow-control watermarks (bytes). One owner: AndroidConnectionService. */
    static final long SEND_FLOW_HIGH_WATER_BYTES = 128 * 1024L;
    static final long SEND_FLOW_LOW_WATER_BYTES = 64 * 1024L;
    /** Wait wake-up for an OPEN connection that refuses a send. */
    static final long SEND_CONGESTION_WAKEUP_MS = 200L;

    /**
     * Lane assignment for the physical DataChannel split. High-volume payload
     * frames ride `zterm-bulk`; every other mux frame stays on `zterm`. Mirrors
     * `classifyTerminalMuxClientFrameLane` in the shared protocol.
     */
    private static final java.util.Set<String> BULK_LANE_MESSAGE_TYPES = java.util.Set.of(
        "buffer-sync",
        "file-download-chunk",
        "file-download-complete",
        "file-download-error",
        "file-upload-chunk",
        "file-upload-start",
        "file-upload-end",
        "attachment-asset-data",
        "attach-file-start",
        "paste-image-start",
        "terminal-snapshot-result");

    static String resolveClientFrameLane(JSONObject frame) {
        if (frame == null) {
            return AndroidRtcTransportBackend.LANE_CONTROL;
        }
        String type = frame.optString("type", "");
        if ("mux-channel-binary".equals(type)) {
            return AndroidRtcTransportBackend.LANE_BULK;
        }
        if ("mux-channel-message".equals(type)) {
            JSONObject payload = frame.optJSONObject("payload");
            JSONObject message = payload == null ? null : payload.optJSONObject("message");
            if (message != null
                && BULK_LANE_MESSAGE_TYPES.contains(message.optString("type", ""))) {
                return AndroidRtcTransportBackend.LANE_BULK;
            }
        }
        return AndroidRtcTransportBackend.LANE_CONTROL;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        workerThread = new HandlerThread("zterm-conn-svc-worker");
        workerThread.start();
        workerHandler = new Handler(workerThread.getLooper());
        sendRetryScheduler = (runnable, delayMillis) ->
            workerHandler.postDelayed(runnable, delayMillis);
        powerManager = (PowerManager) getSystemService(Context.POWER_SERVICE);
        connectivityManager = (android.net.ConnectivityManager)
            getSystemService(Context.CONNECTIVITY_SERVICE);
        notificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        registerNetworkCallback();
        ensureNotificationChannel();
        fallbackCachingDns = FallbackCachingDns.create(this);
        httpClient = new OkHttpClient.Builder()
            .protocols(java.util.Collections.singletonList(okhttp3.Protocol.HTTP_1_1))
            .dns(fallbackCachingDns)
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .pingInterval(0, TimeUnit.MILLISECONDS)
            .build();
        workerHandler.post(() -> {
            try {
                AndroidRtcTransportBackend.getOrCreatePeerConnectionFactory(this);
            } catch (Throwable ignored) {
                // Unit test environments without native libjingle ignore prewarm.
            }
        });
        clientInstanceId = "android-service-" + UUID.randomUUID();
        activeInstance = this;
        publishServiceIdle();
    }

    @FunctionalInterface
    private interface ServiceIntentHandler {
        void handle(AndroidConnectionService service, Intent intent) throws JSONException;
    }

    private static final Map<String, ServiceIntentHandler> SERVICE_INTENT_ACTION_TABLE = Map.of(
        ACTION_BIND, (svc, intent) -> {
            String targetJson = intent.getStringExtra(EXTRA_TARGET);
            if (targetJson == null) {
                svc.publishEvent(AndroidConnectionServiceEventEnvelope.physicalError(
                    "invalid-command", "bind with no target extra"));
                return;
            }
            AndroidConnectionServiceTarget target =
                AndroidConnectionServiceTarget.fromJson(new JSONObject(targetJson));
            svc.postToWorker(() -> svc.dispatch(AndroidConnectionCommand.bindTarget(target)));
        },
        ACTION_ROUTE_POLICY, (svc, intent) -> {
            String policyJson = intent.getStringExtra(EXTRA_ROUTE_POLICY);
            if (policyJson == null) {
                svc.publishEvent(AndroidConnectionServiceEventEnvelope.physicalError(
                    "invalid-command", "route policy with no extra"));
                return;
            }
            AndroidConnectionServiceRoutePolicy policy =
                AndroidConnectionServiceRoutePolicy.fromJson(new JSONObject(policyJson));
            svc.postToWorker(() -> svc.dispatch(AndroidConnectionCommand.setRoutePolicy(policy)));
        },
        ACTION_RELEASE, (svc, intent) -> {
            String targetKey = intent.getStringExtra("targetKey");
            String reason = intent.getStringExtra(EXTRA_REASON);
            if (targetKey == null || targetKey.trim().isEmpty()) {
                svc.publishEvent(AndroidConnectionServiceEventEnvelope.physicalError(
                    "invalid-command", "release with no target key"));
                return;
            }
            String releaseTargetKey = targetKey.trim();
            String releaseReason = (reason == null || reason.trim().isEmpty()) ? "unspecified" : reason;
            svc.postToWorker(() -> svc.dispatch(
                AndroidConnectionCommand.releaseTarget(releaseTargetKey, releaseReason)));
        },
        ACTION_COMMAND, (svc, intent) -> {
            String body = intent.getStringExtra("command");
            if (body == null) {
                svc.publishEvent(AndroidConnectionServiceEventEnvelope.physicalError(
                    "invalid-command", "command intent missing body"));
                return;
            }
            AndroidConnectionCommand command = AndroidConnectionCommand.fromJson(new JSONObject(body));
            svc.postToWorker(() -> svc.dispatch(command));
        },
        ACTION_STOP, (svc, intent) -> {
            svc.stopForeground(true);
            svc.releaseWakeLock();
            svc.stopSelf();
        }
    );

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        startForeground(NOTIFICATION_ID, createNotification());
        if (intent == null || intent.getAction() == null) {
            if (targets.isEmpty()) {
                postToWorker(this::restorePersistedTargets);
            }
            return START_REDELIVER_INTENT;
        }
        ServiceIntentHandler handler = SERVICE_INTENT_ACTION_TABLE.get(intent.getAction());
        if (handler == null) {
            Log.w(TAG, "ignored unknown action=" + intent.getAction());
            return START_REDELIVER_INTENT;
        }
        try {
            handler.handle(this, intent);
        } catch (JSONException | IllegalArgumentException error) {
            publishEvent(AndroidConnectionServiceEventEnvelope.physicalError(
                "invalid-command", String.valueOf(error.getMessage())));
        }
        return START_REDELIVER_INTENT;
    }

    @Override
    public void onDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        for (TargetRuntime runtime : targets.values()) {
            runtime.close("service-destroy");
        }
        targets.clear();
        unregisterNetworkCallback();
        publishServiceIdle();
        releaseWakeLock();
        if (workerThread != null) {
            Looper looper = workerThread.getLooper();
            if (looper != null) {
                looper.quitSafely();
            }
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        uiBound = true;
        return new LocalBinder();
    }

    @Override
    public void onRebind(Intent intent) {
        uiBound = true;
        super.onRebind(intent);
    }

    @Override
    public boolean onUnbind(Intent intent) {
        uiBound = false;
        return true;
    }

    private boolean isLowPowerBackgroundMode() {
        if (!uiBound || !uiForeground) {
            return true;
        }
        try {
            return powerManager != null && !powerManager.isInteractive();
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private long currentHeartbeatIntervalMs() {
        return isLowPowerBackgroundMode() ? HEARTBEAT_BACKGROUND_INTERVAL_MS : HEARTBEAT_INTERVAL_MS;
    }

    private long currentRouteProbeIntervalMs() {
        return isLowPowerBackgroundMode() ? ROUTE_PROBE_BACKGROUND_INTERVAL_MS : ROUTE_PROBE_FOREGROUND_INTERVAL_MS;
    }

    private boolean hasReconnectingTarget() {
        for (TargetRuntime runtime : targets.values()) {
            if (runtime.stateMachine == null) continue;
            AndroidConnectionServiceSnapshot.State st = runtime.stateMachine.readSnapshot().state;
            if (st == AndroidConnectionServiceSnapshot.State.RESOLVING_TARGET
                || st == AndroidConnectionServiceSnapshot.State.CONNECTING
                || st == AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT) {
                return true;
            }
        }
        return false;
    }

    /**
     * Binding is only the UI observer lifetime. The started service and its
     * retained targets outlive this binder and are released only by an
     * explicit release-target command.
     */
    public final class LocalBinder extends Binder {
        public AndroidConnectionService getService() {
            return AndroidConnectionService.this;
        }
    }

    /** Typed entry used by the Capacitor plugin and tests. */
    public boolean applyCommand(AndroidConnectionCommand command) {
        if (command == null) {
            return false;
        }
        postToWorker(() -> dispatch(command));
        return true;
    }



    private void postToWorker(Runnable runnable) {
        if (workerHandler == null) {
            return;
        }
        workerHandler.post(runnable);
    }

    void setSendRetrySchedulerForTests(java.util.function.BiConsumer<Runnable, Long> scheduler) {
        this.sendRetryScheduler = scheduler;
    }

    private void scheduleSendRetry(Runnable retry) {
        java.util.function.BiConsumer<Runnable, Long> scheduler = sendRetryScheduler;
        if (scheduler == null) {
            return;
        }
        scheduler.accept(retry, SEND_RETRY_DELAY_MS);
    }

    private void registerNetworkCallback() {
        if (connectivityManager == null || networkCallback != null) {
            return;
        }
        networkCallback = new android.net.ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(android.net.Network network) {
                onDefaultNetworkAvailable(network);
            }

            @Override
            public void onLost(android.net.Network network) {
                onDefaultNetworkLost(network);
            }

            @Override
            public void onCapabilitiesChanged(
                android.net.Network network,
                android.net.NetworkCapabilities capabilities) {
                onDefaultNetworkCapabilitiesChanged(network, capabilities);
            }
        };
        try {
            connectivityManager.registerDefaultNetworkCallback(networkCallback, workerHandler);
        } catch (RuntimeException error) {
            Log.w(TAG, "network callback registration rejected: " + error.getMessage());
            networkCallback = null;
        }
    }

    private void unregisterNetworkCallback() {
        if (connectivityManager == null || networkCallback == null) {
            return;
        }
        try {
            connectivityManager.unregisterNetworkCallback(networkCallback);
        } catch (RuntimeException error) {
            Log.w(TAG, "network callback unregister rejected: " + error.getMessage());
        }
        networkCallback = null;
        activeDefaultNetwork = null;
        activeNetworkHasVpn = false;
        activeNetworkFingerprint = "unknown";
    }

    static String computeNetworkFingerprint(@Nullable android.net.NetworkCapabilities capabilities) {
        if (capabilities == null) {
            return AndroidRouteDecisionEngine.resolveNetworkFingerprint(
                false, false, false, false, false);
        }
        return AndroidRouteDecisionEngine.resolveNetworkFingerprint(
            true,
            capabilities.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI),
            capabilities.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR),
            capabilities.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET),
            capabilities.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN));
    }

    @Nullable
    private android.net.NetworkCapabilities readNetworkCapabilities(android.net.Network network) {
        if (connectivityManager == null || network == null) {
            return null;
        }
        try {
            return connectivityManager.getNetworkCapabilities(network);
        } catch (RuntimeException error) {
            return null;
        }
    }

    private void notifyNetworkTopologyChange(String reason) {
        networkGeneration += 1L;
        acquireWakeLock(NETWORK_RECOVERY_WAKELOCK_TIMEOUT_MS);
        boolean anyHardRetire = false;
        for (TargetRuntime runtime : targets.values()) {
            if (!runtime.handleNetworkTopologyChange(reason)) {
                anyHardRetire = true;
            }
        }
        if (anyHardRetire && httpClient != null) {
            httpClient.connectionPool().evictAll();
        }
    }

    private void onDefaultNetworkAvailable(android.net.Network network) {
        postToWorker(() -> {
            if (Objects.equals(activeDefaultNetwork, network)) return;
            activeDefaultNetwork = network;
            android.net.NetworkCapabilities capabilities = readNetworkCapabilities(network);
            activeNetworkHasVpn = capabilities != null
                && capabilities.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN);
            activeNetworkFingerprint = computeNetworkFingerprint(capabilities);
            notifyNetworkTopologyChange("default-network-changed");
        });
    }

    private void onDefaultNetworkLost(android.net.Network network) {
        postToWorker(() -> {
            if (!Objects.equals(activeDefaultNetwork, network)) return;
            activeDefaultNetwork = null;
            activeNetworkHasVpn = false;
            activeNetworkFingerprint = "unknown";
            notifyNetworkTopologyChange("default-network-lost");
        });
    }

    private void onDefaultNetworkCapabilitiesChanged(
        android.net.Network network, android.net.NetworkCapabilities capabilities) {
        postToWorker(() -> {
            if (!Objects.equals(activeDefaultNetwork, network)) return;
            activeNetworkFingerprint = computeNetworkFingerprint(capabilities);
            boolean hasVpn = capabilities != null
                && capabilities.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN);
            if (hasVpn == activeNetworkHasVpn) {
                return;
            }
            activeNetworkHasVpn = hasVpn;
            notifyNetworkTopologyChange(hasVpn ? "vpn-overlay-added" : "vpn-overlay-removed");
        });
    }

    @FunctionalInterface
    private interface CommandDispatchHandler {
        void handle(AndroidConnectionService service, AndroidConnectionCommand command);
    }

    private static final Map<AndroidConnectionCommand.Type, CommandDispatchHandler> COMMAND_DISPATCH_TABLE;
    static {
        EnumMap<AndroidConnectionCommand.Type, CommandDispatchHandler> table =
            new EnumMap<>(AndroidConnectionCommand.Type.class);
        table.put(AndroidConnectionCommand.Type.SET_ROUTE_POLICY,
            (svc, cmd) -> svc.applyRoutePolicy(cmd.policy, cmd.targetKey));
        table.put(AndroidConnectionCommand.Type.BIND_TARGET,
            (svc, cmd) -> svc.bindTarget(cmd.target));
        table.put(AndroidConnectionCommand.Type.RELEASE_TARGET,
            (svc, cmd) -> svc.releaseTarget(cmd.targetKey, cmd.reason));
        table.put(AndroidConnectionCommand.Type.OPEN_CHANNEL,
            AndroidConnectionService::handleOpenChannel);
        table.put(AndroidConnectionCommand.Type.CHANNEL_MESSAGE,
            AndroidConnectionService::handleChannelMessageCommand);
        table.put(AndroidConnectionCommand.Type.CHANNEL_BINARY,
            AndroidConnectionService::handleChannelBinaryCommand);
        table.put(AndroidConnectionCommand.Type.CLOSE_CHANNEL,
            AndroidConnectionService::handleCloseChannel);
        table.put(AndroidConnectionCommand.Type.PULSE_SESSION_NOTIFICATION,
            AndroidConnectionService::handlePulseSessionNotification);
        table.put(AndroidConnectionCommand.Type.TARGET_MESSAGE,
            AndroidConnectionService::handleTargetMessageCommand);
        table.put(AndroidConnectionCommand.Type.RECOVER_TARGET,
            AndroidConnectionService::handleRecoverTarget);
        COMMAND_DISPATCH_TABLE = Collections.unmodifiableMap(table);
    }

    private static final Map<String, Long> WS_CANDIDATE_TIMEOUT_TABLE = Map.of(
        "lan", WEBSOCKET_CANDIDATE_TIMEOUT_MS,
        "tailscale", TAILSCALE_CANDIDATE_TIMEOUT_MS,
        "ws-relay", WS_RELAY_CANDIDATE_TIMEOUT_MS
    );

    private static final Map<String, String> RTC_RELAY_TRANSPORT_TABLE = Map.of(
        "rtc-relay", "turn",
        "rtc-direct", "direct"
    );

    @FunctionalInterface
    private interface MuxServerFrameHandler {
        void handle(TargetRuntime runtime, JSONObject payload, @Nullable WebSocket webSocket)
            throws JSONException;
    }

    private static final Map<String, MuxServerFrameHandler> MUX_SERVER_FRAME_DISPATCH_TABLE = Map.of(
        "mux-ready", TargetRuntime::handleMuxReady,
        "mux-pong", (rt, payload, ws) -> rt.handleMuxPong(payload),
        "mux-channel-opened", (rt, payload, ws) -> rt.handleChannelOpened(payload),
        "mux-channel-message", (rt, payload, ws) -> rt.handleChannelMessage(payload),
        "mux-channel-closed", (rt, payload, ws) -> rt.handleChannelClosed(payload),
        "mux-target-message", (rt, payload, ws) -> rt.publishServerFrame(
            AndroidConnectionServiceServerFrameEvent.Kind.MUX_TARGET_MESSAGE, payload),
        "mux-error", (rt, payload, ws) -> rt.handleMuxError(payload)
    );

    private void dispatch(AndroidConnectionCommand command) {
        try {
            CommandDispatchHandler handler = command == null || command.type == null
                ? null : COMMAND_DISPATCH_TABLE.get(command.type);
            if (handler == null) {
                rejectCommand(command, "invalid-command", "unsupported command type");
                return;
            }
            handler.handle(this, command);
        } catch (RuntimeException error) {
            rejectCommand(command, "invalid-command", String.valueOf(error.getMessage()));
        }
    }

    private void applyRoutePolicy(AndroidConnectionServiceRoutePolicy policy, String targetKey) {
        if (policy == null) {
            return;
        }
        String policyKey = policyKey(policy);
        String scopedTargetKey = targetKey == null ? "" : targetKey.trim();
        if (!scopedTargetKey.isEmpty()) {
            TargetRuntime runtime = targets.get(scopedTargetKey);
            String current = policyByTargetKey.get(scopedTargetKey);
            if (!Objects.equals(current, policyKey)) {
                policyByTargetKey.put(scopedTargetKey, policyKey);
                if (runtime != null) {
                    runtime.setRoutePolicy(policy);
                }
            }
            return;
        }
        defaultPolicyKey = policyKey;
        boolean anyChanged = false;
        for (TargetRuntime runtime : targets.values()) {
            String current = policyByTargetKey.get(runtime.target.targetKey);
            if (Objects.equals(current, policyKey)) {
                continue;
            }
            policyByTargetKey.put(runtime.target.targetKey, policyKey);
            runtime.setRoutePolicy(policy);
            anyChanged = true;
        }
        if (!anyChanged) {
            if (stateMachineForTests() != null) {
                stateMachineForTests().dispatch(
                    AndroidConnectionServiceEvent.setRoutePolicy(policy), System.currentTimeMillis());
            }
        }
    }

    private static final String PREFS_TARGETS = "zterm_conn_targets";

    private void persistBoundTarget(AndroidConnectionServiceTarget target) {
        if (target == null || target.targetKey == null) return;
        try {
            getSharedPreferences(PREFS_TARGETS, MODE_PRIVATE)
                .edit()
                .putString(target.targetKey, target.toJson().toString())
                .apply();
        } catch (Throwable ignored) {
        }
    }

    private void removePersistedTarget(String targetKey) {
        if (targetKey == null) return;
        try {
            getSharedPreferences(PREFS_TARGETS, MODE_PRIVATE)
                .edit()
                .remove(targetKey)
                .apply();
        } catch (Throwable ignored) {
        }
    }

    private void restorePersistedTargets() {
        try {
            Map<String, ?> all = getSharedPreferences(PREFS_TARGETS, MODE_PRIVATE).getAll();
            if (all == null || all.isEmpty()) return;
            for (Object raw : all.values()) {
                if (!(raw instanceof String)) continue;
                try {
                    AndroidConnectionServiceTarget restored =
                        AndroidConnectionServiceTarget.fromJson(new JSONObject((String) raw));
                    if (restored != null && !targets.containsKey(restored.targetKey)) {
                        bindTarget(restored);
                    }
                } catch (Throwable ignored) {
                }
            }
        } catch (Throwable ignored) {
        }
    }

    private void bindTarget(AndroidConnectionServiceTarget target) {
        if (target == null) {
            return;
        }
        persistBoundTarget(target);
        acquireWakeLock(HEARTBEAT_WAKELOCK_LEASE_MS);
        if (AndroidRtcTransportBackend.canPreinitializeNativeWebRtc(this)) {
            AndroidRtcTransportBackend.prewarmSignalingOrigin(httpClient, target.signalUrl);
        }
        TargetRuntime existing = targets.get(target.targetKey);
        if (existing != null && existing.target.equals(target)) {
            existing.probeOnBindOrResume();
            refreshNotification();
            return;
        }
        if (existing != null) {
            existing.close("target-rebind");
            targets.remove(target.targetKey);
        }
        String policyKey = policyByTargetKey.get(target.targetKey);
        if (policyKey == null && defaultPolicyKey != null) {
            policyKey = defaultPolicyKey;
            policyByTargetKey.put(target.targetKey, policyKey);
        }
        AndroidConnectionServiceRoutePolicy policy = parsePolicyKey(policyKey);
        TargetRuntime runtime = new TargetRuntime(target, policy);
        targets.put(target.targetKey, runtime);
        runtime.startOrContinue();
        refreshNotification();
    }

    private AndroidConnectionStateMachine stateMachineForTests() {
        for (TargetRuntime runtime : targets.values()) {
            if (runtime.stateMachine != null) {
                return runtime.stateMachine;
            }
        }
        return null;
    }

    private void releaseTarget(String targetKey, String reason) {
        TargetRuntime runtime = targetRuntime(targetKey);
        if (runtime == null) {
            publishEvent(AndroidConnectionServiceEventEnvelope.physicalError(
                "unknown-target", "release-target target is not bound"));
            return;
        }
        runtime.close(reason);
        removePersistedTarget(targetKey);
        cancelSessionNotificationPulses(targetKey);
        targets.remove(targetKey);
        policyByTargetKey.remove(targetKey);
        LAST_SNAPSHOTS.remove(targetKey);
        if (targets.isEmpty()) {
            releaseWakeLock();
            publishServiceIdle();
            stopForeground(true);
            stopSelf();
            return;
        }
        for (TargetRuntime candidate : targets.values()) {
            publishSnapshot(candidate.snapshot());
        }
        refreshNotification();
    }

    private void rejectCommand(AndroidConnectionCommand command, String code, String message) {
        publishEvent(AndroidConnectionServiceEventEnvelope.commandRejected(command, code, message));
    }

    private TargetRuntime requireBoundTarget(AndroidConnectionCommand command, String message) {
        TargetRuntime runtime = targetRuntime(command.targetKey);
        if (runtime == null) rejectCommand(command, "unknown-target", message);
        return runtime;
    }

    private void handleOpenChannel(AndroidConnectionCommand command) {
        TargetRuntime runtime = requireBoundTarget(command, "open-channel target is not bound");
        if (runtime == null) return;
        runtime.sendChannelOpen(command);
        refreshNotification();
    }

    private void handleChannelMessageCommand(AndroidConnectionCommand command) {
        TargetRuntime runtime = requireBoundTarget(command, "channel command requires a bound target");
        if (runtime != null) runtime.sendChannelMessage(command.channelId, command.channelMessage);
    }

    private void handleChannelBinaryCommand(AndroidConnectionCommand command) {
        TargetRuntime runtime = requireBoundTarget(command, "channel command requires a bound target");
        if (runtime != null) runtime.sendChannelBinary(command.channelId, command.channelDataBase64);
    }

    private void handleCloseChannel(AndroidConnectionCommand command) {
        TargetRuntime runtime = requireBoundTarget(command, "close-channel requires a bound target");
        if (runtime == null) return;
        runtime.sendCloseChannel(command);
        cancelSessionNotificationPulse(command.targetKey, command.channelId);
        refreshNotification();
    }

    private void handlePulseSessionNotification(AndroidConnectionCommand command) {
        TargetRuntime runtime = targetRuntime(command.targetKey);
        if (runtime == null || !runtime.hasNotificationChannel(command.channelId)) {
            rejectCommand(command, "unknown-channel",
                "pulse-session-notification requires a connected projected channel");
            return;
        }
        pulseSessionNotification(command.targetKey, command.channelId);
    }

    private void handleTargetMessageCommand(AndroidConnectionCommand command) {
        TargetRuntime runtime = requireBoundTarget(command, "target-message requires a bound target");
        if (runtime == null) return;
        if (command.targetMessage == null) {
            rejectCommand(command, "invalid-command", "target-message payload is missing");
            return;
        }
        runtime.sendTargetMessage(command.requestId, command.targetMessage);
    }

    private void handleRecoverTarget(AndroidConnectionCommand command) {
        TargetRuntime runtime = targetRuntime(command.targetKey);
        if (runtime == null) {
            return;
        }
        runtime.recoverTarget(command.reason, command.forceReset);
        refreshNotification();
    }

    private TargetRuntime targetRuntime(String targetKey) {
        if (targetKey == null || targetKey.trim().isEmpty()) {
            return null;
        }
        return targets.get(targetKey.trim());
    }

    private static JSONObject muxFrame(String type, JSONObject payload) throws JSONException {
        return new JSONObject().put("type", type).put("payload", payload);
    }

    private static JSONObject buildBinaryFrame(String channelId, String channelDataBase64) {
        try {
            return muxFrame("mux-channel-binary",
                new JSONObject().put("channelId", channelId).put("dataBase64", channelDataBase64));
        } catch (JSONException error) {
            throw new IllegalArgumentException("channel binary serialization failed", error);
        }
    }

    private static String policyKey(AndroidConnectionServiceRoutePolicy policy) {
        if (policy.mode == AndroidConnectionServiceRoutePolicy.Mode.MANUAL) {
            return "manual:" + policy.path.wireName();
        }
        return "auto";
    }

    private static AndroidConnectionServiceRoutePolicy parsePolicyKey(String key) {
        if (key == null || key.equals("auto")) {
            return AndroidConnectionServiceRoutePolicy.auto();
        }
        if (key.startsWith("manual:")) {
            return AndroidConnectionServiceRoutePolicy.manual(
                AndroidConnectionServiceRoutePolicy.Path.fromWireName(key.substring("manual:".length())));
        }
        return AndroidConnectionServiceRoutePolicy.auto();
    }

    private void publishSnapshot(AndroidConnectionServiceSnapshot snapshot) {
        if (snapshot.target != null && snapshot.target.targetKey != null) {
            LAST_SNAPSHOTS.put(snapshot.target.targetKey, snapshot);
        }
        publishEvent(AndroidConnectionServiceEventEnvelope.stateChanged(snapshot));
    }

    private void publishServiceIdle() {
        LAST_SNAPSHOTS.clear();
        notificationPulseUpdateCounts.clear();
        notificationPulseGenerations.clear();
        publishEvent(AndroidConnectionServiceEventEnvelope.stateChanged(
            AndroidConnectionServiceSnapshot.empty()));
    }

    private void publishEvent(AndroidConnectionServiceEventEnvelope event) {
        List<AndroidConnectionServiceListener> listeners;
        synchronized (LISTENER_LOCK) {
            listeners = new ArrayList<>(STATIC_LISTENERS);
        }
        for (AndroidConnectionServiceListener listener : listeners) {
            try {
                listener.onEvent(event);
            } catch (RuntimeException error) {
                Log.w(TAG, "listener event rejected: " + error.getMessage());
            }
        }
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, "ZTerm 连接服务", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("保持终端连接在系统后台运行");
            channel.setShowBadge(false);
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    private Notification createNotification() {
        List<NotificationSessionAction> sessions = new ArrayList<>();
        for (TargetRuntime runtime : targets.values()) {
            if (!runtime.isMuxReady()) {
                continue;
            }
            synchronized (runtime.desiredChannels) {
                for (TargetRuntime.ChannelIntent channel : runtime.desiredChannels.values()) {
                    if (channel.opened && nonEmpty(channel.sessionName)) {
                        sessions.add(new NotificationSessionAction(
                            runtime.target.targetKey, channel.channelId, channel.sessionName));
                    }
                }
            }
        }
        sessions.sort((left, right) -> {
            boolean leftPulsing = notificationPulseUpdateCounts.containsKey(
                notificationPulseKey(left.targetKey, left.channelId));
            boolean rightPulsing = notificationPulseUpdateCounts.containsKey(
                notificationPulseKey(right.targetKey, right.channelId));
            if (leftPulsing != rightPulsing) {
                return leftPulsing ? -1 : 1;
            }
            int targetComparison = left.targetKey.compareTo(right.targetKey);
            return targetComparison != 0
                ? targetComparison
                : left.channelId.compareTo(right.channelId);
        });

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("ZTerm")
            .setContentText(sessions.isEmpty()
                ? "连接服务运行中"
                : sessions.size() + " 个会话已连接")
            .setSmallIcon(com.zterm.android.R.drawable.ic_notification_logo)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(buildAppPendingIntent())
            .setOngoing(true);

        int actionCount = Math.min(MAX_NOTIFICATION_SESSION_ACTIONS, sessions.size());
        for (int index = 0; index < actionCount; index += 1) {
            NotificationSessionAction session = sessions.get(index);
            String pulseKey = notificationPulseKey(session.targetKey, session.channelId);
            Integer pulseCount = notificationPulseUpdateCounts.get(pulseKey);
            boolean pulseOn = pulseCount != null && pulseCount % 2 == 0;
            String title = pulseOn ? "● " + session.sessionName : session.sessionName;
            builder.addAction(new NotificationCompat.Action.Builder(
                com.zterm.android.R.drawable.ic_notification_logo,
                title,
                buildSessionPendingIntent(session))
                .build());
        }
        return builder.build();
    }

    private PendingIntent buildAppPendingIntent() {
        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this, NOTIFICATION_ID, intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private PendingIntent buildSessionPendingIntent(NotificationSessionAction session) {
        Uri uri = Uri.parse("zterm://session/open?targetKey=" + Uri.encode(session.targetKey)
            + "&channelId=" + Uri.encode(session.channelId)
            + "&sessionName=" + Uri.encode(session.sessionName));
        Intent intent = new Intent(this, MainActivity.class);
        intent.setAction(Intent.ACTION_VIEW);
        intent.setData(uri);
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int requestCode = (session.targetKey + "\n" + session.channelId).hashCode();
        return PendingIntent.getActivity(this, requestCode, intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void refreshNotification() {
        if (notificationManager != null) {
            notificationManager.notify(NOTIFICATION_ID, createNotification());
        }
    }

    private void pulseSessionNotification(String targetKey, String channelId) {
        String pulseKey = notificationPulseKey(targetKey, channelId);
        long pulseGeneration = notificationPulseGenerations.getOrDefault(pulseKey, 0L) + 1L;
        notificationPulseGenerations.put(pulseKey, pulseGeneration);
        notificationPulseUpdateCounts.put(pulseKey, 0);
        refreshNotification();
        scheduleNotificationPulseStep(targetKey, channelId, pulseKey, pulseGeneration);
    }

    private void scheduleNotificationPulseStep(
        String targetKey,
        String channelId,
        String pulseKey,
        long pulseGeneration) {
        if (workerHandler == null) {
            return;
        }
        workerHandler.postDelayed(() -> {
            if (notificationPulseGenerations.getOrDefault(pulseKey, 0L) != pulseGeneration) {
                return;
            }
            TargetRuntime runtime = targetRuntime(targetKey);
            if (runtime == null || !runtime.hasNotificationChannel(channelId)) {
                notificationPulseUpdateCounts.remove(pulseKey);
                notificationPulseGenerations.remove(pulseKey);
                refreshNotification();
                return;
            }
            int updateCount = notificationPulseUpdateCounts.getOrDefault(pulseKey, 0) + 1;
            if (updateCount >= NOTIFICATION_PULSE_UPDATES) {
                notificationPulseUpdateCounts.remove(pulseKey);
                notificationPulseGenerations.remove(pulseKey);
                refreshNotification();
                return;
            }
            notificationPulseUpdateCounts.put(pulseKey, updateCount);
            refreshNotification();
            scheduleNotificationPulseStep(targetKey, channelId, pulseKey, pulseGeneration);
        }, NOTIFICATION_PULSE_INTERVAL_MS);
    }

    private void cancelSessionNotificationPulse(String targetKey, String channelId) {
        String pulseKey = notificationPulseKey(targetKey, channelId);
        notificationPulseUpdateCounts.remove(pulseKey);
        notificationPulseGenerations.remove(pulseKey);
    }

    private void cancelSessionNotificationPulses(String targetKey) {
        String prefix = targetKey + "\n";
        notificationPulseUpdateCounts.keySet().removeIf(key -> key.startsWith(prefix));
        notificationPulseGenerations.keySet().removeIf(key -> key.startsWith(prefix));
    }

    private static String notificationPulseKey(String targetKey, String channelId) {
        return targetKey + "\n" + channelId;
    }

    private static final class NotificationSessionAction {
        final String targetKey;
        final String channelId;
        final String sessionName;

        NotificationSessionAction(String targetKey, String channelId, String sessionName) {
            this.targetKey = targetKey;
            this.channelId = channelId;
            this.sessionName = sessionName;
        }
    }

    private void acquireWakeLock(long timeoutMs) {
        if (powerManager == null) {
            return;
        }
        try {
            if (wakeLock == null) {
                wakeLock = powerManager.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    getPackageName() + ":android-connection");
                wakeLock.setReferenceCounted(false);
            }
            wakeLock.acquire(timeoutMs);
        } catch (RuntimeException error) {
            Log.w(TAG, "wake lock acquire rejected: " + error.getMessage());
            wakeLock = null;
        }
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (RuntimeException error) {
                Log.w(TAG, "wake lock release rejected: " + error.getMessage());
            }
        }
        wakeLock = null;
    }

    private final class TargetRuntime extends WebSocketListener {
        private static final String[] DIRECT_TIER_ORDER = {"lan", "rtc-direct", "tailscale", "ipv6", "ipv4"};
        final AndroidConnectionServiceTarget target;
        volatile AndroidConnectionServiceRoutePolicy routePolicy;
        volatile List<RouteCandidateDiagnostic> routeDiagnostics;
        volatile AndroidConnectionStateMachine stateMachine;
        volatile WebSocket socket;
        volatile AndroidRtcTransportBackend rtcBackend;
        volatile String generation;
        volatile long nextRetryAt;
        volatile int backoffIndex;
        volatile boolean backoffPending;
        volatile long backoffTimerGeneration;
        volatile long physicalErrorFirstAtMillis;
        volatile boolean physicalErrorProjected;
        volatile int heartbeatMisses;
        volatile long lastActivityAt;
        volatile long lastPingAt;
        volatile long lastPingIntervalMs = HEARTBEAT_INTERVAL_MS;
        volatile long lastMuxRttMs = -1L;
        private volatile Runnable foregroundResumeProbeTimeoutTask;
        private volatile Runnable networkTransitionProbeTimeoutTask;
        private volatile String networkTransitionProbeReason;
        private volatile long attemptStartedAt;
        private volatile Runnable attemptWatchdogTask;
        private final Map<String, StandbyMux> standby = new LinkedHashMap<>();
        volatile long transportNetworkGeneration;
        /**
         * Target-scoped network epoch. Only a retirement that affects this target
         * advances its epoch. Send/retry eligibility compares the transport
         * generation against this epoch, never against the service-global counter,
         * so an unrelated target keeps its generation and send eligibility.
         */
        volatile long networkEpoch;
        volatile boolean stopped;
        volatile boolean sendRetryPending;
        volatile boolean controlRetryPending;
        volatile boolean bulkRetryPending;
        /** Lane ('control' or 'bulk') of the frame owning the pending retry,
         * or null when no retry is parked. Used so a parked bulk frame does
         * not block or reject a clear control lane. */
        volatile String retryPendingLane;
        volatile RouteCandidateDiagnostic committedCandidate;
        private RouteCandidateDiagnostic deferredCommitCandidate;
        private WebSocket deferredCommitWebSocket;
        private JSONObject deferredCommitPayload;
        private Runnable deferredCommitTask;
        /**
         * Index of the direct tier currently probing, or -1 for manual route
         * policy (single explicit candidate, never tier-escalated).
         */
        volatile int activeDirectTier = -1;
        private int fastPathTier = -1;
        private boolean relayStartedThisAttempt = false;
        volatile RouteCandidateDiagnostic activeMuxReadyCandidate;
        volatile RouteCandidateDiagnostic activeRtcCandidate;
        private long lastServerActivitySnapshotAt = 0L;
        private long cachedLocalSubnetsEpoch = -1L;
        private long cachedLocalSubnetsAtMs = 0L;
        private List<int[]> cachedLocalIpv4Subnets = null;
        private final java.util.Map<String, Runnable> candidateTimeouts =
            new java.util.LinkedHashMap<>();
        private final java.util.Map<String, WebSocket> candidateSockets =
            new java.util.LinkedHashMap<>();
        private final java.util.Map<String, AndroidRtcTransportBackend> candidateRtcBackends =
            new java.util.LinkedHashMap<>();
        private final java.util.Map<String, RouteCandidateDiagnostic> candidateDiagnostics =
            new java.util.LinkedHashMap<>();
        private final java.util.Set<String> drainingPendingFrames =
            new java.util.HashSet<>();
        private volatile boolean congestionDraining;
        private volatile boolean sendStalled;
        private volatile long sendStalledBufferedBytes = -1L;
        private final java.util.ArrayDeque<DeferredSend> retryDeferredFrames =
            new java.util.ArrayDeque<>();
        private final java.util.Map<String, Long> channelLifecycleEpochs =
            new java.util.concurrent.ConcurrentHashMap<>();
        final Map<String, ChannelIntent> desiredChannels =
            java.util.Collections.synchronizedMap(new LinkedHashMap<>());

        /** Per-channel pending frames waiting for transport to become ready. */
        private final java.util.Map<String, java.util.ArrayDeque<org.json.JSONObject>> pendingFrames =
            new java.util.LinkedHashMap<>();
        /** Per-channel dropped-frame counters (overflow / typed rejection). */
        private final java.util.Map<String, Long> droppedFrames = new java.util.LinkedHashMap<>();

        private enum SendGate {
            HANDSHAKE,
            MUX_READY
        }

        TargetRuntime(AndroidConnectionServiceTarget target, AndroidConnectionServiceRoutePolicy routePolicy) {
            this.target = target;
            this.routePolicy = routePolicy == null ? AndroidConnectionServiceRoutePolicy.auto() : routePolicy;
        }

        void startOrContinue() {
            if (stopped) {
                return;
            }
            if (stateMachine != null && isConnectedState(stateMachine.readSnapshot().state)) {
                return;
            }
            if (stateMachine != null && stateMachine.readSnapshot().state
                == AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT) {
                scheduleBackoff();
                return;
            }
            startAttempt();
        }

        void probeOnBindOrResume() {
            // Binding is an observer operation during active handshakes and open
            // connections. Only wake a target that is parked offline in backoff
            // with no active retry timer.
            if (stopped || stateMachine == null) {
                return;
            }
            AndroidConnectionServiceSnapshot snapshot = stateMachine.readSnapshot();
            publishSnapshot(snapshot);
            if (snapshot.state == AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT
                && !backoffPending) {
                fireImmediateReconnectFromBackoff();
            }
        }

        private void cancelAttemptWatchdog() {
            Runnable task = attemptWatchdogTask;
            if (task != null) {
                attemptWatchdogTask = null;
                if (workerHandler != null) {
                    workerHandler.removeCallbacks(task);
                }
            }
        }

        private void scheduleAttemptWatchdog(String expectedGeneration) {
            cancelAttemptWatchdog();
            if (workerHandler == null || expectedGeneration == null) {
                return;
            }
            final java.util.concurrent.atomic.AtomicReference<Runnable> taskRef =
                new java.util.concurrent.atomic.AtomicReference<>();
            Runnable watchdog = () -> {
                if (attemptWatchdogTask != taskRef.get()) {
                    return;
                }
                attemptWatchdogTask = null;
                if (stopped || !expectedGeneration.equals(generation) || !isConnectingState()) {
                    return;
                }
                transportFailure(
                    "attempt-watchdog-timeout",
                    "connection attempt exceeded watchdog budget",
                    null,
                    false);
            };
            taskRef.set(watchdog);
            attemptWatchdogTask = watchdog;
            workerHandler.postDelayed(watchdog, ATTEMPT_WATCHDOG_TIMEOUT_MS);
        }

        private void cancelForegroundResumeProbeTimeout() {
            Runnable task = foregroundResumeProbeTimeoutTask;
            if (task != null) {
                foregroundResumeProbeTimeoutTask = null;
                if (workerHandler != null) {
                    workerHandler.removeCallbacks(task);
                }
            }
        }

        private void cancelNetworkTransitionProbeTimeout() {
            Runnable task = networkTransitionProbeTimeoutTask;
            if (task != null) {
                networkTransitionProbeTimeoutTask = null;
                networkTransitionProbeReason = null;
                if (workerHandler != null) {
                    workerHandler.removeCallbacks(task);
                }
            }
        }

        private void completeNetworkTransitionProbeIfActive(long activityAt) {
            if (networkTransitionProbeTimeoutTask == null) {
                return;
            }
            cancelNetworkTransitionProbeTimeout();
            final String expectedGeneration = generation;
            if (stopped || expectedGeneration == null) {
                return;
            }
            if (committedCandidate != null && committedCandidate.candidate != null) {
                routeProfileStore.recordSuccess(
                    target.targetKey,
                    committedCandidate.path,
                    committedCandidate.endpoint,
                    lastMuxRttMs,
                    networkEpoch,
                    activityAt,
                    activeNetworkFingerprint);
            }
            if (workerHandler != null && isMuxReady()) {
                workerHandler.post(() -> runStandbyRouteProbeOnce(expectedGeneration));
            }
        }

        boolean handleNetworkTopologyChange(String reason) {
            if (stopped) {
                return false;
            }
            AndroidConnectionServiceSnapshot.State state = stateMachine == null
                ? null : stateMachine.readSnapshot().state;
            boolean hasTransport = socket != null || rtcBackend != null;
            boolean hasGeneration = generation != null;
            String activePath = committedCandidate == null ? null : committedCandidate.path;
            AndroidRouteDecisionEngine.NetworkTransitionAction action =
                AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                    reason, state, hasTransport, hasGeneration, activePath);
            if (action == AndroidRouteDecisionEngine.NetworkTransitionAction.SOFT_PROBE_KEEP_ALIVE) {
                probeOnNetworkTransition(reason);
                return true;
            }
            retireForNetworkChange(reason);
            return false;
        }

        void probeOnNetworkTransition(String reason) {
            cancelForegroundResumeProbeTimeout();
            cancelNetworkTransitionProbeTimeout();
            final String expectedGeneration = generation;
            final String probeReason = reason == null ? "vpn-overlay-change" : reason;
            if (stopped || expectedGeneration == null || (socket == null && rtcBackend == null)) {
                retireForNetworkChange(probeReason);
                return;
            }
            final java.util.concurrent.atomic.AtomicReference<Runnable> taskRef =
                new java.util.concurrent.atomic.AtomicReference<>();
            Runnable timeoutTask = () -> {
                if (networkTransitionProbeTimeoutTask != taskRef.get()) {
                    return;
                }
                networkTransitionProbeTimeoutTask = null;
                networkTransitionProbeReason = null;
                if (stopped || !expectedGeneration.equals(generation)
                    || (socket == null && rtcBackend == null)) {
                    return;
                }
                retireForNetworkChange(probeReason);
            };
            taskRef.set(timeoutTask);
            networkTransitionProbeTimeoutTask = timeoutTask;
            networkTransitionProbeReason = probeReason;
            if (workerHandler != null) {
                workerHandler.postDelayed(timeoutTask, VPN_SOFT_PROBE_TIMEOUT_MS);
            }
            acquireWakeLock(HEARTBEAT_WAKELOCK_LEASE_MS);
            long probeSentAt = System.currentTimeMillis();
            lastPingAt = probeSentAt;
            try {
                send(muxFrame("mux-ping", new JSONObject().put("sentAt", probeSentAt)));
            } catch (JSONException error) {
                cancelNetworkTransitionProbeTimeout();
                retireForNetworkChange(probeReason);
            }
        }

        void probeOnForegroundResume() {
            if (stopped || stateMachine == null) {
                return;
            }
            AndroidConnectionServiceSnapshot snapshot = stateMachine.readSnapshot();
            publishSnapshot(snapshot);
            long now = System.currentTimeMillis();
            boolean silenceExceeded = (now - lastActivityAt) >= FOREGROUND_RESUME_SILENCE_MS;
            boolean probePending = foregroundResumeProbeTimeoutTask != null
                || networkTransitionProbeTimeoutTask != null;
            boolean connectingStale = attemptStartedAt > 0L
                && (now - attemptStartedAt) >= STALE_CONNECTING_AGE_MS;
            AndroidRouteDecisionEngine.ForegroundResumeAction action =
                AndroidRouteDecisionEngine.decideForegroundResumeAction(
                    snapshot.state, backoffPending, silenceExceeded, probePending, connectingStale);
            if (action == AndroidRouteDecisionEngine.ForegroundResumeAction.WAKE_BACKOFF_RECONNECT) {
                fireImmediateReconnectFromBackoff();
                return;
            }
            if (action == AndroidRouteDecisionEngine.ForegroundResumeAction.RETIRE_STALE_CONNECTING) {
                recoverTarget("foreground-stale-connecting", true);
                return;
            }
            if (action != AndroidRouteDecisionEngine.ForegroundResumeAction.SEND_FAST_LIVENESS_PROBE) {
                return;
            }
            sendFastLivenessProbe(
                "foreground-resume-probe-timeout",
                "foreground resume mux probe timed out",
                now);
        }

        void recoverTarget(String reason, boolean forceReset) {
            if (stopped) {
                return;
            }
            ensureStateMachine();
            AndroidConnectionServiceSnapshot snapshot = stateMachine.readSnapshot();
            long now = System.currentTimeMillis();
            boolean connectingStale = attemptStartedAt > 0L
                && (now - attemptStartedAt) >= STALE_CONNECTING_AGE_MS;
            boolean probePending = foregroundResumeProbeTimeoutTask != null
                || networkTransitionProbeTimeoutTask != null;
            AndroidRouteDecisionEngine.TargetRecoveryAction action =
                AndroidRouteDecisionEngine.decideTargetRecoveryAction(
                    snapshot.state, backoffPending, forceReset, connectingStale, probePending);
            String safeReason = (reason == null || reason.trim().isEmpty()) ? "ui-recover" : reason.trim();
            if (action == AndroidRouteDecisionEngine.TargetRecoveryAction.FORCE_ROTATE_NOW) {
                if (committedCandidate != null && committedCandidate.candidate != null
                    && committedCandidate.candidate.path != null) {
                    routeProfileStore.recordFailure(
                        target.targetKey, committedCandidate.candidate.path, networkEpoch, now);
                }
                if (httpClient != null) {
                    httpClient.connectionPool().evictAll();
                }
                closeCurrent(safeReason);
                resetAttemptState();
                startAttempt();
                return;
            }
            if (action == AndroidRouteDecisionEngine.TargetRecoveryAction.WAKE_BACKOFF_RECONNECT) {
                if (httpClient != null) {
                    httpClient.connectionPool().evictAll();
                }
                fireImmediateReconnectFromBackoff();
                return;
            }
            if (action == AndroidRouteDecisionEngine.TargetRecoveryAction.START_OR_CONTINUE) {
                startAttempt();
                return;
            }
            if (action == AndroidRouteDecisionEngine.TargetRecoveryAction.SEND_FAST_LIVENESS_PROBE) {
                sendFastLivenessProbe(
                    "recover-probe-timeout",
                    "explicit target recovery mux probe timed out",
                    now);
            }
        }

        private void sendFastLivenessProbe(String failureCode, String failureMessage, long probeSentAt) {
            final String expectedGeneration = generation;
            if (expectedGeneration == null || (socket == null && rtcBackend == null)) {
                return;
            }
            final java.util.concurrent.atomic.AtomicReference<Runnable> taskRef =
                new java.util.concurrent.atomic.AtomicReference<>();
            Runnable timeoutTask = () -> {
                if (foregroundResumeProbeTimeoutTask != taskRef.get()) {
                    return;
                }
                foregroundResumeProbeTimeoutTask = null;
                if (stopped || !expectedGeneration.equals(generation)
                    || (socket == null && rtcBackend == null)
                    || lastActivityAt >= probeSentAt) {
                    return;
                }
                transportFailure(failureCode, failureMessage, null, true);
            };
            taskRef.set(timeoutTask);
            foregroundResumeProbeTimeoutTask = timeoutTask;
            if (workerHandler != null) {
                workerHandler.postDelayed(timeoutTask, FOREGROUND_RESUME_PROBE_TIMEOUT_MS);
            }
            acquireWakeLock(HEARTBEAT_WAKELOCK_LEASE_MS);
            lastPingAt = probeSentAt;
            try {
                send(muxFrame("mux-ping", new JSONObject().put("sentAt", probeSentAt)));
            } catch (JSONException error) {
                cancelForegroundResumeProbeTimeout();
                transportFailure("mux-ping", String.valueOf(error.getMessage()), null, true);
            }
        }

        void setRoutePolicy(AndroidConnectionServiceRoutePolicy policy) {
            routePolicy = policy;
            if (stopped) {
                return;
            }
            closeCurrent("route-policy");
            resetAttemptState();
            startAttempt();
        }

        void startAttempt() {
            if (stopped) {
                return;
            }
            ensureStateMachine();
            String nextGeneration = "gen-" + UUID.randomUUID();
            if (!stateMachine.dispatch(AndroidConnectionServiceEvent.transportOpening(nextGeneration),
                System.currentTimeMillis())) {
                return;
            }
            generation = nextGeneration;
            transportNetworkGeneration = networkGeneration;
            networkEpoch = networkGeneration;
            routeDiagnostics = new ArrayList<>();
            committedCandidate = null;
            activeMuxReadyCandidate = null;
            activeRtcCandidate = null;
            activeDirectTier = -1;
            fastPathTier = -1;
            relayStartedThisAttempt = false;
            clearRetryPending();
            sendStalled = false;
            sendStalledBufferedBytes = -1L;
            congestionDraining = false;
            heartbeatMisses = 0;
            attemptStartedAt = System.currentTimeMillis();
            lastActivityAt = attemptStartedAt;
            lastPingAt = 0L;
            scheduleAttemptWatchdog(nextGeneration);
            openCandidate();
        }

        private void ensureStateMachine() {
            if (stateMachine != null) {
                return;
            }
            stateMachine = new AndroidConnectionStateMachine(snapshot -> publishSnapshot(snapshot));
            stateMachine.dispatch(AndroidConnectionServiceEvent.bindTarget(target),
                System.currentTimeMillis());
            stateMachine.dispatch(AndroidConnectionServiceEvent.setRoutePolicy(routePolicy),
                System.currentTimeMillis());
        }

        private void openCandidate() {
            if (stopped || generation == null) {
                return;
            }
            List<RouteCandidate> candidates = buildCandidates();
            if (candidates.isEmpty()) {
                transportFailure("no-route-candidates", "no usable route candidate");
                return;
            }
            if (routePolicy.mode == AndroidConnectionServiceRoutePolicy.Mode.MANUAL) {
                activeDirectTier = -1;
                for (RouteCandidate candidate : candidates) {
                    runCandidate(candidate, candidateTimeouts, candidateSockets, candidateDiagnostics);
                }
                return;
            }
            // Parallel-probe fast direct WebSocket routes (lan, tailscale, ipv6, ipv4) AND
            // launch WebRTC NAT hole-punching (rtc-direct) immediately in parallel so a
            // blackholed Tailscale IP never stalls connectivity and WebRTC direct punching
            // is preferred. Only fast-path rtc-relay immediately if rtc-direct already failed
            // within the same network epoch and rtc-relay was the last successful path.
            boolean launchedAnyDirect = false;
            boolean launchedRtcDirect = false;
            long nowMs = System.currentTimeMillis();
            String currentFingerprint = activeNetworkFingerprint;
            boolean fastPathRelay = AndroidRouteDecisionEngine.shouldFastPathRelay(
                routeProfileStore, target.targetKey, networkEpoch, nowMs, currentFingerprint);
            AndroidRouteProfileStore.RouteProfile recalledProfile =
                routeProfileStore.readProfile(target.targetKey, currentFingerprint);
            int recalledTier = (recalledProfile != null && !fastPathRelay)
                ? directTierIndex(recalledProfile.lastGoodPath) : -1;
            if (recalledTier >= 0
                && launchDirectTier(recalledTier, candidateTimeouts, candidateSockets, candidateDiagnostics)) {
                launchedAnyDirect = true;
                if ("rtc-direct".equals(DIRECT_TIER_ORDER[recalledTier])) {
                    launchedRtcDirect = true;
                    fastPathTier = recalledTier;
                }
            }

            for (int i = 0; i < DIRECT_TIER_ORDER.length; i += 1) {
                if (i == recalledTier) {
                    continue;
                }
                if ("rtc-direct".equals(DIRECT_TIER_ORDER[i])) {
                    if (fastPathRelay) {
                        continue;
                    }
                    if (launchDirectTier(i, candidateTimeouts, candidateSockets, candidateDiagnostics)) {
                        launchedAnyDirect = true;
                        launchedRtcDirect = true;
                        fastPathTier = i;
                    }
                    continue;
                }
                if (launchDirectTier(i, candidateTimeouts, candidateSockets, candidateDiagnostics)) {
                    launchedAnyDirect = true;
                }
            }
            activeDirectTier = DIRECT_TIER_ORDER.length;
            boolean launchedFastPath = launchedRtcDirect;
            if (fastPathRelay) {
                maybeStartRelay(candidateTimeouts, candidateSockets, candidateDiagnostics);
                launchedFastPath = true;
            }
            if (launchedAnyDirect || launchedFastPath) {
                if (routePolicy.mode == AndroidConnectionServiceRoutePolicy.Mode.AUTO
                    && !relayStartedThisAttempt) {
                    // Parallel fast-ping + Relay negotiation: launch ws-relay immediately
                    // alongside direct probes instead of blind-waiting on stale LAN/Tailscale IPs.
                    // Also ALWAYS schedule rtc-relay (TURN) after DIRECT_FIRST_WINDOW_MS even when
                    // rtc-direct was launched so unreachable Tailscale / symmetric NAT never stalls.
                    RouteCandidate wsRelayCandidate = buildWsRelayCandidate();
                    if (wsRelayCandidate != null) {
                        runCandidate(wsRelayCandidate, candidateTimeouts, candidateSockets, candidateDiagnostics);
                    }
                    final String expectedGen = generation;
                    workerHandler.postDelayed(() -> {
                        if (!stopped && expectedGen != null && expectedGen.equals(generation)
                            && committedCandidate == null && !relayStartedThisAttempt) {
                            maybeStartRelay(candidateTimeouts, candidateSockets, candidateDiagnostics);
                        }
                    }, DIRECT_FIRST_WINDOW_MS);
                }
                    return;
            }
            maybeStartRelay(candidateTimeouts, candidateSockets, candidateDiagnostics);
        }

        private boolean launchDirectTier(int tier,
                                         Map<String, Runnable> candidateTimeouts,
                                         Map<String, WebSocket> candidateSockets,
                                         Map<String, RouteCandidateDiagnostic> candidateDiagnostics) {
            if (tier < 0 || tier >= DIRECT_TIER_ORDER.length) {
                return false;
            }
            List<RouteCandidate> candidates = buildCandidates();
            boolean launched = false;
            for (RouteCandidate candidate : candidates) {
                if (!DIRECT_TIER_ORDER[tier].equals(candidate.path)) {
                    continue;
                }
                runCandidate(candidate, candidateTimeouts, candidateSockets, candidateDiagnostics);
                launched = true;
            }
            return launched;
        }

        private void advanceDirectTier(Map<String, Runnable> candidateTimeouts,
                                       Map<String, WebSocket> candidateSockets,
                                       Map<String, RouteCandidateDiagnostic> candidateDiagnostics) {
            if (stopped || generation == null || committedCandidate != null) {
                return;
            }
            for (int tier = activeDirectTier + 1; tier < DIRECT_TIER_ORDER.length; tier += 1) {
                if (tier == fastPathTier) {
                    continue;
                }
                activeDirectTier = tier;
                if (launchDirectTier(tier, candidateTimeouts, candidateSockets, candidateDiagnostics)) {
                    return;
                }
            }
            activeDirectTier = DIRECT_TIER_ORDER.length;
            maybeStartRelay(candidateTimeouts, candidateSockets, candidateDiagnostics);
        }

        private void runCandidate(RouteCandidate candidate, Map<String, Runnable> candidateTimeouts,
                                  Map<String, WebSocket> candidateSockets,
                                  Map<String, RouteCandidateDiagnostic> candidateDiagnostics) {
            if (stopped || generation == null || committedCandidate != null) return;
            RouteCandidateDiagnostic diagnostic = new RouteCandidateDiagnostic(candidate);
            ensureRouteDiagnostics().add(diagnostic);
            candidateDiagnostics.put(diagnostic.candidateId, diagnostic);
            injectRouteDiagnostics();
            scheduleCandidateTimeout(candidate, diagnostic, candidateTimeouts);
            if (candidate.rtc) {
                openRtcCandidate(candidate, diagnostic);
                return;
            }
            Request request = new Request.Builder().url(candidate.url).build();
            try {
                WebSocket candidateSocket = httpClient.newWebSocket(request, this);
                candidateSockets.put(diagnostic.candidateId, candidateSocket);
                Log.i(TAG, "opening " + candidate.path + " for " + target.targetKey);
            } catch (RuntimeException error) {
                candidateFailure("websocket-open-rejected", String.valueOf(error.getMessage()),
                    diagnostic, candidateTimeouts, candidateSockets, candidateDiagnostics);
            }
        }

        private boolean isRelayCandidate(RouteCandidate candidate) {
            return candidate != null
                && ("rtc-relay".equals(candidate.path) || "ws-relay".equals(candidate.path));
        }

        private void maybeStartRelay(Map<String, Runnable> candidateTimeouts,
                                     Map<String, WebSocket> candidateSockets,
                                     Map<String, RouteCandidateDiagnostic> candidateDiagnostics) {
            if (stopped || generation == null || committedCandidate != null) return;
            if (routePolicy.mode == AndroidConnectionServiceRoutePolicy.Mode.MANUAL) {
                transportFailure("route-exhausted", "manual route candidate exhausted");
                return;
            }
            if (relayStartedThisAttempt) {
                if (!candidateDiagnostics.isEmpty() || rtcBackend != null
                    || !candidateRtcBackends.isEmpty() || !candidateSockets.isEmpty()) {
                    return;
                }
                transportFailure("route-exhausted", "all route candidates exhausted");
                return;
            }
            RouteCandidate relayCandidate = null;
            for (RouteCandidate candidate : buildCandidates()) {
                if (isRelayCandidate(candidate)) {
                    relayCandidate = candidate;
                    break;
                }
            }
            if (relayCandidate == null) {
                List<RouteCandidate> relayOnly = new ArrayList<>();
                addRtcCandidate(relayOnly, AndroidConnectionServiceRoutePolicy.Path.RTC_RELAY);
                if (!relayOnly.isEmpty()) {
                    relayCandidate = relayOnly.get(0);
                }
            }
            boolean wsRelayAlreadyRunning = false;
            for (RouteCandidateDiagnostic d : candidateDiagnostics.values()) {
                if (d != null && "ws-relay".equals(d.path)) {
                    wsRelayAlreadyRunning = true;
                    break;
                }
            }
            RouteCandidate wsRelayCandidate = wsRelayAlreadyRunning ? null : buildWsRelayCandidate();
            if (relayCandidate == null && wsRelayCandidate == null && !wsRelayAlreadyRunning) {
                transportFailure("no-route-candidates", "direct route tier exhausted without usable candidate");
                return;
            }
            relayStartedThisAttempt = true;
            if (wsRelayCandidate != null) {
                runCandidate(wsRelayCandidate, candidateTimeouts, candidateSockets, candidateDiagnostics);
            }
            if (relayCandidate != null) {
                runCandidate(relayCandidate, candidateTimeouts, candidateSockets, candidateDiagnostics);
            }
        }

        private void commitCandidate(RouteCandidateDiagnostic diagnostic, RouteCandidate candidate) {
            if (diagnostic == null || committedCandidate != null) return;
            committedCandidate = diagnostic;
            long nowMs = System.currentTimeMillis();
            routeProfileStore.recordSuccess(
                target.targetKey, candidate.path, endpointFor(candidate), lastMuxRttMs,
                networkEpoch, nowMs, activeNetworkFingerprint);
            diagnostic.selected = true;
            diagnostic.succeed(nowMs);
            String existingIcePair = candidate.rtc && stateMachine != null
                ? stateMachine.readSnapshot().selectedIcePairJson : null;
            stateMachine.dispatch(AndroidConnectionServiceEvent.transportResolved(
                generation,
                candidate.path,
                resolvedRelayTransportFor(candidate),
                endpointFor(candidate),
                existingIcePair), System.currentTimeMillis());
            injectRouteDiagnostics();
        }

        private void handleRtcOpen(RouteCandidateDiagnostic diagnostic, RouteCandidate candidate) {
            activeRtcCandidate = diagnostic;
            publishTransportFlow(rtcBackend != null ? rtcBackend.bufferedAmount() : 0L,
                System.currentTimeMillis());
            sendMuxHello();
        }

        private void candidateFailure(String code, String message, RouteCandidateDiagnostic diagnostic,
                                      Map<String, Runnable> candidateTimeouts,
                                      Map<String, WebSocket> candidateSockets,
                                      Map<String, RouteCandidateDiagnostic> candidateDiagnostics) {
            if (stopped || generation == null || diagnostic == null) return;
            if (committedCandidate != null && !committedCandidate.candidateId.equals(diagnostic.candidateId)) return;
            if (activeMuxReadyCandidate != null
                && activeMuxReadyCandidate.candidateId.equals(diagnostic.candidateId)) {
                transportFailure("active-route-" + code, message);
                return;
            }
            diagnostic.fail(code, message, System.currentTimeMillis());
            if (diagnostic.candidate != null && diagnostic.candidate.path != null) {
                routeProfileStore.recordFailure(
                    target.targetKey, diagnostic.candidate.path, networkEpoch, System.currentTimeMillis());
            }
            if (activeRtcCandidate != null
                && activeRtcCandidate.candidateId.equals(diagnostic.candidateId)) {
                activeRtcCandidate = null;
            }
            if (diagnostic.candidate != null && diagnostic.candidate.rtc) {
                AndroidRtcTransportBackend failedRtc = candidateRtcBackends.remove(diagnostic.candidateId);
                if (failedRtc != null && failedRtc != rtcBackend) {
                    failedRtc.closeQuietly("rtc candidate failed");
                }
                if (committedCandidate != null
                    && committedCandidate.candidateId.equals(diagnostic.candidateId)) {
                    closeRtcQuietly();
                } else if (rtcBackend != null && activeRtcCandidate == null
                    && candidateRtcBackends.isEmpty()) {
                    // Only clear committed rtcBackend if no other RTC candidate owns it.
                    if (committedCandidate == null) {
                        closeRtcQuietly();
                    }
                }
            }
            Runnable timeout = candidateTimeouts.remove(diagnostic.candidateId);
            if (timeout != null) workerHandler.removeCallbacks(timeout);
            WebSocket candidateSocket = candidateSockets.remove(diagnostic.candidateId);
            closeQuietly(candidateSocket);
            candidateDiagnostics.remove(diagnostic.candidateId);
            if (deferredCommitCandidate != null
                && deferredCommitCandidate.candidateId.equals(diagnostic.candidateId)) {
                cancelDeferredCommit(false, "deferred-candidate-failed");
            }
            injectRouteDiagnostics();
            if (committedCandidate != null) {
                return;
            }
            if (deferredCommitCandidate != null) {
                int deferredRank = AndroidRouteDecisionEngine.routeBandwidthRank(
                    deferredCommitCandidate.path);
                if (highestInFlightWebRtcRank(deferredCommitCandidate.candidateId) <= deferredRank) {
                    promoteDeferredCommit();
                    return;
                }
            }
            if (routePolicy.mode == AndroidConnectionServiceRoutePolicy.Mode.MANUAL) {
                transportFailure("route-exhausted", "manual route candidate failed");
                return;
            }
            if (isRelayCandidate(diagnostic.candidate)) {
                if (!candidateDiagnostics.isEmpty() || !candidateSockets.isEmpty()
                    || !candidateRtcBackends.isEmpty()) {
                    return;
                }
                transportFailure("route-exhausted", "relay candidate failed after all direct tiers");
                return;
            }
            int diagnosticTier = directTierIndex(diagnostic.path);
            if (diagnosticTier >= 0 && diagnosticTier != activeDirectTier) {
                if (activeDirectTier >= DIRECT_TIER_ORDER.length
                    && (("rtc-direct".equals(diagnostic.path) && !relayStartedThisAttempt)
                        || (candidateDiagnostics.isEmpty()
                            && candidateSockets.isEmpty()
                            && candidateRtcBackends.isEmpty()
                            && rtcBackend == null))) {
                    maybeStartRelay(candidateTimeouts, candidateSockets, candidateDiagnostics);
                }
                // A later tier must not be reached until the active tier drains.
                return;
            }
            advanceDirectTier(candidateTimeouts, candidateSockets, candidateDiagnostics);
        }

        private int directTierIndex(String path) {
            if (path == null) {
                return -1;
            }
            for (int tier = 0; tier < DIRECT_TIER_ORDER.length; tier += 1) {
                if (DIRECT_TIER_ORDER[tier].equals(path)) {
                    return tier;
                }
            }
            return -1;
        }

        private void closeUncommittedCandidates(String reason, String committedCandidateId) {
            // Attempt-local timeout/socket maps are passed by the racing open
            // callback. Clearing them here is the resource release step for the
            // uncommitted probes that lost the race.
            if (committedCandidateId != null) {
                if (deferredCommitCandidate != null
                    && !deferredCommitCandidate.candidateId.equals(committedCandidateId)) {
                    cancelDeferredCommit(true, reason);
                }
                java.util.List<String> loserIds = new ArrayList<>();
                for (String id : candidateDiagnostics.keySet()) {
                    if (id.equals(committedCandidateId)) continue;
                    loserIds.add(id);
                }
                for (String id : loserIds) {
                    RouteCandidateDiagnostic loser = candidateDiagnostics.get(id);
                    if (loser != null) {
                        loser.fail("route-lost-race", "lost to committed candidate", System.currentTimeMillis());
                    }
                    closeQuietly(candidateSockets.remove(id));
                    AndroidRtcTransportBackend loserRtc = candidateRtcBackends.remove(id);
                    if (loserRtc != null && loserRtc != rtcBackend) {
                        loserRtc.closeQuietly("route-lost-race");
                    }
                    Runnable timeout = candidateTimeouts.remove(id);
                    if (timeout != null) workerHandler.removeCallbacks(timeout);
                    candidateDiagnostics.remove(id);
                }
            } else {
                cancelDeferredCommit(true, reason);
                for (WebSocket candidateSocket : candidateSockets.values()) closeQuietly(candidateSocket);
                for (AndroidRtcTransportBackend pendingRtc : candidateRtcBackends.values()) {
                    if (pendingRtc != null && pendingRtc != rtcBackend) {
                        pendingRtc.closeQuietly(reason);
                    }
                }
                for (Runnable timeout : candidateTimeouts.values()) workerHandler.removeCallbacks(timeout);
                candidateSockets.clear();
                candidateRtcBackends.clear();
                candidateTimeouts.clear();
                candidateDiagnostics.clear();
            }
        }
        private RouteCandidateDiagnostic diagnosticForSocket(WebSocket webSocket) {
            if (webSocket == null) return null;
            for (Map.Entry<String, WebSocket> entry : candidateSockets.entrySet()) {
                if (entry.getValue() == webSocket) {
                    return candidateDiagnostics.get(entry.getKey());
                }
            }
            return null;
        }

        private void scheduleCandidateTimeout(RouteCandidate candidate, RouteCandidateDiagnostic diagnostic,
                                             Map<String, Runnable> candidateTimeouts) {
            final String timeoutGeneration = generation;
            final long timeoutNetworkEpoch = networkEpoch;
            final RouteCandidateDiagnostic timeoutDiagnostic = diagnostic;
            Runnable timeout = () -> {
                if (stopped || generation == null || !generation.equals(timeoutGeneration)
                    || transportNetworkGeneration != timeoutNetworkEpoch
                    || !isConnectingState()) {
                    return;
                }
                candidateFailure("candidate-timeout", candidate.path + " candidate timeout",
                    timeoutDiagnostic, candidateTimeouts, candidateSockets, candidateDiagnostics);
            };
            candidateTimeouts.put(timeoutDiagnostic.candidateId, timeout);
            long delayMs = candidateTimeoutMs(candidate);
            if (routePolicy.mode == AndroidConnectionServiceRoutePolicy.Mode.AUTO
                && !isRelayCandidate(candidate)
                && routeProfileStore.hasRecentFailure(
                    target.targetKey, candidate.path, networkEpoch, System.currentTimeMillis())) {
                // Shorter timeout for recently-failed direct paths within the same network epoch
                // (decays automatically or on network change, preventing permanent Relay lock-in),
                // but keep LAN >= 1200ms so WiFi power-save wakeup spikes still succeed.
                long minRetryTimeoutMs = "lan".equals(candidate.path) ? 1_200L : 500L;
                delayMs = Math.min(delayMs, minRetryTimeoutMs);
            }
            workerHandler.postDelayed(timeout, delayMs);
        }

        private long candidateTimeoutMs(RouteCandidate candidate) {
            if (!candidate.rtc) {
                return WS_CANDIDATE_TIMEOUT_TABLE.getOrDefault(candidate.path, 1_200L);
            }
            return "rtc-relay".equals(candidate.path)
                ? RTC_RELAY_CANDIDATE_TIMEOUT_MS
                : RTC_DIRECT_CANDIDATE_TIMEOUT_MS;
        }

        private void openRtcCandidate(RouteCandidate candidate, RouteCandidateDiagnostic diagnostic) {
            final AndroidRtcTransportBackend[] holder = new AndroidRtcTransportBackend[1];
            final boolean[] openingSynchronously = {true};
            AndroidRtcTransportBackend backend = new AndroidRtcTransportBackend(
                AndroidConnectionService.this,
                httpClient,
                candidate.signalUrl,
                candidate.iceServers,
                candidate.iceTransportPolicy,
                !"rtc-relay".equals(candidate.path),
                new AndroidRtcTransportBackend.Listener() {
                    private AndroidRtcTransportBackend self() {
                        return holder[0];
                    }

                    private boolean isOwnedRtc() {
                        AndroidRtcTransportBackend me = self();
                        return me != null && (rtcBackend == me || candidateRtcBackends.get(diagnostic.candidateId) == me);
                    }

                    private boolean isLiveRtcEpoch(boolean requireActiveBackend) {
                        return !stopped && generation != null && transportNetworkGeneration == networkEpoch
                            && (requireActiveBackend ? rtcBackend == self() : isOwnedRtc());
                    }

                    private void dispatchRtcCallback(boolean syncEligible, Runnable work) {
                        if (syncEligible && openingSynchronously[0]) work.run();
                        else workerHandler.post(work);
                    }

                    private void failUncommittedOrActiveRtc(String code, String msg) {
                        if (committedCandidate == null || !committedCandidate.candidateId.equals(diagnostic.candidateId)) {
                            if (rtcBackend == self()) rtcBackend = null;
                            candidateFailure(code, msg, diagnostic, candidateTimeouts, candidateSockets, candidateDiagnostics);
                        } else {
                            transportFailure(code, msg);
                        }
                    }

                    @Override
                    public void onRtcOpen() {
                        workerHandler.post(() -> {
                            if (!isLiveRtcEpoch(false)) return;
                            if (committedCandidate != null || (rtcBackend != null && rtcBackend != self())) {
                                AndroidRtcTransportBackend loser = candidateRtcBackends.remove(diagnostic.candidateId);
                                if (loser != null) loser.closeQuietly("rtc lost race");
                                return;
                            }
                            rtcBackend = self();
                            candidateRtcBackends.remove(diagnostic.candidateId);
                            handleRtcOpen(diagnostic, candidate);
                        });
                    }

                    @Override
                    public void onRtcFlowChanged(long bufferedBytes) {
                        workerHandler.post(() -> {
                            if (isLiveRtcEpoch(true)) handleRtcFlowChanged(bufferedBytes, System.currentTimeMillis());
                        });
                    }

                    @Override
                    public void onRtcText(String text) {
                        workerHandler.post(() -> {
                            if (!isLiveRtcEpoch(true)) return;
                            try {
                                handleServerText(text, null);
                            } catch (JSONException | IllegalArgumentException error) {
                                transportFailure("invalid-mux-frame", String.valueOf(error.getMessage()));
                            }
                        });
                    }

                    @Override
                    public void onRtcError(String message) {
                        dispatchRtcCallback(true, () -> {
                            if (isLiveRtcEpoch(false)) failUncommittedOrActiveRtc("rtc", message);
                        });
                    }

                    @Override
                    public void onRtcClosed(int code, String reason) {
                        dispatchRtcCallback(true, () -> {
                            if (!isLiveRtcEpoch(false)) return;
                            if (isAuthRtcClose(code, reason)) {
                                authFailure("auth-close-" + code, reason == null ? "rtc signaling auth closed" : reason);
                            } else {
                                failUncommittedOrActiveRtc("rtc-closed-" + code, reason == null ? "rtc closed" : reason);
                            }
                        });
                    }

                    @Override
                    public void onRtcSelectedIcePair(String json) {
                        workerHandler.post(() -> {
                            if (!isLiveRtcEpoch(true)) return;
                            stateMachine.dispatch(AndroidConnectionServiceEvent.transportResolved(
                                generation, candidate.path, resolvedRelayTransportFor(candidate),
                                endpointFor(candidate), json), System.currentTimeMillis());
                        });
                    }
                });
            holder[0] = backend;
            candidateRtcBackends.put(diagnostic.candidateId, backend);
            Log.i(TAG, "opening " + candidate.path + " rtc for " + target.targetKey);
            try {
                backend.open();
            } catch (RuntimeException error) {
                if (stopped || candidateRtcBackends.get(diagnostic.candidateId) != backend
                    || generation == null
                    || transportNetworkGeneration != networkEpoch) {
                    return;
                }
                candidateFailure("rtc-open-rejected", String.valueOf(error.getMessage()), diagnostic,
                    candidateTimeouts, candidateSockets, candidateDiagnostics);
            } finally {
                openingSynchronously[0] = false;
            }
        }

        private List<RouteCandidate> buildCandidates() {
            List<RouteCandidate> candidates = new ArrayList<>();
            Set<String> seenUrls = new HashSet<>();
            if (routePolicy.mode == AndroidConnectionServiceRoutePolicy.Mode.MANUAL) {
                if (routePolicy.path == AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT
                    || routePolicy.path == AndroidConnectionServiceRoutePolicy.Path.RTC_RELAY) {
                    addRtcCandidate(candidates, routePolicy.path);
                } else {
                    addCandidate(candidates, seenUrls, routePolicy.path);
                }
                return candidates;
            }
            if (AndroidRouteDecisionEngine.resolveSameSubnetLanHost(target, readLocalIpv4Subnets()) != null) {
                addCandidate(candidates, seenUrls, AndroidConnectionServiceRoutePolicy.Path.LAN);
            }
            addRtcCandidate(candidates, AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT);
            addCandidate(candidates, seenUrls, AndroidConnectionServiceRoutePolicy.Path.TAILSCALE);
            addCandidate(candidates, seenUrls, AndroidConnectionServiceRoutePolicy.Path.IPV6);
            addCandidate(candidates, seenUrls, AndroidConnectionServiceRoutePolicy.Path.IPV4);
            if (candidates.isEmpty()) {
                addRtcCandidate(candidates, AndroidConnectionServiceRoutePolicy.Path.RTC_RELAY);
            }
            return candidates;
        }

        private void addRtcCandidate(List<RouteCandidate> candidates,
                                     AndroidConnectionServiceRoutePolicy.Path path) {
            String rtcHostId = rtcHostId();
            if (!nonEmpty(target.signalUrl) || !nonEmpty(rtcHostId)) {
                return;
            }
            JSONArray servers = new JSONArray();
            String policy = "all";
            if (path == AndroidConnectionServiceRoutePolicy.Path.RTC_RELAY) {
                policy = "relay";
                try {
                    if (nonEmpty(target.turnUrl)) {
                        JSONObject server = new JSONObject();
                        server.put("urls", new JSONArray().put(target.turnUrl));
                        if (nonEmpty(target.turnUsername)) {
                            server.put("username", target.turnUsername);
                        }
                        if (nonEmpty(target.turnCredential)) {
                            server.put("credential", target.turnCredential);
                        }
                        servers.put(server);
                    } else {
                        return;
                    }
                } catch (JSONException error) {
                    Log.w(TAG, "invalid relay turn configuration", error);
                    return;
                }
            } else {
                try {
                    addDirectIceServers(servers);
                } catch (JSONException error) {
                    Log.w(TAG, "invalid default stun configuration", error);
                    return;
                }
            }
            String token = target.signalUrlFromRelay ? target.signalToken : target.authToken;
            String signal = buildSignalingUrl(rtcHostId, "-", token);
            candidates.add(new RouteCandidate(path.wireName(), signal, true, signal, servers, policy));
        }

        private String buildSignalingUrl(String rtcHostId, String deviceIdJoiner, String token) {
            String url = appendQuery(target.signalUrl, "hostId", rtcHostId);
            if (nonEmpty(target.relayDeviceId)) {
                url = appendQuery(url, "deviceId",
                    target.relayDeviceId + deviceIdJoiner + UUID.randomUUID().toString().substring(0, 8));
            }
            return nonEmpty(token) ? appendQuery(url, "token", token) : url;
        }

        private RouteCandidate buildWsRelayCandidate() {
            String rtcHostId = rtcHostId();
            if (!target.signalUrlFromRelay || !nonEmpty(target.signalUrl) || !nonEmpty(rtcHostId)) {
                return null;
            }
            return new RouteCandidate("ws-relay", buildSignalingUrl(rtcHostId, "-ws-", target.signalToken));
        }

        private String rtcHostId() {
            return nonEmpty(target.relayHostId) ? target.relayHostId : target.daemonHostId;
        }

        private boolean hasRelayFallbackCandidate() {
            return routePolicy.mode != AndroidConnectionServiceRoutePolicy.Mode.MANUAL
                && target.signalUrlFromRelay
                && nonEmpty(target.signalUrl)
                && nonEmpty(target.signalToken)
                && nonEmpty(rtcHostId());
        }

        private void addDirectIceServers(JSONArray servers) throws JSONException {
            if (nonEmpty(target.turnUrl)) {
                String stunUrl = target.turnUrl
                    .replaceFirst("(?i)^turns:", "stuns:")
                    .replaceFirst("(?i)^turn:", "stun:")
                    .replaceFirst("\\?.*$", "");
                if (!stunUrl.equals(target.turnUrl)
                    && (stunUrl.startsWith("stun:") || stunUrl.startsWith("stuns:"))) {
                    servers.put(new JSONObject().put("urls", new JSONArray().put(stunUrl)));
                }
            }
            for (String url : java.util.Arrays.asList(
                "stun:stun.chat.bilibili.com:3478",
                "stun:stun.hitv.com:3478")) {
                servers.put(new JSONObject().put("urls", new JSONArray().put(url)));
            }
        }

        private String appendQuery(String url, String key, String value) {
            try {
                URI uri = new URI(url);
                String query = uri.getRawQuery();
                String encoded = encodeQuery(value);
                String nextQuery = query == null || query.isEmpty()
                    ? key + "=" + encoded : query + "&" + key + "=" + encoded;
                return new URI(uri.getScheme(), uri.getUserInfo(), uri.getHost(), uri.getPort(),
                    uri.getPath(), nextQuery, uri.getFragment()).toString();
            } catch (URISyntaxException error) {
                Log.w(TAG, "invalid rtc signal url: " + error.getMessage());
                return url;
            }
        }

        private void addCandidate(List<RouteCandidate> candidates,
                                  Set<String> seenUrls,
                                  AndroidConnectionServiceRoutePolicy.Path path) {
            String host = AndroidRouteDecisionEngine.hostFor(
                target, routePolicy, path, readLocalIpv4Subnets());
            if (host == null || host.trim().isEmpty()) {
                return;
            }
            String url = buildWebSocketUrl(host, target.bridgePort, target.authToken);
            if (url != null && seenUrls.add(url)) {
                candidates.add(new RouteCandidate(path.wireName(), url));
            }
        }

        private List<int[]> readLocalIpv4Subnets() {
            long now = System.currentTimeMillis();
            if (cachedLocalIpv4Subnets != null
                && cachedLocalSubnetsEpoch == networkEpoch
                && (now - cachedLocalSubnetsAtMs) < 2000L) {
                return cachedLocalIpv4Subnets;
            }
            List<int[]> subnets = new ArrayList<>();
            try {
                java.util.Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
                while (interfaces != null && interfaces.hasMoreElements()) {
                    for (InterfaceAddress local : interfaces.nextElement().getInterfaceAddresses()) {
                        if (!(local.getAddress() instanceof Inet4Address)) continue;
                        short prefix = local.getNetworkPrefixLength();
                        if (prefix < 0 || prefix > 32) continue;
                        byte[] localBytes = local.getAddress().getAddress();
                        int mask = prefix == 0 ? 0 : (int) (0xffffffffL << (32 - prefix));
                        int localValue = ((localBytes[0] & 0xff) << 24) | ((localBytes[1] & 0xff) << 16)
                            | ((localBytes[2] & 0xff) << 8) | (localBytes[3] & 0xff);
                        subnets.add(new int[]{localValue & mask, mask});
                    }
                }
            } catch (Exception error) {
                Log.d(TAG, "Local IPv4 subnet enumeration failed", error);
            }
            cachedLocalIpv4Subnets = subnets;
            cachedLocalSubnetsEpoch = networkEpoch;
            cachedLocalSubnetsAtMs = now;
            return subnets;
        }

        private String buildWebSocketUrl(String host, int port, String authToken) {
            String scheme = host.toLowerCase(Locale.ROOT).startsWith("https://") ? "wss"
                : host.toLowerCase(Locale.ROOT).startsWith("http://") ? "ws" : "ws";
            String hostPart = host;
            if (!hostPart.contains("://")) {
                if (isLikelyIpv6(hostPart) && !hostPart.startsWith("[")) {
                    hostPart = "[" + hostPart + "]";
                }
                hostPart = String.format("%s://%s:%s", scheme, hostPart, port);
            }
            try {
                URI uri = new URI(hostPart);
                String query = uri.getRawQuery();
                String auth = authToken == null || authToken.trim().isEmpty() ? "" : authToken.trim();
                String separator = query == null || query.isEmpty() ? "" : "&";
                String encodedAuth = auth.isEmpty() ? "" : "token=" + encodeQuery(auth);
                String nextQuery = query == null ? "" : query;
                if (!encodedAuth.isEmpty()) {
                    nextQuery = nextQuery + separator + encodedAuth;
                }
                return new URI(uri.getScheme(), uri.getUserInfo(), uri.getHost(), uri.getPort(),
                    uri.getPath(), nextQuery, uri.getFragment()).toString();
            } catch (URISyntaxException error) {
                Log.w(TAG, "invalid websocket url for " + host + ": " + error.getMessage());
                return null;
            }
        }

        private String encodeQuery(String value) {
            StringBuilder out = new StringBuilder();
            for (byte b : value.getBytes(java.nio.charset.StandardCharsets.UTF_8)) {
                int c = b & 0xff;
                if (c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9'
                    || c == '-' || c == '_' || c == '.' || c == '~') {
                    out.append((char) c);
                } else {
                    out.append(String.format(Locale.ROOT, "%%%02X", c));
                }
            }
            return out.toString();
        }

    private RouteCandidateDiagnostic liveSocketDiagnostic(WebSocket webSocket) {
        if (stopped || generation == null || transportNetworkGeneration != networkEpoch) return null;
        return diagnosticForSocket(webSocket);
    }

    private void handleSocketAuthRejection(String authCode, String message, RouteCandidateDiagnostic diagnostic) {
        if (!nonEmpty(target.authToken) && hasRelayFallbackCandidate()) {
            candidateFailure("websocket-auth-required", message, diagnostic,
                candidateTimeouts, candidateSockets, candidateDiagnostics);
        } else {
            authFailure(authCode, message);
        }
    }

    @Override
    public void onOpen(WebSocket webSocket, Response response) {
        workerHandler.post(() -> {
            RouteCandidateDiagnostic diagnostic = liveSocketDiagnostic(webSocket);
            if (diagnostic == null) { closeQuietly(webSocket); return; }
            sendCandidateHello(webSocket, diagnostic.candidateId);
        });
    }

    @Override
    public void onMessage(WebSocket webSocket, String text) {
        workerHandler.post(() -> {
            RouteCandidateDiagnostic diag = liveSocketDiagnostic(webSocket);
            if (diag == null) return;
            try {
                handleServerText(text, webSocket);
            } catch (JSONException | IllegalArgumentException error) {
                if (committedCandidate == null || !committedCandidate.candidateId.equals(diag.candidateId)) {
                    candidateFailure("invalid-mux-frame", String.valueOf(error.getMessage()),
                        diag, candidateTimeouts, candidateSockets, candidateDiagnostics);
                } else {
                    transportFailure("invalid-mux-frame", String.valueOf(error.getMessage()));
                }
            }
        });
    }

    @Override
    public void onMessage(WebSocket webSocket, ByteString bytes) {
        workerHandler.post(() -> {
            if (liveSocketDiagnostic(webSocket) != null) {
                transportFailure("binary-server-frame-not-supported", "mux server frames must be JSON text");
            }
        });
    }

    @Override
    public void onFailure(WebSocket webSocket, Throwable throwable, @Nullable Response response) {
        final String message = throwable == null ? "websocket failure" : String.valueOf(throwable.getMessage());
        final int httpCode = response != null ? response.code() : 0;
        workerHandler.post(() -> {
            RouteCandidateDiagnostic diagnostic = liveSocketDiagnostic(webSocket);
            if (diagnostic == null) return;
            if (httpCode == 401 || httpCode == 403) {
                handleSocketAuthRejection("auth-http-" + httpCode, message, diagnostic);
                return;
            }
            candidateFailure("websocket", message, diagnostic, candidateTimeouts, candidateSockets, candidateDiagnostics);
        });
    }

    @Override
    public void onClosed(WebSocket webSocket, int code, String reason) {
        final String reasonText = reason == null ? "closed" : reason;
        workerHandler.post(() -> {
            RouteCandidateDiagnostic diagnostic = liveSocketDiagnostic(webSocket);
            if (diagnostic == null) return;
            if (isAuthRtcClose(code, reasonText)) {
                handleSocketAuthRejection("auth-close-" + code, reasonText, diagnostic);
                return;
            }
            candidateFailure("websocket-closed", reasonText, diagnostic, candidateTimeouts, candidateSockets, candidateDiagnostics);
        });
    }

        private JSONObject buildMuxHelloFrame() throws JSONException {
            return muxFrame("mux-hello", new JSONObject()
                .put("version", MUX_PROTOCOL_VERSION)
                .put("clientInstanceId", clientInstanceId));
        }

        private void sendMuxHello() {
            try {
                send(buildMuxHelloFrame(), SendGate.HANDSHAKE);
            } catch (JSONException error) {
                transportFailure("mux-hello", String.valueOf(error.getMessage()));
            }
        }

        private void sendCandidateHello(WebSocket webSocket, String candidateId) {
            try {
                if (!webSocket.send(buildMuxHelloFrame().toString())) {
                    candidateFailure("websocket-send", "mux-hello send returned false",
                        candidateDiagnostics.get(candidateId),
                        candidateTimeouts, candidateSockets, candidateDiagnostics);
                }
            } catch (JSONException error) {
                candidateFailure("mux-hello", String.valueOf(error.getMessage()),
                    candidateDiagnostics.get(candidateId),
                    candidateTimeouts, candidateSockets, candidateDiagnostics);
            } catch (RuntimeException error) {
                candidateFailure("websocket-send", String.valueOf(error.getMessage()),
                    candidateDiagnostics.get(candidateId),
                    candidateTimeouts, candidateSockets, candidateDiagnostics);
            }
        }

        private void scheduleHeartbeat() {
            final String expectedGeneration = generation;
            if (expectedGeneration == null) {
                return;
            }
            final long intervalMs = currentHeartbeatIntervalMs();
            lastPingIntervalMs = intervalMs;
            workerHandler.postDelayed(() -> {
                if (stopped || !expectedGeneration.equals(generation) || (socket == null && rtcBackend == null)) {
                    return;
                }
                heartbeatTick();
            }, intervalMs);
        }

        void heartbeatTick() {
            long now = System.currentTimeMillis();
            long expectedInterval = Math.max(HEARTBEAT_INTERVAL_MS, lastPingIntervalMs);
            if (lastPingAt != 0L && now - lastPingAt >= expectedInterval) {
                heartbeatMisses += 1;
                if (heartbeatMisses >= HEARTBEAT_MISSES_BEFORE_RECONNECT) {
                    transportFailure("heartbeat-timeout", "mux heartbeat budget exhausted");
                    return;
                }
            }
            // Brief WakeLock lease solely for the in-flight ping/pong round-trip;
            // released immediately upon mux-pong so CPU sleeps >99% in background.
            acquireWakeLock(HEARTBEAT_WAKELOCK_LEASE_MS);
            lastPingAt = now;
            try {
                send(muxFrame("mux-ping", new JSONObject().put("sentAt", now)));
            } catch (JSONException error) {
                transportFailure("mux-ping", String.valueOf(error.getMessage()));
                return;
            }
            scheduleHeartbeat();
        }

        private void scheduleRouteOptimizationProbe() {
            final String expectedGeneration = generation;
            if (expectedGeneration == null) {
                return;
            }
            final long intervalMs = currentRouteProbeIntervalMs();
            workerHandler.postDelayed(() -> {
                if (stopped || !expectedGeneration.equals(generation) || (socket == null && rtcBackend == null)) {
                    return;
                }
                routeOptimizationProbeTick(expectedGeneration);
            }, intervalMs);
        }

        private void routeOptimizationProbeTick(final String expectedGeneration) {
            if (stopped || !expectedGeneration.equals(generation) || !isMuxReady()) return;
            scheduleRouteOptimizationProbe();
            runStandbyRouteProbeOnce(expectedGeneration);
        }

        private void runStandbyRouteProbeOnce(final String expectedGeneration) {
            if (stopped || !expectedGeneration.equals(generation) || !isMuxReady()) return;
            if (httpClient == null || routePolicy.mode != AndroidConnectionServiceRoutePolicy.Mode.AUTO
                || committedCandidate == null || !nonEmpty(target.daemonHostId)) return;
            Set<String> eligible = new HashSet<>();
            int committedRank = AndroidRouteDecisionEngine.routeBandwidthRank(committedCandidate.path);
            int rtcDirectRank = AndroidRouteDecisionEngine.routeBandwidthRank("rtc-direct");
            for (RouteCandidate candidate : buildCandidates()) {
                if (candidate.rtc || Objects.equals(candidate.url, committedCandidate.candidate.url)) continue;
                int candidateRank = AndroidRouteDecisionEngine.routeBandwidthRank(candidate.path);
                if (committedRank >= rtcDirectRank && candidateRank < committedRank) continue;
                eligible.add(candidate.url);
                standby.computeIfAbsent(candidate.url, ignored -> new StandbyMux(candidate)).check();
            }
            for (StandbyMux lane : new ArrayList<>(standby.values())) {
                if (!eligible.contains(lane.route.url)) lane.retire();
            }
        }

        private void stopStandby() {
            for (StandbyMux lane : new ArrayList<>(standby.values())) lane.retire();
        }

        // All state changes run on the service worker. A standby has its own
        // handshake and heartbeat, never a terminal channel or media session.
        private final class StandbyMux extends WebSocketListener {
            final RouteCandidate route;
            final Runnable deadline = this::retire;
            WebSocket peer;
            boolean ready;
            long sentAt;

            StandbyMux(RouteCandidate route) { this.route = route; }

            void check() {
                sentAt = System.currentTimeMillis();
                long replyTimeoutMs = "tailscale".equals(route.path)
                    ? TAILSCALE_LIVENESS_PROBE_TIMEOUT_MS
                    : STANDBY_REPLY_TIMEOUT_MS;
                workerHandler.postDelayed(deadline, replyTimeoutMs);
                if (peer == null) {
                    try {
                        peer = httpClient.newWebSocket(new Request.Builder().url(route.url).build(), this);
                    } catch (IllegalArgumentException invalidRoute) {
                        retire();
                    }
                } else if (ready) {
                    sendProbe("mux-ping");
                }
            }

            void sendProbe(String type) {
                try {
                    JSONObject payload = ready ? new JSONObject().put("sentAt", sentAt)
                        : new JSONObject().put("version", MUX_PROTOCOL_VERSION)
                            .put("clientInstanceId", UUID.randomUUID().toString());
                    if (!peer.send(new JSONObject().put("type", type).put("payload", payload).toString())) retire();
                } catch (JSONException error) {
                    retire();
                }
            }

            @Override public void onOpen(WebSocket ws, Response response) {
                postToWorker(() -> { if (peer == ws) sendProbe("mux-hello"); });
            }
            @Override public void onMessage(WebSocket ws, String text) {
                postToWorker(() -> {
                    if (peer != ws) return;
                    try {
                        JSONObject frame = new JSONObject(text);
                        JSONObject payload = frame.getJSONObject("payload");
                        String type = frame.getString("type");
                        if (!ready && "mux-ready".equals(type)) {
                            JSONObject caps = payload.getJSONObject("capabilities");
                            if (payload.getInt("version") != MUX_PROTOCOL_VERSION
                                || !target.daemonHostId.equals(payload.optString("daemonHostId"))
                                || !caps.optBoolean("channelEnvelope") || !caps.optBoolean("targetMessages")) {
                                retire();
                                return;
                            }
                            ready = true;
                        } else if ("mux-error".equals(type)) {
                            retire();
                            return;
                        } else if (!ready || !"mux-pong".equals(type) || payload.optLong("sentAt") != sentAt) {
                            return;
                        }
                        workerHandler.removeCallbacks(deadline);
                        // Standby readiness belongs to this lane. Only the active transport
                        // may replace the persisted last successful route.
                    } catch (JSONException invalidFrame) {
                        retire();
                    }
                });
            }
            @Override public void onFailure(WebSocket ws, Throwable error, @Nullable Response response) {
                postToWorker(this::retire);
            }
            @Override public void onClosing(WebSocket ws, int code, String reason) {
                postToWorker(this::retire);
            }
            void retire() {
                if (!standby.remove(route.url, this)) return;
                workerHandler.removeCallbacks(deadline);
                ready = false;
                if (peer != null) peer.cancel();
                peer = null;
            }
        }

        private void handleServerText(String text, WebSocket webSocket) throws JSONException {
            JSONObject frame = new JSONObject(text);
            String type = frame.optString("type", "");
            JSONObject payload = frame.optJSONObject("payload");
            if (payload == null) {
                throw new IllegalArgumentException("mux frame payload missing");
            }
            recordServerActivity();
            MuxServerFrameHandler handler = MUX_SERVER_FRAME_DISPATCH_TABLE.get(type);
            if (handler == null) {
                throw new IllegalArgumentException("unsupported mux server frame: " + type);
            }
            handler.handle(this, payload, webSocket);
        }

        private void handleMuxPong(JSONObject payload) {
            heartbeatMisses = 0;
            cancelForegroundResumeProbeTimeout();
            long pongNow = System.currentTimeMillis();
            lastActivityAt = pongNow;
            long pongSentAt = payload.optLong("sentAt", 0L);
            if (pongSentAt > 0L) {
                lastMuxRttMs = Math.max(0L, pongNow - pongSentAt);
            }
            lastPingAt = 0L;
            boolean hadVpnProbe = networkTransitionProbeTimeoutTask != null;
            completeNetworkTransitionProbeIfActive(pongNow);
            if (!hadVpnProbe && committedCandidate != null && committedCandidate.candidate != null
                && lastMuxRttMs >= 0L && !"unknown".equals(activeNetworkFingerprint)) {
                routeProfileStore.recordSuccess(
                    target.targetKey,
                    committedCandidate.path,
                    committedCandidate.endpoint,
                    lastMuxRttMs,
                    networkEpoch,
                    pongNow,
                    activeNetworkFingerprint);
            }
            if (!hasReconnectingTarget()) {
                releaseWakeLock();
            }
            stateMachine.dispatch(AndroidConnectionServiceEvent.heartbeatPong(
                generation, pongNow), pongNow);
        }

        private void failMuxHandshake(WebSocket webSocket, String code, String message) {
            if (webSocket == null) transportFailure(code, message);
            else candidateFailure(code, message, diagnosticForSocket(webSocket), candidateTimeouts, candidateSockets, candidateDiagnostics);
        }

        private int highestInFlightWebRtcRank(String excludeCandidateId) {
            int highest = 0;
            for (RouteCandidateDiagnostic diag : candidateDiagnostics.values()) {
                if (diag == null || diag.candidate == null || !diag.candidate.rtc || diag.done) continue;
                if (excludeCandidateId != null && excludeCandidateId.equals(diag.candidateId)) continue;
                int rank = AndroidRouteDecisionEngine.routeBandwidthRank(diag.path);
                if (rank > highest) {
                    highest = rank;
                }
            }
            return highest;
        }

        private void cancelDeferredCommit(boolean closeSocket, String reason) {
            Runnable task = deferredCommitTask;
            deferredCommitTask = null;
            if (task != null) {
                workerHandler.removeCallbacks(task);
            }
            WebSocket deferredWs = deferredCommitWebSocket;
            deferredCommitCandidate = null;
            deferredCommitWebSocket = null;
            deferredCommitPayload = null;
            if (closeSocket && deferredWs != null) {
                closeSocketQuietly(deferredWs, reason);
            }
        }

        private void promoteDeferredCommit() {
            RouteCandidateDiagnostic promoted = deferredCommitCandidate;
            WebSocket promotedWs = deferredCommitWebSocket;
            JSONObject promotedPayload = deferredCommitPayload;
            cancelDeferredCommit(false, "deferred-promoted");
            if (stopped || generation == null || committedCandidate != null || promoted == null) {
                if (promotedWs != null) {
                    closeSocketQuietly(promotedWs, "deferred-stale");
                }
                return;
            }
            try {
                commitMuxReadyCandidate(promoted, promotedWs, promotedPayload);
            } catch (JSONException error) {
                transportFailure("mux-ready-deferred", String.valueOf(error.getMessage()));
            }
        }

        private void handleMuxReady(JSONObject payload, WebSocket webSocket) throws JSONException {
            if (payload.optInt("version", -1) != MUX_PROTOCOL_VERSION) {
                failMuxHandshake(webSocket, "mux-version", "unsupported mux protocol version");
                return;
            }
            JSONObject capabilities = payload.optJSONObject("capabilities");
            if (capabilities == null || !capabilities.optBoolean("channelEnvelope", false)
                || !capabilities.optBoolean("targetMessages", false)) {
                failMuxHandshake(webSocket, "mux-capabilities", "mux capabilities missing");
                return;
            }
            RouteCandidateDiagnostic active = webSocket != null
                ? diagnosticForSocket(webSocket)
                : activeRtcCandidate;
            if (webSocket == null) {
                activeRtcCandidate = null;
            }
            if (active == null) {
                transportFailure("mux-ready-without-active-candidate", "mux-ready arrived without active candidate");
                return;
            }
            if (routePolicy.mode == AndroidConnectionServiceRoutePolicy.Mode.AUTO
                && committedCandidate == null) {
                int candidateRank = AndroidRouteDecisionEngine.routeBandwidthRank(active.path);
                int highestRtcRank = highestInFlightWebRtcRank(active.candidateId);
                boolean webrtcInFlight = highestRtcRank > 0;
                if (AndroidRouteDecisionEngine.decideRouteCommitPreference(
                    candidateRank, highestRtcRank, webrtcInFlight, 0L)
                    == AndroidRouteDecisionEngine.RouteCommitAction.HOLD_FOR_HIGHER_RANK) {
                    Runnable timeout = candidateTimeouts.remove(active.candidateId);
                    if (timeout != null) workerHandler.removeCallbacks(timeout);
                    if (deferredCommitCandidate != null
                        && !deferredCommitCandidate.candidateId.equals(active.candidateId)) {
                        cancelDeferredCommit(true, "route-superseded-deferred");
                    }
                    deferredCommitCandidate = active;
                    deferredCommitWebSocket = webSocket;
                    deferredCommitPayload = payload;
                    final String expectedGen = generation;
                    final RouteCandidateDiagnostic held = active;
                    Runnable task = () -> {
                        if (stopped || !expectedGen.equals(generation)
                            || committedCandidate != null || deferredCommitCandidate != held) {
                            return;
                        }
                        promoteDeferredCommit();
                    };
                    deferredCommitTask = task;
                    workerHandler.postDelayed(task, WEBRTC_PRIORITY_HOLD_MS);
                    return;
                }
            }
            if (deferredCommitCandidate != null
                && !deferredCommitCandidate.candidateId.equals(active.candidateId)) {
                cancelDeferredCommit(true, "route-lost-race");
            } else if (deferredCommitCandidate != null) {
                cancelDeferredCommit(false, "deferred-committed");
            }
            commitMuxReadyCandidate(active, webSocket, payload);
        }

        private void commitMuxReadyCandidate(RouteCandidateDiagnostic active, WebSocket webSocket,
                                             JSONObject payload) throws JSONException {
            JSONObject capabilities = payload.optJSONObject("capabilities");
            boolean shouldScheduleHeartbeat = activeMuxReadyCandidate == null;
            activeMuxReadyCandidate = active;
            cancelAttemptWatchdog();
            Runnable timeout = candidateTimeouts.remove(active.candidateId);
            if (timeout != null) workerHandler.removeCallbacks(timeout);
            commitCandidate(active, active.candidate);
            closeUncommittedCandidates("route-committed", active.candidateId);
            injectRouteDiagnostics();
            if (webSocket != null) {
                socket = webSocket;
            }
            // Open the ordered-reliable `zterm-bulk` lane only for an RTC
            // transport whose daemon advertises the capability in mux-ready.
            // WebSocket and single-channel daemons keep every frame on `zterm`.
            JSONObject bulkCapability = capabilities == null ? null : capabilities.optJSONObject("bulkChannel");
            AndroidRtcTransportBackend readyRtc = rtcBackend;
            if (webSocket == null && bulkCapability != null && readyRtc != null) {
                readyRtc.createBulkChannel();
            }
            stateMachine.dispatch(AndroidConnectionServiceEvent.muxReady(
                generation, payload.toString()),
                System.currentTimeMillis());
            // Publish a valid service-owned flow observation at mux-ready for both
            // WebSocket and RTC so downstream buffer-sync and file-download admission
            // immediately leave the unknown-flow hold, even when an RTC DataChannel
            // opens with 0 buffered bytes and emits no onBufferedAmountChange callback.
            publishCurrentTransportFlow(System.currentTimeMillis());
            publishServerFrame(AndroidConnectionServiceServerFrameEvent.Kind.MUX_READY, payload);
            if (!hasReconnectingTarget()) {
                releaseWakeLock();
            }
            replayDesiredChannels();
            refreshNotification();
            if (shouldScheduleHeartbeat) {
                scheduleHeartbeat();
                scheduleRouteOptimizationProbe();
                scheduleBackoffReset();
            }
        }

        private void handleChannelOpened(JSONObject payload) throws JSONException {
            String channelId = payload.optString("channelId", "");
            if (channelId.trim().isEmpty()) {
                throw new IllegalArgumentException("mux channel-opened channelId missing");
            }
            ChannelIntent channel = desiredChannels.get(channelId);
            if (channel == null || channel.opened) {
                return;
            }
            String expectedIdentity = optionExpectedSessionIdentity(channel.options);
            if (expectedIdentity != null
                && !hasExactIdentity(payload, "stableId", expectedIdentity)) {
                retireChannel(channelId, "session-identity-mismatch",
                    "session_identity_mismatch", true, null);
                return;
            }
            String stableId = optionalString(payload, "stableId");
            if (!stateMachine.dispatch(AndroidConnectionServiceEvent.channelOpened(
                generation, channelId, channel.sessionName, stableId,
                System.currentTimeMillis()), System.currentTimeMillis())) {
                return;
            }
            channel.opened = true;
            if (!isRexChannel(channel)) {
                channel.inputReady = true;
            }
            drainPendingFrames(channelId);
            publishEvent(AndroidConnectionServiceEventEnvelope.channelOpened(
                target.targetKey, generation, channelId,
                channel.sessionName,
                stateMachine.readSnapshot()));
            refreshNotification();
        }

        private void handleChannelMessage(JSONObject payload) throws JSONException {
            String channelId = payload.optString("channelId", "");
            JSONObject message = payload.optJSONObject("message");
            if (channelId.trim().isEmpty() || message == null) {
                throw new IllegalArgumentException("mux channel-message envelope invalid");
            }
            ChannelIntent channel = desiredChannels.get(channelId);
            if (channel == null
                || (optionExpectedSessionIdentity(channel.options) != null
                    && !channel.opened)) {
                return;
            }
            if (isRexChannel(channel) && !channel.opened) {
                return;
            }
            boolean exactIdentityChannel =
                optionExpectedSessionIdentity(channel.options) != null;
            boolean rexConnected = false;
            if (isRexChannel(channel) && exactIdentityChannel
                && "connected".equals(message.optString("type"))) {
                if (!channel.inputReady) {
                    channel.inputReady = true;
                    rexConnected = true;
                }
            }
            publishEvent(AndroidConnectionServiceEventEnvelope.channelMessage(
                new AndroidConnectionServiceChannelMessageEvent.Builder()
                    .targetKey(target.targetKey)
                    .generation(generation)
                    .channelId(channelId)
                    .message(message)
                    .build()));
            if (rexConnected) {
                drainPendingFrames(channelId);
            }
        }

        private void handleChannelClosed(JSONObject payload) throws JSONException {
            String channelId = payload.optString("channelId", "");
            if (channelId.trim().isEmpty()) {
                throw new IllegalArgumentException("mux channel-closed channelId missing");
            }
            String reason = payload.optString("reason", "closed");
            String code = payload.optString("code", "");
            retireChannel(channelId, reason, code, false, null);
        }

        private void handleMuxError(JSONObject payload) {
            String code = payload.optString("code", "mux-error");
            String message = payload.optString("message", "mux error");
            switch (AndroidRouteDecisionEngine.decideMuxErrorDisposition(code)) {
                case TRANSPORT_VERSION_FAILURE:
                    transportFailure("mux-version", message);
                    return;
                case AUTH_FAILURE:
                    authFailure("mux-auth-" + code, message);
                    return;
                default:
                    publishServerFrame(AndroidConnectionServiceServerFrameEvent.Kind.MUX_ERROR, payload);
            }
        }

        private void recordServerActivity() {
            heartbeatMisses = 0;
            cancelForegroundResumeProbeTimeout();
            lastActivityAt = System.currentTimeMillis();
            completeNetworkTransitionProbeIfActive(lastActivityAt);
            physicalErrorFirstAtMillis = 0L;
            physicalErrorProjected = false;
            boolean hasProjectedError = stateMachine != null && stateMachine.readSnapshot().error != null;
            if (lastServerActivitySnapshotAt == 0L
                || (lastActivityAt - lastServerActivitySnapshotAt) >= SERVER_ACTIVITY_SNAPSHOT_THROTTLE_MS
                || hasProjectedError) {
                lastServerActivitySnapshotAt = lastActivityAt;
                stateMachine.dispatch(AndroidConnectionServiceEvent.serverActivity(
                    generation, lastActivityAt), lastActivityAt);
            }
        }

        private void send(JSONObject frame) {
            send(frame, SendGate.MUX_READY);
        }

        private void send(JSONObject frame, SendGate gate) {
            WebSocket current = socket;
            AndroidRtcTransportBackend currentRtc = rtcBackend;
            if (generation == null || transportNetworkGeneration != networkEpoch
                || (current == null && currentRtc == null)) {
                return;
            }
            // Route all target-level sends through the generation-fenced retry owner.
            // On failure, attemptSendWithRetry applies up to SEND_RETRY_MAX retries
            // before escalating to transportFailure. This means mux hello, heartbeat,
            // and any other target-level frames all receive the same retry treatment.
            attemptSendWithRetry(frame, null, null, false, gate,
                current, currentRtc, generation, transportNetworkGeneration, null, 1);
        }

        private void sendOrQueue(JSONObject frame, String channelId,
                                 AndroidConnectionCommand source) {
            sendOrQueue(frame, channelId, source, false);
        }

        private void sendOrQueue(JSONObject frame, String channelId,
                                 AndroidConnectionCommand source, boolean requireOpenedChannel) {
            WebSocket current = socket;
            AndroidRtcTransportBackend currentRtc = rtcBackend;
            String safeChannelId = channelId == null ? "" : channelId.trim();
            boolean hasSafeCh = !safeChannelId.isEmpty();
            String pendingLane = resolveClientFrameLane(frame);
            boolean rtcCtrlOpen = currentRtc != null && currentRtc.isOpen(AndroidRtcTransportBackend.LANE_CONTROL);
            long rtcCtrlBuffered = rtcCtrlOpen ? currentRtc.bufferedAmount(AndroidRtcTransportBackend.LANE_CONTROL) : 0L;
            AndroidRouteDecisionEngine.SendAdmissionAction admission =
                AndroidRouteDecisionEngine.decideSendAdmission(
                    SEND_FLOW_HIGH_WATER_BYTES,
                    stopped, requireOpenedChannel, hasSafeCh,
                    hasSafeCh && desiredChannels.containsKey(safeChannelId),
                    hasSafeCh && isChannelOpened(channelId), isChannelInputSendable(channelId, frame),
                    current != null || currentRtc != null,
                    generation != null && transportNetworkGeneration == networkEpoch && isMuxReady(),
                    source != null && source.type == AndroidConnectionCommand.Type.CLOSE_CHANNEL,
                    !sendRetryPending && !sendStalled && retryDeferredFrames.isEmpty(),
                    AndroidRtcTransportBackend.LANE_CONTROL.equals(pendingLane),
                    AndroidRtcTransportBackend.LANE_BULK.equals(retryPendingLane),
                    rtcCtrlOpen, rtcCtrlBuffered);
            switch (admission) {
                case REJECT_TARGET_STOPPED:
                    publishFrameRejected(source, "frame-dropped-transport-retired", "target stopped");
                    return;
                case REJECT_CHANNEL_NOT_OPEN:
                    publishFrameRejected(source, "frame-dropped-channel-not-open", "terminal channel is not open");
                    return;
                case HOLD_UNREADY_INPUT:
                    holdUnreadyInput(channelId, frame, source);
                    return;
                case ATTEMPT_IMMEDIATE:
                case BYPASS_PARKED_BULK_ON_CONTROL:
                    attemptSendWithRetry(frame, channelId, source, requireOpenedChannel, SendGate.MUX_READY,
                        current, currentRtc, generation, transportNetworkGeneration, channelLifecycleEpoch(channelId), 1);
                    return;
                case REJECT_TARGET_FRAME_PENDING:
                    publishFrameRejected(source, "frame-dropped-transport-pending", "target frame pending");
                    return;
                case ENQUEUE_DEFERRED:
                    if (!enqueueDeferredFrame(safeChannelId, new DeferredSend(
                        frame, channelId, source, requireOpenedChannel, channelLifecycleEpoch(channelId), SendGate.MUX_READY))) {
                        publishFrameRejected(source, "frame-dropped-pending-overflow",
                            "deferred frame window exceeded " + TARGET_RUNTIME_MAX_PENDING_FRAMES_PER_CHANNEL);
                    }
                    return;
                case ENQUEUE_PENDING:
                    if (!enqueuePendingFrame(safeChannelId, frame)) {
                        publishFrameRejected(source, "frame-dropped-pending-overflow",
                            "pending frame window exceeded " + TARGET_RUNTIME_MAX_PENDING_FRAMES_PER_CHANNEL);
                    }
                    return;
            }
        }

        private boolean enqueueDeferredFrame(String safeChannelId, DeferredSend deferred) {
            if (retryDeferredFrames.size() >= TARGET_RUNTIME_MAX_PENDING_FRAMES_PER_CHANNEL) {
                droppedFrames.put(safeChannelId,
                    droppedFrames.getOrDefault(safeChannelId, 0L) + 1L);
                return false;
            }
            retryDeferredFrames.addLast(deferred);
            publishCurrentTransportFlow(System.currentTimeMillis());
            return true;
        }

        private boolean enqueuePendingFrame(String safeChannelId, JSONObject frame) {
            java.util.ArrayDeque<JSONObject> queue = pendingFrames.get(safeChannelId);
            if (queue == null) {
                queue = new java.util.ArrayDeque<>();
                pendingFrames.put(safeChannelId, queue);
            }
            if (queue.size() >= TARGET_RUNTIME_MAX_PENDING_FRAMES_PER_CHANNEL) {
                droppedFrames.put(safeChannelId,
                    droppedFrames.getOrDefault(safeChannelId, 0L) + 1L);
                return false;
            }
            queue.addLast(frame);
            publishCurrentTransportFlow(System.currentTimeMillis());
            return true;
        }

        private DeferredSend pollDeferredFrame() {
            DeferredSend deferred = retryDeferredFrames.pollFirst();
            if (deferred != null) {
                publishCurrentTransportFlow(System.currentTimeMillis());
            }
            return deferred;
        }

        private void removeDeferredFramesForChannel(String safeChannelId) {
            if (safeChannelId == null || safeChannelId.isEmpty()) {
                return;
            }
            boolean removed = retryDeferredFrames.removeIf(deferred ->
                safeRetryChannelEquals(safeChannelId, deferred.channelId));
            if (removed) {
                publishCurrentTransportFlow(System.currentTimeMillis());
            }
        }

        private void removeChannelQueues(String rawChannelId, String safeChannelId) {
            boolean removedPending = pendingFrames.remove(rawChannelId) != null;
            if (safeChannelId != null && !safeChannelId.isEmpty()
                && !safeChannelId.equals(rawChannelId)) {
                removedPending = (pendingFrames.remove(safeChannelId) != null) || removedPending;
            }
            boolean removedDeferred = safeChannelId != null && !safeChannelId.isEmpty()
                && retryDeferredFrames.removeIf(deferred ->
                    safeRetryChannelEquals(safeChannelId, deferred.channelId));
            if (removedPending || removedDeferred) {
                publishCurrentTransportFlow(System.currentTimeMillis());
            }
        }

        private void migratePendingFramesForReplacedChannel(
            String oldChannelId,
            String newChannelId,
            java.util.ArrayDeque<JSONObject> queued
        ) {
            if (queued == null || queued.isEmpty()) {
                return;
            }
            java.util.ArrayDeque<JSONObject> replacementQueue =
                pendingFrames.computeIfAbsent(newChannelId, key -> new java.util.ArrayDeque<>());
            for (JSONObject frame : queued) {
                while (replacementQueue.size()
                    >= TARGET_RUNTIME_MAX_PENDING_FRAMES_PER_CHANNEL) {
                    replacementQueue.removeFirst();
                    droppedFrames.put(newChannelId,
                        droppedFrames.getOrDefault(newChannelId, 0L) + 1L);
                }
                replacementQueue.addLast(frame);
            }
            publishCurrentTransportFlow(System.currentTimeMillis());
        }

        private boolean safeRetryChannelEquals(String safeChannelId, String candidateChannelId) {
            return safeChannelId.equals(candidateChannelId == null ? null : candidateChannelId.trim());
        }

        private boolean isChannelOpened(String channelId) {
            ChannelIntent channel = desiredChannels.get(channelId);
            return channel != null && channel.opened;
        }

        private Long channelLifecycleEpoch(String channelId) {
            String safeChannelId = channelId == null ? null : channelId.trim();
            return safeChannelId == null || safeChannelId.isEmpty()
                ? null : channelLifecycleEpochs.get(safeChannelId);
        }

        private void syncRetryPendingOwner() {
            sendRetryPending = controlRetryPending || bulkRetryPending;
            retryPendingLane = controlRetryPending ? AndroidRtcTransportBackend.LANE_CONTROL
                : (bulkRetryPending ? AndroidRtcTransportBackend.LANE_BULK : null);
        }

        private void setRetryPending(String lane) {
            if (AndroidRtcTransportBackend.LANE_BULK.equals(lane)) bulkRetryPending = true;
            else controlRetryPending = true;
            syncRetryPendingOwner();
        }

        private void clearRetryPending() {
            controlRetryPending = false;
            bulkRetryPending = false;
            syncRetryPendingOwner();
        }

        private void clearRetryPendingForLane(String lane) {
            if (AndroidRtcTransportBackend.LANE_BULK.equals(lane)) bulkRetryPending = false;
            else controlRetryPending = false;
            syncRetryPendingOwner();
        }

        private void rescheduleSendAttempt(
            String lane, JSONObject frame, String channelId, AndroidConnectionCommand source,
            boolean requireOpenedChannel, SendGate gate, WebSocket retrySocket,
            AndroidRtcTransportBackend retryRtcBackend, String retryGeneration,
            long retryNetworkGeneration, Long nextEpoch, int nextAttempt
        ) {
            setRetryPending(lane);
            scheduleSendRetry(() -> attemptSendWithRetry(
                frame, channelId, source, requireOpenedChannel, gate, retrySocket,
                retryRtcBackend, retryGeneration, retryNetworkGeneration, nextEpoch, nextAttempt));
        }

        private void failWebSocketSendAfterMaxRetries(
            JSONObject frame, String channelId, AndroidConnectionCommand source,
            boolean requireOpenedChannel, SendGate gate, Long retryLifecycleEpoch, String message
        ) {
            clearRetryPending();
            parkCurrentAndDeferredForReconnect(new DeferredSend(
                frame, channelId, source, requireOpenedChannel, retryLifecycleEpoch, gate));
            transportFailure("websocket-send", message);
        }

        private void attemptSendWithRetry(
            JSONObject frame, String channelId, AndroidConnectionCommand source,
            boolean requireOpenedChannel, SendGate gate, WebSocket retrySocket,
            AndroidRtcTransportBackend retryRtcBackend, String retryGeneration,
            long retryNetworkGeneration, Long retryLifecycleEpoch, int attempt
        ) {
            String safeRetryChannelId = channelId == null ? null : channelId.trim();
            boolean hasSafeChannel = safeRetryChannelId != null && !safeRetryChannelId.isEmpty();
            Long currentLifecycleEpoch = channelLifecycleEpoch(channelId);
            boolean channelRetired = hasSafeChannel && !java.util.Objects.equals(retryLifecycleEpoch, currentLifecycleEpoch);
            boolean transportInvalid = stopped
                || (socket != retrySocket || rtcBackend != retryRtcBackend)
                || generation == null || !retryGeneration.equals(generation)
                || retryNetworkGeneration != transportNetworkGeneration
                || retryNetworkGeneration != networkEpoch
                || (gate == SendGate.MUX_READY && !isMuxReady())
                || (currentLifecycleEpoch != null && requireOpenedChannel && !isChannelOpened(safeRetryChannelId));
            boolean undesiredOpenedChannel = hasSafeChannel && requireOpenedChannel
                && currentLifecycleEpoch != null && !desiredChannels.containsKey(safeRetryChannelId);
            final String lane = resolveClientFrameLane(frame);
            final boolean rtcLaneOpen = retryRtcBackend != null && retryRtcBackend.isOpen(lane);
            final long rtcLaneBuffered = retryRtcBackend != null ? retryRtcBackend.bufferedAmount(lane) : 0L;
            final boolean bypassingParkedBulkRetry = AndroidRtcTransportBackend.LANE_CONTROL.equals(lane)
                && sendRetryPending && AndroidRtcTransportBackend.LANE_BULK.equals(retryPendingLane);

            AndroidRouteDecisionEngine.SendRetryPrecheckAction precheck =
                AndroidRouteDecisionEngine.decideSendRetryPrecheck(
                    transportInvalid, channelRetired, retryLifecycleEpoch != null,
                    undesiredOpenedChannel, isChannelInputSendable(safeRetryChannelId, frame),
                    rtcLaneOpen, congestionDraining, bypassingParkedBulkRetry,
                    rtcLaneBuffered, SEND_FLOW_HIGH_WATER_BYTES, SEND_FLOW_LOW_WATER_BYTES);

            switch (precheck) {
                case DROP_DEFERRED_FOR_CHANNEL:
                    clearRetryPendingForLane(lane);
                    removeDeferredFramesForChannel(safeRetryChannelId);
                    return;
                case PARK_FOR_RECONNECT_CURRENT_EPOCH:
                case PARK_FOR_RECONNECT_RETRY_EPOCH:
                    clearRetryPendingForLane(lane);
                    parkCurrentAndDeferredForReconnect(new DeferredSend(
                        frame, channelId, source, requireOpenedChannel,
                        precheck == AndroidRouteDecisionEngine.SendRetryPrecheckAction.PARK_FOR_RECONNECT_CURRENT_EPOCH
                            ? currentLifecycleEpoch : retryLifecycleEpoch, gate));
                    return;
                case HOLD_UNREADY_INPUT:
                    clearRetryPending();
                    holdUnreadyInput(safeRetryChannelId, frame, source);
                    return;
                case DEFER_HIGH_WATER_CONGESTION:
                    congestionDraining = true;
                    rescheduleSendAttempt(lane, frame, channelId, source, requireOpenedChannel, gate,
                        retrySocket, retryRtcBackend, retryGeneration, retryNetworkGeneration,
                        currentLifecycleEpoch, Math.min(attempt + 1, SEND_RETRY_MAX));
                    return;
                case DEFER_DRAINING_ABOVE_LOW_WATER:
                    rescheduleSendAttempt(lane, frame, channelId, source, requireOpenedChannel, gate,
                        retrySocket, retryRtcBackend, retryGeneration, retryNetworkGeneration,
                        currentLifecycleEpoch, Math.min(attempt + 1, SEND_RETRY_MAX));
                    return;
                case SEND_AND_CLEAR_DRAINING:
                    congestionDraining = false;
                    break;
                default:
                    break;
            }

            try {
                boolean sent = retryRtcBackend != null
                    ? retryRtcBackend.sendText(frame.toString(), lane)
                    : retrySocket != null && retrySocket.send(frame.toString());
                if (sent) {
                    boolean wasStalled = sendStalled;
                    if (!bypassingParkedBulkRetry) {
                        congestionDraining = false;
                        sendStalled = false;
                        sendStalledBufferedBytes = -1L;
                        clearRetryPendingForLane(lane);
                    }
                    consumeSuccessfulRetryFrame(frame, safeRetryChannelId);
                    if (wasStalled) publishCurrentTransportFlow(System.currentTimeMillis());
                    if (bypassingParkedBulkRetry) return;
                    java.util.ArrayDeque<JSONObject> sameChannelQueue = hasSafeChannel ? pendingFrames.get(safeRetryChannelId) : null;
                    if (!isChannelLifecycleFrame(frame) && sameChannelQueue != null && !sameChannelQueue.isEmpty()) {
                        if (drainingPendingFrames.contains(safeRetryChannelId)) return;
                        drainPendingFrames(safeRetryChannelId);
                    }
                    if (sendRetryPending) return;
                    DeferredSend deferred = pollDeferredFrame();
                    if (deferred != null) {
                        attemptSendWithRetry(deferred.frame, deferred.channelId, deferred.source,
                            deferred.requireOpenedChannel, deferred.gate, retrySocket, retryRtcBackend,
                            retryGeneration, retryNetworkGeneration, deferred.lifecycleEpoch, 1);
                    } else if (hasSafeChannel && !isChannelLifecycleFrame(frame)
                        && !drainingPendingFrames.contains(safeRetryChannelId)) {
                        drainPendingFrames(safeRetryChannelId);
                    }
                    return;
                }
            } catch (RuntimeException error) {
                if (channelLifecycleChanged(channelId, retryLifecycleEpoch)) {
                    clearRetryPending();
                    removeDeferredFramesForChannel(safeRetryChannelId);
                    return;
                }
                if (attempt >= SEND_RETRY_MAX) {
                    failWebSocketSendAfterMaxRetries(frame, channelId, source, requireOpenedChannel,
                        gate, retryLifecycleEpoch, String.valueOf(error.getMessage()));
                    return;
                }
            }

            if (channelLifecycleChanged(channelId, retryLifecycleEpoch)) {
                clearRetryPending();
                removeDeferredFramesForChannel(safeRetryChannelId);
                return;
            }
            if (rtcLaneOpen) {
                if (isSendCongested(rtcLaneBuffered)) {
                    congestionDraining = true;
                    publishTransportFlow(rtcLaneBuffered, System.currentTimeMillis());
                    rescheduleSendAttempt(lane, frame, channelId, source, requireOpenedChannel, gate,
                        retrySocket, retryRtcBackend, retryGeneration, retryNetworkGeneration,
                        channelLifecycleEpoch(channelId), Math.min(attempt + 1, SEND_RETRY_MAX));
                    return;
                }
                if (attempt >= SEND_RETRY_MAX) {
                    clearRetryPending();
                    sendStalled = true;
                    sendStalledBufferedBytes = rtcLaneBuffered;
                    parkStalledFrameAtHead(new DeferredSend(
                        frame, channelId, source, requireOpenedChannel, channelLifecycleEpoch(channelId), gate));
                    publishTransportFlow(rtcLaneBuffered, System.currentTimeMillis());
                    return;
                }
                rescheduleSendAttempt(lane, frame, channelId, source, requireOpenedChannel, gate,
                    retrySocket, retryRtcBackend, retryGeneration, retryNetworkGeneration,
                    channelLifecycleEpoch(channelId), attempt + 1);
                return;
            }
            if (attempt >= SEND_RETRY_MAX) {
                failWebSocketSendAfterMaxRetries(frame, channelId, source, requireOpenedChannel,
                    gate, retryLifecycleEpoch, "send failed after " + SEND_RETRY_MAX + " attempts");
                return;
            }
            rescheduleSendAttempt(lane, frame, channelId, source, requireOpenedChannel, gate,
                retrySocket, retryRtcBackend, retryGeneration, retryNetworkGeneration,
                currentLifecycleEpoch, attempt + 1);
        }

        private boolean channelLifecycleChanged(String channelId, Long expectedEpoch) {
            String safeChannelId = channelId == null ? null : channelId.trim();
            if (safeChannelId == null || safeChannelId.isEmpty()) {
                return false;
            }
            return !java.util.Objects.equals(
                expectedEpoch, channelLifecycleEpoch(safeChannelId));
        }

        private boolean isRexChannel(ChannelIntent channel) {
            return channel != null && "rex".equals(optionBackend(channel.options));
        }

        private boolean isRexInputFrame(String channelId, JSONObject frame) {
            if (channelId == null || channelId.trim().isEmpty() || frame == null
                || !"mux-channel-message".equals(frame.optString("type"))) {
                return false;
            }
            JSONObject payload = frame.optJSONObject("payload");
            return payload != null
                && channelId.equals(payload.optString("channelId"))
                && payload.optJSONObject("message") != null
                && "input".equals(payload.optJSONObject("message").optString("type"));
        }

        private boolean isChannelInputSendable(String channelId, JSONObject frame) {
            if (!isRexInputFrame(channelId, frame)) {
                return true;
            }
            ChannelIntent channel = desiredChannels.get(channelId);
            if (channel == null || !channel.opened) {
                return false;
            }
            return !isRexChannel(channel) || channel.inputReady;
        }

        private void holdUnreadyInput(
            String channelId,
            JSONObject frame,
            AndroidConnectionCommand source
        ) {
            String safeChannelId = channelId == null ? null : channelId.trim();
            if (safeChannelId == null || safeChannelId.isEmpty()) {
                publishFrameRejected(source, "frame-dropped-pending-overflow",
                    "pending frame window exceeded "
                        + TARGET_RUNTIME_MAX_PENDING_FRAMES_PER_CHANNEL);
                return;
            }
            java.util.ArrayDeque<JSONObject> pending = pendingFrames.get(safeChannelId);
            if (pending != null && pending.peekFirst() == frame) {
                return;
            }
            if (!enqueuePendingFrame(safeChannelId, frame)) {
                publishFrameRejected(source, "frame-dropped-pending-overflow",
                    "pending frame window exceeded "
                        + TARGET_RUNTIME_MAX_PENDING_FRAMES_PER_CHANNEL);
            }
        }

        private boolean isSendCongested(long bufferedBytes) {
            return bufferedBytes >= SEND_FLOW_HIGH_WATER_BYTES;
        }

        private void parkCurrentAndDeferredForReconnect(DeferredSend current) {
            java.util.ArrayDeque<DeferredSend> deferredFrames = new java.util.ArrayDeque<>();
            if (current != null
                && current.channelId != null
                && !current.channelId.trim().isEmpty()) {
                java.util.ArrayDeque<JSONObject> currentQueue = pendingFrames.get(
                    current.channelId.trim());
                if (currentQueue == null || currentQueue.peekFirst() != current.frame) {
                    deferredFrames.addLast(current);
                }
            }
            deferredFrames.addAll(retryDeferredFrames);
            boolean mutated = !retryDeferredFrames.isEmpty();
            for (DeferredSend deferred : deferredFrames) {
                String channelId = deferred.channelId == null ? null : deferred.channelId.trim();
                if (channelId == null || channelId.isEmpty()) {
                    continue;
                }
                if (!java.util.Objects.equals(
                    deferred.lifecycleEpoch, channelLifecycleEpoch(channelId))
                    || !desiredChannels.containsKey(channelId)) {
                    mutated = true;
                    continue;
                }
                java.util.ArrayDeque<JSONObject> queue = pendingFrames.get(channelId);
                if (queue == null) {
                    queue = new java.util.ArrayDeque<>();
                    pendingFrames.put(channelId, queue);
                }
                queue.addLast(deferred.frame);
                mutated = true;
            }
            retryDeferredFrames.clear();
            if (mutated) {
                publishCurrentTransportFlow(System.currentTimeMillis());
            }
        }

        private void parkStalledFrameAtHead(DeferredSend current) {
            if (current == null || current.frame == null) {
                return;
            }
            String safeChannelId = current.channelId == null ? null : current.channelId.trim();
            if (safeChannelId != null && !safeChannelId.isEmpty()) {
                if (!java.util.Objects.equals(
                    current.lifecycleEpoch, channelLifecycleEpoch(safeChannelId))
                    || !desiredChannels.containsKey(safeChannelId)) {
                    return;
                }
                java.util.ArrayDeque<JSONObject> queue = pendingFrames.get(safeChannelId);
                if (queue != null && queue.peekFirst() == current.frame) {
                    return;
                }
            }
            DeferredSend head = retryDeferredFrames.peekFirst();
            if (head != null && head.frame == current.frame) {
                return;
            }
            retryDeferredFrames.addFirst(current);
        }

        private void resumeStalledSend() {
            if (sendRetryPending || sendStalled) {
                return;
            }
            WebSocket current = socket;
            AndroidRtcTransportBackend currentRtc = rtcBackend;
            if (stopped || generation == null || transportNetworkGeneration != networkEpoch
                || (current == null && currentRtc == null) || !isMuxReady()) {
                return;
            }
            // Prefer a parked head still sitting at the front of a channel's
            // pendingFrames queue so it drains ahead of frames deferred into
            // retryDeferredFrames while stalled.
            for (String channelId : new java.util.ArrayList<>(pendingFrames.keySet())) {
                java.util.ArrayDeque<JSONObject> queue = pendingFrames.get(channelId);
                if (queue != null && !queue.isEmpty() && isChannelOpened(channelId)) {
                    drainPendingFrames(channelId);
                    break;
                }
            }
            while (!sendRetryPending && !sendStalled) {
                DeferredSend deferred = retryDeferredFrames.pollFirst();
                if (deferred == null) {
                    return;
                }
                publishCurrentTransportFlow(System.currentTimeMillis());
                attemptSendWithRetry(deferred.frame, deferred.channelId, deferred.source,
                    deferred.requireOpenedChannel, deferred.gate,
                    current, currentRtc, generation, transportNetworkGeneration,
                    deferred.lifecycleEpoch, 1);
            }
        }

        private void consumeSuccessfulRetryFrame(JSONObject frame, String channelId) {
            if (frame == null || channelId == null || channelId.isEmpty()) {
                return;
            }
            java.util.ArrayDeque<JSONObject> queue = pendingFrames.get(channelId);
            if (queue != null && queue.peekFirst() == frame) {
                queue.removeFirst();
                publishCurrentTransportFlow(System.currentTimeMillis());
            }
        }

        private boolean isChannelLifecycleFrame(JSONObject frame) {
            String type = frame == null ? null : frame.optString("type");
            return "mux-channel-open".equals(type) || "mux-channel-close".equals(type);
        }

        private static final class DeferredSend {
            final JSONObject frame;
            final String channelId;
            final AndroidConnectionCommand source;
            final boolean requireOpenedChannel;
            final Long lifecycleEpoch;
            final SendGate gate;

            DeferredSend(JSONObject frame,
                         String channelId,
                         AndroidConnectionCommand source,
                         boolean requireOpenedChannel,
                         Long lifecycleEpoch,
                         SendGate gate) {
                this.frame = frame;
                this.channelId = channelId;
                this.source = source;
                this.requireOpenedChannel = requireOpenedChannel;
                this.lifecycleEpoch = lifecycleEpoch;
                this.gate = gate;
            }
        }

        private void publishFrameRejected(AndroidConnectionCommand source, String code, String message) {
            if (source == null) {
                publishPhysicalError(code, message);
            } else {
                publishEvent(AndroidConnectionServiceEventEnvelope.commandRejected(source, code, message));
            }
        }

        private void publishPhysicalError(String code, String message) {
            publishEvent(new AndroidConnectionServiceEventEnvelope.Builder(
                AndroidConnectionServiceEventEnvelope.Kind.PHYSICAL_ERROR)
                .targetKey(target.targetKey)
                .errorCode(code)
                .errorMessage(message)
                .build());
        }

        private void drainPendingFrames(String channelId) {
            WebSocket current = socket;
            AndroidRtcTransportBackend currentRtc = rtcBackend;
            if ((current == null && currentRtc == null) || generation == null
                || transportNetworkGeneration != networkEpoch) {
                return;
            }
            java.util.ArrayDeque<JSONObject> queue = pendingFrames.get(channelId);
            if (queue == null) {
                return;
            }
            if (!drainingPendingFrames.add(channelId)) {
                return;
            }
            java.util.ArrayDeque<JSONObject> heldInputs = new java.util.ArrayDeque<>();
            try {
                while (!queue.isEmpty()) {
                    if (sendRetryPending || sendStalled) {
                        // Retry scheduled or send stalled; keep frame at head of queue.
                        return;
                    }
                    JSONObject frame = queue.peekFirst();
                    if (!isChannelInputSendable(channelId, frame)) {
                        queue.removeFirst();
                        heldInputs.addLast(frame);
                        continue;
                    }
                    attemptSendWithRetry(frame, channelId, null, false, SendGate.MUX_READY,
                        current, currentRtc, generation, transportNetworkGeneration,
                        channelLifecycleEpoch(channelId), 1);
                    if (sendRetryPending || sendStalled) {
                        // Retry scheduled; keep frame at head of queue for next drain.
                        return;
                    }
                    if (stateMachine != null
                        && stateMachine.readSnapshot().state
                            == AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT) {
                        // Retries exhausted; reconnect will replay desired channels.
                        return;
                    }
                }
            } finally {
                while (!heldInputs.isEmpty()) {
                    queue.addFirst(heldInputs.removeLast());
                }
                drainingPendingFrames.remove(channelId);
                if (queue.isEmpty()) {
                    pendingFrames.remove(channelId);
                    droppedFrames.remove(channelId);
                }
            }
        }

        int pendingFrameCountForTests() {
            int count = 0;
            for (java.util.ArrayDeque<JSONObject> queue : pendingFrames.values()) {
                count += queue.size();
            }
            return count;
        }

        long droppedFrameCountForTests(String channelId) {
            return droppedFrames.getOrDefault(channelId, 0L);
        }

        void sendChannelOpen(AndroidConnectionCommand command) {
            if (isRexChannelOptions(command.channelOptions)
                && !hasExactExistingRexIntent(command.channelOptions)) {
                rejectRexExactExistingIntent(command);
                return;
            }
            if (hasBlankExpectedSessionIdentity(command.channelOptions)) {
                rejectBlankExpectedSessionIdentity(command);
                return;
            }
            ChannelIntent existing = desiredChannels.get(command.channelId);
            if (existing != null && existing.opened
                && isMuxReady()
                && generation != null
                && sameChannelIdentity(
                    existing.sessionName, existing.options,
                    command.sessionName, command.channelOptions)) {
                drainPendingFrames(command.channelId);
                publishEvent(AndroidConnectionServiceEventEnvelope.channelOpened(
                    target.targetKey, generation, command.channelId,
                    existing.sessionName,
                    stateMachine == null ? AndroidConnectionServiceSnapshot.empty()
                        : stateMachine.readSnapshot()));
                refreshNotification();
                return;
            }
            // Close any stale channel for this session identity before opening
            // a new one. Reusing a different channelId caused the JS side to
            // receive CHANNEL_OPENED for an unregistered channelId, leaving the
            // session stuck in "opening" and blocking all input. Always open
            // with the exact requested channelId so the client mapping is 1:1.
            long lifecycleEpoch = nextChannelLifecycleEpoch.incrementAndGet();
            channelLifecycleEpochs.put(command.channelId, lifecycleEpoch);
            if (existing != null) {
                if (!sameChannelIdentity(existing.sessionName, existing.options,
                    command.sessionName, command.channelOptions)) {
                    removeChannelQueues(command.channelId, command.channelId);
                }
            }
            desiredChannels.put(command.channelId,
                new ChannelIntent(
                    command.channelId, command.sessionName, command.channelOptions, lifecycleEpoch));
            closeStaleChannelsForSession(
                command.channelId, command.sessionName, command.channelOptions);
            if (!isMuxReady()) {
                return;
            }
            sendChannelOpenFrame(command.channelId, command.sessionName, command.channelOptions, command);
        }



        private static String optionBackend(JSONObject options) {
            if (options == null) return "";
            String backend = options.optString("backend", "");
            return backend == null ? "" : backend.trim();
        }

        private static boolean isRexChannelOptions(JSONObject options) {
            return "rex".equals(optionBackend(options));
        }

        private static boolean hasExactExistingRexIntent(JSONObject options) {
            return optionExpectedSessionIdentity(options) != null
                && options != null && Boolean.TRUE.equals(options.opt("existingOnly"));
        }

        private static String optionExpectedSessionIdentity(JSONObject options) {
            if (options == null || !options.has("expectedSessionIdentity")) return null;
            Object value = options.opt("expectedSessionIdentity");
            if (!(value instanceof String)) return null;
            String normalized = ((String) value).trim();
            return normalized.isEmpty() ? null : normalized;
        }

        private static boolean hasBlankExpectedSessionIdentity(JSONObject options) {
            return options != null && options.has("expectedSessionIdentity")
                && optionExpectedSessionIdentity(options) == null;
        }

        private static boolean hasExactIdentity(
            JSONObject payload, String key, String expectedIdentity
        ) {
            Object value = payload.opt(key);
            if (!(value instanceof String)) {
                return false;
            }
            return expectedIdentity.equals(value);
        }

        private static String optionalString(JSONObject payload, String key) {
            Object value = payload == null ? null : payload.opt(key);
            return value instanceof String ? (String) value : null;
        }

        private void rejectBlankExpectedSessionIdentity(AndroidConnectionCommand command) {
            publishEvent(AndroidConnectionServiceEventEnvelope.commandRejected(
                command, "invalid-expected-session-identity",
                "expectedSessionIdentity must be a nonblank string"));
        }

        private void rejectRexExactExistingIntent(AndroidConnectionCommand command) {
            publishEvent(AndroidConnectionServiceEventEnvelope.commandRejected(
                command, "invalid-expected-session-identity",
                "Rex channel open requires a nonblank expectedSessionIdentity "
                    + "and existingOnly=true"));
        }

        private boolean sameChannelIdentity(
            String leftSession, JSONObject leftOptions,
            String rightSession, JSONObject rightOptions) {
            String leftNormalized = leftSession == null ? "" : leftSession.trim();
            String rightNormalized = rightSession == null ? "" : rightSession.trim();
            if (leftNormalized.isEmpty() || !leftNormalized.equals(rightNormalized)) {
                return false;
            }
            return optionBackend(leftOptions).equals(optionBackend(rightOptions))
                && java.util.Objects.equals(
                    optionExpectedSessionIdentity(leftOptions),
                    optionExpectedSessionIdentity(rightOptions));
        }

        private void closeStaleChannelsForSession(
            String channelId, String sessionName, JSONObject options) {
            String normalizedSessionName = sessionName == null ? "" : sessionName.trim();
            if (normalizedSessionName.isEmpty()) {
                return;
            }
            List<ChannelIntent> snapshotCopy;
            synchronized (desiredChannels) {
                snapshotCopy = new ArrayList<>(desiredChannels.values());
            }
            for (ChannelIntent channel : snapshotCopy) {
                if (channel.channelId.equals(channelId)
                    || !sameChannelIdentity(
                        channel.sessionName, channel.options,
                        normalizedSessionName, options)) {
                    continue;
                }
                java.util.ArrayDeque<JSONObject> queued = pendingFrames.remove(channel.channelId);
                sendCloseChannel(AndroidConnectionCommand.closeChannel(
                    target.targetKey, channel.channelId, "replaced-by-new-client-channel"));
                migratePendingFramesForReplacedChannel(channel.channelId, channelId, queued);
            }
        }

        private void sendChannelOpenFrame(String channelId, String sessionName, JSONObject options,
                                          AndroidConnectionCommand source) {
            try {
                JSONObject payload = new JSONObject().put("channelId", channelId).put("sessionName", sessionName);
                if (options != null) {
                    for (java.util.Iterator<String> keys = options.keys(); keys.hasNext(); ) {
                        String key = keys.next();
                        payload.put(key, options.get(key));
                    }
                }
                sendOrQueue(muxFrame("mux-channel-open", payload), channelId, source);
            } catch (JSONException error) {
                throw new IllegalArgumentException("channel-open serialization failed", error);
            }
        }

        private boolean isMuxReady() {
            return stateMachine != null && isConnectedState(stateMachine.readSnapshot().state);
        }

        private void replayDesiredChannels() {
            if (!isMuxReady()) {
                return;
            }
            synchronized (desiredChannels) {
                for (ChannelIntent channel : desiredChannels.values()) {
                    channel.opened = false;
                    channel.inputReady = false;
                    sendChannelOpenFrame(channel.channelId, channel.sessionName, channel.options, null);
                }
            }
        }


        void sendChannelMessage(String channelId, JSONObject message) {
            if (message == null) throw new IllegalArgumentException("channel message is required");
            try {
                sendOrQueue(
                    muxFrame("mux-channel-message", new JSONObject().put("channelId", channelId).put("message", message)),
                    channelId, AndroidConnectionCommand.channelMessage(target.targetKey, channelId, message), true);
            } catch (JSONException error) {
                transportFailure("channel-message", String.valueOf(error.getMessage()));
            }
        }

        void sendChannelBinary(String channelId, String dataBase64) {
            if (dataBase64 == null || dataBase64.isEmpty()) throw new IllegalArgumentException("channel binary data is required");
            sendOrQueue(buildBinaryFrame(channelId, dataBase64), channelId,
                AndroidConnectionCommand.channelBinary(target.targetKey, channelId, dataBase64), true);
        }

        void sendTargetMessage(String requestId, JSONObject message) {
            if (message == null) throw new IllegalArgumentException("target message is required");
            try {
                JSONObject payload = new JSONObject().put("message", message);
                if (nonEmpty(requestId)) payload.put("requestId", requestId.trim());
                sendOrQueue(muxFrame("mux-target-message", payload), null,
                    AndroidConnectionCommand.targetMessage(target.targetKey, requestId, message));
            } catch (JSONException error) {
                transportFailure("target-message", String.valueOf(error.getMessage()));
            }
        }
        void sendCloseChannel(AndroidConnectionCommand command) {
            retireChannel(command.channelId, command.reason, "closed", true, command);
        }

        private void retireChannel(
            String channelId, String reason, String code, boolean sendCloseFrame,
            AndroidConnectionCommand closeSource
        ) {
            String rawChannelId = channelId;
            channelId = channelId == null ? null : channelId.trim();
            boolean preserveHibernatedChannel = !sendCloseFrame && "no_body_demand".equals(code);
            ChannelIntent existing = preserveHibernatedChannel
                ? desiredChannels.get(rawChannelId)
                : desiredChannels.remove(rawChannelId);
            if (existing == null) {
                return;
            }
            if (preserveHibernatedChannel) {
                existing.opened = false;
                existing.inputReady = false;
            }
            if (channelId != null && !channelId.isEmpty()) {
                channelLifecycleEpochs.put(channelId, nextChannelLifecycleEpoch.incrementAndGet());
            }
            removeChannelQueues(rawChannelId, channelId);
            stateMachine.dispatch(AndroidConnectionServiceEvent.channelClosed(
                generation, rawChannelId, reason),
                System.currentTimeMillis());
            publishEvent(AndroidConnectionServiceEventEnvelope.channelClosed(
                target.targetKey, generation, rawChannelId, reason, code));
            if (!sendCloseFrame || !isMuxReady()) return;
            try {
                sendOrQueue(
                    muxFrame("mux-channel-close", new JSONObject().put("channelId", rawChannelId).put("reason", reason)),
                    rawChannelId, closeSource);
            } catch (JSONException error) {
                throw new IllegalArgumentException("channel-close serialization failed", error);
            }
        }

        private void scheduleBackoff() {
            if (stopped || backoffPending) {
                return;
            }
            backoffPending = true;
            final long scheduledBackoffGen = ++backoffTimerGeneration;
            long delay = computeBackoffDelayMs(backoffIndex);
            backoffIndex += 1;
            nextRetryAt = System.currentTimeMillis() + delay;
            workerHandler.postDelayed(() -> {
                if (stopped || !backoffPending || scheduledBackoffGen != backoffTimerGeneration) {
                    return;
                }
                backoffPending = false;
                AndroidConnectionServiceSnapshot current = stateMachine == null
                    ? AndroidConnectionServiceSnapshot.empty() : stateMachine.readSnapshot();
                if (current.state != AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT) {
                    return;
                }
                stateMachine.dispatch(AndroidConnectionServiceEvent.backoffTimerFired(
                    System.currentTimeMillis()), System.currentTimeMillis());
                startAttempt();
            }, delay);
        }

        private void scheduleBackoffReset() {
            final String expectedGeneration = generation;
            if (expectedGeneration == null) {
                return;
            }
            workerHandler.postDelayed(() -> {
                if (!stopped && expectedGeneration.equals(generation)) {
                    backoffIndex = 0;
                }
            }, HEARTBEAT_INTERVAL_MS);
        }

        private List<RouteCandidateDiagnostic> ensureRouteDiagnostics() {
            if (routeDiagnostics == null) {
                routeDiagnostics = new ArrayList<>();
            }
            return routeDiagnostics;
        }

        private void injectRouteDiagnostics() {
            if (stateMachine == null) return;
            if (routeDiagnostics == null) routeDiagnostics = new ArrayList<>();
            stateMachine.injectRouteDiagnostics(
                diagnosticsToSnapshot(new ArrayList<>()));
        }

        private void transportFailure(String code, String message) {
            transportFailure(code, message, null);
        }

        private boolean canPublishTransportFlow() {
            if (stateMachine == null || generation == null) {
                return false;
            }
            if (stateMachine.readSnapshot().transportFlow != null || isMuxReady()) {
                return true;
            }
            AndroidRtcTransportBackend currentRtc = rtcBackend;
            return currentRtc != null && currentRtc.isOpen();
        }

        private void publishCurrentTransportFlow(long sampledAt) {
            if (!canPublishTransportFlow()) {
                return;
            }
            AndroidRtcTransportBackend currentRtc = socket == null ? rtcBackend : null;
            long nativeBufferedBytes = currentRtc != null ? currentRtc.bufferedAmount() : 0L;
            publishTransportFlow(nativeBufferedBytes, sampledAt);
        }

        void handleRtcFlowChanged(long bufferedBytes, long sampledAt) {
            long aggregateBufferedBytes = rtcBackend != null ? rtcBackend.bufferedAmount() : bufferedBytes;
            boolean bulkOwned = sendRetryPending && AndroidRtcTransportBackend.LANE_BULK.equals(retryPendingLane);
            long ownerLaneBuffered = rtcBackend != null
                ? rtcBackend.bufferedAmount(bulkOwned ? AndroidRtcTransportBackend.LANE_BULK : AndroidRtcTransportBackend.LANE_CONTROL)
                : bufferedBytes;
            AndroidRouteDecisionEngine.RtcFlowDrainAction flowAction =
                AndroidRouteDecisionEngine.decideRtcFlowDrain(
                    sendStalled, sendStalledBufferedBytes, aggregateBufferedBytes,
                    congestionDraining, ownerLaneBuffered, sendRetryPending,
                    SEND_FLOW_HIGH_WATER_BYTES, SEND_FLOW_LOW_WATER_BYTES);
            if (flowAction == AndroidRouteDecisionEngine.RtcFlowDrainAction.UNSTALL_CLEAR_DRAIN_AND_RESUME
                || flowAction == AndroidRouteDecisionEngine.RtcFlowDrainAction.UNSTALL_AND_RESUME
                || flowAction == AndroidRouteDecisionEngine.RtcFlowDrainAction.UNSTALL_CLEAR_DRAIN_HOLD_RETRY
                || flowAction == AndroidRouteDecisionEngine.RtcFlowDrainAction.UNSTALL_HOLD_RETRY) {
                sendStalled = false;
                sendStalledBufferedBytes = -1L;
            }
            if (flowAction == AndroidRouteDecisionEngine.RtcFlowDrainAction.UNSTALL_CLEAR_DRAIN_AND_RESUME
                || flowAction == AndroidRouteDecisionEngine.RtcFlowDrainAction.UNSTALL_CLEAR_DRAIN_HOLD_RETRY
                || flowAction == AndroidRouteDecisionEngine.RtcFlowDrainAction.CLEAR_DRAIN_ONLY) {
                congestionDraining = false;
            }
            publishTransportFlow(aggregateBufferedBytes, sampledAt);
            if (flowAction == AndroidRouteDecisionEngine.RtcFlowDrainAction.UNSTALL_CLEAR_DRAIN_AND_RESUME
                || flowAction == AndroidRouteDecisionEngine.RtcFlowDrainAction.UNSTALL_AND_RESUME) {
                resumeStalledSend();
            }
        }

        private static long utf8ByteLength(String text) {
            if (text == null || text.isEmpty()) {
                return 0L;
            }
            long bytes = 0L;
            int len = text.length();
            for (int i = 0; i < len; i += 1) {
                char ch = text.charAt(i);
                if (ch < 0x80) {
                    bytes += 1L;
                } else if (ch < 0x800) {
                    bytes += 2L;
                } else if (Character.isHighSurrogate(ch) && i + 1 < len && Character.isLowSurrogate(text.charAt(i + 1))) {
                    bytes += 4L;
                    i += 1;
                } else {
                    bytes += 3L;
                }
            }
            return bytes;
        }

        private void publishTransportFlow(long nativeBufferedBytes, long sampledAt) {
            if (stateMachine == null) {
                return;
            }
            long serviceQueuedBytes = 0L;
            long serviceQueuedFrames = 0L;
            for (java.util.ArrayDeque<JSONObject> queue : pendingFrames.values()) {
                serviceQueuedFrames += queue.size();
                for (JSONObject queued : queue) {
                    serviceQueuedBytes += queued == null ? 0L : utf8ByteLength(queued.toString());
                }
            }
            for (DeferredSend deferred : retryDeferredFrames) {
                if (deferred == null || deferred.frame == null) {
                    continue;
                }
                serviceQueuedFrames += 1L;
                serviceQueuedBytes += utf8ByteLength(deferred.frame.toString());
            }
            boolean backpressured = nativeBufferedBytes >= SEND_FLOW_HIGH_WATER_BYTES;
            stateMachine.dispatch(AndroidConnectionServiceEvent.transportFlowChanged(
                generation, nativeBufferedBytes, serviceQueuedBytes, serviceQueuedFrames,
                backpressured, sendStalled, sampledAt), sampledAt);
        }

        private void transportFailure(String code, String message, RouteCandidateDiagnostic failed) {
            transportFailure(code, message, failed, false);
        }

        private void transportFailure(
            String code,
            String message,
            RouteCandidateDiagnostic failed,
            boolean immediateReconnect
        ) {
            if (stopped || generation == null) {
                return;
            }
            cancelForegroundResumeProbeTimeout();
            cancelNetworkTransitionProbeTimeout();
            cancelAttemptWatchdog();
            long nowMillis = System.currentTimeMillis();
            if (committedCandidate != null && committedCandidate.candidate != null
                && committedCandidate.candidate.path != null) {
                routeProfileStore.recordFailure(
                    target.targetKey, committedCandidate.candidate.path, networkEpoch, nowMillis);
            }
            if (physicalErrorFirstAtMillis == 0L) {
                physicalErrorFirstAtMillis = nowMillis;
            }
            stopStandby();
            closeQuietly(socket);
            socket = null;
            closeRtcQuietly();
            closeUncommittedCandidates("transport-failure",
                committedCandidate == null ? null : committedCandidate.candidateId);
            if (!sendRetryPending && !retryDeferredFrames.isEmpty()) {
                parkCurrentAndDeferredForReconnect(null);
            }
            String failedGeneration = generation;
            generation = null;
            congestionDraining = false;
            sendStalled = false;
            sendStalledBufferedBytes = -1L;
            AndroidConnectionServiceSnapshot snapshot = stateMachine == null
                ? AndroidConnectionServiceSnapshot.empty() : stateMachine.readSnapshot();
            List<AndroidConnectionServiceSnapshot.RouteDiagnostic> diagnostics =
                diagnosticsToSnapshot(snapshot.routeDiagnostics);
            stateMachine.dispatch(AndroidConnectionServiceEvent.transportFailure(
                failedGeneration, message, diagnostics), nowMillis);
            if (!physicalErrorProjected
                && nowMillis - physicalErrorFirstAtMillis >= PHYSICAL_ERROR_DEBOUNCE_MS) {
                physicalErrorProjected = true;
                publishPhysicalError(code, message);
            }
            if (immediateReconnect) {
                if (httpClient != null) {
                    httpClient.connectionPool().evictAll();
                }
                fireImmediateReconnectFromBackoff();
            } else {
                scheduleBackoff();
            }
        }

        private boolean isConnectingState() {
            return stateMachine != null
                && stateMachine.readSnapshot().state
                    == AndroidConnectionServiceSnapshot.State.CONNECTING;
        }

        private void fireImmediateReconnectFromBackoff() {
            backoffIndex = 0;
            backoffPending = false;
            backoffTimerGeneration += 1;
            stateMachine.dispatch(AndroidConnectionServiceEvent.backoffTimerFired(
                System.currentTimeMillis()), System.currentTimeMillis());
            startAttempt();
        }

        private boolean hasDirectIpEndpoint() {
            if (target == null) return false;
            if (AndroidRouteHostFacts.nonEmpty(target.lanHost)) return true;
            if (target.lanHosts != null) {
                for (String host : target.lanHosts) {
                    if (AndroidRouteHostFacts.nonEmpty(host)) return true;
                }
            }
            if (AndroidRouteHostFacts.nonEmpty(target.ipv4Host)) return true;
            if (AndroidRouteHostFacts.nonEmpty(target.ipv6Host)) return true;
            return AndroidRouteHostFacts.nonEmpty(target.bridgeHost)
                && !AndroidRouteHostFacts.isLikelyTailscale(target.bridgeHost);
        }

        void retireForNetworkChange(String reason) {
            if (stopped) return;
            networkEpoch += 1L;
            closeCurrent(reason);
            boolean inBackoff = stateMachine != null
                && stateMachine.readSnapshot().state == AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT;
            AndroidRouteDecisionEngine.NetworkRetireAction action =
                AndroidRouteDecisionEngine.decideNetworkRetireAction(
                    reason, generation != null, inBackoff,
                    networkCallback != null, activeDefaultNetwork != null,
                    hasDirectIpEndpoint());
            if (action == AndroidRouteDecisionEngine.NetworkRetireAction.IMMEDIATE_RECONNECT_FROM_BACKOFF) {
                fireImmediateReconnectFromBackoff();
                return;
            }
            if (action == AndroidRouteDecisionEngine.NetworkRetireAction.START_OR_CONTINUE_IDLE) {
                startOrContinue();
                return;
            }
            if (!sendRetryPending && !retryDeferredFrames.isEmpty()) {
                parkCurrentAndDeferredForReconnect(null);
            }
            String failedGeneration = generation;
            generation = null;
            congestionDraining = false;
            sendStalled = false;
            sendStalledBufferedBytes = -1L;
            AndroidConnectionServiceSnapshot currentSnapshot = stateMachine == null
                ? AndroidConnectionServiceSnapshot.empty() : stateMachine.readSnapshot();
            stateMachine.dispatch(AndroidConnectionServiceEvent.transportFailure(
                failedGeneration, reason, diagnosticsToSnapshot(currentSnapshot.routeDiagnostics)),
                System.currentTimeMillis());
            if (action == AndroidRouteDecisionEngine.NetworkRetireAction.FAIL_AND_IMMEDIATE_RECONNECT) {
                fireImmediateReconnectFromBackoff();
            } else if (action == AndroidRouteDecisionEngine.NetworkRetireAction.FAIL_AND_PARK_OFFLINE) {
                backoffIndex = 0;
                backoffPending = false;
                backoffTimerGeneration += 1;
            } else {
                scheduleBackoff();
            }
        }

        private List<AndroidConnectionServiceSnapshot.RouteDiagnostic> diagnosticsToSnapshot(
            List<AndroidConnectionServiceSnapshot.RouteDiagnostic> existing) {
            List<AndroidConnectionServiceSnapshot.RouteDiagnostic> diagnostics = existing == null
                ? new ArrayList<>() : new ArrayList<>(existing);
            if (routeDiagnostics == null) {
                return diagnostics;
            }
            for (RouteCandidateDiagnostic diagnostic : routeDiagnostics) {
                diagnostics = diagnostic.toJson(diagnostics);
            }
            return diagnostics;
        }

        private void retireFatalGeneration(String code, String message, boolean auth) {
            if (stopped || generation == null) return;
            cancelForegroundResumeProbeTimeout();
            cancelNetworkTransitionProbeTimeout();
            cancelAttemptWatchdog();
            stopStandby();
            closeQuietly(socket);
            socket = null;
            closeRtcQuietly();
            String failedGeneration = generation;
            generation = null;
            congestionDraining = false;
            sendStalled = false;
            sendStalledBufferedBytes = -1L;
            stateMachine.dispatch(auth
                ? AndroidConnectionServiceEvent.authenticationFailure(failedGeneration, message)
                : AndroidConnectionServiceEvent.terminalFailure(failedGeneration, message),
                System.currentTimeMillis());
            publishPhysicalError(code, message);
        }

        private void terminalFailure(String code, String message) { retireFatalGeneration(code, message, false); }
        private void authFailure(String code, String message) { retireFatalGeneration(code, message, true); }

        private void publishServerFrame(AndroidConnectionServiceServerFrameEvent.Kind kind, JSONObject payload) {
            publishEvent(AndroidConnectionServiceEventEnvelope.serverFrame(
                new AndroidConnectionServiceServerFrameEvent.Builder(kind)
                    .targetKey(target.targetKey)
                    .generation(generation)
                    .receivedAt(System.currentTimeMillis())
                    .payload(payload)
                    .build()));
        }

        private void resetAttemptState() {
            cancelForegroundResumeProbeTimeout();
            cancelNetworkTransitionProbeTimeout();
            cancelAttemptWatchdog();
            attemptStartedAt = 0L;
            closeUncommittedCandidates("reset-attempt",
                committedCandidate == null ? null : committedCandidate.candidateId);
            generation = null;
            socket = null;
            rtcBackend = null;
            congestionDraining = false;
            sendStalled = false;
            sendStalledBufferedBytes = -1L;
            activeRtcCandidate = null;
            backoffIndex = 0;
            backoffPending = false;
            backoffTimerGeneration += 1;
            heartbeatMisses = 0;
            lastPingAt = 0L;
            nextRetryAt = 0L;
            if (stateMachine != null) {
                stateMachine = null;
            }
        }

        void close(String reason) {
            stopped = true;
            cancelForegroundResumeProbeTimeout();
            cancelNetworkTransitionProbeTimeout();
            cancelAttemptWatchdog();
            attemptStartedAt = 0L;
            stopStandby();
            backoffPending = false;
            backoffTimerGeneration += 1;
            closeUncommittedCandidates("service-close",
                committedCandidate == null ? null : committedCandidate.candidateId);
            desiredChannels.clear();
            pendingFrames.clear();
            retryDeferredFrames.clear();
            droppedFrames.clear();
            closeQuietly(socket);
            socket = null;
            closeRtcQuietly();
            generation = null;
            congestionDraining = false;
            sendStalled = false;
            sendStalledBufferedBytes = -1L;
        }

        synchronized void setTestRouteDiagnostics(List<RouteCandidateDiagnostic> diagnostics) {
            routeDiagnostics = diagnostics;
        }

        synchronized List<RouteCandidateDiagnostic> testRouteDiagnostics() {
            return routeDiagnostics;
        }

        private void closeCurrent(String reason) {
            lastServerActivitySnapshotAt = 0L;
            cancelForegroundResumeProbeTimeout();
            cancelNetworkTransitionProbeTimeout();
            cancelDeferredCommit(true, reason);
            stopStandby();
            closeUncommittedCandidates(reason, committedCandidate == null ? null : committedCandidate.candidateId);
            WebSocket current = socket;
            socket = null;
            closeSocketQuietly(current, reason);
            closeRtcQuietly();
        }

        private void closeRtcQuietly() {
            AndroidRtcTransportBackend current = rtcBackend;
            rtcBackend = null;
            activeRtcCandidate = null;
            if (current != null) current.closeQuietly("service close");
            for (AndroidRtcTransportBackend pending : candidateRtcBackends.values()) {
                if (pending != null && pending != current) pending.closeQuietly("service close");
            }
            candidateRtcBackends.clear();
        }

        private void closeSocketQuietly(WebSocket webSocket, String reason) {
            if (webSocket == null) return;
            try {
                webSocket.close(1000, reason);
            } catch (RuntimeException ignored) {
                webSocket.cancel();
            }
        }

        private void closeQuietly(WebSocket webSocket) { closeSocketQuietly(webSocket, "service-close"); }

        AndroidConnectionServiceSnapshot snapshot() {
            return stateMachine == null
                ? AndroidConnectionServiceSnapshot.empty()
                : stateMachine.readSnapshot();
        }

        final class ChannelIntent {
            final String channelId;
            final String sessionName;
            final JSONObject options;
            final long lifecycleEpoch;
            volatile boolean opened;
            volatile boolean inputReady;

            ChannelIntent(String channelId, String sessionName, JSONObject options, long lifecycleEpoch) {
                this.channelId = channelId;
                this.sessionName = sessionName;
                this.options = options;
                this.lifecycleEpoch = lifecycleEpoch;
                this.opened = false;
                this.inputReady = false;
            }
        }

        private static final java.util.concurrent.atomic.AtomicLong
            nextChannelLifecycleEpoch = new java.util.concurrent.atomic.AtomicLong();

        boolean hasNotificationChannel(String channelId) {
            ChannelIntent channel = desiredChannels.get(channelId);
            return channel != null && channel.opened && isMuxReady();
        }

        private static final class RouteCandidate {
            final String path;
            final String url;
            final boolean rtc;
            final String signalUrl;
            final JSONArray iceServers;
            final String iceTransportPolicy;

            RouteCandidate(String path, String url) {
                this(path, url, false, null, null, null);
            }

            RouteCandidate(String path, String url, boolean rtc, String signalUrl,
                           JSONArray iceServers, String iceTransportPolicy) {
                this.path = path;
                this.url = url;
                this.rtc = rtc;
                this.signalUrl = signalUrl;
                this.iceServers = iceServers;
                this.iceTransportPolicy = iceTransportPolicy;
            }
        }

        private static String resolvedRelayTransportFor(RouteCandidate candidate) {
            if (candidate == null) {
                return null;
            }
            if ("ws-relay".equals(candidate.path)) {
                return "ws-relay";
            }
            return candidate.rtc ? RTC_RELAY_TRANSPORT_TABLE.get(candidate.path) : null;
        }

        private static String endpointFor(RouteCandidate candidate) {
            if (candidate == null) {
                return null;
            }
            String url = candidate.rtc ? candidate.signalUrl : candidate.url;
            if (url == null || url.trim().isEmpty()) {
                return null;
            }
            try {
                URI uri = new URI(url);
                if (uri.getHost() == null || uri.getHost().trim().isEmpty()) {
                    return null;
                }
                return uri.getPort() >= 0 ? uri.getHost() + ":" + uri.getPort() : uri.getHost();
            } catch (URISyntaxException error) {
                Log.d(TAG, "invalid resolved endpoint url: " + error.getMessage());
                return null;
            }
        }

        private final class RouteCandidateDiagnostic {
            final String candidateId;
            final String path;
            final String endpoint;
            final RouteCandidate candidate;
            long startedAt;
            long endedAt;
            boolean done;
            boolean selected;
            String failureCode;
            String failureMessage;

            RouteCandidateDiagnostic(RouteCandidate candidate) {
                this.candidateId = (candidate.rtc ? "rtc:" : "ws:") + candidate.path + ":" + target.targetKey;
                this.path = candidate.path;
                this.endpoint = endpointFor(candidate);
                this.candidate = candidate;
                this.startedAt = System.currentTimeMillis();
            }

            void fail(String code, String message, long nowMillis) {
                if (done) return;
                endedAt = nowMillis;
                failureCode = code;
                failureMessage = message;
                done = true;
            }

            void succeed(long nowMillis) {
                if (done) return;
                endedAt = nowMillis;
                done = true;
            }

            List<AndroidConnectionServiceSnapshot.RouteDiagnostic> toJson(List<AndroidConnectionServiceSnapshot.RouteDiagnostic> existing) {
                Long elapsedMs = done ? endedAt - startedAt : null;
                AndroidConnectionServiceSnapshot.RouteDiagnostic diagnostic = new AndroidConnectionServiceSnapshot.RouteDiagnostic(
                    candidateId, path, endpoint, done ?
                        (failureCode == null ? "connected" : failureMessage) : "connecting",
                    startedAt, done ? endedAt : null, elapsedMs, selected && failureCode == null, failureCode);
                if (existing == null) existing = new ArrayList<>();
                for (int i = 0; i < existing.size(); i++) {
                    if (existing.get(i).candidateId.equals(candidateId)) {
                        existing.set(i, diagnostic);
                        return existing;
                    }
                }
                existing.add(diagnostic);
                return existing;
            }
        }
    }

    private static boolean isConnectedState(AndroidConnectionServiceSnapshot.State state) {
        return state == AndroidConnectionServiceSnapshot.State.MUX_READY
            || state == AndroidConnectionServiceSnapshot.State.CHANNELS_READY
            || state == AndroidConnectionServiceSnapshot.State.HEALTHY;
    }

    private static boolean nonEmpty(String value) { return AndroidRouteDecisionEngine.nonEmpty(value); }

    private static boolean isAuthCloseCode(int code) {
        return code == 4001 || code == 4003 || code == 4401 || code == 4403
            || code == 401 || code == 403;
    }

    static boolean isAuthRtcClose(int code, String reason) {
        return isAuthCloseCode(code) || isAuthLikeReason(reason);
    }

    private static boolean isAuthLikeReason(String reason) {
        if (reason == null || reason.trim().isEmpty()) {
            return false;
        }
        return reason.toLowerCase(Locale.ROOT).matches(
            ".*(unauthorized|forbidden|token.*invalid|auth.*fail).*");
    }



    private static boolean isLikelyIpv6(String host) { return AndroidRouteDecisionEngine.isLikelyIpv6(host); }

    static void resetForTests() {
        synchronized (LISTENER_LOCK) {
            STATIC_LISTENERS.clear();
            LAST_SNAPSHOTS.clear();
        }
    }

    static AndroidConnectionServiceSnapshot lastSnapshotForTests(String targetKey) {
        if (targetKey == null || targetKey.trim().isEmpty()) {
            return AndroidConnectionServiceSnapshot.empty();
        }
        AndroidConnectionServiceSnapshot snapshot = LAST_SNAPSHOTS.get(targetKey.trim());
        return snapshot == null ? AndroidConnectionServiceSnapshot.empty() : snapshot;
    }

    static void registerListenerForTests(AndroidConnectionServiceListener listener) {
        synchronized (LISTENER_LOCK) {
            if (!STATIC_LISTENERS.contains(listener)) {
                STATIC_LISTENERS.add(listener);
            }
        }
    }

    static void unregisterListenerForTests(AndroidConnectionServiceListener listener) {
        synchronized (LISTENER_LOCK) {
            STATIC_LISTENERS.remove(listener);
        }
    }

    static JSONArray snapshotListenersForTests() throws JSONException {
        JSONArray out = new JSONArray();
        synchronized (LISTENER_LOCK) {
            for (AndroidConnectionServiceListener listener : STATIC_LISTENERS) {
                out.put(listener.toString());
            }
        }
        return out;
    }
}
