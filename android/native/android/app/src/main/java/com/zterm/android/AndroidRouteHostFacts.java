package com.zterm.android;

import java.util.List;
import java.util.Map;
import java.util.LinkedHashMap;

/**
 * Pure host/address operators used by Android policy tables. These are
 * parsing and classification primitives (the Java equivalent of L0 operators),
 * not policy decisions: policy owners combine their boolean results through
 * declarative tables in {@link AndroidPolicyTable}.
 */
final class AndroidRouteHostFacts {
    private AndroidRouteHostFacts() {}

    static boolean nonEmpty(String value) {
        return value != null && !value.trim().isEmpty();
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

    static Map<String, Object> facts(Object... pairs) {
        Map<String, Object> facts = new LinkedHashMap<>();
        for (int index = 0; index + 1 < pairs.length; index += 2) {
            facts.put(String.valueOf(pairs[index]), pairs[index + 1]);
        }
        return facts;
    }

    static String enumName(Object value) {
        if (value == null) return null;
        return value.toString();
    }

    static AndroidRouteProfileStore.RouteProfile readFingerprintProfile(
        AndroidRouteProfileStore store, String targetKey, String networkFingerprint
    ) {
        if (store == null) return null;
        return store.readProfile(targetKey, networkFingerprint);
    }
}
