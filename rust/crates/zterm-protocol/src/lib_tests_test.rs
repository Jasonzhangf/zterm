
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
        
