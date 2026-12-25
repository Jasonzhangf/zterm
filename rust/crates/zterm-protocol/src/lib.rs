use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamRect {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub height: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowVideoTarget {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub pid: i32,
    #[serde(default)]
    pub window_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_bundle_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_name: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub window_bounds_top_left_px: RemoteWindowStreamRect,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowInputTarget {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub target_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamTargetManifest {
    #[serde(default)]
    pub stream_target_id: String,
    #[serde(default)]
    pub input_target: Option<RemoteWindowInputTarget>,
    #[serde(default)]
    pub input_route: String,
    #[serde(default)]
    pub focus_policy: String,
    #[serde(default)]
    pub video_target: RemoteWindowVideoTarget,
    /// Optional Android display rotation in clockwise degrees (0 | 90 | 180 | 270).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_rotation_deg: Option<u16>,
    /// True when the active Android surface is blocked by FLAG_SECURE.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secure_surface_blocked: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowVideoProfile {
    pub preference: String,
    pub max_bitrate_bps: u32,
    pub max_frame_rate_fps: u32,
    pub max_capture_width: u32,
    pub max_capture_height: u32,
    pub max_frame_age_ms: u32,
    pub interaction_active: bool,
    pub overview_max_bitrate_bps: u32,
    pub overview_max_frame_rate_fps: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preferred_codec: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supported_codecs: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keyframe_interval_sec: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_paused: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_initiated: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
enum StringOrVec {
    One(String),
    Many(Vec<String>),
}

fn deserialize_ice_urls<'de, D>(deserializer: D) -> Result<Vec<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    match Option::<StringOrVec>::deserialize(deserializer)? {
        None => Ok(Vec::new()),
        Some(StringOrVec::One(s)) => Ok(if s.trim().is_empty() { vec![] } else { vec![s] }),
        Some(StringOrVec::Many(v)) => Ok(v.into_iter().filter(|s| !s.trim().is_empty()).collect()),
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowIceServer {
    #[serde(default, deserialize_with = "deserialize_ice_urls")]
    pub urls: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamStartRequestV2Payload {
    pub request_id: String,
    pub stream_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_instance_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub takeover: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
    pub media_plan: String,
    pub media_plan_version: u8,
    pub target: RemoteWindowStreamTargetManifest,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub selected_targets: Vec<RemoteWindowStreamTargetManifest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fullscreen_app: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ice_servers: Vec<RemoteWindowIceServer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ice_transport_policy: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evict_stream_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub join_group_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manual_connect: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network_path_hint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network_priority_preference: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub probe_only: Option<bool>,
    pub video_profile: RemoteWindowVideoProfile,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamRtcDescription {
    #[serde(rename = "type")]
    pub sdp_type: String,
    pub sdp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamMediaBinding {
    pub role: String,
    pub epoch: u32,
    pub media_stream_id: String,
    pub track_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamCaptureInfo {
    pub source: String,
    pub frame_width: u32,
    pub frame_height: u32,
    pub frame_rate: u32,
    pub target_kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamTransportInfo {
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowNormalizedRect {
    pub nx: f64,
    pub ny: f64,
    pub nw: f64,
    pub nh: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowTiledSlot {
    pub target_id: String,
    pub pid: i32,
    pub window_id: u32,
    pub nx: f64,
    pub ny: f64,
    pub nw: f64,
    pub nh: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowTiledLayout {
    pub cols: usize,
    pub rows: usize,
    pub slots: Vec<RemoteWindowTiledSlot>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mask_rects: Vec<RemoteWindowNormalizedRect>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamOfferPayload {
    pub request_id: String,
    pub stream_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
    pub media_plan: String,
    pub media_plan_version: u8,
    pub target_id: String,
    pub offer: RemoteWindowStreamRtcDescription,
    pub media_bindings: Vec<RemoteWindowStreamMediaBinding>,
    pub capture: RemoteWindowStreamCaptureInfo,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tiled_layout: Option<RemoteWindowTiledLayout>,
    pub transport: RemoteWindowStreamTransportInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamAnswerV2Payload {
    pub request_id: String,
    pub stream_id: String,
    pub media_plan_version: u8,
    pub answer: RemoteWindowStreamRtcDescription,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamIceCandidate {
    pub candidate: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sdp_mid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sdp_m_line_index: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username_fragment: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamIceCandidatePayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    pub stream_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
    pub candidate: RemoteWindowStreamIceCandidate,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamQualityRequestPayload {
    pub request_id: String,
    pub stream_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_plan: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
    pub video_profile: RemoteWindowVideoProfile,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowStreamStopRequestPayload {
    pub request_id: String,
    pub stream_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
}

/// Android host navigation, system shade, power/lock, volume, or rotation action.
/// Mirrors `RemoteWindowAndroidAction` in `packages/shared/src/connection/remote-window-protocol.ts`.
///
/// Note on unlock wire parity: `RemoteWindowUnlockStatusResponsePayload` and
/// `RemoteWindowUnlockRequestPayload` optional fields (`lockState`, `unlockMethodsSupported`,
/// `consecutiveFailures`, `maxAttemptsBeforeCircuitBreak`, `cooldownUntilMs`, `circuitBroken`,
/// `unlockMethod`, `patternPath`, `wakeScreenOnly`) are owned in
/// `packages/daemon-lite/src/operators/windows_unlock.rs` (not declared in `zterm-protocol`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum RemoteWindowAndroidAction {
    Back,
    Home,
    Recents,
    Notifications,
    QuickSettings,
    Power,
    Lock,
    VolumeUp,
    VolumeDown,
    Rotate,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum RemoteWindowInputEvent {
    Focus,
    #[serde(rename_all = "camelCase")]
    Pointer {
        phase: String,
        pointer_id: i32,
        button: String,
        buttons: i32,
        x: f64,
        y: f64,
        normalized_x: f64,
        normalized_y: f64,
        #[serde(default)]
        shift_key: Option<bool>,
        #[serde(default)]
        alt_key: Option<bool>,
        #[serde(default)]
        ctrl_key: Option<bool>,
        #[serde(default)]
        meta_key: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    Click {
        pointer_id: i32,
        button: String,
        x: f64,
        y: f64,
        normalized_x: f64,
        normalized_y: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        click_count: Option<u8>,
        #[serde(skip_serializing_if = "Option::is_none")]
        move_cursor: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    Scroll {
        #[serde(skip_serializing_if = "Option::is_none")]
        phase: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        gesture_id: Option<String>,
        unit: String,
        delta_x: f64,
        delta_y: f64,
        x: f64,
        y: f64,
        normalized_x: f64,
        normalized_y: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        move_cursor: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    Key {
        phase: String,
        key: String,
        code: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hardware_keycode: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        repeat: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        shift_key: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        alt_key: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        ctrl_key: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        meta_key: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    WindowResize {
        width: f64,
        height: f64,
    },
    #[serde(rename_all = "camelCase")]
    Gamepad {
        pad_index: u8,
        connected: bool,
        buttons: u16,
        left_trigger: u8,
        right_trigger: u8,
        thumb_lx: i16,
        thumb_ly: i16,
        thumb_rx: i16,
        thumb_ry: i16,
    },
    #[serde(rename_all = "camelCase")]
    AndroidAction {
        action: RemoteWindowAndroidAction,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowInputEventPayload {
    pub stream_id: String,
    pub target_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sampled_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deadline_ms: Option<u64>,
    pub event: RemoteWindowInputEvent,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteClipboardSetPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_png_base64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteClipboardGetPayload {
    pub request_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub explicit_text: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_signature: Option<String>,
}

#[test]
fn explicit_clipboard_read_is_not_a_sync_poll() {
    let req: RemoteClipboardGetPayload = serde_json::from_str(
        r#"{"requestId":"manual","explicitText":true}"#,
    ).unwrap();
    assert_eq!(serde_json::to_value(req).unwrap()["explicitText"], true);
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteClipboardDataPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    pub signature: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_png_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unchanged: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VirtualMicStartPayload {
    pub codec: String,
    pub sample_rate: u32,
    pub channels: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VirtualMicAudioPayload {
    pub seq: u64,
    pub data_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VirtualMicStatePayload {
    pub active: bool,
    pub owner_self: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_rate: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_start_v2_and_input_events() {
        let json = r#"{
          "requestId": "req-1",
          "streamId": "stream-1",
          "clientInstanceId": "mac-abc",
          "takeover": true,
          "purpose": "focus",
          "mediaPlan": "single-focus",
          "mediaPlanVersion": 2,
          "target": {
            "streamTargetId": "desktop-0",
            "inputTarget": { "kind": "desktop-display", "targetId": "desktop-0" },
            "inputRoute": "os-event",
            "focusPolicy": "bring-to-focus",
            "videoTarget": {
              "kind": "desktop",
              "pid": 0,
              "windowId": "1",
              "title": "全屏桌面",
              "windowBoundsTopLeftPx": { "x": 0, "y": 0, "width": 1920, "height": 1080 }
            }
          },
          "videoProfile": {
            "preference": "quality",
            "maxBitrateBps": 16000000,
            "maxFrameRateFps": 30,
            "maxCaptureWidth": 3840,
            "maxCaptureHeight": 2160,
            "maxFrameAgeMs": 120,
            "interactionActive": true,
            "overviewMaxBitrateBps": 1500000,
            "overviewMaxFrameRateFps": 6,
            "preferredCodec": "h264",
            "keyframeIntervalSec": 6
          }
        }"#;
        let parsed: RemoteWindowStreamStartRequestV2Payload = serde_json::from_str(json).unwrap();
        assert_eq!(parsed.takeover, Some(true));
        assert_eq!(parsed.video_profile.preferred_codec.as_deref(), Some("h264"));

        let input_json = r#"{
          "streamId": "stream-1",
          "targetId": "desktop-0",
          "deliveryKind": "action",
          "sampledAtMs": 1000,
          "deadlineMs": 9000,
          "event": {
            "kind": "key",
            "phase": "down",
            "key": "你好世界",
            "code": "",
            "text": "你好世界"
          }
        }"#;
        let input: RemoteWindowInputEventPayload = serde_json::from_str(input_json).unwrap();
        match input.event {
            RemoteWindowInputEvent::Key { text, .. } => assert_eq!(text.as_deref(), Some("你好世界")),
            _ => panic!("expected key event"),
        }

        let gamepad_json = r#"{
          "streamId": "stream-1",
          "targetId": "desktop-0",
          "deliveryKind": "sample",
          "sampledAtMs": 1005,
          "event": {
            "kind": "gamepad",
            "padIndex": 0,
            "connected": true,
            "buttons": 4096,
            "leftTrigger": 0,
            "rightTrigger": 255,
            "thumbLx": 12000,
            "thumbLy": -32768,
            "thumbRx": 0,
            "thumbRy": 32767
          }
        }"#;
        let gp: RemoteWindowInputEventPayload = serde_json::from_str(gamepad_json).unwrap();
        match gp.event {
            RemoteWindowInputEvent::Gamepad { pad_index, connected, buttons, right_trigger, thumb_ly, .. } => {
                assert_eq!(pad_index, 0);
                assert!(connected);
                assert_eq!(buttons, 0x1000);
                assert_eq!(right_trigger, 255);
                assert_eq!(thumb_ly, -32768);
            }
            _ => panic!("expected gamepad event"),
        }
    }

    #[test]
    fn roundtrips_android_action_and_manifest_extensions() {
        let cases = [
            ("back", RemoteWindowAndroidAction::Back),
            ("home", RemoteWindowAndroidAction::Home),
            ("recents", RemoteWindowAndroidAction::Recents),
            ("notifications", RemoteWindowAndroidAction::Notifications),
            ("quick-settings", RemoteWindowAndroidAction::QuickSettings),
            ("power", RemoteWindowAndroidAction::Power),
            ("lock", RemoteWindowAndroidAction::Lock),
            ("volume-up", RemoteWindowAndroidAction::VolumeUp),
            ("volume-down", RemoteWindowAndroidAction::VolumeDown),
            ("rotate", RemoteWindowAndroidAction::Rotate),
        ];

        for (wire, expected) in cases {
            let input_json = format!(
                r#"{{
                  "streamId": "android-stream-1",
                  "targetId": "android-display:0",
                  "event": {{ "kind": "android-action", "action": "{wire}" }}
                }}"#
            );
            let parsed: RemoteWindowInputEventPayload = serde_json::from_str(&input_json).unwrap();
            assert_eq!(parsed.event, RemoteWindowInputEvent::AndroidAction { action: expected });
            let serialized = serde_json::to_value(&parsed).unwrap();
            assert_eq!(serialized["event"]["kind"], "android-action");
            assert_eq!(serialized["event"]["action"], wire);
        }

        let invalid_json = r#"{
          "streamId": "android-stream-1",
          "targetId": "android-display:0",
          "event": { "kind": "android-action", "action": "unknown-action" }
        }"#;
        assert!(serde_json::from_str::<RemoteWindowInputEventPayload>(invalid_json).is_err());

        let legacy_manifest: RemoteWindowStreamTargetManifest = serde_json::from_str(
            r#"{
              "streamTargetId": "desktop-0",
              "inputRoute": "os-event",
              "focusPolicy": "bring-to-focus",
              "videoTarget": { "kind": "desktop", "pid": 0, "windowId": "1", "title": "Desktop" }
            }"#,
        )
        .unwrap();
        assert_eq!(legacy_manifest.display_rotation_deg, None);
        assert_eq!(legacy_manifest.secure_surface_blocked, None);
        let legacy_val = serde_json::to_value(&legacy_manifest).unwrap();
        assert!(legacy_val.get("displayRotationDeg").is_none());
        assert!(legacy_val.get("secureSurfaceBlocked").is_none());

        let android_manifest: RemoteWindowStreamTargetManifest = serde_json::from_str(
            r#"{
              "streamTargetId": "android-display:0",
              "inputRoute": "os-event",
              "focusPolicy": "bring-to-focus",
              "displayRotationDeg": 90,
              "secureSurfaceBlocked": true,
              "videoTarget": { "kind": "android-display", "pid": 0, "windowId": "0", "title": "Phone" }
            }"#,
        )
        .unwrap();
        assert_eq!(android_manifest.display_rotation_deg, Some(90));
        assert_eq!(android_manifest.secure_surface_blocked, Some(true));
        let android_val = serde_json::to_value(&android_manifest).unwrap();
        assert_eq!(android_val["displayRotationDeg"], 90);
        assert_eq!(android_val["secureSurfaceBlocked"], true);
    }
}
