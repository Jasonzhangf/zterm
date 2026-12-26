package com.zterm.android;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONObject;

/**
 * Pure-Java loopback-only (127.0.0.1) HTTP + RFC 6455 WebSocket IPC server
 * matching the {@code zterm-media-rs} contract consumed by {@code media_bridge.rs}.
 *
 * Zero external Gradle dependencies. Enforces constant-time {@code token} query
 * verification on {@code /ws?token=...} (401 fail-closed).
 */
final class AndroidMediaIpcServer {
    static final int MAX_WS_PAYLOAD_BYTES = 8 * 1024 * 1024;
    static final int MAX_HTTP_HEADER_BYTES = 16 * 1024;
    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

    @FunctionalInterface
    interface ReplySender {
        void send(String text);
    }

    interface Handler {
        JSONObject buildStatusJson();
        JSONObject buildTargetsJson();
        void onWebSocketMessage(long connId, String text, ReplySender replySender);
        void onWebSocketClosed(long connId);

        default JSONObject buildUnlockStatusJson() {
            try {
                return new JSONObject().put("unlockSupported", false).put("lockState", "unlocked");
            } catch (org.json.JSONException ignored) {
                return new JSONObject();
            }
        }

        default JSONObject handleUnlockRequest(JSONObject body) {
            try {
                return new JSONObject().put("ok", false).put("error", "unsupported");
            } catch (org.json.JSONException ignored) {
                return new JSONObject();
            }
        }
    }

    private final String expectedToken;
    private final Handler handler;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicLong nextConnId = new AtomicLong(1L);
    private final Set<Socket> activeSockets = ConcurrentHashMap.newKeySet();

    private ServerSocket serverSocket;
    private ExecutorService executor;
    private int boundPort = 0;

    AndroidMediaIpcServer(String expectedToken, Handler handler) {
        this.expectedToken = expectedToken == null ? "" : expectedToken.trim();
        this.handler = handler;
    }

    int start(int preferredPort) throws IOException {
        if (!running.compareAndSet(false, true)) {
            return boundPort;
        }
        InetAddress loopback = InetAddress.getByName("127.0.0.1");
        ServerSocket socket = new ServerSocket(preferredPort, 32, loopback);
        socket.setReuseAddress(true);
        this.serverSocket = socket;
        this.boundPort = socket.getLocalPort();
        this.executor = Executors.newCachedThreadPool(runnable -> {
            Thread thread = new Thread(runnable, "zterm-android-media-ipc");
            thread.setDaemon(true);
            return thread;
        });
        executor.execute(() -> acceptLoop(socket));
        return boundPort;
    }

    int getBoundPort() {
        return boundPort;
    }

    boolean isRunning() {
        return running.get();
    }

    void stop() {
        if (!running.compareAndSet(true, false)) {
            return;
        }
        ServerSocket ss = serverSocket;
        serverSocket = null;
        if (ss != null) {
            try {
                ss.close();
            } catch (IOException ignored) {
            }
        }
        for (Socket sock : activeSockets) {
            try {
                sock.close();
            } catch (IOException ignored) {
            }
        }
        activeSockets.clear();
        ExecutorService exec = executor;
        executor = null;
        if (exec != null) {
            exec.shutdownNow();
        }
    }

    private void acceptLoop(ServerSocket socket) {
        while (running.get() && !socket.isClosed()) {
            try {
                Socket client = socket.accept();
                client.setTcpNoDelay(true);
                activeSockets.add(client);
                ExecutorService exec = executor;
                if (exec != null && !exec.isShutdown()) {
                    exec.execute(() -> handleClient(client));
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

    private void handleClient(Socket socket) {
        long wsConnId = -1L;
        try {
            InputStream in = new BufferedInputStream(socket.getInputStream());
            OutputStream out = socket.getOutputStream();

            String headerBlock = readHttpHeaders(in);
            if (headerBlock == null || headerBlock.isEmpty()) {
                return;
            }
            String[] lines = headerBlock.split("\r\n");
            String[] requestLine = parseRequestLine(lines[0]);
            if (requestLine == null) {
                writeHttpResponse(out, "400 Bad Request", "application/json", "{\"error\":\"bad_request\"}");
                return;
            }
            String method = requestLine[0];
            String target = requestLine[1];
            String path = extractPath(target);
            String query = extractQuery(target);

            Map<String, String> headers = new LinkedHashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon > 0) {
                    headers.put(
                        lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT),
                        lines[i].substring(colon + 1).trim()
                    );
                }
            }

            if ("GET".equals(method) && "/api/status".equals(path)) {
                JSONObject status = handler.buildStatusJson();
                writeHttpResponse(out, "200 OK", "application/json", status.toString());
                return;
            }

            if ("GET".equals(method) && "/api/targets".equals(path)) {
                JSONObject targets = handler.buildTargetsJson();
                writeHttpResponse(out, "200 OK", "application/json", targets.toString());
                return;
            }

            if ("GET".equals(method) && "/api/unlock/status".equals(path)) {
                if (!verifyBearerAuth(headers.get("authorization"))) {
                    writeHttpResponse(out, "401 Unauthorized", "application/json", "{\"error\":\"unauthorized\"}");
                    return;
                }
                JSONObject unlockStatus = handler.buildUnlockStatusJson();
                writeHttpResponse(out, "200 OK", "application/json", unlockStatus.toString());
                return;
            }

            if ("POST".equals(method) && "/api/unlock".equals(path)) {
                if (!verifyBearerAuth(headers.get("authorization"))) {
                    writeHttpResponse(out, "401 Unauthorized", "application/json", "{\"error\":\"unauthorized\"}");
                    return;
                }
                int contentLength = parseContentLength(headers.get("content-length"));
                if (contentLength < 0 || contentLength > 64 * 1024) {
                    writeHttpResponse(out, "400 Bad Request", "application/json", "{\"error\":\"invalid_content_length\"}");
                    return;
                }
                byte[] bodyBytes = readExact(in, contentLength);
                JSONObject reqBody = bodyBytes.length > 0
                    ? new JSONObject(new String(bodyBytes, StandardCharsets.UTF_8))
                    : new JSONObject();
                JSONObject unlockResp = handler.handleUnlockRequest(reqBody);
                writeHttpResponse(out, "200 OK", "application/json", unlockResp.toString());
                return;
            }

            if ("GET".equals(method) && "/ws".equals(path)) {
                String providedToken = extractQueryParam(query, "token");
                if (!tokensEqualConstantTime(expectedToken, providedToken)) {
                    writeHttpResponse(out, "401 Unauthorized", "application/json", "{\"error\":\"unauthorized\"}");
                    return;
                }
                String wsKey = headers.get("sec-websocket-key");
                if (wsKey == null || wsKey.isEmpty()) {
                    writeHttpResponse(out, "400 Bad Request", "application/json", "{\"error\":\"missing_websocket_key\"}");
                    return;
                }
                String accept = computeWebSocketAccept(wsKey);
                String response = "HTTP/1.1 101 Switching Protocols\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
                out.write(response.getBytes(StandardCharsets.US_ASCII));
                out.flush();

                wsConnId = nextConnId.getAndIncrement();
                runWebSocketLoop(wsConnId, in, out);
                return;
            }

            writeHttpResponse(out, "404 Not Found", "application/json", "{\"error\":\"not_found\"}");
        } catch (Throwable ignored) {
        } finally {
            if (wsConnId > 0L) {
                handler.onWebSocketClosed(wsConnId);
            }
            activeSockets.remove(socket);
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    private void runWebSocketLoop(long connId, InputStream in, OutputStream out) throws IOException {
        final Object writeLock = new Object();
        ReplySender sender = text -> {
            if (text == null) {
                return;
            }
            byte[] frame = encodeServerFrame(0x1, text.getBytes(StandardCharsets.UTF_8));
            synchronized (writeLock) {
                try {
                    out.write(frame);
                    out.flush();
                } catch (IOException ignored) {
                }
            }
        };

        ByteArrayOutputStream fragmented = null;
        while (running.get()) {
            int b0 = in.read();
            if (b0 < 0) {
                break;
            }
            int b1 = in.read();
            if (b1 < 0) {
                break;
            }
            boolean fin = (b0 & 0x80) != 0;
            int opcode = b0 & 0x0F;
            boolean masked = (b1 & 0x80) != 0;
            long payloadLen = b1 & 0x7F;
            if (payloadLen == 126) {
                int hi = readByteOrEof(in);
                int lo = readByteOrEof(in);
                payloadLen = ((hi & 0xFF) << 8) | (lo & 0xFF);
            } else if (payloadLen == 127) {
                payloadLen = 0L;
                for (int i = 0; i < 8; i++) {
                    payloadLen = (payloadLen << 8) | (readByteOrEof(in) & 0xFF);
                }
            }
            if (payloadLen < 0 || payloadLen > MAX_WS_PAYLOAD_BYTES) {
                writeControlFrame(out, writeLock, 0x8, new byte[]{0x03, (byte) 0xF1});
                break;
            }
            byte[] maskKey = null;
            if (masked) {
                maskKey = readExact(in, 4);
            }
            byte[] payload = readExact(in, (int) payloadLen);
            if (maskKey != null) {
                unmaskInPlace(payload, maskKey);
            }

            if (opcode == 0x8) { // Close
                writeControlFrame(out, writeLock, 0x8, new byte[0]);
                break;
            }
            if (opcode == 0x9) { // Ping -> Pong
                writeControlFrame(out, writeLock, 0xA, payload);
                continue;
            }
            if (opcode == 0xA) { // Pong
                continue;
            }
            if (opcode == 0x1) { // Text
                if (fin) {
                    String text = new String(payload, StandardCharsets.UTF_8);
                    handler.onWebSocketMessage(connId, text, sender);
                } else {
                    fragmented = new ByteArrayOutputStream();
                    fragmented.write(payload);
                }
            } else if (opcode == 0x0 && fragmented != null) { // Continuation
                if (fragmented.size() + payload.length > MAX_WS_PAYLOAD_BYTES) {
                    writeControlFrame(out, writeLock, 0x8, new byte[]{0x03, (byte) 0xF1});
                    break;
                }
                fragmented.write(payload);
                if (fin) {
                    String text = new String(fragmented.toByteArray(), StandardCharsets.UTF_8);
                    fragmented = null;
                    handler.onWebSocketMessage(connId, text, sender);
                }
            }
        }
    }

    private static void writeControlFrame(OutputStream out, Object lock, int opcode, byte[] payload) {
        byte[] frame = encodeServerFrame(opcode, payload);
        synchronized (lock) {
            try {
                out.write(frame);
                out.flush();
            } catch (IOException ignored) {
            }
        }
    }

    private static String readHttpHeaders(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int matchState = 0;
        while (buf.size() < MAX_HTTP_HEADER_BYTES) {
            int ch = in.read();
            if (ch < 0) {
                return null;
            }
            buf.write(ch);
            if ((matchState == 0 && ch == '\r')
                || (matchState == 1 && ch == '\n')
                || (matchState == 2 && ch == '\r')
                || (matchState == 3 && ch == '\n')) {
                matchState++;
                if (matchState == 4) {
                    byte[] raw = buf.toByteArray();
                    return new String(raw, 0, raw.length - 4, StandardCharsets.ISO_8859_1);
                }
            } else {
                matchState = (ch == '\r') ? 1 : 0;
            }
        }
        throw new IOException("HTTP header block too large");
    }

    private static void writeHttpResponse(OutputStream out, String status, String contentType, String body)
        throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        String headers = "HTTP/1.1 " + status + "\r\n"
            + "Content-Type: " + contentType + "; charset=utf-8\r\n"
            + "Content-Length: " + bytes.length + "\r\n"
            + "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        out.write(bytes);
        out.flush();
    }

    private static int readByteOrEof(InputStream in) throws IOException {
        int b = in.read();
        if (b < 0) {
            throw new EOFException("Unexpected EOF in WebSocket frame");
        }
        return b;
    }

    private static byte[] readExact(InputStream in, int length) throws IOException {
        byte[] buf = new byte[length];
        int offset = 0;
        while (offset < length) {
            int read = in.read(buf, offset, length - offset);
            if (read < 0) {
                throw new EOFException("Unexpected EOF reading WebSocket payload");
            }
            offset += read;
        }
        return buf;
    }

    static String[] parseRequestLine(String line) {
        if (line == null || line.trim().isEmpty()) {
            return null;
        }
        String[] parts = line.trim().split("\\s+");
        if (parts.length < 2) {
            return null;
        }
        return parts;
    }

    static String extractPath(String target) {
        if (target == null) {
            return "";
        }
        int q = target.indexOf('?');
        return q >= 0 ? target.substring(0, q) : target;
    }

    static String extractQuery(String target) {
        if (target == null) {
            return "";
        }
        int q = target.indexOf('?');
        return q >= 0 ? target.substring(q + 1) : "";
    }

    static String extractQueryParam(String query, String key) {
        if (query == null || query.isEmpty() || key == null || key.isEmpty()) {
            return "";
        }
        String[] pairs = query.split("&");
        for (String pair : pairs) {
            int eq = pair.indexOf('=');
            if (eq <= 0) {
                continue;
            }
            String k = urlDecode(pair.substring(0, eq));
            if (key.equals(k)) {
                return urlDecode(pair.substring(eq + 1));
            }
        }
        return "";
    }

    private static String urlDecode(String raw) {
        try {
            return URLDecoder.decode(raw, StandardCharsets.UTF_8.name());
        } catch (Exception ignored) {
            return raw;
        }
    }

    private boolean verifyBearerAuth(String authHeader) {
        if (authHeader == null) {
            return false;
        }
        String trimmed = authHeader.trim();
        if (trimmed.length() <= 7 || !trimmed.regionMatches(true, 0, "Bearer ", 0, 7)) {
            return false;
        }
        String provided = trimmed.substring(7).trim();
        return tokensEqualConstantTime(expectedToken, provided);
    }

    private static int parseContentLength(String raw) {
        if (raw == null || raw.trim().isEmpty()) {
            return 0;
        }
        try {
            return Integer.parseInt(raw.trim());
        } catch (NumberFormatException ignored) {
            return -1;
        }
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

    static String computeWebSocketAccept(String key) {
        try {
            MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
            byte[] digest = sha1.digest((key.trim() + WS_GUID).getBytes(StandardCharsets.US_ASCII));
            return Base64.getEncoder().encodeToString(digest);
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-1 unavailable", impossible);
        }
    }

    static byte[] encodeServerFrame(int opcode, byte[] payload) {
        int len = payload.length;
        int headerLen = len <= 125 ? 2 : (len <= 65535 ? 4 : 10);
        byte[] frame = new byte[headerLen + len];
        frame[0] = (byte) (0x80 | (opcode & 0x0F));
        if (len <= 125) {
            frame[1] = (byte) len;
        } else if (len <= 65535) {
            frame[1] = 126;
            frame[2] = (byte) ((len >> 8) & 0xFF);
            frame[3] = (byte) (len & 0xFF);
        } else {
            frame[1] = 127;
            long l = len;
            for (int i = 0; i < 8; i++) {
                frame[9 - i] = (byte) (l & 0xFF);
                l >>>= 8;
            }
        }
        System.arraycopy(payload, 0, frame, headerLen, len);
        return frame;
    }

    static void unmaskInPlace(byte[] payload, byte[] maskKey) {
        for (int i = 0; i < payload.length; i++) {
            payload[i] = (byte) (payload[i] ^ maskKey[i & 3]);
        }
    }
}
