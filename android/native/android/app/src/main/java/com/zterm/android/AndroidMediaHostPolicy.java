// @policy-table
package com.zterm.android;

/**
 * Pure table-driven policy owner for Android media host ICE adaptation,
 * audio route normalization, display rotation, control/input/CU routing,
 * privileged worker tier/command dispatch, and local IPC HTTP endpoints.
 *
 * Pure JDK + `org.json` only so `AndroidShellWorkerMain` can load this class
 * inside standalone `app_process` without Capacitor or Activity dependencies.
 */
final class AndroidMediaHostPolicy {
    enum IceAdaptationAction {
        UPGRADE_LAN_RESTART_CAPTURE,
        UPGRADE_LAN_BITRATE_ONLY,
        UPGRADE_LAN_SENDER_ONLY,
        CLAMP_RELAY_RESTART_CAPTURE,
        CLAMP_RELAY_BITRATE_ONLY,
        CLAMP_RELAY_SENDER_ONLY,
        NOOP
    }

    enum AudioRouteAction {
        HOST_ONLY,
        REMOTE_MUTE_HOST,
        BOTH
    }

    enum ControlMessageRoute {
        STREAM_START_V2,
        STREAM_ANSWER_V2,
        ICE_CANDIDATE,
        QUALITY_REQUEST,
        HEARTBEAT,
        STREAM_STOP,
        STREAM_UPDATE_FOCUS,
        SHORTCUTS_GET,
        CLIPBOARD_GET,
        CLIPBOARD_SET,
        CLIPBOARD_PASTE,
        LAUNCH_UNSUPPORTED,
        CLOSE_UNSUPPORTED,
        VIRTUAL_MIC_STATE,
        VIRTUAL_MIC_IGNORE,
        CU_CONFIG_UNSUPPORTED,
        CU_HANDOFF_UNSUPPORTED,
        STAGE_RELAYOUT,
        DESKTOP_ONLY_IGNORE,
        REMOTE_INPUT,
        AUDIO_START,
        AUDIO_STOP,
        HOST_PRIVACY_SET,
        CU_STATUS,
        CU_CLAIM,
        CU_HEARTBEAT,
        CU_RELEASE,
        CU_ABORT,
        CU_SCREENSHOT,
        CU_TREE,
        CU_ACT,
        UNSUPPORTED
    }

    enum InputEventRoute {
        ANDROID_ACTION,
        CLICK,
        POINTER,
        GESTURE,
        SCROLL,
        KEY,
        FOCUS,
        UNSUPPORTED
    }

    enum CuStepRoute {
        TAP,
        SWIPE,
        TEXT,
        ACTION,
        UNSUPPORTED
    }

    enum WorkerCommandRoute {
        PING,
        INJECT_INPUT,
        QUERY_IME_STATE,
        SET_HOST_AUDIO_MUTE,
        WAKE_SCREEN,
        H264_STREAM_CONTROL,
        SET_DISPLAY_SIZE,
        RESET_DISPLAY_SIZE,
        SET_DISPLAY_POWER,
        CAPTURE_FRAME,
        DUMP_UI_TREE,
        UNLOCK_SCREEN,
        ENABLE_ACCESSIBILITY,
        SHUTDOWN,
        UNKNOWN
    }

    enum IpcEndpointRoute {
        GET_STATUS,
        GET_TARGETS,
        GET_UNLOCK_STATUS,
        POST_UNLOCK,
        GET_WS,
        NOT_FOUND
    }

    static final AndroidPolicyTable DEFAULT_POLICY = AndroidPolicyTable.fromJson("""
        {
          "iceAdaptation": {
            "derive": {
              "doLanUpgrade": "!relayOnly && isLanDirect && !selectedLanDirect",
              "doRelayClamp": "!relayOnly && isRelay && !selectedRelayPair"
            },
            "rows": [
              {"when": "doLanUpgrade && privilegedH264Active && needsLanCaptureUpgrade", "result": "UPGRADE_LAN_RESTART_CAPTURE"},
              {"when": "doLanUpgrade && privilegedH264Active", "result": "UPGRADE_LAN_BITRATE_ONLY"},
              {"when": "doLanUpgrade", "result": "UPGRADE_LAN_SENDER_ONLY"},
              {"when": "doRelayClamp && privilegedH264Active && needsRelayCaptureClamp", "result": "CLAMP_RELAY_RESTART_CAPTURE"},
              {"when": "doRelayClamp && privilegedH264Active", "result": "CLAMP_RELAY_BITRATE_ONLY"},
              {"when": "doRelayClamp", "result": "CLAMP_RELAY_SENDER_ONLY"},
              {"when": "true", "result": "NOOP"}
            ]
          },
          "audioRoute": {
            "rows": [
              {"when": "rawMode in ['both', 'host-only', 'remote-mute-host']", "result": {"fact": "rawMode"}},
              {"when": "muteHost", "result": "remote-mute-host"},
              {"when": "true", "result": "both"}
            ]
          },
          "audioRouteAction": {
            "rows": [
              {"when": "routeMode == 'host-only'", "result": "HOST_ONLY"},
              {"when": "routeMode == 'both'", "result": "BOTH"},
              {"when": "true", "result": "REMOTE_MUTE_HOST"}
            ]
          },
          "displayRotationDeg": {
            "rows": [
              {"when": "surfaceRotation == 1", "result": 90},
              {"when": "surfaceRotation == 2", "result": 180},
              {"when": "surfaceRotation == 3", "result": 270},
              {"when": "true", "result": 0}
            ]
          },
          "namedAndroidKeyCode": {
            "rows": [
              {"when": "key == 'Backspace'", "result": 67},
              {"when": "key in ['Enter', 'Return']", "result": 66},
              {"when": "key == 'Tab'", "result": 61},
              {"when": "key == 'Delete'", "result": 112},
              {"when": "key == 'ArrowUp'", "result": 19},
              {"when": "key == 'ArrowDown'", "result": 20},
              {"when": "key == 'ArrowLeft'", "result": 21},
              {"when": "key == 'ArrowRight'", "result": 22},
              {"when": "key in ['Space', ' ']", "result": 62},
              {"when": "true", "result": null}
            ]
          },
          "controlMessageRoute": {
            "rows": [
              {"when": "type == 'remote-window-stream-start-v2-request'", "result": "STREAM_START_V2"},
              {"when": "type == 'remote-window-stream-answer-v2'", "result": "STREAM_ANSWER_V2"},
              {"when": "type == 'remote-window-stream-ice-candidate'", "result": "ICE_CANDIDATE"},
              {"when": "type == 'remote-window-stream-quality-request'", "result": "QUALITY_REQUEST"},
              {"when": "type == 'remote-window-stream-heartbeat'", "result": "HEARTBEAT"},
              {"when": "type == 'remote-window-stream-stop-request'", "result": "STREAM_STOP"},
              {"when": "type == 'remote-window-stream-update-focus'", "result": "STREAM_UPDATE_FOCUS"},
              {"when": "type in ['remote-window-shortcuts-get-request', 'remote-window-shortcuts-sync-request']", "result": "SHORTCUTS_GET"},
              {"when": "type == 'remote-clipboard-get'", "result": "CLIPBOARD_GET"},
              {"when": "type == 'remote-clipboard-set'", "result": "CLIPBOARD_SET"},
              {"when": "type == 'remote-clipboard-paste'", "result": "CLIPBOARD_PASTE"},
              {"when": "type == 'remote-window-launch-request'", "result": "LAUNCH_UNSUPPORTED"},
              {"when": "type == 'remote-window-close-request'", "result": "CLOSE_UNSUPPORTED"},
              {"when": "type in ['virtual-mic-start', 'virtual-mic-stop']", "result": "VIRTUAL_MIC_STATE"},
              {"when": "type in ['virtual-mic-audio', 'virtual-mic-ptt-down', 'virtual-mic-ptt-up']", "result": "VIRTUAL_MIC_IGNORE"},
              {"when": "type == 'remote-cu-config-set'", "result": "CU_CONFIG_UNSUPPORTED"},
              {"when": "type == 'remote-cu-handoff-request'", "result": "CU_HANDOFF_UNSUPPORTED"},
              {"when": "type == 'remote-window-stage-relayout-request'", "result": "STAGE_RELAYOUT"},
              {"when": "type in ['remote-window-encoder-priority-request', 'remote-window-stage-font-scale-request', 'remote-window-move-app-to-display-request', 'remote-window-stream-switch-target', 'remote-window-shortcuts-save-request']", "result": "DESKTOP_ONLY_IGNORE"},
              {"when": "type == 'remote-window-input'", "result": "REMOTE_INPUT"},
              {"when": "type == 'remote-audio-start'", "result": "AUDIO_START"},
              {"when": "type == 'remote-audio-stop'", "result": "AUDIO_STOP"},
              {"when": "type == 'remote-window-host-privacy-set'", "result": "HOST_PRIVACY_SET"},
              {"when": "type == 'remote-cu-status-request'", "result": "CU_STATUS"},
              {"when": "type == 'remote-cu-claim-request'", "result": "CU_CLAIM"},
              {"when": "type == 'remote-cu-heartbeat'", "result": "CU_HEARTBEAT"},
              {"when": "type == 'remote-cu-release-request'", "result": "CU_RELEASE"},
              {"when": "type == 'remote-cu-abort-request'", "result": "CU_ABORT"},
              {"when": "type == 'remote-cu-screenshot-request'", "result": "CU_SCREENSHOT"},
              {"when": "type == 'remote-cu-tree-request'", "result": "CU_TREE"},
              {"when": "type == 'remote-cu-act-request'", "result": "CU_ACT"},
              {"when": "true", "result": "UNSUPPORTED"}
            ]
          },
          "inputEventRoute": {
            "rows": [
              {"when": "kind == 'android-action'", "result": "ANDROID_ACTION"},
              {"when": "kind == 'click'", "result": "CLICK"},
              {"when": "kind == 'pointer'", "result": "POINTER"},
              {"when": "kind == 'gesture'", "result": "GESTURE"},
              {"when": "kind == 'scroll'", "result": "SCROLL"},
              {"when": "kind == 'key'", "result": "KEY"},
              {"when": "kind == 'focus'", "result": "FOCUS"},
              {"when": "true", "result": "UNSUPPORTED"}
            ]
          },
          "cuStepRoute": {
            "rows": [
              {"when": "kind in ['click', 'tap']", "result": "TAP"},
              {"when": "kind == 'swipe'", "result": "SWIPE"},
              {"when": "kind in ['text', 'type']", "result": "TEXT"},
              {"when": "kind in ['action', 'android-action']", "result": "ACTION"},
              {"when": "true", "result": "UNSUPPORTED"}
            ]
          },
          "workerTierDescription": {
            "rows": [
              {"when": "tier == 1", "result": "High/L4.2/VBR-or-CBR/low-latency"},
              {"when": "tier == 2", "result": "High/L4.1/CBR/low-latency"},
              {"when": "tier == 3", "result": "Main/L4.1/CBR/low-latency"},
              {"when": "tier == 4", "result": "Baseline/L4.1/CBR"},
              {"when": "true", "result": "default/bare"}
            ]
          },
          "workerCommandRoute": {
            "rows": [
              {"when": "cmd == 'ping'", "result": "PING"},
              {"when": "cmd == 'inject_input'", "result": "INJECT_INPUT"},
              {"when": "cmd == 'query_ime_state'", "result": "QUERY_IME_STATE"},
              {"when": "cmd == 'set_host_audio_mute'", "result": "SET_HOST_AUDIO_MUTE"},
              {"when": "cmd == 'wake_screen'", "result": "WAKE_SCREEN"},
              {"when": "cmd == 'h264_stream_control'", "result": "H264_STREAM_CONTROL"},
              {"when": "cmd == 'set_display_size'", "result": "SET_DISPLAY_SIZE"},
              {"when": "cmd == 'reset_display_size'", "result": "RESET_DISPLAY_SIZE"},
              {"when": "cmd == 'set_display_power'", "result": "SET_DISPLAY_POWER"},
              {"when": "cmd == 'capture_frame'", "result": "CAPTURE_FRAME"},
              {"when": "cmd == 'dump_ui_tree'", "result": "DUMP_UI_TREE"},
              {"when": "cmd == 'unlock_screen'", "result": "UNLOCK_SCREEN"},
              {"when": "cmd == 'enable_accessibility'", "result": "ENABLE_ACCESSIBILITY"},
              {"when": "cmd == 'shutdown'", "result": "SHUTDOWN"},
              {"when": "true", "result": "UNKNOWN"}
            ]
          },
          "ipcEndpointRoute": {
            "rows": [
              {"when": "method == 'GET' && path == '/api/status'", "result": "GET_STATUS"},
              {"when": "method == 'GET' && path == '/api/targets'", "result": "GET_TARGETS"},
              {"when": "method == 'GET' && path == '/api/unlock/status'", "result": "GET_UNLOCK_STATUS"},
              {"when": "method == 'POST' && path == '/api/unlock'", "result": "POST_UNLOCK"},
              {"when": "method == 'GET' && path == '/ws'", "result": "GET_WS"},
              {"when": "true", "result": "NOT_FOUND"}
            ]
          }
        }
        """);

    private AndroidMediaHostPolicy() {}

    static IceAdaptationAction decideIceAdaptation(
        boolean relayOnly,
        boolean isLanDirect,
        boolean selectedLanDirect,
        boolean isRelay,
        boolean selectedRelayPair,
        boolean privilegedH264Active,
        boolean needsLanCaptureUpgrade,
        boolean needsRelayCaptureClamp
    ) {
        return decideIceAdaptation(
            DEFAULT_POLICY,
            relayOnly,
            isLanDirect,
            selectedLanDirect,
            isRelay,
            selectedRelayPair,
            privilegedH264Active,
            needsLanCaptureUpgrade,
            needsRelayCaptureClamp
        );
    }

    static IceAdaptationAction decideIceAdaptation(
        AndroidPolicyTable policy,
        boolean relayOnly,
        boolean isLanDirect,
        boolean selectedLanDirect,
        boolean isRelay,
        boolean selectedRelayPair,
        boolean privilegedH264Active,
        boolean needsLanCaptureUpgrade,
        boolean needsRelayCaptureClamp
    ) {
        return IceAdaptationAction.valueOf(policy.action(
            "iceAdaptation",
            AndroidRouteHostFacts.facts(
                "relayOnly", relayOnly,
                "isLanDirect", isLanDirect,
                "selectedLanDirect", selectedLanDirect,
                "isRelay", isRelay,
                "selectedRelayPair", selectedRelayPair,
                "privilegedH264Active", privilegedH264Active,
                "needsLanCaptureUpgrade", needsLanCaptureUpgrade,
                "needsRelayCaptureClamp", needsRelayCaptureClamp
            )
        ));
    }

    static String normalizeAudioRouteMode(String rawMode, boolean muteHost) {
        return normalizeAudioRouteMode(DEFAULT_POLICY, rawMode, muteHost);
    }

    static String normalizeAudioRouteMode(AndroidPolicyTable policy, String rawMode, boolean muteHost) {
        return policy.action(
            "audioRoute",
            AndroidRouteHostFacts.facts("rawMode", rawMode, "muteHost", muteHost)
        );
    }

    static AudioRouteAction decideAudioRouteAction(String routeMode) {
        return decideAudioRouteAction(DEFAULT_POLICY, routeMode);
    }

    static AudioRouteAction decideAudioRouteAction(AndroidPolicyTable policy, String routeMode) {
        return AudioRouteAction.valueOf(policy.action(
            "audioRouteAction",
            AndroidRouteHostFacts.facts("routeMode", routeMode)
        ));
    }

    static int resolveDisplayRotationDeg(int surfaceRotation) {
        return resolveDisplayRotationDeg(DEFAULT_POLICY, surfaceRotation);
    }

    static int resolveDisplayRotationDeg(AndroidPolicyTable policy, int surfaceRotation) {
        return policy.integer(
            "displayRotationDeg",
            AndroidRouteHostFacts.facts("surfaceRotation", surfaceRotation)
        );
    }

    static Integer resolveNamedAndroidKeyCode(String key) {
        return resolveNamedAndroidKeyCode(DEFAULT_POLICY, key);
    }

    static Integer resolveNamedAndroidKeyCode(AndroidPolicyTable policy, String key) {
        Object result = policy.evaluate(
            "namedAndroidKeyCode",
            AndroidRouteHostFacts.facts("key", key)
        );
        return result instanceof Number ? ((Number) result).intValue() : null;
    }

    static ControlMessageRoute routeControlMessage(String type) {
        return routeControlMessage(DEFAULT_POLICY, type);
    }

    static ControlMessageRoute routeControlMessage(AndroidPolicyTable policy, String type) {
        return ControlMessageRoute.valueOf(policy.action(
            "controlMessageRoute",
            AndroidRouteHostFacts.facts("type", type)
        ));
    }

    static InputEventRoute routeInputEventKind(String kind) {
        return routeInputEventKind(DEFAULT_POLICY, kind);
    }

    static InputEventRoute routeInputEventKind(AndroidPolicyTable policy, String kind) {
        return InputEventRoute.valueOf(policy.action(
            "inputEventRoute",
            AndroidRouteHostFacts.facts("kind", kind)
        ));
    }

    static CuStepRoute routeCuStepKind(String kind) {
        return routeCuStepKind(DEFAULT_POLICY, kind);
    }

    static CuStepRoute routeCuStepKind(AndroidPolicyTable policy, String kind) {
        return CuStepRoute.valueOf(policy.action(
            "cuStepRoute",
            AndroidRouteHostFacts.facts("kind", kind)
        ));
    }

    static String describeAvcEncoderTier(int tier) {
        return describeAvcEncoderTier(DEFAULT_POLICY, tier);
    }

    static String describeAvcEncoderTier(AndroidPolicyTable policy, int tier) {
        return policy.action(
            "workerTierDescription",
            AndroidRouteHostFacts.facts("tier", tier)
        );
    }

    static WorkerCommandRoute routeWorkerCommand(String cmd) {
        return routeWorkerCommand(DEFAULT_POLICY, cmd);
    }

    static WorkerCommandRoute routeWorkerCommand(AndroidPolicyTable policy, String cmd) {
        return WorkerCommandRoute.valueOf(policy.action(
            "workerCommandRoute",
            AndroidRouteHostFacts.facts("cmd", cmd)
        ));
    }

    static IpcEndpointRoute routeIpcEndpoint(String method, String path) {
        return routeIpcEndpoint(DEFAULT_POLICY, method, path);
    }

    static IpcEndpointRoute routeIpcEndpoint(AndroidPolicyTable policy, String method, String path) {
        return IpcEndpointRoute.valueOf(policy.action(
            "ipcEndpointRoute",
            AndroidRouteHostFacts.facts("method", method, "path", path)
        ));
    }
}
