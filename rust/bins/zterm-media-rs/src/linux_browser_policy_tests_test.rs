
    use super::*;

    #[test]
    fn preserves_container_aspect_ratio_portrait_and_landscape() {
        // Portrait phone container 412x824 (1:2) stays within 1280 long side.
        let (pw, ph) = resolve_linux_virtual_display_size(412, 824);
        assert_eq!((pw, ph), (412, 824));
        assert_eq!(pw % 2, 0);
        assert_eq!(ph % 2, 0);

        // High-res portrait 824x1560 scales proportionally to 676x1280.
        let (hw, hh) = resolve_linux_virtual_display_size(824, 1560);
        assert_eq!((hw, hh), (676, 1280));
        assert_eq!(hw % 2, 0);
        assert_eq!(hh % 2, 0);
        let src_ratio = 824.0 / 1560.0;
        let dst_ratio = hw as f64 / hh as f64;
        assert!((src_ratio - dst_ratio).abs() < 0.005);

        // Landscape Mac container 1440x900 (16:10) scales proportionally to 1280x800.
        let (lw, lh) = resolve_linux_virtual_display_size(1440, 900);
        assert_eq!((lw, lh), (1280, 800));
        let plan = resolve_linux_browser_launch_plan(lw, lh, 0);
        assert_eq!(plan.scale_factor, 2);
        assert_eq!((plan.logical_w, plan.logical_h), (640, 400));
        assert!(plan.user_agent.contains("Android 14"));
        assert!(plan.user_agent.contains("Mobile"));

        // Portrait 676x1280 and 824x1230 containers render crisp 2x mobile layout.
        let portrait_676 = resolve_linux_browser_launch_plan(676, 1280, 0);
        assert_eq!(portrait_676.scale_factor, 2);
        assert_eq!((portrait_676.logical_w, portrait_676.logical_h), (338, 640));

        let portrait_824 = resolve_linux_browser_launch_plan(824, 1230, 0);
        assert_eq!(portrait_824.scale_factor, 2);
        assert_eq!((portrait_824.logical_w, portrait_824.logical_h), (412, 614));

        // Zero inputs fall back to table defaults.
        assert_eq!(resolve_linux_virtual_display_size(0, 0), (720, 1280));
    }

    #[test]
    fn switches_ua_profile_via_table_index() {
        let android = resolve_linux_browser_launch_plan(720, 1280, resolve_ua_profile_index_from_name(None));
        assert!(android.user_agent.contains("Linux; Android 14"));

        let iphone = resolve_linux_browser_launch_plan(720, 1280, resolve_ua_profile_index_from_name(Some("iphone")));
        assert!(iphone.user_agent.contains("iPhone"));
        assert!(iphone.user_agent.contains("Mobile"));

        let out_of_range = resolve_linux_browser_launch_plan(720, 1280, 99);
        assert_eq!(out_of_range.user_agent, android.user_agent);

        assert_eq!(
            select_linux_virtual_display_capture_size(true, Some((824, 1560)), (718, 1102)),
            (676, 1280)
        );
        assert_eq!(
            select_linux_virtual_display_capture_size(false, Some((824, 1560)), (718, 1102)),
            (718, 1102)
        );
        assert_eq!(
            select_linux_virtual_display_capture_size(true, None, (718, 1102)),
            (718, 1102)
        );
    }

