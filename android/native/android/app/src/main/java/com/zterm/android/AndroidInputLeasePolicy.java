// @policy-table
package com.zterm.android;

/**
 * Pure table-driven policy owner for Android single-writer input lease
 * arbitration and fencing-token verification.
 *
 * Aligned 1:1 with `packages/daemon-lite/src/operators/android_input_lease_policy.rs`.
 */
final class AndroidInputLeasePolicy {
    enum ClaimAction {
        REJECT_INVALID_REQUESTER,
        REJECT_LOCAL_PAUSED,
        REJECT_HELD_BY_OTHER,
        GRANT_TAKEOVER,
        GRANT_CLAIM
    }

    enum RenewAction {
        REJECT_EXPIRED,
        REJECT_STALE_TOKEN,
        REJECT_LEASE_ID_MISMATCH,
        REJECT_HELD_BY_OTHER,
        RENEW
    }

    enum ReleaseAction {
        NOOP_ALREADY_FREE,
        REJECT_STALE_TOKEN,
        REJECT_LEASE_ID_MISMATCH,
        REJECT_HELD_BY_OTHER,
        RELEASE
    }

    enum WriteAccessAction {
        REJECT_LOCAL_PAUSED,
        REJECT_EXPIRED,
        REJECT_STALE_TOKEN,
        AUTO_CLAIM,
        REJECT_READ_ONLY,
        REJECT_LEASE_ID_MISMATCH,
        REJECT_HELD_BY_OTHER,
        ALLOW_WRITE
    }

    static final AndroidPolicyTable DEFAULT_POLICY = AndroidPolicyTable.fromJson("""
        {
          "normalizeMode": {
            "rows": [
              {"when": "!rawNull && normalizedLower in ['read_only', 'read-only', 'observe']", "result": "read_only"},
              {"when": "true", "result": "control"}
            ]
          },
          "claim": {
            "rows": [
              {"when": "requesterEmpty", "result": "REJECT_INVALID_REQUESTER"},
              {"when": "localPaused && isControlMode", "result": "REJECT_LOCAL_PAUSED"},
              {"when": "hasActiveHolder && !sameHolder && !takeover", "result": "REJECT_HELD_BY_OTHER"},
              {"when": "hasActiveHolder && takeover", "result": "GRANT_TAKEOVER"},
              {"when": "true", "result": "GRANT_CLAIM"}
            ]
          },
          "renew": {
            "rows": [
              {"when": "!hasActiveHolder", "result": "REJECT_EXPIRED"},
              {"when": "!tokenMatches", "result": "REJECT_STALE_TOKEN"},
              {"when": "!leaseIdMatches", "result": "REJECT_LEASE_ID_MISMATCH"},
              {"when": "!requesterMatches", "result": "REJECT_HELD_BY_OTHER"},
              {"when": "true", "result": "RENEW"}
            ]
          },
          "release": {
            "rows": [
              {"when": "!hasActiveHolder", "result": "NOOP_ALREADY_FREE"},
              {"when": "tokenProvided && !tokenMatches", "result": "REJECT_STALE_TOKEN"},
              {"when": "!leaseIdMatches", "result": "REJECT_LEASE_ID_MISMATCH"},
              {"when": "!requesterMatches", "result": "REJECT_HELD_BY_OTHER"},
              {"when": "true", "result": "RELEASE"}
            ]
          },
          "writeAccess": {
            "rows": [
              {"when": "localPaused", "result": "REJECT_LOCAL_PAUSED"},
              {"when": "!hasActiveHolder && (!autoClaimIfFree || requesterEmpty)", "result": "REJECT_EXPIRED"},
              {"when": "!hasActiveHolder && tokenProvided && !tokenMatches", "result": "REJECT_STALE_TOKEN"},
              {"when": "!hasActiveHolder", "result": "AUTO_CLAIM"},
              {"when": "readOnlyHolder", "result": "REJECT_READ_ONLY"},
              {"when": "tokenProvided && !tokenMatches", "result": "REJECT_STALE_TOKEN"},
              {"when": "!leaseIdMatches", "result": "REJECT_LEASE_ID_MISMATCH"},
              {"when": "!requesterMatches", "result": "REJECT_HELD_BY_OTHER"},
              {"when": "true", "result": "ALLOW_WRITE"}
            ]
          }
        }
        """);

    private AndroidInputLeasePolicy() {}

    static String normalizeMode(boolean rawNull, String normalizedLower) {
        return normalizeMode(DEFAULT_POLICY, rawNull, normalizedLower);
    }

    static String normalizeMode(AndroidPolicyTable policy, boolean rawNull, String normalizedLower) {
        return policy.action(
            "normalizeMode",
            AndroidRouteHostFacts.facts("rawNull", rawNull, "normalizedLower", normalizedLower)
        );
    }

    static ClaimAction decideClaim(
        boolean requesterEmpty,
        boolean localPaused,
        boolean isControlMode,
        boolean hasActiveHolder,
        boolean sameHolder,
        boolean takeover
    ) {
        return decideClaim(DEFAULT_POLICY, requesterEmpty, localPaused, isControlMode, hasActiveHolder, sameHolder, takeover);
    }

    static ClaimAction decideClaim(
        AndroidPolicyTable policy,
        boolean requesterEmpty,
        boolean localPaused,
        boolean isControlMode,
        boolean hasActiveHolder,
        boolean sameHolder,
        boolean takeover
    ) {
        return ClaimAction.valueOf(policy.action(
            "claim",
            AndroidRouteHostFacts.facts(
                "requesterEmpty", requesterEmpty,
                "localPaused", localPaused,
                "isControlMode", isControlMode,
                "hasActiveHolder", hasActiveHolder,
                "sameHolder", sameHolder,
                "takeover", takeover
            )
        ));
    }

    static RenewAction decideRenew(
        boolean hasActiveHolder,
        boolean tokenMatches,
        boolean leaseIdMatches,
        boolean requesterMatches
    ) {
        return decideRenew(DEFAULT_POLICY, hasActiveHolder, tokenMatches, leaseIdMatches, requesterMatches);
    }

    static RenewAction decideRenew(
        AndroidPolicyTable policy,
        boolean hasActiveHolder,
        boolean tokenMatches,
        boolean leaseIdMatches,
        boolean requesterMatches
    ) {
        return RenewAction.valueOf(policy.action(
            "renew",
            AndroidRouteHostFacts.facts(
                "hasActiveHolder", hasActiveHolder,
                "tokenMatches", tokenMatches,
                "leaseIdMatches", leaseIdMatches,
                "requesterMatches", requesterMatches
            )
        ));
    }

    static ReleaseAction decideRelease(
        boolean hasActiveHolder,
        boolean tokenProvided,
        boolean tokenMatches,
        boolean leaseIdMatches,
        boolean requesterMatches
    ) {
        return decideRelease(DEFAULT_POLICY, hasActiveHolder, tokenProvided, tokenMatches, leaseIdMatches, requesterMatches);
    }

    static ReleaseAction decideRelease(
        AndroidPolicyTable policy,
        boolean hasActiveHolder,
        boolean tokenProvided,
        boolean tokenMatches,
        boolean leaseIdMatches,
        boolean requesterMatches
    ) {
        return ReleaseAction.valueOf(policy.action(
            "release",
            AndroidRouteHostFacts.facts(
                "hasActiveHolder", hasActiveHolder,
                "tokenProvided", tokenProvided,
                "tokenMatches", tokenMatches,
                "leaseIdMatches", leaseIdMatches,
                "requesterMatches", requesterMatches
            )
        ));
    }

    static WriteAccessAction decideWriteAccess(
        boolean localPaused,
        boolean hasActiveHolder,
        boolean autoClaimIfFree,
        boolean requesterEmpty,
        boolean tokenProvided,
        boolean tokenMatches,
        boolean readOnlyHolder,
        boolean leaseIdMatches,
        boolean requesterMatches
    ) {
        return decideWriteAccess(
            DEFAULT_POLICY,
            localPaused,
            hasActiveHolder,
            autoClaimIfFree,
            requesterEmpty,
            tokenProvided,
            tokenMatches,
            readOnlyHolder,
            leaseIdMatches,
            requesterMatches
        );
    }

    static WriteAccessAction decideWriteAccess(
        AndroidPolicyTable policy,
        boolean localPaused,
        boolean hasActiveHolder,
        boolean autoClaimIfFree,
        boolean requesterEmpty,
        boolean tokenProvided,
        boolean tokenMatches,
        boolean readOnlyHolder,
        boolean leaseIdMatches,
        boolean requesterMatches
    ) {
        return WriteAccessAction.valueOf(policy.action(
            "writeAccess",
            AndroidRouteHostFacts.facts(
                "localPaused", localPaused,
                "hasActiveHolder", hasActiveHolder,
                "autoClaimIfFree", autoClaimIfFree,
                "requesterEmpty", requesterEmpty,
                "tokenProvided", tokenProvided,
                "tokenMatches", tokenMatches,
                "readOnlyHolder", readOnlyHolder,
                "leaseIdMatches", leaseIdMatches,
                "requesterMatches", requesterMatches
            )
        ));
    }
}
