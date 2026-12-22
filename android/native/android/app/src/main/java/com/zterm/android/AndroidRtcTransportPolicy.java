// @policy-table
package com.zterm.android;

import java.util.HashMap;
import java.util.Map;

/**
 * Pure table-driven policy for the WebRTC transport backend: lane usability,
 * send-channel selection, data-channel/ICE transitions, and bulk fallback.
 */
final class AndroidRtcTransportPolicy {
    enum SendChannel { BULK, CONTROL, NONE }
    enum DataChannelAction { NOOP, PUBLISH_OPEN, SCHEDULE_STABILITY, CLOSE }
    enum IceAction { NOOP, CLOSE, SCHEDULE_DISCONNECTED_GRACE, CANCEL_AND_PUBLISH_PAIR }
    enum BulkAction { KEEP, RESET_TO_CONNECTING }

    private static final AndroidPolicyTable POLICY = AndroidPolicyTable.fromJson("""
        {
          "laneOpen": {
            "rows": [
              {"when": "disposed", "result": false},
              {"when": "laneBulk && bulkOpen", "result": true},
              {"when": "laneBulk && !bulkOpen && controlOpen", "result": true},
              {"when": "laneBulk && !bulkOpen && !controlOpen", "result": false},
              {"when": "!laneBulk && controlOpen", "result": true},
              {"when": "!laneBulk && !controlOpen", "result": false}
            ]
          },
          "sendChannel": {
            "rows": [
              {"when": "disposed || !laneOpen", "result": "NONE"},
              {"when": "laneBulk && bulkOpen", "result": "BULK"},
              {"when": "true", "result": "CONTROL"}
            ]
          },
          "dataChannel": {
            "rows": [
              {"when": "disposed", "result": "NOOP"},
              {"when": "isOpen && !alreadyPublished && direct && directStabilityPositive", "result": "SCHEDULE_STABILITY"},
              {"when": "isOpen && !alreadyPublished", "result": "PUBLISH_OPEN"},
              {"when": "isClosed", "result": "CLOSE"},
              {"when": "true", "result": "NOOP"}
            ]
          },
          "ice": {
            "rows": [
              {"when": "disposed", "result": "NOOP"},
              {"when": "failedOrClosed", "result": "CLOSE"},
              {"when": "disconnected", "result": "SCHEDULE_DISCONNECTED_GRACE"},
              {"when": "connectedOrCompleted", "result": "CANCEL_AND_PUBLISH_PAIR"},
              {"when": "true", "result": "NOOP"}
            ]
          },
          "bulk": {
            "rows": [
              {"when": "disposed", "result": "KEEP"},
              {"when": "closed", "result": "RESET_TO_CONNECTING"},
              {"when": "true", "result": "KEEP"}
            ]
          }
        }
        """);

    private AndroidRtcTransportPolicy() {}

    static boolean isOpen(boolean disposed, boolean laneBulk, boolean bulkOpen, boolean controlOpen) {
        Map<String, Object> facts = new HashMap<>();
        facts.put("disposed", disposed);
        facts.put("laneBulk", laneBulk);
        facts.put("bulkOpen", bulkOpen);
        facts.put("controlOpen", controlOpen);
        return (Boolean) POLICY.evaluate("laneOpen", facts);
    }

    static SendChannel sendChannel(boolean disposed, boolean laneBulk, boolean laneOpen, boolean bulkOpen) {
        Map<String, Object> facts = new HashMap<>();
        facts.put("disposed", disposed);
        facts.put("laneBulk", laneBulk);
        facts.put("laneOpen", laneOpen);
        facts.put("bulkOpen", bulkOpen);
        return SendChannel.valueOf(POLICY.action("sendChannel", facts));
    }

    static DataChannelAction dataChannelAction(
            boolean disposed, boolean isOpen, boolean alreadyPublished,
            boolean isClosed, boolean direct, boolean directStabilityPositive) {
        Map<String, Object> facts = new HashMap<>();
        facts.put("disposed", disposed);
        facts.put("isOpen", isOpen);
        facts.put("alreadyPublished", alreadyPublished);
        facts.put("isClosed", isClosed);
        facts.put("direct", direct);
        facts.put("directStabilityPositive", directStabilityPositive);
        return DataChannelAction.valueOf(POLICY.action("dataChannel", facts));
    }

    static IceAction iceAction(
            boolean disposed, boolean failedOrClosed, boolean disconnected, boolean connectedOrCompleted) {
        Map<String, Object> facts = new HashMap<>();
        facts.put("disposed", disposed);
        facts.put("failedOrClosed", failedOrClosed);
        facts.put("disconnected", disconnected);
        facts.put("connectedOrCompleted", connectedOrCompleted);
        return IceAction.valueOf(POLICY.action("ice", facts));
    }

    static BulkAction bulkAction(boolean disposed, boolean closed) {
        Map<String, Object> facts = new HashMap<>();
        facts.put("disposed", disposed);
        facts.put("closed", closed);
        return BulkAction.valueOf(POLICY.action("bulk", facts));
    }
}
