// @policy-table
package com.zterm.android;

import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Single pure table-driven decision owner for Android route priority, LAN subnet
 * matching, target host resolution, network retirement, mux-error disposition,
 * and dual-lane send queue admission.
 *
 * All decisions are declared in the JSON policy tables below and evaluated by
 * {@link AndroidPolicyTable}; this class only projects typed inputs into facts
 * and maps returned actions back to typed enums.
 */
final class AndroidRouteDecisionEngine {
    static final long RTT_TIE_BREAK_MIN_ADVANTAGE_MS = 20L;

    enum NetworkRetireAction {
        IMMEDIATE_RECONNECT_FROM_BACKOFF,
        START_OR_CONTINUE_IDLE,
        FAIL_AND_IMMEDIATE_RECONNECT,
        FAIL_AND_PARK_OFFLINE,
        FAIL_AND_SCHEDULE_BACKOFF
    }

    enum NetworkTransitionAction {
        SOFT_PROBE_KEEP_ALIVE,
        RETIRE_IMMEDIATELY
    }

    enum SendAdmissionAction {
        REJECT_TARGET_STOPPED,
        REJECT_CHANNEL_NOT_OPEN,
        HOLD_UNREADY_INPUT,
        ATTEMPT_IMMEDIATE,
        BYPASS_PARKED_BULK_ON_CONTROL,
        REJECT_TARGET_FRAME_PENDING,
        ENQUEUE_DEFERRED,
        ENQUEUE_PENDING
    }

    enum MuxErrorDisposition { TRANSPORT_VERSION_FAILURE, AUTH_FAILURE, PUBLISH_SERVER_FRAME }

    public enum SendRetryPrecheckAction {
        DROP_DEFERRED_FOR_CHANNEL, PARK_FOR_RECONNECT_CURRENT_EPOCH, PARK_FOR_RECONNECT_RETRY_EPOCH,
        HOLD_UNREADY_INPUT, DEFER_HIGH_WATER_CONGESTION, DEFER_DRAINING_ABOVE_LOW_WATER,
        SEND_AND_CLEAR_DRAINING, SEND_NOW
    }

    public enum RtcFlowDrainAction {
        UNSTALL_CLEAR_DRAIN_AND_RESUME, UNSTALL_AND_RESUME,
        UNSTALL_CLEAR_DRAIN_HOLD_RETRY, UNSTALL_HOLD_RETRY,
        CLEAR_DRAIN_ONLY, KEEP_CURRENT_FLOW_STATE
    }

    public enum ForegroundResumeAction {
        WAKE_BACKOFF_RECONNECT,
        RETIRE_STALE_CONNECTING,
        SEND_FAST_LIVENESS_PROBE,
        KEEP_ACTIVE,
        NOOP
    }

    public enum TargetRecoveryAction {
        FORCE_ROTATE_NOW,
        WAKE_BACKOFF_RECONNECT,
        START_OR_CONTINUE,
        SEND_FAST_LIVENESS_PROBE,
        NOOP
    }

    public enum RouteCommitAction {
        COMMIT_NOW,
        HOLD_FOR_HIGHER_RANK
    }

    private static final AndroidPolicyTable POLICY = AndroidPolicyTable.fromJson("""
        {
          "networkRetire": {
            "derive": {
              "isNewNetwork": "reason in ['default-network-changed', 'vpn-overlay-added', 'vpn-overlay-removed']",
              "confirmedOfflineLost": "reason == 'default-network-lost' && hasNetworkCallback && !hasActiveDefaultNetwork && !hasDirectTarget"
            },
            "rows": [
              {"when": "!hasGeneration && isNewNetwork && inBackoffState", "result": "IMMEDIATE_RECONNECT_FROM_BACKOFF"},
              {"when": "!hasGeneration && isNewNetwork && !inBackoffState", "result": "START_OR_CONTINUE_IDLE"},
              {"when": "!hasGeneration && !isNewNetwork", "result": "START_OR_CONTINUE_IDLE"},
              {"when": "hasGeneration && isNewNetwork", "result": "FAIL_AND_IMMEDIATE_RECONNECT"},
              {"when": "hasGeneration && !isNewNetwork && confirmedOfflineLost", "result": "FAIL_AND_PARK_OFFLINE"},
              {"when": "hasGeneration && !isNewNetwork", "result": "FAIL_AND_SCHEDULE_BACKOFF"}
            ]
          },
          "sendAdmission": {
            "derive": {
              "missingRequiredChannel": "requireOpenedChannel && (!hasSafeChannelId || !channelDesired)",
              "transportReady": "hasActiveTransport && epochMatchedMuxReady && (!hasSafeChannelId || !requireOpenedChannel || channelOpened)",
              "canControlBypassBulk": "isControlLane && bulkRetryOwned && rtcControlLaneOpen && controlLaneBufferedBytes < highWaterBytes"
            },
            "rows": [
              {"when": "stopped", "result": "REJECT_TARGET_STOPPED"},
              {"when": "missingRequiredChannel", "result": "REJECT_CHANNEL_NOT_OPEN"},
              {"when": "!inputSendable", "result": "HOLD_UNREADY_INPUT"},
              {"when": "transportReady && isChannelClose", "result": "ATTEMPT_IMMEDIATE"},
              {"when": "transportReady && !isChannelClose && queueIdle", "result": "ATTEMPT_IMMEDIATE"},
              {"when": "transportReady && !isChannelClose && !queueIdle && canControlBypassBulk", "result": "BYPASS_PARKED_BULK_ON_CONTROL"},
              {"when": "transportReady && !isChannelClose && !queueIdle && !canControlBypassBulk && !hasSafeChannelId", "result": "REJECT_TARGET_FRAME_PENDING"},
              {"when": "transportReady && !isChannelClose && !queueIdle && !canControlBypassBulk && hasSafeChannelId", "result": "ENQUEUE_DEFERRED"},
              {"when": "!transportReady && !hasSafeChannelId", "result": "REJECT_TARGET_FRAME_PENDING"},
              {"when": "!transportReady && hasSafeChannelId", "result": "ENQUEUE_PENDING"}
            ]
          },
          "muxError": {
            "rows": [
              {"when": "code in ['mux_version_unsupported', 'daemon_multiplex_upgrade_required']", "result": "TRANSPORT_VERSION_FAILURE"},
              {"when": "code in ['unauthorized', 'forbidden', 'token_invalid', 'auth_failure']", "result": "AUTH_FAILURE"},
              {"when": "true", "result": "PUBLISH_SERVER_FRAME"}
            ]
          },
          "routeBandwidthRank": {
            "rows": [
              {"when": "path == 'lan'", "result": 6},
              {"when": "path == 'ipv6'", "result": 5},
              {"when": "path == 'ipv4'", "result": 5},
              {"when": "path == 'rtc-direct'", "result": 4},
              {"when": "path == 'tailscale'", "result": 3},
              {"when": "path == 'ws-relay'", "result": 2},
              {"when": "path == 'rtc-relay'", "result": 1},
              {"when": "true", "result": 0}
            ]
          },
          "routeCommitPreference": {
            "rows": [
              {"when": "webrtcInFlight && highestInFlightRank > candidateRank && holdElapsedMs < 1200", "result": "HOLD_FOR_HIGHER_RANK"},
              {"when": "true", "result": "COMMIT_NOW"}
            ]
          },
          "fastPathRelay": {
            "rows": [
              {"when": "hasStore && hasTarget && profilePresent && epochMatches && relayPath && recentDirectFailure", "result": true},
              {"when": "hasStore && hasTarget && fingerprintRelayPath", "result": true},
              {"when": "true", "result": false}
            ]
          },
          "networkTransitionProbe": {
            "derive": {
              "isVpnTransition": "reason in ['vpn-overlay-added', 'vpn-overlay-removed']",
              "isReadyOrOpen": "state in ['MUX_READY', 'CHANNELS_READY', 'HEALTHY']",
              "isDirectPath": "activePath in ['lan', 'ipv4', 'ipv6']",
              "isDirectPathLost": "reason == 'default-network-lost' && isDirectPath",
              "isDirectPathChanged": "reason == 'default-network-changed' && isDirectPath"
            },
            "rows": [
              {"when": "(isVpnTransition || isDirectPathLost || isDirectPathChanged) && isReadyOrOpen && hasTransport && hasGeneration", "result": "SOFT_PROBE_KEEP_ALIVE"},
              {"when": "true", "result": "RETIRE_IMMEDIATELY"}
            ]
          },
          "networkFingerprint": {
            "rows": [
              {"when": "!hasCapabilities", "result": "unknown"},
              {"when": "hasWifi && hasVpn", "result": "wifi+vpn"},
              {"when": "hasWifi && !hasVpn", "result": "wifi"},
              {"when": "hasCellular && hasVpn", "result": "cellular+vpn"},
              {"when": "hasCellular && !hasVpn", "result": "cellular"},
              {"when": "hasEthernet && hasVpn", "result": "ethernet+vpn"},
              {"when": "hasEthernet && !hasVpn", "result": "ethernet"},
              {"when": "true", "result": "unknown"}
            ]
          },
          "probeUpgrade": {
            "rows": [
              {"when": "!candidatePresent || samePath", "result": false},
              {"when": "currentRank >= 6 && currentRttMs >= 0 && currentRttMs < 80", "result": false},
              {"when": "recentFailure", "result": false},
              {"when": "candidateRank > currentRank", "result": true},
              {"when": "true", "result": false}
            ]
          },
          "hostFor": {
            "rows": [
              {"when": "!targetPresent", "result": null},
              {"when": "path == 'lan' && sameSubnetLanHost != null", "result": {"fact": "sameSubnetLanHost"}},
              {"when": "path == 'lan' && manual && lanHostPresent", "result": {"fact": "lanHost"}},
              {"when": "path == 'lan' && manual && lanHostsPresent", "result": {"fact": "lanHostsFirst"}},
              {"when": "path == 'lan' && manual && bridgeHostPresent && !bridgeIsTailscale", "result": {"fact": "bridgeHost"}},
              {"when": "path == 'tailscale' && tailscaleHostPresent", "result": {"fact": "tailscaleHost"}},
              {"when": "path == 'tailscale' && bridgeIsTailscale", "result": {"fact": "bridgeHost"}},
              {"when": "path == 'ipv6' && ipv6HostPresent", "result": {"fact": "ipv6Host"}},
              {"when": "path == 'ipv6' && bridgeIsIpv6", "result": {"fact": "bridgeHost"}},
              {"when": "path == 'ipv4' && ipv4HostPresent", "result": {"fact": "ipv4Host"}},
              {"when": "path == 'ipv4' && !bridgeIsTailscale && !bridgeIsIpv6 && (manual || !bridgeIsPrivateOrLoopbackIpv4)", "result": {"fact": "bridgeHost"}},
              {"when": "path == 'rtc-relay' && relayHostIdPresent && bridgeHostPresent", "result": {"fact": "bridgeHost"}},
              {"when": "true", "result": null}
            ]
          },
          "sendRetryPrecheck": {
            "derive": {
              "invalid": "transportInvalid || channelRetired",
              "dropDeferred": "(channelRetired && hadRetryEpoch) || undesiredOpenedChannel",
              "parkCurrentEpoch": "channelRetired && !hadRetryEpoch",
              "highWaterCongested": "rtcLaneOpen && laneBufferedBytes >= highWaterBytes",
              "draining": "rtcLaneOpen && congestionDraining",
              "aboveLow": "laneBufferedBytes > lowWaterBytes",
              "drainingHold": "draining && aboveLow && !bypassingParkedBulk",
              "clearDraining": "draining && !aboveLow && !bypassingParkedBulk"
            },
            "rows": [
              {"when": "invalid && dropDeferred", "result": "DROP_DEFERRED_FOR_CHANNEL"},
              {"when": "invalid && !dropDeferred && parkCurrentEpoch", "result": "PARK_FOR_RECONNECT_CURRENT_EPOCH"},
              {"when": "invalid && !dropDeferred && !parkCurrentEpoch", "result": "PARK_FOR_RECONNECT_RETRY_EPOCH"},
              {"when": "!invalid && !inputSendable", "result": "HOLD_UNREADY_INPUT"},
              {"when": "!invalid && inputSendable && highWaterCongested", "result": "DEFER_HIGH_WATER_CONGESTION"},
              {"when": "!invalid && inputSendable && !highWaterCongested && drainingHold", "result": "DEFER_DRAINING_ABOVE_LOW_WATER"},
              {"when": "!invalid && inputSendable && !highWaterCongested && !drainingHold && clearDraining", "result": "SEND_AND_CLEAR_DRAINING"},
              {"when": "!invalid && inputSendable && !highWaterCongested && !drainingHold && !clearDraining", "result": "SEND_NOW"}
            ]
          },
          "rtcFlowDrain": {
            "derive": {
              "unstall": "sendStalled && aggregateBufferedBytes < highWaterBytes && stalledBufferedBytes >= 0 && aggregateBufferedBytes < stalledBufferedBytes",
              "clearDrain": "congestionDraining && ownerLaneBufferedBytes <= lowWaterBytes"
            },
            "rows": [
              {"when": "unstall && clearDrain && !sendRetryPending", "result": "UNSTALL_CLEAR_DRAIN_AND_RESUME"},
              {"when": "unstall && !clearDrain && !sendRetryPending", "result": "UNSTALL_AND_RESUME"},
              {"when": "unstall && clearDrain && sendRetryPending", "result": "UNSTALL_CLEAR_DRAIN_HOLD_RETRY"},
              {"when": "unstall && !clearDrain && sendRetryPending", "result": "UNSTALL_HOLD_RETRY"},
              {"when": "!unstall && clearDrain", "result": "CLEAR_DRAIN_ONLY"},
              {"when": "!unstall && !clearDrain", "result": "KEEP_CURRENT_FLOW_STATE"}
            ]
          },
          "foregroundResume": {
            "derive": {
              "effectiveBackoff": "inBackoff || state == 'BACKOFF_RECONNECT'",
              "isConnecting": "state in ['CONNECTING', 'RESOLVING_TARGET']",
              "effectiveOpen": "!effectiveBackoff && (state == 'MUX_READY' || state == 'CHANNELS_READY' || state == 'HEALTHY')"
            },
            "rows": [
              {"when": "effectiveBackoff", "result": "WAKE_BACKOFF_RECONNECT"},
              {"when": "!effectiveBackoff && isConnecting && connectingStale", "result": "RETIRE_STALE_CONNECTING"},
              {"when": "effectiveOpen && !probePending && silenceExceeded", "result": "SEND_FAST_LIVENESS_PROBE"},
              {"when": "effectiveOpen && !probePending && !silenceExceeded", "result": "KEEP_ACTIVE"},
              {"when": "effectiveOpen && probePending", "result": "KEEP_ACTIVE"},
              {"when": "!effectiveOpen", "result": "NOOP"}
            ]
          },
          "targetRecovery": {
            "derive": {
              "effectiveBackoff": "inBackoff || state == 'BACKOFF_RECONNECT'",
              "isConnecting": "state in ['CONNECTING', 'RESOLVING_TARGET']",
              "isOpen": "state in ['MUX_READY', 'CHANNELS_READY', 'HEALTHY']"
            },
            "rows": [
              {"when": "state == 'AUTHENTICATION_ERROR'", "result": "NOOP"},
              {"when": "forceReset && (isOpen || isConnecting)", "result": "FORCE_ROTATE_NOW"},
              {"when": "!forceReset && isConnecting && connectingStale", "result": "FORCE_ROTATE_NOW"},
              {"when": "effectiveBackoff", "result": "WAKE_BACKOFF_RECONNECT"},
              {"when": "state in ['IDLE', 'TERMINAL_ERROR']", "result": "START_OR_CONTINUE"},
              {"when": "isOpen && !probePending", "result": "SEND_FAST_LIVENESS_PROBE"},
              {"when": "true", "result": "NOOP"}
            ]
          }
        }
        """);

    private AndroidRouteDecisionEngine() {}

    static NetworkRetireAction decideNetworkRetireAction(
        String reason, boolean hasGeneration,
        boolean inBackoffState, boolean hasNetworkCallback, boolean hasActiveDefaultNetwork
    ) {
        return decideNetworkRetireAction(
            reason, hasGeneration, inBackoffState, hasNetworkCallback, hasActiveDefaultNetwork, false);
    }

    static NetworkRetireAction decideNetworkRetireAction(
        String reason, boolean hasGeneration,
        boolean inBackoffState, boolean hasNetworkCallback, boolean hasActiveDefaultNetwork,
        boolean hasDirectTarget
    ) {
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "reason", reason,
            "hasGeneration", hasGeneration,
            "inBackoffState", inBackoffState,
            "hasNetworkCallback", hasNetworkCallback,
            "hasActiveDefaultNetwork", hasActiveDefaultNetwork,
            "hasDirectTarget", hasDirectTarget
        );
        return NetworkRetireAction.valueOf(POLICY.action("networkRetire", facts));
    }

    static NetworkTransitionAction decideNetworkTransitionAction(
        String reason,
        AndroidConnectionServiceSnapshot.State state,
        boolean hasTransport,
        boolean hasGeneration
    ) {
        return decideNetworkTransitionAction(reason, state, hasTransport, hasGeneration, null);
    }

    static NetworkTransitionAction decideNetworkTransitionAction(
        String reason,
        AndroidConnectionServiceSnapshot.State state,
        boolean hasTransport,
        boolean hasGeneration,
        String activePath
    ) {
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "reason", reason,
            "state", AndroidRouteHostFacts.enumName(state),
            "hasTransport", hasTransport,
            "hasGeneration", hasGeneration,
            "activePath", activePath
        );
        return NetworkTransitionAction.valueOf(POLICY.action("networkTransitionProbe", facts));
    }

    static String resolveNetworkFingerprint(
        boolean hasCapabilities,
        boolean hasWifi,
        boolean hasCellular,
        boolean hasEthernet,
        boolean hasVpn
    ) {
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "hasCapabilities", hasCapabilities,
            "hasWifi", hasWifi,
            "hasCellular", hasCellular,
            "hasEthernet", hasEthernet,
            "hasVpn", hasVpn
        );
        return POLICY.action("networkFingerprint", facts);
    }

    static SendAdmissionAction decideSendAdmission(
        long highWaterBytes,
        boolean stopped, boolean requireOpenedChannel, boolean hasSafeChannelId,
        boolean channelDesired, boolean channelOpened, boolean inputSendable,
        boolean hasActiveTransport, boolean epochMatchedMuxReady, boolean isChannelClose,
        boolean queueIdle, boolean isControlLane, boolean bulkRetryOwned,
        boolean rtcControlLaneOpen, long controlLaneBufferedBytes
    ) {
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "highWaterBytes", highWaterBytes,
            "stopped", stopped,
            "requireOpenedChannel", requireOpenedChannel,
            "hasSafeChannelId", hasSafeChannelId,
            "channelDesired", channelDesired,
            "channelOpened", channelOpened,
            "inputSendable", inputSendable,
            "hasActiveTransport", hasActiveTransport,
            "epochMatchedMuxReady", epochMatchedMuxReady,
            "isChannelClose", isChannelClose,
            "queueIdle", queueIdle,
            "isControlLane", isControlLane,
            "bulkRetryOwned", bulkRetryOwned,
            "rtcControlLaneOpen", rtcControlLaneOpen,
            "controlLaneBufferedBytes", controlLaneBufferedBytes
        );
        return SendAdmissionAction.valueOf(POLICY.action("sendAdmission", facts));
    }

    static MuxErrorDisposition decideMuxErrorDisposition(String code) {
        return MuxErrorDisposition.valueOf(
            POLICY.action("muxError", AndroidRouteHostFacts.facts("code", code)));
    }

    static int routeBandwidthRank(String path) {
        return POLICY.integer("routeBandwidthRank", AndroidRouteHostFacts.facts("path", path));
    }

    static RouteCommitAction decideRouteCommitPreference(
        int candidateRank,
        int highestInFlightRank,
        boolean webrtcInFlight,
        long holdElapsedMs
    ) {
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "candidateRank", candidateRank,
            "highestInFlightRank", highestInFlightRank,
            "webrtcInFlight", webrtcInFlight,
            "holdElapsedMs", holdElapsedMs
        );
        return RouteCommitAction.valueOf(POLICY.action("routeCommitPreference", facts));
    }

    static boolean shouldFastPathRelay(AndroidRouteProfileStore profileStore, String targetKey, long networkEpoch, long nowMs) {
        return shouldFastPathRelay(profileStore, targetKey, networkEpoch, nowMs, null);
    }

    static boolean shouldFastPathRelay(AndroidRouteProfileStore profileStore, String targetKey,
                                       long networkEpoch, long nowMs, String networkFingerprint) {
        AndroidRouteProfileStore.RouteProfile profile =
            Optional.ofNullable(profileStore).map(store -> store.readProfile(targetKey)).orElse(null);
        AndroidRouteProfileStore.RouteProfile fingerprintProfile =
            AndroidRouteHostFacts.readFingerprintProfile(profileStore, targetKey, networkFingerprint);
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "hasStore", profileStore != null,
            "hasTarget", targetKey != null,
            "profilePresent", profile != null,
            "epochMatches", profile != null && profile.networkEpoch == networkEpoch,
            "relayPath", profile != null && ("rtc-relay".equals(profile.lastGoodPath) || "ws-relay".equals(profile.lastGoodPath)),
            "fingerprintRelayPath", fingerprintProfile != null
                && ("rtc-relay".equals(fingerprintProfile.lastGoodPath) || "ws-relay".equals(fingerprintProfile.lastGoodPath)),
            "recentDirectFailure", Optional.ofNullable(profileStore)
                .map(store -> store.hasRecentFailure(targetKey, "rtc-direct", networkEpoch, nowMs))
                .orElse(false)
        );
        return POLICY.flag("fastPathRelay", facts);
    }

    static boolean shouldProbeUpgrade(String currentPath, long currentRttMs, String candidatePath,
                                      AndroidRouteProfileStore profileStore, String targetKey, long networkEpoch, long nowMs) {
        int currentRank = routeBandwidthRank(currentPath);
        int candidateRank = routeBandwidthRank(candidatePath);
        boolean recentFailure = Optional.ofNullable(profileStore)
            .map(store -> store.hasRecentFailure(targetKey, candidatePath, networkEpoch, nowMs))
            .orElse(false);
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "candidatePresent", candidatePath != null,
            "samePath", candidatePath != null && candidatePath.equals(currentPath),
            "currentRank", currentRank,
            "currentRttMs", currentRttMs,
            "candidateRank", candidateRank,
            "recentFailure", recentFailure
        );
        return POLICY.flag("probeUpgrade", facts);
    }

    static String resolveSameSubnetLanHost(AndroidConnectionServiceTarget target, List<int[]> localSubnets) {
        return AndroidRouteHostFacts.resolveSameSubnetLanHost(target, localSubnets);
    }

    static String hostFor(AndroidConnectionServiceTarget target, AndroidConnectionServiceRoutePolicy routePolicy,
                          AndroidConnectionServiceRoutePolicy.Path path, List<int[]> localSubnets) {
        String lanHost = Optional.ofNullable(target).map(t -> t.lanHost).orElse(null);
        String bridgeHost = Optional.ofNullable(target).map(t -> t.bridgeHost).orElse(null);
        String tailscaleHost = Optional.ofNullable(target).map(t -> t.tailscaleHost).orElse(null);
        String ipv6Host = Optional.ofNullable(target).map(t -> t.ipv6Host).orElse(null);
        String ipv4Host = Optional.ofNullable(target).map(t -> t.ipv4Host).orElse(null);
        String relayHostId = Optional.ofNullable(target).map(t -> t.relayHostId).orElse(null);
        String lanHostsFirst = Optional.ofNullable(target)
            .map(t -> t.lanHosts)
            .filter(hosts -> !hosts.isEmpty())
            .map(hosts -> hosts.get(0))
            .orElse(null);
        boolean manual = routePolicy != null && routePolicy.mode == AndroidConnectionServiceRoutePolicy.Mode.MANUAL;
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "targetPresent", target != null,
            "path", Optional.ofNullable(path).map(AndroidConnectionServiceRoutePolicy.Path::wireName).orElse(null),
            "manual", manual,
            "sameSubnetLanHost", resolveSameSubnetLanHost(target, localSubnets),
            "lanHost", lanHost,
            "lanHostPresent", AndroidRouteHostFacts.nonEmpty(lanHost),
            "lanHostsPresent", target != null && target.lanHosts != null && !target.lanHosts.isEmpty(),
            "lanHostsFirst", lanHostsFirst,
            "bridgeHost", bridgeHost,
            "bridgeHostPresent", AndroidRouteHostFacts.nonEmpty(bridgeHost),
            "bridgeIsTailscale", AndroidRouteHostFacts.isLikelyTailscale(bridgeHost),
            "bridgeIsIpv6", AndroidRouteHostFacts.isLikelyIpv6(bridgeHost),
            "bridgeIsPrivateOrLoopbackIpv4", AndroidRouteHostFacts.isPrivateOrLoopbackIpv4(bridgeHost),
            "tailscaleHost", tailscaleHost,
            "tailscaleHostPresent", AndroidRouteHostFacts.nonEmpty(tailscaleHost),
            "ipv6Host", ipv6Host,
            "ipv6HostPresent", AndroidRouteHostFacts.nonEmpty(ipv6Host),
            "ipv4Host", ipv4Host,
            "ipv4HostPresent", AndroidRouteHostFacts.nonEmpty(ipv4Host),
            "relayHostIdPresent", AndroidRouteHostFacts.nonEmpty(relayHostId)
        );
        Object value = POLICY.evaluate("hostFor", facts);
        return value == null ? null : String.valueOf(value);
    }

    static boolean isLocalLanHost(String host, List<int[]> localSubnets) {
        return AndroidRouteHostFacts.isLocalLanHost(host, localSubnets);
    }

    static boolean isPrivateOrLoopbackIpv4(String host) {
        return AndroidRouteHostFacts.isPrivateOrLoopbackIpv4(host);
    }

    static Integer parseNumericIpv4(String host) {
        return AndroidRouteHostFacts.parseNumericIpv4(host);
    }

    static boolean isLikelyTailscale(String host) {
        return AndroidRouteHostFacts.isLikelyTailscale(host);
    }

    static boolean isLikelyIpv6(String host) {
        return AndroidRouteHostFacts.isLikelyIpv6(host);
    }

    static boolean nonEmpty(String value) {
        return AndroidRouteHostFacts.nonEmpty(value);
    }

    public static SendRetryPrecheckAction decideSendRetryPrecheck(
        boolean transportInvalid, boolean channelRetired, boolean hadRetryEpoch, boolean undesiredOpenedChannel,
        boolean inputSendable, boolean rtcLaneOpen, boolean congestionDraining, boolean bypassingParkedBulk,
        long laneBufferedBytes, long highWaterBytes, long lowWaterBytes
    ) {
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "transportInvalid", transportInvalid,
            "channelRetired", channelRetired,
            "hadRetryEpoch", hadRetryEpoch,
            "undesiredOpenedChannel", undesiredOpenedChannel,
            "inputSendable", inputSendable,
            "rtcLaneOpen", rtcLaneOpen,
            "congestionDraining", congestionDraining,
            "bypassingParkedBulk", bypassingParkedBulk,
            "laneBufferedBytes", laneBufferedBytes,
            "highWaterBytes", highWaterBytes,
            "lowWaterBytes", lowWaterBytes
        );
        return SendRetryPrecheckAction.valueOf(POLICY.action("sendRetryPrecheck", facts));
    }

    public static RtcFlowDrainAction decideRtcFlowDrain(
        boolean sendStalled, long stalledBufferedBytes, long aggregateBufferedBytes,
        boolean congestionDraining, long ownerLaneBufferedBytes, boolean sendRetryPending,
        long highWaterBytes, long lowWaterBytes
    ) {
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "sendStalled", sendStalled,
            "stalledBufferedBytes", stalledBufferedBytes,
            "aggregateBufferedBytes", aggregateBufferedBytes,
            "congestionDraining", congestionDraining,
            "ownerLaneBufferedBytes", ownerLaneBufferedBytes,
            "sendRetryPending", sendRetryPending,
            "highWaterBytes", highWaterBytes,
            "lowWaterBytes", lowWaterBytes
        );
        return RtcFlowDrainAction.valueOf(POLICY.action("rtcFlowDrain", facts));
    }

    public static ForegroundResumeAction decideForegroundResumeAction(
        AndroidConnectionServiceSnapshot.State state,
        boolean inBackoff,
        boolean silenceExceeded,
        boolean probePending
    ) {
        return decideForegroundResumeAction(state, inBackoff, silenceExceeded, probePending, false);
    }

    public static ForegroundResumeAction decideForegroundResumeAction(
        AndroidConnectionServiceSnapshot.State state,
        boolean inBackoff,
        boolean silenceExceeded,
        boolean probePending,
        boolean connectingStale
    ) {
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "state", AndroidRouteHostFacts.enumName(state),
            "inBackoff", inBackoff,
            "silenceExceeded", silenceExceeded,
            "probePending", probePending,
            "connectingStale", connectingStale
        );
        return ForegroundResumeAction.valueOf(POLICY.action("foregroundResume", facts));
    }

    public static TargetRecoveryAction decideTargetRecoveryAction(
        AndroidConnectionServiceSnapshot.State state,
        boolean inBackoff,
        boolean forceReset,
        boolean connectingStale,
        boolean probePending
    ) {
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "state", AndroidRouteHostFacts.enumName(state),
            "inBackoff", inBackoff,
            "forceReset", forceReset,
            "connectingStale", connectingStale,
            "probePending", probePending
        );
        return TargetRecoveryAction.valueOf(POLICY.action("targetRecovery", facts));
    }
}
