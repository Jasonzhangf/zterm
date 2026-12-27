// @policy-table
package com.zterm.android;

/**
 * Pure table-driven policy owner for Android host lock-state classification,
 * unlock admission, and circuit-breaker failure outcomes.
 *
 * Aligned 1:1 with `packages/daemon-lite/src/operators/host_unlock_policy.rs`.
 */
final class AndroidHostUnlockPolicy {
    enum UnlockAdmissionAction {
        INVALID_REQUEST,
        CLEAR_SAVED,
        WAKE_BLOCKED,
        WAKE_ONLY,
        CIRCUIT_BROKEN,
        KEYGUARD_BLOCKED,
        LOCKED_BFU_NO_CE_CREDENTIALS,
        MISSING_CREDENTIALS,
        EXECUTE_INLINE,
        EXECUTE_SAVED
    }

    enum UnlockFailureOutcome {
        TRIP_CIRCUIT_BREAKER,
        COOLDOWN_RETRY
    }

    static final AndroidPolicyTable DEFAULT_POLICY = AndroidPolicyTable.fromJson("""
        {
          "lockState": {
            "rows": [
              {"when": "!keyguardLocked", "result": "unlocked"},
              {"when": "!userUnlocked", "result": "locked-bfu"},
              {"when": "!interactive", "result": "screen-off"},
              {"when": "true", "result": "locked-afu"}
            ]
          },
          "unlockAdmission": {
            "rows": [
              {"when": "requestNull", "result": "INVALID_REQUEST"},
              {"when": "clearSaved", "result": "CLEAR_SAVED"},
              {"when": "wakeOnly && !canUnlock", "result": "WAKE_BLOCKED"},
              {"when": "wakeOnly", "result": "WAKE_ONLY"},
              {"when": "circuitBroken", "result": "CIRCUIT_BROKEN"},
              {"when": "!canUnlock", "result": "KEYGUARD_BLOCKED"},
              {"when": "!hasInlineSecret && !isSwipe && isBfu", "result": "LOCKED_BFU_NO_CE_CREDENTIALS"},
              {"when": "!hasInlineSecret && !isSwipe && !hasSavedCredential", "result": "MISSING_CREDENTIALS"},
              {"when": "!hasInlineSecret && !isSwipe", "result": "EXECUTE_SAVED"},
              {"when": "true", "result": "EXECUTE_INLINE"}
            ]
          },
          "failureOutcome": {
            "rows": [
              {"when": "nextConsecutiveFailures >= maxAttempts", "result": "TRIP_CIRCUIT_BREAKER"},
              {"when": "true", "result": "COOLDOWN_RETRY"}
            ]
          }
        }
        """);

    private AndroidHostUnlockPolicy() {}

    static String resolveLockState(boolean keyguardLocked, boolean userUnlocked, boolean interactive) {
        return resolveLockState(DEFAULT_POLICY, keyguardLocked, userUnlocked, interactive);
    }

    static String resolveLockState(
        AndroidPolicyTable policy,
        boolean keyguardLocked,
        boolean userUnlocked,
        boolean interactive
    ) {
        return policy.action(
            "lockState",
            AndroidRouteHostFacts.facts(
                "keyguardLocked", keyguardLocked,
                "userUnlocked", userUnlocked,
                "interactive", interactive
            )
        );
    }

    static UnlockAdmissionAction decideUnlockAdmission(
        boolean requestNull,
        boolean clearSaved,
        boolean wakeOnly,
        boolean circuitBroken,
        boolean canUnlock,
        boolean isSwipe,
        boolean hasInlineSecret,
        boolean isBfu,
        boolean hasSavedCredential
    ) {
        return decideUnlockAdmission(
            DEFAULT_POLICY,
            requestNull,
            clearSaved,
            wakeOnly,
            circuitBroken,
            canUnlock,
            isSwipe,
            hasInlineSecret,
            isBfu,
            hasSavedCredential
        );
    }

    static UnlockAdmissionAction decideUnlockAdmission(
        AndroidPolicyTable policy,
        boolean requestNull,
        boolean clearSaved,
        boolean wakeOnly,
        boolean circuitBroken,
        boolean canUnlock,
        boolean isSwipe,
        boolean hasInlineSecret,
        boolean isBfu,
        boolean hasSavedCredential
    ) {
        return UnlockAdmissionAction.valueOf(policy.action(
            "unlockAdmission",
            AndroidRouteHostFacts.facts(
                "requestNull", requestNull,
                "clearSaved", clearSaved,
                "wakeOnly", wakeOnly,
                "circuitBroken", circuitBroken,
                "canUnlock", canUnlock,
                "isSwipe", isSwipe,
                "hasInlineSecret", hasInlineSecret,
                "isBfu", isBfu,
                "hasSavedCredential", hasSavedCredential
            )
        ));
    }

    static UnlockFailureOutcome decideFailureOutcome(int nextConsecutiveFailures, int maxAttempts) {
        return decideFailureOutcome(DEFAULT_POLICY, nextConsecutiveFailures, maxAttempts);
    }

    static UnlockFailureOutcome decideFailureOutcome(
        AndroidPolicyTable policy,
        int nextConsecutiveFailures,
        int maxAttempts
    ) {
        return UnlockFailureOutcome.valueOf(policy.action(
            "failureOutcome",
            AndroidRouteHostFacts.facts(
                "nextConsecutiveFailures", nextConsecutiveFailures,
                "maxAttempts", maxAttempts
            )
        ));
    }
}
