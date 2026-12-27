package com.zterm.android;

import android.Manifest;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.projection.MediaProjection;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.view.Display;
import android.view.Surface;
import android.view.WindowManager;
import androidx.core.content.ContextCompat;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.locks.LockSupport;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.webrtc.AudioSource;
import org.webrtc.AudioTrack;
import org.webrtc.DataChannel;
import org.webrtc.DefaultVideoDecoderFactory;
import org.webrtc.DefaultVideoEncoderFactory;
import org.webrtc.EglBase;
import org.webrtc.EncodedImage;
import org.webrtc.IceCandidate;
import org.webrtc.JavaI420Buffer;
import org.webrtc.MediaConstraints;
import org.webrtc.MediaStream;
import org.webrtc.MediaStreamTrack;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RTCStats;
import org.webrtc.RTCStatsReport;
import org.webrtc.RtpCapabilities;
import org.webrtc.RtpParameters;
import org.webrtc.RtpReceiver;
import org.webrtc.RtpSender;
import org.webrtc.RtpTransceiver;
import org.webrtc.ScreenCapturerAndroid;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoCodecInfo;
import org.webrtc.VideoCodecStatus;
import org.webrtc.VideoEncoder;
import org.webrtc.audio.JavaAudioDeviceModule;
import org.webrtc.VideoEncoderFactory;
import org.webrtc.VideoFrame;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;

/**
 * Tier 0 Android Media Host engine implementing the {@code zterm-media-rs} IPC
 * contract over {@link AndroidMediaIpcServer}.
 *
 * Shares a single {@code ScreenCapturerAndroid} / {@code VideoSource} / hardware
 * {@code MediaCodec} encoder pool across multiple viewing {@code PeerConnection}
 * subscribers, and gates all remote inputs and {@code remote-cu-*} write actions
 * through {@link AndroidInputLeaseManager}.
 */
final class AndroidMediaHostEngine implements AndroidMediaIpcServer.Handler {
    private static final String TAG = "ZTermMediaHostEngine";
    private static final String TARGET_DISPLAY_ID = "display:0";
    private static final int DEFAULT_FPS = 60;
    private static final int DEFAULT_MAX_BITRATE_BPS = 12_000_000;
    private static final int DEFAULT_RELAY_MAX_BITRATE_BPS = 2_500_000;
    private static final int MIN_INITIAL_DIRECT_BITRATE_BPS = 8_000_000;
    private static final int MIN_INITIAL_RELAY_BITRATE_BPS = 1_500_000;
    private static final int MIN_PASSTHROUGH_BITRATE_BPS = 500_000;
    private static final int MAX_RELAY_BITRATE_BPS = 4_000_000;
    private static final int MAX_DIRECT_BITRATE_BPS = 20_000_000;
    private static final long KEYFRAME_REQUEST_MIN_INTERVAL_MS = 150L;
    static final long CACHED_IDR_MAX_AGE_MS = 1_500L;
    static final int READER_BACKLOG_DROP_BYTES = 48 * 1024;
    private static final long PTS_REANCHOR_MAX_FORWARD_US = 10_000_000L;
    private static final int AUDIO_SAMPLE_RATE = 48_000;
    private static final int AUDIO_CHANNELS = 2;
    private static final long AUDIO_PACE_INTERVAL_NS = 10_000_000L;
    private static final int DIRECT_BUFFER_POOL_SIZE = 8;
    private static final int DIRECT_BUFFER_MIN_BYTES = 64 * 1024;
    private static final int DIRECT_BUFFER_MAX_POOLED_BYTES = 2 * 1024 * 1024;
    private static final ArrayBlockingQueue<ByteBuffer> DIRECT_BUFFER_POOL =
        new ArrayBlockingQueue<>(DIRECT_BUFFER_POOL_SIZE);

    private final Context appContext;
    private final AndroidInputLeaseManager leaseManager;
    private final AndroidPrivilegedWorkerClient workerClient;
    private final AndroidUnlockManager unlockManager;
    private final Runnable statusChangedCallback;

    private final Object captureLock = new Object();
    private EglBase eglBase;
    private PeerConnectionFactory peerConnectionFactory;
    private JavaAudioDeviceModule audioDeviceModule;
    private AudioSource sharedAudioSource;
    private AudioTrack sharedAudioTrack;
    private final AndroidHostAudioPcmRing hostAudioPcmRing = new AndroidHostAudioPcmRing();
    private final AtomicLong nextAudioPaceNs = new AtomicLong(0L);
    private SurfaceTextureHelper surfaceTextureHelper;
    private ScreenCapturerAndroid screenCapturer;
    private VideoSource videoSource;
    private VideoTrack sharedVideoTrack;
    private String sharedCaptureSource = "AndroidMediaProjection";
    private final AtomicBoolean privilegedCapturerRunning = new AtomicBoolean(false);
    private final AtomicBoolean privilegedH264Active = new AtomicBoolean(false);
    private final AtomicBoolean passthroughToI420Warned = new AtomicBoolean(false);
    private final AtomicBoolean adaptiveDisplayOverrideActive = new AtomicBoolean(false);
    private final Object displayRelayoutLock = new Object();
    private int physicalDisplayWidth = 0;
    private int physicalDisplayHeight = 0;
    private final Object privilegedFrameDeliveryLock = new Object();
    private Thread privilegedCapturerThread = null;
    private Thread privilegedPacerThread = null;
    private AndroidPrivilegedWorkerClient.H264StreamConnection h264StreamConn = null;
    private volatile byte[] cachedH264ConfigBytes = null;
    private volatile CachedIdrFrame cachedLastIdr = null;
    private final PtsAnchor h264PtsAnchor = new PtsAnchor();
    private volatile DisplayGeometry cachedDisplayGeometry = null;
    private DisplayManager.DisplayListener displayListener = null;
    private final Object displayListenerLock = new Object();
    private volatile long lastBitrateControlAtMs = 0L;
    private final AtomicLong h264StreamGeneration = new AtomicLong(0L);
    private final AtomicBoolean pendingKeyframeControl = new AtomicBoolean(false);
    private final java.util.concurrent.atomic.AtomicInteger pendingBitrateControlBps =
        new java.util.concurrent.atomic.AtomicInteger(0);
    private final AtomicBoolean h264ControlDispatchScheduled = new AtomicBoolean(false);
    private final ExecutorService h264ControlExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "zterm-h264-ctrl");
        t.setDaemon(true);
        return t;
    });
    private JavaI420Buffer latestPrivilegedBuffer = null;
    private final Object nonRootDimLock = new Object();
    private Integer savedNonRootBrightnessMode = null;
    private Integer savedNonRootBrightness = null;
    private boolean nonRootDimActive = false;
    private PowerManager.WakeLock nonRootDimWakeLock = null;
    private int captureWidth = 0;
    private int captureHeight = 0;
    private int captureFps = DEFAULT_FPS;
    private String streamPreference = "quality";

    private final Map<String, StreamSession> activeStreams = new ConcurrentHashMap<>();
    private final Map<String, float[]> activeScrollTouchPoints = new ConcurrentHashMap<>();
    private final Map<Integer, float[]> activeA11yPointerStarts = new ConcurrentHashMap<>();
    private final Map<String, QueuedPointerMove> pendingPointerMoves = new ConcurrentHashMap<>();
    private final Map<Long, AndroidMediaIpcServer.ReplySender> audioSubscribers = new ConcurrentHashMap<>();
    private final AtomicBoolean audioCaptureRunning = new AtomicBoolean(false);
    private Thread audioCaptureThread = null;
    private MediaProjection audioProjection = null;
    private AndroidPrivilegedWorkerClient.AudioStreamConnection privilegedAudioConn = null;
    private volatile String activeAudioRouteMode = "remote-mute-host";
    private volatile boolean activeAudioMuteHost = true;
    private final ExecutorService dcInputExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "zterm-dc-input");
        t.setDaemon(true);
        return t;
    });
    private final java.util.concurrent.ScheduledExecutorService imeMonitor =
        java.util.concurrent.Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "zterm-ime-monitor");
            t.setDaemon(true);
            return t;
        });
    private final AtomicBoolean lastKnownImeShown = new AtomicBoolean(false);
    private final AtomicBoolean imeProbeInFlight = new AtomicBoolean(false);
    private volatile java.util.concurrent.ScheduledFuture<?> imePollFuture = null;

    private static final class StreamSession {
        final String streamId;
        final String requestId;
        final String targetId;
        final long connId;
        final AndroidMediaIpcServer.ReplySender reply;
        PeerConnection peerConnection;
        RtpSender videoSender;
        RtpSender audioSender;
        volatile DataChannel audioDataChannel;
        volatile DataChannel inputDataChannel;
        volatile DataChannel fastInputDataChannel;
        final AtomicLong framesSent = new AtomicLong(0L);
        volatile boolean selectedRelayPair = false;
        volatile boolean selectedLanDirect = false;
        volatile boolean remoteDescriptionSet = false;
        final List<IceCandidate> pendingRemoteIceCandidates = new ArrayList<>();
        int width;
        int height;
        int fps;
        int maxBitrateBps;
        final boolean relayOnly;

        StreamSession(
            String streamId,
            String requestId,
            String targetId,
            long connId,
            AndroidMediaIpcServer.ReplySender reply,
            int width,
            int height,
            int fps,
            int maxBitrateBps,
            boolean relayOnly
        ) {
            this.streamId = streamId;
            this.requestId = requestId;
            this.targetId = targetId;
            this.connId = connId;
            this.reply = reply;
            this.width = width;
            this.height = height;
            this.fps = fps;
            this.maxBitrateBps = maxBitrateBps;
            this.relayOnly = relayOnly;
        }
    }

    static final class PtsAnchor {
        private long generation = -1L;
        private long basePtsUs = 0L;
        private long baseSystemNs = 0L;
        private long lastPtsUs = 0L;

        synchronized void reset() {
            generation = -1L;
            basePtsUs = 0L;
            baseSystemNs = 0L;
            lastPtsUs = 0L;
        }

        synchronized long resolveCaptureTimeNs(long ptsUs, long streamGeneration, long nowNs) {
            if (ptsUs < 0L) {
                return nowNs;
            }
            if (streamGeneration != generation
                || ptsUs < lastPtsUs
                || (ptsUs - lastPtsUs) > PTS_REANCHOR_MAX_FORWARD_US) {
                generation = streamGeneration;
                basePtsUs = ptsUs;
                baseSystemNs = nowNs;
                lastPtsUs = ptsUs;
                return nowNs;
            }
            lastPtsUs = ptsUs;
            return baseSystemNs + ((ptsUs - basePtsUs) * 1_000L);
        }
    }

    static final class CachedIdrFrame {
        final byte[] annexB;
        final int width;
        final int height;
        final long generation;
        final long createdAtMs;

        CachedIdrFrame(byte[] annexB, int width, int height, long generation) {
            this(annexB, width, height, generation, System.currentTimeMillis());
        }

        CachedIdrFrame(byte[] annexB, int width, int height, long generation, long createdAtMs) {
            this.annexB = annexB;
            this.width = width;
            this.height = height;
            this.generation = generation;
            this.createdAtMs = createdAtMs;
        }

        boolean matches(int expectedWidth, int expectedHeight, long expectedGeneration) {
            return annexB != null && annexB.length > 0
                && width == expectedWidth
                && height == expectedHeight
                && generation == expectedGeneration;
        }

        boolean isFresh(long nowMs, long maxAgeMs) {
            return nowMs >= createdAtMs && (nowMs - createdAtMs) <= maxAgeMs;
        }
    }

    private static final class QueuedPointerMove {
        final StreamSession session;
        final JSONObject control;
        final JSONObject payload;

        QueuedPointerMove(StreamSession session, JSONObject control, JSONObject payload) {
            this.session = session;
            this.control = control;
            this.payload = payload;
        }
    }

    private static final class DisplayGeometry {
        final int width;
        final int height;
        final int rotationDeg;

        DisplayGeometry(int width, int height, int rotationDeg) {
            this.width = width;
            this.height = height;
            this.rotationDeg = rotationDeg;
        }
    }

    AndroidMediaHostEngine(Context context, AndroidInputLeaseManager leaseManager, Runnable statusChangedCallback) {
        this(context, leaseManager, null, statusChangedCallback);
    }

    AndroidMediaHostEngine(
        Context context,
        AndroidInputLeaseManager leaseManager,
        AndroidPrivilegedWorkerClient workerClient,
        Runnable statusChangedCallback
    ) {
        this(context, leaseManager, workerClient, null, statusChangedCallback);
    }

    AndroidMediaHostEngine(
        Context context,
        AndroidInputLeaseManager leaseManager,
        AndroidPrivilegedWorkerClient workerClient,
        AndroidUnlockManager unlockManager,
        Runnable statusChangedCallback
    ) {
        this.appContext = context.getApplicationContext();
        this.leaseManager = leaseManager;
        this.workerClient = workerClient;
        this.unlockManager = unlockManager;
        this.statusChangedCallback = statusChangedCallback;
    }

    int getActiveStreamCount() {
        return activeStreams.size();
    }

    @Override
    public JSONObject buildUnlockStatusJson() {
        if (unlockManager == null) {
            return AndroidMediaIpcServer.Handler.super.buildUnlockStatusJson();
        }
        try {
            return unlockManager.getStatusJson(
                isPrivilegedWorkerActive(),
                AndroidControlAccessibilityService.isServiceActive()
            );
        } catch (JSONException ignored) {
            return new JSONObject();
        }
    }

    @Override
    public JSONObject handleUnlockRequest(JSONObject body) {
        if (unlockManager == null) {
            return AndroidMediaIpcServer.Handler.super.handleUnlockRequest(body);
        }
        try {
            return unlockManager.attemptUnlock(body, new AndroidUnlockManager.UnlockExecutor() {
                @Override
                public JSONObject execute(JSONObject request) throws JSONException {
                    if (isPrivilegedWorkerActive()) {
                        return workerClient.unlockScreen(request);
                    }
                    if (request.optBoolean("wakeOnly", false)) {
                        ensureDeviceAwakeForRemoteUse();
                        return new JSONObject().put("ok", true).put("woken", true);
                    }
                    AndroidControlAccessibilityService a11y = AndroidControlAccessibilityService.getActiveInstance();
                    if (a11y == null) {
                        return new JSONObject().put("ok", false).put("error", "accessibility_inactive");
                    }
                    return a11y.attemptAccessibilityUnlock(
                        request.optString("method", "pin"),
                        request.optString("secret", ""),
                        request.optJSONArray("patternPath"),
                        request.optInt("displayWidth", 1080),
                        request.optInt("displayHeight", 2400)
                    );
                }

                @Override
                public boolean hasPrivilegedWorker() {
                    return isPrivilegedWorkerActive();
                }

                @Override
                public boolean hasAccessibilityUnlock() {
                    return AndroidControlAccessibilityService.isServiceActive();
                }
            });
        } catch (JSONException error) {
            try {
                return new JSONObject().put("ok", false).put("error", "unlock_serialization_failed");
            } catch (JSONException ignored) {
                return new JSONObject();
            }
        }
    }

    @Override
    public JSONObject buildStatusJson() {
        JSONObject obj = new JSONObject();
        try {
            obj.put("ok", true);
            obj.put("service", "zterm-android-media-host");
            obj.put("activeStreams", activeStreams.size());
            obj.put("mediaProjectionGranted", AndroidMediaProjectionService.hasGrant());
            obj.put("accessibilityEnabled", AndroidControlAccessibilityService.isServiceActive());
            obj.put("localPaused", leaseManager.isLocalPaused());
        } catch (JSONException ignored) {
        }
        return obj;
    }

    @Override
    public JSONObject buildTargetsJson() {
        DisplayGeometry geo = queryDisplayGeometry();
        JSONObject result = new JSONObject();
        JSONArray windows = new JSONArray();
        try {
            JSONObject frame = new JSONObject();
            frame.put("x", 0);
            frame.put("y", 0);
            frame.put("width", geo.width);
            frame.put("height", geo.height);

            JSONObject win = new JSONObject();
            win.put("windowId", TARGET_DISPLAY_ID);
            win.put("pid", 0);
            win.put("appBundleId", "com.zterm.android.display");
            win.put("ownerName", "Android");
            win.put("title", Build.MODEL != null && !Build.MODEL.isEmpty() ? Build.MODEL : "Android Display");
            win.put("frame", frame);
            win.put("sourcePixelWidth", geo.width);
            win.put("sourcePixelHeight", geo.height);
            win.put("videoTargetKind", "android-display");
            win.put("captureSource", isPrivilegedWorkerActive() ? "AndroidSurfaceControl" : "AndroidMediaProjection");
            win.put("coordinateSpace", "android-display-px");
            win.put("displayRotationDeg", geo.rotationDeg);
            win.put("secureSurfaceBlocked", false);
            windows.put(win);
            result.put("windows", windows);
            result.put("activeGroups", new JSONArray());
        } catch (JSONException ignored) {
        }
        return result;
    }

    @Override
    public void onWebSocketMessage(long connId, String text, AndroidMediaIpcServer.ReplySender replySender) {
        JSONObject envelope;
        try {
            envelope = new JSONObject(text);
        } catch (JSONException error) {
            return;
        }
        String type = envelope.optString("type", "").trim();
        JSONObject payload = envelope.optJSONObject("payload");
        if (payload == null) {
            payload = new JSONObject();
        }
        String requestId = payload.optString("requestId", envelope.optString("requestId", ""));

        try {
            switch (type) {
                case "remote-window-stream-start-v2-request":
                    handleStreamStartV2(connId, requestId, payload, replySender);
                    break;
                case "remote-window-stream-answer-v2":
                    handleStreamAnswerV2(payload, replySender);
                    break;
                case "remote-window-stream-ice-candidate":
                    handleIceCandidate(payload);
                    break;
                case "remote-window-stream-quality-request":
                    handleQualityRequest(requestId, payload, replySender);
                    break;
                case "remote-window-stream-heartbeat":
                    handleHeartbeat(requestId, payload, replySender);
                    break;
                case "remote-window-stream-stop-request":
                    handleStreamStop(requestId, payload, replySender);
                    break;
                case "remote-window-stream-update-focus":
                    handleStreamUpdateFocus(requestId, payload, replySender);
                    break;
                case "remote-window-shortcuts-get-request":
                case "remote-window-shortcuts-sync-request":
                    handleShortcutsGet(requestId, replySender);
                    break;
                case "remote-clipboard-get":
                    handleClipboardGet(requestId, payload, replySender);
                    break;
                case "remote-clipboard-set":
                    handleClipboardSet(payload);
                    break;
                case "remote-clipboard-paste":
                    handleClipboardPaste(requestId, payload, replySender);
                    break;
                case "remote-window-launch-request":
                    sendTypedPayload(replySender, "remote-window-launch-result", requestId, "unsupported");
                    break;
                case "remote-window-close-request":
                    sendTypedPayload(replySender, "remote-window-close-result", requestId, "unsupported");
                    break;
                case "virtual-mic-start":
                case "virtual-mic-stop":
                    sendVirtualMicState(replySender);
                    break;
                case "virtual-mic-audio":
                case "virtual-mic-ptt-down":
                case "virtual-mic-ptt-up":
                    Log.d(TAG, "Ignoring virtual-mic message on Android host: " + type);
                    break;
                case "remote-cu-config-set":
                    sendCuResult(replySender, "remote-cu-config-result", requestId, false, "unsupported_on_android");
                    break;
                case "remote-cu-handoff-request":
                    sendCuResult(replySender, "remote-cu-handoff-result", requestId, false, "unsupported_on_android");
                    break;
                case "remote-window-stage-relayout-request":
                    handleStageRelayout(requestId, payload, replySender);
                    break;
                case "remote-window-encoder-priority-request":
                case "remote-window-stage-font-scale-request":
                case "remote-window-move-app-to-display-request":
                case "remote-window-stream-switch-target":
                case "remote-window-shortcuts-save-request":
                    Log.d(TAG, "Ignoring desktop-only message on Android host: " + type);
                    break;
                case "remote-window-input":
                    handleRemoteInput(connId, envelope.optJSONObject("control"), payload, replySender);
                    break;
                case "remote-audio-start":
                    handleAudioStart(connId, payload, replySender);
                    break;
                case "remote-audio-stop":
                    handleAudioStop(connId, replySender);
                    break;
                case "remote-window-host-privacy-set":
                    handleHostPrivacySet(requestId, payload, replySender);
                    break;
                case "remote-cu-status-request":
                    handleCuStatus(requestId, replySender);
                    break;
                case "remote-cu-claim-request":
                    handleCuClaim(connId, requestId, payload, replySender);
                    break;
                case "remote-cu-heartbeat":
                    handleCuHeartbeat(connId, requestId, payload, replySender);
                    break;
                case "remote-cu-release-request":
                    handleCuRelease(connId, requestId, payload, replySender);
                    break;
                case "remote-cu-abort-request":
                    handleCuAbort(requestId, payload, replySender);
                    break;
                case "remote-cu-screenshot-request":
                    handleCuScreenshot(requestId, payload, replySender);
                    break;
                case "remote-cu-tree-request":
                    handleCuTree(requestId, payload, replySender);
                    break;
                case "remote-cu-act-request":
                    handleCuAct(connId, requestId, payload, replySender);
                    break;
                default:
                    sendError(replySender, requestId, "", "unsupported_message_type", "Unsupported on Android Tier 0: " + type);
                    break;
            }
        } catch (Throwable error) {
            Log.w(TAG, "Error handling media message " + type + ": " + error.getMessage());
            sendError(replySender, requestId, payload.optString("streamId", ""), "internal_error", String.valueOf(error.getMessage()));
        }
    }

    @Override
    public void onWebSocketClosed(long connId) {
        List<String> toRemove = new ArrayList<>();
        for (Map.Entry<String, StreamSession> entry : activeStreams.entrySet()) {
            if (entry.getValue().connId == connId) {
                toRemove.add(entry.getKey());
            }
        }
        Log.i(TAG, "onWebSocketClosed connId=" + connId + " removedCount=" + toRemove.size());
        for (String streamId : toRemove) {
            StreamSession session = activeStreams.remove(streamId);
            disposeSession(session);
        }
        audioSubscribers.remove(connId);
        if (audioSubscribers.isEmpty()) {
            stopAudioCapture();
        }
        releaseSharedCapturerIfUnused();
        leaseManager.releaseIfOwnedBy(ownerKey(connId));
        if (!toRemove.isEmpty()) {
            notifyStatusChanged();
        }
    }

    void stopAll() {
        List<StreamSession> sessions = new ArrayList<>(activeStreams.values());
        Log.i(TAG, "stopAll activeCount=" + sessions.size());
        activeStreams.clear();
        for (StreamSession session : sessions) {
            disposeSession(session);
        }
        audioSubscribers.clear();
        pendingPointerMoves.clear();
        stopAudioCapture();
        restoreNonRootDimIfActive();
        releaseSharedCapturerLocked();
        unregisterDisplayListener();
        cachedDisplayGeometry = null;
        cachedLastIdr = null;
        notifyStatusChanged();
    }

    void revokeAllAndStopStreams() {
        leaseManager.abort("emergency_disconnect");
        stopAll();
    }

    private void handleStreamStartV2(
        long connId,
        String requestId,
        JSONObject payload,
        AndroidMediaIpcServer.ReplySender reply
    ) throws JSONException {
        String streamId = payload.optString("streamId", "").trim();
        if (streamId.isEmpty()) {
            sendError(reply, requestId, "", "invalid_request", "streamId is required");
            return;
        }
        if (!AndroidMediaProjectionService.hasGrant() && !isPrivilegedWorkerActive()) {
            sendError(reply, requestId, streamId, "media_projection_required", "Grant screen capture permission or connect privileged worker on the Android host first.");
            return;
        }

        ensureDeviceAwakeForRemoteUse();
        DisplayGeometry geo = queryDisplayGeometry();
        JSONObject profile = payload.optJSONObject("videoProfile");
        boolean relayOnly = "relay".equalsIgnoreCase(payload.optString("iceTransportPolicy", "all"));
        boolean usePrivilegedVideo = shouldPreferPrivilegedVideoPath(
            isPrivilegedWorkerActive(),
            AndroidMediaProjectionService.hasGrant()
        );
        int requestedW = profile != null ? profile.optInt("maxCaptureWidth", 0) : 0;
        int requestedH = profile != null ? profile.optInt("maxCaptureHeight", 0) : 0;
        int rawRequestedMaxBitrateBps = profile != null ? profile.optInt("maxBitrateBps", DEFAULT_MAX_BITRATE_BPS) : DEFAULT_MAX_BITRATE_BPS;
        int requestedMaxBitrateBps = usePrivilegedVideo
            ? resolveInitialPrivilegedBitrateBudget(rawRequestedMaxBitrateBps, relayOnly)
            : resolveEffectiveBitrateBudget(rawRequestedMaxBitrateBps, relayOnly);
        String preference = profile != null ? profile.optString("preference", "quality") : "quality";
        this.streamPreference = preference;
        int rawClientFps = profile != null ? profile.optInt("maxFrameRateFps", 0) : 0;
        int clientFps = Math.max(15, Math.min(60, rawClientFps > 0 ? rawClientFps : DEFAULT_FPS));
        int fps = usePrivilegedVideo
            ? resolvePrivilegedCaptureFps(rawClientFps, relayOnly, preference)
            : clientFps;
        int[] targetSize;
        if (usePrivilegedVideo) {
            targetSize = resolvePrivilegedCaptureSize(geo.width, geo.height, relayOnly, preference, requestedW, requestedH);
        } else {
            int effReqW = requestedW > 0 ? requestedW : geo.width;
            int effReqH = requestedH > 0 ? requestedH : geo.height;
            if (!"smooth".equalsIgnoreCase(preference)) {
                boolean portrait = geo.height >= geo.width;
                int shortFloor = relayOnly ? 864 : 1080;
                int longFloor = relayOnly ? 1872 : 2336;
                int minW = portrait ? Math.min(geo.width, shortFloor) : Math.min(geo.width, longFloor);
                int minH = portrait ? Math.min(geo.height, longFloor) : Math.min(geo.height, shortFloor);
                effReqW = Math.max(effReqW, minW);
                effReqH = Math.max(effReqH, minH);
            }
            targetSize = fitWithin(geo.width, geo.height, effReqW, effReqH);
        }

        VideoTrack videoTrack;
        AudioTrack audioTrack;
        PeerConnectionFactory factory;
        int actualW;
        int actualH;
        int actualFps;
        synchronized (captureLock) {
            ensureSharedPipelineLocked(targetSize[0], targetSize[1], fps, requestedMaxBitrateBps, relayOnly);
            videoTrack = sharedVideoTrack;
            audioTrack = sharedAudioTrack;
            factory = peerConnectionFactory;
            actualW = captureWidth > 0 ? captureWidth : targetSize[0];
            actualH = captureHeight > 0 ? captureHeight : targetSize[1];
            actualFps = captureFps > 0 ? captureFps : fps;
        }
        if (videoTrack == null || factory == null) {
            sendError(reply, requestId, streamId, "capture_init_failed", "Failed to initialize Android screen capture pipeline.");
            return;
        }

        List<PeerConnection.IceServer> iceServers = parseIceServers(payload.optJSONArray("iceServers"));
        PeerConnection.RTCConfiguration rtcConfig = new PeerConnection.RTCConfiguration(iceServers);
        rtcConfig.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
        rtcConfig.bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE;
        rtcConfig.rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE;
        rtcConfig.continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY;
        if ("relay".equalsIgnoreCase(payload.optString("iceTransportPolicy", "all"))) {
            rtcConfig.iceTransportsType = PeerConnection.IceTransportsType.RELAY;
        }

        JSONObject targetObj = payload.optJSONObject("target");
        String requestedTargetId = targetObj != null
            ? targetObj.optString("streamTargetId", TARGET_DISPLAY_ID).trim()
            : TARGET_DISPLAY_ID;
        if (requestedTargetId.isEmpty()) {
            requestedTargetId = TARGET_DISPLAY_ID;
        }
        StreamSession session = new StreamSession(
            streamId,
            requestId,
            requestedTargetId,
            connId,
            reply,
            actualW,
            actualH,
            actualFps,
            requestedMaxBitrateBps,
            relayOnly
        );
        Log.i(TAG, "Starting stream " + streamId + " target=" + requestedTargetId + " size=" + actualW + "x" + actualH + "@" + actualFps + " maxBps=" + requestedMaxBitrateBps + " relayOnly=" + relayOnly + " source=" + sharedCaptureSource + " icePolicy=" + payload.optString("iceTransportPolicy", "all"));
        PeerConnection pc = factory.createPeerConnection(rtcConfig, new PeerConnection.Observer() {
            @Override
            public void onSignalingChange(PeerConnection.SignalingState state) {}

            @Override
            public void onIceConnectionChange(PeerConnection.IceConnectionState state) {
                Log.i(TAG, "ICE state stream=" + streamId + " -> " + state);
                if (state == PeerConnection.IceConnectionState.CONNECTED
                    || state == PeerConnection.IceConnectionState.COMPLETED) {
                    inspectSelectedIcePair(session);
                } else if (state == PeerConnection.IceConnectionState.FAILED || state == PeerConnection.IceConnectionState.CLOSED) {
                    StreamSession removed = activeStreams.remove(streamId);
                    if (removed != null) {
                        disposeSession(removed);
                        releaseSharedCapturerIfUnused();
                        notifyStatusChanged();
                    }
                }
            }

            @Override
            public void onIceConnectionReceivingChange(boolean receiving) {}

            @Override
            public void onIceGatheringChange(PeerConnection.IceGatheringState state) {}

            @Override
            public void onIceCandidate(IceCandidate candidate) {
                if (candidate == null) {
                    return;
                }
                JSONObject candJson = new JSONObject();
                try {
                    candJson.put("candidate", candidate.sdp);
                    candJson.put("sdpMid", candidate.sdpMid);
                    candJson.put("sdpMLineIndex", candidate.sdpMLineIndex);
                    JSONObject msg = new JSONObject();
                    msg.put("type", "remote-window-stream-ice-candidate");
                    JSONObject body = new JSONObject();
                    body.put("streamId", streamId);
                    body.put("candidate", candJson);
                    msg.put("payload", body);
                    reply.send(msg.toString());
                } catch (JSONException ignored) {
                }
            }

            @Override
            public void onIceCandidatesRemoved(IceCandidate[] candidates) {}

            @Override
            public void onAddStream(MediaStream stream) {}

            @Override
            public void onRemoveStream(MediaStream stream) {}

            @Override
            public void onDataChannel(DataChannel dataChannel) {
                if (dataChannel == null) {
                    return;
                }
                String label = dataChannel.label();
                if ("zterm-audio".equals(label)) {
                    session.audioDataChannel = dataChannel;
                } else if ("zterm-input".equals(label)) {
                    session.inputDataChannel = dataChannel;
                    attachInputDataChannel(session, dataChannel, true);
                } else if ("zterm-input-fast".equals(label)) {
                    session.fastInputDataChannel = dataChannel;
                    attachInputDataChannel(session, dataChannel, false);
                }
            }

            @Override
            public void onRenegotiationNeeded() {}

            @Override
            public void onAddTrack(RtpReceiver receiver, MediaStream[] mediaStreams) {}
        });

        if (pc == null) {
            sendError(reply, requestId, streamId, "peer_connection_create_failed", "PeerConnection creation failed.");
            releaseSharedCapturerIfUnused();
            return;
        }
        session.peerConnection = pc;
        DataChannel.Init audioDcInit = new DataChannel.Init();
        audioDcInit.ordered = false;
        audioDcInit.maxRetransmits = 0;
        try {
            session.audioDataChannel = pc.createDataChannel("zterm-audio", audioDcInit);
        } catch (Throwable error) {
            Log.w(TAG, "createDataChannel zterm-audio ignored: " + error.getMessage());
        }
        try {
            DataChannel.Init inputDcInit = new DataChannel.Init();
            session.inputDataChannel = pc.createDataChannel("zterm-input", inputDcInit);
            attachInputDataChannel(session, session.inputDataChannel, true);
        } catch (Throwable error) {
            Log.w(TAG, "createDataChannel zterm-input ignored: " + error.getMessage());
        }
        try {
            DataChannel.Init fastInputDcInit = new DataChannel.Init();
            fastInputDcInit.ordered = false;
            fastInputDcInit.maxRetransmits = 0;
            session.fastInputDataChannel = pc.createDataChannel("zterm-input-fast", fastInputDcInit);
            attachInputDataChannel(session, session.fastInputDataChannel, false);
        } catch (Throwable error) {
            Log.w(TAG, "createDataChannel zterm-input-fast ignored: " + error.getMessage());
        }
        session.videoSender = pc.addTrack(videoTrack, Collections.singletonList("zterm-android-display"));
        if (audioTrack != null) {
            session.audioSender = pc.addTrack(audioTrack, Collections.singletonList("zterm-android-display"));
        }
        preferH264CodecOnTransceiver(factory, pc);
        applyVideoSenderParameters(session.videoSender, requestedMaxBitrateBps, actualFps, preference, privilegedH264Active.get(), session.relayOnly);

        StreamSession previous = activeStreams.put(streamId, session);
        if (previous != null) {
            disposeSession(previous);
        }
        ensureImeMonitorRunning();
        notifyStatusChanged();

        MediaConstraints constraints = new MediaConstraints();
        constraints.mandatory.add(new MediaConstraints.KeyValuePair("OfferToReceiveAudio", "false"));
        constraints.mandatory.add(new MediaConstraints.KeyValuePair("OfferToReceiveVideo", "false"));

        pc.createOffer(new SimpleSdpObserver() {
            @Override
            public void onCreateSuccess(SessionDescription sdp) {
                pc.setLocalDescription(new SimpleSdpObserver() {
                    @Override
                    public void onSetSuccess() {
                        sendStreamOfferV2(session, sdp);
                    }

                    @Override
                    public void onSetFailure(String error) {
                        sendError(reply, requestId, streamId, "set_local_description_failed", error);
                    }
                }, sdp);
            }

            @Override
            public void onCreateFailure(String error) {
                sendError(reply, requestId, streamId, "create_offer_failed", error);
            }
        }, constraints);
    }

    static JSONArray buildInitialFocusMediaBindings(String trackId) throws JSONException {
        String resolvedTrackId = (trackId != null && !trackId.trim().isEmpty())
            ? trackId.trim()
            : "zterm-screen-video";
        JSONObject binding = new JSONObject();
        binding.put("role", "focus");
        binding.put("epoch", 0);
        binding.put("mediaStreamId", "zterm-android-display");
        binding.put("trackId", resolvedTrackId);
        JSONArray bindings = new JSONArray();
        bindings.put(binding);
        return bindings;
    }

    private void sendStreamOfferV2(StreamSession session, SessionDescription sdp) {
        try {
            JSONObject offerObj = new JSONObject();
            offerObj.put("type", sdp.type.canonicalForm());
            offerObj.put("sdp", sdp.description);

            JSONArray bindings = buildInitialFocusMediaBindings(
                sharedVideoTrack != null ? sharedVideoTrack.id() : null
            );

            JSONObject capture = new JSONObject();
            capture.put("source", sharedCaptureSource);
            capture.put("frameWidth", session.width);
            capture.put("frameHeight", session.height);
            capture.put("frameRate", session.fps);
            capture.put("targetKind", "android-display");

            JSONObject transport = new JSONObject();
            transport.put("kind", "webrtc-video");

            JSONObject payload = new JSONObject();
            payload.put("requestId", session.requestId);
            payload.put("streamId", session.streamId);
            payload.put("mediaPlan", "single-focus");
            payload.put("mediaPlanVersion", 2);
            payload.put("targetId", session.targetId);
            payload.put("offer", offerObj);
            payload.put("mediaBindings", bindings);
            payload.put("capture", capture);
            payload.put("transport", transport);

            JSONObject envelope = new JSONObject();
            envelope.put("type", "remote-window-stream-offer-v2");
            envelope.put("payload", payload);
            session.reply.send(envelope.toString());
        } catch (JSONException ignored) {
        }
    }

    private void handleStreamAnswerV2(JSONObject payload, AndroidMediaIpcServer.ReplySender reply) {
        String streamId = payload.optString("streamId", "");
        String requestId = payload.optString("requestId", "");
        StreamSession session = activeStreams.get(streamId);
        if (session == null || session.peerConnection == null) {
            sendError(reply, requestId, streamId, "stream_not_found", "Stream not found");
            return;
        }
        JSONObject answer = payload.optJSONObject("answer");
        if (answer == null) {
            sendError(reply, requestId, streamId, "invalid_answer", "Missing answer SDP");
            return;
        }
        int sdpMaxKbps = Math.max(session.relayOnly ? 1000 : 4000, session.maxBitrateBps / 1000);
        int sdpMinKbps = session.relayOnly ? 600 : 2000;
        int sdpStartKbps = Math.min(session.relayOnly ? 2000 : 8000, sdpMaxKbps);
        String answerSdp = injectStartBitrateSdp(answer.optString("sdp", ""), sdpStartKbps, sdpMinKbps, sdpMaxKbps);
        SessionDescription remoteDesc = new SessionDescription(
            SessionDescription.Type.ANSWER,
            answerSdp
        );
        session.peerConnection.setRemoteDescription(new SimpleSdpObserver() {
            @Override
            public void onSetSuccess() {
                applyVideoSenderParameters(session.videoSender, session.maxBitrateBps, session.fps, streamPreference, privilegedH264Active.get(), session.relayOnly);
                if (privilegedH264Active.get() && isPrivilegedWorkerActive()) {
                    scheduleH264ControlAsync(true, session.maxBitrateBps);
                }
                List<IceCandidate> buffered;
                synchronized (session.pendingRemoteIceCandidates) {
                    session.remoteDescriptionSet = true;
                    buffered = new ArrayList<>(session.pendingRemoteIceCandidates);
                    session.pendingRemoteIceCandidates.clear();
                }
                Log.i(TAG, "setRemoteDescription ok stream=" + streamId + " bufferedCands=" + buffered.size());
                for (IceCandidate cand : buffered) {
                    try {
                        session.peerConnection.addIceCandidate(cand);
                    } catch (Throwable ignored) {
                    }
                }
                try {
                    JSONObject status = new JSONObject();
                    status.put("type", "remote-window-stream-status");
                    JSONObject body = new JSONObject();
                    body.put("requestId", requestId);
                    body.put("streamId", streamId);
                    body.put("phase", "streaming");
                    body.put("stage", "capture-started");
                    body.put("lane", "focus");
                    body.put("frameWidth", session.width);
                    body.put("frameHeight", session.height);
                    status.put("payload", body);
                    reply.send(status.toString());
                } catch (JSONException ignored) {
                }
            }

            @Override
            public void onSetFailure(String error) {
                Log.w(TAG, "setRemoteDescription failed stream=" + streamId + " err=" + error);
                sendError(reply, requestId, streamId, "set_remote_description_failed", error);
            }
        }, remoteDesc);
    }

    private void handleIceCandidate(JSONObject payload) {
        String streamId = payload.optString("streamId", "");
        StreamSession session = activeStreams.get(streamId);
        if (session == null || session.peerConnection == null) {
            return;
        }
        JSONObject cand = payload.optJSONObject("candidate");
        if (cand == null) {
            return;
        }
        String sdp = cand.optString("candidate", "");
        if (sdp.isEmpty()) {
            return;
        }
        IceCandidate candidate = new IceCandidate(
            cand.optString("sdpMid", "0"),
            cand.optInt("sdpMLineIndex", 0),
            sdp
        );
        boolean addNow;
        synchronized (session.pendingRemoteIceCandidates) {
            if (session.remoteDescriptionSet) {
                addNow = true;
            } else {
                session.pendingRemoteIceCandidates.add(candidate);
                addNow = false;
            }
        }
        if (addNow) {
            session.peerConnection.addIceCandidate(candidate);
        }
    }

    private void handleQualityRequest(String requestId, JSONObject payload, AndroidMediaIpcServer.ReplySender reply)
        throws JSONException {
        JSONObject body = new JSONObject();
        body.put("requestId", requestId);
        body.put("streamId", payload.optString("streamId", ""));
        body.put("streamGroupId", payload.optString("streamGroupId", ""));
        body.put("mediaPlan", "single-focus");
        body.put("mediaPlanVersion", 2);
        body.put("revision", payload.optInt("revision", 0));
        body.put("targetId", payload.optString("targetId", TARGET_DISPLAY_ID));
        body.put("status", "applied");
        if (payload.has("videoProfile")) {
            JSONObject profile = payload.optJSONObject("videoProfile");
            body.put("requestedVideoProfile", profile);
            body.put("appliedVideoProfile", profile);
            StreamSession session = activeStreams.get(payload.optString("streamId", ""));
            if (session != null && profile != null) {
                boolean effectiveRelay = session.relayOnly || session.selectedRelayPair;
                int rawNextMaxBps = profile.optInt("maxBitrateBps", session.maxBitrateBps);
                int nextMaxBps = resolveEffectiveBitrateBudget(rawNextMaxBps, effectiveRelay);
                String nextPref = profile.optString("preference", streamPreference);
                int rawNextFps = profile.optInt("maxFrameRateFps", session.fps);
                int reqW = profile.optInt("maxCaptureWidth", 0);
                int reqH = profile.optInt("maxCaptureHeight", 0);
                this.streamPreference = nextPref;
                session.maxBitrateBps = nextMaxBps;
                boolean isPriv = privilegedH264Active.get() && isPrivilegedWorkerActive();
                int nextFps = isPriv
                    ? resolvePrivilegedCaptureFps(rawNextFps, effectiveRelay, nextPref)
                    : Math.max(15, Math.min(60, rawNextFps));
                session.fps = nextFps;
                applyVideoSenderParameters(session.videoSender, session.maxBitrateBps, session.fps, nextPref, privilegedH264Active.get(), effectiveRelay);
                if (isPriv) {
                    DisplayGeometry geo = queryDisplayGeometry();
                    int[] nextCap = resolvePrivilegedCaptureSize(geo.width, geo.height, effectiveRelay, nextPref, reqW, reqH);
                    if (nextCap[0] != captureWidth || nextCap[1] != captureHeight || Math.abs(nextFps - captureFps) >= 10) {
                        final int targetW = nextCap[0];
                        final int targetH = nextCap[1];
                        final int targetFps = nextFps;
                        final int targetBitrate = session.maxBitrateBps;
                        final String qReqId = requestId;
                        h264ControlExecutor.execute(() -> {
                            boolean restarted = false;
                            synchronized (captureLock) {
                                if (videoSource != null && !activeStreams.isEmpty() && isPrivilegedWorkerActive()) {
                                    restarted = tryStartPrivilegedH264CapturerLocked(videoSource, targetW, targetH, targetFps, targetBitrate);
                                }
                            }
                            if (restarted) {
                                for (StreamSession s : activeStreams.values()) {
                                    s.width = captureWidth > 0 ? captureWidth : targetW;
                                    s.height = captureHeight > 0 ? captureHeight : targetH;
                                    s.fps = captureFps > 0 ? captureFps : targetFps;
                                    try {
                                        JSONObject status = new JSONObject();
                                        status.put("type", "remote-window-stream-status");
                                        JSONObject statusBody = new JSONObject();
                                        statusBody.put("requestId", qReqId);
                                        statusBody.put("streamId", s.streamId);
                                        statusBody.put("phase", "streaming");
                                        statusBody.put("stage", "capture-started");
                                        statusBody.put("lane", "focus");
                                        statusBody.put("frameWidth", s.width);
                                        statusBody.put("frameHeight", s.height);
                                        status.put("payload", statusBody);
                                        s.reply.send(status.toString());
                                    } catch (JSONException ignored) {
                                    }
                                }
                            }
                        });
                    } else {
                        forwardBitrateToWorkerThrottled(session.maxBitrateBps);
                    }
                }
            }
        }
        JSONObject msg = new JSONObject();
        msg.put("type", "remote-window-stream-quality-result");
        msg.put("payload", body);
        reply.send(msg.toString());
    }

    private void handleHeartbeat(String requestId, JSONObject payload, AndroidMediaIpcServer.ReplySender reply)
        throws JSONException {
        JSONObject msg = new JSONObject();
        msg.put("type", "remote-window-stream-heartbeat-ack");
        JSONObject body = new JSONObject();
        body.put("requestId", requestId);
        body.put("streamId", payload.optString("streamId", ""));
        msg.put("payload", body);
        reply.send(msg.toString());
    }

    private void handleStreamStop(String requestId, JSONObject payload, AndroidMediaIpcServer.ReplySender reply)
        throws JSONException {
        String streamId = payload.optString("streamId", "");
        StreamSession removed = activeStreams.remove(streamId);
        Log.i(TAG, "handleStreamStop stream=" + streamId + " req=" + requestId + " hadSession=" + (removed != null));
        if (removed != null) {
            disposeSession(removed);
            releaseSharedCapturerIfUnused();
            notifyStatusChanged();
        }
        JSONObject cleanup = new JSONObject();
        cleanup.put("status", "released");
        cleanup.put("remainingResources", new JSONArray());
        cleanup.put("errors", new JSONArray());

        JSONObject body = new JSONObject();
        body.put("requestId", requestId);
        body.put("streamId", streamId);
        body.put("phase", "stopped");
        body.put("cleanup", cleanup);

        JSONObject msg = new JSONObject();
        msg.put("type", "remote-window-stream-status");
        msg.put("payload", body);
        reply.send(msg.toString());
    }

    private void handleRemoteInput(
        long connId,
        JSONObject control,
        JSONObject payload,
        AndroidMediaIpcServer.ReplySender reply
    ) throws JSONException {
        String streamId = payload.optString("streamId", "");
        String targetId = payload.optString("targetId", "");
        String sequence = control != null ? control.optString("sequence", "") : "";
        String lane = control != null ? control.optString("lane", "reliable") : "reliable";
        int version = control != null ? control.optInt("version", 1) : 1;

        String requester = payload.optString("clientInstanceId", ownerKey(connId));
        String leaseId = payload.optString("leaseId", "");
        long incomingToken = payload.optLong("fencingToken", payload.optLong("epoch", 0L));

        AndroidInputLeaseManager.LeaseResult auth =
            leaseManager.verifyWriteAccess(requester, leaseId, incomingToken, true);
        if (!auth.ok) {
            sendInputAck(reply, streamId, targetId, version, sequence, false, auth.error, auth.fencingToken);
            return;
        }

        JSONObject event = payload.optJSONObject("event");
        if (event == null) {
            sendInputAck(reply, streamId, targetId, version, sequence, false, "missing_event", auth.fencingToken);
            return;
        }
        boolean ok = dispatchInputEvent(event, "continuous".equals(lane));
        String eventKind = event.optString("kind", "");
        String phase = event.optString("phase", "");
        if (ok && ("click".equals(eventKind)
            || "key".equals(eventKind)
            || ("pointer".equals(eventKind) && "up".equalsIgnoreCase(phase)))) {
            scheduleImeStateProbe(220L);
        }
        if ("continuous".equals(lane) && ok) {
            return;
        }
        sendInputAck(
            reply,
            streamId,
            targetId,
            version,
            sequence,
            ok,
            ok ? null : "input_dispatch_failed_or_accessibility_inactive",
            auth.fencingToken
        );
    }

    private boolean isPrivilegedWorkerActive() {
        return workerClient != null && workerClient.isConnected();
    }

    private void handleHostPrivacySet(String requestId, JSONObject payload, AndroidMediaIpcServer.ReplySender reply)
        throws JSONException {
        boolean requestedOff = payload.optBoolean("enabled", payload.optBoolean("active", payload.optBoolean("screenOff", false)));
        boolean preferDim = payload.optBoolean("preferDim", false);
        JSONObject statePayload = new JSONObject();
        statePayload.put("requestId", requestId);
        if (isPrivilegedWorkerActive()) {
            JSONObject resp = workerClient.setDisplayPower(requestedOff, preferDim, true);
            boolean ok = resp.optBoolean("ok", false);
            String mode = resp.optString("mode", resp.optBoolean("privacyActive", false) ? "power-off" : "none");
            statePayload.put("supported", ok);
            statePayload.put("active", resp.optBoolean("privacyActive", false));
            statePayload.put("mode", mode);
            if (!ok) {
                statePayload.put("error", resp.optString("unsupportedReason", "display_power_failed"));
            }
        } else {
            JSONObject dimRes = applyNonRootDimFallback(requestedOff);
            statePayload.put("supported", dimRes.optBoolean("supported", false));
            statePayload.put("active", dimRes.optBoolean("active", false));
            statePayload.put("mode", dimRes.optString("mode", "none"));
            if (dimRes.has("error")) {
                statePayload.put("error", dimRes.optString("error"));
            }
        }
        JSONObject envelope = new JSONObject();
        envelope.put("type", "remote-window-host-privacy-state");
        envelope.put("requestId", requestId);
        envelope.put("payload", statePayload);
        reply.send(envelope.toString());
    }

    private void ensureDeviceAwakeForRemoteUse() {
        try {
            if (isPrivilegedWorkerActive() && workerClient.isPrivacyScreenOffActive()) {
                return;
            }
            synchronized (nonRootDimLock) {
                if (nonRootDimActive) {
                    return;
                }
            }
            PowerManager pm = (PowerManager) appContext.getSystemService(Context.POWER_SERVICE);
            if (pm != null && pm.isInteractive()) {
                return;
            }
            if (isPrivilegedWorkerActive()) {
                workerClient.wakeScreen();
                return;
            }
            if (pm != null) {
                @SuppressWarnings("deprecation")
                PowerManager.WakeLock wl = pm.newWakeLock(
                    PowerManager.SCREEN_DIM_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP,
                    "zterm:remote-wake"
                );
                wl.setReferenceCounted(false);
                wl.acquire(3_000L);
            }
        } catch (Throwable error) {
            Log.d(TAG, "ensureDeviceAwakeForRemoteUse ignored: " + error.getMessage());
        }
    }

    private JSONObject applyNonRootDimFallback(boolean requestedDim) throws JSONException {
        JSONObject out = new JSONObject();
        boolean canWrite = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.System.canWrite(appContext);
        if (!requestedDim) {
            restoreNonRootDimIfActive();
            return out.put("supported", canWrite).put("active", false).put("mode", "none");
        }
        if (!canWrite) {
            return out.put("supported", false).put("active", false).put("mode", "none")
                .put("error", "write_settings_permission_required");
        }
        synchronized (nonRootDimLock) {
            try {
                if (savedNonRootBrightnessMode == null) {
                    savedNonRootBrightnessMode = Settings.System.getInt(
                        appContext.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS_MODE, 0
                    );
                }
                if (savedNonRootBrightness == null) {
                    savedNonRootBrightness = Settings.System.getInt(
                        appContext.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, 128
                    );
                }
                Settings.System.putInt(
                    appContext.getContentResolver(),
                    Settings.System.SCREEN_BRIGHTNESS_MODE,
                    Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL
                );
                Settings.System.putInt(appContext.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, 1);
                PowerManager pm = (PowerManager) appContext.getSystemService(Context.POWER_SERVICE);
                if (pm != null && nonRootDimWakeLock == null) {
                    @SuppressWarnings("deprecation")
                    PowerManager.WakeLock wl = pm.newWakeLock(PowerManager.SCREEN_DIM_WAKE_LOCK, "zterm:remote-dim");
                    wl.setReferenceCounted(false);
                    wl.acquire(60 * 60 * 1000L);
                    nonRootDimWakeLock = wl;
                }
                nonRootDimActive = true;
                return out.put("supported", true).put("active", true).put("mode", "dim");
            } catch (Throwable error) {
                return out.put("supported", false).put("active", false).put("mode", "none")
                    .put("error", String.valueOf(error.getMessage()));
            }
        }
    }

    private void restoreNonRootDimIfActive() {
        synchronized (nonRootDimLock) {
            if (nonRootDimWakeLock != null) {
                try {
                    if (nonRootDimWakeLock.isHeld()) {
                        nonRootDimWakeLock.release();
                    }
                } catch (Throwable ignored) {
                }
                nonRootDimWakeLock = null;
            }
            if (savedNonRootBrightness != null) {
                try {
                    Settings.System.putInt(
                        appContext.getContentResolver(),
                        Settings.System.SCREEN_BRIGHTNESS,
                        savedNonRootBrightness
                    );
                } catch (Throwable ignored) {
                }
                savedNonRootBrightness = null;
            }
            if (savedNonRootBrightnessMode != null) {
                try {
                    Settings.System.putInt(
                        appContext.getContentResolver(),
                        Settings.System.SCREEN_BRIGHTNESS_MODE,
                        savedNonRootBrightnessMode
                    );
                } catch (Throwable ignored) {
                }
                savedNonRootBrightnessMode = null;
            }
            nonRootDimActive = false;
        }
    }

    static boolean shouldWakeForInputEvent(String kind, String phase, String action) {
        if ("click".equals(kind) || "gesture".equals(kind)) {
            return true;
        }
        if ("pointer".equals(kind)) {
            return "down".equalsIgnoreCase(phase);
        }
        if ("scroll".equals(kind)) {
            return phase == null || phase.isEmpty() || "start".equalsIgnoreCase(phase);
        }
        return "android-action".equals(kind) && "wake".equalsIgnoreCase(action);
    }

    private boolean dispatchInputEvent(JSONObject event) {
        return dispatchInputEvent(event, false);
    }

    private boolean dispatchInputEvent(JSONObject event, boolean isContinuous) {
        String kind = event.optString("kind", "");
        String wakePhase = event.optString("phase", "");
        if (shouldWakeForInputEvent(kind, wakePhase, event.optString("action", ""))) {
            ensureDeviceAwakeForRemoteUse();
        }
        DisplayGeometry geo = queryDisplayGeometry();
        if (isPrivilegedWorkerActive() && tryDispatchViaPrivilegedWorker(kind, event, geo, isContinuous)) {
            return true;
        }
        AndroidControlAccessibilityService a11y = AndroidControlAccessibilityService.getActiveInstance();

        switch (kind) {
            case "android-action":
                return AndroidControlAccessibilityService.performAndroidAction(event.optString("action", ""), appContext);
            case "click": {
                if (a11y == null) {
                    return false;
                }
                float x = resolveCoord(event, "normalizedX", "x", geo.width);
                float y = resolveCoord(event, "normalizedY", "y", geo.height);
                return a11y.dispatchTap(x, y, 60L);
            }
            case "pointer": {
                if (a11y == null) {
                    return false;
                }
                String phase = event.optString("phase", "").trim().toLowerCase(java.util.Locale.ROOT);
                int pointerId = event.optInt("pointerId", 0);
                float x = resolveCoord(event, "normalizedX", "x", geo.width);
                float y = resolveCoord(event, "normalizedY", "y", geo.height);
                if ("down".equals(phase)) {
                    activeA11yPointerStarts.put(pointerId, new float[]{x, y, System.currentTimeMillis()});
                    return true;
                }
                if ("move".equals(phase)) {
                    activeA11yPointerStarts.putIfAbsent(pointerId, new float[]{x, y, System.currentTimeMillis()});
                    return true;
                }
                if ("up".equals(phase)) {
                    float[] start = activeA11yPointerStarts.remove(pointerId);
                    if (start == null) {
                        return a11y.dispatchTap(x, y, 50L);
                    }
                    float dist = (float) Math.hypot(x - start[0], y - start[1]);
                    if (dist < 18f) {
                        return a11y.dispatchTap(x, y, 60L);
                    }
                    long elapsed = Math.max(80L, Math.min(800L, System.currentTimeMillis() - (long) start[2]));
                    return a11y.dispatchSwipe(start[0], start[1], x, y, elapsed);
                }
                if ("cancel".equals(phase)) {
                    activeA11yPointerStarts.remove(pointerId);
                    return true;
                }
                return true;
            }
            case "gesture": {
                if (a11y == null) {
                    return false;
                }
                float sx = resolveCoord(event, "startNormalizedX", "startX", geo.width);
                float sy = resolveCoord(event, "startNormalizedY", "startY", geo.height);
                float ex = resolveCoord(event, "normalizedX", "x", geo.width);
                float ey = resolveCoord(event, "normalizedY", "y", geo.height);
                long dur = event.optLong("durationMs", 240L);
                return a11y.dispatchSwipe(sx, sy, ex, ey, dur);
            }
            case "scroll": {
                if (a11y == null) {
                    return false;
                }
                float cx = resolveCoord(event, "normalizedX", "x", geo.width);
                float cy = resolveCoord(event, "normalizedY", "y", geo.height);
                float dy = (float) event.optDouble("deltaY", 0.0);
                float dx = (float) event.optDouble("deltaX", 0.0);
                float endX = clamp(cx - dx, 0f, geo.width);
                float endY = clamp(cy - dy, 0f, geo.height);
                return a11y.dispatchSwipe(cx, cy, endX, endY, 180L);
            }
            case "key": {
                if (a11y == null) {
                    return false;
                }
                String text = event.optString("text", "");
                if (!text.isEmpty()) {
                    return a11y.commitTextToFocusedNode(text);
                }
                String key = event.optString("key", "");
                if ("Escape".equalsIgnoreCase(key) || "GoBack".equalsIgnoreCase(key)) {
                    return AndroidControlAccessibilityService.performAndroidAction("back", appContext);
                }
                return true;
            }
            case "focus":
                return true;
            default:
                return false;
        }
    }

    static Integer resolveNamedAndroidKeyCode(String key) {
        if (key == null || key.isEmpty()) {
            return null;
        }
        switch (key) {
            case "Backspace":
                return 67; // KEYCODE_DEL
            case "Enter":
            case "Return":
                return 66; // KEYCODE_ENTER
            case "Tab":
                return 61; // KEYCODE_TAB
            case "Delete":
                return 112; // KEYCODE_FORWARD_DEL
            case "ArrowUp":
                return 19; // KEYCODE_DPAD_UP
            case "ArrowDown":
                return 20; // KEYCODE_DPAD_DOWN
            case "ArrowLeft":
                return 21; // KEYCODE_DPAD_LEFT
            case "ArrowRight":
                return 22; // KEYCODE_DPAD_RIGHT
            case "Space":
            case " ":
                return 62; // KEYCODE_SPACE
            default:
                return null;
        }
    }

    static String normalizeAudioRouteMode(JSONObject payload) {
        if (payload == null) {
            return "remote-mute-host";
        }
        String raw = payload.optString("routeMode", "").trim().toLowerCase(java.util.Locale.ROOT);
        if ("both".equals(raw) || "host-only".equals(raw) || "remote-mute-host".equals(raw)) {
            return raw;
        }
        return payload.optBoolean("muteHost", true) ? "remote-mute-host" : "both";
    }

    static final class ParsedDcInput {
        final JSONObject control;
        final JSONObject payload;

        ParsedDcInput(JSONObject control, JSONObject payload) {
            this.control = control;
            this.payload = payload;
        }
    }

    static ParsedDcInput parseDataChannelInputEnvelope(String rawText, boolean isReliable) {
        return parseDataChannelInputEnvelope(rawText, isReliable, null, null);
    }

    static ParsedDcInput parseDataChannelInputEnvelope(
        String rawText,
        boolean isReliable,
        String fallbackStreamId,
        String fallbackTargetId
    ) {
        if (rawText == null || rawText.trim().isEmpty()) {
            return null;
        }
        try {
            JSONObject root = new JSONObject(rawText);
            JSONObject payload = root.optJSONObject("payload");
            if (payload == null) {
                payload = root;
            }
            if (payload.optJSONObject("event") == null) {
                return null;
            }
            JSONObject control = root.optJSONObject("control");
            if (control == null) {
                control = new JSONObject();
            }
            if (!control.has("lane") || control.optString("lane", "").isEmpty()) {
                control.put("lane", isReliable ? "reliable" : "continuous");
            }
            if ((!payload.has("streamId") || payload.optString("streamId", "").isEmpty())
                && fallbackStreamId != null && !fallbackStreamId.isEmpty()) {
                payload.put("streamId", fallbackStreamId);
            }
            if ((!payload.has("targetId") || payload.optString("targetId", "").isEmpty())
                && fallbackTargetId != null && !fallbackTargetId.isEmpty()) {
                payload.put("targetId", fallbackTargetId);
            }
            return new ParsedDcInput(control, payload);
        } catch (JSONException ignored) {
            return null;
        }
    }

    private static void sendTextOnDataChannel(DataChannel dc, String text) {
        if (dc == null || text == null || dc.state() != DataChannel.State.OPEN) {
            return;
        }
        try {
            byte[] bytes = text.getBytes(java.nio.charset.StandardCharsets.UTF_8);
            dc.send(new DataChannel.Buffer(ByteBuffer.wrap(bytes), false));
        } catch (Throwable ignored) {
        }
    }

    private void attachInputDataChannel(StreamSession session, DataChannel dc, boolean isReliable) {
        if (dc == null) {
            return;
        }
        dc.registerObserver(new DataChannel.Observer() {
            @Override
            public void onBufferedAmountChange(long previousAmount) {}

            @Override
            public void onStateChange() {
                if (isReliable && dc.state() == DataChannel.State.OPEN) {
                    sendTextOnDataChannel(dc, "zterm-media-v1:" + session.framesSent.get());
                }
            }

            @Override
            public void onMessage(DataChannel.Buffer buffer) {
                if (buffer == null || buffer.binary || buffer.data == null) {
                    return;
                }
                byte[] bytes = new byte[buffer.data.remaining()];
                buffer.data.get(bytes);
                String text = new String(bytes, java.nio.charset.StandardCharsets.UTF_8).trim();
                if ("zterm-media-v1:sample".equals(text)) {
                    sendTextOnDataChannel(dc, "zterm-media-v1:" + session.framesSent.get());
                    return;
                }
                if (text.startsWith("zterm-media-v1:keyframe")) {
                    if (isPrivilegedWorkerActive()) {
                        scheduleH264ControlAsync(true, 0);
                    }
                    sendTextOnDataChannel(dc, "zterm-media-v1:" + session.framesSent.get());
                    return;
                }
                ParsedDcInput parsed = parseDataChannelInputEnvelope(
                    text,
                    isReliable,
                    session.streamId,
                    session.targetId
                );
                if (parsed == null) {
                    return;
                }
                JSONObject event = parsed.payload.optJSONObject("event");
                String eventKind = event != null ? event.optString("kind", "") : "";
                String eventPhase = event != null ? event.optString("phase", "").trim().toLowerCase(java.util.Locale.ROOT) : "";
                String lane = parsed.control.optString("lane", isReliable ? "reliable" : "continuous");
                int pointerId = event != null ? event.optInt("pointerId", 0) : 0;
                String moveKey = session.streamId + ":" + pointerId;
                if ("continuous".equals(lane) && "pointer".equals(eventKind) && "move".equals(eventPhase)) {
                    QueuedPointerMove prev = pendingPointerMoves.put(moveKey, new QueuedPointerMove(session, parsed.control, parsed.payload));
                    if (prev == null) {
                        dcInputExecutor.execute(() -> {
                            QueuedPointerMove latest = pendingPointerMoves.remove(moveKey);
                            if (latest == null) {
                                return;
                            }
                            try {
                                handleRemoteInput(latest.session.connId, latest.control, latest.payload, latest.session.reply);
                            } catch (Throwable err) {
                                Log.w(TAG, "DC input dispatch error: " + err.getMessage());
                            }
                        });
                    }
                    return;
                }
                final QueuedPointerMove flushedMove = ("pointer".equals(eventKind) && ("up".equals(eventPhase) || "cancel".equals(eventPhase)))
                    ? pendingPointerMoves.remove(moveKey)
                    : null;
                dcInputExecutor.execute(() -> {
                    try {
                        if (flushedMove != null) {
                            handleRemoteInput(flushedMove.session.connId, flushedMove.control, flushedMove.payload, flushedMove.session.reply);
                        }
                        handleRemoteInput(session.connId, parsed.control, parsed.payload, session.reply);
                    } catch (Throwable err) {
                        Log.w(TAG, "DC input dispatch error: " + err.getMessage());
                    }
                });
            }
        });
    }

    static ByteBuffer acquireDirectBuffer(int size) {
        int needed = Math.max(DIRECT_BUFFER_MIN_BYTES, size);
        int maxAcceptable = Math.max(needed * 4, 256 * 1024);
        ByteBuffer candidate;
        while ((candidate = DIRECT_BUFFER_POOL.poll()) != null) {
            int cap = candidate.capacity();
            if (cap >= size && cap <= maxAcceptable) {
                candidate.clear();
                return candidate;
            }
        }
        int rounded = ((needed + DIRECT_BUFFER_MIN_BYTES - 1) / DIRECT_BUFFER_MIN_BYTES) * DIRECT_BUFFER_MIN_BYTES;
        return ByteBuffer.allocateDirect(rounded);
    }

    static void releaseDirectBuffer(ByteBuffer buf) {
        if (buf == null || !buf.isDirect() || buf.capacity() > DIRECT_BUFFER_MAX_POOLED_BYTES) {
            return;
        }
        buf.clear();
        DIRECT_BUFFER_POOL.offer(buf);
    }

    private void inspectSelectedIcePair(StreamSession session) {
        PeerConnection pc = session.peerConnection;
        if (pc == null) {
            return;
        }
        try {
            pc.getStats((RTCStatsReport report) -> {
                if (report == null) {
                    return;
                }
                Map<String, RTCStats> statsMap = report.getStatsMap();
                RTCStats selected = null;
                for (RTCStats s : statsMap.values()) {
                    if (!"candidate-pair".equals(s.getType())) {
                        continue;
                    }
                    Map<String, Object> m = s.getMembers();
                    Object nominated = m.get("nominated");
                    Object state = m.get("state");
                    if (Boolean.TRUE.equals(nominated) || "succeeded".equals(String.valueOf(state))) {
                        selected = s;
                        if (Boolean.TRUE.equals(nominated)) {
                            break;
                        }
                    }
                }
                if (selected == null) {
                    return;
                }
                Map<String, Object> m = selected.getMembers();
                String localId = String.valueOf(m.get("localCandidateId"));
                String remoteId = String.valueOf(m.get("remoteCandidateId"));
                RTCStats localStats = statsMap.get(localId);
                RTCStats remoteStats = statsMap.get(remoteId);
                String localType = localStats != null ? String.valueOf(localStats.getMembers().get("candidateType")) : "unknown";
                String remoteType = remoteStats != null ? String.valueOf(remoteStats.getMembers().get("candidateType")) : "unknown";
                Object rttRaw = m.get("currentRoundTripTime");
                double rttMs = rttRaw instanceof Number ? ((Number) rttRaw).doubleValue() * 1000.0 : -1.0;
                Log.i(TAG, "ICE selected pair stream=" + session.streamId + " local=" + localType + " remote=" + remoteType + " rttMs=" + rttMs);
                boolean isRelay = "relay".equalsIgnoreCase(localType) || "relay".equalsIgnoreCase(remoteType);
                boolean isLanDirect = !isRelay && isLanDirectCandidatePair(localType, remoteType, rttMs);
                if (!session.relayOnly && isLanDirect && !session.selectedLanDirect) {
                    session.selectedLanDirect = true;
                    session.maxBitrateBps = resolveEffectiveBitrateBudget(Math.max(session.maxBitrateBps, 16_000_000), false);
                    session.fps = Math.max(session.fps, 60);
                    applyVideoSenderParameters(
                        session.videoSender,
                        session.maxBitrateBps,
                        session.fps,
                        streamPreference,
                        privilegedH264Active.get(),
                        false
                    );
                    if (privilegedH264Active.get() && isPrivilegedWorkerActive()) {
                        if (Math.min(captureWidth, captureHeight) < 1072 || captureFps < 60) {
                            final int lanBitrate = session.maxBitrateBps;
                            h264ControlExecutor.execute(() -> {
                                DisplayGeometry updatedGeo = refreshDisplayGeometry();
                                int[] lanCap = resolvePrivilegedCaptureSize(updatedGeo.width, updatedGeo.height, false, "quality", 0, 0);
                                synchronized (captureLock) {
                                    if (videoSource != null && !activeStreams.isEmpty()
                                        && isPrivilegedWorkerActive() && privilegedH264Active.get()
                                        && (Math.min(captureWidth, captureHeight) < 1072 || captureFps < 60)) {
                                        captureWidth = lanCap[0];
                                        captureHeight = lanCap[1];
                                        captureFps = 60;
                                        tryStartPrivilegedH264CapturerLocked(videoSource, lanCap[0], lanCap[1], 60, lanBitrate);
                                    }
                                }
                            });
                        } else {
                            forwardBitrateToWorkerThrottled(session.maxBitrateBps);
                        }
                    }
                    Log.i(TAG, "ICE selected LAN direct; upgraded stream=" + session.streamId + " maxBps=" + session.maxBitrateBps + " fps=" + session.fps);
                } else if (!session.relayOnly && isRelay && !session.selectedRelayPair) {
                    session.selectedRelayPair = true;
                    session.maxBitrateBps = resolveEffectiveBitrateBudget(session.maxBitrateBps, true);
                    applyVideoSenderParameters(
                        session.videoSender,
                        session.maxBitrateBps,
                        session.fps,
                        streamPreference,
                        privilegedH264Active.get(),
                        true
                    );
                    if (privilegedH264Active.get() && isPrivilegedWorkerActive()) {
                        if (Math.min(captureWidth, captureHeight) > 720 || captureFps > 30) {
                            final int relayBitrate = session.maxBitrateBps;
                            h264ControlExecutor.execute(() -> {
                                DisplayGeometry updatedGeo = refreshDisplayGeometry();
                                int[] relayCap = resolvePrivilegedCaptureSize(updatedGeo.width, updatedGeo.height, true);
                                int relayFps = Math.min(captureFps, 30);
                                synchronized (captureLock) {
                                    if (videoSource != null && !activeStreams.isEmpty()
                                        && isPrivilegedWorkerActive() && privilegedH264Active.get()
                                        && (Math.min(captureWidth, captureHeight) > 720 || captureFps > 30)) {
                                        captureWidth = relayCap[0];
                                        captureHeight = relayCap[1];
                                        captureFps = relayFps;
                                        tryStartPrivilegedH264CapturerLocked(videoSource, relayCap[0], relayCap[1], relayFps, relayBitrate);
                                    }
                                }
                            });
                        } else {
                            forwardBitrateToWorkerThrottled(session.maxBitrateBps);
                        }
                    }
                    Log.i(TAG, "ICE switched to relay; clamped stream=" + session.streamId + " maxBps=" + session.maxBitrateBps);
                }
            });
        } catch (Throwable err) {
            Log.d(TAG, "inspectSelectedIcePair ignored: " + err.getMessage());
        }
    }

    private void ensureImeMonitorRunning() {
        if (imePollFuture != null && !imePollFuture.isCancelled()) {
            return;
        }
        imePollFuture = imeMonitor.scheduleAtFixedRate(() -> {
            if (activeStreams.isEmpty()
                || (!isPrivilegedWorkerActive() && !AndroidControlAccessibilityService.isServiceActive())) {
                return;
            }
            probeAndBroadcastImeState();
        }, 1200L, 10_000L, java.util.concurrent.TimeUnit.MILLISECONDS);
    }

    private void stopImeMonitorIfUnused() {
        if (!activeStreams.isEmpty()) {
            return;
        }
        java.util.concurrent.ScheduledFuture<?> f = imePollFuture;
        imePollFuture = null;
        if (f != null) {
            f.cancel(false);
        }
        lastKnownImeShown.set(false);
    }

    private void scheduleImeStateProbe(long delayMs) {
        if (activeStreams.isEmpty()
            || (!isPrivilegedWorkerActive() && !AndroidControlAccessibilityService.isServiceActive())) {
            return;
        }
        imeMonitor.schedule(this::probeAndBroadcastImeState, delayMs, java.util.concurrent.TimeUnit.MILLISECONDS);
    }

    private void probeAndBroadcastImeState() {
        boolean privActive = isPrivilegedWorkerActive();
        AndroidControlAccessibilityService a11y = AndroidControlAccessibilityService.getActiveInstance();
        if ((!privActive && a11y == null) || activeStreams.isEmpty() || !imeProbeInFlight.compareAndSet(false, true)) {
            return;
        }
        try {
            boolean shown;
            if (a11y != null && AndroidControlAccessibilityService.isServiceActive()) {
                shown = a11y.isInputMethodWindowVisible();
            } else if (privActive) {
                JSONObject resp = workerClient.queryImeState();
                if (!resp.optBoolean("ok", false)) {
                    return;
                }
                shown = resp.optBoolean("imeShown", false);
            } else {
                return;
            }
            boolean prev = lastKnownImeShown.getAndSet(shown);
            if (prev != shown) {
                Log.i(TAG, "IME focus changed: textInputFocused=" + shown);
                for (StreamSession s : activeStreams.values()) {
                    try {
                        JSONObject status = new JSONObject();
                        status.put("type", "remote-window-stream-status");
                        JSONObject body = new JSONObject();
                        body.put("streamId", s.streamId);
                        body.put("phase", "streaming");
                        body.put("textInputFocused", shown);
                        status.put("payload", body);
                        s.reply.send(status.toString());
                    } catch (JSONException ignored) {
                    }
                }
            }
        } catch (Throwable error) {
            Log.d(TAG, "probeAndBroadcastImeState ignored: " + error.getMessage());
        } finally {
            imeProbeInFlight.set(false);
        }
    }

    private void handleAudioStart(long connId, JSONObject payload, AndroidMediaIpcServer.ReplySender reply) throws JSONException {
        String routeMode = normalizeAudioRouteMode(payload);
        boolean muteHost = "remote-mute-host".equals(routeMode);
        boolean modeChanged = !routeMode.equals(activeAudioRouteMode) || muteHost != activeAudioMuteHost;
        activeAudioRouteMode = routeMode;
        activeAudioMuteHost = muteHost;

        if ("host-only".equals(routeMode)) {
            audioSubscribers.remove(connId);
            if (audioSubscribers.isEmpty()) {
                stopAudioCapture();
            }
            if (isPrivilegedWorkerActive()) {
                try {
                    workerClient.setHostAudioMute(false);
                } catch (Throwable ignored) {
                }
            }
            sendAudioState(reply, false, null);
            return;
        }

        boolean hasPriv = isPrivilegedWorkerActive();
        boolean hasProjection = AndroidMediaProjectionService.hasGrant()
            && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
            && ContextCompat.checkSelfPermission(appContext, Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;

        if (!hasPriv && !hasProjection) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                sendAudioState(reply, false, "audio_playback_capture_requires_api_29");
            } else if (!AndroidMediaProjectionService.hasGrant()) {
                sendAudioState(reply, false, "media_projection_required");
            } else {
                sendAudioState(reply, false, "record_audio_permission_required");
            }
            return;
        }

        audioSubscribers.put(connId, reply);
        if (modeChanged && audioCaptureRunning.get()) {
            stopAudioCapture();
        }
        if (startAudioCaptureIfNeeded(hasPriv, hasProjection, muteHost)) {
            sendAudioState(reply, true, null);
        } else {
            audioSubscribers.remove(connId);
            sendAudioState(reply, false, "audio_capture_init_failed");
        }
    }

    private void handleAudioStop(long connId, AndroidMediaIpcServer.ReplySender reply) throws JSONException {
        audioSubscribers.remove(connId);
        if (audioSubscribers.isEmpty()) {
            stopAudioCapture();
        }
        sendAudioState(reply, false, null);
    }

    private void sendAudioState(AndroidMediaIpcServer.ReplySender reply, boolean active, String error)
        throws JSONException {
        JSONObject payload = new JSONObject();
        payload.put("active", active);
        payload.put("sampleRate", AUDIO_SAMPLE_RATE);
        payload.put("channels", AUDIO_CHANNELS);
        payload.put("codec", "opus");
        payload.put("routeMode", activeAudioRouteMode);
        if (error != null) {
            payload.put("error", error);
        }
        JSONObject msg = new JSONObject();
        msg.put("type", "remote-audio-state");
        msg.put("payload", payload);
        reply.send(msg.toString());
    }

    private synchronized boolean startAudioCaptureIfNeeded(boolean hasPriv, boolean hasProjection, boolean muteHost) {
        if (audioCaptureRunning.get()) {
            return true;
        }
        hostAudioPcmRing.clear();
        nextAudioPaceNs.set(0L);
        if (sharedAudioTrack != null) {
            sharedAudioTrack.setEnabled(true);
        }
        if (hasPriv) {
            try {
                AndroidPrivilegedWorkerClient.AudioStreamConnection conn =
                    workerClient.openAudioStream(AUDIO_SAMPLE_RATE, muteHost);
                privilegedAudioConn = conn;
                audioCaptureRunning.set(true);
                int outRate = conn.sampleRate;
                int outChannels = Math.max(1, conn.channels);
                Thread thread = new Thread(() -> {
                    byte[] pcmBuf = new byte[4096];
                    try {
                        while (audioCaptureRunning.get() && !audioSubscribers.isEmpty()) {
                            int len = conn.input.readInt();
                            if (len <= 0 || len > 65536) {
                                continue;
                            }
                            if (len > pcmBuf.length) {
                                pcmBuf = new byte[len];
                            }
                            conn.input.readFully(pcmBuf, 0, len);
                            hostAudioPcmRing.pushPcm16(pcmBuf, len, outRate, outChannels);
                        }
                    } catch (Throwable err) {
                        Log.i(TAG, "Privileged audio stream ended: " + err.getMessage());
                    } finally {
                        conn.close();
                        if (privilegedAudioConn == conn) {
                            privilegedAudioConn = null;
                        }
                        audioCaptureRunning.set(false);
                    }
                }, "zterm-priv-audio-cap");
                thread.setDaemon(true);
                audioCaptureThread = thread;
                thread.start();
                Log.i(TAG, "Started privileged audio capture rate=" + outRate + " ch=" + outChannels + " muteHost=" + muteHost);
                return true;
            } catch (Throwable error) {
                Log.w(TAG, "Privileged audio capture unavailable: " + error.getMessage());
                if (!hasProjection) {
                    return false;
                }
            }
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return false;
        }
        MediaProjection projection = AndroidMediaProjectionService.acquireProjectionForAudio(appContext);
        if (projection == null) {
            return false;
        }
        AudioPlaybackCaptureConfiguration config =
            new AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .build();
        AudioFormat format = new AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(AUDIO_SAMPLE_RATE)
            .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
            .build();
        int minBuf = Math.max(7680, AudioRecord.getMinBufferSize(
            AUDIO_SAMPLE_RATE, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_16BIT
        ));
        AudioRecord record;
        try {
            record = new AudioRecord.Builder()
                .setAudioPlaybackCaptureConfig(config)
                .setAudioFormat(format)
                .setBufferSizeInBytes(minBuf * 2)
                .build();
            if (record.getState() != AudioRecord.STATE_INITIALIZED) {
                record.release();
                projection.stop();
                return false;
            }
            record.startRecording();
        } catch (Throwable error) {
            Log.w(TAG, "Failed to start AudioPlaybackCapture: " + error.getMessage());
            try {
                projection.stop();
            } catch (Throwable ignored) {
            }
            return false;
        }

        audioProjection = projection;
        audioCaptureRunning.set(true);
        Thread thread = new Thread(() -> {
            byte[] buf = new byte[1920];
            try {
                while (audioCaptureRunning.get() && !audioSubscribers.isEmpty()) {
                    int n = record.read(buf, 0, buf.length);
                    if (n > 0) {
                        hostAudioPcmRing.pushPcm16(buf, n, AUDIO_SAMPLE_RATE, AUDIO_CHANNELS);
                    }
                }
            } catch (Throwable ignored) {
            } finally {
                try {
                    record.stop();
                } catch (Throwable ignored) {
                }
                try {
                    record.release();
                } catch (Throwable ignored) {
                }
                stopAudioCapture();
            }
        }, "zterm-android-audio-cap");
        thread.setDaemon(true);
        audioCaptureThread = thread;
        thread.start();
        return true;
    }

    private synchronized void stopAudioCapture() {
        audioCaptureRunning.set(false);
        hostAudioPcmRing.clear();
        nextAudioPaceNs.set(0L);
        if (sharedAudioTrack != null) {
            sharedAudioTrack.setEnabled(false);
        }
        AndroidPrivilegedWorkerClient.AudioStreamConnection privConn = privilegedAudioConn;
        privilegedAudioConn = null;
        if (privConn != null) {
            privConn.close();
        }
        Thread t = audioCaptureThread;
        audioCaptureThread = null;
        if (t != null && t != Thread.currentThread()) {
            t.interrupt();
        }
        MediaProjection proj = audioProjection;
        audioProjection = null;
        if (proj != null) {
            try {
                proj.stop();
            } catch (Throwable ignored) {
            }
        }
        if (isPrivilegedWorkerActive()) {
            try {
                workerClient.setHostAudioMute(false);
            } catch (Throwable ignored) {
            }
        }
    }

    private void handleCuStatus(String requestId, AndroidMediaIpcServer.ReplySender reply) throws JSONException {
        JSONObject payload = new JSONObject();
        payload.put("ok", true);
        payload.put("requestId", requestId);
        payload.put("status", leaseManager.buildStatusJson());
        sendCuEnvelope(reply, "remote-cu-status-response", requestId, payload);
    }

    private void handleCuClaim(
        long connId,
        String requestId,
        JSONObject payload,
        AndroidMediaIpcServer.ReplySender reply
    ) throws JSONException {
        String requester = payload.optString("requester", ownerKey(connId));
        String mode = payload.optString("mode", AndroidInputLeaseManager.MODE_CONTROL);
        long ttlMs = payload.optLong("ttlMs", AndroidInputLeaseManager.DEFAULT_LEASE_TTL_MS);
        boolean takeover = payload.optBoolean("takeover", false);
        AndroidInputLeaseManager.LeaseResult res = leaseManager.claim(requester, mode, ttlMs, takeover);
        JSONObject body = new JSONObject();
        body.put("ok", res.ok);
        body.put("requestId", requestId);
        if (res.ok) {
            body.put("lease", res.toLeaseJson());
        } else {
            body.put("error", res.error);
        }
        sendCuEnvelope(reply, "remote-cu-claim-result", requestId, body);
    }

    private void handleCuHeartbeat(
        long connId,
        String requestId,
        JSONObject payload,
        AndroidMediaIpcServer.ReplySender reply
    ) throws JSONException {
        String requester = payload.optString("requester", ownerKey(connId));
        String leaseId = payload.optString("leaseId", "");
        long epoch = payload.optLong("epoch", payload.optLong("fencingToken", 0L));
        long ttlMs = payload.optLong("ttlMs", AndroidInputLeaseManager.DEFAULT_LEASE_TTL_MS);
        AndroidInputLeaseManager.LeaseResult res = leaseManager.renew(requester, leaseId, epoch, ttlMs);
        JSONObject body = new JSONObject();
        body.put("ok", res.ok);
        body.put("requestId", requestId);
        if (!res.ok) {
            body.put("error", res.error);
        }
        sendCuEnvelope(reply, "remote-cu-heartbeat-ack", requestId, body);
    }

    private void handleCuRelease(
        long connId,
        String requestId,
        JSONObject payload,
        AndroidMediaIpcServer.ReplySender reply
    ) throws JSONException {
        String requester = payload.optString("requester", "");
        String leaseId = payload.optString("leaseId", "");
        long epoch = payload.optLong("epoch", payload.optLong("fencingToken", 0L));
        AndroidInputLeaseManager.LeaseResult res = leaseManager.release(requester, leaseId, epoch);
        JSONObject body = new JSONObject();
        body.put("ok", res.ok);
        body.put("requestId", requestId);
        body.put("epoch", res.fencingToken);
        body.put("ownership", "human_active");
        if (!res.ok) {
            body.put("error", res.error);
        }
        sendCuEnvelope(reply, "remote-cu-release-result", requestId, body);
    }

    private void handleCuAbort(String requestId, JSONObject payload, AndroidMediaIpcServer.ReplySender reply)
        throws JSONException {
        String reason = payload.optString("reason", "remote_stop");
        long nextEpoch = leaseManager.abort(reason);
        JSONObject body = new JSONObject();
        body.put("ok", true);
        body.put("requestId", requestId);
        body.put("epoch", nextEpoch);
        body.put("ownership", "human_reclaimed");
        sendCuEnvelope(reply, "remote-cu-abort-result", requestId, body);
    }

    private boolean tryDispatchViaPrivilegedWorker(String kind, JSONObject event, DisplayGeometry geo, boolean isContinuous) {
        try {
            boolean fireAndForget = false;
            JSONObject req = new JSONObject();
            switch (kind) {
                case "android-action":
                    req.put("kind", "android-action");
                    req.put("action", event.optString("action", ""));
                    break;
                case "click": {
                    req.put("kind", "tap");
                    req.put("x", resolveCoord(event, "normalizedX", "x", geo.width));
                    req.put("y", resolveCoord(event, "normalizedY", "y", geo.height));
                    break;
                }
                case "pointer": {
                    String phase = event.optString("phase", "").trim().toLowerCase(java.util.Locale.ROOT);
                    if (!"down".equals(phase) && !"move".equals(phase) && !"up".equals(phase) && !"cancel".equals(phase)) {
                        return true;
                    }
                    req.put("kind", "touch");
                    req.put("phase", phase);
                    req.put("pointerId", event.optInt("pointerId", 0));
                    req.put("x", resolveCoord(event, "normalizedX", "x", geo.width));
                    req.put("y", resolveCoord(event, "normalizedY", "y", geo.height));
                    fireAndForget = isContinuous && "move".equals(phase);
                    break;
                }
                case "gesture": {
                    req.put("kind", "swipe");
                    req.put("startX", resolveCoord(event, "startNormalizedX", "startX", geo.width));
                    req.put("startY", resolveCoord(event, "startNormalizedY", "startY", geo.height));
                    req.put("endX", resolveCoord(event, "normalizedX", "x", geo.width));
                    req.put("endY", resolveCoord(event, "normalizedY", "y", geo.height));
                    req.put("durationMs", event.optLong("durationMs", 240L));
                    break;
                }
                case "scroll": {
                    float cx = resolveCoord(event, "normalizedX", "x", geo.width);
                    float cy = resolveCoord(event, "normalizedY", "y", geo.height);
                    float dx = (float) event.optDouble("deltaX", 0.0);
                    float dy = (float) event.optDouble("deltaY", 0.0);
                    String phase = event.optString("phase", "").trim().toLowerCase(java.util.Locale.ROOT);
                    String gestureKey = event.optString("gestureId", "default");
                    int syntheticPointerId = 9000 + Math.abs(gestureKey.hashCode() % 1000);
                    if ("start".equals(phase)) {
                        activeScrollTouchPoints.put(gestureKey, new float[]{cx, cy});
                        JSONObject downReq = new JSONObject();
                        downReq.put("kind", "touch");
                        downReq.put("phase", "down");
                        downReq.put("pointerId", syntheticPointerId);
                        downReq.put("x", cx);
                        downReq.put("y", cy);
                        workerClient.injectInput(downReq);
                        float nx = clamp(cx + dx, 0f, geo.width);
                        float ny = clamp(cy + dy, 0f, geo.height);
                        activeScrollTouchPoints.put(gestureKey, new float[]{nx, ny});
                        req.put("kind", "touch");
                        req.put("phase", "move");
                        req.put("pointerId", syntheticPointerId);
                        req.put("x", nx);
                        req.put("y", ny);
                        break;
                    }
                    if ("update".equals(phase)) {
                        float[] cur = activeScrollTouchPoints.get(gestureKey);
                        float sx = cur != null ? cur[0] : cx;
                        float sy = cur != null ? cur[1] : cy;
                        float nx = clamp(sx + dx, 0f, geo.width);
                        float ny = clamp(sy + dy, 0f, geo.height);
                        activeScrollTouchPoints.put(gestureKey, new float[]{nx, ny});
                        req.put("kind", "touch");
                        req.put("phase", "move");
                        req.put("pointerId", syntheticPointerId);
                        req.put("x", nx);
                        req.put("y", ny);
                        break;
                    }
                    if ("end".equals(phase) || "cancel".equals(phase)) {
                        float[] cur = activeScrollTouchPoints.remove(gestureKey);
                        float ex = cur != null ? cur[0] : cx;
                        float ey = cur != null ? cur[1] : cy;
                        req.put("kind", "touch");
                        req.put("phase", "cancel".equals(phase) ? "cancel" : "up");
                        req.put("pointerId", syntheticPointerId);
                        req.put("x", ex);
                        req.put("y", ey);
                        break;
                    }
                    float mag = (float) Math.hypot(dx, dy);
                    float scale = (mag > 0f && mag < 160f) ? (160f / mag) : 1f;
                    req.put("kind", "swipe");
                    req.put("startX", cx);
                    req.put("startY", cy);
                    req.put("endX", clamp(cx + dx * scale, 0f, geo.width));
                    req.put("endY", clamp(cy + dy * scale, 0f, geo.height));
                    req.put("durationMs", 140L);
                    break;
                }
                case "key": {
                    String text = event.optString("text", "");
                    if (!text.isEmpty()) {
                        AndroidControlAccessibilityService a11y = AndroidControlAccessibilityService.getActiveInstance();
                        if (a11y != null && a11y.commitTextToFocusedNode(text)) {
                            return true;
                        }
                        req.put("kind", "text");
                        req.put("text", text);
                        break;
                    }
                    String key = event.optString("key", "");
                    if ("Escape".equalsIgnoreCase(key) || "GoBack".equalsIgnoreCase(key)) {
                        req.put("kind", "android-action");
                        req.put("action", "back");
                        break;
                    }
                    Integer keyCode = resolveNamedAndroidKeyCode(key);
                    if (keyCode != null) {
                        req.put("kind", "keycode");
                        req.put("keyCode", keyCode);
                        break;
                    }
                    return true;
                }
                case "focus":
                    return true;
                default:
                    return false;
            }
            if (fireAndForget) {
                return workerClient.injectInputFireAndForget(req);
            }
            JSONObject resp = workerClient.injectInput(req);
            boolean ok = resp.optBoolean("ok", false);
            if (!ok) {
                Log.w(TAG, "privileged injectInput failed kind=" + kind + " resp=" + resp);
            }
            return ok;
        } catch (Throwable err) {
            Log.w(TAG, "privileged injectInput threw kind=" + kind + ": " + err.getMessage());
            return false;
        }
    }

    private void handleCuScreenshot(String requestId, JSONObject payload, AndroidMediaIpcServer.ReplySender reply)
        throws JSONException {
        JSONObject resp = null;
        if (isPrivilegedWorkerActive()) {
            resp = workerClient.captureFrame();
        }
        AndroidControlAccessibilityService a11y = AndroidControlAccessibilityService.getActiveInstance();
        if (resp == null || !resp.optBoolean("ok", false)) {
            if (a11y != null) {
                int maxEdge = payload.optInt("maxEdge", 1280);
                int quality = payload.optInt("quality", 80);
                String format = payload.optString("format", "png");
                resp = a11y.captureScreenshotJson(maxEdge, format, quality);
            } else if (resp == null) {
                resp = new JSONObject();
                resp.put("ok", false);
                resp.put("error", "accessibility_service_inactive");
            }
        }
        if (payload.optBoolean("withTree", false) && resp.optBoolean("ok", false)) {
            int maxDepth = payload.optInt("maxDepth", 6);
            int maxNodes = payload.optInt("maxNodes", 250);
            if (a11y != null) {
                resp.put("uiTree", a11y.dumpUiTree(maxDepth, maxNodes));
            } else if (isPrivilegedWorkerActive()) {
                JSONObject treeResp = workerClient.dumpUiTree(maxDepth, maxNodes);
                if (treeResp.optBoolean("ok", false) && treeResp.has("uiTree")) {
                    resp.put("uiTree", treeResp.get("uiTree"));
                }
            }
        }
        resp.put("requestId", requestId);
        sendCuEnvelope(reply, "remote-cu-screenshot-response", requestId, resp);
    }

    private void handleCuTree(String requestId, JSONObject payload, AndroidMediaIpcServer.ReplySender reply)
        throws JSONException {
        int maxDepth = payload.optInt("maxDepth", 6);
        int maxNodes = payload.optInt("maxNodes", 250);
        AndroidControlAccessibilityService a11y = AndroidControlAccessibilityService.getActiveInstance();
        JSONObject body = new JSONObject();
        body.put("requestId", requestId);
        if (a11y != null) {
            body.put("ok", true);
            body.put("uiTree", a11y.dumpUiTree(maxDepth, maxNodes));
        } else if (isPrivilegedWorkerActive()) {
            JSONObject workerTree = workerClient.dumpUiTree(maxDepth, maxNodes);
            boolean ok = workerTree.optBoolean("ok", false);
            body.put("ok", ok);
            if (ok && workerTree.has("uiTree")) {
                body.put("uiTree", workerTree.get("uiTree"));
            } else {
                body.put("error", workerTree.optString("error", "uiautomator_failed"));
            }
        } else {
            body.put("ok", false);
            body.put("error", "accessibility_service_inactive");
        }
        sendCuEnvelope(reply, "remote-cu-tree-response", requestId, body);
    }

    private void handleCuAct(
        long connId,
        String requestId,
        JSONObject payload,
        AndroidMediaIpcServer.ReplySender reply
    ) throws JSONException {
        String leaseId = payload.optString("leaseId", "");
        long epoch = payload.optLong("epoch", payload.optLong("fencingToken", 0L));
        String requester = payload.optString("requester", "");
        AndroidInputLeaseManager.LeaseResult auth =
            leaseManager.verifyWriteAccess(requester, leaseId, epoch, false);
        JSONObject body = new JSONObject();
        body.put("requestId", requestId);
        body.put("epoch", auth.fencingToken);
        if (!auth.ok) {
            body.put("ok", false);
            body.put("error", auth.error);
            body.put("results", new JSONArray());
            sendCuEnvelope(reply, "remote-cu-act-response", requestId, body);
            return;
        }

        AndroidControlAccessibilityService a11y = AndroidControlAccessibilityService.getActiveInstance();
        JSONArray steps = payload.optJSONArray("actions");
        if (steps == null) {
            steps = new JSONArray();
            JSONObject single = payload.optJSONObject("action");
            steps.put(single != null ? single : payload);
        }

        JSONArray results = new JSONArray();
        String failedError = null;
        for (int i = 0; i < steps.length(); i++) {
            JSONObject step = steps.optJSONObject(i);
            if (step == null) {
                continue;
            }
            JSONObject stepRes = executeCuStep(a11y, step);
            results.put(stepRes);
            if (!stepRes.optBoolean("ok", false)) {
                failedError = stepRes.optString("error", "cu_step_failed");
                break;
            }
        }
        body.put("ok", failedError == null);
        body.put("results", results);
        body.put("error", failedError != null ? failedError : JSONObject.NULL);
        sendCuEnvelope(reply, "remote-cu-act-response", requestId, body);
    }

    private JSONObject executeCuStep(AndroidControlAccessibilityService a11y, JSONObject step) throws JSONException {
        JSONObject res = new JSONObject();
        String kind = step.optString("kind", step.optString("type", "")).trim().toLowerCase();
        DisplayGeometry geo = queryDisplayGeometry();
        switch (kind) {
            case "click":
            case "tap": {
                float x = resolveCoord(step, "normalizedX", "x", geo.width);
                float y = resolveCoord(step, "normalizedY", "y", geo.height);
                if (isPrivilegedWorkerActive()) {
                    JSONObject req = new JSONObject().put("kind", "tap").put("x", x).put("y", y);
                    JSONObject resp = workerClient.injectInput(req);
                    if (resp.optBoolean("ok", false)) {
                        return res.put("ok", true).put("error", JSONObject.NULL);
                    }
                }
                if (a11y == null) {
                    return res.put("ok", false).put("error", "accessibility_service_inactive");
                }
                boolean ok = a11y.dispatchTap(x, y, step.optLong("durationMs", 60L));
                return res.put("ok", ok).put("error", ok ? JSONObject.NULL : "tap_failed");
            }
            case "swipe": {
                float sx = resolveCoord(step, "startNormalizedX", "startX", geo.width);
                float sy = resolveCoord(step, "startNormalizedY", "startY", geo.height);
                float ex = resolveCoord(step, "endNormalizedX", "endX", geo.width);
                float ey = resolveCoord(step, "endNormalizedY", "endY", geo.height);
                long dur = step.optLong("durationMs", 240L);
                if (isPrivilegedWorkerActive()) {
                    JSONObject req = new JSONObject().put("kind", "swipe")
                        .put("startX", sx).put("startY", sy).put("endX", ex).put("endY", ey).put("durationMs", dur);
                    JSONObject resp = workerClient.injectInput(req);
                    if (resp.optBoolean("ok", false)) {
                        return res.put("ok", true).put("error", JSONObject.NULL);
                    }
                }
                if (a11y == null) {
                    return res.put("ok", false).put("error", "accessibility_service_inactive");
                }
                boolean ok = a11y.dispatchSwipe(sx, sy, ex, ey, dur);
                return res.put("ok", ok).put("error", ok ? JSONObject.NULL : "swipe_failed");
            }
            case "text":
            case "type": {
                String text = step.optString("text", "");
                if (isPrivilegedWorkerActive()) {
                    JSONObject resp = workerClient.injectInput(new JSONObject().put("kind", "text").put("text", text));
                    if (resp.optBoolean("ok", false)) {
                        return res.put("ok", true).put("error", JSONObject.NULL);
                    }
                }
                if (a11y == null) {
                    return res.put("ok", false).put("error", "accessibility_service_inactive");
                }
                boolean ok = a11y.commitTextToFocusedNode(text);
                return res.put("ok", ok).put("error", ok ? JSONObject.NULL : "text_commit_failed");
            }
            case "action":
            case "android-action": {
                String action = step.optString("action", "");
                if (isPrivilegedWorkerActive()) {
                    JSONObject resp = workerClient.injectInput(new JSONObject().put("kind", "android-action").put("action", action));
                    if (resp.optBoolean("ok", false)) {
                        return res.put("ok", true).put("error", JSONObject.NULL);
                    }
                }
                boolean ok = AndroidControlAccessibilityService.performAndroidAction(action, appContext);
                return res.put("ok", ok).put("error", ok ? JSONObject.NULL : "android_action_failed");
            }
            default:
                return res.put("ok", false).put("error", "unsupported_cu_action");
        }
    }

    private void ensureSharedPipelineLocked(int width, int height, int fps, int initialBitrateBps, boolean relayOnly) {
        if (sharedVideoTrack != null && (screenCapturer != null || privilegedCapturerRunning.get()) && peerConnectionFactory != null) {
            return;
        }
        boolean hasProjection = AndroidMediaProjectionService.hasGrant();
        boolean workerActive = isPrivilegedWorkerActive();
        boolean preferPrivileged = shouldPreferPrivilegedVideoPath(workerActive, hasProjection);
        Intent grantData = hasProjection ? AndroidMediaProjectionService.cloneGrantData() : null;
        if (grantData == null && !workerActive) {
            return;
        }
        if (eglBase == null) {
            eglBase = EglBase.create();
        }
        if (peerConnectionFactory == null) {
            PeerConnectionFactory.initialize(
                PeerConnectionFactory.InitializationOptions.builder(appContext)
                    .createInitializationOptions()
            );
            audioDeviceModule = JavaAudioDeviceModule.builder(appContext)
                .setSampleRate(AUDIO_SAMPLE_RATE)
                .setUseStereoInput(true)
                .setUseHardwareAcousticEchoCanceler(false)
                .setUseHardwareNoiseSuppressor(false)
                .setAudioBufferCallback((audioBuffer, audioFormat, channelCount, sampleRate, bytesRead, captureTimeNs) -> {
                    long nowNs = System.nanoTime();
                    long targetNs = nextAudioPaceNs.get();
                    if (targetNs == 0L || nowNs - targetNs > 50_000_000L) {
                        targetNs = nowNs + AUDIO_PACE_INTERVAL_NS;
                    } else {
                        targetNs += AUDIO_PACE_INTERVAL_NS;
                    }
                    nextAudioPaceNs.set(targetNs);
                    long waitNs = targetNs - nowNs;
                    if (waitNs > 0L) {
                        LockSupport.parkNanos(waitNs);
                    }
                    int dstBytes = audioBuffer.capacity();
                    if (audioCaptureRunning.get()) {
                        hostAudioPcmRing.drain10ms(audioBuffer, dstBytes);
                    } else {
                        audioBuffer.clear();
                        for (int i = 0; i < dstBytes; i++) {
                            audioBuffer.put((byte) 0);
                        }
                        audioBuffer.flip();
                    }
                    return System.nanoTime();
                })
                .createAudioDeviceModule();
            // Never open the device microphone; host audio feeds solely from AudioPlaybackCapture/worker.
            audioDeviceModule.setAudioRecordEnabled(false);
            DefaultVideoEncoderFactory baseEncoderFactory =
                new DefaultVideoEncoderFactory(eglBase.getEglBaseContext(), true, true);
            VideoEncoderFactory encoderFactory = new PrivilegedH264VideoEncoderFactory(baseEncoderFactory);
            DefaultVideoDecoderFactory decoderFactory =
                new DefaultVideoDecoderFactory(eglBase.getEglBaseContext());
            peerConnectionFactory = PeerConnectionFactory.builder()
                .setAudioDeviceModule(audioDeviceModule)
                .setVideoEncoderFactory(encoderFactory)
                .setVideoDecoderFactory(decoderFactory)
                .createPeerConnectionFactory();
            MediaConstraints audioConstraints = new MediaConstraints();
            audioConstraints.mandatory.add(new MediaConstraints.KeyValuePair("googEchoCancellation", "false"));
            audioConstraints.mandatory.add(new MediaConstraints.KeyValuePair("googAutoGainControl", "false"));
            audioConstraints.mandatory.add(new MediaConstraints.KeyValuePair("googNoiseSuppression", "false"));
            audioConstraints.mandatory.add(new MediaConstraints.KeyValuePair("googHighpassFilter", "false"));
            sharedAudioSource = peerConnectionFactory.createAudioSource(audioConstraints);
            sharedAudioTrack = peerConnectionFactory.createAudioTrack("audio", sharedAudioSource);
            sharedAudioTrack.setEnabled(audioCaptureRunning.get());
        }
        if (preferPrivileged) {
            int[] capped = resolvePrivilegedCaptureSize(width, height, relayOnly, streamPreference, width, height);
            captureWidth = capped[0];
            captureHeight = capped[1];
            captureFps = resolvePrivilegedCaptureFps(fps, relayOnly, streamPreference);
        } else {
            captureWidth = Math.max(16, width & ~15);
            captureHeight = Math.max(16, height & ~15);
            captureFps = Math.max(15, Math.min(60, fps));
        }
        boolean started = false;
        if (preferPrivileged) {
            videoSource = peerConnectionFactory.createVideoSource(false);
            sharedCaptureSource = "AndroidSurfaceControl";
            started = tryStartPrivilegedH264CapturerLocked(videoSource, captureWidth, captureHeight, captureFps, initialBitrateBps);
            if (!started && grantData == null) {
                videoSource.adaptOutputFormat(captureWidth, captureHeight, Math.min(captureFps, 10));
                startPrivilegedFrameCapturerLocked(videoSource, captureWidth, captureHeight, Math.min(captureFps, 10));
                started = true;
            } else if (!started) {
                videoSource.dispose();
                videoSource = null;
            }
        }
        if (!started && grantData != null) {
            if (surfaceTextureHelper == null) {
                surfaceTextureHelper = SurfaceTextureHelper.create("zterm-android-cap", eglBase.getEglBaseContext());
            }
            videoSource = peerConnectionFactory.createVideoSource(true);
            videoSource.adaptOutputFormat(captureWidth, captureHeight, captureFps);
            screenCapturer = new ScreenCapturerAndroid(grantData, new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    Log.i(TAG, "MediaProjection stopped by OS");
                    AndroidMediaProjectionService.clearGrant();
                    stopAll();
                }
            });
            screenCapturer.initialize(surfaceTextureHelper, appContext, videoSource.getCapturerObserver());
            screenCapturer.startCapture(captureWidth, captureHeight, captureFps);
            sharedCaptureSource = "AndroidMediaProjection";
        }
        sharedVideoTrack = peerConnectionFactory.createVideoTrack("zterm-screen-video", videoSource);
        sharedVideoTrack.setEnabled(true);
    }

    private boolean hasRelayOnlySession() {
        for (StreamSession session : activeStreams.values()) {
            if (session.relayOnly || session.selectedRelayPair) {
                return true;
            }
        }
        return false;
    }

    private void scheduleH264ControlAsync(boolean requestKeyframe, int bitrateBps) {
        if (requestKeyframe) {
            pendingKeyframeControl.set(true);
        }
        if (bitrateBps > 0) {
            pendingBitrateControlBps.set(bitrateBps);
        }
        if (!h264ControlDispatchScheduled.compareAndSet(false, true)) {
            return;
        }
        h264ControlExecutor.execute(() -> {
            try {
                while (true) {
                    boolean needKey = pendingKeyframeControl.getAndSet(false);
                    int nextBitrate = pendingBitrateControlBps.getAndSet(0);
                    if (!needKey && nextBitrate <= 0) {
                        break;
                    }
                    if (!isPrivilegedWorkerActive() || !privilegedH264Active.get()) {
                        continue;
                    }
                    try {
                        int clamped = nextBitrate > 0
                            ? resolveEffectiveBitrateBudget(nextBitrate, hasRelayOnlySession())
                            : 0;
                        workerClient.sendH264StreamControl(needKey, clamped, false);
                    } catch (Throwable ignored) {
                    }
                }
            } finally {
                h264ControlDispatchScheduled.set(false);
                if (pendingKeyframeControl.get() || pendingBitrateControlBps.get() > 0) {
                    scheduleH264ControlAsync(false, 0);
                }
            }
        });
    }

    private void forwardBitrateToWorkerThrottled(int bitrateBps) {
        long now = System.currentTimeMillis();
        if (now - lastBitrateControlAtMs < 250L) {
            return;
        }
        lastBitrateControlAtMs = now;
        scheduleH264ControlAsync(false, bitrateBps);
    }

    private boolean tryStartPrivilegedH264CapturerLocked(
        VideoSource source,
        int targetW,
        int targetH,
        int fps,
        int bitrateBps
    ) {
        stopPrivilegedFrameCapturerLocked();
        AndroidPrivilegedWorkerClient.H264StreamConnection conn;
        int clampedBitrate;
        try {
            boolean relay = hasRelayOnlySession();
            clampedBitrate = resolveInitialPrivilegedBitrateBudget(bitrateBps, relay);
            String bitrateMode = relay ? "CBR" : "VBR";
            conn = workerClient.openH264Stream(targetW, targetH, fps, clampedBitrate, bitrateMode);
        } catch (Throwable error) {
            Log.w(TAG, "Privileged H264 stream unavailable, falling back to screencap: " + error.getMessage());
            return false;
        }

        h264StreamConn = conn;
        final long streamGen = h264StreamGeneration.incrementAndGet();
        h264PtsAnchor.reset();
        cachedLastIdr = null;
        captureWidth = conn.width;
        captureHeight = conn.height;
        captureFps = conn.fps;
        cachedH264ConfigBytes = null;
        passthroughToI420Warned.set(false);
        privilegedH264Active.set(true);
        privilegedCapturerRunning.set(true);
        // Never let WebRTC VideoAdapter drop pre-encoded H.264 frames; encoder caps FPS upstream.
        videoSource.adaptOutputFormat(conn.width, conn.height, 120);

        synchronized (privilegedFrameDeliveryLock) {
            if (videoSource == source) {
                source.getCapturerObserver().onCapturerStarted(true);
            }
        }
        Log.i(
            TAG,
            "PrivilegedH264Capturer started " + conn.width + "x" + conn.height + "@" + conn.fps + "fps"
                + " bitrate=" + clampedBitrate + " mode=" + conn.bitrateMode + " tier=" + conn.encoderTier
        );

        privilegedCapturerThread = new Thread(() -> {
            long frameCount = 0L;
            long encodedSeq = 0L;
            boolean readerResyncNeeded = false;
            long lastReaderResyncReqMs = 0L;
            byte[] headerBuf = new byte[AndroidShellWorkerMain.H264_HEADER_BYTES];
            byte[] readBuf = new byte[256 * 1024];
            try {
                while (privilegedCapturerRunning.get() && privilegedH264Active.get()) {
                    try {
                        conn.input.readFully(headerBuf);
                    } catch (java.net.SocketTimeoutException timeout) {
                        continue;
                    }
                    AndroidShellWorkerMain.H264FrameHeader hdr = AndroidShellWorkerMain.parseH264FrameHeader(headerBuf);
                    if (hdr == null) {
                        Log.w(TAG, "PrivilegedH264Capturer invalid frame header");
                        break;
                    }
                    if (hdr.payloadLength > readBuf.length) {
                        readBuf = new byte[Math.max(hdr.payloadLength, readBuf.length * 2)];
                    }
                    conn.input.readFully(readBuf, 0, hdr.payloadLength);
                    if ((hdr.flags & AndroidShellWorkerMain.H264_FLAG_CONFIG) != 0) {
                        cachedH264ConfigBytes = Arrays.copyOf(readBuf, hdr.payloadLength);
                        continue;
                    }
                    boolean isKey = (hdr.flags & AndroidShellWorkerMain.H264_FLAG_KEYFRAME) != 0;
                    int queuedBytes = 0;
                    try {
                        queuedBytes = conn.input.available();
                    } catch (Throwable ignored) {
                    }
                    if (shouldSkipQueuedDeltaFrame(readerResyncNeeded, queuedBytes, isKey)) {
                        readerResyncNeeded = true;
                        long nowMs = System.currentTimeMillis();
                        if (nowMs - lastReaderResyncReqMs >= KEYFRAME_REQUEST_MIN_INTERVAL_MS) {
                            lastReaderResyncReqMs = nowMs;
                            scheduleH264ControlAsync(true, 0);
                        }
                        continue;
                    }
                    if (isKey) {
                        readerResyncNeeded = false;
                    }
                    byte[] cfg = cachedH264ConfigBytes;
                    boolean prependCfg = isKey && cfg != null && cfg.length > 0 && !startsWithSpsNal(readBuf, hdr.payloadLength);
                    int totalLen = (prependCfg ? cfg.length : 0) + hdr.payloadLength;
                    ByteBuffer directBuf = acquireDirectBuffer(totalLen);
                    if (prependCfg) {
                        directBuf.put(cfg);
                    }
                    directBuf.put(readBuf, 0, hdr.payloadLength);
                    directBuf.flip();
                    if (isKey) {
                        byte[] idrCopy = new byte[totalLen];
                        if (prependCfg) {
                            System.arraycopy(cfg, 0, idrCopy, 0, cfg.length);
                            System.arraycopy(readBuf, 0, idrCopy, cfg.length, hdr.payloadLength);
                        } else {
                            System.arraycopy(readBuf, 0, idrCopy, 0, hdr.payloadLength);
                        }
                        cacheIdrFrame(idrCopy, conn.width, conn.height, streamGen);
                    }
                    long seq = ++encodedSeq;
                    long captureTimeNs = h264PtsAnchor.resolveCaptureTimeNs(hdr.ptsUs, streamGen, System.nanoTime());
                    EncodedH264FrameBuffer encodedBuf = new EncodedH264FrameBuffer(
                        conn.width,
                        conn.height,
                        directBuf,
                        totalLen,
                        isKey,
                        seq,
                        streamGen
                    );
                    VideoFrame frame = new VideoFrame(encodedBuf, 0, captureTimeNs);
                    synchronized (privilegedFrameDeliveryLock) {
                        try {
                            if (privilegedCapturerRunning.get() && videoSource == source) {
                                source.getCapturerObserver().onFrameCaptured(frame);
                            }
                        } finally {
                            frame.release();
                        }
                    }
                    frameCount++;
                    if (frameCount == 1L || frameCount % 120L == 0L) {
                        Log.i(TAG, "PrivilegedH264Capturer frame #" + frameCount + " " + conn.width + "x" + conn.height + " key=" + isKey + " bytes=" + totalLen);
                    }
                }
            } catch (Throwable error) {
                if (privilegedCapturerRunning.get()) {
                    Log.w(TAG, "PrivilegedH264Capturer stopped on error: " + error.getMessage());
                }
            } finally {
                privilegedH264Active.set(false);
                conn.close();
                Log.i(TAG, "PrivilegedH264Capturer exited frames=" + frameCount);
            }
        }, "zterm-priv-h264");
        privilegedCapturerThread.setDaemon(true);
        privilegedCapturerThread.start();
        return true;
    }

    static boolean shouldSkipQueuedDeltaFrame(boolean resyncNeeded, int availableBytes, boolean isKeyFrame) {
        return !isKeyFrame && (resyncNeeded || availableBytes >= READER_BACKLOG_DROP_BYTES);
    }

    static boolean shouldPreferPrivilegedVideoPath(boolean workerActive, boolean hasProjection) {
        return workerActive;
    }

    void cacheIdrFrame(byte[] annexB, int width, int height, long generation) {
        if (annexB == null || annexB.length == 0 || width <= 0 || height <= 0) {
            return;
        }
        cachedLastIdr = new CachedIdrFrame(annexB, width, height, generation, System.currentTimeMillis());
    }

    CachedIdrFrame getMatchingCachedIdr(int expectedWidth, int expectedHeight, long expectedGeneration) {
        CachedIdrFrame cached = cachedLastIdr;
        if (cached != null && cached.matches(expectedWidth, expectedHeight, expectedGeneration)) {
            return cached;
        }
        return null;
    }

    CachedIdrFrame getFreshMatchingCachedIdr(int expectedWidth, int expectedHeight, long expectedGeneration, long nowMs) {
        CachedIdrFrame cached = getMatchingCachedIdr(expectedWidth, expectedHeight, expectedGeneration);
        if (cached != null && cached.isFresh(nowMs, CACHED_IDR_MAX_AGE_MS)) {
            return cached;
        }
        return null;
    }

    static boolean startsWithSpsNal(byte[] annexB) {
        return startsWithSpsNal(annexB, annexB != null ? annexB.length : 0);
    }

    static boolean startsWithSpsNal(byte[] annexB, int length) {
        if (annexB == null || length < 4 || length > annexB.length) {
            return false;
        }
        int nalIndex = -1;
        if (length >= 5 && annexB[0] == 0 && annexB[1] == 0 && annexB[2] == 0 && annexB[3] == 1) {
            nalIndex = 4;
        } else if (annexB[0] == 0 && annexB[1] == 0 && annexB[2] == 1) {
            nalIndex = 3;
        }
        if (nalIndex < 0 || nalIndex >= length) {
            return false;
        }
        return (annexB[nalIndex] & 0x1F) == 7;
    }

    private final class EncodedH264FrameBuffer implements VideoFrame.Buffer {
        private final int width;
        private final int height;
        private ByteBuffer directBuf;
        private final int length;
        private final boolean keyFrame;
        private final long frameSeq;
        private final long streamGeneration;
        private int refCount = 1;

        EncodedH264FrameBuffer(int width, int height, ByteBuffer directBuf, int length, boolean keyFrame, long frameSeq, long streamGeneration) {
            this.width = width;
            this.height = height;
            this.directBuf = directBuf;
            this.length = length;
            this.keyFrame = keyFrame;
            this.frameSeq = frameSeq;
            this.streamGeneration = streamGeneration;
        }

        synchronized ByteBuffer duplicatePayload() {
            if (directBuf == null || length <= 0) {
                return null;
            }
            ByteBuffer dup = directBuf.duplicate();
            dup.position(0);
            dup.limit(Math.min(length, dup.capacity()));
            return dup;
        }

        int getLength() {
            return length;
        }

        boolean isKeyFrame() {
            return keyFrame;
        }

        long getFrameSeq() {
            return frameSeq;
        }

        long getStreamGeneration() {
            return streamGeneration;
        }

        @Override
        public int getWidth() {
            return width;
        }

        @Override
        public int getHeight() {
            return height;
        }

        @Override
        public VideoFrame.I420Buffer toI420() {
            if (passthroughToI420Warned.compareAndSet(false, true)) {
                Log.w(TAG, "H264 passthrough bypassed via toI420() — WebRTC attempted CPU conversion!");
            }
            return JavaI420Buffer.allocate(Math.max(16, width), Math.max(16, height));
        }

        @Override
        public void retain() {
            synchronized (this) {
                refCount++;
            }
        }

        @Override
        public void release() {
            ByteBuffer toPool = null;
            synchronized (this) {
                refCount--;
                if (refCount == 0 && directBuf != null) {
                    toPool = directBuf;
                    directBuf = null;
                }
            }
            if (toPool != null) {
                releaseDirectBuffer(toPool);
            }
        }

        @Override
        public VideoFrame.Buffer cropAndScale(int cropX, int cropY, int cropWidth, int cropHeight, int scaleWidth, int scaleHeight) {
            retain();
            return this;
        }
    }

    private final class PrivilegedH264VideoEncoderFactory implements VideoEncoderFactory {
        private final DefaultVideoEncoderFactory delegate;

        PrivilegedH264VideoEncoderFactory(DefaultVideoEncoderFactory delegate) {
            this.delegate = delegate;
        }

        @Override
        public VideoEncoder createEncoder(VideoCodecInfo info) {
            if (info != null && "H264".equalsIgnoreCase(info.name) && privilegedH264Active.get()) {
                return new PrivilegedH264PassthroughEncoder();
            }
            return delegate.createEncoder(info);
        }

        @Override
        public VideoCodecInfo[] getSupportedCodecs() {
            return delegate.getSupportedCodecs();
        }
    }

    private final class PrivilegedH264PassthroughEncoder implements VideoEncoder {
        private Callback callback;
        private int width;
        private int height;
        private boolean awaitingKeyframe = true;
        private long lastEmittedSeq = -1L;
        private long activeStreamGeneration = -1L;
        private long lastKeyframeRequestMs = 0L;
        private long lastCachedIdrReplayMs = 0L;

        private void requestKeyframeThrottled(boolean immediate) {
            if (!isPrivilegedWorkerActive()) {
                return;
            }
            long now = System.currentTimeMillis();
            if (!immediate && lastKeyframeRequestMs != 0L && now - lastKeyframeRequestMs < KEYFRAME_REQUEST_MIN_INTERVAL_MS) {
                return;
            }
            lastKeyframeRequestMs = now;
            scheduleH264ControlAsync(true, 0);
        }

        private void tryReplayCachedIdr(boolean immediate) {
            Callback cb = this.callback;
            if (cb == null) {
                return;
            }
            long nowMs = System.currentTimeMillis();
            if (!immediate && lastCachedIdrReplayMs != 0L && nowMs - lastCachedIdrReplayMs < KEYFRAME_REQUEST_MIN_INTERVAL_MS) {
                return;
            }
            int expectedW = captureWidth > 0 ? captureWidth : this.width;
            int expectedH = captureHeight > 0 ? captureHeight : this.height;
            long currentGen = h264StreamGeneration.get();
            CachedIdrFrame cached = getFreshMatchingCachedIdr(expectedW, expectedH, currentGen, nowMs);
            if (cached == null) {
                return;
            }
            lastCachedIdrReplayMs = nowMs;
            ByteBuffer direct = acquireDirectBuffer(cached.annexB.length);
            direct.put(cached.annexB);
            direct.flip();
            EncodedImage encoded = EncodedImage.builder()
                .setBuffer(direct, () -> releaseDirectBuffer(direct))
                .setEncodedWidth(cached.width)
                .setEncodedHeight(cached.height)
                .setCaptureTimeNs(System.nanoTime())
                .setFrameType(EncodedImage.FrameType.VideoFrameKey)
                .setRotation(0)
                .createEncodedImage();
            try {
                cb.onEncodedFrame(encoded, new CodecSpecificInfoH264());
                for (StreamSession s : activeStreams.values()) {
                    s.framesSent.incrementAndGet();
                }
            } finally {
                encoded.release();
            }
        }

        @Override
        public boolean isHardwareEncoder() {
            return true;
        }

        @Override
        public org.webrtc.VideoCodecStatus initEncode(Settings settings, Callback encodeCallback) {
            this.callback = encodeCallback;
            this.width = settings != null ? settings.width : 0;
            this.height = settings != null ? settings.height : 0;
            this.awaitingKeyframe = true;
            this.lastEmittedSeq = -1L;
            this.activeStreamGeneration = -1L;
            this.lastKeyframeRequestMs = 0L;
            this.lastCachedIdrReplayMs = 0L;
            tryReplayCachedIdr(true);
            requestKeyframeThrottled(true);
            return VideoCodecStatus.OK;
        }

        @Override
        public VideoCodecStatus release() {
            this.callback = null;
            this.awaitingKeyframe = true;
            this.lastEmittedSeq = -1L;
            this.activeStreamGeneration = -1L;
            return VideoCodecStatus.OK;
        }

        @Override
        public VideoCodecStatus encode(VideoFrame frame, EncodeInfo info) {
            if (callback == null || frame == null) {
                return VideoCodecStatus.OK;
            }
            if (info != null && info.frameTypes != null) {
                for (EncodedImage.FrameType ft : info.frameTypes) {
                    if (ft == EncodedImage.FrameType.VideoFrameKey) {
                        awaitingKeyframe = true;
                        requestKeyframeThrottled(false);
                        break;
                    }
                }
            }
            VideoFrame.Buffer buf = frame.getBuffer();
            if (!(buf instanceof EncodedH264FrameBuffer)) {
                return VideoCodecStatus.OK;
            }
            EncodedH264FrameBuffer h264 = (EncodedH264FrameBuffer) buf;
            if (h264.getStreamGeneration() != activeStreamGeneration) {
                activeStreamGeneration = h264.getStreamGeneration();
                lastEmittedSeq = -1L;
                awaitingKeyframe = !h264.isKeyFrame();
                if (awaitingKeyframe) {
                    requestKeyframeThrottled(true);
                    return VideoCodecStatus.OK;
                }
            }
            if (h264.isKeyFrame()) {
                awaitingKeyframe = false;
                lastEmittedSeq = h264.getFrameSeq();
            } else if (awaitingKeyframe || (lastEmittedSeq >= 0L && h264.getFrameSeq() != lastEmittedSeq + 1L)) {
                awaitingKeyframe = true;
                requestKeyframeThrottled(false);
                return VideoCodecStatus.OK;
            } else {
                lastEmittedSeq = h264.getFrameSeq();
            }
            ByteBuffer view = h264.duplicatePayload();
            if (view == null || h264.getLength() == 0) {
                return VideoCodecStatus.OK;
            }
            h264.retain();
            EncodedImage encoded = EncodedImage.builder()
                .setBuffer(view, h264::release)
                .setEncodedWidth(h264.getWidth() > 0 ? h264.getWidth() : width)
                .setEncodedHeight(h264.getHeight() > 0 ? h264.getHeight() : height)
                .setCaptureTimeNs(frame.getTimestampNs())
                .setFrameType(h264.isKeyFrame() ? EncodedImage.FrameType.VideoFrameKey : EncodedImage.FrameType.VideoFrameDelta)
                .setRotation(0)
                .createEncodedImage();
            try {
                callback.onEncodedFrame(encoded, new CodecSpecificInfoH264());
                for (StreamSession s : activeStreams.values()) {
                    s.framesSent.incrementAndGet();
                }
            } finally {
                encoded.release();
            }
            return VideoCodecStatus.OK;
        }

        @Override
        public VideoCodecStatus setRateAllocation(BitrateAllocation allocation, int framerate) {
            if (allocation != null && isPrivilegedWorkerActive()) {
                int sumBps = allocation.getSum();
                if (sumBps > 0) {
                    forwardBitrateToWorkerThrottled(sumBps);
                }
            }
            return VideoCodecStatus.OK;
        }

        @Override
        public VideoCodecStatus setRates(RateControlParameters rcParameters) {
            if (rcParameters != null && rcParameters.bitrate != null && isPrivilegedWorkerActive()) {
                int sumBps = rcParameters.bitrate.getSum();
                if (sumBps > 0) {
                    forwardBitrateToWorkerThrottled(sumBps);
                }
            }
            return VideoCodecStatus.OK;
        }

        @Override
        public ScalingSettings getScalingSettings() {
            return ScalingSettings.OFF;
        }

        @Override
        public EncoderInfo getEncoderInfo() {
            return new EncoderInfo(16, false);
        }

        @Override
        public String getImplementationName() {
            return "ZTermPrivilegedH264Passthrough";
        }
    }

    private void startPrivilegedFrameCapturerLocked(VideoSource source, int targetW, int targetH, int fps) {
        stopPrivilegedFrameCapturerLocked();
        privilegedCapturerRunning.set(true);
        final int outW = Math.max(16, targetW & ~15);
        final int outH = Math.max(16, targetH & ~15);
        final long paceIntervalMs = Math.max(50L, 1000L / Math.max(1, fps));
        synchronized (privilegedFrameDeliveryLock) {
            if (videoSource == source) {
                source.getCapturerObserver().onCapturerStarted(true);
            }
        }
        Log.i(TAG, "PrivilegedFrameCapturer started target=" + outW + "x" + outH + "@" + fps + "fps (pace=" + paceIntervalMs + "ms)");
        privilegedCapturerThread = new Thread(() -> {
            long frameCount = 0L;
            int computedSampleSize = 0;
            BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
            decodeOpts.inPreferredConfig = Bitmap.Config.ARGB_8888;
            while (privilegedCapturerRunning.get() && isPrivilegedWorkerActive()) {
                long startedMs = System.currentTimeMillis();
                Bitmap raw = null;
                Bitmap scaled = null;
                JavaI420Buffer i420 = null;
                try {
                    JSONObject shot = workerClient.captureFrame();
                    if (!privilegedCapturerRunning.get()) {
                        break;
                    }
                    if (shot.optBoolean("ok", false)) {
                        String b64 = shot.optString("dataBase64", "");
                        if (!b64.isEmpty()) {
                            byte[] png = Base64.decode(b64, Base64.DEFAULT);
                            if (computedSampleSize == 0) {
                                BitmapFactory.Options bounds = new BitmapFactory.Options();
                                bounds.inJustDecodeBounds = true;
                                BitmapFactory.decodeByteArray(png, 0, png.length, bounds);
                                int sample = 1;
                                while ((bounds.outWidth / (sample * 2)) >= outW && (bounds.outHeight / (sample * 2)) >= outH) {
                                    sample *= 2;
                                }
                                computedSampleSize = sample;
                                decodeOpts.inSampleSize = sample;
                                Log.i(TAG, "PrivilegedFrameCapturer src=" + bounds.outWidth + "x" + bounds.outHeight + " out=" + outW + "x" + outH + " inSampleSize=" + sample);
                            }
                            raw = BitmapFactory.decodeByteArray(png, 0, png.length, decodeOpts);
                            if (raw != null) {
                                if (raw.getWidth() != outW || raw.getHeight() != outH) {
                                    scaled = Bitmap.createScaledBitmap(raw, outW, outH, true);
                                }
                                Bitmap src = scaled != null ? scaled : raw;
                                i420 = argbBitmapToI420(src);
                                boolean shouldStop = false;
                                synchronized (privilegedFrameDeliveryLock) {
                                    if (!privilegedCapturerRunning.get() || videoSource != source) {
                                        i420.release();
                                        i420 = null;
                                        shouldStop = true;
                                    } else {
                                        if (latestPrivilegedBuffer != null) {
                                            latestPrivilegedBuffer.release();
                                        }
                                        latestPrivilegedBuffer = i420;
                                        i420 = null;
                                        latestPrivilegedBuffer.retain();
                                        VideoFrame frame = new VideoFrame(latestPrivilegedBuffer, 0, System.nanoTime());
                                        try {
                                            source.getCapturerObserver().onFrameCaptured(frame);
                                        } finally {
                                            frame.release();
                                        }
                                    }
                                }
                                if (shouldStop) {
                                    break;
                                }
                                frameCount++;
                                if (frameCount == 1L || frameCount % 10L == 0L) {
                                    Log.i(TAG, "PrivilegedFrameCapturer frame #" + frameCount + " " + outW + "x" + outH + " elapsedMs=" + (System.currentTimeMillis() - startedMs));
                                }
                            } else {
                                Log.w(TAG, "PrivilegedFrameCapturer decoded null bitmap bytes=" + png.length);
                            }
                        } else {
                            Log.w(TAG, "PrivilegedFrameCapturer empty dataBase64");
                        }
                    } else {
                        Log.w(TAG, "PrivilegedFrameCapturer captureFrame failed: " + shot.optString("error", "unknown"));
                    }
                } catch (Throwable error) {
                    Log.w(TAG, "PrivilegedFrameCapturer frame error: " + error.getMessage());
                } finally {
                    if (i420 != null) {
                        i420.release();
                    }
                    if (scaled != null && scaled != raw) {
                        scaled.recycle();
                    }
                    if (raw != null) {
                        raw.recycle();
                    }
                }
                long elapsed = System.currentTimeMillis() - startedMs;
                long sleepMs = paceIntervalMs - elapsed;
                if (sleepMs > 0L) {
                    try {
                        Thread.sleep(sleepMs);
                    } catch (InterruptedException ignored) {
                        break;
                    }
                }
            }
            Log.i(TAG, "PrivilegedFrameCapturer stopped frames=" + frameCount);
        }, "zterm-priv-cap");
        privilegedCapturerThread.setDaemon(true);
        privilegedCapturerThread.start();

        privilegedPacerThread = new Thread(() -> {
            while (privilegedCapturerRunning.get()) {
                try {
                    Thread.sleep(paceIntervalMs);
                } catch (InterruptedException ignored) {
                    break;
                }
                synchronized (privilegedFrameDeliveryLock) {
                    if (!privilegedCapturerRunning.get() || videoSource != source) {
                        break;
                    }
                    if (latestPrivilegedBuffer != null) {
                        latestPrivilegedBuffer.retain();
                        VideoFrame frame = new VideoFrame(latestPrivilegedBuffer, 0, System.nanoTime());
                        try {
                            source.getCapturerObserver().onFrameCaptured(frame);
                        } catch (Throwable error) {
                            Log.w(TAG, "PrivilegedFramePacer frame error: " + error.getMessage());
                        } finally {
                            frame.release();
                        }
                    }
                }
            }
        }, "zterm-priv-pace");
        privilegedPacerThread.setDaemon(true);
        privilegedPacerThread.start();
    }

    private void stopPrivilegedFrameCapturerLocked() {
        privilegedCapturerRunning.set(false);
        privilegedH264Active.set(false);
        pendingKeyframeControl.set(false);
        pendingBitrateControlBps.set(0);
        AndroidPrivilegedWorkerClient.H264StreamConnection conn = h264StreamConn;
        h264StreamConn = null;
        if (conn != null) {
            conn.close();
        }
        cachedH264ConfigBytes = null;
        cachedLastIdr = null;
        Thread cap = privilegedCapturerThread;
        Thread pace = privilegedPacerThread;
        privilegedCapturerThread = null;
        privilegedPacerThread = null;
        if (cap != null) {
            cap.interrupt();
        }
        if (pace != null) {
            pace.interrupt();
        }
        if (pace != null) {
            try {
                pace.join(200L);
            } catch (InterruptedException ignored) {
            }
        }
        if (cap != null) {
            try {
                cap.join(200L);
            } catch (InterruptedException ignored) {
            }
        }
        synchronized (privilegedFrameDeliveryLock) {
            if (latestPrivilegedBuffer != null) {
                latestPrivilegedBuffer.release();
                latestPrivilegedBuffer = null;
            }
        }
    }

    private static JavaI420Buffer argbBitmapToI420(Bitmap bitmap) {
        int width = Math.max(16, bitmap.getWidth() & ~15);
        int height = Math.max(16, bitmap.getHeight() & ~15);
        int[] argb = new int[width * height];
        bitmap.getPixels(argb, 0, width, 0, 0, width, height);
        JavaI420Buffer buffer = JavaI420Buffer.allocate(width, height);
        ByteBuffer yPlane = buffer.getDataY();
        ByteBuffer uPlane = buffer.getDataU();
        ByteBuffer vPlane = buffer.getDataV();
        int yStride = buffer.getStrideY();
        int uStride = buffer.getStrideU();
        int vStride = buffer.getStrideV();
        int chromaW = width >> 1;
        byte[] yRowBuf = new byte[width];
        byte[] uRowBuf = new byte[chromaW];
        byte[] vRowBuf = new byte[chromaW];
        for (int j = 0; j < height; j++) {
            int rowOff = j * width;
            boolean sampleUv = (j & 1) == 0;
            for (int i = 0; i < width; i++) {
                int c = argb[rowOff + i];
                int r = (c >> 16) & 0xFF;
                int g = (c >> 8) & 0xFF;
                int b = c & 0xFF;
                int y = ((66 * r + 129 * g + 25 * b + 128) >> 8) + 16;
                yRowBuf[i] = (byte) (y < 0 ? 0 : (y > 255 ? 255 : y));
                if (sampleUv && (i & 1) == 0) {
                    int u = ((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128;
                    int v = ((112 * r - 94 * g - 18 * b + 128) >> 8) + 128;
                    int uvIdx = i >> 1;
                    uRowBuf[uvIdx] = (byte) (u < 0 ? 0 : (u > 255 ? 255 : u));
                    vRowBuf[uvIdx] = (byte) (v < 0 ? 0 : (v > 255 ? 255 : v));
                }
            }
            yPlane.position(j * yStride);
            yPlane.put(yRowBuf, 0, width);
            if (sampleUv) {
                int uvRow = j >> 1;
                uPlane.position(uvRow * uStride);
                uPlane.put(uRowBuf, 0, chromaW);
                vPlane.position(uvRow * vStride);
                vPlane.put(vRowBuf, 0, chromaW);
            }
        }
        yPlane.position(0);
        uPlane.position(0);
        vPlane.position(0);
        return buffer;
    }

    private void releaseSharedCapturerIfUnused() {
        if (!activeStreams.isEmpty()) {
            return;
        }
        synchronized (captureLock) {
            if (activeStreams.isEmpty()) {
                releaseSharedCapturerLocked();
            }
        }
    }

    private void releaseSharedCapturerLocked() {
        stopImeMonitorIfUnused();
        stopPrivilegedFrameCapturerLocked();
        restoreAdaptiveDisplaySizeIfNeeded();
        if (screenCapturer != null) {
            try {
                screenCapturer.stopCapture();
            } catch (Throwable ignored) {
            }
            try {
                screenCapturer.dispose();
            } catch (Throwable ignored) {
            }
            screenCapturer = null;
        }
        synchronized (privilegedFrameDeliveryLock) {
            if (videoSource != null && "AndroidSurfaceControl".equals(sharedCaptureSource)) {
                try {
                    videoSource.getCapturerObserver().onCapturerStopped();
                } catch (Throwable ignored) {
                }
            }
            if (sharedVideoTrack != null) {
                try {
                    sharedVideoTrack.dispose();
                } catch (Throwable ignored) {
                }
                sharedVideoTrack = null;
            }
            if (videoSource != null) {
                try {
                    videoSource.dispose();
                } catch (Throwable ignored) {
                }
                videoSource = null;
            }
        }
        if (surfaceTextureHelper != null) {
            try {
                surfaceTextureHelper.dispose();
            } catch (Throwable ignored) {
            }
            surfaceTextureHelper = null;
        }
    }

    private static void disposeSession(StreamSession session) {
        if (session == null) {
            return;
        }
        if (session.inputDataChannel != null) {
            try {
                session.inputDataChannel.close();
            } catch (Throwable ignored) {
            }
            session.inputDataChannel = null;
        }
        if (session.fastInputDataChannel != null) {
            try {
                session.fastInputDataChannel.close();
            } catch (Throwable ignored) {
            }
            session.fastInputDataChannel = null;
        }
        if (session.audioDataChannel != null) {
            try {
                session.audioDataChannel.close();
            } catch (Throwable ignored) {
            }
            session.audioDataChannel = null;
        }
        if (session.peerConnection == null) {
            return;
        }
        Log.i(TAG, "disposeSession stream=" + session.streamId);
        try {
            session.peerConnection.close();
        } catch (Throwable ignored) {
        }
        try {
            session.peerConnection.dispose();
        } catch (Throwable ignored) {
        }
        session.peerConnection = null;
    }

    private void ensureDisplayListenerRegistered() {
        synchronized (displayListenerLock) {
            if (displayListener != null) {
                return;
            }
            try {
                DisplayManager dm = (DisplayManager) appContext.getSystemService(Context.DISPLAY_SERVICE);
                if (dm == null) {
                    return;
                }
                DisplayManager.DisplayListener listener = new DisplayManager.DisplayListener() {
                    @Override
                    public void onDisplayAdded(int displayId) {}

                    @Override
                    public void onDisplayRemoved(int displayId) {}

                    @Override
                    public void onDisplayChanged(int displayId) {
                        if (displayId == Display.DEFAULT_DISPLAY) {
                            refreshDisplayGeometry();
                        }
                    }
                };
                dm.registerDisplayListener(listener, new Handler(Looper.getMainLooper()));
                displayListener = listener;
            } catch (Throwable ignored) {
            }
        }
    }

    private void unregisterDisplayListener() {
        DisplayManager.DisplayListener listener;
        synchronized (displayListenerLock) {
            listener = displayListener;
            displayListener = null;
        }
        if (listener != null) {
            try {
                DisplayManager dm = (DisplayManager) appContext.getSystemService(Context.DISPLAY_SERVICE);
                if (dm != null) {
                    dm.unregisterDisplayListener(listener);
                }
            } catch (Throwable ignored) {
            }
        }
    }

    private DisplayGeometry queryDisplayGeometry() {
        ensureDisplayListenerRegistered();
        DisplayGeometry cached = cachedDisplayGeometry;
        if (cached != null) {
            return cached;
        }
        return refreshDisplayGeometry();
    }

    private DisplayGeometry refreshDisplayGeometry() {
        int width = 1080;
        int height = 1920;
        int rotationDeg = 0;
        try {
            WindowManager wm = (WindowManager) appContext.getSystemService(Context.WINDOW_SERVICE);
            if (wm != null) {
                Display display = wm.getDefaultDisplay();
                if (display != null) {
                    Point size = new Point();
                    display.getRealSize(size);
                    if (size.x > 0 && size.y > 0) {
                        width = size.x;
                        height = size.y;
                    }
                    switch (display.getRotation()) {
                        case Surface.ROTATION_90:
                            rotationDeg = 90;
                            break;
                        case Surface.ROTATION_180:
                            rotationDeg = 180;
                            break;
                        case Surface.ROTATION_270:
                            rotationDeg = 270;
                            break;
                        default:
                            rotationDeg = 0;
                            break;
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        DisplayGeometry geo = new DisplayGeometry(width, height, rotationDeg);
        cachedDisplayGeometry = geo;
        return geo;
    }

    static boolean isLanDirectCandidatePair(String localType, String remoteType, double rttMs) {
        return "host".equalsIgnoreCase(localType)
            && "host".equalsIgnoreCase(remoteType)
            && (rttMs < 0.0 || rttMs <= 25.0);
    }

    private static void preferH264CodecOnTransceiver(PeerConnectionFactory factory, PeerConnection pc) {
        if (factory == null || pc == null) {
            return;
        }
        try {
            RtpCapabilities caps = factory.getRtpSenderCapabilities(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO);
            if (caps == null || caps.codecs == null || caps.codecs.isEmpty()) {
                return;
            }
            List<RtpCapabilities.CodecCapability> h264High = new ArrayList<>();
            List<RtpCapabilities.CodecCapability> h264Other = new ArrayList<>();
            List<RtpCapabilities.CodecCapability> others = new ArrayList<>();
            for (RtpCapabilities.CodecCapability c : caps.codecs) {
                if (c != null && c.mimeType != null && "video/H264".equalsIgnoreCase(c.mimeType)) {
                    String plid = c.parameters != null ? c.parameters.get("profile-level-id") : null;
                    if (plid != null && plid.trim().toLowerCase(java.util.Locale.ROOT).startsWith("64")) {
                        h264High.add(c);
                    } else {
                        h264Other.add(c);
                    }
                } else if (c != null) {
                    others.add(c);
                }
            }
            List<RtpCapabilities.CodecCapability> ordered = new ArrayList<>();
            ordered.addAll(h264High);
            ordered.addAll(h264Other);
            if (ordered.isEmpty()) {
                return;
            }
            ordered.addAll(others);
            List<RtpTransceiver> transceivers = pc.getTransceivers();
            if (transceivers != null) {
                for (RtpTransceiver tx : transceivers) {
                    if (tx != null && tx.getMediaType() == MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO) {
                        tx.setCodecPreferences(ordered);
                        Log.i(TAG, "preferH264CodecOnTransceiver applied high=" + h264High.size() + " otherH264=" + h264Other.size());
                        break;
                    }
                }
            }
        } catch (Throwable error) {
            Log.w(TAG, "preferH264CodecOnTransceiver ignored: " + error.getMessage());
        }
    }

    static int resolveEffectiveBitrateBudget(int requestedMaxBitrateBps, boolean relayOnly) {
        int fallback = relayOnly ? DEFAULT_RELAY_MAX_BITRATE_BPS : DEFAULT_MAX_BITRATE_BPS;
        int maxCap = relayOnly ? MAX_RELAY_BITRATE_BPS : MAX_DIRECT_BITRATE_BPS;
        int raw = requestedMaxBitrateBps > 0 ? requestedMaxBitrateBps : fallback;
        return Math.max(MIN_PASSTHROUGH_BITRATE_BPS, Math.min(maxCap, raw));
    }

    static int resolveInitialPrivilegedBitrateBudget(int requestedMaxBitrateBps, boolean relayOnly) {
        int effective = resolveEffectiveBitrateBudget(requestedMaxBitrateBps, relayOnly);
        int floor = relayOnly ? MIN_INITIAL_RELAY_BITRATE_BPS : MIN_INITIAL_DIRECT_BITRATE_BPS;
        return Math.max(floor, effective);
    }

    static int resolvePrivilegedCaptureFps(int requestedFps, boolean relayOnly, String preference) {
        boolean lowProfile = relayOnly || "smooth".equalsIgnoreCase(preference);
        int baseFps = requestedFps > 0 ? requestedFps : (lowProfile ? 30 : DEFAULT_FPS);
        int maxFps = relayOnly ? 30 : 60;
        return Math.max(15, Math.min(maxFps, baseFps));
    }

    static int[] resolvePrivilegedCaptureSize(int displayW, int displayH) {
        return resolvePrivilegedCaptureSize(displayW, displayH, false, "quality", 0, 0);
    }

    static int[] resolvePrivilegedCaptureSize(int displayW, int displayH, boolean relayOnly) {
        return resolvePrivilegedCaptureSize(displayW, displayH, relayOnly, "quality", 0, 0);
    }

    static int[] resolvePrivilegedCaptureSize(
        int displayW,
        int displayH,
        boolean relayOnly,
        String preference,
        int requestedMaxW,
        int requestedMaxH
    ) {
        boolean lowProfile = relayOnly || "smooth".equalsIgnoreCase(preference);
        int tierShort = lowProfile ? 720 : 1080;
        int tierLong = lowProfile ? 1600 : 2400;
        boolean portrait = displayH >= displayW;
        int capW = portrait ? tierShort : tierLong;
        int capH = portrait ? tierLong : tierShort;
        if (requestedMaxW > 0 && requestedMaxH > 0) {
            int reqShort = Math.max(384, Math.min(requestedMaxW, requestedMaxH));
            int reqLong = Math.max(640, Math.max(requestedMaxW, requestedMaxH));
            capW = Math.min(capW, portrait ? reqShort : reqLong);
            capH = Math.min(capH, portrait ? reqLong : reqShort);
        }
        return fitWithin(displayW, displayH, capW, capH);
    }

    private void restoreAdaptiveDisplaySizeIfNeeded() {
        synchronized (displayRelayoutLock) {
            if (!adaptiveDisplayOverrideActive.get()) {
                return;
            }
            if (isPrivilegedWorkerActive()) {
                try {
                    JSONObject resp = workerClient.resetDisplaySize();
                    Log.i(TAG, "restoreAdaptiveDisplaySizeIfNeeded resp=" + resp);
                } catch (Throwable error) {
                    Log.w(TAG, "restoreAdaptiveDisplaySizeIfNeeded failed: " + error.getMessage());
                }
            }
            adaptiveDisplayOverrideActive.set(false);
        }
    }

    private void handleStageRelayout(
        String requestId,
        JSONObject payload,
        AndroidMediaIpcServer.ReplySender reply
    ) {
        if (!isPrivilegedWorkerActive() || activeStreams.isEmpty()) {
            return;
        }
        boolean reset = payload.optBoolean("reset", false);
        int viewportW = payload.optInt("viewportWidth", 0);
        int viewportH = payload.optInt("viewportHeight", 0);
        boolean displayChanged = false;
        synchronized (displayRelayoutLock) {
            DisplayGeometry currentGeo = refreshDisplayGeometry();
            if (!adaptiveDisplayOverrideActive.get() && currentGeo.width > 0 && currentGeo.height > 0) {
                physicalDisplayWidth = currentGeo.width;
                physicalDisplayHeight = currentGeo.height;
            }
            int baseW = physicalDisplayWidth > 0 ? physicalDisplayWidth : currentGeo.width;
            int baseH = physicalDisplayHeight > 0 ? physicalDisplayHeight : currentGeo.height;
            if (reset) {
                if (adaptiveDisplayOverrideActive.get()) {
                    try {
                        JSONObject resp = workerClient.resetDisplaySize();
                        if (resp.optBoolean("ok", false)) {
                            adaptiveDisplayOverrideActive.set(false);
                            displayChanged = true;
                        }
                    } catch (Throwable error) {
                        Log.w(TAG, "handleStageRelayout reset failed: " + error.getMessage());
                    }
                }
            } else if (viewportW >= 120 && viewportH >= 120) {
                int[] target = AndroidShellWorkerMain.computeAdaptiveDisplaySize(baseW, baseH, viewportW, viewportH);
                if (target[0] == baseW && target[1] == baseH) {
                    if (adaptiveDisplayOverrideActive.get()) {
                        try {
                            JSONObject resp = workerClient.resetDisplaySize();
                            if (resp.optBoolean("ok", false)) {
                                adaptiveDisplayOverrideActive.set(false);
                                displayChanged = true;
                            }
                        } catch (Throwable error) {
                            Log.w(TAG, "handleStageRelayout reset-to-native failed: " + error.getMessage());
                        }
                    }
                } else if (target[0] != currentGeo.width || target[1] != currentGeo.height) {
                    try {
                        JSONObject resp = workerClient.setDisplaySize(target[0], target[1]);
                        if (resp.optBoolean("ok", false)) {
                            adaptiveDisplayOverrideActive.set(true);
                            displayChanged = true;
                            Log.i(TAG, "Adaptive display size applied: " + target[0] + "x" + target[1]
                                + " (base=" + baseW + "x" + baseH + " viewer=" + viewportW + "x" + viewportH + ")");
                        }
                    } catch (Throwable error) {
                        Log.w(TAG, "handleStageRelayout set failed: " + error.getMessage());
                    }
                }
            }
        }
        if (!displayChanged) {
            return;
        }
        h264ControlExecutor.execute(() -> {
            try {
                Thread.sleep(150L);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                return;
            }
            DisplayGeometry updatedGeo = refreshDisplayGeometry();
            boolean anyRelay = hasRelayOnlySession();
            int[] cap = resolvePrivilegedCaptureSize(updatedGeo.width, updatedGeo.height, anyRelay, streamPreference, 0, 0);
            int activeBitrate = resolveInitialPrivilegedBitrateBudget(DEFAULT_MAX_BITRATE_BPS, anyRelay);
            for (StreamSession s : activeStreams.values()) {
                activeBitrate = Math.min(activeBitrate, resolveInitialPrivilegedBitrateBudget(s.maxBitrateBps, anyRelay));
            }
            synchronized (captureLock) {
                if (videoSource != null && !activeStreams.isEmpty() && isPrivilegedWorkerActive() && privilegedH264Active.get()) {
                    captureWidth = cap[0];
                    captureHeight = cap[1];
                    tryStartPrivilegedH264CapturerLocked(videoSource, cap[0], cap[1], captureFps, activeBitrate);
                }
            }
            for (StreamSession s : activeStreams.values()) {
                s.width = captureWidth > 0 ? captureWidth : cap[0];
                s.height = captureHeight > 0 ? captureHeight : cap[1];
                try {
                    JSONObject status = new JSONObject();
                    status.put("type", "remote-window-stream-status");
                    JSONObject body = new JSONObject();
                    body.put("requestId", requestId);
                    body.put("streamId", s.streamId);
                    body.put("phase", "streaming");
                    body.put("stage", "capture-started");
                    body.put("lane", "focus");
                    body.put("frameWidth", s.width);
                    body.put("frameHeight", s.height);
                    status.put("payload", body);
                    s.reply.send(status.toString());
                } catch (JSONException ignored) {
                }
            }
        });
    }

    private static void applyVideoSenderParameters(
        RtpSender sender,
        int requestedMaxBitrateBps,
        int maxFps,
        String preference,
        boolean isPassthrough,
        boolean relayOnly
    ) {
        if (sender == null) {
            return;
        }
        try {
            RtpParameters params = sender.getParameters();
            if (params == null) {
                return;
            }
            RtpParameters.DegradationPreference degPref = isPassthrough
                ? RtpParameters.DegradationPreference.DISABLED
                : ("smooth".equalsIgnoreCase(preference)
                    ? RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE
                    : RtpParameters.DegradationPreference.BALANCED);
            params.degradationPreference = degPref;
            int maxBps = isPassthrough
                ? resolveEffectiveBitrateBudget(requestedMaxBitrateBps, relayOnly)
                : Math.max(3_000_000, Math.min(16_000_000, requestedMaxBitrateBps > 0 ? requestedMaxBitrateBps : DEFAULT_MAX_BITRATE_BPS));
            int minBps = isPassthrough ? MIN_PASSTHROUGH_BITRATE_BPS : Math.min(maxBps, 1_500_000);
            int clampedFps = isPassthrough ? 120 : Math.max(15, Math.min(60, maxFps));
            if (params.encodings != null) {
                for (RtpParameters.Encoding enc : params.encodings) {
                    enc.maxBitrateBps = maxBps;
                    enc.minBitrateBps = minBps;
                    enc.maxFramerate = clampedFps;
                    enc.scaleResolutionDownBy = 1.0;
                }
            }
            boolean applied = sender.setParameters(params);
            Log.i(TAG, "applyVideoSenderParameters applied=" + applied + " passthrough=" + isPassthrough + " relayOnly=" + relayOnly + " maxBps=" + maxBps + " minBps=" + minBps + " fps=" + clampedFps + " pref=" + degPref);
        } catch (Throwable error) {
            Log.w(TAG, "applyVideoSenderParameters error: " + error.getMessage());
        }
    }

    private static String injectStartBitrateSdp(String sdp, int startKbps, int minKbps, int maxKbps) {
        if (sdp == null || sdp.isEmpty()) {
            return sdp;
        }
        String lineSep = sdp.contains("\r\n") ? "\r\n" : "\n";
        String[] lines = sdp.split("\r?\n", -1);
        boolean inVideo = false;
        String suffix = ";x-google-min-bitrate=" + minKbps
            + ";x-google-start-bitrate=" + startKbps
            + ";x-google-max-bitrate=" + maxKbps;
        StringBuilder out = new StringBuilder(sdp.length() + 128);
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i];
            if (line.startsWith("m=")) {
                inVideo = line.startsWith("m=video");
            } else if (inVideo && line.startsWith("a=fmtp:") && !line.contains("x-google-start-bitrate")) {
                line = line + suffix;
            }
            if (i > 0) {
                out.append(lineSep);
            }
            out.append(line);
        }
        return out.toString();
    }

    private static int[] fitWithin(int srcW, int srcH, int maxW, int maxH) {
        int boundedW = maxW > 0 ? maxW : srcW;
        int boundedH = maxH > 0 ? maxH : srcH;
        double scale = Math.min(1.0, Math.min((double) boundedW / Math.max(1, srcW), (double) boundedH / Math.max(1, srcH)));
        int outW = Math.max(16, ((int) Math.round(srcW * scale)) & ~15);
        int outH = Math.max(16, ((int) Math.round(srcH * scale)) & ~15);
        return new int[]{outW, outH};
    }

    private void handleStreamUpdateFocus(String requestId, JSONObject payload, AndroidMediaIpcServer.ReplySender reply) throws JSONException {
        String streamId = payload.optString("streamId", "");
        long revision = payload.optLong("revision", 0L);
        JSONObject target = payload.optJSONObject("target");
        String targetId = target != null ? target.optString("streamTargetId", TARGET_DISPLAY_ID) : TARGET_DISPLAY_ID;
        if (targetId.isEmpty()) {
            targetId = TARGET_DISPLAY_ID;
        }
        JSONObject msg = new JSONObject();
        msg.put("type", "remote-window-stream-focus-result");
        JSONObject body = new JSONObject();
        body.put("requestId", requestId);
        body.put("streamId", streamId);
        body.put("revision", revision);
        body.put("targetId", targetId);
        body.put("phase", "ready");
        msg.put("payload", body);
        reply.send(msg.toString());
    }

    private void handleShortcutsGet(String requestId, AndroidMediaIpcServer.ReplySender reply) throws JSONException {
        JSONObject msg = new JSONObject();
        msg.put("type", "remote-window-shortcuts-state");
        JSONObject body = new JSONObject();
        body.put("requestId", requestId);
        body.put("items", new JSONArray());
        body.put("updatedAt", System.currentTimeMillis());
        msg.put("payload", body);
        reply.send(msg.toString());
    }

    private static float resolveCoord(JSONObject obj, String normKey, String pxKey, int dim) {
        if (obj.has(normKey)) {
            return clamp((float) obj.optDouble(normKey, 0.0) * dim, 0f, dim);
        }
        return clamp((float) obj.optDouble(pxKey, 0.0), 0f, dim);
    }

    private static float clamp(float value, float min, float max) {
        return Math.max(min, Math.min(max, value));
    }

    private static String ownerKey(long connId) {
        return "conn-" + connId;
    }

    private static List<PeerConnection.IceServer> parseIceServers(JSONArray arr) {
        if (arr == null || arr.length() == 0) {
            return Collections.emptyList();
        }
        List<PeerConnection.IceServer> list = new ArrayList<>();
        for (int i = 0; i < arr.length(); i++) {
            JSONObject obj = arr.optJSONObject(i);
            if (obj == null) {
                continue;
            }
            Object urlsObj = obj.opt("urls");
            List<String> urls = new ArrayList<>();
            if (urlsObj instanceof String) {
                urls.add((String) urlsObj);
            } else if (urlsObj instanceof JSONArray) {
                JSONArray ua = (JSONArray) urlsObj;
                for (int j = 0; j < ua.length(); j++) {
                    String u = ua.optString(j, "").trim();
                    if (!u.isEmpty()) {
                        urls.add(u);
                    }
                }
            }
            if (urls.isEmpty()) {
                continue;
            }
            PeerConnection.IceServer.Builder builder = PeerConnection.IceServer.builder(urls);
            String user = obj.optString("username", "").trim();
            String cred = obj.optString("credential", "").trim();
            if (!user.isEmpty()) {
                builder.setUsername(user);
            }
            if (!cred.isEmpty()) {
                builder.setPassword(cred);
            }
            list.add(builder.createIceServer());
        }
        return list;
    }

    static JSONObject buildInputAckEnvelope(
        String streamId,
        String targetId,
        int version,
        String sequence,
        boolean ok,
        String error,
        long fencingToken,
        long receivedAtMs
    ) throws JSONException {
        JSONObject control = new JSONObject();
        control.put("version", version > 0 ? version : 1);
        control.put("sequence", sequence != null ? sequence : "");
        control.put("accepted", ok);
        control.put("retryable", false);
        control.put("duplicate", false);
        control.put("receivedAtMs", receivedAtMs);
        if (!ok && error != null) {
            JSONObject controlError = new JSONObject();
            controlError.put("code", error);
            controlError.put("message", error);
            control.put("error", controlError);
        }
        JSONObject payload = new JSONObject();
        payload.put("streamId", streamId != null ? streamId : "");
        payload.put("targetId", targetId != null ? targetId : "");
        payload.put("ok", ok);
        payload.put("fencingToken", fencingToken);
        if (error != null) {
            payload.put("error", error);
        }
        JSONObject msg = new JSONObject();
        msg.put("type", "remote-window-input-ack");
        msg.put("control", control);
        msg.put("payload", payload);
        return msg;
    }

    private static void sendInputAck(
        AndroidMediaIpcServer.ReplySender reply,
        String streamId,
        String targetId,
        int version,
        String sequence,
        boolean ok,
        String error,
        long fencingToken
    ) throws JSONException {
        reply.send(
            buildInputAckEnvelope(
                streamId,
                targetId,
                version,
                sequence,
                ok,
                error,
                fencingToken,
                System.currentTimeMillis()
            ).toString()
        );
    }

    private static void sendCuEnvelope(
        AndroidMediaIpcServer.ReplySender reply,
        String type,
        String requestId,
        JSONObject payload
    ) throws JSONException {
        JSONObject msg = new JSONObject();
        msg.put("type", type);
        msg.put("requestId", requestId);
        msg.put("payload", payload);
        reply.send(msg.toString());
    }

    private void handleClipboardGet(
        String requestId,
        JSONObject payload,
        AndroidMediaIpcServer.ReplySender reply
    ) {
        String lastSignature = payload.optString("lastSignature", "");
        JSONObject data = new JSONObject();
        try {
            data.put("requestId", requestId);
            String text = null;
            try {
                ClipboardManager cm = (ClipboardManager) appContext.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null && cm.hasPrimaryClip()) {
                    ClipData clip = cm.getPrimaryClip();
                    if (clip != null && clip.getItemCount() > 0) {
                        CharSequence cs = clip.getItemAt(0).coerceToText(appContext);
                        if (cs != null && cs.length() > 0) {
                            text = cs.toString();
                        }
                    }
                }
            } catch (Throwable ignored) {
            }
            if (text != null && !text.isEmpty()) {
                String sig = "text:" + text.length() + ":" + text.hashCode();
                if (!sig.equals(lastSignature)) {
                    data.put("signature", sig);
                    data.put("text", text);
                    data.put("unchanged", false);
                } else {
                    data.put("unchanged", true);
                }
            } else {
                data.put("unchanged", true);
            }
            JSONObject msg = new JSONObject();
            msg.put("type", "remote-clipboard-data");
            msg.put("payload", data);
            reply.send(msg.toString());
        } catch (JSONException ignored) {
        }
    }

    private void handleClipboardSet(JSONObject payload) {
        String text = payload.optString("text", "");
        if (text.isEmpty()) {
            return;
        }
        try {
            ClipboardManager cm = (ClipboardManager) appContext.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("zterm", text));
            }
        } catch (Throwable error) {
            Log.d(TAG, "Ignoring clipboard set error on Android host: " + error.getMessage());
        }
    }

    private void handleClipboardPaste(
        String requestId,
        JSONObject payload,
        AndroidMediaIpcServer.ReplySender reply
    ) {
        handleClipboardSet(payload);
        try {
            JSONObject res = new JSONObject();
            res.put("requestId", requestId);
            res.put("ok", false);
            res.put("error", "Direct paste not supported on Android host");
            JSONObject msg = new JSONObject();
            msg.put("type", "remote-clipboard-paste-result");
            msg.put("payload", res);
            reply.send(msg.toString());
        } catch (JSONException ignored) {
        }
    }

    private static void sendTypedPayload(
        AndroidMediaIpcServer.ReplySender reply,
        String type,
        String requestId,
        String status
    ) {
        try {
            JSONObject res = new JSONObject();
            res.put("requestId", requestId);
            res.put("status", status);
            JSONObject msg = new JSONObject();
            msg.put("type", type);
            msg.put("payload", res);
            reply.send(msg.toString());
        } catch (JSONException ignored) {
        }
    }

    private static void sendVirtualMicState(AndroidMediaIpcServer.ReplySender reply) {
        try {
            JSONObject res = new JSONObject();
            res.put("active", false);
            JSONObject msg = new JSONObject();
            msg.put("type", "virtual-mic-state");
            msg.put("payload", res);
            reply.send(msg.toString());
        } catch (JSONException ignored) {
        }
    }

    private static void sendCuResult(
        AndroidMediaIpcServer.ReplySender reply,
        String type,
        String requestId,
        boolean ok,
        String error
    ) {
        try {
            JSONObject res = new JSONObject();
            res.put("requestId", requestId);
            res.put("ok", ok);
            res.put("error", error);
            sendCuEnvelope(reply, type, requestId, res);
        } catch (JSONException ignored) {
        }
    }

    private static void sendError(
        AndroidMediaIpcServer.ReplySender reply,
        String requestId,
        String streamId,
        String code,
        String message
    ) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("requestId", requestId);
            if (streamId != null && !streamId.isEmpty()) {
                payload.put("streamId", streamId);
            }
            payload.put("code", code);
            payload.put("message", message);
            JSONObject msg = new JSONObject();
            msg.put("type", "remote-window-error");
            msg.put("payload", payload);
            reply.send(msg.toString());
        } catch (JSONException ignored) {
        }
    }

    private void notifyStatusChanged() {
        if (statusChangedCallback != null) {
            statusChangedCallback.run();
        }
    }

    private static class SimpleSdpObserver implements SdpObserver {
        @Override
        public void onCreateSuccess(SessionDescription sessionDescription) {}

        @Override
        public void onSetSuccess() {}

        @Override
        public void onCreateFailure(String s) {}

        @Override
        public void onSetFailure(String s) {}
    }
}
