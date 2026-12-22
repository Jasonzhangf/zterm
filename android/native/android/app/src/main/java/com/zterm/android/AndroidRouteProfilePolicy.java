// @policy-table
package com.zterm.android;

import java.util.HashMap;
import java.util.Map;

/**
 * Pure table-driven policy for route profile validity, network-epoch bucket
 * reset, and short-TTL failure lookup.
 */
final class AndroidRouteProfilePolicy {
    private static final AndroidPolicyTable POLICY = AndroidPolicyTable.fromJson("""
        {
          "validEntry": {
            "rows": [
              {"when": "!targetPresent || !pathPresent || pathEmpty", "result": false},
              {"when": "true", "result": true}
            ]
          },
          "bucketEpoch": {
            "rows": [
              {"when": "epochMatches", "result": "KEEP"},
              {"when": "!epochMatches", "result": "RESET"}
            ]
          },
          "recentFailure": {
            "rows": [
              {"when": "!bucketPresent", "result": false},
              {"when": "!epochMatches", "result": false},
              {"when": "!failedAtPresent", "result": false},
              {"when": "ttlElapsed", "result": false},
              {"when": "true", "result": true}
            ]
          }
        }
        """);

    private AndroidRouteProfilePolicy() {}

    static boolean isValidEntry(boolean targetPresent, boolean pathPresent, boolean pathEmpty) {
        Map<String, Object> facts = new HashMap<>();
        facts.put("targetPresent", targetPresent);
        facts.put("pathPresent", pathPresent);
        facts.put("pathEmpty", pathEmpty);
        return (Boolean) POLICY.evaluate("validEntry", facts);
    }

    static boolean shouldResetBucket(boolean epochMatches) {
        Map<String, Object> facts = new HashMap<>();
        facts.put("epochMatches", epochMatches);
        return "RESET".equals(POLICY.action("bucketEpoch", facts));
    }

    static boolean hasRecentFailure(boolean bucketPresent, boolean epochMatches,
                                    boolean failedAtPresent, boolean ttlElapsed) {
        Map<String, Object> facts = new HashMap<>();
        facts.put("bucketPresent", bucketPresent);
        facts.put("epochMatches", epochMatches);
        facts.put("failedAtPresent", failedAtPresent);
        facts.put("ttlElapsed", ttlElapsed);
        return (Boolean) POLICY.evaluate("recentFailure", facts);
    }
}
