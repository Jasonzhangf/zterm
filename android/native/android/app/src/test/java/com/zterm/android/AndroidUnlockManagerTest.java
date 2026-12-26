package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public final class AndroidUnlockManagerTest {
    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static final class FakeProbe implements AndroidUnlockManager.SystemProbe {
        boolean locked = true;
        boolean userUnlocked = true;
        boolean interactive = true;

        @Override
        public boolean isKeyguardLocked() {
            return locked;
        }

        @Override
        public boolean isUserUnlocked() {
            return userUnlocked;
        }

        @Override
        public boolean isInteractive() {
            return interactive;
        }

        @Override
        public int[] getDisplaySize() {
            return new int[]{1080, 2400};
        }
    }

    @Test
    public void resolvesBfuAfuScreenOffAndUnlockedStatesHonestly() {
        assertEquals("unlocked", AndroidUnlockManager.resolveLockState(false, true, true));
        assertEquals("unlocked", AndroidUnlockManager.resolveLockState(false, false, false));
        assertEquals("locked-bfu", AndroidUnlockManager.resolveLockState(true, false, true));
        assertEquals("screen-off", AndroidUnlockManager.resolveLockState(true, true, false));
        assertEquals("locked-afu", AndroidUnlockManager.resolveLockState(true, true, true));
    }

    @Test
    public void durableThreeFailCircuitBreakerCooldownAndPhysicalReset() throws Exception {
        File dir = tempFolder.newFolder("unlock");
        AtomicLong clock = new AtomicLong(1_000L);
        FakeProbe probe = new FakeProbe();
        AndroidUnlockManager mgr = new AndroidUnlockManager(dir, clock::get, probe, null, 0L);

        AndroidUnlockManager.UnlockExecutor alwaysFail = new AndroidUnlockManager.UnlockExecutor() {
            @Override
            public JSONObject execute(JSONObject request) {
                return new JSONObject();
            }

            @Override
            public boolean hasPrivilegedWorker() {
                return true;
            }
        };

        JSONObject req = new JSONObject().put("unlockMethod", "pin").put("secret", "0000");

        JSONObject initialStatus = mgr.getStatusJson(true);
        assertTrue(initialStatus.getBoolean("supported"));
        assertTrue(initialStatus.getBoolean("unlockSupported"));
        assertTrue(initialStatus.getBoolean("locked"));

        // Fail 1 -> increments immediately (cooldownUntilMs is informational, never blocks manual retries)
        JSONObject r1 = mgr.attemptUnlock(req, alwaysFail);
        assertFalse(r1.getBoolean("ok"));
        assertFalse(r1.getBoolean("unlocked"));
        assertEquals("unlock_failed", r1.getString("error"));
        assertEquals("unlock_failed", r1.getString("message"));
        assertEquals(1, r1.getInt("consecutiveFailures"));
        assertFalse(r1.getBoolean("circuitBroken"));
        assertTrue(r1.getLong("cooldownUntilMs") > clock.get());

        // Immediate retry 2 without waiting for cooldown -> increments to 2
        clock.set(2_000L);
        JSONObject r2 = mgr.attemptUnlock(req, alwaysFail);
        assertFalse(r2.getBoolean("ok"));
        assertFalse(r2.getBoolean("unlocked"));
        assertEquals("unlock_failed", r2.getString("error"));
        assertEquals("unlock_failed", r2.getString("message"));
        assertEquals(2, r2.getInt("consecutiveFailures"));
        assertFalse(r2.getBoolean("circuitBroken"));

        // Immediate retry 3 -> trips circuit breaker
        clock.set(3_000L);
        JSONObject r3 = mgr.attemptUnlock(req, alwaysFail);
        assertFalse(r3.getBoolean("ok"));
        assertFalse(r3.getBoolean("unlocked"));
        assertEquals("circuit_broken", r3.getString("error"));
        assertEquals("circuit_broken", r3.getString("message"));
        assertEquals(3, r3.getInt("consecutiveFailures"));
        assertTrue(r3.getBoolean("circuitBroken"));

        // 4th attempt is immediately rejected with circuit_broken
        JSONObject r4 = mgr.attemptUnlock(req, alwaysFail);
        assertFalse(r4.getBoolean("ok"));
        assertFalse(r4.getBoolean("unlocked"));
        assertEquals("circuit_broken", r4.getString("error"));
        assertEquals("circuit_broken", r4.getString("message"));
        assertEquals(3, r4.getInt("consecutiveFailures"));

        // Reload from disk -> circuit breaker MUST persist!
        AndroidUnlockManager reloaded = new AndroidUnlockManager(dir, clock::get, probe, null, 0L);
        assertTrue(reloaded.isCircuitBroken());
        assertEquals(3, reloaded.getConsecutiveFailures());
        JSONObject blocked = reloaded.attemptUnlock(req, alwaysFail);
        assertFalse(blocked.getBoolean("ok"));
        assertFalse(blocked.getBoolean("unlocked"));
        assertEquals("circuit_broken", blocked.getString("error"));
        assertEquals("circuit_broken", blocked.getString("message"));

        // Physical unlock resets failure counter and circuit breaker automatically.
        probe.locked = false;
        JSONObject afterPhysical = reloaded.getStatusJson(true);
        assertFalse(afterPhysical.getBoolean("locked"));
        assertEquals("unlocked", afterPhysical.getString("lockState"));
        assertEquals(0, afterPhysical.getInt("consecutiveFailures"));
        assertFalse(afterPhysical.getBoolean("circuitBroken"));
    }

    @Test
    public void tierZeroAndBfuFailClosedAndSuccessResetsState() throws Exception {
        File dir = tempFolder.newFolder("unlock-tier0");
        AtomicLong clock = new AtomicLong(100L);
        FakeProbe probe = new FakeProbe();
        AndroidUnlockManager mgr = new AndroidUnlockManager(dir, clock::get, probe, null, 0L);

        AndroidUnlockManager.UnlockExecutor noWorker = new AndroidUnlockManager.UnlockExecutor() {
            @Override
            public JSONObject execute(JSONObject request) {
                throw new AssertionError("must not invoke worker when unavailable");
            }

            @Override
            public boolean hasPrivilegedWorker() {
                return false;
            }
        };

        JSONObject tier0 = mgr.attemptUnlock(new JSONObject().put("unlockMethod", "pin").put("secret", "1234"), noWorker);
        assertFalse(tier0.getBoolean("ok"));
        assertEquals("keyguard_blocked", tier0.getString("error"));
        assertEquals(0, mgr.getConsecutiveFailures());

        // BFU without inline secret fails closed cleanly.
        probe.userUnlocked = false;
        AtomicBoolean executed = new AtomicBoolean(false);
        AndroidUnlockManager.UnlockExecutor worker = new AndroidUnlockManager.UnlockExecutor() {
            @Override
            public JSONObject execute(JSONObject request) {
                executed.set(true);
                if (!request.optBoolean("wakeOnly", false)) {
                    probe.locked = false;
                }
                try {
                    return new JSONObject().put("ok", true);
                } catch (org.json.JSONException e) {
                    throw new RuntimeException(e);
                }
            }

            @Override
            public boolean hasPrivilegedWorker() {
                return true;
            }
        };

        JSONObject bfu = mgr.attemptUnlock(new JSONObject().put("unlockMethod", "pin"), worker);
        assertFalse(bfu.getBoolean("ok"));
        assertEquals("locked_bfu_no_ce_credentials", bfu.getString("error"));
        assertFalse(executed.get());

        // Wake screen only does not consume failure budget.
        probe.userUnlocked = true;
        probe.interactive = false;
        JSONObject wake = mgr.attemptUnlock(new JSONObject().put("wakeScreenOnly", true), worker);
        assertTrue(wake.getBoolean("ok"));
        assertEquals(0, mgr.getConsecutiveFailures());

        // Pattern unlock succeeds when real Keyguard state transitions to unlocked.
        JSONArray pattern = new JSONArray().put(0).put(1).put(2).put(5).put(8);
        JSONObject ok = mgr.attemptUnlock(
            new JSONObject().put("unlockMethod", "pattern").put("patternPath", pattern),
            worker
        );
        assertTrue(ok.getBoolean("ok"));
        assertTrue(ok.getBoolean("unlocked"));
        assertEquals("", ok.getString("message"));
        assertEquals("unlocked", ok.getString("lockState"));

        // Clear saved deletes credential file cleanly.
        File credFile = new File(dir, "unlock-cred.enc");
        Files.write(credFile.toPath(), "0123456789abcdef".getBytes(StandardCharsets.UTF_8));
        assertTrue(mgr.hasSavedCredentialFile());
        JSONObject cleared = mgr.configurePolicy(2, true, true);
        assertFalse(mgr.hasSavedCredentialFile());
        assertEquals(2, cleared.getInt("maxAttemptsBeforeCircuitBreak"));
    }

    @Test
    public void standardAccessibilityModeSupportsWakeAndUnlockWithKeyguardReadback() throws Exception {
        File dir = Files.createTempDirectory("zterm-unlock-a11y").toFile();
        AtomicLong clock = new AtomicLong(5_000L);
        FakeProbe probe = new FakeProbe();
        probe.locked = true;
        probe.userUnlocked = true;
        probe.interactive = false;
        AndroidUnlockManager mgr = new AndroidUnlockManager(dir, clock::get, probe, () -> {}, 0L);

        AndroidUnlockManager.UnlockExecutor a11yOnly = new AndroidUnlockManager.UnlockExecutor() {
            @Override
            public JSONObject execute(JSONObject request) throws org.json.JSONException {
                if (request.optBoolean("wakeOnly", false)) {
                    probe.interactive = true;
                    return new JSONObject().put("ok", true);
                }
                if ("1234".equals(request.optString("secret", ""))) {
                    probe.locked = false;
                    return new JSONObject().put("ok", true);
                }
                return new JSONObject().put("ok", false);
            }

            @Override
            public boolean hasPrivilegedWorker() {
                return false;
            }

            @Override
            public boolean hasAccessibilityUnlock() {
                return true;
            }
        };

        JSONObject status = mgr.getStatusJson(false, true);
        assertTrue(status.getBoolean("supported"));
        assertTrue(status.getBoolean("unlockSupported"));
        assertEquals(4, status.getJSONArray("unlockMethodsSupported").length());

        JSONObject wake = mgr.attemptUnlock(new JSONObject().put("wakeScreenOnly", true), a11yOnly);
        assertTrue(wake.getBoolean("ok"));
        assertTrue(probe.interactive);

        JSONObject ok = mgr.attemptUnlock(
            new JSONObject().put("unlockMethod", "pin").put("password", "1234"),
            a11yOnly
        );
        assertTrue(ok.getBoolean("ok"));
        assertTrue(ok.getBoolean("unlocked"));
        assertEquals("unlocked", ok.getString("lockState"));
    }
}
