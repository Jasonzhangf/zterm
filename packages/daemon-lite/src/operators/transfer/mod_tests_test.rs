
    use super::*;
    use crate::skeleton::protocol::OutboundFrame;

    const PARTIAL: PasteDecisionSpecRow = PASTE_IMAGE_DECISION_SPEC[2];
    const REJECT_AS_MISSING_SESSION: PasteDecisionSpecRow = PasteDecisionSpecRow {
        op: "reject_missing_session",
        ..PARTIAL
    };
    const CONFLICT_POLICY: &[PasteDecisionSpecRow] = &[
        REJECT_AS_MISSING_SESSION,
        PasteDecisionSpecRow { op: "paste_remote_window", ..PARTIAL },
    ];

    #[tokio::test]
    async fn ws_paste_policy_changes_replies_and_rejects_conflicts_before_dispatch() {
        let tmp = std::env::temp_dir().join(format!("zterm-paste-policy-{}", uuid::Uuid::new_v4()));
        let mut tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().unwrap());
        let media = MediaBridge::new_for_test_duplex(Arc::new(|| panic!("unexpected paste")));
        let (tx, mut rx) = mpsc::channel::<OutboundFrame>(8);
        let request = json!({
            "dataBase64": BASE64.encode(b"fakepng"),
            "pasteTarget": { "kind": "remote-window", "streamId": "rw" }
        });
        let mut send = |rules: &'static [PasteDecisionSpecRow]| -> Value {
            Arc::get_mut(&mut tm).unwrap().paste_rules = rules;
            let replies = tm.handle_ws_transfer_message(
                "t1", None, None, "paste-image", &request, &pty, &media, &tx,
            );
            let env: Value = serde_json::from_str(&replies[0].text).unwrap();
            env["payload"]["message"]["payload"].clone()
        };
        let default_reply = send(PASTE_IMAGE_DECISION_SPEC);
        let changed_reply = send(&[REJECT_AS_MISSING_SESSION]);
        let conflict = send(CONFLICT_POLICY);
        let missing = send(&[]);
        fs::remove_dir_all(tmp).unwrap();
        assert_eq!(default_reply["message"], "remote-window paste requires both streamId and targetId");
        assert_eq!(changed_reply["message"], "terminal paste requires an explicit target sessionName");
        assert_ne!(changed_reply["message"], default_reply["message"]);
        assert_eq!(conflict["code"], "paste_image_failed");
        assert_eq!(conflict["message"], "TABLE_RULE_AMBIGUOUS");
        assert_eq!(missing["message"], "TABLE_NO_MATCH");
        assert!(matches!(rx.try_recv(), Err(mpsc::error::TryRecvError::Empty)));
    }

    #[test]
    fn paste_decision_rejects_incomplete_targets_and_unavailable_media_before_side_effects() {
        let resolve_paste_image_decision = |facts| super::resolve_paste_image_decision(PASTE_IMAGE_DECISION_SPEC, facts);
        assert_eq!(
            resolve_paste_image_decision(PasteImageDecisionFacts {
                has_unsupported_target_kind: false,
                clipboard_only: true,
                is_remote_window: false,
                has_remote_window_target: false,
                media_available: false,
                has_session_name: false,
                session_exists: false,
            }),
            Ok(PasteImageApprovedAction::CopyClipboardOnly)
        );
        assert!(resolve_paste_image_decision(PasteImageDecisionFacts {
            has_unsupported_target_kind: false,
            clipboard_only: false,
            is_remote_window: true,
            has_remote_window_target: false,
            media_available: true,
            has_session_name: false,
            session_exists: false,
        })
        .unwrap_err()
        .contains("streamId and targetId"));
        assert!(resolve_paste_image_decision(PasteImageDecisionFacts {
            has_unsupported_target_kind: false,
            clipboard_only: false,
            is_remote_window: true,
            has_remote_window_target: true,
            media_available: false,
            has_session_name: false,
            session_exists: false,
        })
        .unwrap_err()
        .contains("media service is unavailable"));
        assert!(resolve_paste_image_decision(PasteImageDecisionFacts {
            has_unsupported_target_kind: false,
            clipboard_only: false,
            is_remote_window: false,
            has_remote_window_target: false,
            media_available: false,
            has_session_name: false,
            session_exists: false,
        })
        .unwrap_err()
        .contains("explicit target sessionName"));
        assert!(resolve_paste_image_decision(PasteImageDecisionFacts {
            has_unsupported_target_kind: false,
            clipboard_only: false,
            is_remote_window: false,
            has_remote_window_target: false,
            media_available: false,
            has_session_name: true,
            session_exists: false,
        })
        .unwrap_err()
        .contains("not found"));
    }

    #[test]
    fn parses_byte_ranges_correctly() {
        assert_eq!(parse_byte_range("bytes=0-9", 100), Some((0, 9)));
        assert_eq!(parse_byte_range("bytes=50-", 100), Some((50, 99)));
        assert_eq!(parse_byte_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(parse_byte_range("bytes=100-110", 100), None);
    }

    #[tokio::test]
    async fn resumable_ws_upload_and_download_work() {
        let tmp = std::env::temp_dir().join(format!("zterm-transfer-test-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new(&tmp);
        let (tx, mut rx) = mpsc::channel::<OutboundFrame>(64);

        let payload_bytes: Vec<u8> = (0..(WS_TRANSFER_CHUNK_BYTES * 2 + 123))
            .map(|i| (i % 251) as u8)
            .collect();
        let req_id = "test-resume-req-1";

        // Start upload and send chunk 0
        let _ = tm.handle_ws_transfer_message(
            "t1",
            Some("c1"),
            Some("main"),
            "file-upload-start",
            &json!({
                "requestId": req_id,
                "targetDir": tmp.display().to_string(),
                "fileName": "resumed.bin",
                "fileSize": payload_bytes.len(),
                "chunkCount": 3,
            }),
            &pty,
            &media,
            &tx,
        );
        let p0 = tm.handle_ws_transfer_message(
            "t1",
            Some("c1"),
            Some("main"),
            "file-upload-chunk",
            &json!({
                "requestId": req_id,
                "chunkIndex": 0,
                "dataBase64": BASE64.encode(&payload_bytes[..WS_TRANSFER_CHUNK_BYTES]),
            }),
            &pty,
            &media,
            &tx,
        );
        assert!(p0[0].text.contains("\"chunkIndex\":1"));

        // Simulate reconnect with resume: true
        let resumed = tm.handle_ws_transfer_message(
            "t2",
            Some("c2"),
            Some("main"),
            "file-upload-start",
            &json!({
                "requestId": req_id,
                "targetDir": tmp.display().to_string(),
                "fileName": "resumed.bin",
                "fileSize": payload_bytes.len(),
                "chunkCount": 3,
                "resume": true,
            }),
            &pty,
            &media,
            &tx,
        );
        assert!(resumed[0].text.contains("\"chunkIndex\":1"));

        // Send remaining chunks 1 and 2
        let _ = tm.handle_ws_transfer_message(
            "t2",
            Some("c2"),
            Some("main"),
            "file-upload-chunk",
            &json!({
                "requestId": req_id,
                "chunkIndex": 1,
                "dataBase64": BASE64.encode(&payload_bytes[WS_TRANSFER_CHUNK_BYTES..WS_TRANSFER_CHUNK_BYTES * 2]),
            }),
            &pty,
            &media,
            &tx,
        );
        let _ = tm.handle_ws_transfer_message(
            "t2",
            Some("c2"),
            Some("main"),
            "file-upload-chunk",
            &json!({
                "requestId": req_id,
                "chunkIndex": 2,
                "dataBase64": BASE64.encode(&payload_bytes[WS_TRANSFER_CHUNK_BYTES * 2..]),
            }),
            &pty,
            &media,
            &tx,
        );
        let done = tm.handle_ws_transfer_message(
            "t2",
            Some("c2"),
            Some("main"),
            "file-upload-end",
            &json!({ "requestId": req_id }),
            &pty,
            &media,
            &tx,
        );
        assert!(done[0].text.contains("file-upload-complete"));

        let saved = fs::read(tmp.join("resumed.bin")).expect("saved file");
        assert_eq!(saved, payload_bytes);

        // Resumable WS download starting at chunk 1
        let _ = tm.handle_ws_transfer_message(
            "t2",
            Some("c2"),
            Some("main"),
            "file-download-request",
            &json!({
                "requestId": "dl-1",
                "remotePath": tmp.join("resumed.bin").display().to_string(),
                "fileName": "resumed.bin",
                "totalBytes": payload_bytes.len(),
                "startChunkIndex": 1,
            }),
            &pty,
            &media,
            &tx,
        );
        let mut received = Vec::new();
        while let Some(frame) = rx.recv().await {
            let v: Value = serde_json::from_str(&frame.text).unwrap();
            let inner = &v["payload"]["message"];
            if inner["type"] == "file-download-chunk" {
                let b64 = inner["payload"]["dataBase64"].as_str().unwrap();
                received.extend_from_slice(&BASE64.decode(b64).unwrap());
            } else if inner["type"] == "file-download-complete" {
                break;
            }
        }
        assert_eq!(received, payload_bytes[WS_TRANSFER_CHUNK_BYTES..]);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn proof_bearing_ws_resume_rejects_a_same_size_replacement() {
        use sha2::{Digest, Sha256};

        let tmp =
            std::env::temp_dir().join(format!("zterm-transfer-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new(&tmp);
        let (tx, mut rx) = mpsc::channel::<OutboundFrame>(8);
        let path = tmp.join("resume.bin");
        let retained = vec![1; WS_TRANSFER_CHUNK_BYTES];
        let expected_prefix = format!("{:x}", Sha256::digest(&retained));
        let mut original = retained;
        original.extend_from_slice(&[2, 3, 4]);
        fs::write(&path, &original).unwrap();

        let request = |id: &str, start_chunk: u64, proof: Option<&str>| {
            let mut payload = json!({
                "requestId": id,
                "remotePath": path,
                "fileName": "resume.bin",
                "totalBytes": original.len(),
                "startChunkIndex": start_chunk,
            });
            if let Some(proof) = proof {
                payload["prefixSha256"] = json!(proof);
            }
            tm.handle_ws_transfer_message(
                "t1",
                Some("files"),
                Some("main"),
                "file-download-request",
                &payload,
                &pty,
                &media,
                &tx,
            )
        };
        async fn receive(
            rx: &mut mpsc::Receiver<OutboundFrame>,
        ) -> Result<Vec<Value>, tokio::time::error::Elapsed> {
            tokio::time::timeout(std::time::Duration::from_secs(2), async {
                let mut frames = Vec::new();
                loop {
                    let frame = rx.recv().await.expect("download response");
                    let envelope: Value = serde_json::from_str(&frame.text).unwrap();
                    let inner = envelope["payload"]["message"].clone();
                    let done = inner["type"] != "file-download-chunk";
                    frames.push(inner);
                    if done {
                        return frames;
                    }
                }
            })
            .await
        }
        request("matching", 1, Some(&expected_prefix));
        let matching = receive(&mut rx).await;
        let replacement = tmp.join("replacement.bin");
        fs::write(&replacement, vec![9; original.len()]).unwrap();
        fs::rename(&replacement, &path).unwrap();
        request("changed", 1, Some(&expected_prefix));
        let changed = receive(&mut rx).await;
        request("legacy-past-end", 3, None);
        let legacy = receive(&mut rx).await;
        request("proof-past-end", 3, Some(&expected_prefix));
        let past_end = receive(&mut rx).await;
        fs::remove_dir_all(tmp).unwrap();

        let changed = changed.expect("changed prefix response");
        assert_eq!(changed.len(), 1);
        assert_eq!(changed[0]["type"], "file-download-error");
        assert_eq!(changed[0]["payload"]["requestId"], "changed");
        assert!(changed[0]["payload"]["error"]
            .as_str()
            .unwrap()
            .contains("File changed since download began"));

        let matching = matching.expect("matching prefix response");
        assert_eq!(matching.len(), 2);
        assert_eq!(matching[0]["type"], "file-download-chunk");
        assert_eq!(matching[0]["payload"]["chunkIndex"], 1);
        assert_eq!(
            matching[0]["payload"]["dataBase64"],
            BASE64.encode([2, 3, 4])
        );
        assert_eq!(matching[0]["payload"]["prefixSha256"], expected_prefix);
        assert_eq!(matching[1]["type"], "file-download-complete");
        assert_eq!(matching[1]["payload"]["prefixSha256"], expected_prefix);

        let legacy = legacy.expect("legacy past-end response");
        assert_eq!(legacy.len(), 1);
        assert_eq!(legacy[0]["type"], "file-download-complete");
        assert_eq!(legacy[0]["payload"]["totalBytes"], original.len());
        assert!(legacy[0]["payload"].get("prefixSha256").is_none());

        let past_end = past_end.expect("proof past-end response");
        assert_eq!(past_end.len(), 1);
        assert_eq!(past_end[0]["type"], "file-download-error");
    }

    #[tokio::test]
    async fn http_and_ws_partial_remote_window_targets_never_fall_through_to_terminal_session() {
        let tmp = std::env::temp_dir().join(format!("zterm-paste-partial-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new_for_test_duplex(Arc::new(|| Err("unused".to_string())));
        let img = tmp.join("sample.png");
        fs::write(&img, b"fakepng").unwrap();

        for (stream_id, target_id, shortcut) in [
            (Some("rw-1".to_string()), None, None),
            (None, Some("app-window:1:2".to_string()), None),
            (None, None, Some("cmd+v".to_string())),
        ] {
            let q = RemoteTransferQuery {
                mode: Some("paste-image".to_string()),
                name: Some("sample.png".to_string()),
                mime_type: Some("image/png".to_string()),
                token: None,
                upload_id: Some("u1".to_string()),
                offset: None,
                total_bytes: None,
                is_final: None,
                target_dir: None,
                session_name: Some("main".to_string()),
                paste_sequence: None,
                stream_id,
                target_id,
                paste_shortcut: shortcut,
                reveal_in_file_manager: None,
            };
            let target = http::build_http_paste_target("paste-image", &q);
            let err = tm
                .apply_paste_image_action(
                    &img,
                    "image/png",
                    false,
                    None,
                    target.as_ref(),
                    Some("main"),
                    &pty,
                    &media,
                )
                .await
                .expect_err("partial HTTP remote-window target must reject before terminal fallback");
            assert!(err.contains("streamId and targetId"), "unexpected error: {err}");
        }

        let (tx, _rx) = mpsc::channel::<OutboundFrame>(8);
        let ws_replies = tm.handle_ws_transfer_message(
            "t1",
            Some("ch1"),
            Some("main"),
            "paste-image",
            &json!({
                "name": "sample.png",
                "mimeType": "image/png",
                "dataBase64": BASE64.encode(b"fakepng"),
                "pasteTarget": { "streamId": "rw-only" }
            }),
            &pty,
            &media,
            &tx,
        );
        assert_eq!(ws_replies.len(), 1);
        let env: Value = serde_json::from_str(&ws_replies[0].text).unwrap();
        assert_eq!(env["payload"]["message"]["type"], "error");
        assert_eq!(env["payload"]["message"]["payload"]["code"], "paste_image_failed");
        let _ = fs::remove_dir_all(&tmp);
    }

    const TEST_PNG_1X1: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
        0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xDE, 0x00, 0x00, 0x00,
        0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00,
        0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    #[cfg(target_os = "macos")]
    #[test]
    fn remote_window_paste_converts_jpeg_to_png_passes_png_through_and_rejects_invalid() {
        let tmp = std::env::temp_dir().join(format!("zterm-paste-png-conv-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new_for_test_duplex(Arc::new(|| Err("unused".to_string())));

        let png_path = tmp.join("native.png");
        fs::write(&png_path, TEST_PNG_1X1).unwrap();
        let jpg_path = tmp.join("photo.jpg");
        let status = std::process::Command::new("/usr/bin/sips")
            .args(["-s", "format", "jpeg"])
            .arg(&png_path)
            .arg("--out")
            .arg(&jpg_path)
            .status()
            .unwrap();
        assert!(status.success());

        let valid_target = json!({
            "kind": "remote-window",
            "streamId": "rw-1",
            "targetId": "app-window:42:100",
            "pasteShortcut": "cmd+v",
        });

        let prepared_png = tm
            .prepare_paste_image_action(&png_path, false, None, Some(&valid_target), None, &pty, &media)
            .expect("valid PNG must pass through");
        match prepared_png {
            PreparedPasteImageAction::PasteToRemoteWindow { msg, .. } => {
                let decoded = BASE64
                    .decode(msg["payload"]["imagePngBase64"].as_str().unwrap())
                    .unwrap();
                assert_eq!(decoded, TEST_PNG_1X1);
            }
            other => panic!("unexpected prepared action: {other:?}"),
        }

        let prepared_jpg = tm
            .prepare_paste_image_action(&jpg_path, false, None, Some(&valid_target), None, &pty, &media)
            .expect("JPEG must convert to valid PNG");
        match prepared_jpg {
            PreparedPasteImageAction::PasteToRemoteWindow { msg, .. } => {
                let decoded = BASE64
                    .decode(msg["payload"]["imagePngBase64"].as_str().unwrap())
                    .unwrap();
                assert!(decoded.starts_with(&PNG_MAGIC), "decoded bytes must have PNG signature");
            }
            other => panic!("unexpected prepared action: {other:?}"),
        }

        let invalid_path = tmp.join("corrupt.jpg");
        fs::write(&invalid_path, b"not-a-real-image").unwrap();
        let err = tm
            .prepare_paste_image_action(&invalid_path, false, None, Some(&valid_target), None, &pty, &media)
            .expect_err("invalid bytes must fail explicitly");
        assert!(
            err.contains("PNG") || err.contains("sips"),
            "unexpected invalid image error: {err}"
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn ws_and_http_remote_window_paste_require_real_media_completion_receipt() {
        use futures_util::{SinkExt, StreamExt};
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio_tungstenite::{accept_async, tungstenite::Message};

        let tmp = std::env::temp_dir().join(format!("zterm-paste-receipt-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let img = tmp.join("sample.png");
        fs::write(&img, TEST_PNG_1X1).unwrap();
        let valid_target = json!({
            "kind": "remote-window",
            "streamId": "rw-1",
            "targetId": "app-window:42:100",
            "pasteShortcut": "cmd+v",
        });

        // 1. Media available in precheck, but connection fails after enqueue -> must NOT report pasted
        let dead_media = MediaBridge::new_for_test_duplex(Arc::new(|| {
            Err("failed to connect to media service: connection refused".to_string())
        }));
        let (tx, mut rx) = mpsc::channel::<OutboundFrame>(8);
        let immediate = tm.handle_ws_transfer_message(
            "t1",
            Some("ch1"),
            Some("main"),
            "paste-image",
            &json!({
                "name": "sample.png",
                "mimeType": "image/png",
                "dataBase64": BASE64.encode(TEST_PNG_1X1),
                "pasteTarget": valid_target,
            }),
            &pty,
            &dead_media,
            &tx,
        );
        assert!(immediate.is_empty());
        let dead_frame = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv())
            .await
            .unwrap()
            .unwrap();
        let dead_json: Value = serde_json::from_str(&dead_frame.text).unwrap();
        assert_eq!(dead_json["payload"]["message"]["type"], "error");

        // 2. Real RFC6455 WebSocket upgrade over duplex: (0) drops without receipt, (1) ok=false, (2) ok=true
        let step = Arc::new(AtomicUsize::new(0));
        let step_clone = Arc::clone(&step);
        let live_media = MediaBridge::new_for_test_duplex(Arc::new(move || {
            let mode_idx = step_clone.fetch_add(1, Ordering::SeqCst);
            let (client_io, server_io) = tokio::io::duplex(65536);
            tokio::spawn(async move {
                let mut ws = accept_async(server_io).await.unwrap();
                let Some(Ok(Message::Text(raw))) = ws.next().await else { return };
                let req: Value = serde_json::from_str(&raw).unwrap();
                let req_id = req["payload"]["requestId"].as_str().unwrap().to_string();
                match mode_idx {
                    0 => {
                        let _ = ws.close(None).await;
                    }
                    1 => {
                        let _ = ws.send(Message::Text(json!({
                            "type": "remote-clipboard-paste-result",
                            "payload": { "requestId": req_id, "ok": false, "message": "clipboard write failed" }
                        }).to_string())).await;
                    }
                    _ => {
                        let _ = ws.send(Message::Text(json!({
                            "type": "remote-clipboard-paste-result",
                            "payload": { "requestId": req_id, "ok": true }
                        }).to_string())).await;
                    }
                }
            });
            Ok(client_io)
        }));

        let drop_err = tm
            .apply_paste_image_action(&img, "image/png", false, None, Some(&valid_target), None, &pty, &live_media)
            .await
            .expect_err("premature disconnect must fail");
        assert!(drop_err.contains("before confirming paste completion"), "got: {drop_err}");

        let exec_err = tm
            .apply_paste_image_action(&img, "image/png", false, None, Some(&valid_target), None, &pty, &live_media)
            .await
            .expect_err("ok=false receipt must fail");
        assert!(exec_err.contains("clipboard write failed"), "got: {exec_err}");

        let _ = tm.handle_ws_transfer_message(
            "t1",
            Some("ch1"),
            None,
            "paste-image",
            &json!({
                "name": "sample.png",
                "mimeType": "image/png",
                "dataBase64": BASE64.encode(TEST_PNG_1X1),
                "pasteTarget": valid_target,
            }),
            &pty,
            &live_media,
            &tx,
        );
        let ok_frame = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv())
            .await
            .unwrap()
            .unwrap();
        let ok_json: Value = serde_json::from_str(&ok_frame.text).unwrap();
        assert_eq!(ok_json["payload"]["message"]["type"], "image-pasted");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn remote_window_attach_file_pastes_escaped_path_via_media_bridge() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::{accept_async, tungstenite::Message};
        let tmp = std::env::temp_dir().join(format!("zterm-attach-path-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let file = tmp.join("hello world.txt");
        fs::write(&file, b"hi").unwrap();
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().unwrap());
        let received_text = Arc::new(Mutex::new(None::<String>));
        let received_text_clone = Arc::clone(&received_text);
        let media = MediaBridge::new_for_test_duplex(Arc::new(move || {
            let received = Arc::clone(&received_text_clone);
            let (client_io, server_io) = tokio::io::duplex(65536);
            tokio::spawn(async move {
                let mut ws = accept_async(server_io).await.unwrap();
                let Some(Ok(Message::Text(raw))) = ws.next().await else { return };
                let req: Value = serde_json::from_str(&raw).unwrap();
                assert_eq!(req["type"], "remote-clipboard-paste");
                assert_eq!(req["payload"]["streamId"], "rw-1");
                assert_eq!(req["payload"]["targetId"], "app-window:1:2");
                *received.lock().unwrap() = req["payload"]["text"].as_str().map(str::to_string);
                let req_id = req["payload"]["requestId"].as_str().unwrap().to_string();
                let _ = ws.send(Message::Text(json!({
                    "type": "remote-clipboard-paste-result",
                    "payload": { "requestId": req_id, "ok": true }
                }).to_string())).await;
            });
            Ok(client_io)
        }));
        let target = json!({
            "kind": "remote-window",
            "streamId": "rw-1",
            "targetId": "app-window:1:2",
        });
        tm.apply_attach_file_action(&file, Some(&target), None, &pty, &media)
            .await
            .expect("attach-file remote-window path paste must succeed");
        let pasted = received_text.lock().unwrap().clone().expect("must send text");
        assert!(pasted.contains("hello world.txt"), "got: {pasted}");
        assert!(pasted.ends_with(' '), "got: {pasted}");
        assert!(pasted.starts_with('\''), "spaces must be shell-escaped, got: {pasted}");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn normalizes_jpeg_stored_as_bin_ignoring_png_mime_hint() {
        let tmp = std::env::temp_dir().join(format!("zterm-bin-jpg-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let src_png = tmp.join("src.png");
        let bin_jpg = tmp.join("paste-image-123.bin");
        fs::write(&src_png, TEST_PNG_1X1).unwrap();
        let sips = std::process::Command::new("/usr/bin/sips")
            .args(["-s", "format", "jpeg"])
            .arg(&src_png)
            .arg("--out")
            .arg(&bin_jpg)
            .status()
            .unwrap();
        assert!(sips.success());
        let raw_bin = fs::read(&bin_jpg).unwrap();
        assert!(raw_bin.starts_with(&[0xFF, 0xD8, 0xFF]));

        let normalized = read_image_as_png_bytes(&bin_jpg).unwrap();
        assert!(normalized.starts_with(&PNG_MAGIC));
        let _ = fs::remove_dir_all(&tmp);
    }

