package com.zterm.android;

import java.util.List;

/**
 * Single pure decision owner for Android route priority, LAN subnet matching,
 * target host resolution, and cached-profile reconnect decisions.
 */
final class AndroidRouteDecisionEngine {
    static final long RTT_TIE_BREAK_MIN_ADVANTAGE_MS = 20L;

    private AndroidRouteDecisionEngine() {}

    static int routeBandwidthRank(String path) {
        if (path == null) {
            return 0;
        }
        switch (path) {
            case "lan":
                return 5;
            case "ipv6":
            case "ipv4":
                return 4;
            case "rtc-direct":
            case "tailscale":
                return 3;
            case "ws-relay":
                return 2;
            case "rtc-relay":
                return 1;
            default:
                return 0;
        }
    }

    static boolean shouldFastPathRelay(AndroidRouteProfileStore profileStore,
                                       String targetKey,
                                       long networkEpoch,
                                       long nowMs) {
        if (profileStore == null || targetKey == null) {
            return false;
        }
        AndroidRouteProfileStore.RouteProfile profile = profileStore.readProfile(targetKey);
        return profile != null
            && profile.networkEpoch == networkEpoch
            && ("rtc-relay".equals(profile.lastGoodPath) || "ws-relay".equals(profile.lastGoodPath))
            && profileStore.hasRecentFailure(targetKey, "rtc-direct", networkEpoch, nowMs);
    }

    static boolean shouldProbeUpgrade(String currentPath,
                                      long currentRttMs,
                                      String candidatePath,
                                      AndroidRouteProfileStore profileStore,
                                      String targetKey,
                                      long networkEpoch,
                                      long nowMs) {
        if (candidatePath == null || candidatePath.equals(currentPath)) {
            return false;
        }
        int currentRank = routeBandwidthRank(currentPath);
        if (currentRank >= 5 && currentRttMs >= 0L && currentRttMs < 80L) {
            return false;
        }
        if (profileStore != null
            && profileStore.hasRecentFailure(targetKey, candidatePath, networkEpoch, nowMs)) {
            return false;
        }
        return routeBandwidthRank(candidatePath) >= currentRank;
    }

    static String resolveSameSubnetLanHost(AndroidConnectionServiceTarget target,
                                           List<int[]> localSubnets) {
        if (target == null) {
            return null;
        }
        if (target.lanHosts != null) {
            for (String host : target.lanHosts) {
                if (nonEmpty(host) && isLocalLanHost(host, localSubnets)) {
                    return host.trim();
                }
            }
        }
        if (nonEmpty(target.lanHost) && isLocalLanHost(target.lanHost, localSubnets)) {
            return target.lanHost.trim();
        }
        if (nonEmpty(target.bridgeHost) && isLocalLanHost(target.bridgeHost, localSubnets)) {
            return target.bridgeHost.trim();
        }
        return null;
    }

    static String hostFor(AndroidConnectionServiceTarget target,
                          AndroidConnectionServiceRoutePolicy routePolicy,
                          AndroidConnectionServiceRoutePolicy.Path path,
                          List<int[]> localSubnets) {
        if (target == null || path == null) {
            return null;
        }
        boolean manual = routePolicy != null
            && routePolicy.mode == AndroidConnectionServiceRoutePolicy.Mode.MANUAL;
        switch (path) {
            case LAN:
                String sameSubnetLan = resolveSameSubnetLanHost(target, localSubnets);
                if (sameSubnetLan != null) {
                    return sameSubnetLan;
                }
                if (manual) {
                    if (nonEmpty(target.lanHost)) return target.lanHost;
                    if (target.lanHosts != null && !target.lanHosts.isEmpty()) {
                        return target.lanHosts.get(0);
                    }
                    if (nonEmpty(target.bridgeHost) && !isLikelyTailscale(target.bridgeHost)) {
                        return target.bridgeHost;
                    }
                }
                return null;
            case TAILSCALE:
                if (nonEmpty(target.tailscaleHost)) return target.tailscaleHost;
                if (isLikelyTailscale(target.bridgeHost)) return target.bridgeHost;
                return null;
            case IPV6:
                if (nonEmpty(target.ipv6Host)) return target.ipv6Host;
                if (isLikelyIpv6(target.bridgeHost)) return target.bridgeHost;
                return null;
            case IPV4:
                if (nonEmpty(target.ipv4Host)) return target.ipv4Host;
                if (!isLikelyTailscale(target.bridgeHost) && !isLikelyIpv6(target.bridgeHost)
                    && (manual || !isPrivateOrLoopbackIpv4(target.bridgeHost))) {
                    return target.bridgeHost;
                }
                return null;
            case RTC_DIRECT:
                return null;
            case RTC_RELAY:
                if (nonEmpty(target.relayHostId) && nonEmpty(target.bridgeHost)) {
                    return target.bridgeHost;
                }
                return null;
            default:
                return null;
        }
    }

    static boolean isLocalLanHost(String host, List<int[]> localSubnets) {
        Integer remoteValue = parseNumericIpv4(host);
        if (remoteValue == null) {
            return false;
        }
        if (((remoteValue >>> 24) & 0xff) == 127) {
            return true;
        }
        if (localSubnets == null) {
            return false;
        }
        for (int[] subnet : localSubnets) {
            if (subnet != null && subnet.length >= 2 && (remoteValue & subnet[1]) == subnet[0]) {
                return true;
            }
        }
        return false;
    }

    static boolean isPrivateOrLoopbackIpv4(String host) {
        if (host == null || host.trim().isEmpty()) return false;
        String value = host.trim();
        if (value.contains("://")) {
            value = value.replaceFirst("^[a-z]+://", "").split("/", 2)[0].split(":", 2)[0];
        }
        String[] parts = value.split("\\.");
        if (parts.length != 4) return false;
        try {
            int first = Integer.parseInt(parts[0]);
            int second = Integer.parseInt(parts[1]);
            if (first == 10 || first == 127) return true;
            if (first == 192 && second == 168) return true;
            if (first == 172 && second >= 16 && second <= 31) return true;
        } catch (NumberFormatException ignored) {
            return false;
        }
        return false;
    }

    static Integer parseNumericIpv4(String host) {
        if (host == null) return null;
        String value = host.trim();
        if (value.isEmpty()) return null;
        String[] parts = value.split("\\.");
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
        if (host == null) return false;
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
        return trimmed.contains(":") && !trimmed.contains("://");
    }

    private static boolean nonEmpty(String value) {
        return value != null && !value.trim().isEmpty();
    }
}
