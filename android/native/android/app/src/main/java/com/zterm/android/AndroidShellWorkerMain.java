package com.zterm.android;

import android.hardware.input.InputManager;
import android.os.IBinder;
import android.os.Process;
import android.os.SystemClock;
import android.view.InputEvent;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.MotionEvent;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.io.StringReader;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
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
    private static final int POWER_MODE_OFF = 0;
    private static final int POWER_MODE_NORMAL = 2;

    private static final Map<String, Integer> KEYCODE_TABLE;

    static {
        Map<String, Integer> map = new LinkedHashMap<>();
        map.put("back", KeyEvent.KEYCODE_BACK);
        map.put("home", KeyEvent.KEYCODE_HOME);
        map.put("recents", KeyEvent.KEYCODE_APP_SWITCH);
        map.put("power", KeyEvent.KEYCODE_POWER);
        map.put("lock", KeyEvent.KEYCODE_SLEEP);
        map.put("volume-up", KeyEvent.KEYCODE_VOLUME_UP);
        map.put("volume-down", KeyEvent.KEYCODE_VOLUME_DOWN);
        KEYCODE_TABLE = Collections.unmodifiableMap(map);
    }

    static final class WorkerArgs {
        final int port;
        final String token;

        WorkerArgs(int port, String token) {
            this.port = port;
            this.token = token;
        }
    }

    interface RequestHandler {
        JSONObject handle(JSONObject request) throws JSONException;
    }

    private final WorkerArgs args;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicBoolean privacyActive = new AtomicBoolean(false);
    private ServerSocket serverSocket;
    private ExecutorService executor;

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
        try {
            worker.runBlocking(worker::dispatchRequest);
        } catch (IOException error) {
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
            }
        }
        if (port < 0 || port > 65535 || token.isEmpty()) {
            return null;
        }
        return new WorkerArgs(port, token);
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
             PrintWriter writer = new PrintWriter(new OutputStreamWriter(s.getOutputStream(), StandardCharsets.UTF_8), true)) {
            String line;
            while ((line = reader.readLine()) != null) {
                JSONObject response;
                try {
                    JSONObject req = new JSONObject(line);
                    String token = req.optString("token", "");
                    if (!tokensEqualConstantTime(args.token, token)) {
                        response = new JSONObject().put("ok", false).put("error", "unauthorized");
                    } else {
                        response = handler.handle(req);
                    }
                } catch (Throwable error) {
                    response = new JSONObject().put("ok", false).put("error", String.valueOf(error.getMessage()));
                }
                writer.println(response.toString());
                if (response.optBoolean("shuttingDown", false)) {
                    stop();
                    break;
                }
            }
        } catch (Throwable ignored) {
        }
    }

    private JSONObject dispatchRequest(JSONObject req) throws JSONException {
        String cmd = req.optString("cmd", "").trim().toLowerCase(Locale.ROOT);
        switch (cmd) {
            case "ping": {
                int uid = Process.myUid();
                int pid = Process.myPid();
                JSONArray caps = new JSONArray(Arrays.asList("inject_input", "set_display_power", "capture_frame", "dump_ui_tree", "unlock_screen"));
                return new JSONObject()
                    .put("ok", true)
                    .put("uid", uid)
                    .put("pid", pid)
                    .put("tier", tierForUid(uid))
                    .put("privacyActive", privacyActive.get())
                    .put("capabilities", caps);
            }
            case "inject_input":
                return handleInjectInput(req);
            case "set_display_power":
                return handleSetDisplayPower(req.optBoolean("screenOff", false));
            case "capture_frame":
                return handleCaptureFrame();
            case "dump_ui_tree":
                return handleDumpUiTree(req.optInt("maxDepth", 6), req.optInt("maxNodes", 250));
            case "unlock_screen":
                return handleUnlockScreen(req);
            case "shutdown":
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
        if ("text".equals(kind) || "type".equals(kind)) {
            String text = req.optString("text", "");
            boolean ok = execExitZero("input", "text", text.replace(" ", "%s"));
            return new JSONObject().put("ok", ok).put("error", ok ? JSONObject.NULL : "text_inject_failed");
        }
        return new JSONObject().put("ok", false).put("error", "unsupported_input_kind:" + kind);
    }

    private JSONObject handleSetDisplayPower(boolean screenOff) throws JSONException {
        int mode = screenOff ? POWER_MODE_OFF : POWER_MODE_NORMAL;
        try {
            IBinder token = resolvePhysicalDisplayToken();
            if (token == null) {
                return new JSONObject()
                    .put("ok", false)
                    .put("privacyActive", privacyActive.get())
                    .put("unsupportedReason", "physical_display_token_unavailable");
            }
            Class<?> scClass = Class.forName("android.view.SurfaceControl");
            Method setPower = scClass.getMethod("setDisplayPowerMode", IBinder.class, int.class);
            setPower.invoke(null, token, mode);
            privacyActive.set(screenOff);
            return new JSONObject().put("ok", true).put("privacyActive", screenOff);
        } catch (Throwable error) {
            return new JSONObject()
                .put("ok", false)
                .put("privacyActive", privacyActive.get())
                .put("unsupportedReason", error.getClass().getSimpleName() + ": " + error.getMessage());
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
        try {
            return injectInputEvent(up);
        } finally {
            up.recycle();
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
        MotionEvent up = MotionEvent.obtain(now, now + 30L, MotionEvent.ACTION_UP, x, y, 0);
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
            try {
                if (!injectInputEvent(move)) {
                    return false;
                }
            } finally {
                move.recycle();
            }
        }
        MotionEvent up = MotionEvent.obtain(start, start + durationMs, MotionEvent.ACTION_UP, ex, ey, 0);
        try {
            return injectInputEvent(up);
        } finally {
            up.recycle();
        }
    }

    private static boolean injectInputEvent(InputEvent event) {
        try {
            Method getInstance = InputManager.class.getMethod("getInstance");
            Object im = getInstance.invoke(null);
            Method inject = InputManager.class.getMethod("injectInputEvent", InputEvent.class, int.class);
            // INJECT_INPUT_EVENT_MODE_ASYNC = 0
            Object result = inject.invoke(im, event, 0);
            return Boolean.TRUE.equals(result);
        } catch (Throwable ignored) {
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
