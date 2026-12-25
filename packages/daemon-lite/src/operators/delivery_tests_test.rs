
    use super::*;

    #[test]
    fn offline_queue_persists_across_restart_and_drains_on_online_query() {
        let tmp = std::env::temp_dir().join(format!("zterm-delivery-test-{}", uuid::Uuid::new_v4()));
        let sample_file = tmp.join("report.pdf");
        fs::create_dir_all(&tmp).unwrap();
        fs::write(&sample_file, b"%PDF-1.4 hello multi-device delivery").unwrap();

        let mgr1 = DeliveryManager::new(&tmp);
        let (rec, _) = mgr1
            .enqueue(EnqueueDeliveryRequest {
                file_name: None,
                mime_type: None,
                kind: None,
                data_base64: None,
                file_path: Some(sample_file.display().to_string()),
                sender_agent_id: Some("agent-1".to_string()),
                sender_name: Some("Antigravity".to_string()),
                source_session: Some("main".to_string()),
                client_request_id: Some("req-idempotent-1".to_string()),
                target_device_ids: Some(vec!["phone-a".to_string(), "macbook-b".to_string()]),
                message: Some("Build report attached".to_string()),
            })
            .expect("enqueue");

        // Idempotent retry returns the exact same attachmentId
        let (rec_dup, _) = mgr1
            .enqueue(EnqueueDeliveryRequest {
                file_name: None,
                mime_type: None,
                kind: None,
                data_base64: None,
                file_path: Some(sample_file.display().to_string()),
                sender_agent_id: None,
                sender_name: None,
                source_session: None,
                client_request_id: Some("req-idempotent-1".to_string()),
                target_device_ids: Some(vec!["phone-a".to_string()]),
                message: None,
            })
            .expect("idempotent");
        assert_eq!(rec.attachment_id, rec_dup.attachment_id);

        // Simulate daemon restart by loading a fresh DeliveryManager from disk
        drop(mgr1);
        let mgr2 = DeliveryManager::new(&tmp);

        // Phone-a comes online and queries pending attachments
        let mut reg_dev = None;
        let replies = mgr2.handle_ws_delivery_message(
            "pending-attachments-query",
            &json!({ "deviceId": "phone-a" }),
            &mut reg_dev,
        );
        assert_eq!(replies.len(), 1);
        assert!(replies[0].text.contains(&rec.attachment_id));
        assert!(replies[0].text.contains("report.pdf"));

        // Phone-a fetches original asset
        let asset_replies = mgr2.handle_ws_delivery_message(
            "attachment-asset-request",
            &json!({ "attachmentId": rec.attachment_id, "deviceId": "phone-a", "asset": "original" }),
            &mut reg_dev,
        );
        assert_eq!(asset_replies.len(), 1);
        assert!(asset_replies[0].text.contains("attachment-asset-data"));

        // Phone-a sends receipt -> no longer pending for phone-a, still pending for macbook-b!
        let _ = mgr2.handle_ws_delivery_message(
            "attachment-receipt",
            &json!({ "attachmentId": rec.attachment_id, "deviceId": "phone-a", "asset": "original", "sha256": rec.original_sha256 }),
            &mut reg_dev,
        );
        assert!(mgr2.build_pending_frame_for_device("phone-a").is_none());
        assert!(mgr2.build_pending_frame_for_device("macbook-b").is_some());

        let _ = fs::remove_dir_all(&tmp);
    }

