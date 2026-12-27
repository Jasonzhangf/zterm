package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public final class AndroidDaemonHostServiceTest {
    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    @Test
    public void api29GateEnforcesMinimumBaseline() {
        assertFalse(AndroidDaemonHostService.isApiSupported(24));
        assertFalse(AndroidDaemonHostService.isApiSupported(28));
        assertTrue(AndroidDaemonHostService.isApiSupported(29));
        assertTrue(AndroidDaemonHostService.isApiSupported(36));

        AndroidHostDiagnostics.ChecklistItem failItem = AndroidHostDiagnostics.evaluateApiLevel(28);
        assertEquals("api_level", failItem.id);
        assertEquals(AndroidHostDiagnostics.STATUS_FAIL, failItem.status);
        assertNull(failItem.actionKey);

        AndroidHostDiagnostics.ChecklistItem okItem = AndroidHostDiagnostics.evaluateApiLevel(29);
        assertEquals("api_level", okItem.id);
        assertEquals(AndroidHostDiagnostics.STATUS_OK, okItem.status);
    }

    @Test
    public void restartSupervisorEnforcesBoundedBudgetWithin60SecondWindow() {
        long t0 = 100_000L;
        AndroidDaemonHostService.RestartDecision d1 = AndroidDaemonHostService.evaluateRestartDecision(
            Collections.emptyList(), t0, 3, 60_000L
        );
        assertTrue(d1.shouldRestart);
        assertEquals(1, d1.restartsInWindow);

        AndroidDaemonHostService.RestartDecision d2 = AndroidDaemonHostService.evaluateRestartDecision(
            d1.updatedTimestampsMs, t0 + 10_000L, 3, 60_000L
        );
        assertTrue(d2.shouldRestart);
        assertEquals(2, d2.restartsInWindow);

        AndroidDaemonHostService.RestartDecision d3 = AndroidDaemonHostService.evaluateRestartDecision(
            d2.updatedTimestampsMs, t0 + 20_000L, 3, 60_000L
        );
        assertTrue(d3.shouldRestart);
        assertEquals(3, d3.restartsInWindow);

        // 4th failure inside 60s window must fail closed (no restart).
        AndroidDaemonHostService.RestartDecision d4 = AndroidDaemonHostService.evaluateRestartDecision(
            d3.updatedTimestampsMs, t0 + 30_000L, 3, 60_000L
        );
        assertFalse(d4.shouldRestart);
        assertEquals(3, d4.restartsInWindow);

        // Boundary: at t0 + 60_001ms the earliest entry expires so restart is allowed again.
        AndroidDaemonHostService.RestartDecision d5 = AndroidDaemonHostService.evaluateRestartDecision(
            d4.updatedTimestampsMs, t0 + 60_001L, 3, 60_000L
        );
        assertTrue(d5.shouldRestart);
        assertEquals(3, d5.restartsInWindow);
        assertEquals(Arrays.asList(t0 + 10_000L, t0 + 20_000L, t0 + 60_001L), d5.updatedTimestampsMs);
    }

    @Test
    public void environmentAndCommandNeverLeakSecrets() {
        File daemonHome = new File("/data/user/0/com.zterm.android/files/zterm-daemon");
        String secret = "s3cr3t-relay-pass-987654";
        AndroidDaemonHostService.HostLaunchOptions opts = new AndroidDaemonHostService.HostLaunchOptions(
            4444,
            "android-pixel",
            "Pixel 9",
            "https://relay.example.com",
            "alice",
            secret,
            false,
            "shizuku-adb",
            "/system/bin/sh",
            false
        );

        List<String> cmd = AndroidDaemonHostService.buildLaunchCommand("/lib/arm64/libzterm_daemon_lite.so");
        assertEquals(Arrays.asList("/lib/arm64/libzterm_daemon_lite.so", "run"), cmd);
        for (String arg : cmd) {
            assertFalse("CLI argv must not leak password", arg.contains(secret));
        }

        Map<String, String> env = AndroidDaemonHostService.buildEnvironment(
            daemonHome, opts, 34, "/storage/emulated/0", true
        );
        assertEquals(daemonHome.getAbsolutePath(), env.get("HOME"));
        assertEquals(new File(daemonHome, ".zterm").getAbsolutePath(), env.get("ZTERM_HOME"));
        assertEquals(daemonHome.getAbsolutePath(), env.get("ZTERM_DATA_DIR"));
        assertEquals("1", env.get("ZTERM_ANDROID_HOST_ENABLED"));
        assertEquals("shizuku-adb", env.get("ZTERM_ANDROID_HOST_TIER"));
        assertEquals("34", env.get("ZTERM_ANDROID_API_LEVEL"));
        assertEquals("/storage/emulated/0", env.get("ZTERM_ANDROID_FILE_ROOT"));
        assertEquals("/system/bin/sh", env.get("ZTERM_ANDROID_SHELL"));
        assertEquals("4444", env.get("ZTERM_PORT"));
        assertEquals("0", env.get("ZTERM_ANDROID_FULL_FS"));
        assertNull(env.get("ZTERM_DISABLE_RELAY"));
        assertNull(env.get("ZTERM_TRAVERSAL_PASSWORD"));
        assertNull(env.get("ZTERM_AUTH_TOKEN"));
        for (Map.Entry<String, String> entry : env.entrySet()) {
            assertFalse("Env key leaked secret: " + entry.getKey(), entry.getKey().contains(secret));
            assertFalse("Env value leaked secret for key: " + entry.getKey(), entry.getValue().contains(secret));
        }

        Map<String, String> localOnlyEnv = AndroidDaemonHostService.buildEnvironment(
            daemonHome, opts, 34, "/storage/emulated/0", false
        );
        assertEquals("1", localOnlyEnv.get("ZTERM_DISABLE_RELAY"));

        Map<String, String> extMediaEnv = AndroidDaemonHostService.buildEnvironment(
            daemonHome, opts, 34, "/storage/emulated/0", false, 45678, "ipc-tok-xyz", "Pixel 9"
        );
        assertEquals("1", extMediaEnv.get("ZTERM_EXTERNAL_MEDIA_HOST"));
        assertEquals("45678", extMediaEnv.get("ZTERM_MEDIA_RS_PORT"));
        assertEquals("ipc-tok-xyz", extMediaEnv.get("ZTERM_MEDIA_IPC_TOKEN"));
        assertEquals("Pixel 9", extMediaEnv.get("ZTERM_DEVICE_NAME"));
        assertEquals("0", extMediaEnv.get("ZTERM_ANDROID_FULL_FS_ENABLED"));
        assertFalse(extMediaEnv.values().contains(secret));

        // Full-FS flag must fail closed on Tier 1 even if fullFsEnabled=true.
        AndroidDaemonHostService.HostLaunchOptions tier1FullFs = new AndroidDaemonHostService.HostLaunchOptions(
            4444, "h", "d", "", "", "", true, "shizuku-adb", "", true
        );
        Map<String, String> tier1Env = AndroidDaemonHostService.buildEnvironment(
            daemonHome, tier1FullFs, 34, "/storage/emulated/0", false
        );
        assertEquals("0", tier1Env.get("ZTERM_ANDROID_FULL_FS_ENABLED"));
        assertEquals("0", tier1Env.get("ZTERM_ANDROID_FULL_FS"));

        // Full-FS flag is enabled ONLY on Tier 2 root with explicit opt-in.
        AndroidDaemonHostService.HostLaunchOptions rootFullFs = new AndroidDaemonHostService.HostLaunchOptions(
            4444, "h", "d", "", "", "", true, "root", "", true
        );
        Map<String, String> rootEnv = AndroidDaemonHostService.buildEnvironment(
            daemonHome, rootFullFs, 34, "/storage/emulated/0", false
        );
        assertEquals("1", rootEnv.get("ZTERM_ANDROID_FULL_FS_ENABLED"));
        assertEquals("1", rootEnv.get("ZTERM_ANDROID_FULL_FS"));
    }

    @Test
    public void sanitizeLogLineRedactsSensitiveMarkers() {
        assertEquals(
            "[redacted sensitive daemon output]",
            AndroidDaemonHostService.sanitizeLogLine("login password=supersecret")
        );
        assertEquals(
            "[redacted sensitive daemon output]",
            AndroidDaemonHostService.sanitizeLogLine("Authorization: Bearer abc.def.ghi")
        );
        assertEquals(
            "[redacted sensitive daemon output]",
            AndroidDaemonHostService.sanitizeLogLine("authToken=xyz")
        );
        assertEquals(
            "zterm-daemon v0.1.6 started (hostId=android-1)",
            AndroidDaemonHostService.sanitizeLogLine("zterm-daemon v0.1.6 started (hostId=android-1)")
        );
    }

    @Test
    public void writeConfigFileAtomicPersistsRelayAndSupportsDisableRelay() throws Exception {
        File ztermDir = tempFolder.newFolder(".zterm");
        AndroidDaemonHostService.HostLaunchOptions relayOpts = new AndroidDaemonHostService.HostLaunchOptions(
            3555,
            "android-host-1",
            "My Phone",
            "https://relay.example.com",
            "user1",
            "pw-1234",
            false,
            "root",
            "",
            true
        );

        assertTrue(AndroidDaemonHostService.writeConfigFileAtomic(ztermDir, relayOpts));
        assertTrue(AndroidDaemonHostService.hasSavedRelayConfig(ztermDir));
        assertEquals("android-host-1", AndroidDaemonHostService.readSavedHostId(ztermDir));

        File configFile = new File(ztermDir, "config.json");
        JSONObject parsed = new JSONObject(new String(Files.readAllBytes(configFile.toPath()), StandardCharsets.UTF_8));
        JSONObject androidObj = parsed.getJSONObject("zterm").getJSONObject("android");
        assertEquals(3555, androidObj.getJSONObject("daemon").getInt("port"));
        assertEquals("pw-1234", androidObj.getJSONObject("relay").getString("password"));

        AndroidDaemonHostService.HostLaunchOptions localOpts = new AndroidDaemonHostService.HostLaunchOptions(
            3666,
            "",
            "",
            "",
            "",
            "",
            true,
            "standard",
            "",
            false
        );
        assertFalse(AndroidDaemonHostService.writeConfigFileAtomic(ztermDir, localOpts));
        assertFalse(AndroidDaemonHostService.hasSavedRelayConfig(ztermDir));
    }

    @Test
    public void launchOptionsValidatePortAndNormalizeTier() {
        assertEquals(AndroidDaemonHostService.DEFAULT_PORT, AndroidDaemonHostService.validatePort(0));
        assertEquals(AndroidDaemonHostService.DEFAULT_PORT, AndroidDaemonHostService.validatePort(70000));
        assertEquals(8080, AndroidDaemonHostService.validatePort(8080));

        assertEquals("standard", AndroidDaemonHostService.normalizeTier("unknown-tier"));
        assertEquals("shizuku-adb", AndroidDaemonHostService.normalizeTier("SHIZUKU-ADB"));
        assertEquals("root", AndroidDaemonHostService.normalizeTier(" root "));
    }

    @Test
    public void checklistEvaluatorsProduceExpectedStatusesAndActions() throws Exception {
        AndroidHostDiagnostics.ChecklistItem binOk =
            AndroidHostDiagnostics.evaluateDaemonBinary(true, true, "/lib/libzterm_daemon_lite.so");
        assertEquals(AndroidHostDiagnostics.STATUS_OK, binOk.status);

        AndroidHostDiagnostics.ChecklistItem binMissing =
            AndroidHostDiagnostics.evaluateDaemonBinary(false, false, "/lib/libzterm_daemon_lite.so");
        assertEquals(AndroidHostDiagnostics.STATUS_FAIL, binMissing.status);

        AndroidHostDiagnostics.ChecklistItem notifWarn = AndroidHostDiagnostics.evaluateNotifications(false);
        assertEquals(AndroidHostDiagnostics.STATUS_WARN, notifWarn.status);
        assertEquals(AndroidHostDiagnostics.ACTION_NOTIFICATIONS, notifWarn.actionKey);

        AndroidHostDiagnostics.ChecklistItem battOk = AndroidHostDiagnostics.evaluateBatteryOptimization(true);
        assertEquals(AndroidHostDiagnostics.STATUS_OK, battOk.status);

        AndroidHostDiagnostics.ChecklistItem storageWarn = AndroidHostDiagnostics.evaluateStorageAccess(33, false);
        assertEquals(AndroidHostDiagnostics.STATUS_WARN, storageWarn.status);
        assertEquals(AndroidHostDiagnostics.ACTION_STORAGE, storageWarn.actionKey);

        AndroidHostDiagnostics.ChecklistItem a11yWarn = AndroidHostDiagnostics.evaluateAccessibility(false);
        assertEquals(AndroidHostDiagnostics.ACTION_ACCESSIBILITY, a11yWarn.actionKey);

        AndroidHostDiagnostics.ChecklistItem shizukuOk = AndroidHostDiagnostics.evaluateShizuku(true);
        assertEquals(AndroidHostDiagnostics.STATUS_OK, shizukuOk.status);

        AndroidHostDiagnostics.ChecklistItem rootWarn = AndroidHostDiagnostics.evaluateRootSu(false, null);
        assertEquals(AndroidHostDiagnostics.STATUS_WARN, rootWarn.status);

        AndroidHostDiagnostics.ChecklistItem xiaomiHint = AndroidHostDiagnostics.evaluateRomAutostart("Xiaomi");
        assertEquals(AndroidHostDiagnostics.STATUS_WARN, xiaomiHint.status);
        assertTrue(xiaomiHint.detail.contains("MIUI"));
        assertEquals(AndroidHostDiagnostics.ACTION_APP_DETAILS, xiaomiHint.actionKey);

        AndroidHostDiagnostics.ChecklistItem huaweiHint = AndroidHostDiagnostics.evaluateRomAutostart("HUAWEI");
        assertTrue(huaweiHint.detail.contains("EMUI"));

        AndroidHostDiagnostics.ChecklistItem oppoHint = AndroidHostDiagnostics.evaluateRomAutostart("OPPO");
        assertTrue(oppoHint.detail.contains("ColorOS"));

        AndroidHostDiagnostics.ChecklistItem vivoHint = AndroidHostDiagnostics.evaluateRomAutostart("vivo");
        assertTrue(vivoHint.detail.contains("OriginOS"));

        AndroidHostDiagnostics.ChecklistItem samsungHint = AndroidHostDiagnostics.evaluateRomAutostart("samsung");
        assertTrue(samsungHint.detail.contains("One UI"));

        AndroidHostDiagnostics.ChecklistItem genericHint = AndroidHostDiagnostics.evaluateRomAutostart("Google");
        assertEquals(AndroidHostDiagnostics.STATUS_OK, genericHint.status);

        JSONObject json = xiaomiHint.toJson();
        assertNotNull(json.getString("id"));
        assertEquals("rom_autostart", json.getString("id"));
    }

    @Test
    public void normalizePreferredModeAndAccessibilityAutoEnablerMerge() {
        assertEquals("standard", AndroidDaemonHostService.normalizePreferredMode(null));
        assertEquals("standard", AndroidDaemonHostService.normalizePreferredMode(""));
        assertEquals("standard", AndroidDaemonHostService.normalizePreferredMode("unknown"));
        assertEquals("shizuku", AndroidDaemonHostService.normalizePreferredMode("SHIZUKU"));
        assertEquals("shizuku", AndroidDaemonHostService.normalizePreferredMode("shizuku-adb"));
        assertEquals("root", AndroidDaemonHostService.normalizePreferredMode("ROOT"));

        String comp = AndroidAccessibilityAutoEnabler.SERVICE_COMPONENT;
        assertEquals(comp, AndroidAccessibilityAutoEnabler.buildMergedEnabledServicesValue(null, comp));
        assertEquals(comp, AndroidAccessibilityAutoEnabler.buildMergedEnabledServicesValue("null", comp));
        assertEquals(
            "com.other/.Svc:" + comp,
            AndroidAccessibilityAutoEnabler.buildMergedEnabledServicesValue("com.other/.Svc", comp)
        );
        // Does not duplicate existing short or full entry
        assertEquals(
            "com.other/.Svc:" + AndroidAccessibilityAutoEnabler.SERVICE_COMPONENT_SHORT,
            AndroidAccessibilityAutoEnabler.buildMergedEnabledServicesValue(
                "com.other/.Svc:" + AndroidAccessibilityAutoEnabler.SERVICE_COMPONENT_SHORT,
                comp
            )
        );
        assertEquals(
            comp,
            AndroidAccessibilityAutoEnabler.buildMergedEnabledServicesValue(comp, comp)
        );
    }

    @Test
    public void readSavedAuthTokenAndShouldNotifyRelayReconnect() throws Exception {
        File ztermDir = tempFolder.newFolder(".zterm-auth");
        assertEquals("", AndroidDaemonHostService.readSavedAuthToken(ztermDir));
        assertFalse(AndroidDaemonHostService.shouldNotifyRelayReconnect(false, false));
        assertFalse(AndroidDaemonHostService.shouldNotifyRelayReconnect(true, true));
        assertTrue(AndroidDaemonHostService.shouldNotifyRelayReconnect(true, false));

        File cfg = new File(ztermDir, "config.json");
        JSONObject root = new JSONObject()
            .put("zterm", new JSONObject()
                .put("android", new JSONObject()
                    .put("daemon", new JSONObject().put("authToken", " tok-android-1 "))));
        Files.write(cfg.toPath(), root.toString().getBytes(StandardCharsets.UTF_8));
        assertEquals("tok-android-1", AndroidDaemonHostService.readSavedAuthToken(ztermDir));

        JSONObject mobileRoot = new JSONObject()
            .put("mobile", new JSONObject()
                .put("daemon", new JSONObject().put("authToken", "tok-mobile-2")));
        Files.write(cfg.toPath(), mobileRoot.toString().getBytes(StandardCharsets.UTF_8));
        assertEquals("tok-mobile-2", AndroidDaemonHostService.readSavedAuthToken(ztermDir));
    }
}
