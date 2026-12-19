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
            > AndroidRouteDecisionEngine.routeBandwidthRank("tailscale"));
        assertEquals(AndroidRouteDecisionEngine.routeBandwidthRank("tailscale"),
            AndroidRouteDecisionEngine.routeBandwidthRank("rtc-direct"));
        assertTrue(AndroidRouteDecisionEngine.routeBandwidthRank("rtc-direct")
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
}
