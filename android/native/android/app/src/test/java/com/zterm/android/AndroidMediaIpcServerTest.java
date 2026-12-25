package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public final class AndroidMediaIpcServerTest {

    @Test
    public void helperFunctionsFollowRfc6455AndConstantTimeAuth() {
        // RFC 6455 Section 1.3 test vector.
        assertEquals(
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
            AndroidMediaIpcServer.computeWebSocketAccept("dGhlIHNhbXBsZSBub25jZQ==")
        );
        assertEquals("abc%20def".replace("%20", " "), AndroidMediaIpcServer.extractQueryParam("a=1&token=abc%20def&z=9", "token"));
        assertTrue(AndroidMediaIpcServer.tokensEqualConstantTime("tok-123", "tok-123"));
        assertFalse(AndroidMediaIpcServer.tokensEqualConstantTime("tok-123", "tok-124"));
        assertFalse(AndroidMediaIpcServer.tokensEqualConstantTime("", ""));
        assertFalse(AndroidMediaIpcServer.tokensEqualConstantTime("tok-123", null));
    }

    @Test
    public void loopbackHttpAndWebSocketEnforceTokenAndRoundTripMessages() throws Exception {
        String token = "test-ipc-token-012345";
        CountDownLatch closedLatch = new CountDownLatch(1);
        AtomicBoolean sawClosed = new AtomicBoolean(false);
        AtomicReference<String> receivedMsg = new AtomicReference<>("");

        AndroidMediaIpcServer server = new AndroidMediaIpcServer(token, new AndroidMediaIpcServer.Handler() {
            @Override
            public JSONObject buildStatusJson() {
                try {
                    return new JSONObject().put("ok", true).put("service", "test-media");
                } catch (org.json.JSONException e) {
                    throw new RuntimeException(e);
                }
            }

            @Override
            public JSONObject buildTargetsJson() {
                try {
                    return new JSONObject().put(
                        "windows",
                        new JSONArray().put(new JSONObject().put("windowId", "display:0").put("videoTargetKind", "android-display"))
                    );
                } catch (org.json.JSONException e) {
                    throw new RuntimeException(e);
                }
            }

            @Override
            public void onWebSocketMessage(long connId, String text, AndroidMediaIpcServer.ReplySender replySender) {
                receivedMsg.set(text);
                try {
                    JSONObject req = new JSONObject(text);
                    replySender.send(new JSONObject()
                        .put("type", "remote-cu-status-response")
                        .put("requestId", req.optString("requestId", ""))
                        .put("ok", true)
                        .toString());
                } catch (org.json.JSONException e) {
                    throw new RuntimeException(e);
                }
            }

            @Override
            public void onWebSocketClosed(long connId) {
                sawClosed.set(true);
                closedLatch.countDown();
            }
        });

        int port = server.start(0);
        try {
            // GET /api/status
            HttpURLConnection statusConn = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/api/status").openConnection();
            assertEquals(200, statusConn.getResponseCode());
            JSONObject statusJson = new JSONObject(readAll(statusConn.getInputStream()));
            assertTrue(statusJson.getBoolean("ok"));
            assertEquals("test-media", statusJson.getString("service"));

            // GET /api/targets
            HttpURLConnection targetsConn = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/api/targets").openConnection();
            assertEquals(200, targetsConn.getResponseCode());
            JSONObject targetsJson = new JSONObject(readAll(targetsConn.getInputStream()));
            assertEquals("android-display", targetsJson.getJSONArray("windows").getJSONObject(0).getString("videoTargetKind"));

            // GET /unknown -> 404
            HttpURLConnection notFoundConn = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/unknown").openConnection();
            assertEquals(404, notFoundConn.getResponseCode());

            // GET /api/unlock/status without Bearer token -> 401
            HttpURLConnection unlockUnauth = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/api/unlock/status").openConnection();
            assertEquals(401, unlockUnauth.getResponseCode());

            // GET /api/unlock/status with valid Bearer token -> 200
            HttpURLConnection unlockAuth = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/api/unlock/status").openConnection();
            unlockAuth.setRequestProperty("Authorization", "Bearer " + token);
            assertEquals(200, unlockAuth.getResponseCode());

            // POST /api/unlock without Bearer token -> 401
            HttpURLConnection postUnauth = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/api/unlock").openConnection();
            postUnauth.setRequestMethod("POST");
            assertEquals(401, postUnauth.getResponseCode());

            // POST /api/unlock with valid Bearer token -> 200
            HttpURLConnection postAuth = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/api/unlock").openConnection();
            postAuth.setRequestMethod("POST");
            postAuth.setDoOutput(true);
            postAuth.setRequestProperty("Authorization", "Bearer " + token);
            postAuth.setRequestProperty("Content-Type", "application/json");
            byte[] postBody = "{\"unlockMethod\":\"pin\"}".getBytes(StandardCharsets.UTF_8);
            postAuth.setFixedLengthStreamingMode(postBody.length);
            postAuth.getOutputStream().write(postBody);
            assertEquals(200, postAuth.getResponseCode());

            // WS /ws without token -> 401
            assertTrue(rawUpgradeRequest(port, "/ws", "dGhlIHNhbXBsZSBub25jZQ==").startsWith("HTTP/1.1 401"));
            // WS /ws with wrong token -> 401
            assertTrue(rawUpgradeRequest(port, "/ws?token=wrong", "dGhlIHNhbXBsZSBub25jZQ==").startsWith("HTTP/1.1 401"));

            // WS /ws with valid token -> 101 + masked text frame round-trip + close callback
            try (Socket ws = new Socket("127.0.0.1", port)) {
                ws.setSoTimeout(3_000);
                OutputStream out = ws.getOutputStream();
                InputStream in = ws.getInputStream();
                String handshake = "GET /ws?token=" + token + " HTTP/1.1\r\n"
                    + "Host: 127.0.0.1:" + port + "\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
                    + "Sec-WebSocket-Version: 13\r\n\r\n";
                out.write(handshake.getBytes(StandardCharsets.US_ASCII));
                out.flush();

                String responseHeaders = readHeaders(in);
                assertTrue(responseHeaders.startsWith("HTTP/1.1 101"));
                assertTrue(responseHeaders.contains("s3pPLMBiTxaQ9kYGzzhZRbK+xOo="));

                String payloadText = "{\"type\":\"remote-cu-status-request\",\"requestId\":\"r-42\"}";
                out.write(encodeMaskedClientTextFrame(payloadText));
                out.flush();

                String replyText = readUnmaskedServerTextFrame(in);
                JSONObject replyJson = new JSONObject(replyText);
                assertEquals("remote-cu-status-response", replyJson.getString("type"));
                assertEquals("r-42", replyJson.getString("requestId"));
                assertTrue(replyJson.getBoolean("ok"));
                assertEquals(payloadText, receivedMsg.get());

                // Close frame
                out.write(new byte[]{(byte) 0x88, (byte) 0x80, 1, 2, 3, 4});
                out.flush();
            }

            assertTrue("Expected onWebSocketClosed callback", closedLatch.await(3, TimeUnit.SECONDS));
            assertTrue(sawClosed.get());
        } finally {
            server.stop();
            assertFalse(server.isRunning());
        }
    }

    private static byte[] encodeMaskedClientTextFrame(String text) {
        byte[] payload = text.getBytes(StandardCharsets.UTF_8);
        byte[] mask = new byte[]{0x12, 0x34, 0x56, 0x78};
        byte[] frame = new byte[2 + 4 + payload.length];
        frame[0] = (byte) 0x81;
        frame[1] = (byte) (0x80 | payload.length);
        System.arraycopy(mask, 0, frame, 2, 4);
        for (int i = 0; i < payload.length; i++) {
            frame[6 + i] = (byte) (payload[i] ^ mask[i & 3]);
        }
        return frame;
    }

    private static String readUnmaskedServerTextFrame(InputStream in) throws Exception {
        int b0 = in.read();
        int b1 = in.read();
        assertEquals(0x81, b0);
        int len = b1 & 0x7F;
        if (len == 126) {
            len = ((in.read() & 0xFF) << 8) | (in.read() & 0xFF);
        }
        byte[] buf = new byte[len];
        int off = 0;
        while (off < len) {
            int n = in.read(buf, off, len - off);
            if (n < 0) {
                throw new IllegalStateException("Unexpected EOF");
            }
            off += n;
        }
        return new String(buf, StandardCharsets.UTF_8);
    }

    private static String rawUpgradeRequest(int port, String path, String wsKey) throws Exception {
        try (Socket sock = new Socket("127.0.0.1", port)) {
            sock.setSoTimeout(3_000);
            OutputStream out = sock.getOutputStream();
            String req = "GET " + path + " HTTP/1.1\r\n"
                + "Host: 127.0.0.1:" + port + "\r\n"
                + "Upgrade: websocket\r\n"
                + "Connection: Upgrade\r\n"
                + "Sec-WebSocket-Key: " + wsKey + "\r\n"
                + "Sec-WebSocket-Version: 13\r\n\r\n";
            out.write(req.getBytes(StandardCharsets.US_ASCII));
            out.flush();
            return readHeaders(sock.getInputStream());
        }
    }

    private static String readHeaders(InputStream in) throws Exception {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int state = 0;
        while (buf.size() < 8192) {
            int ch = in.read();
            if (ch < 0) {
                break;
            }
            buf.write(ch);
            if ((state == 0 && ch == '\r') || (state == 1 && ch == '\n') || (state == 2 && ch == '\r') || (state == 3 && ch == '\n')) {
                state++;
                if (state == 4) {
                    break;
                }
            } else {
                state = ch == '\r' ? 1 : 0;
            }
        }
        return buf.toString(StandardCharsets.ISO_8859_1.name());
    }

    private static String readAll(InputStream in) throws Exception {
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line);
            }
        }
        return sb.toString();
    }
}
