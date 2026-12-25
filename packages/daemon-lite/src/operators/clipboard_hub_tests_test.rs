
    use super::*;

    #[test]
    fn deduplicates_identical_entries_and_caps_ring_buffer() {
        let mut items = Vec::new();
        let first = ClipboardHubItem {
            entry_id: "c1".to_string(),
            kind: "text".to_string(),
            text: Some("hello".to_string()),
            image_png_base64: None,
            content_hash: "text:5:abc".to_string(),
            source_device: "mac".to_string(),
            created_at: "2026-12-20T00:00:00Z".to_string(),
            updated_at_ms: 1000,
            shared: true,
        };
        let (_, d1) = upsert_clipboard_hub_item(&mut items, first, 2);
        assert!(!d1);
        assert_eq!(items.len(), 1);

        let duplicate = ClipboardHubItem {
            entry_id: "c2".to_string(),
            kind: "text".to_string(),
            text: Some("hello".to_string()),
            image_png_base64: None,
            content_hash: "text:5:abc".to_string(),
            source_device: "phone".to_string(),
            created_at: "2026-12-20T00:00:01Z".to_string(),
            updated_at_ms: 2000,
            shared: true,
        };
        let (saved, d2) = upsert_clipboard_hub_item(&mut items, duplicate, 2);
        assert!(d2);
        assert_eq!(items.len(), 1);
        assert_eq!(saved.entry_id, "c2");

        let img = ClipboardHubItem {
            entry_id: "c3".to_string(),
            kind: "image".to_string(),
            text: None,
            image_png_base64: Some("iVBORw0KGgo=".to_string()),
            content_hash: "image:12:def".to_string(),
            source_device: "win".to_string(),
            created_at: "2026-12-20T00:00:02Z".to_string(),
            updated_at_ms: 3000,
            shared: true,
        };
        upsert_clipboard_hub_item(&mut items, img, 2);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].entry_id, "c3");
    }

