package com.zterm.android;

import android.os.SystemClock;
import java.util.UUID;
import java.util.function.LongSupplier;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Single-writer input control lease with monotonic clock TTL, fencing tokens,
 * explicit takeover, and local physical emergency pause override.
 *
 * Shared by both {@code remote-window-input} and {@code remote-cu-*} agents.
 */
final class AndroidInputLeaseManager {
    static final long DEFAULT_LEASE_TTL_MS = 30_000L;
    static final long MIN_LEASE_TTL_MS = 1_000L;
    static final long MAX_LEASE_TTL_MS = 600_000L;
    static final String MODE_CONTROL = "control";
    static final String MODE_READ_ONLY = "read_only";

    interface ChangeListener {
        void onLeaseStateChanged();
    }

    static final class LeaseResult {
        final boolean ok;
        final String error;
        final String leaseId;
        final String holderClientId;
        final String mode;
        final long fencingToken;
        final long expiresAtMonoMs;

        LeaseResult(
            boolean ok,
            String error,
            String leaseId,
            String holderClientId,
            String mode,
            long fencingToken,
            long expiresAtMonoMs
        ) {
            this.ok = ok;
            this.error = error;
            this.leaseId = leaseId;
            this.holderClientId = holderClientId;
            this.mode = mode;
            this.fencingToken = fencingToken;
            this.expiresAtMonoMs = expiresAtMonoMs;
        }

        JSONObject toLeaseJson() throws JSONException {
            JSONObject obj = new JSONObject();
            obj.put("leaseId", leaseId);
            obj.put("holderClientId", holderClientId);
            obj.put("epoch", fencingToken);
            obj.put("fencingToken", fencingToken);
            obj.put("mode", mode);
            obj.put("expiresAtMonoMs", expiresAtMonoMs);
            return obj;
        }
    }

    private final LongSupplier clockMs;
    private final ChangeListener changeListener;
    private final Object lock = new Object();

    private long fencingToken = 0L;
    private String activeLeaseId = null;
    private String holderClientId = null;
    private String holderMode = MODE_CONTROL;
    private long expiresAtMonoMs = 0L;
    private boolean localPaused = false;
    private String lastReason = "";

    AndroidInputLeaseManager() {
        this(SystemClock::elapsedRealtime, null);
    }

    AndroidInputLeaseManager(LongSupplier clockMs, ChangeListener changeListener) {
        this.clockMs = clockMs != null ? clockMs : SystemClock::elapsedRealtime;
        this.changeListener = changeListener;
    }

    private void pruneExpiredLocked(long nowMs) {
        if (activeLeaseId != null && nowMs >= expiresAtMonoMs) {
            activeLeaseId = null;
            holderClientId = null;
            holderMode = MODE_CONTROL;
            expiresAtMonoMs = 0L;
            lastReason = "lease_expired";
        }
    }

    private static long clampTtl(long ttlMs) {
        long candidate = ttlMs <= 0L ? DEFAULT_LEASE_TTL_MS : ttlMs;
        return Math.max(MIN_LEASE_TTL_MS, Math.min(MAX_LEASE_TTL_MS, candidate));
    }

    private static String normalizeMode(String rawMode) {
        String lower = rawMode == null ? "" : rawMode.trim().toLowerCase(java.util.Locale.ROOT);
        return AndroidInputLeasePolicy.normalizeMode(rawMode == null, lower);
    }

    LeaseResult claim(String requesterId, String rawMode, long ttlMs, boolean takeover) {
        String normalizedRequester = requesterId == null ? "" : requesterId.trim();
        String mode = normalizeMode(rawMode);
        long boundedTtl = clampTtl(ttlMs);
        LeaseResult result;
        boolean changed = false;
        synchronized (lock) {
            long now = clockMs.getAsLong();
            pruneExpiredLocked(now);
            boolean hasActiveHolder = activeLeaseId != null && holderClientId != null;
            boolean sameHolder = hasActiveHolder && holderClientId.equals(normalizedRequester);
            AndroidInputLeasePolicy.ClaimAction action = AndroidInputLeasePolicy.decideClaim(
                normalizedRequester.isEmpty(), localPaused, MODE_CONTROL.equals(mode), hasActiveHolder, sameHolder, takeover
            );
            switch (action) {
                case REJECT_INVALID_REQUESTER:
                    return new LeaseResult(false, "invalid_requester", "", "", MODE_CONTROL, fencingToken, 0L);
                case REJECT_LOCAL_PAUSED:
                    return new LeaseResult(false, "local_paused", "", holderClientId != null ? holderClientId : "", mode, fencingToken, 0L);
                case REJECT_HELD_BY_OTHER:
                    return new LeaseResult(false, "lease_held_by_other", activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                case GRANT_TAKEOVER:
                case GRANT_CLAIM:
                    fencingToken += 1L;
                    activeLeaseId = "lease-" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
                    holderClientId = normalizedRequester;
                    holderMode = mode;
                    expiresAtMonoMs = now + boundedTtl;
                    lastReason = action == AndroidInputLeasePolicy.ClaimAction.GRANT_TAKEOVER ? "takeover" : "claimed";
                    result = new LeaseResult(true, null, activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                    changed = true;
                    break;
                default:
                    throw new IllegalStateException("Unhandled claim action: " + action);
            }
        }
        if (changed) {
            notifyListener();
        }
        return result;
    }

    LeaseResult renew(String requesterId, String leaseId, long incomingToken, long ttlMs) {
        long boundedTtl = clampTtl(ttlMs);
        synchronized (lock) {
            long now = clockMs.getAsLong();
            pruneExpiredLocked(now);
            boolean hasActiveHolder = activeLeaseId != null && holderClientId != null;
            boolean leaseIdMatches = leaseId == null || leaseId.isEmpty() || leaseId.equals(activeLeaseId);
            boolean requesterMatches = requesterId == null || requesterId.isEmpty() || requesterId.equals(holderClientId);
            AndroidInputLeasePolicy.RenewAction action = AndroidInputLeasePolicy.decideRenew(
                hasActiveHolder, incomingToken == fencingToken, leaseIdMatches, requesterMatches
            );
            switch (action) {
                case REJECT_EXPIRED:
                    return new LeaseResult(false, "lease_expired", "", "", MODE_CONTROL, fencingToken, 0L);
                case REJECT_STALE_TOKEN:
                    return new LeaseResult(false, "fencing_token_stale", activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                case REJECT_LEASE_ID_MISMATCH:
                    return new LeaseResult(false, "lease_id_mismatch", activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                case REJECT_HELD_BY_OTHER:
                    return new LeaseResult(false, "lease_held_by_other", activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                case RENEW:
                    expiresAtMonoMs = now + boundedTtl;
                    return new LeaseResult(true, null, activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                default:
                    throw new IllegalStateException("Unhandled renew action: " + action);
            }
        }
    }

    LeaseResult release(String requesterId, String leaseId, long incomingToken) {
        LeaseResult result;
        boolean changed = false;
        synchronized (lock) {
            long now = clockMs.getAsLong();
            pruneExpiredLocked(now);
            boolean hasActiveHolder = activeLeaseId != null;
            boolean leaseIdMatches = leaseId == null || leaseId.isEmpty() || leaseId.equals(activeLeaseId);
            boolean requesterMatches = requesterId == null || requesterId.isEmpty() || requesterId.equals(holderClientId);
            AndroidInputLeasePolicy.ReleaseAction action = AndroidInputLeasePolicy.decideRelease(
                hasActiveHolder, incomingToken > 0L, incomingToken == fencingToken, leaseIdMatches, requesterMatches
            );
            switch (action) {
                case NOOP_ALREADY_FREE:
                    return new LeaseResult(true, null, "", "", MODE_CONTROL, fencingToken, 0L);
                case REJECT_STALE_TOKEN:
                    return new LeaseResult(false, "fencing_token_stale", activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                case REJECT_LEASE_ID_MISMATCH:
                    return new LeaseResult(false, "lease_id_mismatch", activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                case REJECT_HELD_BY_OTHER:
                    return new LeaseResult(false, "lease_held_by_other", activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                case RELEASE:
                    fencingToken += 1L;
                    activeLeaseId = null;
                    holderClientId = null;
                    holderMode = MODE_CONTROL;
                    expiresAtMonoMs = 0L;
                    lastReason = "released";
                    result = new LeaseResult(true, null, "", "", MODE_CONTROL, fencingToken, 0L);
                    changed = true;
                    break;
                default:
                    throw new IllegalStateException("Unhandled release action: " + action);
            }
        }
        if (changed) {
            notifyListener();
        }
        return result;
    }

    long abort(String reason) {
        long nextToken;
        synchronized (lock) {
            fencingToken += 1L;
            activeLeaseId = null;
            holderClientId = null;
            holderMode = MODE_CONTROL;
            expiresAtMonoMs = 0L;
            lastReason = reason != null ? reason : "aborted";
            nextToken = fencingToken;
        }
        notifyListener();
        return nextToken;
    }

    /**
     * Authorizes a remote write (input event or CU action).
     * When {@code incomingToken} is {@code > 0}, it must match the active fencing token.
     */
    LeaseResult verifyWriteAccess(
        String requesterId,
        String leaseId,
        long incomingToken,
        boolean autoClaimIfFree
    ) {
        String normalizedRequester = requesterId == null ? "" : requesterId.trim();
        boolean changed = false;
        LeaseResult result;
        synchronized (lock) {
            long now = clockMs.getAsLong();
            pruneExpiredLocked(now);
            boolean hasActiveHolder = activeLeaseId != null && holderClientId != null;
            boolean leaseIdMatches = leaseId == null || leaseId.isEmpty() || leaseId.equals(activeLeaseId);
            boolean requesterMatches = normalizedRequester.isEmpty() || normalizedRequester.equals(holderClientId);
            AndroidInputLeasePolicy.WriteAccessAction action = AndroidInputLeasePolicy.decideWriteAccess(
                localPaused,
                hasActiveHolder,
                autoClaimIfFree,
                normalizedRequester.isEmpty(),
                incomingToken > 0L,
                incomingToken == fencingToken,
                MODE_READ_ONLY.equals(holderMode),
                leaseIdMatches,
                requesterMatches
            );
            switch (action) {
                case REJECT_LOCAL_PAUSED:
                    return new LeaseResult(false, "local_paused", activeLeaseId != null ? activeLeaseId : "", holderClientId != null ? holderClientId : "", holderMode, fencingToken, expiresAtMonoMs);
                case REJECT_EXPIRED:
                    return new LeaseResult(false, "lease_expired", "", "", MODE_CONTROL, fencingToken, 0L);
                case REJECT_STALE_TOKEN:
                    return new LeaseResult(false, "fencing_token_stale", activeLeaseId != null ? activeLeaseId : "", holderClientId != null ? holderClientId : "", holderMode, fencingToken, expiresAtMonoMs);
                case AUTO_CLAIM:
                    fencingToken += 1L;
                    activeLeaseId = "lease-" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
                    holderClientId = normalizedRequester;
                    holderMode = MODE_CONTROL;
                    expiresAtMonoMs = now + DEFAULT_LEASE_TTL_MS;
                    lastReason = "auto_claimed";
                    result = new LeaseResult(true, null, activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                    changed = true;
                    break;
                case REJECT_READ_ONLY:
                    return new LeaseResult(false, "lease_read_only", activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                case REJECT_LEASE_ID_MISMATCH:
                    return new LeaseResult(false, "lease_id_mismatch", activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                case REJECT_HELD_BY_OTHER:
                    return new LeaseResult(false, "lease_held_by_other", activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                case ALLOW_WRITE:
                    expiresAtMonoMs = now + DEFAULT_LEASE_TTL_MS;
                    result = new LeaseResult(true, null, activeLeaseId, holderClientId, holderMode, fencingToken, expiresAtMonoMs);
                    break;
                default:
                    throw new IllegalStateException("Unhandled write access action: " + action);
            }
        }
        if (changed) {
            notifyListener();
        }
        return result;
    }

    void releaseIfOwnedBy(String requesterId) {
        if (requesterId == null || requesterId.isEmpty()) {
            return;
        }
        boolean changed = false;
        synchronized (lock) {
            if (requesterId.equals(holderClientId)) {
                fencingToken += 1L;
                activeLeaseId = null;
                holderClientId = null;
                holderMode = MODE_CONTROL;
                expiresAtMonoMs = 0L;
                lastReason = "owner_disconnected";
                changed = true;
            }
        }
        if (changed) {
            notifyListener();
        }
    }

    void setLocalPaused(boolean paused) {
        boolean changed;
        synchronized (lock) {
            changed = (this.localPaused != paused);
            this.localPaused = paused;
            if (paused) {
                fencingToken += 1L;
                lastReason = "local_paused";
            }
        }
        if (changed) {
            notifyListener();
        }
    }

    boolean isLocalPaused() {
        synchronized (lock) {
            return localPaused;
        }
    }

    String getActiveHolder() {
        synchronized (lock) {
            pruneExpiredLocked(clockMs.getAsLong());
            return holderClientId;
        }
    }

    long getCurrentFencingToken() {
        synchronized (lock) {
            return fencingToken;
        }
    }

    JSONObject buildStatusJson() throws JSONException {
        synchronized (lock) {
            pruneExpiredLocked(clockMs.getAsLong());
            JSONObject obj = new JSONObject();
            obj.put("ownership", localPaused ? "local_paused" : (activeLeaseId != null ? "agent_active" : "human_active"));
            obj.put("localPaused", localPaused);
            obj.put("epoch", fencingToken);
            obj.put("fencingToken", fencingToken);
            obj.put("lastReason", lastReason);
            if (activeLeaseId != null && holderClientId != null) {
                JSONObject lease = new JSONObject();
                lease.put("leaseId", activeLeaseId);
                lease.put("holderClientId", holderClientId);
                lease.put("mode", holderMode);
                lease.put("epoch", fencingToken);
                lease.put("expiresAtMonoMs", expiresAtMonoMs);
                obj.put("lease", lease);
            } else {
                obj.put("lease", JSONObject.NULL);
            }
            return obj;
        }
    }

    private void notifyListener() {
        if (changeListener != null) {
            changeListener.onLeaseStateChanged();
        }
    }
}
