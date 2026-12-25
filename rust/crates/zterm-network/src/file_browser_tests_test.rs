
    use super::*;

    #[test]
    fn normalizes_paths_and_joins_children() {
        assert_eq!(
            normalize_file_browser_path(" /Users/jason/../jason/project//./src ")
                .unwrap()
                .path,
            "/Users/jason/project/src"
        );
        assert_eq!(
            normalize_file_browser_path("relative/./folder/../file.txt")
                .unwrap()
                .path,
            "relative/file.txt"
        );
        assert_eq!(
            join_file_browser_path("/Users/jason/project", "README.md")
                .unwrap()
                .path,
            "/Users/jason/project/README.md"
        );
        assert!(join_file_browser_path("/Users/jason/project", "../secret").is_err());
        assert!(join_file_browser_path("/Users/jason/project", "nested/file.txt").is_err());
    }

    #[test]
    fn resolves_parent_paths_and_extensions() {
        assert_eq!(
            resolve_file_browser_parent_path("/Users/jason/project")
                .unwrap()
                .path
                .as_deref(),
            Some("/Users/jason")
        );
        assert_eq!(
            resolve_file_browser_parent_path("/").unwrap().path,
            None
        );
        assert_eq!(
            get_file_browser_extension("README.MD").unwrap().extension,
            ".md"
        );
        assert_eq!(get_file_browser_extension(".bashrc").unwrap().extension, "");
    }

    #[test]
    fn classifies_preview_decisions_in_priority_order() {
        let preview = |name: &str, kind: &str, size_bytes: f64, confirmed: Option<bool>| {
            decide_file_browser_preview(FileBrowserPreviewRequest {
                entry: FileBrowserEntryInput {
                    name: name.to_string(),
                    entry_type: kind.to_string(),
                    size_bytes,
                },
                confirmed_large_text: confirmed,
                large_text_threshold_bytes: None,
            })
            .unwrap()
        };
        assert_eq!(preview("src", "directory", 0.0, None).kind, "directory");
        assert_eq!(preview("image.png", "file", 1024.0, None).kind, "binary-disabled");
        assert_eq!(preview("unknown.blob", "file", 1024.0, None).kind, "binary-disabled");
        assert_eq!(preview("README.md", "file", 1024.0, None).kind, "text");
        let large = preview("large.log", "file", 900.0 * 1024.0, None);
        assert_eq!(large.kind, "confirm-large-text");
        assert_eq!(large.size_bytes, Some(900.0 * 1024.0));
        assert_eq!(
            preview("large.log", "file", 900.0 * 1024.0, Some(true)).kind,
            "text"
        );
    }

