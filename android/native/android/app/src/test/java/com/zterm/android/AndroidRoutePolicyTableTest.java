package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.fail;

import java.util.Collections;
import java.util.List;
import org.json.JSONObject;
import org.junit.Test;

public final class AndroidRoutePolicyTableTest {
    private static AndroidConnectionServiceTarget.Builder target() {
        return new AndroidConnectionServiceTarget.Builder()
            .targetKey("mac-studio")
            .bridgeHost("100.66.1.82")
            .bridgePort(3333);
    }

    @Test
    public void networkRetireTableCoversGenerationAndNetworkTransitions() {
        assertEquals(AndroidRouteDecisionEngine.NetworkRetireAction.IMMEDIATE_RECONNECT_FROM_BACKOFF,
            AndroidRouteDecisionEngine.decideNetworkRetireAction(
                "default-network-changed", false, true, true, true));
        assertEquals(AndroidRouteDecisionEngine.NetworkRetireAction.START_OR_CONTINUE_IDLE,
            AndroidRouteDecisionEngine.decideNetworkRetireAction(
                "vpn-overlay-added", false, false, true, true));
        assertEquals(AndroidRouteDecisionEngine.NetworkRetireAction.FAIL_AND_IMMEDIATE_RECONNECT,
            AndroidRouteDecisionEngine.decideNetworkRetireAction(
                "default-network-changed", true, false, true, true));
        assertEquals(AndroidRouteDecisionEngine.NetworkRetireAction.FAIL_AND_PARK_OFFLINE,
            AndroidRouteDecisionEngine.decideNetworkRetireAction(
                "default-network-lost", true, false, true, false));
        assertEquals(AndroidRouteDecisionEngine.NetworkRetireAction.FAIL_AND_SCHEDULE_BACKOFF,
            AndroidRouteDecisionEngine.decideNetworkRetireAction(
                "default-network-lost", true, false, true, false, true));
        assertEquals(AndroidRouteDecisionEngine.NetworkRetireAction.FAIL_AND_SCHEDULE_BACKOFF,
            AndroidRouteDecisionEngine.decideNetworkRetireAction(
                "default-network-lost", true, false, true, true));
    }

    @Test
    public void sendAdmissionAndMuxErrorTablesPreservePriorityOrder() {
        assertEquals(AndroidRouteDecisionEngine.SendAdmissionAction.REJECT_TARGET_STOPPED,
            AndroidRouteDecisionEngine.decideSendAdmission(
                100L, true, true, false, false, false, true, true, true, false, true, false, false, true, 0L));
        assertEquals(AndroidRouteDecisionEngine.SendAdmissionAction.REJECT_CHANNEL_NOT_OPEN,
            AndroidRouteDecisionEngine.decideSendAdmission(
                100L, false, true, false, false, false, true, true, true, false, true, false, false, true, 0L));
        assertEquals(AndroidRouteDecisionEngine.SendAdmissionAction.HOLD_UNREADY_INPUT,
            AndroidRouteDecisionEngine.decideSendAdmission(
                100L, false, false, true, true, true, false, true, true, false, true, false, false, true, 0L));
        assertEquals(AndroidRouteDecisionEngine.SendAdmissionAction.BYPASS_PARKED_BULK_ON_CONTROL,
            AndroidRouteDecisionEngine.decideSendAdmission(
                100L, false, false, true, true, true, true, true, true, false, false, true, true, true, 99L));
        assertEquals(AndroidRouteDecisionEngine.SendAdmissionAction.ENQUEUE_DEFERRED,
            AndroidRouteDecisionEngine.decideSendAdmission(
                100L, false, false, true, true, true, true, true, true, false, false, false, false, true, 0L));
        assertEquals(AndroidRouteDecisionEngine.SendAdmissionAction.ENQUEUE_PENDING,
            AndroidRouteDecisionEngine.decideSendAdmission(
                100L, false, false, true, true, false, true, false, false, false, true, false, false, false, 0L));

        assertEquals(AndroidRouteDecisionEngine.MuxErrorDisposition.TRANSPORT_VERSION_FAILURE,
            AndroidRouteDecisionEngine.decideMuxErrorDisposition("mux_version_unsupported"));
        assertEquals(AndroidRouteDecisionEngine.MuxErrorDisposition.AUTH_FAILURE,
            AndroidRouteDecisionEngine.decideMuxErrorDisposition("unauthorized"));
        assertEquals(AndroidRouteDecisionEngine.MuxErrorDisposition.PUBLISH_SERVER_FRAME,
            AndroidRouteDecisionEngine.decideMuxErrorDisposition("other"));
        assertEquals(AndroidRouteDecisionEngine.MuxErrorDisposition.PUBLISH_SERVER_FRAME,
            AndroidRouteDecisionEngine.decideMuxErrorDisposition(null));
    }

    @Test
    public void sendRetryAndRtcDrainTablesPreserveAllActions() {
        assertEquals(AndroidRouteDecisionEngine.SendRetryPrecheckAction.DROP_DEFERRED_FOR_CHANNEL,
            AndroidRouteDecisionEngine.decideSendRetryPrecheck(
                false, true, true, false, true, true, false, false, 0L, 100L, 50L));
        assertEquals(AndroidRouteDecisionEngine.SendRetryPrecheckAction.PARK_FOR_RECONNECT_CURRENT_EPOCH,
            AndroidRouteDecisionEngine.decideSendRetryPrecheck(
                false, true, false, false, true, true, false, false, 0L, 100L, 50L));
        assertEquals(AndroidRouteDecisionEngine.SendRetryPrecheckAction.DEFER_HIGH_WATER_CONGESTION,
            AndroidRouteDecisionEngine.decideSendRetryPrecheck(
                false, false, false, false, true, true, false, false, 100L, 100L, 50L));
        assertEquals(AndroidRouteDecisionEngine.SendRetryPrecheckAction.DEFER_DRAINING_ABOVE_LOW_WATER,
            AndroidRouteDecisionEngine.decideSendRetryPrecheck(
                false, false, false, false, true, true, true, false, 60L, 100L, 50L));
        assertEquals(AndroidRouteDecisionEngine.SendRetryPrecheckAction.SEND_AND_CLEAR_DRAINING,
            AndroidRouteDecisionEngine.decideSendRetryPrecheck(
                false, false, false, false, true, true, true, false, 50L, 100L, 50L));
        assertEquals(AndroidRouteDecisionEngine.SendRetryPrecheckAction.SEND_NOW,
            AndroidRouteDecisionEngine.decideSendRetryPrecheck(
                false, false, false, false, true, false, false, false, 10L, 100L, 50L));

        assertEquals(AndroidRouteDecisionEngine.RtcFlowDrainAction.UNSTALL_CLEAR_DRAIN_AND_RESUME,
            AndroidRouteDecisionEngine.decideRtcFlowDrain(true, 120L, 99L, true, 50L, false, 100L, 50L));
        assertEquals(AndroidRouteDecisionEngine.RtcFlowDrainAction.UNSTALL_CLEAR_DRAIN_HOLD_RETRY,
            AndroidRouteDecisionEngine.decideRtcFlowDrain(true, 120L, 99L, true, 40L, true, 100L, 50L));
        assertEquals(AndroidRouteDecisionEngine.RtcFlowDrainAction.CLEAR_DRAIN_ONLY,
            AndroidRouteDecisionEngine.decideRtcFlowDrain(false, 80L, 120L, true, 50L, false, 100L, 50L));
        assertEquals(AndroidRouteDecisionEngine.RtcFlowDrainAction.KEEP_CURRENT_FLOW_STATE,
            AndroidRouteDecisionEngine.decideRtcFlowDrain(false, 80L, 120L, false, 80L, false, 100L, 50L));
    }

    @Test
    public void hostResolutionTableCoversEveryRoutePath() {
        AndroidConnectionServiceTarget full = new AndroidConnectionServiceTarget.Builder()
            .targetKey("mac-studio")
            .bridgeHost("100.66.1.82")
            .bridgePort(3333)
            .lanHost("192.168.0.3")
            .lanHosts(List.of("192.168.0.9"))
            .tailscaleHost("100.66.1.82")
            .ipv4Host("1.2.3.4")
            .ipv6Host("fd7a::1")
            .relayHostId("relay-1")
            .build();
        int network = (192 << 24) | (168 << 16);
        List<int[]> subnets = Collections.singletonList(new int[]{network, 0xffffff00});
        assertEquals("192.168.0.9",
            AndroidRouteDecisionEngine.hostFor(full, AndroidConnectionServiceRoutePolicy.auto(),
                AndroidConnectionServiceRoutePolicy.Path.LAN, subnets));
        assertNull(AndroidRouteDecisionEngine.hostFor(full, AndroidConnectionServiceRoutePolicy.auto(),
            AndroidConnectionServiceRoutePolicy.Path.LAN, Collections.emptyList()));
        assertEquals("192.168.0.3",
            AndroidRouteDecisionEngine.hostFor(full, AndroidConnectionServiceRoutePolicy.manual(
                AndroidConnectionServiceRoutePolicy.Path.LAN),
                AndroidConnectionServiceRoutePolicy.Path.LAN, Collections.emptyList()));
        assertEquals("100.66.1.82",
            AndroidRouteDecisionEngine.hostFor(full, AndroidConnectionServiceRoutePolicy.auto(),
                AndroidConnectionServiceRoutePolicy.Path.TAILSCALE, Collections.emptyList()));
        assertEquals("1.2.3.4",
            AndroidRouteDecisionEngine.hostFor(full, AndroidConnectionServiceRoutePolicy.auto(),
                AndroidConnectionServiceRoutePolicy.Path.IPV4, Collections.emptyList()));
        assertEquals("fd7a::1",
            AndroidRouteDecisionEngine.hostFor(full, AndroidConnectionServiceRoutePolicy.auto(),
                AndroidConnectionServiceRoutePolicy.Path.IPV6, Collections.emptyList()));
        assertEquals("100.66.1.82",
            AndroidRouteDecisionEngine.hostFor(full, AndroidConnectionServiceRoutePolicy.auto(),
                AndroidConnectionServiceRoutePolicy.Path.RTC_RELAY, Collections.emptyList()));
        assertNull(AndroidRouteDecisionEngine.hostFor(full, AndroidConnectionServiceRoutePolicy.auto(),
            AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT, Collections.emptyList()));

        AndroidConnectionServiceTarget privateBridge = new AndroidConnectionServiceTarget.Builder()
            .targetKey("private-bridge")
            .bridgeHost("192.168.1.5")
            .bridgePort(3333)
            .build();
        assertNull(AndroidRouteDecisionEngine.hostFor(privateBridge, AndroidConnectionServiceRoutePolicy.auto(),
            AndroidConnectionServiceRoutePolicy.Path.IPV4, Collections.emptyList()));
        assertEquals("192.168.1.5",
            AndroidRouteDecisionEngine.hostFor(privateBridge, AndroidConnectionServiceRoutePolicy.manual(
                AndroidConnectionServiceRoutePolicy.Path.IPV4),
                AndroidConnectionServiceRoutePolicy.Path.IPV4, Collections.emptyList()));
    }

    @Test
    public void routePolicyWireJsonUsesDeclarativeModeAndPathTables() throws Exception {
        AndroidConnectionServiceRoutePolicy manual = AndroidConnectionServiceRoutePolicy.fromJson(
            new JSONObject("{\"mode\":\"manual\",\"path\":\"tailscale\"}"));
        assertEquals(AndroidConnectionServiceRoutePolicy.Mode.MANUAL, manual.mode);
        assertEquals(AndroidConnectionServiceRoutePolicy.Path.TAILSCALE, manual.path);
        assertEquals("tailscale", manual.toJson().getString("path"));
        AndroidConnectionServiceRoutePolicy auto = AndroidConnectionServiceRoutePolicy.fromJson(
            new JSONObject("{\"mode\":\"auto\"}"));
        assertEquals(AndroidConnectionServiceRoutePolicy.Mode.AUTO, auto.mode);
        try {
            AndroidConnectionServiceRoutePolicy.fromJson(new JSONObject("{\"mode\":\"bogus\"}"));
            fail("unknown mode must fail closed");
        } catch (IllegalArgumentException expected) {
            // expected
        }
    }
}
