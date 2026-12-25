
    use super::*;

    #[test]
    fn stores_and_resolves_remembered_input_point_across_window_move() {
        let pid = 999_001;
        let wid = 888_001;
        store_remembered_input_point(pid, wid, 350.0, 500.0, Some((100.0, 100.0, 500.0, 500.0)));
        let resolved = resolve_remembered_input_point(pid, wid, Some((200.0, 300.0, 500.0, 500.0)));
        assert_eq!(resolved, Some((450.0, 700.0)));
    }

    #[test]
    fn remembered_input_point_table_prefers_verified_falls_back_to_last_click_and_rejects_oob() {
        let bounds = Some((100.0, 200.0, 500.0, 400.0));
        let pid = 999_002;
        let wid = 888_002;
        assert_eq!(resolve_remembered_input_point(pid, wid, bounds), None);

        // Out-of-bounds click is rejected.
        store_last_window_click_point(pid, wid, 50.0, 50.0, bounds);
        assert_eq!(resolve_remembered_input_point(pid, wid, bounds), None);

        // In-bounds Qt/Weixin click acts as fallback when UIA returned false.
        store_last_window_click_point(pid, wid, 350.0, 500.0, bounds);
        assert_eq!(resolve_remembered_input_point(pid, wid, bounds), Some((350.0, 500.0)));

        // Verified editable point takes priority over last window click.
        store_remembered_input_point(pid, wid, 200.0, 300.0, bounds);
        assert_eq!(resolve_remembered_input_point(pid, wid, bounds), Some((200.0, 300.0)));

        assert_eq!(
            decide_remembered_input_point_choice(true, true),
            RememberedInputPointChoice::UseVerifiedEditable
        );
        assert_eq!(
            decide_remembered_input_point_choice(false, true),
            RememberedInputPointChoice::UseLastWindowClick
        );
        assert_eq!(
            decide_remembered_input_point_choice(false, false),
            RememberedInputPointChoice::None
        );
    }

