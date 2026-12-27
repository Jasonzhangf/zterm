package com.zterm.android;

import android.app.KeyguardManager;
import android.content.Context;
import android.graphics.Point;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;
import android.os.UserManager;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.view.Display;
import android.view.WindowManager;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.function.LongSupplier;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Android remote unlock state machine, durable circuit breaker, and opt-in
 * hardware-backed {@code AndroidKeyStore} AES-GCM credential vault.
 *
 * Redlines:
 * - Default zero persistence (only persists when caller passes {@code remember: true}).
 * - Never logs PIN, password, or patternPath.
 * - Real {@link KeyguardManager#isKeyguardLocked()} readback is the sole truth of unlock success.
 * - Durable 3-fail circuit breaker (configurable 1..5) reset only on physical unlock.
 */
final class AndroidUnlockManager {
    static final int DEFAULT_MAX_ATTEMPTS = 3;
    static final int MIN_MAX_ATTEMPTS = 1;
    static final int MAX_MAX_ATTEMPTS = 5;
    static final long DEFAULT_COOLDOWN_MS = 15_000L;
    static final long UNLOCK_READBACK_TIMEOUT_MS = 2_500L;
    static final int MAX_UNLOCK_READBACK_POLLS = 25;
    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String KEYSTORE_ALIAS = "zterm_android_host_unlock_v1";
    private static final String STATE_FILE_NAME = "unlock-state.json";
    private static final String CRED_FILE_NAME = "unlock-cred.enc";
    private static final int GCM_IV_LEN = 12;
    private static final int GCM_TAG_BITS = 128;

    interface SystemProbe {
        boolean isKeyguardLocked();
        boolean isUserUnlocked();
        boolean isInteractive();
        int[] getDisplaySize();
    }

    interface UnlockExecutor {
        JSONObject execute(JSONObject request) throws JSONException;
        boolean hasPrivilegedWorker();
        default boolean hasAccessibilityUnlock() {
            return false;
        }
    }

    private final File storageDir;
    private final LongSupplier monoClockMs;
    private final SystemProbe probe;
    private final Runnable statusChangedCallback;
    private final long readbackPollSleepMs;
    private final Object lock = new Object();

    private int consecutiveFailures = 0;
    private int maxAttemptsBeforeCircuitBreak = DEFAULT_MAX_ATTEMPTS;
    private long cooldownUntilMonoMs = 0L;
    private boolean circuitBroken = false;
    private boolean wasLocked = false;

    AndroidUnlockManager(File storageDir, Context context, Runnable statusChangedCallback) {
        this(storageDir, SystemClock::elapsedRealtime, createAndroidProbe(context), statusChangedCallback);
    }

    AndroidUnlockManager(
        File storageDir,
        LongSupplier monoClockMs,
        SystemProbe probe,
        Runnable statusChangedCallback
    ) {
        this(storageDir, monoClockMs, probe, statusChangedCallback, 100L);
    }

    AndroidUnlockManager(
        File storageDir,
        LongSupplier monoClockMs,
        SystemProbe probe,
        Runnable statusChangedCallback,
        long readbackPollSleepMs
    ) {
        this.storageDir = storageDir;
        this.monoClockMs = monoClockMs != null ? monoClockMs : SystemClock::elapsedRealtime;
        this.probe = probe;
        this.statusChangedCallback = statusChangedCallback;
        this.readbackPollSleepMs = Math.max(0L, readbackPollSleepMs);
        loadPersistedState();
    }

    static String resolveLockState(boolean keyguardLocked, boolean userUnlocked, boolean interactive) {
        return AndroidHostUnlockPolicy.resolveLockState(keyguardLocked, userUnlocked, interactive);
    }

    static int clampMaxAttempts(int value) {
        return Math.max(MIN_MAX_ATTEMPTS, Math.min(MAX_MAX_ATTEMPTS, value));
    }

    JSONObject getStatusJson(boolean privilegedWorkerAvailable) throws JSONException {
        return getStatusJson(privilegedWorkerAvailable, false);
    }

    JSONObject getStatusJson(boolean privilegedWorkerAvailable, boolean accessibilityAvailable) throws JSONException {
        syncPhysicalUnlockObservation();
        long nowMono = monoClockMs.getAsLong();
        boolean locked = probe.isKeyguardLocked();
        boolean userUnlocked = probe.isUserUnlocked();
        boolean interactive = probe.isInteractive();
        String lockState = resolveLockState(locked, userUnlocked, interactive);
        boolean canUnlock = privilegedWorkerAvailable || accessibilityAvailable;
        JSONArray methods = new JSONArray();
        if (canUnlock) {
            methods.put("pin");
            methods.put("password");
            methods.put("pattern");
            methods.put("swipe");
        }
        synchronized (lock) {
            JSONObject obj = new JSONObject();
            obj.put("supported", canUnlock);
            obj.put("unlockSupported", canUnlock);
            obj.put("locked", locked);
            obj.put("lockState", lockState);
            obj.put("unlockMethodsSupported", methods);
            obj.put("hasSavedCredential", hasSavedCredentialFile());
            obj.put("consecutiveFailures", consecutiveFailures);
            obj.put("maxAttemptsBeforeCircuitBreak", maxAttemptsBeforeCircuitBreak);
            obj.put("cooldownUntilMs", cooldownUntilMonoMs > nowMono ? cooldownUntilMonoMs : 0L);
            obj.put("circuitBroken", circuitBroken);
            return obj;
        }
    }

    JSONObject configurePolicy(Integer maxAttempts, boolean clearSaved, boolean privilegedWorkerAvailable)
        throws JSONException {
        return configurePolicy(maxAttempts, clearSaved, privilegedWorkerAvailable, false);
    }

    JSONObject configurePolicy(
        Integer maxAttempts,
        boolean clearSaved,
        boolean privilegedWorkerAvailable,
        boolean accessibilityAvailable
    ) throws JSONException {
        synchronized (lock) {
            if (maxAttempts != null) {
                this.maxAttemptsBeforeCircuitBreak = clampMaxAttempts(maxAttempts);
                if (this.consecutiveFailures >= this.maxAttemptsBeforeCircuitBreak) {
                    this.circuitBroken = true;
                }
            }
            if (clearSaved) {
                clearSavedCredentialInternal();
            }
            persistStateLocked();
        }
        notifyStatusChanged();
        return getStatusJson(privilegedWorkerAvailable, accessibilityAvailable);
    }

    JSONObject attemptUnlock(JSONObject request, UnlockExecutor executor) throws JSONException {
        boolean requestNull = request == null;
        boolean clearSaved = !requestNull && request.optBoolean("clearSaved", false);
        boolean privileged = !requestNull && executor.hasPrivilegedWorker();
        boolean a11yAvailable = !requestNull && executor.hasAccessibilityUnlock();
        boolean canUnlock = privileged || a11yAvailable;
        boolean wakeOnly = !requestNull && request.optBoolean("wakeScreenOnly", false);
        if (!requestNull && !clearSaved) {
            syncPhysicalUnlockObservation();
        }
        boolean broken;
        synchronized (lock) {
            broken = circuitBroken;
        }
        String method = requestNull ? "pin" : request.optString("unlockMethod", request.optString("method", "pin")).trim().toLowerCase();
        String secret = requestNull ? "" : request.optString("password", request.optString("secret", ""));
        JSONArray patternPath = requestNull ? null : request.optJSONArray("patternPath");
        boolean remember = !requestNull && request.optBoolean("remember", false);
        boolean isSwipe = "swipe".equals(method);
        boolean hasInlineSecret = !secret.isEmpty() || (patternPath != null && patternPath.length() > 0);
        boolean isBfu = !requestNull && !clearSaved && !wakeOnly && !broken && canUnlock && !probe.isUserUnlocked();
        JSONObject saved = (!requestNull && !clearSaved && !wakeOnly && !broken && canUnlock && !isSwipe && !hasInlineSecret && !isBfu)
            ? loadDecryptedCredential()
            : null;
        AndroidHostUnlockPolicy.UnlockAdmissionAction admission = AndroidHostUnlockPolicy.decideUnlockAdmission(
            requestNull, clearSaved, wakeOnly, broken, canUnlock, isSwipe, hasInlineSecret, isBfu, saved != null
        );
        switch (admission) {
            case INVALID_REQUEST:
                return new JSONObject().put("ok", false).put("error", "invalid_request");
            case CLEAR_SAVED:
                clearSavedCredentialInternal();
                notifyStatusChanged();
                JSONObject clearedStatus = getStatusJson(privileged, a11yAvailable);
                clearedStatus.put("ok", true).put("cleared", true);
                return clearedStatus;
            case WAKE_BLOCKED:
                return failWithStatus("keyguard_blocked", false);
            case WAKE_ONLY:
                JSONObject wakeResp = executor.execute(new JSONObject().put("wakeOnly", true));
                JSONObject wakeStatus = getStatusJson(privileged, a11yAvailable);
                wakeStatus.put("ok", wakeResp.optBoolean("ok", false));
                wakeStatus.put("unlocked", !probe.isKeyguardLocked());
                wakeStatus.put("message", wakeResp.optBoolean("ok", false) ? "" : "wake_failed");
                return wakeStatus;
            case CIRCUIT_BROKEN:
                return failWithStatus("circuit_broken", canUnlock);
            case KEYGUARD_BLOCKED:
                return failWithStatus("keyguard_blocked", false);
            case LOCKED_BFU_NO_CE_CREDENTIALS:
                return failWithStatus("locked_bfu_no_ce_credentials", true);
            case MISSING_CREDENTIALS:
                return failWithStatus("missing_credentials", true);
            case EXECUTE_SAVED:
                method = saved.optString("method", method);
                secret = saved.optString("secret", "");
                patternPath = saved.optJSONArray("patternPath");
                break;
            case EXECUTE_INLINE:
                break;
        }
        boolean usedSaved = admission == AndroidHostUnlockPolicy.UnlockAdmissionAction.EXECUTE_SAVED;

        int[] size = probe.getDisplaySize();
        JSONObject rpcPayload = new JSONObject()
            .put("method", method)
            .put("displayWidth", size[0])
            .put("displayHeight", size[1]);
        if (!secret.isEmpty()) {
            rpcPayload.put("secret", secret);
        }
        if (patternPath != null) {
            rpcPayload.put("patternPath", patternPath);
        }

        executor.execute(rpcPayload);

        boolean unlocked = waitForKeyguardUnlock();
        if (unlocked) {
            synchronized (lock) {
                consecutiveFailures = 0;
                circuitBroken = false;
                cooldownUntilMonoMs = 0L;
                wasLocked = false;
                persistStateLocked();
            }
            if (remember && !usedSaved && !"swipe".equals(method)) {
                saveEncryptedCredential(method, secret, patternPath);
            }
            notifyStatusChanged();
            JSONObject status = getStatusJson(privileged, a11yAvailable);
            status.put("ok", true);
            status.put("unlocked", true);
            status.put("message", "");
            return status;
        }

        // Failure: increment durable failure budget and trip circuit breaker if threshold reached.
        synchronized (lock) {
            consecutiveFailures += 1;
            wasLocked = true;
            if (AndroidHostUnlockPolicy.decideFailureOutcome(consecutiveFailures, maxAttemptsBeforeCircuitBreak)
                == AndroidHostUnlockPolicy.UnlockFailureOutcome.TRIP_CIRCUIT_BREAKER) {
                circuitBroken = true;
                cooldownUntilMonoMs = 0L;
            } else {
                cooldownUntilMonoMs = monoClockMs.getAsLong() + DEFAULT_COOLDOWN_MS;
            }
            persistStateLocked();
        }
        notifyStatusChanged();
        return failWithStatus(isCircuitBroken() ? "circuit_broken" : "unlock_failed", canUnlock);
    }

    boolean isCircuitBroken() {
        synchronized (lock) {
            return circuitBroken;
        }
    }

    int getConsecutiveFailures() {
        synchronized (lock) {
            return consecutiveFailures;
        }
    }

    int getMaxAttempts() {
        synchronized (lock) {
            return maxAttemptsBeforeCircuitBreak;
        }
    }

    boolean hasSavedCredentialFile() {
        File cred = new File(storageDir, CRED_FILE_NAME);
        return cred.exists() && cred.isFile() && cred.length() > GCM_IV_LEN;
    }

    private void syncPhysicalUnlockObservation() {
        boolean locked = probe.isKeyguardLocked();
        boolean changed = false;
        synchronized (lock) {
            if (locked) {
                wasLocked = true;
            } else if (wasLocked || circuitBroken || consecutiveFailures > 0) {
                // Physical unlock observed -> clear circuit breaker and failure counter.
                wasLocked = false;
                consecutiveFailures = 0;
                circuitBroken = false;
                cooldownUntilMonoMs = 0L;
                persistStateLocked();
                changed = true;
            }
        }
        if (changed) {
            notifyStatusChanged();
        }
    }

    private boolean waitForKeyguardUnlock() {
        long deadline = monoClockMs.getAsLong() + UNLOCK_READBACK_TIMEOUT_MS;
        for (int attempt = 0; attempt < MAX_UNLOCK_READBACK_POLLS; attempt++) {
            if (!probe.isKeyguardLocked()) {
                return true;
            }
            if (monoClockMs.getAsLong() >= deadline) {
                break;
            }
            if (readbackPollSleepMs > 0L) {
                try {
                    Thread.sleep(readbackPollSleepMs);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
        return !probe.isKeyguardLocked();
    }

    private JSONObject failWithStatus(String errorCode, boolean privileged) throws JSONException {
        JSONObject status = getStatusJson(privileged);
        status.put("ok", false);
        status.put("unlocked", false);
        status.put("error", errorCode);
        status.put("message", errorCode);
        return status;
    }

    private void loadPersistedState() {
        File file = new File(storageDir, STATE_FILE_NAME);
        if (!file.exists() || !file.isFile()) {
            return;
        }
        try (FileInputStream in = new FileInputStream(file)) {
            byte[] data = readAll(in);
            JSONObject obj = new JSONObject(new String(data, StandardCharsets.UTF_8));
            this.consecutiveFailures = Math.max(0, obj.optInt("consecutiveFailures", 0));
            this.maxAttemptsBeforeCircuitBreak = clampMaxAttempts(obj.optInt("maxAttempts", DEFAULT_MAX_ATTEMPTS));
            this.circuitBroken = obj.optBoolean("circuitBroken", false);
            this.wasLocked = obj.optBoolean("wasLocked", this.circuitBroken);
        } catch (Throwable ignored) {
        }
    }

    private void persistStateLocked() {
        try {
            if (!storageDir.exists() && !storageDir.mkdirs()) {
                return;
            }
            JSONObject obj = new JSONObject()
                .put("consecutiveFailures", consecutiveFailures)
                .put("maxAttempts", maxAttemptsBeforeCircuitBreak)
                .put("circuitBroken", circuitBroken)
                .put("wasLocked", wasLocked);
            File target = new File(storageDir, STATE_FILE_NAME);
            File tmp = new File(storageDir, STATE_FILE_NAME + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp, false)) {
                out.write((obj.toString() + "\n").getBytes(StandardCharsets.UTF_8));
                out.getFD().sync();
            }
            applyOwnerOnly(tmp);
            if (!tmp.renameTo(target)) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                //noinspection ResultOfMethodCallIgnored
                tmp.renameTo(target);
            }
            applyOwnerOnly(target);
        } catch (Throwable ignored) {
        }
    }

    private void saveEncryptedCredential(String method, String secret, JSONArray patternPath) {
        try {
            if (!storageDir.exists() && !storageDir.mkdirs()) {
                return;
            }
            JSONObject plain = new JSONObject().put("method", method);
            if (secret != null && !secret.isEmpty()) {
                plain.put("secret", secret);
            }
            if (patternPath != null && patternPath.length() > 0) {
                plain.put("patternPath", patternPath);
            }
            SecretKey key = getOrCreateKeystoreKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] ct = cipher.doFinal(plain.toString().getBytes(StandardCharsets.UTF_8));

            File target = new File(storageDir, CRED_FILE_NAME);
            File tmp = new File(storageDir, CRED_FILE_NAME + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp, false)) {
                out.write(iv);
                out.write(ct);
                out.getFD().sync();
            }
            applyOwnerOnly(tmp);
            if (!tmp.renameTo(target)) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                //noinspection ResultOfMethodCallIgnored
                tmp.renameTo(target);
            }
            applyOwnerOnly(target);
        } catch (Throwable ignored) {
        }
    }

    private JSONObject loadDecryptedCredential() {
        File cred = new File(storageDir, CRED_FILE_NAME);
        if (!cred.exists() || !cred.isFile()) {
            return null;
        }
        try (FileInputStream in = new FileInputStream(cred)) {
            byte[] raw = readAll(in);
            if (raw.length <= GCM_IV_LEN) {
                return null;
            }
            byte[] iv = Arrays.copyOfRange(raw, 0, GCM_IV_LEN);
            byte[] ct = Arrays.copyOfRange(raw, GCM_IV_LEN, raw.length);
            SecretKey key = getExistingKeystoreKey();
            if (key == null) {
                return null;
            }
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] plain = cipher.doFinal(ct);
            return new JSONObject(new String(plain, StandardCharsets.UTF_8));
        } catch (Throwable ignored) {
            return null;
        }
    }

    private void clearSavedCredentialInternal() {
        File cred = new File(storageDir, CRED_FILE_NAME);
        if (cred.exists()) {
            //noinspection ResultOfMethodCallIgnored
            cred.delete();
        }
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE_PROVIDER);
            ks.load(null);
            if (ks.containsAlias(KEYSTORE_ALIAS)) {
                ks.deleteEntry(KEYSTORE_ALIAS);
            }
        } catch (Throwable ignored) {
        }
    }

    private static SecretKey getExistingKeystoreKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE_PROVIDER);
        ks.load(null);
        return (SecretKey) ks.getKey(KEYSTORE_ALIAS, null);
    }

    private static SecretKey getOrCreateKeystoreKey() throws Exception {
        SecretKey existing = getExistingKeystoreKey();
        if (existing != null) {
            return existing;
        }
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
        gen.init(new KeyGenParameterSpec.Builder(
            KEYSTORE_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return gen.generateKey();
    }

    private static SystemProbe createAndroidProbe(Context context) {
        Context app = context.getApplicationContext();
        return new SystemProbe() {
            @Override
            public boolean isKeyguardLocked() {
                try {
                    KeyguardManager km = (KeyguardManager) app.getSystemService(Context.KEYGUARD_SERVICE);
                    return km != null && km.isKeyguardLocked();
                } catch (Throwable ignored) {
                    return false;
                }
            }

            @Override
            public boolean isUserUnlocked() {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
                    return true;
                }
                try {
                    UserManager um = (UserManager) app.getSystemService(Context.USER_SERVICE);
                    return um == null || um.isUserUnlocked();
                } catch (Throwable ignored) {
                    return true;
                }
            }

            @Override
            public boolean isInteractive() {
                try {
                    PowerManager pm = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
                    return pm == null || pm.isInteractive();
                } catch (Throwable ignored) {
                    return true;
                }
            }

            @Override
            public int[] getDisplaySize() {
                try {
                    WindowManager wm = (WindowManager) app.getSystemService(Context.WINDOW_SERVICE);
                    if (wm != null) {
                        Display d = wm.getDefaultDisplay();
                        if (d != null) {
                            Point p = new Point();
                            d.getRealSize(p);
                            if (p.x > 0 && p.y > 0) {
                                return new int[]{p.x, p.y};
                            }
                        }
                    }
                } catch (Throwable ignored) {
                }
                return new int[]{1080, 2400};
            }
        };
    }

    private static void applyOwnerOnly(File file) {
        try {
            android.system.Os.chmod(file.getAbsolutePath(), 0600);
        } catch (Throwable ignored) {
            //noinspection ResultOfMethodCallIgnored
            file.setReadable(false, false);
            //noinspection ResultOfMethodCallIgnored
            file.setWritable(false, false);
            //noinspection ResultOfMethodCallIgnored
            file.setReadable(true, true);
            //noinspection ResultOfMethodCallIgnored
            file.setWritable(true, true);
        }
    }

    private static byte[] readAll(FileInputStream in) throws IOException {
        byte[] buf = new byte[4096];
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        int n;
        while ((n = in.read(buf)) != -1) {
            out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    private void notifyStatusChanged() {
        if (statusChangedCallback != null) {
            statusChangedCallback.run();
        }
    }
}
