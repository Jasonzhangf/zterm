// @policy-table
package com.zterm.android;

import java.util.Map;

/**
 * Pure table-driven lifecycle policy owner for Android host daemon mode
 * normalization, mode switching, restart-intensity circuit breaking, and
 * accessibility auto-enable strategy selection.
 */
final class AndroidHostLifecyclePolicy {
    enum ModeSwitchAction {
        SWITCH_TO_STANDARD,
        SWITCH_TO_SHIZUKU,
        SWITCH_TO_ROOT
    }

    enum RestartDecisionAction {
        CIRCUIT_BREAK,
        RESTART
    }

    enum A11yEnableStrategy {
        ALREADY_ENABLED,
        CONTEXT_UNAVAILABLE,
        DIRECT_WRITE_SECURE_SETTINGS,
        VIA_PRIVILEGED_WORKER,
        VIA_SHIZUKU,
        OPEN_SETTINGS_FALLBACK,
        UNAVAILABLE
    }

    static final class ModeSwitchPlan {
        final ModeSwitchAction action;
        final boolean stopShizuku;
        final boolean stopRoot;
        final boolean startShizuku;
        final boolean startRoot;
        final boolean autoEnableA11y;

        ModeSwitchPlan(
            ModeSwitchAction action,
            boolean stopShizuku,
            boolean stopRoot,
            boolean startShizuku,
            boolean startRoot,
            boolean autoEnableA11y
        ) {
            this.action = action;
            this.stopShizuku = stopShizuku;
            this.stopRoot = stopRoot;
            this.startShizuku = startShizuku;
            this.startRoot = startRoot;
            this.autoEnableA11y = autoEnableA11y;
        }
    }

    static final AndroidPolicyTable DEFAULT_POLICY = AndroidPolicyTable.fromJson("""
        {
          "normalizePreferredMode": {
            "rows": [
              {"when": "rawLower == 'shizuku-adb'", "result": "shizuku"},
              {"when": "isValidMode", "result": {"fact": "rawLower"}},
              {"when": "true", "result": "standard"}
            ]
          },
          "modeSwitchAction": {
            "rows": [
              {"when": "mode == 'shizuku'", "result": "SWITCH_TO_SHIZUKU"},
              {"when": "mode == 'root'", "result": "SWITCH_TO_ROOT"},
              {"when": "true", "result": "SWITCH_TO_STANDARD"}
            ]
          },
          "modeSwitchStopShizuku": {
            "rows": [
              {"when": "mode in ['standard', 'root'] && shizukuBound", "result": true},
              {"when": "true", "result": false}
            ]
          },
          "modeSwitchStopRoot": {
            "rows": [
              {"when": "mode == 'standard' && workerConnected", "result": true},
              {"when": "mode == 'shizuku' && workerConnected && workerTierRoot", "result": true},
              {"when": "true", "result": false}
            ]
          },
          "modeSwitchStartShizuku": {
            "rows": [
              {"when": "mode == 'shizuku'", "result": true},
              {"when": "true", "result": false}
            ]
          },
          "modeSwitchStartRoot": {
            "rows": [
              {"when": "mode == 'root'", "result": true},
              {"when": "true", "result": false}
            ]
          },
          "modeSwitchAutoEnableA11y": {
            "rows": [
              {"when": "mode == 'standard'", "result": true},
              {"when": "true", "result": false}
            ]
          },
          "restartIntensity": {
            "rows": [
              {"when": "restartsInWindow >= maxRestarts", "result": "CIRCUIT_BREAK"},
              {"when": "true", "result": "RESTART"}
            ]
          },
          "a11yEnableStrategy": {
            "rows": [
              {"when": "alreadyEnabled", "result": "ALREADY_ENABLED"},
              {"when": "!hasContext", "result": "CONTEXT_UNAVAILABLE"},
              {"when": "writeSecureGranted", "result": "DIRECT_WRITE_SECURE_SETTINGS"},
              {"when": "hasPrivilegedWorker", "result": "VIA_PRIVILEGED_WORKER"},
              {"when": "shizukuReady", "result": "VIA_SHIZUKU"},
              {"when": "openSettingsFallback", "result": "OPEN_SETTINGS_FALLBACK"},
              {"when": "true", "result": "UNAVAILABLE"}
            ]
          }
        }
        """);

    private AndroidHostLifecyclePolicy() {}

    static String normalizePreferredMode(String rawLower, boolean isValidMode) {
        return normalizePreferredMode(DEFAULT_POLICY, rawLower, isValidMode);
    }

    static String normalizePreferredMode(AndroidPolicyTable policy, String rawLower, boolean isValidMode) {
        return policy.action(
            "normalizePreferredMode",
            AndroidRouteHostFacts.facts("rawLower", rawLower, "isValidMode", isValidMode)
        );
    }

    static ModeSwitchPlan resolveModeSwitchPlan(
        String mode,
        boolean shizukuBound,
        boolean workerConnected,
        boolean workerTierRoot
    ) {
        return resolveModeSwitchPlan(DEFAULT_POLICY, mode, shizukuBound, workerConnected, workerTierRoot);
    }

    static ModeSwitchPlan resolveModeSwitchPlan(
        AndroidPolicyTable policy,
        String mode,
        boolean shizukuBound,
        boolean workerConnected,
        boolean workerTierRoot
    ) {
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "mode", mode,
            "shizukuBound", shizukuBound,
            "workerConnected", workerConnected,
            "workerTierRoot", workerTierRoot
        );
        return new ModeSwitchPlan(
            ModeSwitchAction.valueOf(policy.action("modeSwitchAction", facts)),
            policy.flag("modeSwitchStopShizuku", facts),
            policy.flag("modeSwitchStopRoot", facts),
            policy.flag("modeSwitchStartShizuku", facts),
            policy.flag("modeSwitchStartRoot", facts),
            policy.flag("modeSwitchAutoEnableA11y", facts)
        );
    }

    static RestartDecisionAction decideRestartIntensity(int restartsInWindow, int maxRestarts) {
        return decideRestartIntensity(DEFAULT_POLICY, restartsInWindow, maxRestarts);
    }

    static RestartDecisionAction decideRestartIntensity(
        AndroidPolicyTable policy,
        int restartsInWindow,
        int maxRestarts
    ) {
        return RestartDecisionAction.valueOf(policy.action(
            "restartIntensity",
            AndroidRouteHostFacts.facts("restartsInWindow", restartsInWindow, "maxRestarts", maxRestarts)
        ));
    }

    static A11yEnableStrategy decideA11yEnableStrategy(
        boolean alreadyEnabled,
        boolean hasContext,
        boolean writeSecureGranted,
        boolean hasPrivilegedWorker,
        boolean shizukuReady,
        boolean openSettingsFallback
    ) {
        return decideA11yEnableStrategy(
            DEFAULT_POLICY,
            alreadyEnabled,
            hasContext,
            writeSecureGranted,
            hasPrivilegedWorker,
            shizukuReady,
            openSettingsFallback
        );
    }

    static A11yEnableStrategy decideA11yEnableStrategy(
        AndroidPolicyTable policy,
        boolean alreadyEnabled,
        boolean hasContext,
        boolean writeSecureGranted,
        boolean hasPrivilegedWorker,
        boolean shizukuReady,
        boolean openSettingsFallback
    ) {
        return A11yEnableStrategy.valueOf(policy.action(
            "a11yEnableStrategy",
            AndroidRouteHostFacts.facts(
                "alreadyEnabled", alreadyEnabled,
                "hasContext", hasContext,
                "writeSecureGranted", writeSecureGranted,
                "hasPrivilegedWorker", hasPrivilegedWorker,
                "shizukuReady", shizukuReady,
                "openSettingsFallback", openSettingsFallback
            )
        ));
    }
}
