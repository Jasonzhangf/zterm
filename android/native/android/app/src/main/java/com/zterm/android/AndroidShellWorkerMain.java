package com.zterm.android;

import android.content.ClipData;
import android.graphics.Rect;
import android.hardware.display.VirtualDisplay;
import android.hardware.input.InputManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.MediaRecorder;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Process;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.InputEvent;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.Surface;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.io.StringReader;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserFactory;

/**
 * Standalone {@code app_process} privileged worker for Tier 1 (Shizuku / Wireless ADB,
 * UID 2000) and Tier 2 (Root, UID 0).
 *
 * Launch:
 * {@code CLASSPATH=$(pm path com.zterm.android | cut -d: -f2) app_process /system/bin com.zterm.android.AndroidShellWorkerMain --port <port> --token <token>}
 *
 * Binds strictly to {@code 127.0.0.1} and authenticates every line-delimited JSON
 * RPC request with constant-time token verification.
 */
public final class AndroidShellWorkerMain {
    static final int DEFAULT_PORT = 41973;
    static final byte H264_FRAME_MAGIC = 0x5A;
    static final byte H264_FLAG_CONFIG = 0x01;
    static final byte H264_FLAG_KEYFRAME = 0x02;
    static final int H264_HEADER_BYTES = 16;
    static final int DEFAULT_I_FRAME_INTERVAL_SEC = 4;
    static final int H264_SOCKET_BUFFER_BYTES = 65_536;
    static final long BACKPRESSURE_WRITE_THRESHOLD_MS = 80L;
    static final int MAX_H264_BITRATE_BPS = 25_000_000;
    private static final int POWER_MODE_OFF = 0;
    private static final int POWER_MODE_NORMAL = 2;

    private static final Map<String, Integer> KEYCODE_TABLE;

    static {
        Map<String, Integer> map = new LinkedHashMap<>();
        map.put("back", KeyEvent.KEYCODE_BACK);
        map.put("home", KeyEvent.KEYCODE_HOME);
        map.put("recents", KeyEvent.KEYCODE_APP_SWITCH);
        map.put("power", KeyEvent.KEYCODE_POWER);
        map.put("wake", KeyEvent.KEYCODE_WAKEUP);
        map.put("lock", KeyEvent.KEYCODE_SLEEP);
        map.put("volume-up", KeyEvent.KEYCODE_VOLUME_UP);
        map.put("volume-down", KeyEvent.KEYCODE_VOLUME_DOWN);
        KEYCODE_TABLE = Collections.unmodifiableMap(map);
    }

    static final class WorkerArgs {
        final int port;
        final String token;
        final String apkPath;

        WorkerArgs(int port, String token) {
            this(port, token, "");
        }

        WorkerArgs(int port, String token, String apkPath) {
            this.port = port;
            this.token = token;
            this.apkPath = apkPath != null ? apkPath.trim() : "";
        }
    }

    interface RequestHandler {
        JSONObject handle(JSONObject request) throws JSONException;
    }

    private final WorkerArgs args;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicBoolean privacyActive = new AtomicBoolean(false);
    private final AtomicReference<String> privacyMode = new AtomicReference<>("none");
    private final AtomicBoolean displaySizeOverridden = new AtomicBoolean(false);
    private final Object displaySizeLock = new Object();
    private final AtomicReference<ActiveH264Stream> activeH264Stream = new AtomicReference<>(null);
    private final AtomicReference<ActiveAudioStream> activeAudioStream = new AtomicReference<>(null);
    private final Object audioMuteLock = new Object();
    private Integer savedMusicVolume = null;
    private boolean hostAudioMuted = false;
    private final Object brightnessLock = new Object();
    private final Object touchLock = new Object();
    private final LinkedHashMap<Integer, float[]> activeTouchPointers = new LinkedHashMap<>();
    private final LinkedHashMap<Integer, Integer> clientToTouchSlot = new LinkedHashMap<>();
    private long activeTouchDownTimeMs = 0L;
    private long lastTouchEventAtMs = 0L;
    private final ScheduledExecutorService touchWatchdog = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "zterm-touch-watchdog");
        t.setDaemon(true);
        return t;
    });
    private volatile boolean touchWatchdogStarted = false;
    private String savedBrightnessMode = null;
    private String savedBrightness = null;
    private ServerSocket serverSocket;
    private ExecutorService executor;

    static final class H264FrameHeader {
        final byte flags;
        final int payloadLength;
        final long ptsUs;

        H264FrameHeader(byte flags, int payloadLength, long ptsUs) {
            this.flags = flags;
            this.payloadLength = payloadLength;
            this.ptsUs = ptsUs;
        }
    }

    static void writeH264FrameHeader(byte[] dst, int offset, byte flags, int payloadLength, long ptsUs) {
        int clampedLen = Math.max(0, payloadLength);
        dst[offset] = H264_FRAME_MAGIC;
        dst[offset + 1] = flags;
        dst[offset + 2] = 0;
        dst[offset + 3] = 0;
        dst[offset + 4] = (byte) ((clampedLen >>> 24) & 0xFF);
        dst[offset + 5] = (byte) ((clampedLen >>> 16) & 0xFF);
        dst[offset + 6] = (byte) ((clampedLen >>> 8) & 0xFF);
        dst[offset + 7] = (byte) (clampedLen & 0xFF);
        dst[offset + 8] = (byte) ((ptsUs >>> 56) & 0xFF);
        dst[offset + 9] = (byte) ((ptsUs >>> 48) & 0xFF);
        dst[offset + 10] = (byte) ((ptsUs >>> 40) & 0xFF);
        dst[offset + 11] = (byte) ((ptsUs >>> 32) & 0xFF);
        dst[offset + 12] = (byte) ((ptsUs >>> 24) & 0xFF);
        dst[offset + 13] = (byte) ((ptsUs >>> 16) & 0xFF);
        dst[offset + 14] = (byte) ((ptsUs >>> 8) & 0xFF);
        dst[offset + 15] = (byte) (ptsUs & 0xFF);
    }

    static byte[] encodeH264FrameHeader(byte flags, int payloadLength, long ptsUs) {
        byte[] buf = new byte[H264_HEADER_BYTES];
        writeH264FrameHeader(buf, 0, flags, payloadLength, ptsUs);
        return buf;
    }

    static H264FrameHeader parseH264FrameHeader(byte[] header) {
        if (header == null || header.length < H264_HEADER_BYTES || header[0] != H264_FRAME_MAGIC) {
            return null;
        }
        ByteBuffer buf = ByteBuffer.wrap(header, 0, H264_HEADER_BYTES);
        buf.get(); // magic
        byte flags = buf.get();
        buf.getShort(); // reserved
        int payloadLength = buf.getInt();
        long ptsUs = buf.getLong();
        if (payloadLength < 0) {
            return null;
        }
        return new H264FrameHeader(flags, payloadLength, ptsUs);
    }

    private interface MirrorDisplayHandle {
        void release();
    }

    private static final class ActiveH264Stream {
        final AtomicBoolean stopRequested = new AtomicBoolean(false);
        volatile MediaCodec codec;
        volatile Surface inputSurface;
        volatile MirrorDisplayHandle mirrorDisplay;
        volatile Socket socket;

        void requestStop() {
            stopRequested.set(true);
            Socket s = socket;
            if (s != null) {
                try {
                    s.close();
                } catch (Throwable ignored) {
                }
            }
        }

        void requestKeyframe() {
            MediaCodec c = codec;
            if (c == null || stopRequested.get()) {
                return;
            }
            try {
                Bundle params = new Bundle();
                params.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
                c.setParameters(params);
            } catch (Throwable ignored) {
            }
        }

        void setBitrateBps(int bitrateBps) {
            MediaCodec c = codec;
            if (c == null || stopRequested.get() || bitrateBps <= 0) {
                return;
            }
            try {
                int clamped = Math.max(500_000, Math.min(MAX_H264_BITRATE_BPS, bitrateBps));
                Bundle params = new Bundle();
                params.putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, clamped);
                c.setParameters(params);
            } catch (Throwable ignored) {
            }
        }

        void cleanup() {
            stopRequested.set(true);
            MirrorDisplayHandle md = mirrorDisplay;
            mirrorDisplay = null;
            if (md != null) {
                try {
                    md.release();
                } catch (Throwable ignored) {
                }
            }
            MediaCodec c = codec;
            codec = null;
            if (c != null) {
                try {
                    c.stop();
                } catch (Throwable ignored) {
                }
                try {
                    c.release();
                } catch (Throwable ignored) {
                }
            }
            Surface surf = inputSurface;
            inputSurface = null;
            if (surf != null) {
                try {
                    surf.release();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private static final class ActiveAudioStream {
        final AtomicBoolean stopRequested = new AtomicBoolean(false);
        volatile Socket socket;
        volatile AudioRecord record;

        void requestStop() {
            stopRequested.set(true);
            Socket s = socket;
            if (s != null) {
                try {
                    s.close();
                } catch (Throwable ignored) {
                }
            }
        }

        void cleanup() {
            Socket s = socket;
            socket = null;
            if (s != null) {
                try {
                    s.close();
                } catch (Throwable ignored) {
                }
            }
            AudioRecord r = record;
            record = null;
            if (r != null) {
                try {
                    r.stop();
                } catch (Throwable ignored) {
                }
                try {
                    r.release();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    AndroidShellWorkerMain(WorkerArgs args) {
        this.args = args;
    }

    public static void main(String[] rawArgs) {
        WorkerArgs parsed = parseArgs(rawArgs);
        if (parsed == null || parsed.token.isEmpty()) {
            System.err.println("Usage: AndroidShellWorkerMain --port <1-65535> --token <non-empty>");
            System.exit(2);
            return;
        }
        AndroidShellWorkerMain worker = new AndroidShellWorkerMain(parsed);
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            worker.restoreDisplaySizeIfOverridden();
            worker.restoreHostAudioVolumeIfMuted();
        }, "zterm-worker-restore"));
        try {
            worker.runBlocking(worker::dispatchRequest);
        } catch (IOException error) {
            worker.restoreDisplaySizeIfOverridden();
            worker.restoreHostAudioVolumeIfMuted();
            System.err.println("AndroidShellWorkerMain failed: " + error.getMessage());
            System.exit(1);
        }
    }

    static WorkerArgs parseArgs(String[] rawArgs) {
        if (rawArgs == null) {
            return null;
        }
        int port = DEFAULT_PORT;
        String token = "";
        String apkPath = "";
        for (int i = 0; i < rawArgs.length; i++) {
            String arg = rawArgs[i];
            if ("--port".equals(arg) && i + 1 < rawArgs.length) {
                try {
                    port = Integer.parseInt(rawArgs[++i].trim());
                } catch (NumberFormatException ignored) {
                    return null;
                }
            } else if ("--token".equals(arg) && i + 1 < rawArgs.length) {
                token = rawArgs[++i].trim();
            } else if ("--token-file".equals(arg) && i + 1 < rawArgs.length) {
                token = readAndDeleteTokenFile(new java.io.File(rawArgs[++i].trim()));
            } else if ("--apk-path".equals(arg) && i + 1 < rawArgs.length) {
                apkPath = rawArgs[++i].trim();
            }
        }
        if (port < 0 || port > 65535 || token.isEmpty()) {
            return null;
        }
        return new WorkerArgs(port, token, apkPath);
    }

    static String readAndDeleteTokenFile(java.io.File tokenFile) {
        if (tokenFile == null || !tokenFile.exists() || !tokenFile.isFile()) {
            return "";
        }
        try (java.io.FileInputStream fis = new java.io.FileInputStream(tokenFile)) {
            return new String(readAllBytes(fis), StandardCharsets.UTF_8).trim();
        } catch (Throwable ignored) {
            return "";
        } finally {
            //noinspection ResultOfMethodCallIgnored
            tokenFile.delete();
        }
    }

    static float[] computePatternNodeCoord(int index, int displayWidth, int displayHeight) {
        int clamped = Math.max(0, Math.min(8, index));
        int row = clamped / 3;
        int col = clamped % 3;
        int size = Math.min(displayWidth, displayHeight);
        float gridSpan = size * 0.56f;
        float step = gridSpan / 2f;
        float originX = (displayWidth - gridSpan) / 2f;
        float originY = displayHeight * 0.56f - (gridSpan / 2f);
        return new float[]{originX + col * step, originY + row * step};
    }

    static String escapeForInputText(String raw) {
        if (raw == null || raw.isEmpty()) {
            return "";
        }
        StringBuilder sb = new StringBuilder(raw.length() + 8);
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c == ' ') {
                sb.append("%s");
            } else if ("\\\'\"`$&|;<>(){}[]!*?~#".indexOf(c) >= 0) {
                sb.append('\\').append(c);
            } else {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    static String tierForUid(int uid) {
        return uid == 0 ? "root" : "shizuku-adb";
    }

    static boolean tokensEqualConstantTime(String expected, String actual) {
        if (expected == null || expected.isEmpty() || actual == null || actual.isEmpty()) {
            return false;
        }
        return MessageDigest.isEqual(
            expected.getBytes(StandardCharsets.UTF_8),
            actual.getBytes(StandardCharsets.UTF_8)
        );
    }

    static int[] parsePngDimensions(byte[] png) {
        if (png == null || png.length < 24) {
            return new int[]{0, 0};
        }
        // PNG signature + IHDR chunk header check.
        if ((png[0] & 0xFF) != 0x89 || png[1] != 'P' || png[2] != 'N' || png[3] != 'G') {
            return new int[]{0, 0};
        }
        int w = readBigEndianInt(png, 16);
        int h = readBigEndianInt(png, 20);
        return (w > 0 && h > 0) ? new int[]{w, h} : new int[]{0, 0};
    }

    private static int readBigEndianInt(byte[] buf, int offset) {
        return ((buf[offset] & 0xFF) << 24)
            | ((buf[offset + 1] & 0xFF) << 16)
            | ((buf[offset + 2] & 0xFF) << 8)
            | (buf[offset + 3] & 0xFF);
    }

    static String[] buildStatusbarCommand(String action) {
        if ("notifications".equals(action)) {
            return new String[]{"cmd", "statusbar", "expand-notifications"};
        }
        if ("quick-settings".equals(action)) {
            return new String[]{"cmd", "statusbar", "expand-settings"};
        }
        return null;
    }

    static Integer resolveKeyCode(String action) {
        if (action == null) {
            return null;
        }
        return KEYCODE_TABLE.get(action.trim().toLowerCase(Locale.ROOT));
    }

    static JSONObject parseUiAutomatorXmlToJson(String xml, int maxDepth, int maxNodes) throws Exception {
        int depthLimit = Math.max(1, Math.min(12, maxDepth));
        int nodeLimit = Math.max(1, Math.min(500, maxNodes));
        JSONObject result = new JSONObject();
        result.put("platform", "android");
        if (xml == null || xml.trim().isEmpty()) {
            result.put("nodeCount", 0);
            result.put("root", JSONObject.NULL);
            return result;
        }

        XmlPullParserFactory factory = XmlPullParserFactory.newInstance();
        XmlPullParser parser = factory.newPullParser();
        parser.setInput(new StringReader(xml));

        AtomicInteger counter = new AtomicInteger(0);
        JSONObject root = null;
        java.util.Deque<JSONObject> stack = new java.util.ArrayDeque<>();
        int event = parser.getEventType();
        while (event != XmlPullParser.END_DOCUMENT) {
            if (event == XmlPullParser.START_TAG && "node".equals(parser.getName())) {
                int depth = stack.size();
                if (depth <= depthLimit && counter.get() < nodeLimit) {
                    counter.incrementAndGet();
                    JSONObject node = new JSONObject();
                    node.put("role", safeAttr(parser, "class"));
                    node.put("text", safeAttr(parser, "text"));
                    node.put("contentDescription", safeAttr(parser, "content-desc"));
                    node.put("resourceId", safeAttr(parser, "resource-id"));
                    node.put("packageName", safeAttr(parser, "package"));
                    node.put("clickable", "true".equals(parser.getAttributeValue(null, "clickable")));
                    node.put("focused", "true".equals(parser.getAttributeValue(null, "focused")));
                    node.put("enabled", "true".equals(parser.getAttributeValue(null, "enabled")));
                    node.put("bounds", parseBoundsJson(safeAttr(parser, "bounds")));
                    if (stack.isEmpty()) {
                        root = node;
                    } else {
                        JSONObject parent = stack.peek();
                        JSONArray children = parent.optJSONArray("children");
                        if (children == null) {
                            children = new JSONArray();
                            parent.put("children", children);
                        }
                        children.put(node);
                    }
                    stack.push(node);
                } else {
                    stack.push(new JSONObject().put("_skipped", true));
                }
            } else if (event == XmlPullParser.END_TAG && "node".equals(parser.getName())) {
                if (!stack.isEmpty()) {
                    stack.pop();
                }
            }
            event = parser.next();
        }
        result.put("nodeCount", counter.get());
        result.put("root", root != null ? root : JSONObject.NULL);
        return result;
    }

    private static JSONObject parseBoundsJson(String raw) throws JSONException {
        JSONObject obj = new JSONObject();
        int x = 0, y = 0, w = 0, h = 0;
        if (raw != null && raw.startsWith("[")) {
            String[] parts = raw.replace("[", "").split("]");
            if (parts.length >= 2) {
                String[] p1 = parts[0].split(",");
                String[] p2 = parts[1].split(",");
                if (p1.length == 2 && p2.length == 2) {
                    try {
                        int x1 = Integer.parseInt(p1[0].trim());
                        int y1 = Integer.parseInt(p1[1].trim());
                        int x2 = Integer.parseInt(p2[0].trim());
                        int y2 = Integer.parseInt(p2[1].trim());
                        x = x1;
                        y = y1;
                        w = Math.max(0, x2 - x1);
                        h = Math.max(0, y2 - y1);
                    } catch (NumberFormatException ignored) {
                    }
                }
            }
        }
        obj.put("x", x);
        obj.put("y", y);
        obj.put("width", w);
        obj.put("height", h);
        return obj;
    }

    private static String safeAttr(XmlPullParser parser, String name) {
        String value = parser.getAttributeValue(null, name);
        return value != null ? value : "";
    }

    int startAsync(RequestHandler handler) throws IOException {
        InetAddress loopback = InetAddress.getByName("127.0.0.1");
        ServerSocket ss = new ServerSocket(args.port, 16, loopback);
        ss.setReuseAddress(true);
        this.serverSocket = ss;
        this.running.set(true);
        this.executor = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "zterm-shell-worker");
            t.setDaemon(true);
            return t;
        });
        executor.execute(() -> acceptLoop(ss, handler));
        return ss.getLocalPort();
    }

    void runBlocking(RequestHandler handler) throws IOException {
        InetAddress loopback = InetAddress.getByName("127.0.0.1");
        ServerSocket ss = new ServerSocket(args.port, 16, loopback);
        ss.setReuseAddress(true);
        this.serverSocket = ss;
        this.running.set(true);
        this.executor = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "zterm-shell-worker");
            t.setDaemon(true);
            return t;
        });
        acceptLoop(ss, handler);
    }

    void stop() {
        running.set(false);
        ActiveH264Stream stream = activeH264Stream.getAndSet(null);
        if (stream != null) {
            stream.requestStop();
            stream.cleanup();
        }
        ActiveAudioStream audio = activeAudioStream.getAndSet(null);
        if (audio != null) {
            audio.requestStop();
            audio.cleanup();
        }
        restoreHostAudioVolumeIfMuted();
        restoreBrightnessIfSaved();
        ServerSocket ss = serverSocket;
        serverSocket = null;
        if (ss != null) {
            try {
                ss.close();
            } catch (IOException ignored) {
            }
        }
        ExecutorService exec = executor;
        executor = null;
        if (exec != null) {
            exec.shutdownNow();
        }
    }

    private void acceptLoop(ServerSocket ss, RequestHandler handler) {
        while (running.get() && !ss.isClosed()) {
            try {
                Socket client = ss.accept();
                client.setTcpNoDelay(true);
                client.setSoTimeout(10_000);
                ExecutorService exec = executor;
                if (exec != null && !exec.isShutdown()) {
                    exec.execute(() -> handleClient(client, handler));
                } else {
                    client.close();
                }
            } catch (IOException ignored) {
                if (!running.get()) {
                    break;
                }
            }
        }
    }

    private void handleClient(Socket socket, RequestHandler handler) {
        try (Socket s = socket;
             BufferedReader reader = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
             OutputStream rawOut = s.getOutputStream();
             PrintWriter writer = new PrintWriter(new OutputStreamWriter(rawOut, StandardCharsets.UTF_8), true)) {
            String line;
            while ((line = reader.readLine()) != null) {
                JSONObject req;
                try {
                    req = new JSONObject(line);
                } catch (Throwable error) {
                    writer.println(new JSONObject().put("ok", false).put("error", String.valueOf(error.getMessage())).toString());
                    continue;
                }
                String token = req.optString("token", "");
                if (!tokensEqualConstantTime(args.token, token)) {
                    writer.println(new JSONObject().put("ok", false).put("error", "unauthorized").toString());
                    continue;
                }
                String cmd = req.optString("cmd", "").trim().toLowerCase(Locale.ROOT);
                if ("start_h264_stream".equals(cmd)) {
                    handleStartH264Stream(s, rawOut, writer, req);
                    return;
                }
                if ("start_audio_stream".equals(cmd)) {
                    handleStartAudioStream(s, rawOut, writer, req);
                    return;
                }
                JSONObject response;
                boolean noReply = req.optBoolean("noReply", false);
                try {
                    response = handler.handle(req);
                } catch (Throwable error) {
                    response = new JSONObject().put("ok", false).put("error", String.valueOf(error.getMessage()));
                }
                if (!noReply) {
                    writer.println(response.toString());
                }
                if (response.optBoolean("shuttingDown", false)) {
                    stop();
                    break;
                }
            }
        } catch (Throwable ignored) {
        }
    }

    private void handleStartH264Stream(Socket socket, OutputStream rawOut, PrintWriter writer, JSONObject req) {
        int reqW = req.optInt("width", 1072);
        int reqH = req.optInt("height", 2336);
        int width = Math.max(160, Math.min(2640, reqW & ~15));
        int height = Math.max(160, Math.min(2640, reqH & ~15));
        int fps = Math.max(15, Math.min(60, req.optInt("fps", 60)));
        int bitrateBps = Math.max(500_000, Math.min(MAX_H264_BITRATE_BPS, req.optInt("bitrateBps", 12_000_000)));
        String bitrateModeStr = req.optString("bitrateMode", "VBR").trim().toUpperCase(Locale.ROOT);
        boolean preferVbr = "VBR".equals(bitrateModeStr);
        String actualBitrateMode = preferVbr ? "VBR" : "CBR";
        String requestedCodec = req.optString("codec", "H264").trim().toUpperCase(Locale.ROOT);
        String actualCodec = "HEVC".equals(requestedCodec) ? "HEVC" : "H264";

        ActiveH264Stream prev = activeH264Stream.getAndSet(null);
        if (prev != null) {
            prev.requestStop();
            prev.cleanup();
        }

        ActiveH264Stream stream = new ActiveH264Stream();
        stream.socket = socket;
        activeH264Stream.set(stream);
        MediaCodec codec = null;
        Surface inputSurface = null;
        MirrorDisplayHandle mirrorDisplay = null;
        int[] configuredTierOut = new int[]{0};
        try {
            socket.setSoTimeout(0);
            socket.setTcpNoDelay(true);
            socket.setSendBufferSize(H264_SOCKET_BUFFER_BYTES);
            if ("HEVC".equals(actualCodec)) {
                try {
                    codec = configureHevcEncoder(width, height, fps, bitrateBps, preferVbr, configuredTierOut);
                } catch (Throwable hevcErr) {
                    System.err.println("AndroidShellWorkerMain HEVC unavailable, falling back to H264: " + hevcErr.getMessage());
                    actualCodec = "H264";
                    codec = configureAvcEncoder(width, height, fps, bitrateBps, preferVbr, configuredTierOut);
                }
            } else {
                codec = configureAvcEncoder(width, height, fps, bitrateBps, preferVbr, configuredTierOut);
            }
            inputSurface = codec.createInputSurface();
            mirrorDisplay = createMirrorDisplay("zterm-screen", width, height, inputSurface);
            if (mirrorDisplay == null) {
                throw new IOException("mirror_display_unavailable");
            }
            codec.start();
            stream.codec = codec;
            stream.inputSurface = inputSurface;
            stream.mirrorDisplay = mirrorDisplay;

            JSONObject ack = new JSONObject()
                .put("ok", true)
                .put("streaming", true)
                .put("width", width)
                .put("height", height)
                .put("fps", fps)
                .put("bitrateBps", bitrateBps)
                .put("bitrateMode", actualBitrateMode)
                .put("encoderTier", configuredTierOut[0])
                .put("codec", actualCodec);
            writer.println(ack.toString());
            writer.flush();

            byte[] frameBuf = new byte[H264_HEADER_BYTES + 256 * 1024];
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean resyncNeeded = false;
            while (running.get() && !stream.stopRequested.get() && !socket.isClosed()) {
                int outIndex = codec.dequeueOutputBuffer(info, 25_000L);
                if (outIndex >= 0) {
                    try {
                        ByteBuffer outBuf = codec.getOutputBuffer(outIndex);
                        if (outBuf != null && info.size > 0) {
                            boolean isConfig = (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0;
                            boolean isKeyframe = (info.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0;
                            if (shouldDropBackpressuredDeltaFrame(resyncNeeded, isConfig, isKeyframe)) {
                                continue;
                            }
                            if (isKeyframe) {
                                resyncNeeded = false;
                            }
                            byte flags = 0;
                            if (isConfig) {
                                flags |= H264_FLAG_CONFIG;
                            }
                            if (isKeyframe) {
                                flags |= H264_FLAG_KEYFRAME;
                            }
                            int totalBytes = H264_HEADER_BYTES + info.size;
                            if (totalBytes > frameBuf.length) {
                                frameBuf = new byte[Math.max(totalBytes, frameBuf.length * 2)];
                            }
                            writeH264FrameHeader(frameBuf, 0, flags, info.size, info.presentationTimeUs);
                            outBuf.position(info.offset);
                            outBuf.limit(info.offset + info.size);
                            outBuf.get(frameBuf, H264_HEADER_BYTES, info.size);
                            long writeStartMs = SystemClock.elapsedRealtime();
                            rawOut.write(frameBuf, 0, totalBytes);
                            rawOut.flush();
                            if (!isConfig && (SystemClock.elapsedRealtime() - writeStartMs) >= BACKPRESSURE_WRITE_THRESHOLD_MS) {
                                resyncNeeded = true;
                                stream.requestKeyframe();
                            }
                        }
                    } finally {
                        codec.releaseOutputBuffer(outIndex, false);
                    }
                } else if (outIndex == MediaCodec.INFO_TRY_AGAIN_LATER) {
                    continue;
                }
            }
        } catch (Throwable error) {
            if (!stream.stopRequested.get()) {
                try {
                    String err = error.getClass().getSimpleName() + ":" + String.valueOf(error.getMessage());
                    writer.println(new JSONObject().put("ok", false).put("error", err).toString());
                    writer.flush();
                } catch (Throwable ignored) {
                }
            }
        } finally {
            stream.cleanup();
            activeH264Stream.compareAndSet(stream, null);
        }
    }

    static String describeAvcEncoderTier(int tier) {
        switch (tier) {
            case 1:
                return "High/L4.2/VBR-or-CBR/low-latency";
            case 2:
                return "High/L4.1/CBR/low-latency";
            case 3:
                return "Main/L4.1/CBR/low-latency";
            case 4:
                return "Baseline/L4.1/CBR";
            default:
                return "default/bare";
        }
    }

    static int resolvePreferredCbrBitrateMode(int sdkInt) {
        // Qualcomm c2.qti.avc.encoder declares VBR,CBR only (no CBR_FD).
        return MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR;
    }

    static int resolveAvcOperatingRate(int fps, int tier) {
        if (tier == 1 || tier == 2) {
            return Math.min(240, Math.max(fps, fps * 2));
        }
        return Math.max(15, fps);
    }

    static String resolveWorkerCodePath(String explicitApkPath) {
        if (explicitApkPath != null && !explicitApkPath.trim().isEmpty()) {
            return explicitApkPath.trim();
        }
        String cp = System.getenv("CLASSPATH");
        if (cp != null && !cp.trim().isEmpty()) {
            String[] parts = cp.split(":");
            for (String part : parts) {
                String trimmed = part.trim();
                if (trimmed.endsWith(".apk")) {
                    return trimmed;
                }
            }
        }
        return "";
    }

    private static MediaCodec configureAvcEncoder(
        int width,
        int height,
        int fps,
        int bitrateBps,
        boolean preferVbr,
        int[] configuredTierOut
    ) throws IOException {
        int[] tiers = new int[]{1, 2, 3, 4, 5};
        Throwable lastErr = null;
        for (int tier : tiers) {
            MediaCodec codec = MediaCodec.createEncoderByType("video/avc");
            MediaFormat format = buildAvcFormat(width, height, fps, bitrateBps, tier, preferVbr);
            try {
                codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
                if (configuredTierOut != null && configuredTierOut.length > 0) {
                    configuredTierOut[0] = tier;
                }
                System.err.println(
                    "AndroidShellWorkerMain H264 encoder configured tier=" + tier
                        + " (" + describeAvcEncoderTier(tier) + ")"
                        + " mode=" + (preferVbr && tier == 1 ? "VBR" : "CBR")
                        + " " + width + "x" + height + "@" + fps + "fps bitrate=" + bitrateBps
                );
                return codec;
            } catch (Throwable err) {
                lastErr = err;
                System.err.println(
                    "AndroidShellWorkerMain H264 encoder tier=" + tier
                        + " (" + describeAvcEncoderTier(tier) + ") failed: " + err.getMessage()
                );
                try {
                    codec.release();
                } catch (Throwable ignored) {
                }
            }
        }
        if (lastErr instanceof IOException) {
            throw (IOException) lastErr;
        }
        throw new IOException("avc_encoder_configure_failed", lastErr);
    }

    private static MediaCodec configureHevcEncoder(
        int width,
        int height,
        int fps,
        int bitrateBps,
        boolean preferVbr,
        int[] configuredTierOut
    ) throws IOException {
        int[] tiers = new int[]{1, 2, 3};
        Throwable lastErr = null;
        for (int tier : tiers) {
            MediaCodec codec = MediaCodec.createEncoderByType("video/hevc");
            MediaFormat format = buildHevcFormat(width, height, fps, bitrateBps, tier, preferVbr);
            try {
                codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
                if (configuredTierOut != null && configuredTierOut.length > 0) {
                    configuredTierOut[0] = tier;
                }
                System.err.println(
                    "AndroidShellWorkerMain HEVC encoder configured tier=" + tier
                        + " mode=" + (preferVbr && tier == 1 ? "VBR" : "CBR")
                        + " " + width + "x" + height + "@" + fps + "fps bitrate=" + bitrateBps
                );
                return codec;
            } catch (Throwable err) {
                lastErr = err;
                System.err.println(
                    "AndroidShellWorkerMain HEVC encoder tier=" + tier + " failed: " + err.getMessage()
                );
                try {
                    codec.release();
                } catch (Throwable ignored) {
                }
            }
        }
        if (lastErr instanceof IOException) {
            throw (IOException) lastErr;
        }
        throw new IOException("hevc_encoder_configure_failed", lastErr);
    }

    static boolean shouldSetLowLatencyKey(int sdkInt, int tier) {
        return sdkInt >= 30 && tier <= 3;
    }

    static boolean shouldDropBackpressuredDeltaFrame(boolean resyncNeeded, boolean isConfig, boolean isKeyframe) {
        return resyncNeeded && !isConfig && !isKeyframe;
    }

    static MediaFormat buildAvcFormat(
        int width,
        int height,
        int fps,
        int bitrateBps,
        int tier
    ) {
        return buildAvcFormat(width, height, fps, bitrateBps, tier, false);
    }

    static MediaFormat buildAvcFormat(
        int width,
        int height,
        int fps,
        int bitrateBps,
        int tier,
        boolean preferVbr
    ) {
        MediaFormat format = MediaFormat.createVideoFormat("video/avc", width, height);
        format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        format.setInteger(MediaFormat.KEY_BIT_RATE, bitrateBps);
        format.setInteger(MediaFormat.KEY_FRAME_RATE, fps);
        format.setFloat("max-fps-to-encoder", (float) fps);
        format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, DEFAULT_I_FRAME_INTERVAL_SEC);
        format.setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 500_000L);
        format.setInteger(MediaFormat.KEY_PRIORITY, 0);
        format.setInteger("max-bframes", 0);
        if (tier <= 3) {
            format.setInteger("latency", 1);
            if (shouldSetLowLatencyKey(android.os.Build.VERSION.SDK_INT, tier)) {
                format.setInteger("low-latency", 1);
            }
            format.setInteger("operating-rate", resolveAvcOperatingRate(fps, tier));
            format.setInteger("prepend-sps-pps-to-idr-frames", 1);
        }
        if (tier == 1) {
            format.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileHigh);
            format.setInteger(MediaFormat.KEY_LEVEL, MediaCodecInfo.CodecProfileLevel.AVCLevel42);
            format.setInteger(
                MediaFormat.KEY_BITRATE_MODE,
                preferVbr
                    ? MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR
                    : resolvePreferredCbrBitrateMode(android.os.Build.VERSION.SDK_INT)
            );
        } else if (tier == 2) {
            format.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileHigh);
            format.setInteger(MediaFormat.KEY_LEVEL, MediaCodecInfo.CodecProfileLevel.AVCLevel41);
            format.setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR);
        } else if (tier == 3) {
            format.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileMain);
            format.setInteger(MediaFormat.KEY_LEVEL, MediaCodecInfo.CodecProfileLevel.AVCLevel41);
            format.setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR);
        } else if (tier == 4) {
            format.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline);
            format.setInteger(MediaFormat.KEY_LEVEL, MediaCodecInfo.CodecProfileLevel.AVCLevel41);
            format.setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR);
        }
        return format;
    }

    static MediaFormat buildHevcFormat(
        int width,
        int height,
        int fps,
        int bitrateBps,
        int tier
    ) {
        return buildHevcFormat(width, height, fps, bitrateBps, tier, false);
    }

    static MediaFormat buildHevcFormat(
        int width,
        int height,
        int fps,
        int bitrateBps,
        int tier,
        boolean preferVbr
    ) {
        MediaFormat format = MediaFormat.createVideoFormat("video/hevc", width, height);
        format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        format.setInteger(MediaFormat.KEY_BIT_RATE, bitrateBps);
        format.setInteger(MediaFormat.KEY_FRAME_RATE, fps);
        format.setFloat("max-fps-to-encoder", (float) fps);
        format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, DEFAULT_I_FRAME_INTERVAL_SEC);
        format.setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 500_000L);
        format.setInteger(MediaFormat.KEY_PRIORITY, 0);
        format.setInteger("max-bframes", 0);
        if (tier <= 2) {
            format.setInteger("latency", 1);
            if (shouldSetLowLatencyKey(android.os.Build.VERSION.SDK_INT, tier)) {
                format.setInteger("low-latency", 1);
            }
            format.setInteger("operating-rate", Math.min(240, Math.max(fps, fps * 2)));
            format.setInteger("prepend-sps-pps-to-idr-frames", 1);
        }
        if (tier == 1) {
            format.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.HEVCProfileMain);
            format.setInteger(MediaFormat.KEY_LEVEL, MediaCodecInfo.CodecProfileLevel.HEVCMainTierLevel41);
            format.setInteger(
                MediaFormat.KEY_BITRATE_MODE,
                preferVbr
                    ? MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR
                    : resolvePreferredCbrBitrateMode(android.os.Build.VERSION.SDK_INT)
            );
        } else if (tier == 2) {
            format.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.HEVCProfileMain);
            format.setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR);
        }
        return format;
    }

    static int[] parsePhysicalDisplaySize(String out) {
        if (out != null) {
            String[] lines = out.split("\\r?\\n");
            for (String raw : lines) {
                String line = raw.trim();
                if (line.startsWith("Physical size:")) {
                    String val = line.substring("Physical size:".length()).trim();
                    String[] dims = val.split("x");
                    if (dims.length == 2) {
                        try {
                            int w = Integer.parseInt(dims[0].trim());
                            int h = Integer.parseInt(dims[1].trim());
                            if (w > 0 && h > 0) {
                                return new int[]{w, h};
                            }
                        } catch (NumberFormatException ignored) {
                        }
                    }
                }
            }
            for (int i = lines.length - 1; i >= 0; i--) {
                String line = lines[i].trim();
                int colon = line.lastIndexOf(':');
                if (colon >= 0) {
                    String[] dims = line.substring(colon + 1).trim().split("x");
                    if (dims.length == 2) {
                        try {
                            int w = Integer.parseInt(dims[0].trim());
                            int h = Integer.parseInt(dims[1].trim());
                            if (w > 0 && h > 0) {
                                return new int[]{w, h};
                            }
                        } catch (NumberFormatException ignored) {
                        }
                    }
                }
            }
        }
        return new int[]{1080, 2400};
    }

    static int parsePhysicalDisplayDensity(String out) {
        if (out != null) {
            String[] lines = out.split("\\r?\\n");
            for (String raw : lines) {
                String line = raw.trim();
                if (line.startsWith("Physical density:")) {
                    try {
                        int d = Integer.parseInt(line.substring("Physical density:".length()).trim());
                        if (d > 0) {
                            return d;
                        }
                    } catch (NumberFormatException ignored) {
                    }
                }
            }
        }
        return 480;
    }

    static int computeAdaptiveDensity(int physW, int physH, int physDensity, int targetW, int targetH) {
        if (physW <= 0 || physH <= 0 || physDensity <= 0 || targetW <= 0 || targetH <= 0) {
            return physDensity;
        }
        double scale = Math.min((double) targetW / (double) physW, (double) targetH / (double) physH);
        if (scale >= 0.98) {
            return physDensity;
        }
        int rounded = (int) Math.round((physDensity * scale) / 4.0) * 4;
        return Math.max(240, Math.min(physDensity, rounded));
    }

    private static int[] queryPhysicalDisplaySize() {
        try {
            java.lang.Process proc = new ProcessBuilder("wm", "size").redirectErrorStream(true).start();
            String out = new String(readAllBytes(proc.getInputStream()), StandardCharsets.UTF_8);
            proc.waitFor();
            return parsePhysicalDisplaySize(out);
        } catch (Throwable ignored) {
        }
        return new int[]{1080, 2400};
    }

    private static int queryPhysicalDisplayDensity() {
        try {
            java.lang.Process proc = new ProcessBuilder("wm", "density").redirectErrorStream(true).start();
            String out = new String(readAllBytes(proc.getInputStream()), StandardCharsets.UTF_8);
            proc.waitFor();
            return parsePhysicalDisplayDensity(out);
        } catch (Throwable ignored) {
        }
        return 480;
    }

    private static MirrorDisplayHandle createMirrorDisplay(String name, int width, int height, Surface surface) {
        // Primary (Android 14-16): DisplayManager.createVirtualDisplay(String, int, int, int, Surface)
        try {
            Class<?> dmClass = Class.forName("android.hardware.display.DisplayManager");
            Method createMethod = dmClass.getMethod("createVirtualDisplay", String.class, int.class, int.class, int.class, Surface.class);
            Object vdObj = createMethod.invoke(null, name, width, height, 0, surface);
            if (vdObj instanceof VirtualDisplay) {
                VirtualDisplay vd = (VirtualDisplay) vdObj;
                System.err.println("AndroidShellWorkerMain mirror via DisplayManager.createVirtualDisplay ok " + width + "x" + height);
                return vd::release;
            }
        } catch (Throwable dmErr) {
            System.err.println("DisplayManager.createVirtualDisplay unavailable: " + dmErr.getMessage());
        }

        // Fallback A (Android 12-16): SurfaceControl.createDisplay + Display projection transaction
        try {
            Class<?> scClass = Class.forName("android.view.SurfaceControl");
            Method createDisplay = scClass.getMethod("createDisplay", String.class, boolean.class);
            IBinder displayToken = (IBinder) createDisplay.invoke(null, name, false);
            if (displayToken != null) {
                int[] phys = queryPhysicalDisplaySize();
                Rect layerRect = new Rect(0, 0, phys[0], phys[1]);
                Rect displayRect = new Rect(0, 0, width, height);
                Method openTx = scClass.getMethod("openTransaction");
                Method setSurface = scClass.getMethod("setDisplaySurface", IBinder.class, Surface.class);
                Method setProj = scClass.getMethod("setDisplayProjection", IBinder.class, int.class, Rect.class, Rect.class);
                Method setLayerStack = scClass.getMethod("setDisplayLayerStack", IBinder.class, int.class);
                Method closeTx = scClass.getMethod("closeTransaction");
                Method destroyDisplay = scClass.getMethod("destroyDisplay", IBinder.class);
                openTx.invoke(null);
                try {
                    setSurface.invoke(null, displayToken, surface);
                    setProj.invoke(null, displayToken, 0, layerRect, displayRect);
                    setLayerStack.invoke(null, displayToken, 0);
                } finally {
                    closeTx.invoke(null);
                }
                System.err.println("AndroidShellWorkerMain mirror via SurfaceControl.createDisplay ok " + width + "x" + height);
                return () -> {
                    try {
                        destroyDisplay.invoke(null, displayToken);
                    } catch (Throwable ignored) {
                    }
                };
            }
        } catch (Throwable scErr) {
            System.err.println("SurfaceControl.createDisplay unavailable: " + scErr.getMessage());
        }

        // Fallback B (Android 14-16 DisplayManagerGlobal + VirtualDisplayConfig)
        try {
            Class<?> dmgClass = Class.forName("android.hardware.display.DisplayManagerGlobal");
            Method getInstance = dmgClass.getMethod("getInstance");
            Object dmg = getInstance.invoke(null);
            for (Method m : dmgClass.getMethods()) {
                if ("createVirtualDisplay".equals(m.getName()) && m.getParameterCount() >= 4) {
                    Class<?>[] params = m.getParameterTypes();
                    if (params.length == 6 && params[0].getName().equals("android.content.Context")) {
                        continue;
                    }
                }
            }
            if (dmg != null) {
                Class<?> scClass = Class.forName("android.view.SurfaceControl");
                Method createDisplay = scClass.getMethod("createDisplay", String.class, boolean.class);
                IBinder token = (IBinder) createDisplay.invoke(null, name, true);
                if (token != null) {
                    int[] phys = queryPhysicalDisplaySize();
                    Method openTx = scClass.getMethod("openTransaction");
                    Method setSurface = scClass.getMethod("setDisplaySurface", IBinder.class, Surface.class);
                    Method setProj = scClass.getMethod("setDisplayProjection", IBinder.class, int.class, Rect.class, Rect.class);
                    Method setLayerStack = scClass.getMethod("setDisplayLayerStack", IBinder.class, int.class);
                    Method closeTx = scClass.getMethod("closeTransaction");
                    Method destroyDisplay = scClass.getMethod("destroyDisplay", IBinder.class);
                    openTx.invoke(null);
                    try {
                        setSurface.invoke(null, token, surface);
                        setProj.invoke(null, token, 0, new Rect(0, 0, phys[0], phys[1]), new Rect(0, 0, width, height));
                        setLayerStack.invoke(null, token, 0);
                    } finally {
                        closeTx.invoke(null);
                    }
                    System.err.println("AndroidShellWorkerMain mirror via secure SurfaceControl.createDisplay ok " + width + "x" + height);
                    return () -> {
                        try {
                            destroyDisplay.invoke(null, token);
                        } catch (Throwable ignored) {
                        }
                    };
                }
            }
        } catch (Throwable fbErr) {
            System.err.println("Fallback mirror display unavailable: " + fbErr.getMessage());
        }
        return null;
    }

    JSONObject dispatchRequestDirect(JSONObject req) throws JSONException {
        return dispatchRequest(req);
    }

    private JSONObject dispatchRequest(JSONObject req) throws JSONException {
        String cmd = req.optString("cmd", "").trim().toLowerCase(Locale.ROOT);
        switch (cmd) {
            case "ping": {
                int uid = Process.myUid();
                int pid = Process.myPid();
                JSONArray caps = new JSONArray(Arrays.asList("inject_input", "set_display_power", "set_display_size", "wake_screen", "h264_stream", "audio_stream", "query_ime_state", "capture_frame", "dump_ui_tree", "unlock_screen"));
                return new JSONObject()
                    .put("ok", true)
                    .put("uid", uid)
                    .put("pid", pid)
                    .put("tier", tierForUid(uid))
                    .put("codePath", resolveWorkerCodePath(args.apkPath))
                    .put("privacyActive", privacyActive.get())
                    .put("privacyMode", privacyMode.get())
                    .put("capabilities", caps);
            }
            case "inject_input":
                return handleInjectInput(req);
            case "query_ime_state":
                return handleQueryImeState();
            case "set_host_audio_mute":
                return handleSetHostAudioMute(req.optBoolean("muted", false));
            case "wake_screen":
                return handleWakeScreen();
            case "h264_stream_control":
                return handleH264StreamControl(req);
            case "set_display_size":
                return handleSetDisplaySize(req.optInt("width", 0), req.optInt("height", 0));
            case "reset_display_size":
                return handleResetDisplaySize();
            case "set_display_power":
                return handleSetDisplayPower(
                    req.optBoolean("screenOff", false),
                    req.optBoolean("preferDim", false),
                    req.optBoolean("allowDimFallback", true)
                );
            case "capture_frame":
                return handleCaptureFrame();
            case "dump_ui_tree":
                return handleDumpUiTree(req.optInt("maxDepth", 6), req.optInt("maxNodes", 250));
            case "unlock_screen":
                return handleUnlockScreen(req);
            case "enable_accessibility":
                return handleEnableAccessibility(req);
            case "shutdown":
                cancelActiveTouchPointers();
                restoreDisplaySizeIfOverridden();
                restoreHostAudioVolumeIfMuted();
                touchWatchdog.shutdownNow();
                return new JSONObject().put("ok", true).put("shuttingDown", true);
            default:
                return new JSONObject().put("ok", false).put("error", "unknown_cmd:" + cmd);
        }
    }

    private JSONObject handleInjectInput(JSONObject req) throws JSONException {
        String kind = req.optString("kind", "").trim().toLowerCase(Locale.ROOT);
        if ("android-action".equals(kind) || "action".equals(kind)) {
            String action = req.optString("action", "").trim().toLowerCase(Locale.ROOT);
            String[] statusbarCmd = buildStatusbarCommand(action);
            if (statusbarCmd != null) {
                boolean ok = execExitZero(statusbarCmd);
                return new JSONObject().put("ok", ok).put("error", ok ? JSONObject.NULL : "statusbar_cmd_failed");
            }
            Integer keyCode = resolveKeyCode(action);
            if (keyCode == null) {
                return new JSONObject().put("ok", false).put("error", "unsupported_action:" + action);
            }
            boolean ok = injectKeyCode(keyCode) || execExitZero("input", "keyevent", String.valueOf(keyCode));
            return new JSONObject().put("ok", ok).put("error", ok ? JSONObject.NULL : "keyevent_failed");
        }
        if ("click".equals(kind) || "tap".equals(kind)) {
            float x = (float) req.optDouble("x", 0.0);
            float y = (float) req.optDouble("y", 0.0);
            boolean ok = injectTap(x, y) || execExitZero("input", "tap", String.valueOf(Math.round(x)), String.valueOf(Math.round(y)));
            return new JSONObject().put("ok", ok).put("error", ok ? JSONObject.NULL : "tap_failed");
        }
        if ("touch".equals(kind) || "pointer".equals(kind)) {
            String phase = req.optString("phase", "").trim().toLowerCase(Locale.ROOT);
            if ("cancel".equals(phase)) {
                JSONArray idsArr = req.optJSONArray("pointerIds");
                if (idsArr != null && idsArr.length() > 0) {
                    int[] ids = new int[idsArr.length()];
                    for (int i = 0; i < idsArr.length(); i++) {
                        ids[i] = idsArr.optInt(i, i);
                    }
                    boolean ok = cancelPointerIds(ids);
                    synchronized (touchLock) {
                        activeTouchPointers.clear();
                        clientToTouchSlot.clear();
                        activeTouchDownTimeMs = 0L;
                    }
                    return new JSONObject().put("ok", ok).put("error", ok ? JSONObject.NULL : "cancel_failed");
                }
            }
            int pointerId = req.optInt("pointerId", 0);
            float x = (float) req.optDouble("x", 0.0);
            float y = (float) req.optDouble("y", 0.0);
            boolean ok = injectTouchEvent(phase, pointerId, x, y);
            return new JSONObject().put("ok", ok).put("error", ok ? JSONObject.NULL : "touch_failed");
        }
        if ("swipe".equals(kind) || "gesture".equals(kind)) {
            float sx = (float) req.optDouble("startX", 0.0);
            float sy = (float) req.optDouble("startY", 0.0);
            float ex = (float) req.optDouble("endX", sx);
            float ey = (float) req.optDouble("endY", sy);
            long dur = Math.max(40L, Math.min(3_000L, req.optLong("durationMs", 240L)));
            boolean ok = injectSwipe(sx, sy, ex, ey, dur) || execExitZero(
                "input", "swipe",
                String.valueOf(Math.round(sx)), String.valueOf(Math.round(sy)),
                String.valueOf(Math.round(ex)), String.valueOf(Math.round(ey)),
                String.valueOf(dur)
            );
            return new JSONObject().put("ok", ok).put("error", ok ? JSONObject.NULL : "swipe_failed");
        }
        if ("keycode".equals(kind)) {
            int keyCode = req.optInt("keyCode", -1);
            if (keyCode <= 0) {
                return new JSONObject().put("ok", false).put("error", "invalid_keycode");
            }
            boolean ok = injectKeyCode(keyCode) || execExitZero("input", "keyevent", String.valueOf(keyCode));
            return new JSONObject().put("ok", ok).put("error", ok ? JSONObject.NULL : "keycode_failed");
        }
        if ("text".equals(kind) || "type".equals(kind)) {
            String text = req.optString("text", "");
            if (text.isEmpty()) {
                return new JSONObject().put("ok", true);
            }
            boolean ok = false;
            if (isSimplePrintableAscii(text)) {
                ok = injectAsciiTextViaKeyMap(text);
                if (!ok) {
                    ok = execExitZero("input", "text", text.replace(" ", "%s"));
                }
            }
            if (!ok) {
                ok = injectUnicodeTextViaClipboard(text);
            }
            return new JSONObject().put("ok", ok).put("error", ok ? JSONObject.NULL : "text_inject_failed");
        }
        return new JSONObject().put("ok", false).put("error", "unsupported_input_kind:" + kind);
    }

    static boolean isSimplePrintableAscii(String text) {
        if (text == null || text.isEmpty()) {
            return true;
        }
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c < 0x20 || c > 0x7E) {
                return false;
            }
            if (c == '\\' || c == '\'' || c == '"' || c == '`' || c == '$' || c == '&'
                || c == ';' || c == '|' || c == '(' || c == ')' || c == '<' || c == '>'
                || c == '%' || c == '*' || c == '?' || c == '[' || c == ']') {
                return false;
            }
        }
        return true;
    }

    private static boolean injectAsciiTextViaKeyMap(String text) {
        try {
            KeyCharacterMap kcm = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD);
            if (kcm == null) {
                return false;
            }
            KeyEvent[] events = kcm.getEvents(text.toCharArray());
            if (events == null || events.length == 0) {
                return false;
            }
            for (KeyEvent event : events) {
                if (!injectInputEvent(event)) {
                    return false;
                }
            }
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private boolean injectUnicodeTextViaClipboard(String text) {
        if (!setClipboardText(text)) {
            System.err.println("AndroidShellWorkerMain setClipboardText failed for len=" + text.length());
            return false;
        }
        sleepQuietly(45L);
        return injectKeyCode(KeyEvent.KEYCODE_PASTE)
            || execExitZero("input", "keyevent", String.valueOf(KeyEvent.KEYCODE_PASTE));
    }

    private static boolean setClipboardText(String text) {
        try {
            Class<?> sm = Class.forName("android.os.ServiceManager");
            Method getService = sm.getMethod("getService", String.class);
            IBinder binder = (IBinder) getService.invoke(null, "clipboard");
            if (binder == null) {
                return false;
            }
            Class<?> stub = Class.forName("android.content.IClipboard$Stub");
            Object clipboard = stub.getMethod("asInterface", IBinder.class).invoke(null, binder);
            if (clipboard == null) {
                return false;
            }
            ClipData clip = ClipData.newPlainText("zterm", text);
            for (Method m : clipboard.getClass().getMethods()) {
                if (!"setPrimaryClip".equals(m.getName())) {
                    continue;
                }
                Class<?>[] p = m.getParameterTypes();
                try {
                    if (p.length == 2 && p[0] == ClipData.class && p[1] == String.class) {
                        m.invoke(clipboard, clip, "com.android.shell");
                        return true;
                    }
                    if (p.length == 3 && p[0] == ClipData.class && p[1] == String.class && p[2] == int.class) {
                        m.invoke(clipboard, clip, "com.android.shell", 0);
                        return true;
                    }
                    if (p.length == 4 && p[0] == ClipData.class && p[1] == String.class && p[2] == String.class && p[3] == int.class) {
                        m.invoke(clipboard, clip, "com.android.shell", null, 0);
                        return true;
                    }
                    if (p.length == 5 && p[0] == ClipData.class && p[1] == String.class && p[2] == String.class && p[3] == int.class && p[4] == int.class) {
                        m.invoke(clipboard, clip, "com.android.shell", null, 0, 0);
                        return true;
                    }
                } catch (Throwable inner) {
                    System.err.println("AndroidShellWorkerMain setPrimaryClip overload failed: " + inner.getMessage());
                }
            }
        } catch (Throwable err) {
            System.err.println("AndroidShellWorkerMain setClipboardText error: " + err.getMessage());
        }
        return false;
    }

    static JSONObject parseImeStateOutput(String output) throws JSONException {
        boolean imeShown = false;
        int imeWindowVis = 0;
        if (output != null) {
            String[] lines = output.split("\\r?\\n");
            for (String raw : lines) {
                String line = raw.trim();
                int shownIdx = line.indexOf("mInputShown=");
                if (shownIdx >= 0) {
                    String rest = line.substring(shownIdx + "mInputShown=".length()).trim();
                    int sp = rest.indexOf(' ');
                    String val = sp >= 0 ? rest.substring(0, sp) : rest;
                    imeShown = "true".equalsIgnoreCase(val);
                }
                int visIdx = line.indexOf("mImeWindowVis=");
                if (visIdx >= 0) {
                    String rest = line.substring(visIdx + "mImeWindowVis=".length()).trim();
                    int sp = rest.indexOf(' ');
                    String val = sp >= 0 ? rest.substring(0, sp) : rest;
                    try {
                        if (val.startsWith("0x") || val.startsWith("0X")) {
                            imeWindowVis = Integer.parseInt(val.substring(2), 16);
                        } else {
                            imeWindowVis = Integer.parseInt(val);
                        }
                    } catch (NumberFormatException ignored) {
                    }
                }
            }
        }
        return new JSONObject()
            .put("ok", true)
            .put("imeShown", imeShown || (imeWindowVis & 1) != 0)
            .put("imeWindowVis", imeWindowVis);
    }

    private JSONObject handleQueryImeState() throws JSONException {
        try {
            java.lang.Process proc = new ProcessBuilder("dumpsys", "input_method")
                .redirectErrorStream(true)
                .start();
            StringBuilder matched = new StringBuilder();
            boolean foundShown = false;
            boolean foundVis = false;
            try (BufferedReader br = new BufferedReader(new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    if (line.contains("mInputShown=") || line.contains("mImeWindowVis=")) {
                        matched.append(line).append('\n');
                        if (line.contains("mInputShown=")) {
                            foundShown = true;
                        }
                        if (line.contains("mImeWindowVis=")) {
                            foundVis = true;
                        }
                        if (foundShown && foundVis) {
                            break;
                        }
                    }
                }
            } finally {
                proc.destroy();
            }
            return parseImeStateOutput(matched.toString());
        } catch (Throwable err) {
            return new JSONObject().put("ok", false).put("imeShown", false).put("error", String.valueOf(err.getMessage()));
        }
    }

    static int parseMediaSessionVolume(String output) {
        if (output == null) {
            return -1;
        }
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("volume\\s+is\\s+(\\d+)").matcher(output);
        if (m.find()) {
            try {
                return Integer.parseInt(m.group(1));
            } catch (NumberFormatException ignored) {
            }
        }
        return -1;
    }

    private JSONObject handleSetHostAudioMute(boolean muted) throws JSONException {
        synchronized (audioMuteLock) {
            if (muted) {
                if (!hostAudioMuted) {
                    String out = execCaptureTrim("cmd", "media_session", "volume", "--stream", "3", "--get");
                    int vol = parseMediaSessionVolume(out);
                    if (vol >= 0) {
                        savedMusicVolume = vol;
                    }
                }
                boolean ok = execExitZero("cmd", "media_session", "volume", "--stream", "3", "--set", "0");
                if (ok) {
                    hostAudioMuted = true;
                }
                System.err.println("AndroidShellWorkerMain host audio mute=true saved=" + savedMusicVolume + " ok=" + ok);
                return new JSONObject().put("ok", ok).put("muted", hostAudioMuted).put("savedVolume", savedMusicVolume != null ? savedMusicVolume : -1);
            }
            restoreHostAudioVolumeIfMuted();
            return new JSONObject().put("ok", true).put("muted", false);
        }
    }

    void restoreHostAudioVolumeIfMuted() {
        Integer restoreVol;
        boolean wasMuted;
        synchronized (audioMuteLock) {
            wasMuted = hostAudioMuted;
            restoreVol = savedMusicVolume;
            hostAudioMuted = false;
            savedMusicVolume = null;
        }
        if (wasMuted && restoreVol != null && restoreVol >= 0) {
            boolean ok = execExitZero("cmd", "media_session", "volume", "--stream", "3", "--set", String.valueOf(restoreVol));
            System.err.println("AndroidShellWorkerMain restore host audio volume=" + restoreVol + " ok=" + ok);
        }
    }

    static byte[] downsampleStereo48kToMono24k(byte[] stereo48k, int length) {
        int frames = length / 8; // 2 channels * 2 bytes * 2 samples per 24k output sample
        byte[] out = new byte[frames * 2];
        for (int i = 0; i < frames; i++) {
            int o = i * 8;
            short l0 = (short) ((stereo48k[o] & 0xFF) | (stereo48k[o + 1] << 8));
            short r0 = (short) ((stereo48k[o + 2] & 0xFF) | (stereo48k[o + 3] << 8));
            short l1 = (short) ((stereo48k[o + 4] & 0xFF) | (stereo48k[o + 5] << 8));
            short r1 = (short) ((stereo48k[o + 6] & 0xFF) | (stereo48k[o + 7] << 8));
            int mixed = (l0 + r0 + l1 + r1) >> 2;
            if (mixed > 32767) mixed = 32767;
            if (mixed < -32768) mixed = -32768;
            out[i * 2] = (byte) (mixed & 0xFF);
            out[i * 2 + 1] = (byte) ((mixed >> 8) & 0xFF);
        }
        return out;
    }

    private void handleStartAudioStream(Socket socket, OutputStream rawOut, PrintWriter writer, JSONObject req) {
        boolean muteHost = req.optBoolean("muteHost", true);
        ActiveAudioStream prev = activeAudioStream.getAndSet(null);
        if (prev != null) {
            prev.requestStop();
            prev.cleanup();
        }
        ActiveAudioStream stream = new ActiveAudioStream();
        stream.socket = socket;
        activeAudioStream.set(stream);
        AudioRecord record = null;
        int captureRate = 48_000;
        int channelConfig = AudioFormat.CHANNEL_IN_STEREO;
        int outSampleRate = 48_000;
        int outChannels = 2;
        try {
            socket.setSoTimeout(0);
            socket.setTcpNoDelay(true);
            socket.setSendBufferSize(32768);
            int minBuf = AudioRecord.getMinBufferSize(captureRate, channelConfig, AudioFormat.ENCODING_PCM_16BIT);
            if (minBuf <= 0) {
                minBuf = 16384;
            }
            record = new AudioRecord(
                MediaRecorder.AudioSource.REMOTE_SUBMIX,
                captureRate,
                channelConfig,
                AudioFormat.ENCODING_PCM_16BIT,
                Math.max(minBuf * 2, 16384)
            );
            if (record.getState() != AudioRecord.STATE_INITIALIZED) {
                record.release();
                // Fallback: 16kHz mono on devices requiring mono r_submix
                captureRate = 16_000;
                channelConfig = AudioFormat.CHANNEL_IN_MONO;
                outSampleRate = 16_000;
                outChannels = 1;
                minBuf = Math.max(4096, AudioRecord.getMinBufferSize(captureRate, channelConfig, AudioFormat.ENCODING_PCM_16BIT));
                record = new AudioRecord(
                    MediaRecorder.AudioSource.REMOTE_SUBMIX,
                    captureRate,
                    channelConfig,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf * 2
                );
            }
            if (record.getState() != AudioRecord.STATE_INITIALIZED) {
                throw new IOException("remote_submix_init_failed");
            }
            if (muteHost) {
                handleSetHostAudioMute(true);
            } else {
                restoreHostAudioVolumeIfMuted();
            }
            record.startRecording();
            stream.record = record;
            JSONObject ack = new JSONObject()
                .put("ok", true)
                .put("streaming", true)
                .put("sampleRate", outSampleRate)
                .put("channels", outChannels)
                .put("source", "remote_submix");
            writer.println(ack.toString());
            writer.flush();
            System.err.println("AndroidShellWorkerMain audio stream started capture=" + captureRate + "Hz out=" + outSampleRate + "Hz ch=" + outChannels + " muteHost=" + muteHost);

            DataOutputStream dataOut = new DataOutputStream(rawOut);
            int readSize = captureRate == 48_000 ? 1920 : 320; // 10ms chunk
            byte[] buf = new byte[readSize];
            while (running.get() && !stream.stopRequested.get() && !socket.isClosed()) {
                int n = record.read(buf, 0, buf.length);
                if (n > 0) {
                    dataOut.writeInt(n);
                    dataOut.write(buf, 0, n);
                    dataOut.flush();
                } else if (n < 0) {
                    throw new IOException("audio_record_read_error_" + n);
                }
            }
        } catch (Throwable error) {
            System.err.println("AndroidShellWorkerMain audio stream stopped: " + error.getClass().getSimpleName() + ": " + error.getMessage());
            if (!stream.stopRequested.get()) {
                try {
                    writer.println(new JSONObject().put("ok", false).put("error", error.getClass().getSimpleName() + ":" + String.valueOf(error.getMessage())).toString());
                    writer.flush();
                } catch (Throwable ignored) {
                }
            }
        } finally {
            stream.cleanup();
            if (activeAudioStream.compareAndSet(stream, null)) {
                restoreHostAudioVolumeIfMuted();
            }
        }
    }

    private JSONObject handleH264StreamControl(JSONObject req) throws JSONException {
        ActiveH264Stream stream = activeH264Stream.get();
        if (stream == null) {
            return new JSONObject().put("ok", false).put("error", "no_active_h264_stream");
        }
        if (req.optBoolean("stop", false)) {
            stream.requestStop();
            return new JSONObject().put("ok", true).put("stopped", true);
        }
        if (req.optBoolean("requestKeyframe", false)) {
            stream.requestKeyframe();
        }
        int bitrateBps = req.optInt("bitrateBps", 0);
        if (bitrateBps > 0) {
            stream.setBitrateBps(bitrateBps);
        }
        return new JSONObject().put("ok", true);
    }

    static int[] computeAdaptiveDisplaySize(int physW, int physH, int viewportW, int viewportH) {
        if (physW <= 0 || physH <= 0 || viewportW <= 0 || viewportH <= 0) {
            return new int[]{Math.max(0, physW), Math.max(0, physH)};
        }
        int shortSide = Math.min(physW, physH);
        int longSide = Math.max(physW, physH);
        double targetAspect = Math.max(0.42, Math.min(1.80, (double) viewportW / (double) viewportH));
        double physAspect = (double) physW / (double) physH;
        if (Math.abs(targetAspect - physAspect) / physAspect <= 0.04) {
            return new int[]{physW, physH};
        }
        int outW;
        int outH;
        if (targetAspect <= 1.0) {
            outW = Math.max(544, shortSide & ~15);
            outH = Math.max(720, Math.min(longSide, ((int) Math.round(outW / targetAspect)) & ~15));
        } else {
            outH = Math.max(544, shortSide & ~15);
            outW = Math.max(720, Math.min(longSide, ((int) Math.round(outH * targetAspect)) & ~15));
        }
        return new int[]{outW, outH};
    }

    private JSONObject handleSetDisplaySize(int width, int height) throws JSONException {
        if (width < 540 || width > 2640 || height < 540 || height > 2640) {
            return new JSONObject().put("ok", false).put("error", "invalid_display_size");
        }
        int alignedW = width & ~15;
        int alignedH = height & ~15;
        synchronized (displaySizeLock) {
            int[] phys = queryPhysicalDisplaySize();
            int physDensity = queryPhysicalDisplayDensity();
            int targetDensity = computeAdaptiveDensity(phys[0], phys[1], physDensity, alignedW, alignedH);
            boolean ok = execExitZero("wm", "size", alignedW + "x" + alignedH);
            boolean densityOk = true;
            if (ok) {
                if (targetDensity != physDensity) {
                    densityOk = execExitZero("wm", "density", String.valueOf(targetDensity));
                } else {
                    densityOk = execExitZero("wm", "density", "reset");
                }
                displaySizeOverridden.set(true);
            }
            System.err.println(
                "AndroidShellWorkerMain wm size " + alignedW + "x" + alignedH
                    + " density=" + targetDensity + " (phys=" + phys[0] + "x" + phys[1] + "@" + physDensity + ")"
                    + " ok=" + ok + " densityOk=" + densityOk
            );
            return new JSONObject()
                .put("ok", ok)
                .put("width", alignedW)
                .put("height", alignedH)
                .put("density", targetDensity)
                .put("error", ok ? JSONObject.NULL : "wm_size_failed");
        }
    }

    private JSONObject handleResetDisplaySize() throws JSONException {
        synchronized (displaySizeLock) {
            boolean ok = execExitZero("wm", "size", "reset");
            boolean densityOk = execExitZero("wm", "density", "reset");
            if (ok && densityOk) {
                displaySizeOverridden.set(false);
            }
            System.err.println("AndroidShellWorkerMain wm size/density reset ok=" + ok + " densityOk=" + densityOk);
            return new JSONObject()
                .put("ok", ok && densityOk)
                .put("reset", ok && densityOk)
                .put("error", (ok && densityOk) ? JSONObject.NULL : "wm_size_reset_failed");
        }
    }

    void restoreDisplaySizeIfOverridden() {
        synchronized (displaySizeLock) {
            if (!displaySizeOverridden.get()) {
                return;
            }
            boolean ok = execExitZero("wm", "size", "reset");
            boolean densityOk = execExitZero("wm", "density", "reset");
            if (ok && densityOk) {
                displaySizeOverridden.set(false);
            }
            System.err.println("AndroidShellWorkerMain restoreDisplaySizeIfOverridden ok=" + ok + " densityOk=" + densityOk);
        }
    }

    private JSONObject handleEnableAccessibility(JSONObject req) throws JSONException {
        String pkg = req.optString("packageName", "com.zterm.android").trim();
        if (pkg.isEmpty()) {
            pkg = "com.zterm.android";
        }
        String comp = req.optString("componentName", AndroidAccessibilityAutoEnabler.SERVICE_COMPONENT).trim();
        if (comp.isEmpty()) {
            comp = AndroidAccessibilityAutoEnabler.SERVICE_COMPONENT;
        }
        boolean grantOk = execExitZero("pm", "grant", pkg, "android.permission.WRITE_SECURE_SETTINGS");
        String existing = readCmdStdout("settings", "get", "secure", "enabled_accessibility_services");
        String merged = AndroidAccessibilityAutoEnabler.buildMergedEnabledServicesValue(existing, comp);
        boolean putSvcOk = execExitZero("settings", "put", "secure", "enabled_accessibility_services", merged);
        boolean putEnOk = execExitZero("settings", "put", "secure", "accessibility_enabled", "1");
        return new JSONObject()
            .put("ok", putSvcOk && putEnOk)
            .put("grantOk", grantOk)
            .put("enabledServices", merged);
    }

    private static String readCmdStdout(String... cmd) {
        java.lang.Process proc = null;
        try {
            proc = new ProcessBuilder(cmd).redirectErrorStream(false).start();
            StringBuilder sb = new StringBuilder();
            try (java.io.BufferedReader reader = new java.io.BufferedReader(
                new java.io.InputStreamReader(proc.getInputStream(), java.nio.charset.StandardCharsets.UTF_8)
            )) {
                String line;
                while ((line = reader.readLine()) != null) {
                    if (sb.length() > 0) {
                        sb.append('\n');
                    }
                    sb.append(line);
                }
            }
            if (!proc.waitFor(5, java.util.concurrent.TimeUnit.SECONDS)) {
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

    private JSONObject handleWakeScreen() throws JSONException {
        if (privacyActive.get()) {
            handleSetDisplayPower(false, false, true);
        }
        boolean ok = injectKeyCode(KeyEvent.KEYCODE_WAKEUP) || execExitZero("input", "keyevent", String.valueOf(KeyEvent.KEYCODE_WAKEUP));
        return new JSONObject().put("ok", ok).put("woken", ok);
    }

    private JSONObject handleSetDisplayPower(boolean screenOff, boolean preferDim, boolean allowDimFallback) throws JSONException {
        if (!screenOff) {
            if ("dim".equals(privacyMode.get())) {
                restoreBrightnessIfSaved();
                privacyActive.set(false);
                privacyMode.set("none");
                return new JSONObject().put("ok", true).put("privacyActive", false).put("mode", "none");
            }
            try {
                IBinder token = resolvePhysicalDisplayToken();
                if (token != null) {
                    Class<?> scClass = Class.forName("android.view.SurfaceControl");
                    Method setPower = scClass.getMethod("setDisplayPowerMode", IBinder.class, int.class);
                    setPower.invoke(null, token, POWER_MODE_NORMAL);
                }
            } catch (Throwable ignored) {
            }
            restoreBrightnessIfSaved();
            privacyActive.set(false);
            privacyMode.set("none");
            return new JSONObject().put("ok", true).put("privacyActive", false).put("mode", "none");
        }

        if (!preferDim) {
            try {
                IBinder token = resolvePhysicalDisplayToken();
                if (token != null) {
                    Class<?> scClass = Class.forName("android.view.SurfaceControl");
                    Method setPower = scClass.getMethod("setDisplayPowerMode", IBinder.class, int.class);
                    setPower.invoke(null, token, POWER_MODE_OFF);
                    privacyActive.set(true);
                    privacyMode.set("power-off");
                    return new JSONObject().put("ok", true).put("privacyActive", true).put("mode", "power-off");
                }
            } catch (Throwable error) {
                if (!allowDimFallback) {
                    return new JSONObject()
                        .put("ok", false)
                        .put("privacyActive", privacyActive.get())
                        .put("mode", privacyMode.get())
                        .put("unsupportedReason", error.getClass().getSimpleName() + ": " + error.getMessage());
                }
            }
        }

        if (allowDimFallback && applyUltraDimBrightness()) {
            privacyActive.set(true);
            privacyMode.set("dim");
            return new JSONObject().put("ok", true).put("privacyActive", true).put("mode", "dim");
        }
        return new JSONObject()
            .put("ok", false)
            .put("privacyActive", privacyActive.get())
            .put("mode", privacyMode.get())
            .put("unsupportedReason", "physical_display_token_and_dim_unavailable");
    }

    private boolean applyUltraDimBrightness() {
        synchronized (brightnessLock) {
            if (savedBrightnessMode == null) {
                savedBrightnessMode = execCaptureTrim("settings", "get", "system", "screen_brightness_mode");
            }
            if (savedBrightness == null) {
                savedBrightness = execCaptureTrim("settings", "get", "system", "screen_brightness");
            }
        }
        boolean modeOk = execExitZero("settings", "put", "system", "screen_brightness_mode", "0");
        boolean brightOk = execExitZero("settings", "put", "system", "screen_brightness", "1");
        return modeOk && brightOk;
    }

    private void restoreBrightnessIfSaved() {
        String modeToRestore;
        String brightToRestore;
        synchronized (brightnessLock) {
            modeToRestore = savedBrightnessMode;
            brightToRestore = savedBrightness;
            savedBrightnessMode = null;
            savedBrightness = null;
        }
        if (brightToRestore != null && !brightToRestore.isEmpty() && !"null".equalsIgnoreCase(brightToRestore)) {
            execExitZero("settings", "put", "system", "screen_brightness", brightToRestore);
        }
        if (modeToRestore != null && !modeToRestore.isEmpty() && !"null".equalsIgnoreCase(modeToRestore)) {
            execExitZero("settings", "put", "system", "screen_brightness_mode", modeToRestore);
        }
    }

    private static String execCaptureTrim(String... command) {
        try {
            java.lang.Process proc = new ProcessBuilder(command).redirectErrorStream(true).start();
            String out = new String(readAllBytes(proc.getInputStream()), StandardCharsets.UTF_8).trim();
            int exit = proc.waitFor();
            return exit == 0 ? out : "";
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static IBinder resolvePhysicalDisplayToken() {
        // Android 10–13 path: SurfaceControl.getInternalDisplayToken()
        try {
            Class<?> sc = Class.forName("android.view.SurfaceControl");
            Method getInternal = sc.getMethod("getInternalDisplayToken");
            Object token = getInternal.invoke(null);
            if (token instanceof IBinder) {
                return (IBinder) token;
            }
        } catch (Throwable ignored) {
        }
        // Android 14–16 path: DisplayControl.getPhysicalDisplayIds() / getPhysicalDisplayToken(long)
        try {
            Class<?> dc = Class.forName("com.android.server.display.DisplayControl");
            Method getIds = dc.getMethod("getPhysicalDisplayIds");
            Method getToken = dc.getMethod("getPhysicalDisplayToken", long.class);
            long[] ids = (long[]) getIds.invoke(null);
            if (ids != null && ids.length > 0) {
                Object token = getToken.invoke(null, ids[0]);
                if (token instanceof IBinder) {
                    return (IBinder) token;
                }
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    private JSONObject handleCaptureFrame() throws JSONException {
        try {
            java.lang.Process proc = new ProcessBuilder("screencap", "-p").start();
            byte[] pngBytes = readAllBytes(proc.getInputStream());
            int exit = proc.waitFor();
            if (exit != 0 || pngBytes.length == 0) {
                return new JSONObject().put("ok", false).put("error", "screencap_failed_" + exit);
            }
            int[] dims = parsePngDimensions(pngBytes);
            return new JSONObject()
                .put("ok", true)
                .put("format", "png")
                .put("width", dims[0])
                .put("height", dims[1])
                .put("secureSurfaceBlocked", false)
                .put("dataBase64", Base64.getEncoder().encodeToString(pngBytes));
        } catch (Throwable error) {
            return new JSONObject().put("ok", false).put("error", "screencap_error:" + error.getMessage());
        }
    }

    private JSONObject handleDumpUiTree(int maxDepth, int maxNodes) throws JSONException {
        java.io.File tempXml = new java.io.File("/data/local/tmp", "zterm-ui-" + java.util.UUID.randomUUID() + ".xml");
        try {
            java.lang.Process proc = new ProcessBuilder("uiautomator", "dump", tempXml.getAbsolutePath())
                .redirectErrorStream(true)
                .start();
            readAllBytes(proc.getInputStream());
            proc.waitFor();
            if (!tempXml.exists() || tempXml.length() == 0L) {
                return new JSONObject().put("ok", false).put("error", "uiautomator_xml_missing");
            }
            String output;
            try (java.io.FileInputStream fis = new java.io.FileInputStream(tempXml)) {
                output = new String(readAllBytes(fis), StandardCharsets.UTF_8);
            }
            int xmlStart = output.indexOf("<?xml");
            int xmlEnd = output.lastIndexOf("</hierarchy>");
            if (xmlStart < 0 || xmlEnd < xmlStart) {
                return new JSONObject().put("ok", false).put("error", "uiautomator_xml_missing");
            }
            String xml = output.substring(xmlStart, xmlEnd + "</hierarchy>".length());
            JSONObject uiTree = parseUiAutomatorXmlToJson(xml, maxDepth, maxNodes);
            return new JSONObject().put("ok", true).put("uiTree", uiTree);
        } catch (Throwable error) {
            return new JSONObject().put("ok", false).put("error", "uiautomator_failed:" + error.getMessage());
        } finally {
            if (tempXml.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tempXml.delete();
            }
        }
    }

    private JSONObject handleUnlockScreen(JSONObject req) throws JSONException {
        // Never log secret or patternPath.
        execExitZero("input", "keyevent", String.valueOf(KeyEvent.KEYCODE_WAKEUP));
        if (req.optBoolean("wakeOnly", false)) {
            return new JSONObject().put("ok", true).put("wakeOnly", true);
        }
        int width = Math.max(240, req.optInt("displayWidth", 1080));
        int height = Math.max(240, req.optInt("displayHeight", 2400));
        String method = req.optString("method", "pin").trim().toLowerCase(Locale.ROOT);

        // Reveal lockscreen bouncer/keypad.
        injectSwipeOrShell(width / 2f, height * 0.85f, width / 2f, height * 0.25f, 260L);
        sleepQuietly(350L);

        if ("swipe".equals(method)) {
            return new JSONObject().put("ok", true).put("method", "swipe");
        }
        if ("pattern".equals(method)) {
            JSONArray path = req.optJSONArray("patternPath");
            if (path == null || path.length() < 2) {
                return new JSONObject().put("ok", false).put("error", "invalid_pattern_path");
            }
            boolean ok = injectPatternStroke(path, width, height);
            return new JSONObject().put("ok", ok).put("method", "pattern");
        }
        if ("pin".equals(method) || "password".equals(method)) {
            String secret = req.optString("secret", "");
            if (secret.isEmpty()) {
                return new JSONObject().put("ok", false).put("error", "missing_secret");
            }
            boolean typed = execExitZero("sh", "-c", "input text " + escapeForInputText(secret));
            execExitZero("input", "keyevent", String.valueOf(KeyEvent.KEYCODE_ENTER));
            return new JSONObject().put("ok", typed).put("method", method);
        }
        return new JSONObject().put("ok", false).put("error", "unsupported_unlock_method");
    }

    private static boolean injectSwipeOrShell(float sx, float sy, float ex, float ey, long dur) {
        return injectSwipe(sx, sy, ex, ey, dur) || execExitZero(
            "input", "swipe",
            String.valueOf(Math.round(sx)), String.valueOf(Math.round(sy)),
            String.valueOf(Math.round(ex)), String.valueOf(Math.round(ey)),
            String.valueOf(dur)
        );
    }

    private static boolean injectPatternStroke(JSONArray path, int width, int height) {
        int len = path.length();
        float[] first = computePatternNodeCoord(path.optInt(0, 0), width, height);
        long start = SystemClock.uptimeMillis();
        MotionEvent down = MotionEvent.obtain(start, start, MotionEvent.ACTION_DOWN, first[0], first[1], 0);
        down.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        try {
            if (!injectInputEvent(down)) {
                return false;
            }
        } finally {
            down.recycle();
        }
        long elapsed = 0L;
        for (int i = 1; i < len; i++) {
            float[] prev = computePatternNodeCoord(path.optInt(i - 1, 0), width, height);
            float[] curr = computePatternNodeCoord(path.optInt(i, 0), width, height);
            int subSteps = 6;
            for (int s = 1; s <= subSteps; s++) {
                float t = (float) s / (float) subSteps;
                elapsed += 18L;
                float cx = prev[0] + (curr[0] - prev[0]) * t;
                float cy = prev[1] + (curr[1] - prev[1]) * t;
                MotionEvent move = MotionEvent.obtain(start, start + elapsed, MotionEvent.ACTION_MOVE, cx, cy, 0);
                move.setSource(InputDevice.SOURCE_TOUCHSCREEN);
                try {
                    if (!injectInputEvent(move)) {
                        return false;
                    }
                } finally {
                    move.recycle();
                }
                sleepQuietly(12L);
            }
        }
        float[] last = computePatternNodeCoord(path.optInt(len - 1, 0), width, height);
        MotionEvent up = MotionEvent.obtain(start, start + elapsed + 20L, MotionEvent.ACTION_UP, last[0], last[1], 0);
        up.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        try {
            return injectInputEvent(up);
        } finally {
            up.recycle();
        }
    }

    static int resolveTouchMotionAction(String phase, int pointerIndex, int activeCountAfterUpdate) {
        String p = phase == null ? "" : phase.trim().toLowerCase(Locale.ROOT);
        int safeIdx = Math.max(0, pointerIndex);
        if ("down".equals(p)) {
            return activeCountAfterUpdate <= 1
                ? MotionEvent.ACTION_DOWN
                : (MotionEvent.ACTION_POINTER_DOWN | (safeIdx << MotionEvent.ACTION_POINTER_INDEX_SHIFT));
        }
        if ("up".equals(p)) {
            return activeCountAfterUpdate <= 1
                ? MotionEvent.ACTION_UP
                : (MotionEvent.ACTION_POINTER_UP | (safeIdx << MotionEvent.ACTION_POINTER_INDEX_SHIFT));
        }
        if ("cancel".equals(p)) {
            return MotionEvent.ACTION_CANCEL;
        }
        return MotionEvent.ACTION_MOVE;
    }

    static int findFreeTouchSlot(Collection<Integer> usedSlots) {
        for (int slot = 0; slot < 16; slot++) {
            if (usedSlots == null || !usedSlots.contains(slot)) {
                return slot;
            }
        }
        return -1;
    }

    private int allocateOrGetTouchSlot(int clientPointerId) {
        Integer existing = clientToTouchSlot.get(clientPointerId);
        if (existing != null) {
            return existing;
        }
        int free = findFreeTouchSlot(clientToTouchSlot.values());
        if (free < 0) {
            activeTouchPointers.clear();
            clientToTouchSlot.clear();
            activeTouchDownTimeMs = 0L;
            free = 0;
        }
        clientToTouchSlot.put(clientPointerId, free);
        return free;
    }

    static boolean shouldIgnoreUnregisteredMove(boolean pointerActive) {
        return !pointerActive;
    }

    private void ensureTouchWatchdogStarted() {
        if (touchWatchdogStarted) {
            return;
        }
        touchWatchdogStarted = true;
        touchWatchdog.scheduleAtFixedRate(() -> {
            synchronized (touchLock) {
                if (activeTouchPointers.isEmpty() || lastTouchEventAtMs <= 0L) {
                    return;
                }
                long idleMs = SystemClock.uptimeMillis() - lastTouchEventAtMs;
                if (idleMs > 5_000L) {
                    System.err.println("AndroidShellWorkerMain auto-canceling idle touch pointers count=" + activeTouchPointers.size());
                    cancelActiveTouchPointersLocked(SystemClock.uptimeMillis());
                }
            }
        }, 1_000L, 1_000L, TimeUnit.MILLISECONDS);
    }

    private void cancelActiveTouchPointers() {
        synchronized (touchLock) {
            cancelActiveTouchPointersLocked(SystemClock.uptimeMillis());
        }
    }

    private void cancelActiveTouchPointersLocked(long now) {
        if (!activeTouchPointers.isEmpty()) {
            dispatchActiveTouchPointers(MotionEvent.ACTION_CANCEL, activeTouchDownTimeMs, now);
            activeTouchPointers.clear();
            clientToTouchSlot.clear();
            activeTouchDownTimeMs = 0L;
        }
    }

    static boolean cancelPointerIds(int[] rawPointerIds) {
        if (rawPointerIds == null || rawPointerIds.length == 0) {
            return true;
        }
        int count = rawPointerIds.length;
        MotionEvent.PointerProperties[] props = new MotionEvent.PointerProperties[count];
        MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[count];
        for (int i = 0; i < count; i++) {
            MotionEvent.PointerProperties pp = new MotionEvent.PointerProperties();
            pp.id = rawPointerIds[i];
            pp.toolType = MotionEvent.TOOL_TYPE_FINGER;
            props[i] = pp;

            MotionEvent.PointerCoords pc = new MotionEvent.PointerCoords();
            pc.x = 0f;
            pc.y = 0f;
            pc.pressure = 1.0f;
            pc.size = 1.0f;
            coords[i] = pc;
        }
        long now = SystemClock.uptimeMillis();
        try {
            MotionEvent ev = MotionEvent.obtain(
                now,
                now,
                MotionEvent.ACTION_CANCEL,
                count,
                props,
                coords,
                0,
                0,
                1.0f,
                1.0f,
                0,
                0,
                InputDevice.SOURCE_TOUCHSCREEN,
                0
            );
            try {
                return injectInputEvent(ev);
            } finally {
                ev.recycle();
            }
        } catch (Throwable err) {
            System.err.println("cancelPointerIds failed: " + err);
            return false;
        }
    }

    private boolean injectTouchEvent(String phase, int pointerId, float x, float y) {
        String p = phase == null ? "" : phase.trim().toLowerCase(Locale.ROOT);
        synchronized (touchLock) {
            ensureTouchWatchdogStarted();
            long now = SystemClock.uptimeMillis();
            if ("down".equals(p) && !activeTouchPointers.isEmpty()
                && lastTouchEventAtMs > 0L && now - lastTouchEventAtMs > 10_000L) {
                cancelActiveTouchPointersLocked(now);
            }
            if ("down".equals(p)) {
                lastTouchEventAtMs = now;
                if (activeTouchPointers.isEmpty()) {
                    activeTouchDownTimeMs = now;
                }
                allocateOrGetTouchSlot(pointerId);
                activeTouchPointers.put(pointerId, new float[]{x, y});
                int idx = findPointerIndex(pointerId);
                int action = resolveTouchMotionAction("down", idx, activeTouchPointers.size());
                boolean ok = dispatchActiveTouchPointers(action, activeTouchDownTimeMs, now);
                if (!ok && activeTouchPointers.size() == 1) {
                    Integer slot = clientToTouchSlot.get(pointerId);
                    if (slot != null) {
                        cancelPointerIds(new int[]{slot});
                    }
                    ok = dispatchActiveTouchPointers(action, activeTouchDownTimeMs, now);
                }
                if (!ok) {
                    activeTouchPointers.remove(pointerId);
                    clientToTouchSlot.remove(pointerId);
                    if (activeTouchPointers.isEmpty()) {
                        activeTouchDownTimeMs = 0L;
                    }
                }
                return ok;
            }
            if ("move".equals(p)) {
                if (shouldIgnoreUnregisteredMove(activeTouchPointers.containsKey(pointerId))) {
                    return true;
                }
                lastTouchEventAtMs = now;
                activeTouchPointers.put(pointerId, new float[]{x, y});
                return dispatchActiveTouchPointers(MotionEvent.ACTION_MOVE, activeTouchDownTimeMs, now);
            }
            if ("up".equals(p)) {
                if (!activeTouchPointers.containsKey(pointerId)) {
                    return true;
                }
                lastTouchEventAtMs = now;
                activeTouchPointers.put(pointerId, new float[]{x, y});
                int idx = findPointerIndex(pointerId);
                int countBeforeRemove = activeTouchPointers.size();
                int action = resolveTouchMotionAction("up", idx, countBeforeRemove);
                boolean ok = dispatchActiveTouchPointers(action, activeTouchDownTimeMs, now);
                activeTouchPointers.remove(pointerId);
                clientToTouchSlot.remove(pointerId);
                if (activeTouchPointers.isEmpty()) {
                    activeTouchDownTimeMs = 0L;
                }
                return ok;
            }
            if ("cancel".equals(p)) {
                if (activeTouchPointers.isEmpty()) {
                    return true;
                }
                boolean ok = dispatchActiveTouchPointers(MotionEvent.ACTION_CANCEL, activeTouchDownTimeMs, now);
                activeTouchPointers.clear();
                clientToTouchSlot.clear();
                activeTouchDownTimeMs = 0L;
                return ok;
            }
            return false;
        }
    }

    private int findPointerIndex(int pointerId) {
        int idx = 0;
        for (Integer id : activeTouchPointers.keySet()) {
            if (id == pointerId) {
                return idx;
            }
            idx++;
        }
        return 0;
    }

    private boolean dispatchActiveTouchPointers(int action, long downTime, long eventTime) {
        int count = activeTouchPointers.size();
        if (count == 0) {
            return true;
        }
        MotionEvent.PointerProperties[] props = new MotionEvent.PointerProperties[count];
        MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[count];
        int i = 0;
        for (Map.Entry<Integer, float[]> entry : activeTouchPointers.entrySet()) {
            MotionEvent.PointerProperties pp = new MotionEvent.PointerProperties();
            Integer mappedSlot = clientToTouchSlot.get(entry.getKey());
            pp.id = Math.max(0, Math.min(15, mappedSlot != null ? mappedSlot : i));
            pp.toolType = MotionEvent.TOOL_TYPE_FINGER;
            props[i] = pp;

            MotionEvent.PointerCoords pc = new MotionEvent.PointerCoords();
            float[] pt = entry.getValue();
            pc.x = pt[0];
            pc.y = pt[1];
            pc.pressure = 1.0f;
            pc.size = 1.0f;
            coords[i] = pc;
            i++;
        }
        try {
            MotionEvent ev = MotionEvent.obtain(
                downTime > 0L ? downTime : eventTime,
                eventTime,
                action,
                count,
                props,
                coords,
                0,
                0,
                1.0f,
                1.0f,
                0,
                0,
                InputDevice.SOURCE_TOUCHSCREEN,
                0
            );
            try {
                return injectInputEvent(ev);
            } finally {
                ev.recycle();
            }
        } catch (Throwable err) {
            System.err.println("dispatchActiveTouchPointers failed: " + err);
            return false;
        }
    }

    private static void sleepQuietly(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    private static boolean injectKeyCode(int keyCode) {
        long now = SystemClock.uptimeMillis();
        KeyEvent down = new KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0, 0, KeyCharacterMap.VIRTUAL_KEYBOARD, 0);
        KeyEvent up = new KeyEvent(now, now + 20L, KeyEvent.ACTION_UP, keyCode, 0, 0, KeyCharacterMap.VIRTUAL_KEYBOARD, 0);
        return injectInputEvent(down) && injectInputEvent(up);
    }

    private static boolean injectTap(float x, float y) {
        long now = SystemClock.uptimeMillis();
        MotionEvent down = MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, x, y, 0);
        down.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        MotionEvent up = MotionEvent.obtain(now, now + 30L, MotionEvent.ACTION_UP, x, y, 0);
        up.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        try {
            return injectInputEvent(down) && injectInputEvent(up);
        } finally {
            down.recycle();
            up.recycle();
        }
    }

    private static boolean injectSwipe(float sx, float sy, float ex, float ey, long durationMs) {
        long start = SystemClock.uptimeMillis();
        int steps = Math.max(3, Math.min(20, (int) (durationMs / 16L)));
        MotionEvent down = MotionEvent.obtain(start, start, MotionEvent.ACTION_DOWN, sx, sy, 0);
        down.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        try {
            if (!injectInputEvent(down)) {
                return false;
            }
        } finally {
            down.recycle();
        }
        for (int i = 1; i <= steps; i++) {
            float t = (float) i / (float) steps;
            long eventTime = start + Math.round(durationMs * t);
            float cx = sx + (ex - sx) * t;
            float cy = sy + (ey - sy) * t;
            MotionEvent move = MotionEvent.obtain(start, eventTime, MotionEvent.ACTION_MOVE, cx, cy, 0);
            move.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            try {
                if (!injectInputEvent(move)) {
                    return false;
                }
            } finally {
                move.recycle();
            }
        }
        MotionEvent up = MotionEvent.obtain(start, start + durationMs, MotionEvent.ACTION_UP, ex, ey, 0);
        up.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        try {
            return injectInputEvent(up);
        } finally {
            up.recycle();
        }
    }

    private static volatile Object cachedInputManager = null;
    private static volatile Method cachedInjectInputMethod = null;

    private static boolean ensureInputManagerResolved() {
        if (cachedInputManager != null && cachedInjectInputMethod != null) {
            return true;
        }
        String[] candidates = new String[]{
            "android.hardware.input.InputManagerGlobal", // Android 14–16 (API 34–36)
            "android.hardware.input.InputManager",       // Android 10–13 (API 29–33)
        };
        for (String className : candidates) {
            try {
                Class<?> cls = Class.forName(className);
                Method getInstance = cls.getMethod("getInstance");
                Object instance = getInstance.invoke(null);
                if (instance == null) {
                    continue;
                }
                Method inject = cls.getMethod("injectInputEvent", InputEvent.class, int.class);
                cachedInputManager = instance;
                cachedInjectInputMethod = inject;
                System.err.println("AndroidShellWorkerMain resolved input injector via " + className);
                return true;
            } catch (Throwable ignored) {
            }
        }
        System.err.println("AndroidShellWorkerMain failed to resolve InputManagerGlobal or InputManager");
        return false;
    }

    private static boolean injectInputEvent(InputEvent event) {
        if (!ensureInputManagerResolved()) {
            return false;
        }
        try {
            // INJECT_INPUT_EVENT_MODE_ASYNC = 0
            Object result = cachedInjectInputMethod.invoke(cachedInputManager, event, 0);
            return Boolean.TRUE.equals(result);
        } catch (Throwable err) {
            System.err.println("injectInputEvent failed: " + err.getClass().getSimpleName() + ": " + err.getMessage());
            return false;
        }
    }

    private static boolean execExitZero(String... command) {
        try {
            java.lang.Process proc = new ProcessBuilder(command).redirectErrorStream(true).start();
            return proc.waitFor() == 0;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static byte[] readAllBytes(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16 * 1024];
        int n;
        while ((n = in.read(buf)) != -1) {
            out.write(buf, 0, n);
        }
        return out.toByteArray();
    }
}
