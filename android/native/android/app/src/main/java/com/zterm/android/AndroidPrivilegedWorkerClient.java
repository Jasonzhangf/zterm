package com.zterm.android;

import android.system.Os;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Loopback RPC client managing connection, tier state, and screen-off privacy
 * state for {@link AndroidShellWorkerMain} (UID 2000 Shizuku/ADB or UID 0 Root).
 *
 * Never logs worker auth tokens to logcat.
 */
final class AndroidPrivilegedWorkerClient {
    static final int DEFAULT_PORT = AndroidShellWorkerMain.DEFAULT_PORT;
    static final String CREDENTIALS_FILE_NAME = "privileged-worker.json";
    private static final int CONNECT_TIMEOUT_MS = 1_500;
    private static final int READ_TIMEOUT_MS = 4_000;

    private final Runnable statusChangedCallback;
    private final Object lock = new Object();

    private File configDir = null;
    private boolean connected = false;
    private int port = DEFAULT_PORT;
    private String token = "";
    private String activeTier = "standard";
    private int workerUid = -1;
    private boolean privacyActive = false;
    private String activationToken = UUID.randomUUID().toString().replace("-", "");

    AndroidPrivilegedWorkerClient(Runnable statusChangedCallback) {
        this.statusChangedCallback = statusChangedCallback;
    }

    void setConfigDir(File ztermDir) {
        synchronized (lock) {
            this.configDir = ztermDir;
        }
    }

    static void saveCredentials(File ztermDir, int port, String token) {
        if (ztermDir == null || token == null || token.trim().isEmpty()) {
            return;
        }
        try {
            if (!ztermDir.exists() && !ztermDir.mkdirs()) {
                return;
            }
            JSONObject obj = new JSONObject();
            obj.put("port", (port >= 1 && port <= 65535) ? port : DEFAULT_PORT);
            obj.put("token", token.trim());
            File target = new File(ztermDir, CREDENTIALS_FILE_NAME);
            File tmp = new File(ztermDir, CREDENTIALS_FILE_NAME + ".tmp-" + UUID.randomUUID());
            byte[] payload = (obj.toString() + "\n").getBytes(StandardCharsets.UTF_8);
            boolean renamed = false;
            try {
                try (FileOutputStream out = new FileOutputStream(tmp, false)) {
                    out.write(payload);
                    out.getFD().sync();
                }
                applyOwnerOnlyPermissions(tmp);
                if (!tmp.renameTo(target)) {
                    if (target.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        target.delete();
                    }
                    renamed = tmp.renameTo(target);
                } else {
                    renamed = true;
                }
                if (renamed) {
                    applyOwnerOnlyPermissions(target);
                }
            } finally {
                if (!renamed && tmp.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmp.delete();
                }
            }
        } catch (Throwable ignored) {
        }
    }

    static void clearSavedCredentials(File ztermDir) {
        if (ztermDir == null) {
            return;
        }
        try {
            File target = new File(ztermDir, CREDENTIALS_FILE_NAME);
            if (target.exists()) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
            }
        } catch (Throwable ignored) {
        }
    }

    boolean tryReconnectSaved(File ztermDir) {
        if (ztermDir == null || isConnected()) {
            return isConnected();
        }
        File target = new File(ztermDir, CREDENTIALS_FILE_NAME);
        if (!target.exists() || !target.isFile()) {
            return false;
        }
        try {
            StringBuilder sb = new StringBuilder();
            try (FileInputStream in = new FileInputStream(target);
                 InputStreamReader reader = new InputStreamReader(in, StandardCharsets.UTF_8)) {
                char[] buf = new char[512];
                int n;
                while ((n = reader.read(buf)) != -1) {
                    sb.append(buf, 0, n);
                }
            }
            JSONObject obj = new JSONObject(sb.toString().trim());
            int savedPort = obj.optInt("port", DEFAULT_PORT);
            String savedToken = obj.optString("token", "").trim();
            if (savedToken.isEmpty()) {
                return false;
            }
            JSONObject resp = connect(savedPort, savedToken);
            return resp.optBoolean("ok", false);
        } catch (Throwable ignored) {
            return false;
        }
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

    static String buildActivationCommand(int port, String token) {
        int safePort = (port >= 1 && port <= 65535) ? port : DEFAULT_PORT;
        String safeToken = (token == null || token.trim().isEmpty()) ? "SET_TOKEN" : token.trim();
        return "CLASSPATH=$(pm path com.zterm.android | cut -d: -f2) "
            + "app_process /system/bin com.zterm.android.AndroidShellWorkerMain "
            + "--port " + safePort + " --token " + safeToken;
    }

    JSONObject getActivationInfoJson() throws JSONException {
        synchronized (lock) {
            JSONObject obj = new JSONObject();
            obj.put("port", port);
            obj.put("token", activationToken);
            obj.put("command", buildActivationCommand(port, activationToken));
            return obj;
        }
    }

    JSONObject connect(int targetPort, String targetToken) throws JSONException {
        int safePort = (targetPort >= 1 && targetPort <= 65535) ? targetPort : DEFAULT_PORT;
        String safeToken = targetToken == null ? "" : targetToken.trim();
        if (safeToken.isEmpty()) {
            return new JSONObject().put("ok", false).put("error", "token_required");
        }
        JSONObject pingResp = sendRpc(safePort, safeToken, new JSONObject().put("cmd", "ping"));
        if (!pingResp.optBoolean("ok", false)) {
            return pingResp;
        }
        File dirToSave;
        synchronized (lock) {
            this.connected = true;
            this.port = safePort;
            this.token = safeToken;
            this.workerUid = pingResp.optInt("uid", -1);
            this.activeTier = pingResp.optString("tier", "shizuku-adb");
            this.privacyActive = pingResp.optBoolean("privacyActive", false);
            dirToSave = this.configDir;
        }
        saveCredentials(dirToSave, safePort, safeToken);
        notifyStatusChanged();
        return pingResp;
    }

    void disconnect(boolean shutdownRemote) {
        int targetPort;
        String targetToken;
        File dirToClear;
        synchronized (lock) {
            targetPort = this.port;
            targetToken = this.token;
            dirToClear = this.configDir;
            this.connected = false;
            this.token = "";
            this.workerUid = -1;
            this.activeTier = "standard";
            this.privacyActive = false;
        }
        if (shutdownRemote) {
            clearSavedCredentials(dirToClear);
        }
        if (shutdownRemote && targetPort > 0 && !targetToken.isEmpty()) {
            try {
                sendRpc(targetPort, targetToken, new JSONObject().put("cmd", "shutdown"));
            } catch (Throwable ignored) {
            }
        }
        notifyStatusChanged();
    }

    boolean isConnected() {
        synchronized (lock) {
            return connected;
        }
    }

    String getActiveTier() {
        synchronized (lock) {
            return connected ? activeTier : "standard";
        }
    }

    boolean isPrivacyScreenOffSupported() {
        return isConnected();
    }

    boolean isPrivacyScreenOffActive() {
        synchronized (lock) {
            return connected && privacyActive;
        }
    }

    JSONObject injectInput(JSONObject inputPayload) throws JSONException {
        JSONObject req = new JSONObject(inputPayload.toString());
        req.put("cmd", "inject_input");
        return sendAuthenticated(req);
    }

    JSONObject setDisplayPower(boolean screenOff) throws JSONException {
        JSONObject resp = sendAuthenticated(new JSONObject()
            .put("cmd", "set_display_power")
            .put("screenOff", screenOff));
        if (resp.optBoolean("ok", false)) {
            synchronized (lock) {
                this.privacyActive = resp.optBoolean("privacyActive", screenOff);
            }
            notifyStatusChanged();
        }
        return resp;
    }

    JSONObject captureFrame() throws JSONException {
        return sendAuthenticated(new JSONObject().put("cmd", "capture_frame"));
    }

    JSONObject dumpUiTree(int maxDepth, int maxNodes) throws JSONException {
        return sendAuthenticated(new JSONObject()
            .put("cmd", "dump_ui_tree")
            .put("maxDepth", maxDepth)
            .put("maxNodes", maxNodes));
    }

    JSONObject unlockScreen(JSONObject payload) throws JSONException {
        JSONObject req = new JSONObject(payload.toString());
        req.put("cmd", "unlock_screen");
        return sendAuthenticated(req);
    }

    int getPort() {
        synchronized (lock) {
            return port;
        }
    }

    private JSONObject sendAuthenticated(JSONObject req) throws JSONException {
        int targetPort;
        String targetToken;
        synchronized (lock) {
            if (!connected || targetTokenEmpty(token)) {
                return new JSONObject().put("ok", false).put("error", "privileged_worker_not_connected");
            }
            targetPort = this.port;
            targetToken = this.token;
        }
        JSONObject resp = sendRpc(targetPort, targetToken, req);
        if ("worker_unreachable".equals(resp.optString("error", ""))) {
            disconnect(false);
        }
        return resp;
    }

    private static boolean targetTokenEmpty(String t) {
        return t == null || t.isEmpty();
    }

    private static JSONObject sendRpc(int targetPort, String targetToken, JSONObject req) throws JSONException {
        req.put("token", targetToken);
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress("127.0.0.1", targetPort), CONNECT_TIMEOUT_MS);
            socket.setSoTimeout(READ_TIMEOUT_MS);
            PrintWriter writer = new PrintWriter(
                new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8), true
            );
            BufferedReader reader = new BufferedReader(
                new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8)
            );
            writer.println(req.toString());
            String line = reader.readLine();
            if (line == null || line.trim().isEmpty()) {
                return new JSONObject().put("ok", false).put("error", "worker_empty_response");
            }
            return new JSONObject(line);
        } catch (IOException error) {
            return new JSONObject().put("ok", false).put("error", "worker_unreachable");
        }
    }

    private void notifyStatusChanged() {
        if (statusChangedCallback != null) {
            statusChangedCallback.run();
        }
    }
}
