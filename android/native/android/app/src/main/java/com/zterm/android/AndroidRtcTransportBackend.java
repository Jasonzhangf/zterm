package com.zterm.android;

import android.content.Context;
import android.util.Log;

import androidx.annotation.Nullable;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.webrtc.DataChannel;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RTCStats;
import org.webrtc.RTCStatsCollectorCallback;
import org.webrtc.RTCStatsReport;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Map;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

/**
 * Native WebRTC physical transport for AndroidConnectionService.
 *
 * Owns only the candidate-specific PeerConnection / ICE / DataChannel and the
 * relay signaling socket. It does not own route policy, generation, retry,
 * mux channel registry, heartbeat, or reconnect; those remain in
 * AndroidConnectionService.
 */
public final class AndroidRtcTransportBackend extends WebSocketListener {
    private static final String TAG = "ZTermRtcBackend";
    static final String CONTROL_CHANNEL_LABEL = "zterm";
    static final String BULK_CHANNEL_LABEL = "zterm-bulk";
    static final String LANE_CONTROL = "control";
    static final String LANE_BULK = "bulk";
    static final long RTC_DIRECT_OPEN_STABILITY_MS = 0L;
    private static final Object FACTORY_LOCK = new Object();
    private static PeerConnectionFactory sharedPeerConnectionFactory;
    private static final ExecutorService TEARDOWN_EXECUTOR = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "zterm-rtc-teardown");
        thread.setDaemon(true);
        return thread;
    });
    private final AtomicBoolean disposeGate = new AtomicBoolean(false);

    public static void prewarmSignalingOrigin(OkHttpClient httpClient, String signalUrl) {
        if (httpClient == null || signalUrl == null || signalUrl.trim().isEmpty()) {
            return;
        }
        try {
            String trimmed = signalUrl.trim();
            if (!trimmed.regionMatches(true, 0, "wss://", 0, 6)
                && !trimmed.regionMatches(true, 0, "ws://", 0, 5)) {
                return;
            }
            String httpUrl = trimmed
                .replaceFirst("(?i)^wss://", "https://")
                .replaceFirst("(?i)^ws://", "http://")
                .replaceFirst("/ws/client(\\?.*)?$", "/health");
            Request req = new Request.Builder().url(httpUrl).head().build();
            httpClient.newCall(req).enqueue(new okhttp3.Callback() {
                @Override
                public void onFailure(okhttp3.Call call, java.io.IOException e) {
                }

                @Override
                public void onResponse(okhttp3.Call call, Response response) {
                    response.close();
                }
            });
        } catch (RuntimeException ignored) {
        }
    }

    public static PeerConnectionFactory getOrCreatePeerConnectionFactory(Context context) {
        synchronized (FACTORY_LOCK) {
            if (sharedPeerConnectionFactory == null) {
                PeerConnectionFactory.initialize(
                    PeerConnectionFactory.InitializationOptions.builder(context.getApplicationContext())
                        .createInitializationOptions());
                sharedPeerConnectionFactory = PeerConnectionFactory.builder().createPeerConnectionFactory();
            }
            return sharedPeerConnectionFactory;
        }
    }
    static final long RTC_DISCONNECTED_GRACE_MS = 10_000L;

    public interface Listener {
        void onRtcOpen();
        void onRtcText(String text);
        void onRtcError(String message);
        void onRtcClosed(int code, String reason);
        default void onRtcSelectedIcePair(String json) {
        }
        default void onRtcFlowChanged(long bufferedBytes) {
        }
    }

    private final Context context;
    private final OkHttpClient httpClient;
    private final String signalUrl;
    private final JSONArray iceServers;
    private final String iceTransportPolicy;
    private final boolean direct;
    private final long directOpenStabilityMs;
    private final long disconnectedGraceMs;
    private final Listener listener;
    private final ScheduledExecutorService stabilityScheduler;

    private WebSocket signalSocket;
    private PeerConnectionFactory peerConnectionFactory;
    private PeerConnection peerConnection;
    private DataChannel dataChannel;
    private volatile DataChannel.State dataChannelState = DataChannel.State.CONNECTING;
    private DataChannel bulkDataChannel;
    private volatile DataChannel.State bulkDataChannelState = DataChannel.State.CONNECTING;
    private volatile PeerConnection.IceConnectionState iceConnectionState =
        PeerConnection.IceConnectionState.NEW;
    private volatile boolean disposed;
    private volatile boolean openPublished;
    private volatile long bufferedBytes;
    private volatile java.util.function.Predicate<String> sendTextOverrideForTests;
    private ScheduledFuture<?> stabilityFuture;
    private ScheduledFuture<?> disconnectedFuture;
    private static final int MAX_PENDING_REMOTE_ICE_CANDIDATES = 64;
    private final List<IceCandidate> pendingRemoteIceCandidates = new ArrayList<>();
    private final Object signalLock = new Object();
    private final List<IceCandidate> pendingLocalIceCandidates = new ArrayList<>();
    private volatile boolean signalSocketOpen;
    private boolean rtcInitSent;
    private boolean localOfferReady;
    private boolean rtcOfferSent;

    public AndroidRtcTransportBackend(
        Context context,
        OkHttpClient httpClient,
        String signalUrl,
        JSONArray iceServers,
        String iceTransportPolicy,
        boolean direct,
        Listener listener
    ) {
        this(context, httpClient, signalUrl, iceServers, iceTransportPolicy, direct,
            RTC_DIRECT_OPEN_STABILITY_MS, RTC_DISCONNECTED_GRACE_MS, listener);
    }

    AndroidRtcTransportBackend(
        Context context,
        OkHttpClient httpClient,
        String signalUrl,
        JSONArray iceServers,
        String iceTransportPolicy,
        boolean direct,
        long directOpenStabilityMs,
        Listener listener
    ) {
        this(context, httpClient, signalUrl, iceServers, iceTransportPolicy, direct,
            directOpenStabilityMs, RTC_DISCONNECTED_GRACE_MS, listener);
    }

    AndroidRtcTransportBackend(
        Context context,
        OkHttpClient httpClient,
        String signalUrl,
        JSONArray iceServers,
        String iceTransportPolicy,
        boolean direct,
        long directOpenStabilityMs,
        long disconnectedGraceMs,
        Listener listener
    ) {
        this.context = context;
        this.httpClient = httpClient;
        this.signalUrl = signalUrl;
        this.iceServers = iceServers == null ? new JSONArray() : iceServers;
        this.iceTransportPolicy = iceTransportPolicy == null || iceTransportPolicy.trim().isEmpty()
            ? "all" : iceTransportPolicy.trim().toLowerCase(Locale.ROOT);
        this.direct = direct;
        this.directOpenStabilityMs = Math.max(0L, directOpenStabilityMs);
        this.disconnectedGraceMs = Math.max(0L, disconnectedGraceMs);
        this.listener = listener;
        this.stabilityScheduler = Executors.newSingleThreadScheduledExecutor(runnable -> {
            Thread thread = new Thread(runnable, "zterm-rtc-stability");
            thread.setDaemon(true);
            return thread;
        });
    }

    public void open() {
        if (signalUrl == null || signalUrl.trim().isEmpty()) {
            listener.onRtcError("rtc signal url missing");
            closeQuietly("rtc signal url missing");
            return;
        }
        try {
            Request request = new Request.Builder().url(signalUrl.trim()).build();
            signalSocket = httpClient.newWebSocket(request, this);
        } catch (RuntimeException error) {
            listener.onRtcError("rtc signal websocket open rejected: "
                + (error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage()));
            closeQuietly("rtc signal websocket open rejected");
            return;
        }
        if (canPreinitializeNativeWebRtc(context)) {
            initializePeerConnection();
        }
    }

    static boolean canPreinitializeNativeWebRtc(@Nullable Context context) {
        if (context == null) {
            return false;
        }
        try {
            if (context instanceof android.content.ContextWrapper
                && ((android.content.ContextWrapper) context).getBaseContext() == null) {
                return false;
            }
            return context.getApplicationContext() != null;
        } catch (Throwable ignored) {
            return false;
        }
    }

    public boolean isOpen() {
        return !disposed && openPublished && dataChannelState == DataChannel.State.OPEN;
    }

    /**
     * Lane-aware open check. The bulk lane is usable when `zterm-bulk` is OPEN,
     * or via the control `zterm` lane until the bulk channel exists or opens
     * (single-channel fallback). A bulk-only failure never closes the physical
     * transport: control owns recovery.
     */
    public boolean isOpen(String lane) {
        boolean bulkOpen = bulkDataChannel != null && bulkDataChannelState == DataChannel.State.OPEN;
        boolean controlOpen = !disposed && openPublished && dataChannelState == DataChannel.State.OPEN;
        return AndroidRtcTransportPolicy.isOpen(disposed, LANE_BULK.equals(lane), bulkOpen, controlOpen);
    }

    public boolean sendText(String text) {
        return sendText(text, LANE_CONTROL);
    }

    public boolean sendText(String text, String lane) {
        if (!isOpen(lane)) {
            return false;
        }
        java.util.function.Predicate<String> override = sendTextOverrideForTests;
        if (override != null) {
            return override.test(text);
        }
        DataChannel channel = resolveSendChannel(lane);
        if (channel == null) {
            return false;
        }
        boolean sent;
        try {
            sent = channel.send(new DataChannel.Buffer(
                ByteBuffer.wrap(text.getBytes(StandardCharsets.UTF_8)), false));
        } catch (RuntimeException error) {
            Log.w(TAG, "rtc sendText failed on disposed/closed channel", error);
            return false;
        }
        if (sent) {
            publishBufferedAmount();
        }
        return sent;
    }

    /** Bulk frames fall back to the control channel until `zterm-bulk` is OPEN. */
    private DataChannel resolveSendChannel(String lane) {
        boolean laneBulk = LANE_BULK.equals(lane);
        boolean bulkOpen = bulkDataChannel != null && bulkDataChannelState == DataChannel.State.OPEN;
        AndroidRtcTransportPolicy.SendChannel choice = AndroidRtcTransportPolicy.sendChannel(
            disposed, laneBulk, isOpen(lane), bulkOpen);
        return choice == AndroidRtcTransportPolicy.SendChannel.BULK ? bulkDataChannel
            : choice == AndroidRtcTransportPolicy.SendChannel.CONTROL ? dataChannel : null;
    }

    /** Current sender-owned buffered bytes on the live DataChannel, or 0 when closed. */
    public long bufferedAmount() {
        if (disposed) {
            return 0L;
        }
        long total = controlBufferedAmount();
        DataChannel bulk = bulkDataChannel;
        if (bulk != null && bulkDataChannelState == DataChannel.State.OPEN) {
            try {
                total += Math.max(0L, bulk.bufferedAmount());
            } catch (RuntimeException ignored) {
                // channel disposed concurrently
            }
        }
        return total;
    }

    /** Lane-aware buffered bytes; bulk reports the bulk lane when open, else the
     * control lane (single-channel fallback). */
    public long bufferedAmount(String lane) {
        if (disposed) {
            return 0L;
        }
        if (LANE_BULK.equals(lane)) {
            DataChannel bulk = bulkDataChannel;
            if (bulk != null && bulkDataChannelState == DataChannel.State.OPEN) {
                try {
                    return Math.max(0L, bulk.bufferedAmount());
                } catch (RuntimeException ignored) {
                    return 0L;
                }
            }
        }
        return controlBufferedAmount();
    }

    private long controlBufferedAmount() {
        DataChannel control = dataChannel;
        if (dataChannelState == DataChannel.State.OPEN && control != null) {
            try {
                return Math.max(0L, control.bufferedAmount());
            } catch (RuntimeException ignored) {
                return 0L;
            }
        }
        return Math.max(0L, bufferedBytes);
    }

    /** Test seam: deterministically control sendText() without native libjingle. */
    void setSendTextOverrideForTests(java.util.function.Predicate<String> override) {
        this.sendTextOverrideForTests = override;
    }

    public void closeQuietly(String reason) {
        if (!disposeGate.compareAndSet(false, true)) {
            return;
        }
        disposed = true;
        openPublished = false;
        cancelStabilityFuture();
        cancelDisconnectedFuture();
        try {
            stabilityScheduler.shutdownNow();
        } catch (RuntimeException ignored) {
        }
        final DataChannel channel = dataChannel;
        final DataChannel bulk = bulkDataChannel;
        final PeerConnection peer = peerConnection;
        final WebSocket signal = signalSocket;
        dataChannel = null;
        bulkDataChannel = null;
        peerConnection = null;
        signalSocket = null;
        bufferedBytes = 0L;
        peerConnectionFactory = null;
        synchronized (signalLock) {
            pendingLocalIceCandidates.clear();
        }
        if (signal != null) {
            try {
                signal.close(1000, reason);
            } catch (RuntimeException ignored) {
            }
        }
        // Native libjingle PeerConnection.dispose() / DataChannel.dispose() MUST NOT
        // run synchronously on WebRTC's own signaling thread (e.g. from onIceConnectionChange
        // or DataChannel.Observer.onStateChange), otherwise libjingle aborts with SIGABRT.
        // Always offload native teardown to a dedicated background thread.
        if (channel != null || bulk != null || peer != null) {
            TEARDOWN_EXECUTOR.execute(() -> {
                if (channel != null) {
                    try {
                        channel.unregisterObserver();
                    } catch (Throwable ignored) {
                    }
                    try {
                        channel.close();
                    } catch (Throwable ignored) {
                    }
                    try {
                        channel.dispose();
                    } catch (Throwable ignored) {
                    }
                }
                if (bulk != null) {
                    try {
                        bulk.unregisterObserver();
                    } catch (Throwable ignored) {
                    }
                    try {
                        bulk.close();
                    } catch (Throwable ignored) {
                    }
                    try {
                        bulk.dispose();
                    } catch (Throwable ignored) {
                    }
                }
                if (peer != null) {
                    try {
                        peer.close();
                    } catch (Throwable ignored) {
                    }
                    try {
                        peer.dispose();
                    } catch (Throwable ignored) {
                    }
                }
            });
        }
    }

    @Override
    public void onOpen(WebSocket webSocket, Response response) {
        if (disposed || signalSocket != webSocket) {
            return;
        }
        signalSocketOpen = true;
        if (peerConnection == null) {
            initializePeerConnection();
        }
        flushPendingOutboundSignals();
    }

    @Override
    public void onMessage(WebSocket webSocket, String text) {
        if (disposed || signalSocket != webSocket) {
            return;
        }
        handleSignalMessage(text);
    }

    @Override
    public void onMessage(WebSocket webSocket, ByteString bytes) {
        if (disposed || signalSocket != webSocket) {
            return;
        }
        handleSignalMessage(bytes.utf8());
    }

    @Override
    public void onFailure(WebSocket webSocket, Throwable throwable, @Nullable Response response) {
        if (disposed || signalSocket != webSocket) {
            return;
        }
        if (isOpen()) {
            return;
        }
        String message = throwable == null ? "rtc signaling websocket failure"
            : "rtc signaling websocket failure: " + throwable.getMessage();
        if (response != null && (response.code() == 401 || response.code() == 403)) {
            listener.onRtcClosed(response.code(), message);
            closeQuietly(message);
            return;
        }
        listener.onRtcError(message);
        closeQuietly(message);
    }

    @Override
    public void onClosed(WebSocket webSocket, int code, String reason) {
        if (disposed || signalSocket != webSocket) {
            return;
        }
        if (isOpen()) {
            return;
        }
        listener.onRtcClosed(code, reason == null ? "rtc signaling websocket closed" : reason);
        closeQuietly(reason == null ? "rtc signaling websocket closed" : reason);
    }

    private synchronized void initializePeerConnection() {
        if (disposed || peerConnection != null) {
            return;
        }
        try {
            peerConnectionFactory = getOrCreatePeerConnectionFactory(context);

            PeerConnection.RTCConfiguration configuration =
                new PeerConnection.RTCConfiguration(parseIceServers());
            configuration.iceTransportsType = resolveIceTransportsType(iceTransportPolicy);
            configuration.iceCandidatePoolSize = 1;
            peerConnection = peerConnectionFactory.createPeerConnection(configuration, peerObserver);
            if (peerConnection == null) {
                throw new IllegalStateException("peer connection factory returned null");
            }

            DataChannel.Init init = new DataChannel.Init();
            init.ordered = true;
            dataChannel = peerConnection.createDataChannel(CONTROL_CHANNEL_LABEL, init);
            dataChannel.registerObserver(dataObserver);

            flushPendingOutboundSignals();
            peerConnection.createOffer(sdpObserver, new MediaConstraints());
        } catch (RuntimeException error) {
            listener.onRtcError(error.getMessage() == null ? "rtc init error" : error.getMessage());
            closeQuietly("rtc init error");
        }
    }

    /**
     * Open the ordered-reliable `zterm-bulk` DataChannel in-band on the
     * established PeerConnection (SCTP DCEP). Called once the daemon advertises
     * the capability in `mux-ready`; no new offer/answer or signaling socket is
     * required. Idempotent; returns false for unsupported/closed transports so
     * the caller keeps every frame on the control `zterm` lane.
     */
    public synchronized boolean createBulkChannel() {
        if (disposed || peerConnection == null || bulkDataChannel != null) {
            return bulkDataChannel != null
                && bulkDataChannelState == DataChannel.State.OPEN;
        }
        try {
            DataChannel.Init init = new DataChannel.Init();
            init.ordered = true;
            bulkDataChannel = peerConnection.createDataChannel(BULK_CHANNEL_LABEL, init);
            if (bulkDataChannel == null) {
                return false;
            }
            bulkDataChannel.registerObserver(bulkDataObserver);
            return true;
        } catch (RuntimeException error) {
            android.util.Log.w(TAG, "bulk channel init failed: "
                + (error.getMessage() == null ? "rtc bulk channel init error" : error.getMessage()));
            DataChannel failed = bulkDataChannel;
            bulkDataChannel = null;
            bulkDataChannelState = DataChannel.State.CONNECTING;
            if (failed != null) {
                failed.close();
            }
            return false;
        }
    }

    private void flushPendingOutboundSignals() {
        synchronized (signalLock) {
            if (disposed || !signalSocketOpen || signalSocket == null || peerConnection == null) {
                return;
            }
            try {
                if (!rtcInitSent) {
                    boolean initSent = sendSignal("rtc-init", payload -> {
                        payload.put("iceServers", iceServers);
                        payload.put("iceTransportPolicy", iceTransportPolicy);
                        return payload;
                    });
                    if (!initSent) {
                        listener.onRtcError("rtc signaling websocket closed before init");
                        closeQuietly("rtc signaling websocket closed before init");
                        return;
                    }
                    rtcInitSent = true;
                }
                if (localOfferReady && !rtcOfferSent) {
                    SessionDescription description = peerConnection.getLocalDescription();
                    if (description != null) {
                        boolean offerSent = sendSignal("rtc-offer", payload -> {
                            payload.put("sdp", isRelay()
                                ? description.description
                                : stripDirectSdp(description.description));
                            payload.put("type", description.type.canonicalForm());
                            return payload;
                        });
                        if (!offerSent) {
                            listener.onRtcError("rtc signaling websocket closed before offer");
                            closeQuietly("rtc signaling websocket closed before offer");
                            return;
                        }
                        rtcOfferSent = true;
                    }
                }
                if (rtcOfferSent && !pendingLocalIceCandidates.isEmpty()) {
                    for (IceCandidate iceCandidate : pendingLocalIceCandidates) {
                        sendSignal("rtc-candidate", payload -> {
                            payload.put("candidate", iceCandidate.sdp);
                            payload.put("sdpMid", iceCandidate.sdpMid);
                            payload.put("sdpMLineIndex", iceCandidate.sdpMLineIndex);
                            return payload;
                        });
                    }
                    pendingLocalIceCandidates.clear();
                }
            } catch (JSONException error) {
                listener.onRtcError("rtc signaling serialization failure: " + error.getMessage());
                closeQuietly("rtc signaling serialization failure");
            }
        }
    }

    void handleSignalMessage(String raw) {
        try {
            JSONObject message = new JSONObject(raw);
            String type = message.optString("type", "");
            JSONObject payload = message.optJSONObject("payload");
            if ("rtc-error".equals(type)) {
                String reason = payload == null || payload.isNull("message")
                    ? "rtc signaling error" : payload.optString("message", "rtc signaling error");
                int code = payload == null ? 4004 : payload.optInt("code", 4004);
                listener.onRtcClosed(code, reason);
                closeQuietly(reason);
                return;
            }
            if ("rtc-answer".equals(type) && payload != null) {
                if (peerConnection == null) {
                    listener.onRtcError("rtc answer before peer init");
                    return;
                }
                String sdp = payload.optString("sdp", "");
                if (!isRelay()) {
                    sdp = stripDirectSdp(sdp);
                }
                PeerConnection peer = peerConnection;
                if (peer == null || disposed) {
                    return;
                }
                try {
                    peer.setRemoteDescription(answerObserver,
                        new SessionDescription(SessionDescription.Type.ANSWER, sdp));
                } catch (RuntimeException error) {
                    Log.w(TAG, "rtc setRemoteDescription failed on disposed peer", error);
                    return;
                }
                flushPendingIceCandidates();
                return;
            }
            if ("rtc-candidate".equals(type) && payload != null) {
                IceCandidate candidate = parseIceCandidate(payload);
                if (candidate == null) {
                    return;
                }
                if (!isRelay() && !shouldAcceptIceCandidate(candidate.sdp)) {
                    return;
                }
                PeerConnection peer = peerConnection;
                if (peer == null || disposed) {
                    return;
                }
                try {
                    if (peer.getRemoteDescription() == null) {
                        if (pendingRemoteIceCandidates.size() >= MAX_PENDING_REMOTE_ICE_CANDIDATES) {
                            listener.onRtcError("rtc remote ICE candidate queue full before answer");
                            closeQuietly("rtc remote ICE candidate queue full");
                            return;
                        }
                        pendingRemoteIceCandidates.add(candidate);
                        return;
                    }
                    peer.addIceCandidate(candidate);
                } catch (RuntimeException error) {
                    Log.w(TAG, "rtc addIceCandidate failed on disposed peer", error);
                }
            }
        } catch (JSONException error) {
            listener.onRtcError("rtc signaling parse error: " + error.getMessage());
        }
    }

    private void flushPendingIceCandidates() {
        PeerConnection peer = peerConnection;
        if (peer == null || disposed) {
            return;
        }
        try {
            if (peer.getRemoteDescription() == null) {
                return;
            }
            for (IceCandidate candidate : pendingRemoteIceCandidates) {
                peer.addIceCandidate(candidate);
            }
            pendingRemoteIceCandidates.clear();
        } catch (RuntimeException error) {
            Log.w(TAG, "rtc flushPendingIceCandidates failed on disposed peer", error);
        }
    }

    private List<PeerConnection.IceServer> parseIceServers() {
        List<PeerConnection.IceServer> servers = new ArrayList<>();
        for (int i = 0; i < iceServers.length(); i++) {
            JSONObject server = iceServers.optJSONObject(i);
            if (server == null) {
                continue;
            }
            String username = server.optString("username", "");
            String credential = server.optString("credential", "");
            JSONArray urls = server.optJSONArray("urls");
            if (urls != null) {
                for (int j = 0; j < urls.length(); j++) {
                    String url = urls.optString(j, "");
                    if (!url.trim().isEmpty()) {
                        addIceServer(servers, url.trim(), username, credential);
                    }
                }
            } else {
                String url = server.optString("url", "");
                if (!url.trim().isEmpty()) {
                    addIceServer(servers, url.trim(), username, credential);
                }
            }
        }
        return servers;
    }

    private static void addIceServer(List<PeerConnection.IceServer> servers,
                                     String url,
                                     String username,
                                     String credential) {
        PeerConnection.IceServer.Builder builder = PeerConnection.IceServer.builder(url.trim());
        if (username != null && !username.trim().isEmpty()) {
            builder.setUsername(username);
        }
        if (credential != null && !credential.trim().isEmpty()) {
            builder.setPassword(credential);
        }
        servers.add(builder.createIceServer());
    }

    private static IceCandidate parseIceCandidate(JSONObject payload) throws JSONException {
        String candidate = payload.optString("candidate", "");
        if (candidate.trim().isEmpty()) {
            return null;
        }
        String sdpMid = payload.optString("sdpMid", "");
        int sdpMLineIndex = payload.optInt("sdpMLineIndex", 0);
        return new IceCandidate(sdpMid, sdpMLineIndex, candidate);
    }

    private boolean sendSignal(String type, PayloadWriter writer) throws JSONException {
        if (signalSocket == null) {
            return false;
        }
        JSONObject message = new JSONObject();
        message.put("type", type);
        JSONObject payload = writer.write(new JSONObject());
        message.put("payload", payload);
        return signalSocket.send(message.toString());
    }

    private interface PayloadWriter {
        JSONObject write(JSONObject payload) throws JSONException;
    }

    private final SdpObserver sdpObserver = new SdpObserver() {
        @Override
        public void onCreateSuccess(SessionDescription sessionDescription) {
            PeerConnection peer = peerConnection;
            if (disposed || peer == null) {
                return;
            }
            try {
                peer.setLocalDescription(setLocalObserver, sessionDescription);
            } catch (RuntimeException error) {
                Log.w(TAG, "rtc setLocalDescription failed on disposed peer", error);
            }
        }

        @Override
        public void onSetSuccess() {
        }

        @Override
        public void onCreateFailure(String s) {
            listener.onRtcError("rtc create offer failure: " + s);
            closeQuietly("rtc create offer failure");
        }

        @Override
        public void onSetFailure(String s) {
            listener.onRtcError("rtc set offer failure: " + s);
            closeQuietly("rtc set offer failure");
        }
    };

    private final SdpObserver setLocalObserver = new SdpObserver() {
        @Override
        public void onCreateSuccess(SessionDescription sessionDescription) {
        }

        @Override
        public void onSetSuccess() {
            if (disposed || peerConnection == null) {
                return;
            }
            synchronized (signalLock) {
                localOfferReady = true;
                if (!signalSocketOpen && signalSocket != null && context == null) {
                    try {
                        SessionDescription description = peerConnection.getLocalDescription();
                        boolean sent = sendSignal("rtc-offer", payload -> {
                            payload.put("sdp", isRelay() ? description.description : stripDirectSdp(description.description));
                            payload.put("type", description.type.canonicalForm());
                            return payload;
                        });
                        if (!sent) {
                            listener.onRtcError("rtc signaling websocket closed before offer");
                            closeQuietly("rtc signaling websocket closed before offer");
                        }
                    } catch (JSONException error) {
                        listener.onRtcError("rtc offer serialization failure: " + error.getMessage());
                        closeQuietly("rtc offer serialization failure");
                    }
                    return;
                }
            }
            flushPendingOutboundSignals();
        }

        @Override
        public void onCreateFailure(String s) {
        }

        @Override
        public void onSetFailure(String s) {
            listener.onRtcError("rtc set local offer failure: " + s);
            closeQuietly("rtc set local offer failure");
        }
    };

    private final SdpObserver answerObserver = new SdpObserver() {
        @Override
        public void onCreateSuccess(SessionDescription sessionDescription) {
        }

        @Override
        public void onSetSuccess() {
            flushPendingIceCandidates();
        }

        @Override
        public void onCreateFailure(String s) {
        }

        @Override
        public void onSetFailure(String s) {
            listener.onRtcError("rtc set remote answer failure: " + s);
            closeQuietly("rtc set remote answer failure");
        }
    };

    private final PeerConnection.Observer peerObserver = new PeerConnection.Observer() {
        @Override
        public void onSignalingChange(PeerConnection.SignalingState signalingState) {
        }

        @Override
        public void onIceConnectionChange(PeerConnection.IceConnectionState iceConnectionState) {
            handleIceConnectionState(iceConnectionState);
        }

        @Override
        public void onIceConnectionReceivingChange(boolean b) {
        }

        @Override
        public void onIceGatheringChange(PeerConnection.IceGatheringState iceGatheringState) {
        }

        @Override
        public void onIceCandidate(IceCandidate iceCandidate) {
            if (disposed) {
                return;
            }
            if (!isRelay() && !shouldSignalIceCandidate(iceCandidate)) {
                return;
            }
            synchronized (signalLock) {
                if (!signalSocketOpen || !rtcOfferSent || signalSocket == null) {
                    if (pendingLocalIceCandidates.size() < MAX_PENDING_REMOTE_ICE_CANDIDATES) {
                        pendingLocalIceCandidates.add(iceCandidate);
                    }
                    return;
                }
                try {
                    boolean sent = sendSignal("rtc-candidate", payload -> {
                        payload.put("candidate", iceCandidate.sdp);
                        payload.put("sdpMid", iceCandidate.sdpMid);
                        payload.put("sdpMLineIndex", iceCandidate.sdpMLineIndex);
                        return payload;
                    });
                    if (!sent) {
                        Log.w(TAG, "rtc signaling websocket closed before candidate");
                    }
                } catch (JSONException error) {
                    Log.w(TAG, "failed to serialize ice candidate", error);
                }
            }
        }

        @Override
        public void onIceCandidatesRemoved(IceCandidate[] iceCandidates) {
        }

        @Override
        public void onAddStream(org.webrtc.MediaStream mediaStream) {
        }

        @Override
        public void onRemoveStream(org.webrtc.MediaStream mediaStream) {
        }

        @Override
        public void onDataChannel(DataChannel channel) {
        }

        @Override
        public void onRenegotiationNeeded() {
        }
    };

    private final DataChannel.Observer dataObserver = new DataChannel.Observer() {
        @Override
        public void onBufferedAmountChange(long l) {
            // The delta parameter can arrive while the channel is draining or
            // receiving. Re-read current state; never trust the previous value.
            publishBufferedAmount();
        }

        @Override
        public void onStateChange() {
            DataChannel channel = dataChannel;
            if (channel == null) {
                return;
            }
            handleDataChannelState(channel.state());
        }

        @Override
        public void onMessage(DataChannel.Buffer buffer) {
            ByteBuffer data = buffer.data;
            byte[] bytes = new byte[data.remaining()];
            data.get(bytes);
            if (buffer.binary) {
                listener.onRtcError("rtc binary data channel frames not supported");
                closeQuietly("rtc binary data channel frame");
                return;
            }
            listener.onRtcText(new String(bytes, StandardCharsets.UTF_8));
        }
    };

    private final DataChannel.Observer bulkDataObserver = new DataChannel.Observer() {
        @Override
        public void onBufferedAmountChange(long l) {
            publishBufferedAmount();
        }

        @Override
        public void onStateChange() {
            DataChannel channel = bulkDataChannel;
            if (channel == null) {
                return;
            }
            handleBulkDataChannelState(channel.state());
        }

        @Override
        public void onMessage(DataChannel.Buffer buffer) {
            ByteBuffer data = buffer.data;
            byte[] bytes = new byte[data.remaining()];
            data.get(bytes);
            // Bulk lane carries text JSON mux frames (buffer-sync / file chunks).
            // A raw binary frame is a protocol violation, but it must not tear
            // down the physical transport: the control lane owns recovery.
            if (buffer.binary) {
                android.util.Log.w(TAG, "rtc bulk channel binary frame unexpected");
                DataChannel failed = bulkDataChannel;
                bulkDataChannel = null;
                bulkDataChannelState = DataChannel.State.CONNECTING;
                if (failed != null) {
                    failed.close();
                }
                return;
            }
            listener.onRtcText(new String(bytes, StandardCharsets.UTF_8));
        }
    };

    /** Test seam: drive the data-channel state machine without native WebRTC. */
    void simulateDataChannelStateForTests(DataChannel.State state) {
        handleDataChannelState(state);
    }

    /** Test seam: drive the ICE connection state machine without native WebRTC. */
    void simulateIceConnectionStateForTests(PeerConnection.IceConnectionState state) {
        handleIceConnectionState(state);
    }

    private void handleIceConnectionState(PeerConnection.IceConnectionState state) {
        iceConnectionState = state;
        AndroidRtcTransportPolicy.IceAction action = AndroidRtcTransportPolicy.iceAction(
            disposed,
            state == PeerConnection.IceConnectionState.FAILED || state == PeerConnection.IceConnectionState.CLOSED,
            state == PeerConnection.IceConnectionState.DISCONNECTED,
            state == PeerConnection.IceConnectionState.CONNECTED || state == PeerConnection.IceConnectionState.COMPLETED);
        switch (action) {
            case CLOSE -> {
                cancelDisconnectedFuture();
                listener.onRtcClosed(1006, "rtc ice connection " + state.name().toLowerCase(Locale.ROOT));
                closeQuietly("rtc ice connection " + state.name().toLowerCase(Locale.ROOT));
            }
            case SCHEDULE_DISCONNECTED_GRACE -> scheduleDisconnectedGrace();
            case CANCEL_AND_PUBLISH_PAIR -> {
                cancelDisconnectedFuture();
                maybePublishSelectedIcePair();
            }
            case NOOP -> { }
        }
    }

    private void scheduleDisconnectedGrace() {
        cancelDisconnectedFuture();
        if (disposed) {
            return;
        }
        try {
            disconnectedFuture = stabilityScheduler.schedule(() -> {
                if (disposed || iceConnectionState != PeerConnection.IceConnectionState.DISCONNECTED) {
                    return;
                }
                listener.onRtcClosed(1006, "rtc ice connection disconnected");
                closeQuietly("rtc ice connection disconnected");
            }, disconnectedGraceMs, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void handleDataChannelState(DataChannel.State state) {
        dataChannelState = state;
        AndroidRtcTransportPolicy.DataChannelAction action = AndroidRtcTransportPolicy.dataChannelAction(
            disposed,
            state == DataChannel.State.OPEN,
            openPublished,
            state == DataChannel.State.CLOSED,
            direct,
            directOpenStabilityMs > 0L);
        switch (action) {
            case SCHEDULE_STABILITY -> scheduleDirectOpenPublish();
            case PUBLISH_OPEN -> publishOpen();
            case CLOSE -> {
                bufferedBytes = 0L;
                cancelStabilityFuture();
                cancelDisconnectedFuture();
                listener.onRtcClosed(1000, "rtc data channel closed");
                closeQuietly("rtc data channel closed");
            }
            case NOOP -> { }
        }
    }

    private void handleBulkDataChannelState(DataChannel.State state) {
        bulkDataChannelState = state;
        AndroidRtcTransportPolicy.BulkAction action = AndroidRtcTransportPolicy.bulkAction(
            disposed, state == DataChannel.State.CLOSED);
        // A bulk-only close/error falls back to the control `zterm` lane; it
        // never tears down the physical transport or closes the peer connection.
        if (action == AndroidRtcTransportPolicy.BulkAction.RESET_TO_CONNECTING) {
            bulkDataChannel = null;
            bulkDataChannelState = DataChannel.State.CONNECTING;
        }
        if (!disposed) {
            publishBufferedAmount();
        }
    }

    private void publishBufferedAmount() {
        long current = bufferedAmount();
        bufferedBytes = current;
        if (!disposed && dataChannelState == DataChannel.State.OPEN) {
            listener.onRtcFlowChanged(current);
        }
    }

    private void scheduleDirectOpenPublish() {
        cancelStabilityFuture();
        if (disposed) {
            return;
        }
        try {
            stabilityFuture = stabilityScheduler.schedule(() -> {
                if (disposed || openPublished || dataChannelState != DataChannel.State.OPEN) {
                    return;
                }
                publishOpen();
            }, directOpenStabilityMs, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void publishOpen() {
        if (disposed || openPublished || dataChannelState != DataChannel.State.OPEN) {
            return;
        }
        openPublished = true;
        maybePublishSelectedIcePair();
        listener.onRtcOpen();
        publishBufferedAmount();
        WebSocket signal = signalSocket;
        signalSocket = null;
        signalSocketOpen = false;
        if (signal != null) {
            try {
                signal.close(1000, "rtc-open");
            } catch (Exception ignored) {
            }
        }
    }

    private void maybePublishSelectedIcePair() {
        PeerConnection peer = peerConnection;
        if (disposed || peer == null) {
            return;
        }
        if (iceConnectionState != PeerConnection.IceConnectionState.CONNECTED
            && iceConnectionState != PeerConnection.IceConnectionState.COMPLETED) {
            return;
        }
        try {
            peer.getStats(new RTCStatsCollectorCallback() {
                @Override
                public void onStatsDelivered(RTCStatsReport report) {
                    if (disposed) {
                        return;
                    }
                    try {
                        JSONObject pair = selectedIcePairFromReport(report);
                        if (pair != null) {
                            listener.onRtcSelectedIcePair(pair.toString());
                        }
                    } catch (JSONException error) {
                        Log.w(TAG, "failed to parse rtc stats", error);
                    }
                }
            });
        } catch (RuntimeException error) {
            Log.w(TAG, "rtc stats unavailable", error);
        }
    }

    private static JSONObject selectedIcePairFromReport(RTCStatsReport report)
        throws JSONException {
        if (report == null) {
            return null;
        }
        Map<String, RTCStats> stats = report.getStatsMap();
        if (stats == null) {
            return null;
        }
        JSONObject selectedPair = null;
        for (RTCStats stat : stats.values()) {
            if (stat == null || !"candidate-pair".equals(stat.getType())) {
                continue;
            }
            Object selected = stat.getMembers().get("selected");
            boolean chosen = selected instanceof Boolean && (Boolean) selected;
            if (selectedPair != null && !chosen) {
                continue;
            }
            JSONObject pair = new JSONObject();
            JSONObject local = candidateJson(stats, stat.getMembers().get("localCandidateId"));
            JSONObject remote = candidateJson(stats, stat.getMembers().get("remoteCandidateId"));
            if (local != null) {
                pair.put("local", local);
            }
            if (remote != null) {
                pair.put("remote", remote);
            }
            Object rtt = stat.getMembers().get("currentRoundTripTime");
            if (rtt instanceof Number) {
                double seconds = ((Number) rtt).doubleValue();
                if (Double.isFinite(seconds)) {
                    pair.put("roundTripTimeMs", Math.max(0L, Math.round(seconds * 1000.0)));
                }
            }
            selectedPair = pair;
            if (chosen) {
                break;
            }
        }
        return selectedPair;
    }

    private static JSONObject candidateJson(Map<String, RTCStats> stats, Object id)
        throws JSONException {
        if (!(id instanceof String)) {
            return null;
        }
        RTCStats stat = stats.get(id);
        if (stat == null) {
            return null;
        }
        JSONObject json = new JSONObject();
        putString(json, "id", stat.getId());
        putString(json, "candidateType", stringMember(stat, "candidateType"));
        putString(json, "address", stringMember(stat, "address"));
        putNumber(json, "port", stat.getMembers().get("port"));
        putString(json, "protocol", stringMember(stat, "protocol"));
        putString(json, "networkType", stringMember(stat, "networkType"));
        putString(json, "relayProtocol", stringMember(stat, "relayProtocol"));
        putString(json, "url", stringMember(stat, "url"));
        return json;
    }

    private static String stringMember(RTCStats stat, String key) {
        Object value = stat.getMembers().get(key);
        return value == null ? null : String.valueOf(value);
    }

    private static void putString(JSONObject json, String key, String value)
        throws JSONException {
        if (value != null && !value.isEmpty()) {
            json.put(key, value);
        }
    }

    private static void putNumber(JSONObject json, String key, Object value)
        throws JSONException {
        if (value instanceof Number) {
            json.put(key, ((Number) value).doubleValue());
        }
    }

    private void cancelStabilityFuture() {
        ScheduledFuture<?> future = stabilityFuture;
        stabilityFuture = null;
        if (future != null) {
            future.cancel(false);
        }
    }

    private void cancelDisconnectedFuture() {
        ScheduledFuture<?> future = disconnectedFuture;
        disconnectedFuture = null;
        if (future != null) {
            future.cancel(false);
        }
    }

    private boolean isRelay() {
        return "relay".equals(iceTransportPolicy);
    }

    static PeerConnection.IceTransportsType resolveIceTransportsType(String iceTransportPolicy) {
        return "relay".equals(iceTransportPolicy)
            ? PeerConnection.IceTransportsType.RELAY
            : PeerConnection.IceTransportsType.ALL;
    }

    static boolean shouldSignalIceCandidate(IceCandidate candidate) {
        return shouldPublishDirectCandidate(candidate.sdp);
    }

    static boolean shouldAcceptIceCandidate(String candidateSdp) {
        return shouldPublishDirectCandidate(candidateSdp);
    }

    static boolean shouldPublishDirectCandidate(String candidateSdp) {
        String type = iceCandidateType(candidateSdp);
        if (!"host".equals(type) && !"srflx".equals(type) && !"prflx".equals(type)) {
            return false;
        }
        return !isTailscaleIceCandidate(candidateSdp);
    }

    private static final Pattern IPV4_CANDIDATE = Pattern.compile("\\b(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\b");

    static boolean isTailscaleIceCandidate(String candidateSdp) {
        if (candidateSdp == null) {
            return false;
        }
        if (candidateSdp.contains("fd7a:115c:a1e0:")) {
            return true;
        }
        Matcher matcher = IPV4_CANDIDATE.matcher(candidateSdp);
        while (matcher.find()) {
            int first = parseOctet(matcher.group(1));
            int second = parseOctet(matcher.group(2));
            if (first == 100 && second >= 64 && second <= 127) {
                return true;
            }
        }
        return false;
    }

    private static int parseOctet(String value) {
        if (value.length() > 3) {
            return -1;
        }
        try {
            return Integer.parseInt(value);
        } catch (NumberFormatException error) {
            return -1;
        }
    }

    static String iceCandidateType(String candidateSdp) {
        String[] parts = candidateSdp.split(" ");
        for (int i = 0; i + 1 < parts.length; i++) {
            if ("typ".equals(parts[i])) {
                return parts[i + 1];
            }
        }
        return "";
    }

    static String stripDirectSdp(String sdp) {
        if (sdp == null) {
            return "";
        }
        StringBuilder out = new StringBuilder();
        String[] lines = sdp.split("\\r?\\n");
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i];
            if (line.isEmpty()) {
                continue;
            }
            if (line.startsWith("a=candidate:")
                && !shouldPublishDirectCandidate(line.substring("a=candidate:".length()))) {
                continue;
            }
            out.append(line).append("\r\n");
        }
        return out.toString();
    }
}
