package com.zterm.android;

import java.util.Collections;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;

/**
 * Single pure table-driven decision owner for Android route priority, LAN subnet
 * matching, target host resolution, network retirement, mux-error disposition,
 * and dual-lane send queue admission (mirroring `zterm-dagpipe` `phase2_core`).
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

    static final class NetworkRetireRow {
        final boolean hasGeneration;
        final Boolean isNewNetwork;
        final Boolean inBackoffState;
        final Boolean confirmedOfflineLost;
        final NetworkRetireAction action;

        NetworkRetireRow(boolean hasGeneration, Boolean isNewNetwork, Boolean inBackoffState,
                         Boolean confirmedOfflineLost, NetworkRetireAction action) {
            this.hasGeneration = hasGeneration;
            this.isNewNetwork = isNewNetwork;
            this.inBackoffState = inBackoffState;
            this.confirmedOfflineLost = confirmedOfflineLost;
            this.action = action;
        }
    }

    static final List<NetworkRetireRow> DEFAULT_NETWORK_RETIRE_TABLE = List.of(
        new NetworkRetireRow(false, true, true, null, NetworkRetireAction.IMMEDIATE_RECONNECT_FROM_BACKOFF),
        new NetworkRetireRow(false, true, false, null, NetworkRetireAction.START_OR_CONTINUE_IDLE),
        new NetworkRetireRow(false, false, null, null, NetworkRetireAction.START_OR_CONTINUE_IDLE),
        new NetworkRetireRow(true, true, null, null, NetworkRetireAction.FAIL_AND_IMMEDIATE_RECONNECT),
        new NetworkRetireRow(true, false, null, true, NetworkRetireAction.FAIL_AND_PARK_OFFLINE),
        new NetworkRetireRow(true, false, null, false, NetworkRetireAction.FAIL_AND_SCHEDULE_BACKOFF)
    );

    static NetworkRetireAction decideNetworkRetireAction(
        List<NetworkRetireRow> table, String reason, boolean hasGeneration,
        boolean inBackoffState, boolean hasNetworkCallback, boolean hasActiveDefaultNetwork
    ) {
        boolean isNewNetwork = "default-network-changed".equals(reason)
            || "vpn-overlay-added".equals(reason) || "vpn-overlay-removed".equals(reason);
        boolean confirmedOfflineLost = "default-network-lost".equals(reason)
            && hasNetworkCallback && !hasActiveDefaultNetwork;
        NetworkRetireAction matched = null;
        for (NetworkRetireRow r : table) {
            if (r.hasGeneration == hasGeneration
                && (r.isNewNetwork == null || r.isNewNetwork == isNewNetwork)
                && (r.inBackoffState == null || r.inBackoffState == inBackoffState)
                && (r.confirmedOfflineLost == null || r.confirmedOfflineLost == confirmedOfflineLost)) {
                if (matched != null) throw new IllegalStateException("Ambiguous NetworkRetireRow");
                matched = r.action;
            }
        }
        if (matched == null) throw new IllegalStateException("Unmatched NetworkRetireRow");
        return matched;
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

    static final class SendAdmissionRow {
        final boolean stopped;
        final Boolean missingRequiredChannel;
        final Boolean inputSendable;
        final Boolean transportReady;
        final Boolean isChannelClose;
        final Boolean queueIdle;
        final Boolean canControlBypassBulk;
        final Boolean hasSafeChannelId;
        final SendAdmissionAction action;

        SendAdmissionRow(boolean stopped, Boolean missingRequiredChannel, Boolean inputSendable,
                         Boolean transportReady, Boolean isChannelClose, Boolean queueIdle,
                         Boolean canControlBypassBulk, Boolean hasSafeChannelId, SendAdmissionAction action) {
            this.stopped = stopped;
            this.missingRequiredChannel = missingRequiredChannel;
            this.inputSendable = inputSendable;
            this.transportReady = transportReady;
            this.isChannelClose = isChannelClose;
            this.queueIdle = queueIdle;
            this.canControlBypassBulk = canControlBypassBulk;
            this.hasSafeChannelId = hasSafeChannelId;
            this.action = action;
        }
    }

    static final List<SendAdmissionRow> DEFAULT_SEND_ADMISSION_TABLE = List.of(
        new SendAdmissionRow(true, null, null, null, null, null, null, null, SendAdmissionAction.REJECT_TARGET_STOPPED),
        new SendAdmissionRow(false, true, null, null, null, null, null, null, SendAdmissionAction.REJECT_CHANNEL_NOT_OPEN),
        new SendAdmissionRow(false, false, false, null, null, null, null, null, SendAdmissionAction.HOLD_UNREADY_INPUT),
        new SendAdmissionRow(false, false, true, true, true, null, null, null, SendAdmissionAction.ATTEMPT_IMMEDIATE),
        new SendAdmissionRow(false, false, true, true, false, true, null, null, SendAdmissionAction.ATTEMPT_IMMEDIATE),
        new SendAdmissionRow(false, false, true, true, false, false, true, null, SendAdmissionAction.BYPASS_PARKED_BULK_ON_CONTROL),
        new SendAdmissionRow(false, false, true, true, false, false, false, false, SendAdmissionAction.REJECT_TARGET_FRAME_PENDING),
        new SendAdmissionRow(false, false, true, true, false, false, false, true, SendAdmissionAction.ENQUEUE_DEFERRED),
        new SendAdmissionRow(false, false, true, false, null, null, null, false, SendAdmissionAction.REJECT_TARGET_FRAME_PENDING),
        new SendAdmissionRow(false, false, true, false, null, null, null, true, SendAdmissionAction.ENQUEUE_PENDING)
    );

    static SendAdmissionAction decideSendAdmission(
        List<SendAdmissionRow> table, long highWaterBytes,
        boolean stopped, boolean requireOpenedChannel, boolean hasSafeChannelId,
        boolean channelDesired, boolean channelOpened, boolean inputSendable,
        boolean hasActiveTransport, boolean epochMatchedMuxReady, boolean isChannelClose,
        boolean queueIdle, boolean isControlLane, boolean bulkRetryOwned,
        boolean rtcControlLaneOpen, long controlLaneBufferedBytes
    ) {
        boolean missingRequiredChannel = requireOpenedChannel && (!hasSafeChannelId || !channelDesired);
        boolean transportReady = hasActiveTransport && epochMatchedMuxReady
            && (!hasSafeChannelId || !requireOpenedChannel || channelOpened);
        boolean canControlBypassBulk = isControlLane && bulkRetryOwned
            && rtcControlLaneOpen && controlLaneBufferedBytes < highWaterBytes;
        SendAdmissionAction matched = null;
        for (SendAdmissionRow r : table) {
            if (r.stopped == stopped
                && (r.missingRequiredChannel == null || r.missingRequiredChannel == missingRequiredChannel)
                && (r.inputSendable == null || r.inputSendable == inputSendable)
                && (r.transportReady == null || r.transportReady == transportReady)
                && (r.isChannelClose == null || r.isChannelClose == isChannelClose)
                && (r.queueIdle == null || r.queueIdle == queueIdle)
                && (r.canControlBypassBulk == null || r.canControlBypassBulk == canControlBypassBulk)
                && (r.hasSafeChannelId == null || r.hasSafeChannelId == hasSafeChannelId)) {
                if (matched != null) throw new IllegalStateException("Ambiguous SendAdmissionRow");
                matched = r.action;
            }
        }
        if (matched == null) throw new IllegalStateException("Unmatched SendAdmissionRow");
        return matched;
    }

    enum MuxErrorDisposition { TRANSPORT_VERSION_FAILURE, AUTH_FAILURE, PUBLISH_SERVER_FRAME }

    static final Map<String, MuxErrorDisposition> MUX_ERROR_DISPOSITION_TABLE = Map.of(
        "mux_version_unsupported", MuxErrorDisposition.TRANSPORT_VERSION_FAILURE,
        "daemon_multiplex_upgrade_required", MuxErrorDisposition.TRANSPORT_VERSION_FAILURE,
        "unauthorized", MuxErrorDisposition.AUTH_FAILURE,
        "forbidden", MuxErrorDisposition.AUTH_FAILURE,
        "token_invalid", MuxErrorDisposition.AUTH_FAILURE,
        "auth_failure", MuxErrorDisposition.AUTH_FAILURE
    );

    static MuxErrorDisposition decideMuxErrorDisposition(String code) {
        return code == null ? MuxErrorDisposition.PUBLISH_SERVER_FRAME
            : MUX_ERROR_DISPOSITION_TABLE.getOrDefault(code, MuxErrorDisposition.PUBLISH_SERVER_FRAME);
    }

    @FunctionalInterface
    private interface PathHostResolver {
        String resolve(AndroidConnectionServiceTarget target, boolean manual, List<int[]> localSubnets);
    }

    static final Map<String, Integer> ROUTE_BANDWIDTH_RANK_TABLE = Map.of(
        "lan", 5, "ipv6", 4, "ipv4", 4, "rtc-direct", 3, "tailscale", 3, "ws-relay", 2, "rtc-relay", 1
    );

    private static final Map<AndroidConnectionServiceRoutePolicy.Path, PathHostResolver> PATH_HOST_RESOLVER_TABLE;
    static {
        EnumMap<AndroidConnectionServiceRoutePolicy.Path, PathHostResolver> table =
            new EnumMap<>(AndroidConnectionServiceRoutePolicy.Path.class);
        table.put(AndroidConnectionServiceRoutePolicy.Path.LAN, (target, manual, localSubnets) -> {
            String sameSubnetLan = resolveSameSubnetLanHost(target, localSubnets);
            if (sameSubnetLan != null) return sameSubnetLan;
            if (!manual) return null;
            if (nonEmpty(target.lanHost)) return target.lanHost;
            if (target.lanHosts != null && !target.lanHosts.isEmpty()) return target.lanHosts.get(0);
            return (nonEmpty(target.bridgeHost) && !isLikelyTailscale(target.bridgeHost)) ? target.bridgeHost : null;
        });
        table.put(AndroidConnectionServiceRoutePolicy.Path.TAILSCALE, (target, manual, localSubnets) ->
            nonEmpty(target.tailscaleHost) ? target.tailscaleHost : (isLikelyTailscale(target.bridgeHost) ? target.bridgeHost : null)
        );
        table.put(AndroidConnectionServiceRoutePolicy.Path.IPV6, (target, manual, localSubnets) ->
            nonEmpty(target.ipv6Host) ? target.ipv6Host : (isLikelyIpv6(target.bridgeHost) ? target.bridgeHost : null)
        );
        table.put(AndroidConnectionServiceRoutePolicy.Path.IPV4, (target, manual, localSubnets) -> {
            if (nonEmpty(target.ipv4Host)) return target.ipv4Host;
            return (!isLikelyTailscale(target.bridgeHost) && !isLikelyIpv6(target.bridgeHost)
                && (manual || !isPrivateOrLoopbackIpv4(target.bridgeHost))) ? target.bridgeHost : null;
        });
        table.put(AndroidConnectionServiceRoutePolicy.Path.RTC_DIRECT, (target, manual, localSubnets) -> null);
        table.put(AndroidConnectionServiceRoutePolicy.Path.RTC_RELAY, (target, manual, localSubnets) ->
            (nonEmpty(target.relayHostId) && nonEmpty(target.bridgeHost)) ? target.bridgeHost : null
        );
        PATH_HOST_RESOLVER_TABLE = Collections.unmodifiableMap(table);
    }

    private AndroidRouteDecisionEngine() {}

    static int routeBandwidthRank(String path) {
        return path == null ? 0 : ROUTE_BANDWIDTH_RANK_TABLE.getOrDefault(path, 0);
    }

    static boolean shouldFastPathRelay(AndroidRouteProfileStore profileStore, String targetKey, long networkEpoch, long nowMs) {
        if (profileStore == null || targetKey == null) return false;
        AndroidRouteProfileStore.RouteProfile profile = profileStore.readProfile(targetKey);
        return profile != null
            && profile.networkEpoch == networkEpoch
            && ("rtc-relay".equals(profile.lastGoodPath) || "ws-relay".equals(profile.lastGoodPath))
            && profileStore.hasRecentFailure(targetKey, "rtc-direct", networkEpoch, nowMs);
    }

    static boolean shouldProbeUpgrade(String currentPath, long currentRttMs, String candidatePath,
                                      AndroidRouteProfileStore profileStore, String targetKey, long networkEpoch, long nowMs) {
        if (candidatePath == null || candidatePath.equals(currentPath)) return false;
        int currentRank = routeBandwidthRank(currentPath);
        if (currentRank >= 5 && currentRttMs >= 0L && currentRttMs < 80L) return false;
        if (profileStore != null && profileStore.hasRecentFailure(targetKey, candidatePath, networkEpoch, nowMs)) return false;
        return routeBandwidthRank(candidatePath) >= currentRank;
    }

    static String resolveSameSubnetLanHost(AndroidConnectionServiceTarget target, List<int[]> localSubnets) {
        if (target == null) return null;
        if (target.lanHosts != null) {
            for (String host : target.lanHosts) {
                if (nonEmpty(host) && isLocalLanHost(host, localSubnets)) return host.trim();
            }
        }
        if (nonEmpty(target.lanHost) && isLocalLanHost(target.lanHost, localSubnets)) return target.lanHost.trim();
        if (nonEmpty(target.bridgeHost) && isLocalLanHost(target.bridgeHost, localSubnets)) return target.bridgeHost.trim();
        return null;
    }

    static String hostFor(AndroidConnectionServiceTarget target, AndroidConnectionServiceRoutePolicy routePolicy,
                          AndroidConnectionServiceRoutePolicy.Path path, List<int[]> localSubnets) {
        if (target == null || path == null) return null;
        PathHostResolver resolver = PATH_HOST_RESOLVER_TABLE.get(path);
        boolean manual = routePolicy != null && routePolicy.mode == AndroidConnectionServiceRoutePolicy.Mode.MANUAL;
        return resolver == null ? null : resolver.resolve(target, manual, localSubnets);
    }

    static boolean isLocalLanHost(String host, List<int[]> localSubnets) {
        Integer remoteValue = parseNumericIpv4(host);
        if (remoteValue == null) return false;
        if (((remoteValue >>> 24) & 0xff) == 127) return true;
        if (localSubnets == null) return false;
        for (int[] subnet : localSubnets) {
            if (subnet != null && subnet.length >= 2 && (remoteValue & subnet[1]) == subnet[0]) return true;
        }
        return false;
    }

    static boolean isPrivateOrLoopbackIpv4(String host) {
        if (!nonEmpty(host)) return false;
        String value = host.trim();
        if (value.contains("://")) value = value.replaceFirst("^[a-z]+://", "").split("/", 2)[0].split(":", 2)[0];
        String[] parts = value.split("\\.");
        if (parts.length != 4) return false;
        try {
            int first = Integer.parseInt(parts[0]);
            int second = Integer.parseInt(parts[1]);
            return first == 10 || first == 127 || (first == 192 && second == 168) || (first == 172 && second >= 16 && second <= 31);
        } catch (NumberFormatException ignored) {
            return false;
        }
    }

    static Integer parseNumericIpv4(String host) {
        if (!nonEmpty(host)) return null;
        String[] parts = host.trim().split("\\.");
        if (parts.length != 4) return null;
        int acc = 0;
        for (String part : parts) {
            if (part.isEmpty() || part.length() > 3) return null;
            try {
                int octet = Integer.parseInt(part);
                if (octet < 0 || octet > 255) return null;
                acc = (acc << 8) | octet;
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
        return acc;
    }

    static boolean isLikelyTailscale(String host) {
        if (!nonEmpty(host)) return false;
        String trimmed = host.trim();
        if (trimmed.endsWith(".ts.net")) return true;
        String[] parts = trimmed.split("\\.");
        if (parts.length != 4) return false;
        try {
            int first = Integer.parseInt(parts[0]);
            int second = Integer.parseInt(parts[1]);
            return first == 100 && second >= 64 && second <= 127;
        } catch (NumberFormatException ignored) {
            return false;
        }
    }

    static boolean isLikelyIpv6(String host) {
        if (host == null) return false;
        String trimmed = host.trim();
        return trimmed.startsWith("[") || (trimmed.contains(":") && !trimmed.contains("://"));
    }

    static boolean nonEmpty(String value) {
        return value != null && !value.trim().isEmpty();
    }

    public enum SendRetryPrecheckAction {
        DROP_DEFERRED_FOR_CHANNEL, PARK_FOR_RECONNECT_CURRENT_EPOCH, PARK_FOR_RECONNECT_RETRY_EPOCH,
        HOLD_UNREADY_INPUT, DEFER_HIGH_WATER_CONGESTION, DEFER_DRAINING_ABOVE_LOW_WATER,
        SEND_AND_CLEAR_DRAINING, SEND_NOW
    }

    public static final class SendRetryRow {
        final boolean transportInvalid;
        final Boolean dropDeferred, parkCurrentEpoch, inputSendable, highWaterCongested, drainingHold, clearDrainingBeforeSend;
        final SendRetryPrecheckAction action;
        SendRetryRow(boolean transportInvalid, Boolean dropDeferred, Boolean parkCurrentEpoch, Boolean inputSendable,
                     Boolean highWaterCongested, Boolean drainingHold, Boolean clearDrainingBeforeSend, SendRetryPrecheckAction action) {
            this.transportInvalid = transportInvalid; this.dropDeferred = dropDeferred; this.parkCurrentEpoch = parkCurrentEpoch;
            this.inputSendable = inputSendable; this.highWaterCongested = highWaterCongested; this.drainingHold = drainingHold;
            this.clearDrainingBeforeSend = clearDrainingBeforeSend; this.action = action;
        }
    }

    public static final List<SendRetryRow> DEFAULT_SEND_RETRY_TABLE = List.of(
        new SendRetryRow(true, Boolean.TRUE, null, null, null, null, null, SendRetryPrecheckAction.DROP_DEFERRED_FOR_CHANNEL),
        new SendRetryRow(true, Boolean.FALSE, Boolean.TRUE, null, null, null, null, SendRetryPrecheckAction.PARK_FOR_RECONNECT_CURRENT_EPOCH),
        new SendRetryRow(true, Boolean.FALSE, Boolean.FALSE, null, null, null, null, SendRetryPrecheckAction.PARK_FOR_RECONNECT_RETRY_EPOCH),
        new SendRetryRow(false, null, null, Boolean.FALSE, null, null, null, SendRetryPrecheckAction.HOLD_UNREADY_INPUT),
        new SendRetryRow(false, null, null, Boolean.TRUE, Boolean.TRUE, null, null, SendRetryPrecheckAction.DEFER_HIGH_WATER_CONGESTION),
        new SendRetryRow(false, null, null, Boolean.TRUE, Boolean.FALSE, Boolean.TRUE, null, SendRetryPrecheckAction.DEFER_DRAINING_ABOVE_LOW_WATER),
        new SendRetryRow(false, null, null, Boolean.TRUE, Boolean.FALSE, Boolean.FALSE, Boolean.TRUE, SendRetryPrecheckAction.SEND_AND_CLEAR_DRAINING),
        new SendRetryRow(false, null, null, Boolean.TRUE, Boolean.FALSE, Boolean.FALSE, Boolean.FALSE, SendRetryPrecheckAction.SEND_NOW)
    );

    public static SendRetryPrecheckAction decideSendRetryPrecheck(
        boolean transportInvalid, boolean channelRetired, boolean hadRetryEpoch, boolean undesiredOpenedChannel,
        boolean inputSendable, boolean rtcLaneOpen, boolean congestionDraining, boolean bypassingParkedBulk,
        long laneBufferedBytes, long highWaterBytes, long lowWaterBytes
    ) {
        boolean invalid = transportInvalid || channelRetired;
        boolean dropDeferred = (channelRetired && hadRetryEpoch) || undesiredOpenedChannel;
        boolean parkCurrentEpoch = channelRetired && !hadRetryEpoch;
        boolean highWaterCongested = rtcLaneOpen && laneBufferedBytes >= highWaterBytes;
        boolean draining = rtcLaneOpen && congestionDraining;
        boolean aboveLow = laneBufferedBytes > lowWaterBytes;
        boolean drainingHold = draining && aboveLow && !bypassingParkedBulk;
        boolean clearDraining = draining && !aboveLow && !bypassingParkedBulk;
        SendRetryPrecheckAction matched = null;
        for (SendRetryRow row : DEFAULT_SEND_RETRY_TABLE) {
            if (row.transportInvalid == invalid
                && (row.dropDeferred == null || row.dropDeferred == dropDeferred)
                && (row.parkCurrentEpoch == null || row.parkCurrentEpoch == parkCurrentEpoch)
                && (row.inputSendable == null || row.inputSendable == inputSendable)
                && (row.highWaterCongested == null || row.highWaterCongested == highWaterCongested)
                && (row.drainingHold == null || row.drainingHold == drainingHold)
                && (row.clearDrainingBeforeSend == null || row.clearDrainingBeforeSend == clearDraining)) {
                if (matched != null) throw new IllegalStateException("Ambiguous SendRetryRow");
                matched = row.action;
            }
        }
        if (matched == null) throw new IllegalStateException("Unmatched SendRetryRow");
        return matched;
    }

    public enum RtcFlowDrainAction {
        UNSTALL_CLEAR_DRAIN_AND_RESUME, UNSTALL_AND_RESUME,
        UNSTALL_CLEAR_DRAIN_HOLD_RETRY, UNSTALL_HOLD_RETRY,
        CLEAR_DRAIN_ONLY, KEEP_CURRENT_FLOW_STATE
    }

    public static final class RtcFlowDrainRow {
        final boolean unstall, clearDrain;
        final Boolean retryPending;
        final RtcFlowDrainAction action;
        RtcFlowDrainRow(boolean unstall, boolean clearDrain, Boolean retryPending, RtcFlowDrainAction action) {
            this.unstall = unstall; this.clearDrain = clearDrain; this.retryPending = retryPending; this.action = action;
        }
    }

    public static final List<RtcFlowDrainRow> DEFAULT_RTC_FLOW_DRAIN_TABLE = List.of(
        new RtcFlowDrainRow(true, true, Boolean.FALSE, RtcFlowDrainAction.UNSTALL_CLEAR_DRAIN_AND_RESUME),
        new RtcFlowDrainRow(true, false, Boolean.FALSE, RtcFlowDrainAction.UNSTALL_AND_RESUME),
        new RtcFlowDrainRow(true, true, Boolean.TRUE, RtcFlowDrainAction.UNSTALL_CLEAR_DRAIN_HOLD_RETRY),
        new RtcFlowDrainRow(true, false, Boolean.TRUE, RtcFlowDrainAction.UNSTALL_HOLD_RETRY),
        new RtcFlowDrainRow(false, true, null, RtcFlowDrainAction.CLEAR_DRAIN_ONLY),
        new RtcFlowDrainRow(false, false, null, RtcFlowDrainAction.KEEP_CURRENT_FLOW_STATE)
    );

    public static RtcFlowDrainAction decideRtcFlowDrain(
        boolean sendStalled, long stalledBufferedBytes, long aggregateBufferedBytes,
        boolean congestionDraining, long ownerLaneBufferedBytes, boolean sendRetryPending,
        long highWaterBytes, long lowWaterBytes
    ) {
        boolean unstall = sendStalled && aggregateBufferedBytes < highWaterBytes
            && stalledBufferedBytes >= 0L && aggregateBufferedBytes < stalledBufferedBytes;
        boolean clearDrain = congestionDraining && ownerLaneBufferedBytes <= lowWaterBytes;
        RtcFlowDrainAction matched = null;
        for (RtcFlowDrainRow row : DEFAULT_RTC_FLOW_DRAIN_TABLE) {
            if (row.unstall == unstall && row.clearDrain == clearDrain
                && (row.retryPending == null || row.retryPending == sendRetryPending)) {
                if (matched != null) throw new IllegalStateException("Ambiguous RtcFlowDrainRow");
                matched = row.action;
            }
        }
        if (matched == null) throw new IllegalStateException("Unmatched RtcFlowDrainRow");
        return matched;
    }

    public enum ForegroundResumeAction {
        WAKE_BACKOFF_RECONNECT,
        SEND_FAST_LIVENESS_PROBE,
        KEEP_ACTIVE,
        NOOP
    }

    public static final class ForegroundResumeRow {
        final boolean inBackoff;
        final Boolean isOpen;
        final Boolean probePending;
        final Boolean silenceExceeded;
        final ForegroundResumeAction action;

        ForegroundResumeRow(boolean inBackoff, Boolean isOpen, Boolean probePending,
                            Boolean silenceExceeded, ForegroundResumeAction action) {
            this.inBackoff = inBackoff;
            this.isOpen = isOpen;
            this.probePending = probePending;
            this.silenceExceeded = silenceExceeded;
            this.action = action;
        }
    }

    public static final List<ForegroundResumeRow> DEFAULT_FOREGROUND_RESUME_TABLE = List.of(
        new ForegroundResumeRow(true, null, null, null, ForegroundResumeAction.WAKE_BACKOFF_RECONNECT),
        new ForegroundResumeRow(false, Boolean.TRUE, Boolean.FALSE, Boolean.TRUE, ForegroundResumeAction.SEND_FAST_LIVENESS_PROBE),
        new ForegroundResumeRow(false, Boolean.TRUE, Boolean.FALSE, Boolean.FALSE, ForegroundResumeAction.KEEP_ACTIVE),
        new ForegroundResumeRow(false, Boolean.TRUE, Boolean.TRUE, null, ForegroundResumeAction.KEEP_ACTIVE),
        new ForegroundResumeRow(false, Boolean.FALSE, null, null, ForegroundResumeAction.NOOP)
    );

    public static ForegroundResumeAction decideForegroundResumeAction(
        AndroidConnectionServiceSnapshot.State state,
        boolean inBackoff,
        boolean silenceExceeded,
        boolean probePending
    ) {
        boolean effectiveBackoff = inBackoff
            || state == AndroidConnectionServiceSnapshot.State.BACKOFF_RECONNECT;
        boolean effectiveOpen = !effectiveBackoff
            && (state == AndroidConnectionServiceSnapshot.State.MUX_READY
                || state == AndroidConnectionServiceSnapshot.State.CHANNELS_READY
                || state == AndroidConnectionServiceSnapshot.State.HEALTHY);
        ForegroundResumeAction matched = null;
        for (ForegroundResumeRow row : DEFAULT_FOREGROUND_RESUME_TABLE) {
            if (row.inBackoff == effectiveBackoff
                && (row.isOpen == null || row.isOpen == effectiveOpen)
                && (row.probePending == null || row.probePending == probePending)
                && (row.silenceExceeded == null || row.silenceExceeded == silenceExceeded)) {
                if (matched != null) throw new IllegalStateException("Ambiguous ForegroundResumeRow");
                matched = row.action;
            }
        }
        if (matched == null) throw new IllegalStateException("Unmatched ForegroundResumeRow");
        return matched;
    }
}
