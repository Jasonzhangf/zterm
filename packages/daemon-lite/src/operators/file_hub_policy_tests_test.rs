
    use super::*;

    #[test]
    fn file_hub_policy_keeps_existing_path_and_name_contracts() {
        assert_eq!(normalize_storage_kind(" nas "), "nas");
        assert_eq!(normalize_storage_kind("unknown"), "nas");
        assert_eq!(normalize_share_segment(Some("../bad"), "share"), "share");
        assert_eq!(normalize_share_segment(Some("shared"), "share"), "shared");
        assert_eq!(sanitize_file_name("../a/b:c.txt", "item"), "b:c.txt");
        assert_eq!(sanitize_file_name("..", "itemABC123"), "file-ABC123");
        assert_eq!(
            resolve_safe_rel_path(Path::new("/hub"), "share/ok.txt").unwrap(),
            PathBuf::from("/hub/share/ok.txt")
        );
        assert!(resolve_safe_rel_path(Path::new("/hub"), "../escape").is_err());
        assert!(resolve_safe_rel_path(Path::new("/hub"), "/etc/passwd").is_err());
        assert!(resolve_safe_rel_path(Path::new("/hub"), "share\\bad").is_err());
        assert_eq!(
            sanitize_upload_id_pure("..").as_deref(),
            None
        );
        assert_eq!(
            sanitize_upload_id_pure("upload-1").as_deref(),
            Some("upload-1")
        );
        assert_eq!(publish_file_name_plan("..", "itemXYZ"), (String::new(), false));
        assert_eq!(publish_share_dir("  ", "share"), "share");
        assert_eq!(
            build_share_rel_path(
                "a.txt",
                [Some("share/a.txt")].into_iter(),
                "itemABC123",
                "share",
                "share",
            ),
            "share/a-ABC123.txt"
        );
    }

