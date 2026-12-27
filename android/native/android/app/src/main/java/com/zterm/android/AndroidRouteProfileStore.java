package com.zterm.android;

import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Single owner for verified route profiles and short-TTL route failure memory.
 * Aligned with RustDesk's cached-route / REPORTED_RELAYS reconnect model:
 * once a target connects over a verified route, retain that profile so
 * reconnects reuse known-good network context instead of guessing from scratch.
 */
final class AndroidRouteProfileStore {
    static final long ROUTE_FAILURE_TTL_MS = 60_000L;

    static final class RouteProfile {
        final String lastGoodPath;
        final String lastEndpoint;
        final long lastRttMs;
        final long networkEpoch;
        final long verifiedAtMs;
        final String networkFingerprint;

        RouteProfile(String lastGoodPath, String lastEndpoint, long lastRttMs,
                     long networkEpoch, long verifiedAtMs) {
            this(lastGoodPath, lastEndpoint, lastRttMs, networkEpoch, verifiedAtMs, "unknown");
        }

        RouteProfile(String lastGoodPath, String lastEndpoint, long lastRttMs,
                     long networkEpoch, long verifiedAtMs, String networkFingerprint) {
            this.lastGoodPath = lastGoodPath;
            this.lastEndpoint = lastEndpoint;
            this.lastRttMs = lastRttMs;
            this.networkEpoch = networkEpoch;
            this.verifiedAtMs = verifiedAtMs;
            this.networkFingerprint = normalizeFingerprint(networkFingerprint);
        }
    }

    private static final class FailureBucket {
        long networkEpoch = -1L;
        final Map<String, Long> failedAtByPath = new HashMap<>();
    }

    private static String normalizeFingerprint(String networkFingerprint) {
        if (networkFingerprint == null) {
            return "unknown";
        }
        String trimmed = networkFingerprint.trim();
        return trimmed.isEmpty() ? "unknown" : trimmed;
    }

    private static String fingerprintProfileKey(String targetKey, String normalizedFingerprint) {
        return targetKey + "\u0000" + normalizedFingerprint;
    }

    private final Map<String, RouteProfile> profilesByTarget = new ConcurrentHashMap<>();
    private final Map<String, RouteProfile> profilesByTargetAndFingerprint = new ConcurrentHashMap<>();
    private final Map<String, FailureBucket> failuresByTarget = new ConcurrentHashMap<>();

    void recordSuccess(String targetKey, String path, String endpoint,
                       long rttMs, long networkEpoch, long nowMs) {
        recordSuccess(targetKey, path, endpoint, rttMs, networkEpoch, nowMs, null);
    }

    void recordSuccess(String targetKey, String path, String endpoint,
                       long rttMs, long networkEpoch, long nowMs, String networkFingerprint) {
        if (!AndroidRouteProfilePolicy.isValidEntry(
                targetKey != null, path != null, path == null || path.isEmpty())) {
            return;
        }
        String normalizedFingerprint = normalizeFingerprint(networkFingerprint);
        RouteProfile profile = new RouteProfile(
            path, endpoint == null ? "" : endpoint, rttMs, networkEpoch, nowMs, normalizedFingerprint);
        profilesByTarget.put(targetKey, profile);
        if (!"unknown".equals(normalizedFingerprint)) {
            profilesByTargetAndFingerprint.put(
                fingerprintProfileKey(targetKey, normalizedFingerprint), profile);
        }
        FailureBucket bucket = failuresByTarget.get(targetKey);
        if (bucket != null) {
            synchronized (bucket) {
                if (!AndroidRouteProfilePolicy.shouldResetBucket(bucket.networkEpoch == networkEpoch)) {
                    bucket.failedAtByPath.remove(path);
                }
            }
        }
    }

    void recordFailure(String targetKey, String path, long networkEpoch, long nowMs) {
        if (!AndroidRouteProfilePolicy.isValidEntry(
                targetKey != null, path != null, path == null || path.isEmpty())) {
            return;
        }
        FailureBucket bucket = failuresByTarget.computeIfAbsent(targetKey, key -> new FailureBucket());
        synchronized (bucket) {
            if (AndroidRouteProfilePolicy.shouldResetBucket(bucket.networkEpoch == networkEpoch)) {
                bucket.failedAtByPath.clear();
                bucket.networkEpoch = networkEpoch;
            }
            bucket.failedAtByPath.put(path, nowMs);
        }
    }

    RouteProfile readProfile(String targetKey) {
        if (targetKey == null) {
            return null;
        }
        return profilesByTarget.get(targetKey);
    }

    RouteProfile readProfile(String targetKey, String networkFingerprint) {
        if (targetKey == null) {
            return null;
        }
        String normalizedFingerprint = normalizeFingerprint(networkFingerprint);
        if ("unknown".equals(normalizedFingerprint)) {
            return null;
        }
        return profilesByTargetAndFingerprint.get(
            fingerprintProfileKey(targetKey, normalizedFingerprint));
    }

    boolean hasRecentFailure(String targetKey, String path, long networkEpoch, long nowMs) {
        FailureBucket bucket = targetKey == null || path == null ? null : failuresByTarget.get(targetKey);
        if (bucket == null) {
            return false;
        }
        synchronized (bucket) {
            Long failedAt = bucket.failedAtByPath.get(path);
            boolean ttlElapsed = failedAt != null && (nowMs - failedAt) >= ROUTE_FAILURE_TTL_MS;
            return AndroidRouteProfilePolicy.hasRecentFailure(
                true,
                bucket.networkEpoch == networkEpoch,
                failedAt != null,
                ttlElapsed);
        }
    }

    void clearFailuresForTarget(String targetKey) {
        if (targetKey != null) {
            failuresByTarget.remove(targetKey);
        }
    }

    void clearAll() {
        profilesByTarget.clear();
        profilesByTargetAndFingerprint.clear();
        failuresByTarget.clear();
    }
}
