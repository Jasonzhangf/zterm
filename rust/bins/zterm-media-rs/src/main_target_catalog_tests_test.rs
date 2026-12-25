
    use super::*;

    #[test]
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn transfer_catalog_only_offers_app_geometry() {
        let catalog = with_virtual_display_target(json!({"windows":[
            {"pid":7,"windowId":"12","appBundleId":"com.example.app"},
            {"pid":7,"windowId":"13","appBundleId":"com.googlecode.iterm2"},
            {"pid":0,"windowId":"display:17","appBundleId":"com.zterm.desktop"}
        ]}));
        assert_eq!(catalog["windows"][0]["geometryPolicy"], "adapt");
        assert_eq!(catalog["windows"][0]["workspaceAtlas"], true);
        assert_eq!(catalog["windows"][1]["geometryPolicy"], "adapt");
        assert_eq!(catalog["windows"][1]["workspaceAtlas"], true);
        assert!(catalog["windows"].as_array().unwrap().iter().all(|row| row["workspaceTransactions"] == true));
        for row in &catalog["windows"].as_array().unwrap()[2..] {
            assert_ne!(row["workspaceAtlas"], true);
            assert_eq!(row["geometryPolicy"], "preserve");
        }
    }

    #[test]
    fn target_catalog_preserves_physical_rows_and_publishes_one_virtual_template() {
        let catalog = json!({ "windows": [
            { "pid": 0, "windowId": "display:17", "appBundleId": "com.zterm.desktop" },
            { "pid": 0, "windowId": "display:virtual:999x999", "appBundleId": "com.zterm.virtual-display" }
        ]});
        let merged = with_virtual_display_target(catalog);
        let windows = merged["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0]["windowId"], "display:17");
        assert_eq!(windows[1]["windowId"], if virtual_display::is_available() {
            "display:virtual:600x800"
        } else {
            "display:virtual:999x999"
        });
    }

