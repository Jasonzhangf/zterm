package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class AndroidHostPolicyTableTest {
    @Test
    public void lifecyclePolicyCoversModeNormalizationSwitchPlanRestartAndA11yStrategy() {
        assertEquals("shizuku", AndroidHostLifecyclePolicy.normalizePreferredMode("shizuku-adb", false));
        assertEquals("root", AndroidHostLifecyclePolicy.normalizePreferredMode("root", true));
        assertEquals("standard", AndroidHostLifecyclePolicy.normalizePreferredMode("bogus", false));

        AndroidHostLifecyclePolicy.ModeSwitchPlan toStandard =
            AndroidHostLifecyclePolicy.resolveModeSwitchPlan("standard", true, true, false);
        assertEquals(AndroidHostLifecyclePolicy.ModeSwitchAction.SWITCH_TO_STANDARD, toStandard.action);
        assertTrue(toStandard.stopShizuku);
        assertTrue(toStandard.stopRoot);
        assertFalse(toStandard.startShizuku);
        assertFalse(toStandard.startRoot);
        assertTrue(toStandard.autoEnableA11y);

        AndroidHostLifecyclePolicy.ModeSwitchPlan toShizukuFromRoot =
            AndroidHostLifecyclePolicy.resolveModeSwitchPlan("shizuku", false, true, true);
        assertEquals(AndroidHostLifecyclePolicy.ModeSwitchAction.SWITCH_TO_SHIZUKU, toShizukuFromRoot.action);
        assertFalse(toShizukuFromRoot.stopShizuku);
        assertTrue(toShizukuFromRoot.stopRoot);
        assertTrue(toShizukuFromRoot.startShizuku);
        assertFalse(toShizukuFromRoot.startRoot);
        assertFalse(toShizukuFromRoot.autoEnableA11y);

        AndroidHostLifecyclePolicy.ModeSwitchPlan toShizukuFromShizuku =
            AndroidHostLifecyclePolicy.resolveModeSwitchPlan("shizuku", true, true, false);
        assertFalse(toShizukuFromShizuku.stopRoot);

        AndroidHostLifecyclePolicy.ModeSwitchPlan toRoot =
            AndroidHostLifecyclePolicy.resolveModeSwitchPlan("root", true, false, false);
        assertEquals(AndroidHostLifecyclePolicy.ModeSwitchAction.SWITCH_TO_ROOT, toRoot.action);
        assertTrue(toRoot.stopShizuku);
        assertFalse(toRoot.stopRoot);
        assertTrue(toRoot.startRoot);

        assertEquals(AndroidHostLifecyclePolicy.RestartDecisionAction.RESTART,
            AndroidHostLifecyclePolicy.decideRestartIntensity(2, 3));
        assertEquals(AndroidHostLifecyclePolicy.RestartDecisionAction.CIRCUIT_BREAK,
            AndroidHostLifecyclePolicy.decideRestartIntensity(3, 3));

        assertEquals(AndroidHostLifecyclePolicy.A11yEnableStrategy.ALREADY_ENABLED,
            AndroidHostLifecyclePolicy.decideA11yEnableStrategy(true, true, true, true, true, true));
        assertEquals(AndroidHostLifecyclePolicy.A11yEnableStrategy.CONTEXT_UNAVAILABLE,
            AndroidHostLifecyclePolicy.decideA11yEnableStrategy(false, false, true, true, true, true));
        assertEquals(AndroidHostLifecyclePolicy.A11yEnableStrategy.DIRECT_WRITE_SECURE_SETTINGS,
            AndroidHostLifecyclePolicy.decideA11yEnableStrategy(false, true, true, true, true, true));
        assertEquals(AndroidHostLifecyclePolicy.A11yEnableStrategy.VIA_PRIVILEGED_WORKER,
            AndroidHostLifecyclePolicy.decideA11yEnableStrategy(false, true, false, true, true, true));
        assertEquals(AndroidHostLifecyclePolicy.A11yEnableStrategy.VIA_SHIZUKU,
            AndroidHostLifecyclePolicy.decideA11yEnableStrategy(false, true, false, false, true, true));
        assertEquals(AndroidHostLifecyclePolicy.A11yEnableStrategy.OPEN_SETTINGS_FALLBACK,
            AndroidHostLifecyclePolicy.decideA11yEnableStrategy(false, true, false, false, false, true));
        assertEquals(AndroidHostLifecyclePolicy.A11yEnableStrategy.UNAVAILABLE,
            AndroidHostLifecyclePolicy.decideA11yEnableStrategy(false, true, false, false, false, false));
    }

    @Test
    public void lifecyclePolicyTableSwapChangesDecisionsOnIdenticalFacts() {
        AndroidPolicyTable swapped = AndroidPolicyTable.fromJson("""
            {
              "normalizePreferredMode": {"rows": [{"when": "true", "result": "root"}]},
              "modeSwitchAction": {"rows": [{"when": "true", "result": "SWITCH_TO_ROOT"}]},
              "modeSwitchStopShizuku": {"rows": [{"when": "true", "result": false}]},
              "modeSwitchStopRoot": {"rows": [{"when": "true", "result": false}]},
              "modeSwitchStartShizuku": {"rows": [{"when": "true", "result": false}]},
              "modeSwitchStartRoot": {"rows": [{"when": "true", "result": true}]},
              "modeSwitchAutoEnableA11y": {"rows": [{"when": "true", "result": false}]},
              "restartIntensity": {"rows": [{"when": "true", "result": "CIRCUIT_BREAK"}]},
              "a11yEnableStrategy": {"rows": [{"when": "true", "result": "UNAVAILABLE"}]}
            }
            """);

        assertEquals("standard", AndroidHostLifecyclePolicy.normalizePreferredMode("bogus", false));
        assertEquals("root", AndroidHostLifecyclePolicy.normalizePreferredMode(swapped, "bogus", false));

        assertEquals(AndroidHostLifecyclePolicy.ModeSwitchAction.SWITCH_TO_STANDARD,
            AndroidHostLifecyclePolicy.resolveModeSwitchPlan("standard", true, true, false).action);
        AndroidHostLifecyclePolicy.ModeSwitchPlan swappedPlan =
            AndroidHostLifecyclePolicy.resolveModeSwitchPlan(swapped, "standard", true, true, false);
        assertEquals(AndroidHostLifecyclePolicy.ModeSwitchAction.SWITCH_TO_ROOT, swappedPlan.action);
        assertFalse(swappedPlan.stopShizuku);
        assertTrue(swappedPlan.startRoot);

        assertEquals(AndroidHostLifecyclePolicy.RestartDecisionAction.RESTART,
            AndroidHostLifecyclePolicy.decideRestartIntensity(0, 3));
        assertEquals(AndroidHostLifecyclePolicy.RestartDecisionAction.CIRCUIT_BREAK,
            AndroidHostLifecyclePolicy.decideRestartIntensity(swapped, 0, 3));

        assertEquals(AndroidHostLifecyclePolicy.A11yEnableStrategy.DIRECT_WRITE_SECURE_SETTINGS,
            AndroidHostLifecyclePolicy.decideA11yEnableStrategy(false, true, true, false, false, false));
        assertEquals(AndroidHostLifecyclePolicy.A11yEnableStrategy.UNAVAILABLE,
            AndroidHostLifecyclePolicy.decideA11yEnableStrategy(swapped, false, true, true, false, false, false));
    }

    @Test
    public void unlockPolicyMatchesRustHostUnlockParityAndHandlesAllBranches() {
        // Lock states match packages/daemon-lite/src/operators/host_unlock_policy.rs HostLockState
        assertEquals("unlocked", AndroidHostUnlockPolicy.resolveLockState(false, false, false));
        assertEquals("locked-bfu", AndroidHostUnlockPolicy.resolveLockState(true, false, true));
        assertEquals("screen-off", AndroidHostUnlockPolicy.resolveLockState(true, true, false));
        assertEquals("locked-afu", AndroidHostUnlockPolicy.resolveLockState(true, true, true));

        // Failure circuit breaker matches next_unlock_failure_state(consecutive, 3, false)
        assertEquals(AndroidHostUnlockPolicy.UnlockFailureOutcome.COOLDOWN_RETRY,
            AndroidHostUnlockPolicy.decideFailureOutcome(1, 3));
        assertEquals(AndroidHostUnlockPolicy.UnlockFailureOutcome.COOLDOWN_RETRY,
            AndroidHostUnlockPolicy.decideFailureOutcome(2, 3));
        assertEquals(AndroidHostUnlockPolicy.UnlockFailureOutcome.TRIP_CIRCUIT_BREAKER,
            AndroidHostUnlockPolicy.decideFailureOutcome(3, 3));

        // Unlock admission ladder matches HostUnlockDecision semantics
        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.INVALID_REQUEST,
            AndroidHostUnlockPolicy.decideUnlockAdmission(true, false, false, false, true, false, true, false, true));
        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.CLEAR_SAVED,
            AndroidHostUnlockPolicy.decideUnlockAdmission(false, true, false, true, false, false, false, true, false));
        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.WAKE_BLOCKED,
            AndroidHostUnlockPolicy.decideUnlockAdmission(false, false, true, false, false, false, false, false, false));
        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.WAKE_ONLY,
            AndroidHostUnlockPolicy.decideUnlockAdmission(false, false, true, true, true, false, false, false, false));
        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.CIRCUIT_BROKEN,
            AndroidHostUnlockPolicy.decideUnlockAdmission(false, false, false, true, true, false, true, false, true));
        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.KEYGUARD_BLOCKED,
            AndroidHostUnlockPolicy.decideUnlockAdmission(false, false, false, false, false, false, true, false, true));
        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.LOCKED_BFU_NO_CE_CREDENTIALS,
            AndroidHostUnlockPolicy.decideUnlockAdmission(false, false, false, false, true, false, false, true, true));
        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.MISSING_CREDENTIALS,
            AndroidHostUnlockPolicy.decideUnlockAdmission(false, false, false, false, true, false, false, false, false));
        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.EXECUTE_SAVED,
            AndroidHostUnlockPolicy.decideUnlockAdmission(false, false, false, false, true, false, false, false, true));
        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.EXECUTE_INLINE,
            AndroidHostUnlockPolicy.decideUnlockAdmission(false, false, false, false, true, false, true, true, false));
        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.EXECUTE_INLINE,
            AndroidHostUnlockPolicy.decideUnlockAdmission(false, false, false, false, true, true, false, true, false));
    }

    @Test
    public void unlockPolicyTableSwapFlipsBfuAndFailureDecisions() {
        AndroidPolicyTable swapped = AndroidPolicyTable.fromJson("""
            {
              "lockState": {"rows": [{"when": "true", "result": "locked-afu"}]},
              "unlockAdmission": {"rows": [{"when": "isBfu", "result": "EXECUTE_INLINE"}, {"when": "true", "result": "CIRCUIT_BROKEN"}]},
              "failureOutcome": {"rows": [{"when": "true", "result": "COOLDOWN_RETRY"}]}
            }
            """);

        assertEquals("locked-bfu", AndroidHostUnlockPolicy.resolveLockState(true, false, true));
        assertEquals("locked-afu", AndroidHostUnlockPolicy.resolveLockState(swapped, true, false, true));

        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.LOCKED_BFU_NO_CE_CREDENTIALS,
            AndroidHostUnlockPolicy.decideUnlockAdmission(false, false, false, false, true, false, false, true, true));
        assertEquals(AndroidHostUnlockPolicy.UnlockAdmissionAction.EXECUTE_INLINE,
            AndroidHostUnlockPolicy.decideUnlockAdmission(swapped, false, false, false, false, true, false, false, true, true));

        assertEquals(AndroidHostUnlockPolicy.UnlockFailureOutcome.TRIP_CIRCUIT_BREAKER,
            AndroidHostUnlockPolicy.decideFailureOutcome(3, 3));
        assertEquals(AndroidHostUnlockPolicy.UnlockFailureOutcome.COOLDOWN_RETRY,
            AndroidHostUnlockPolicy.decideFailureOutcome(swapped, 3, 3));
    }

    @Test
    public void inputLeasePolicyMatchesRustInputLeaseParityAndHandlesAllActions() {
        assertEquals("read_only", AndroidInputLeasePolicy.normalizeMode(false, "read-only"));
        assertEquals("read_only", AndroidInputLeasePolicy.normalizeMode(false, "observe"));
        assertEquals("control", AndroidInputLeasePolicy.normalizeMode(true, "read-only"));
        assertEquals("control", AndroidInputLeasePolicy.normalizeMode(false, "control"));

        // Claim parity with packages/daemon-lite/src/operators/android_input_lease_policy.rs
        assertEquals(AndroidInputLeasePolicy.ClaimAction.REJECT_INVALID_REQUESTER,
            AndroidInputLeasePolicy.decideClaim(true, false, true, false, false, false));
        assertEquals(AndroidInputLeasePolicy.ClaimAction.REJECT_LOCAL_PAUSED,
            AndroidInputLeasePolicy.decideClaim(false, true, true, true, true, true));
        assertEquals(AndroidInputLeasePolicy.ClaimAction.GRANT_CLAIM,
            AndroidInputLeasePolicy.decideClaim(false, true, false, false, false, false));
        assertEquals(AndroidInputLeasePolicy.ClaimAction.REJECT_HELD_BY_OTHER,
            AndroidInputLeasePolicy.decideClaim(false, false, true, true, false, false));
        assertEquals(AndroidInputLeasePolicy.ClaimAction.GRANT_TAKEOVER,
            AndroidInputLeasePolicy.decideClaim(false, false, true, true, false, true));
        assertEquals(AndroidInputLeasePolicy.ClaimAction.GRANT_CLAIM,
            AndroidInputLeasePolicy.decideClaim(false, false, true, false, false, false));

        // Renew parity
        assertEquals(AndroidInputLeasePolicy.RenewAction.REJECT_EXPIRED,
            AndroidInputLeasePolicy.decideRenew(false, true, true, true));
        assertEquals(AndroidInputLeasePolicy.RenewAction.REJECT_STALE_TOKEN,
            AndroidInputLeasePolicy.decideRenew(true, false, true, true));
        assertEquals(AndroidInputLeasePolicy.RenewAction.REJECT_LEASE_ID_MISMATCH,
            AndroidInputLeasePolicy.decideRenew(true, true, false, true));
        assertEquals(AndroidInputLeasePolicy.RenewAction.REJECT_HELD_BY_OTHER,
            AndroidInputLeasePolicy.decideRenew(true, true, true, false));
        assertEquals(AndroidInputLeasePolicy.RenewAction.RENEW,
            AndroidInputLeasePolicy.decideRenew(true, true, true, true));

        // Release parity
        assertEquals(AndroidInputLeasePolicy.ReleaseAction.NOOP_ALREADY_FREE,
            AndroidInputLeasePolicy.decideRelease(false, false, false, false, false));
        assertEquals(AndroidInputLeasePolicy.ReleaseAction.REJECT_STALE_TOKEN,
            AndroidInputLeasePolicy.decideRelease(true, true, false, true, true));
        assertEquals(AndroidInputLeasePolicy.ReleaseAction.REJECT_LEASE_ID_MISMATCH,
            AndroidInputLeasePolicy.decideRelease(true, true, true, false, true));
        assertEquals(AndroidInputLeasePolicy.ReleaseAction.REJECT_HELD_BY_OTHER,
            AndroidInputLeasePolicy.decideRelease(true, false, false, true, false));
        assertEquals(AndroidInputLeasePolicy.ReleaseAction.RELEASE,
            AndroidInputLeasePolicy.decideRelease(true, true, true, true, true));

        // Write access parity
        assertEquals(AndroidInputLeasePolicy.WriteAccessAction.REJECT_LOCAL_PAUSED,
            AndroidInputLeasePolicy.decideWriteAccess(true, true, true, false, true, true, false, true, true));
        assertEquals(AndroidInputLeasePolicy.WriteAccessAction.REJECT_EXPIRED,
            AndroidInputLeasePolicy.decideWriteAccess(false, false, false, false, false, false, false, false, false));
        assertEquals(AndroidInputLeasePolicy.WriteAccessAction.REJECT_STALE_TOKEN,
            AndroidInputLeasePolicy.decideWriteAccess(false, false, true, false, true, false, false, false, false));
        assertEquals(AndroidInputLeasePolicy.WriteAccessAction.AUTO_CLAIM,
            AndroidInputLeasePolicy.decideWriteAccess(false, false, true, false, false, false, false, false, false));
        assertEquals(AndroidInputLeasePolicy.WriteAccessAction.REJECT_READ_ONLY,
            AndroidInputLeasePolicy.decideWriteAccess(false, true, false, false, true, true, true, true, true));
        assertEquals(AndroidInputLeasePolicy.WriteAccessAction.REJECT_STALE_TOKEN,
            AndroidInputLeasePolicy.decideWriteAccess(false, true, false, false, true, false, false, true, true));
        assertEquals(AndroidInputLeasePolicy.WriteAccessAction.REJECT_LEASE_ID_MISMATCH,
            AndroidInputLeasePolicy.decideWriteAccess(false, true, false, false, true, true, false, false, true));
        assertEquals(AndroidInputLeasePolicy.WriteAccessAction.REJECT_HELD_BY_OTHER,
            AndroidInputLeasePolicy.decideWriteAccess(false, true, false, false, true, true, false, true, false));
        assertEquals(AndroidInputLeasePolicy.WriteAccessAction.ALLOW_WRITE,
            AndroidInputLeasePolicy.decideWriteAccess(false, true, false, false, true, true, false, true, true));
    }

    @Test
    public void inputLeasePolicyTableSwapDisablesTakeoverWithoutCodeChanges() {
        AndroidPolicyTable swapped = AndroidPolicyTable.fromJson("""
            {
              "normalizeMode": {"rows": [{"when": "true", "result": "read_only"}]},
              "claim": {"rows": [{"when": "hasActiveHolder && !sameHolder && takeover", "result": "REJECT_HELD_BY_OTHER"}, {"when": "true", "result": "GRANT_CLAIM"}]},
              "renew": {"rows": [{"when": "true", "result": "REJECT_EXPIRED"}]},
              "release": {"rows": [{"when": "true", "result": "REJECT_HELD_BY_OTHER"}]},
              "writeAccess": {"rows": [{"when": "true", "result": "REJECT_LOCAL_PAUSED"}]}
            }
            """);

        assertEquals(AndroidInputLeasePolicy.ClaimAction.GRANT_TAKEOVER,
            AndroidInputLeasePolicy.decideClaim(false, false, true, true, false, true));
        assertEquals(AndroidInputLeasePolicy.ClaimAction.REJECT_HELD_BY_OTHER,
            AndroidInputLeasePolicy.decideClaim(swapped, false, false, true, true, false, true));

        assertEquals("control", AndroidInputLeasePolicy.normalizeMode(false, "control"));
        assertEquals("read_only", AndroidInputLeasePolicy.normalizeMode(swapped, false, "control"));

        assertEquals(AndroidInputLeasePolicy.WriteAccessAction.ALLOW_WRITE,
            AndroidInputLeasePolicy.decideWriteAccess(false, true, false, false, true, true, false, true, true));
        assertEquals(AndroidInputLeasePolicy.WriteAccessAction.REJECT_LOCAL_PAUSED,
            AndroidInputLeasePolicy.decideWriteAccess(swapped, false, true, false, false, true, true, false, true, true));
    }

    @Test
    public void mediaHostPolicyCoversIceAudioRotationKeysRoutingWorkerAndIpc() {
        // ICE adaptation
        assertEquals(AndroidMediaHostPolicy.IceAdaptationAction.UPGRADE_LAN_RESTART_CAPTURE,
            AndroidMediaHostPolicy.decideIceAdaptation(false, true, false, false, false, true, true, false));
        assertEquals(AndroidMediaHostPolicy.IceAdaptationAction.UPGRADE_LAN_BITRATE_ONLY,
            AndroidMediaHostPolicy.decideIceAdaptation(false, true, false, false, false, true, false, false));
        assertEquals(AndroidMediaHostPolicy.IceAdaptationAction.UPGRADE_LAN_SENDER_ONLY,
            AndroidMediaHostPolicy.decideIceAdaptation(false, true, false, false, false, false, false, false));
        assertEquals(AndroidMediaHostPolicy.IceAdaptationAction.CLAMP_RELAY_RESTART_CAPTURE,
            AndroidMediaHostPolicy.decideIceAdaptation(false, false, false, true, false, true, false, true));
        assertEquals(AndroidMediaHostPolicy.IceAdaptationAction.CLAMP_RELAY_BITRATE_ONLY,
            AndroidMediaHostPolicy.decideIceAdaptation(false, false, false, true, false, true, false, false));
        assertEquals(AndroidMediaHostPolicy.IceAdaptationAction.CLAMP_RELAY_SENDER_ONLY,
            AndroidMediaHostPolicy.decideIceAdaptation(false, false, false, true, false, false, false, false));
        assertEquals(AndroidMediaHostPolicy.IceAdaptationAction.NOOP,
            AndroidMediaHostPolicy.decideIceAdaptation(true, true, false, true, false, true, true, true));

        // Audio route
        assertEquals("host-only", AndroidMediaHostPolicy.normalizeAudioRouteMode("host-only", true));
        assertEquals("remote-mute-host", AndroidMediaHostPolicy.normalizeAudioRouteMode("", true));
        assertEquals("both", AndroidMediaHostPolicy.normalizeAudioRouteMode("unknown", false));
        assertEquals(AndroidMediaHostPolicy.AudioRouteAction.HOST_ONLY,
            AndroidMediaHostPolicy.decideAudioRouteAction("host-only"));
        assertEquals(AndroidMediaHostPolicy.AudioRouteAction.BOTH,
            AndroidMediaHostPolicy.decideAudioRouteAction("both"));
        assertEquals(AndroidMediaHostPolicy.AudioRouteAction.REMOTE_MUTE_HOST,
            AndroidMediaHostPolicy.decideAudioRouteAction("remote-mute-host"));

        // Rotation & named keys
        assertEquals(0, AndroidMediaHostPolicy.resolveDisplayRotationDeg(0));
        assertEquals(90, AndroidMediaHostPolicy.resolveDisplayRotationDeg(1));
        assertEquals(180, AndroidMediaHostPolicy.resolveDisplayRotationDeg(2));
        assertEquals(270, AndroidMediaHostPolicy.resolveDisplayRotationDeg(3));
        assertEquals(Integer.valueOf(67), AndroidMediaHostPolicy.resolveNamedAndroidKeyCode("Backspace"));
        assertEquals(Integer.valueOf(66), AndroidMediaHostPolicy.resolveNamedAndroidKeyCode("Return"));
        assertEquals(Integer.valueOf(62), AndroidMediaHostPolicy.resolveNamedAndroidKeyCode(" "));
        assertNull(AndroidMediaHostPolicy.resolveNamedAndroidKeyCode("NonExistentKey"));

        // Control / input / CU / worker / IPC routing
        assertEquals(AndroidMediaHostPolicy.ControlMessageRoute.STREAM_START_V2,
            AndroidMediaHostPolicy.routeControlMessage("remote-window-stream-start-v2-request"));
        assertEquals(AndroidMediaHostPolicy.ControlMessageRoute.DESKTOP_ONLY_IGNORE,
            AndroidMediaHostPolicy.routeControlMessage("remote-window-shortcuts-save-request"));
        assertEquals(AndroidMediaHostPolicy.ControlMessageRoute.UNSUPPORTED,
            AndroidMediaHostPolicy.routeControlMessage("unknown-type"));
        assertEquals(AndroidMediaHostPolicy.InputEventRoute.GESTURE,
            AndroidMediaHostPolicy.routeInputEventKind("gesture"));
        assertEquals(AndroidMediaHostPolicy.InputEventRoute.UNSUPPORTED,
            AndroidMediaHostPolicy.routeInputEventKind("wheel"));
        assertEquals(AndroidMediaHostPolicy.CuStepRoute.TAP,
            AndroidMediaHostPolicy.routeCuStepKind("tap"));
        assertEquals(AndroidMediaHostPolicy.CuStepRoute.ACTION,
            AndroidMediaHostPolicy.routeCuStepKind("android-action"));
        assertEquals(AndroidMediaHostPolicy.CuStepRoute.UNSUPPORTED,
            AndroidMediaHostPolicy.routeCuStepKind("noop"));
        assertEquals("High/L4.2/VBR-or-CBR/low-latency", AndroidMediaHostPolicy.describeAvcEncoderTier(1));
        assertEquals("default/bare", AndroidMediaHostPolicy.describeAvcEncoderTier(99));
        assertEquals(AndroidMediaHostPolicy.WorkerCommandRoute.INJECT_INPUT,
            AndroidMediaHostPolicy.routeWorkerCommand("inject_input"));
        assertEquals(AndroidMediaHostPolicy.WorkerCommandRoute.UNKNOWN,
            AndroidMediaHostPolicy.routeWorkerCommand("nope"));
        assertEquals(AndroidMediaHostPolicy.IpcEndpointRoute.POST_UNLOCK,
            AndroidMediaHostPolicy.routeIpcEndpoint("POST", "/api/unlock"));
        assertEquals(AndroidMediaHostPolicy.IpcEndpointRoute.GET_WS,
            AndroidMediaHostPolicy.routeIpcEndpoint("GET", "/ws"));
        assertEquals(AndroidMediaHostPolicy.IpcEndpointRoute.NOT_FOUND,
            AndroidMediaHostPolicy.routeIpcEndpoint("DELETE", "/api/unlock"));
    }

    @Test
    public void mediaHostPolicyTableSwapChangesRoutingAndIceActions() {
        AndroidPolicyTable swapped = AndroidPolicyTable.fromJson("""
            {
              "iceAdaptation": {"rows": [{"when": "true", "result": "NOOP"}]},
              "audioRoute": {"rows": [{"when": "true", "result": "host-only"}]},
              "audioRouteAction": {"rows": [{"when": "true", "result": "HOST_ONLY"}]},
              "displayRotationDeg": {"rows": [{"when": "true", "result": 180}]},
              "namedAndroidKeyCode": {"rows": [{"when": "key == 'Enter'", "result": 99}, {"when": "true", "result": null}]},
              "controlMessageRoute": {"rows": [{"when": "true", "result": "UNSUPPORTED"}]},
              "inputEventRoute": {"rows": [{"when": "true", "result": "UNSUPPORTED"}]},
              "cuStepRoute": {"rows": [{"when": "true", "result": "UNSUPPORTED"}]},
              "workerTierDescription": {"rows": [{"when": "true", "result": "swapped-tier"}]},
              "workerCommandRoute": {"rows": [{"when": "true", "result": "UNKNOWN"}]},
              "ipcEndpointRoute": {"rows": [{"when": "true", "result": "NOT_FOUND"}]}
            }
            """);

        assertEquals(AndroidMediaHostPolicy.IceAdaptationAction.UPGRADE_LAN_RESTART_CAPTURE,
            AndroidMediaHostPolicy.decideIceAdaptation(false, true, false, false, false, true, true, false));
        assertEquals(AndroidMediaHostPolicy.IceAdaptationAction.NOOP,
            AndroidMediaHostPolicy.decideIceAdaptation(swapped, false, true, false, false, false, true, true, false));

        assertEquals("both", AndroidMediaHostPolicy.normalizeAudioRouteMode("both", false));
        assertEquals("host-only", AndroidMediaHostPolicy.normalizeAudioRouteMode(swapped, "both", false));
        assertEquals(AndroidMediaHostPolicy.AudioRouteAction.BOTH,
            AndroidMediaHostPolicy.decideAudioRouteAction("both"));
        assertEquals(AndroidMediaHostPolicy.AudioRouteAction.HOST_ONLY,
            AndroidMediaHostPolicy.decideAudioRouteAction(swapped, "both"));

        assertEquals(90, AndroidMediaHostPolicy.resolveDisplayRotationDeg(1));
        assertEquals(180, AndroidMediaHostPolicy.resolveDisplayRotationDeg(swapped, 1));
        assertEquals(Integer.valueOf(66), AndroidMediaHostPolicy.resolveNamedAndroidKeyCode("Enter"));
        assertEquals(Integer.valueOf(99), AndroidMediaHostPolicy.resolveNamedAndroidKeyCode(swapped, "Enter"));

        assertEquals(AndroidMediaHostPolicy.ControlMessageRoute.STREAM_START_V2,
            AndroidMediaHostPolicy.routeControlMessage("remote-window-stream-start-v2-request"));
        assertEquals(AndroidMediaHostPolicy.ControlMessageRoute.UNSUPPORTED,
            AndroidMediaHostPolicy.routeControlMessage(swapped, "remote-window-stream-start-v2-request"));
        assertEquals(AndroidMediaHostPolicy.IpcEndpointRoute.GET_STATUS,
            AndroidMediaHostPolicy.routeIpcEndpoint("GET", "/api/status"));
        assertEquals(AndroidMediaHostPolicy.IpcEndpointRoute.NOT_FOUND,
            AndroidMediaHostPolicy.routeIpcEndpoint(swapped, "GET", "/api/status"));
        assertEquals("swapped-tier", AndroidMediaHostPolicy.describeAvcEncoderTier(swapped, 1));
        assertEquals(AndroidMediaHostPolicy.WorkerCommandRoute.UNKNOWN,
            AndroidMediaHostPolicy.routeWorkerCommand(swapped, "ping"));
    }
}
