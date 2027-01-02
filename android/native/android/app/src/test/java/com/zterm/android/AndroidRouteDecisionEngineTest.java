package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Collections;
import java.util.List;
import org.junit.Test;

public final class AndroidRouteDecisionEngineTest {

    @Test
    public void bandwidthRankOrdersLanAbovePublicAboveDirectP2pAboveRelay() {
        assertTrue(AndroidRouteDecisionEngine.routeBandwidthRank("lan")
            > AndroidRouteDecisionEngine.routeBandwidthRank("ipv6"));
        assertEquals(AndroidRouteDecisionEngine.routeBandwidthRank("ipv6"),
            AndroidRouteDecisionEngine.routeBandwidthRank("ipv4"));
        assertTrue(AndroidRouteDecisionEngine.routeBandwidthRank("ipv4")
            > AndroidRouteDecisionEngine.routeBandwidthRank("rtc-direct"));
        assertTrue(AndroidRouteDecisionEngine.routeBandwidthRank("rtc-direct")
            > AndroidRouteDecisionEngine.routeBandwidthRank("tailscale"));
        assertTrue(AndroidRouteDecisionEngine.routeBandwidthRank("tailscale")
            > AndroidRouteDecisionEngine.routeBandwidthRank("ws-relay"));
        assertTrue(AndroidRouteDecisionEngine.routeBandwidthRank("ws-relay")
            > AndroidRouteDecisionEngine.routeBandwidthRank("rtc-relay"));
    }

    @Test
    public void profileStoreRetainsVerifiedRouteAndExpiresFailuresByEpochOrTtl() {
        AndroidRouteProfileStore store = new AndroidRouteProfileStore();
        long t0 = 10_000L;

        store.recordFailure("mac-studio", "rtc-direct", 1L, t0);
        assertTrue(store.hasRecentFailure("mac-studio", "rtc-direct", 1L, t0 + 5_000L));
        assertFalse(store.hasRecentFailure("mac-studio", "rtc-direct", 2L, t0 + 5_000L));
        assertFalse(store.hasRecentFailure("mac-studio", "rtc-direct", 1L,
            t0 + AndroidRouteProfileStore.ROUTE_FAILURE_TTL_MS + 1L));

        store.recordSuccess("mac-studio", "rtc-relay", "relay://mac", 42L, 1L, t0 + 1_000L);
        assertTrue(AndroidRouteDecisionEngine.shouldFastPathRelay(store, "mac-studio", 1L, t0 + 2_000L));
        assertFalse(AndroidRouteDecisionEngine.shouldFastPathRelay(store, "mac-studio", 2L, t0 + 2_000L));

        store.recordSuccess("mac-studio", "lan", "ws://192.168.0.3:3333", 4L, 1L, t0 + 3_000L);
        AndroidRouteProfileStore.RouteProfile profile = store.readProfile("mac-studio");
        assertNotNull(profile);
        assertEquals("lan", profile.lastGoodPath);
        assertEquals(4L, profile.lastRttMs);
        assertFalse(AndroidRouteDecisionEngine.shouldFastPathRelay(store, "mac-studio", 1L, t0 + 4_000L));
    }

    @Test
    public void sameSubnetLanHostMatchesLocalSubnetAndSkipsUnrelatedSubnet() {
        // 192.168.0.0/24
        int network = (192 << 24) | (168 << 16);
        int mask = 0xffffff00;
        List<int[]> subnets = Collections.singletonList(new int[]{network, mask});

        AndroidConnectionServiceTarget matching = new AndroidConnectionServiceTarget.Builder()
            .targetKey("mac-studio")
            .bridgeHost("100.66.1.82")
            .bridgePort(3333)
            .lanHost("192.168.0.3")
            .build();
        assertEquals("192.168.0.3",
            AndroidRouteDecisionEngine.resolveSameSubnetLanHost(matching, subnets));

        AndroidConnectionServiceTarget otherSubnet = new AndroidConnectionServiceTarget.Builder()
            .targetKey("win-box")
            .bridgeHost("100.75.122.121")
            .bridgePort(3333)
            .lanHost("192.168.99.120")
            .build();
        assertNull(AndroidRouteDecisionEngine.resolveSameSubnetLanHost(otherSubnet, subnets));
    }

    @Test
    public void upgradeProbeSkipsRecentlyFailedRoutesAndHealthyLan() {
        AndroidRouteProfileStore store = new AndroidRouteProfileStore();
        long t0 = 50_000L;
        store.recordFailure("mac-studio", "tailscale", 3L, t0);

        assertFalse(AndroidRouteDecisionEngine.shouldProbeUpgrade(
            "rtc-relay", 90L, "tailscale", store, "mac-studio", 3L, t0 + 1_000L));
        assertTrue(AndroidRouteDecisionEngine.shouldProbeUpgrade(
            "rtc-relay", 90L, "lan", store, "mac-studio", 3L, t0 + 1_000L));
        assertFalse(AndroidRouteDecisionEngine.shouldProbeUpgrade(
            "lan", 12L, "ipv4", store, "mac-studio", 3L, t0 + 1_000L));
        assertTrue(AndroidRouteDecisionEngine.shouldProbeUpgrade(
            "tailscale", 40L, "rtc-direct", store, "mac-studio", 3L, t0 + 1_000L));
        assertFalse(AndroidRouteDecisionEngine.shouldProbeUpgrade(
            "rtc-direct", 40L, "tailscale", store, "mac-studio", 3L, t0 + 1_000L));
    }

    @Test
    public void routeCommitPreferenceHoldsLowerRankForInFlightHigherRankWebRtc() {
        int tailscaleRank = AndroidRouteDecisionEngine.routeBandwidthRank("tailscale");
        int rtcDirectRank = AndroidRouteDecisionEngine.routeBandwidthRank("rtc-direct");
        int rtcRelayRank = AndroidRouteDecisionEngine.routeBandwidthRank("rtc-relay");

        assertEquals(
            AndroidRouteDecisionEngine.RouteCommitAction.HOLD_FOR_HIGHER_RANK,
            AndroidRouteDecisionEngine.decideRouteCommitPreference(tailscaleRank, rtcDirectRank, true, 0L));
        assertEquals(
            AndroidRouteDecisionEngine.RouteCommitAction.HOLD_FOR_HIGHER_RANK,
            AndroidRouteDecisionEngine.decideRouteCommitPreference(tailscaleRank, rtcDirectRank, true, 1_199L));
        assertEquals(
            AndroidRouteDecisionEngine.RouteCommitAction.COMMIT_NOW,
            AndroidRouteDecisionEngine.decideRouteCommitPreference(tailscaleRank, rtcDirectRank, true, 1_200L));
        assertEquals(
            AndroidRouteDecisionEngine.RouteCommitAction.COMMIT_NOW,
            AndroidRouteDecisionEngine.decideRouteCommitPreference(tailscaleRank, rtcDirectRank, false, 0L));
        assertEquals(
            AndroidRouteDecisionEngine.RouteCommitAction.COMMIT_NOW,
            AndroidRouteDecisionEngine.decideRouteCommitPreference(tailscaleRank, rtcRelayRank, true, 0L));
        assertEquals(
            AndroidRouteDecisionEngine.RouteCommitAction.COMMIT_NOW,
            AndroidRouteDecisionEngine.decideRouteCommitPreference(rtcDirectRank, rtcDirectRank, true, 0L));
    }

    @Test
    public void foregroundResumeTableCoversBackoffSilentOpenPendingAndNonOpenStates() {
        assertEquals(
            AndroidRouteDecisionEngine.ForegroundResumeAction.WAKE_BACKOFF_RECONNECT,
            AndroidRouteDecisionEngine.decideForegroundResumeAction(
                AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT, false, false, false));
        assertEquals(
            AndroidRouteDecisionEngine.ForegroundResumeAction.WAKE_BACKOFF_RECONNECT,
            AndroidRouteDecisionEngine.decideForegroundResumeAction(
                AndroidConnectionServiceSnapshot.State.CONNECTING, true, false, false));
        assertEquals(
            AndroidRouteDecisionEngine.ForegroundResumeAction.SEND_FAST_LIVENESS_PROBE,
            AndroidRouteDecisionEngine.decideForegroundResumeAction(
                AndroidConnectionServiceSnapshot.State.MUX_READY, false, true, false));
        assertEquals(
            AndroidRouteDecisionEngine.ForegroundResumeAction.SEND_FAST_LIVENESS_PROBE,
            AndroidRouteDecisionEngine.decideForegroundResumeAction(
                AndroidConnectionServiceSnapshot.State.HEALTHY, false, true, false));
        assertEquals(
            AndroidRouteDecisionEngine.ForegroundResumeAction.KEEP_ACTIVE,
            AndroidRouteDecisionEngine.decideForegroundResumeAction(
                AndroidConnectionServiceSnapshot.State.MUX_READY, false, false, false));
        assertEquals(
            AndroidRouteDecisionEngine.ForegroundResumeAction.KEEP_ACTIVE,
            AndroidRouteDecisionEngine.decideForegroundResumeAction(
                AndroidConnectionServiceSnapshot.State.HEALTHY, false, true, true));
        assertEquals(
            AndroidRouteDecisionEngine.ForegroundResumeAction.NOOP,
            AndroidRouteDecisionEngine.decideForegroundResumeAction(
                AndroidConnectionServiceSnapshot.State.CONNECTING, false, true, false));
        assertEquals(
            AndroidRouteDecisionEngine.ForegroundResumeAction.NOOP,
            AndroidRouteDecisionEngine.decideForegroundResumeAction(
                AndroidConnectionServiceSnapshot.State.IDLE, false, true, false));
    }

    @Test
    public void networkTransitionProbeTableCoversVpnAndHardNetworkTransitions() {
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.SOFT_PROBE_KEEP_ALIVE,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "vpn-overlay-added", AndroidConnectionServiceSnapshot.State.MUX_READY, true, true));
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.SOFT_PROBE_KEEP_ALIVE,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "vpn-overlay-removed", AndroidConnectionServiceSnapshot.State.CHANNELS_READY, true, true));
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.SOFT_PROBE_KEEP_ALIVE,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "vpn-overlay-added", AndroidConnectionServiceSnapshot.State.HEALTHY, true, true));
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.RETIRE_IMMEDIATELY,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "vpn-overlay-added", AndroidConnectionServiceSnapshot.State.CONNECTING, true, true));
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.RETIRE_IMMEDIATELY,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "vpn-overlay-added", AndroidConnectionServiceSnapshot.State.MUX_READY, false, true));
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.RETIRE_IMMEDIATELY,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "default-network-changed", AndroidConnectionServiceSnapshot.State.HEALTHY, true, true));
        for (String directIpPath : new String[]{"lan", "ipv4", "ipv6"}) {
            assertEquals(
                AndroidRouteDecisionEngine.NetworkTransitionAction.SOFT_PROBE_KEEP_ALIVE,
                AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                    "default-network-changed", AndroidConnectionServiceSnapshot.State.HEALTHY, true, true, directIpPath));
        }
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.RETIRE_IMMEDIATELY,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "default-network-changed", AndroidConnectionServiceSnapshot.State.HEALTHY, true, true, "tailscale"));
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.RETIRE_IMMEDIATELY,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "default-network-changed", AndroidConnectionServiceSnapshot.State.HEALTHY, true, true, "rtc-relay"));
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.RETIRE_IMMEDIATELY,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "default-network-lost", AndroidConnectionServiceSnapshot.State.HEALTHY, true, true));
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.SOFT_PROBE_KEEP_ALIVE,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "default-network-lost", AndroidConnectionServiceSnapshot.State.MUX_READY, true, true, "lan"));
        for (String directIpPath : new String[]{"ipv4", "ipv6"}) {
            assertEquals(
                AndroidRouteDecisionEngine.NetworkTransitionAction.SOFT_PROBE_KEEP_ALIVE,
                AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                    "default-network-lost", AndroidConnectionServiceSnapshot.State.HEALTHY, true, true, directIpPath));
        }
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.RETIRE_IMMEDIATELY,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "default-network-lost", AndroidConnectionServiceSnapshot.State.HEALTHY, true, true, "tailscale"));
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.RETIRE_IMMEDIATELY,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "default-network-lost", AndroidConnectionServiceSnapshot.State.HEALTHY, true, true, "rtc-relay"));
        assertEquals(
            AndroidRouteDecisionEngine.NetworkTransitionAction.RETIRE_IMMEDIATELY,
            AndroidRouteDecisionEngine.decideNetworkTransitionAction(
                "default-network-lost", AndroidConnectionServiceSnapshot.State.CONNECTING, true, true, "lan"));
    }

    @Test
    public void networkFingerprintTableMapsAllTransportsAndVpnCombinations() {
        assertEquals("unknown", AndroidRouteDecisionEngine.resolveNetworkFingerprint(
            false, false, false, false, false));
        assertEquals("wifi", AndroidRouteDecisionEngine.resolveNetworkFingerprint(
            true, true, false, false, false));
        assertEquals("wifi+vpn", AndroidRouteDecisionEngine.resolveNetworkFingerprint(
            true, true, false, false, true));
        assertEquals("cellular", AndroidRouteDecisionEngine.resolveNetworkFingerprint(
            true, false, true, false, false));
        assertEquals("cellular+vpn", AndroidRouteDecisionEngine.resolveNetworkFingerprint(
            true, false, true, false, true));
        assertEquals("ethernet", AndroidRouteDecisionEngine.resolveNetworkFingerprint(
            true, false, false, true, false));
        assertEquals("ethernet+vpn", AndroidRouteDecisionEngine.resolveNetworkFingerprint(
            true, false, false, true, true));
        assertEquals("unknown", AndroidRouteDecisionEngine.resolveNetworkFingerprint(
            true, false, false, false, false));
    }

    @Test
    public void profileStoreRecallsWinningRouteByNetworkFingerprintWithEpochIsolatedFailures() {
        AndroidRouteProfileStore store = new AndroidRouteProfileStore();
        long t0 = 100_000L;

        // On cellular+vpn (epoch 1), rtc-direct failed and rtc-relay won.
        store.recordFailure("mac-studio", "rtc-direct", 1L, t0);
        store.recordSuccess("mac-studio", "rtc-relay", "relay://mac", 55L, 1L, t0 + 500L, "cellular+vpn");

        // User moves to home wifi (epoch 2) where lan wins and overwrites the latest profile.
        store.recordSuccess("mac-studio", "lan", "ws://192.168.0.3:3333", 4L, 2L, t0 + 2_000L, "wifi");
        assertEquals("lan", store.readProfile("mac-studio").lastGoodPath);
        assertEquals("lan", store.readProfile("mac-studio", "wifi").lastGoodPath);
        assertFalse(AndroidRouteDecisionEngine.shouldFastPathRelay(
            store, "mac-studio", 2L, t0 + 2_500L, "wifi"));

        // Returning to cellular+vpn on a brand-new epoch (epoch 3) recalls rtc-relay immediately,
        // while failure cooldown remains strictly isolated to epoch 1.
        AndroidRouteProfileStore.RouteProfile recalled = store.readProfile("mac-studio", "cellular+vpn");
        assertNotNull(recalled);
        assertEquals("rtc-relay", recalled.lastGoodPath);
        assertEquals("cellular+vpn", recalled.networkFingerprint);
        assertFalse(store.hasRecentFailure("mac-studio", "rtc-direct", 3L, t0 + 3_000L));
        assertTrue(AndroidRouteDecisionEngine.shouldFastPathRelay(
            store, "mac-studio", 3L, t0 + 3_000L, "cellular+vpn"));
        assertFalse(AndroidRouteDecisionEngine.shouldFastPathRelay(
            store, "mac-studio", 3L, t0 + 3_000L));

        // Unknown fingerprint never leaks another network's cached profile.
        assertNull(store.readProfile("mac-studio", "unknown"));
        assertNull(store.readProfile("mac-studio", null));
        assertNull(store.readProfile("mac-studio", "ethernet"));
    }

    @Test
    public void targetRecoveryAndForegroundResumeStaleConnectingTables() {
        // targetRecovery matrix
        assertEquals(AndroidRouteDecisionEngine.TargetRecoveryAction.NOOP,
            AndroidRouteDecisionEngine.decideTargetRecoveryAction(
                AndroidConnectionServiceSnapshot.State.AUTHENTICATION_ERROR, false, true, true, false));
        assertEquals(AndroidRouteDecisionEngine.TargetRecoveryAction.FORCE_ROTATE_NOW,
            AndroidRouteDecisionEngine.decideTargetRecoveryAction(
                AndroidConnectionServiceSnapshot.State.HEALTHY, false, true, false, false));
        assertEquals(AndroidRouteDecisionEngine.TargetRecoveryAction.FORCE_ROTATE_NOW,
            AndroidRouteDecisionEngine.decideTargetRecoveryAction(
                AndroidConnectionServiceSnapshot.State.CONNECTING, false, true, false, false));
        assertEquals(AndroidRouteDecisionEngine.TargetRecoveryAction.FORCE_ROTATE_NOW,
            AndroidRouteDecisionEngine.decideTargetRecoveryAction(
                AndroidConnectionServiceSnapshot.State.CONNECTING, false, false, true, false));
        assertEquals(AndroidRouteDecisionEngine.TargetRecoveryAction.NOOP,
            AndroidRouteDecisionEngine.decideTargetRecoveryAction(
                AndroidConnectionServiceSnapshot.State.CONNECTING, false, false, false, false));
        assertEquals(AndroidRouteDecisionEngine.TargetRecoveryAction.WAKE_BACKOFF_RECONNECT,
            AndroidRouteDecisionEngine.decideTargetRecoveryAction(
                AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT, false, false, false, false));
        assertEquals(AndroidRouteDecisionEngine.TargetRecoveryAction.START_OR_CONTINUE,
            AndroidRouteDecisionEngine.decideTargetRecoveryAction(
                AndroidConnectionServiceSnapshot.State.IDLE, false, false, false, false));
        assertEquals(AndroidRouteDecisionEngine.TargetRecoveryAction.START_OR_CONTINUE,
            AndroidRouteDecisionEngine.decideTargetRecoveryAction(
                AndroidConnectionServiceSnapshot.State.TERMINAL_ERROR, false, false, false, false));
        assertEquals(AndroidRouteDecisionEngine.TargetRecoveryAction.SEND_FAST_LIVENESS_PROBE,
            AndroidRouteDecisionEngine.decideTargetRecoveryAction(
                AndroidConnectionServiceSnapshot.State.HEALTHY, false, false, false, false));
        assertEquals(AndroidRouteDecisionEngine.TargetRecoveryAction.NOOP,
            AndroidRouteDecisionEngine.decideTargetRecoveryAction(
                AndroidConnectionServiceSnapshot.State.HEALTHY, false, false, false, true));

        // foregroundResume stale connecting vs fresh connecting
        assertEquals(AndroidRouteDecisionEngine.ForegroundResumeAction.RETIRE_STALE_CONNECTING,
            AndroidRouteDecisionEngine.decideForegroundResumeAction(
                AndroidConnectionServiceSnapshot.State.CONNECTING, false, false, false, true));
        assertEquals(AndroidRouteDecisionEngine.ForegroundResumeAction.NOOP,
            AndroidRouteDecisionEngine.decideForegroundResumeAction(
                AndroidConnectionServiceSnapshot.State.CONNECTING, false, false, false, false));
    }

    @Test
    public void recoverTargetCommandRoundTripsThroughJsonCodec() throws Exception {
        AndroidConnectionCommand cmd = AndroidConnectionCommand.recoverTarget("daemon=mac-studio", "force-reconnect", true);
        AndroidConnectionCommand decoded = AndroidConnectionCommand.fromJson(cmd.toJson());
        assertEquals(AndroidConnectionCommand.Type.RECOVER_TARGET, decoded.type);
        assertEquals("daemon=mac-studio", decoded.targetKey);
        assertEquals("force-reconnect", decoded.reason);
        assertTrue(decoded.forceReset);

        AndroidConnectionCommand defaultForce = AndroidConnectionCommand.fromJson(
            new org.json.JSONObject().put("type", "recover-target").put("targetKey", "daemon=win"));
        assertEquals(AndroidConnectionCommand.Type.RECOVER_TARGET, defaultForce.type);
        assertEquals("ui-recover", defaultForce.reason);
        assertFalse(defaultForce.forceReset);
    }
}
