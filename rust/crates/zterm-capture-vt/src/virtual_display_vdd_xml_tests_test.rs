
    use super::{
        decide_windows_display_topology, update_vdd_settings_xml_doc,
        WindowsDisplayTopologyAction,
    };

    #[test]
    fn windows_single_vdd_plan_table_reuses_and_resizes_in_place() {
        use super::{decide_windows_single_vdd_plan, WindowsSingleVddPlan};
        assert_eq!(
            decide_windows_single_vdd_plan(true, true, true, true),
            WindowsSingleVddPlan::ReuseDirectly
        );
        assert_eq!(
            decide_windows_single_vdd_plan(true, true, true, false),
            WindowsSingleVddPlan::ReuseDirectly
        );
        assert_eq!(
            decide_windows_single_vdd_plan(true, true, false, true),
            WindowsSingleVddPlan::ResizeOrAttachInPlace
        );
        assert_eq!(
            decide_windows_single_vdd_plan(true, false, true, true),
            WindowsSingleVddPlan::ResizeOrAttachInPlace
        );
        assert_eq!(
            decide_windows_single_vdd_plan(true, true, false, false),
            WindowsSingleVddPlan::RegisterModeAndResizeInPlace
        );
        assert_eq!(
            decide_windows_single_vdd_plan(false, false, false, false),
            WindowsSingleVddPlan::CreateSingleVdd
        );
    }

    #[test]
    fn updates_monitor_count_and_appends_custom_portrait_resolution_idempotently() {
        let base = r#"<vdd_settings>
    <monitors><count>0</count></monitors>
    <resolutions>
        <resolution><width>3840</width><height>2160</height><refresh_rate>60</refresh_rate></resolution>
    </resolutions>
</vdd_settings>"#;
        let step1 = update_vdd_settings_xml_doc(base, 2, Some((900, 1950, 60)));
        assert!(step1.contains("<count>2</count>"));
        assert!(step1.contains("<width>3840</width><height>2160</height>"));
        assert!(step1.contains("<width>900</width><height>1950</height><refresh_rate>60</refresh_rate>"));

        let step2 = update_vdd_settings_xml_doc(&step1, 2, Some((900, 1950, 60)));
        assert_eq!(step1, step2);

        let step3 = update_vdd_settings_xml_doc(&step2, 2, None);
        assert!(step3.contains("<count>2</count>"));
        assert!(step3.contains("<width>900</width><height>1950</height>"));
    }

    #[test]
    fn windows_display_topology_table_selects_expected_4k_promotion_action() {
        assert_eq!(
            decide_windows_display_topology(true, false, true, true),
            WindowsDisplayTopologyAction::KeepCurrentPrimary4k
        );
        assert_eq!(
            decide_windows_display_topology(false, false, true, true),
            WindowsDisplayTopologyAction::SwitchPhysicalTo4k
        );
        assert_eq!(
            decide_windows_display_topology(false, false, false, true),
            WindowsDisplayTopologyAction::PromoteVddPrimary4k
        );
        assert_eq!(
            decide_windows_display_topology(false, true, false, true),
            WindowsDisplayTopologyAction::PromoteVddPrimary4k
        );
        assert_eq!(
            decide_windows_display_topology(false, false, false, false),
            WindowsDisplayTopologyAction::KeepAsIs
        );
    }

    #[test]
    fn windows_vdd_mode_attempts_include_dmdo90_only_for_portrait_and_reject_orientation_mismatch() {
        use super::{
            can_reuse_vdd_fallback, select_windows_vdd_mode_attempts, virtual_display_size_matches,
        };
        let landscape = select_windows_vdd_mode_attempts(1920, 1080);
        assert!(landscape.iter().all(|a| a.orientation_dmdo == 0));
        assert!(landscape.iter().any(|a| !a.use_no_reset && !a.set_primary_if_needed));

        let portrait = select_windows_vdd_mode_attempts(800, 1000);
        assert!(portrait.iter().any(|a| a.orientation_dmdo == 1));
        assert!(portrait.iter().any(|a| a.orientation_dmdo == 0 && !a.use_no_reset));

        assert!(!virtual_display_size_matches(3840.0, 2160.0, 800, 1000));
        assert!(virtual_display_size_matches(800.0, 1000.0, 800, 1000));

        assert!(!can_reuse_vdd_fallback(3840.0, 2160.0, 800, 1000));
        assert!(!can_reuse_vdd_fallback(800.0, 1000.0, 1920, 1080));
        assert!(can_reuse_vdd_fallback(600.0, 800.0, 800, 1000));
        assert!(can_reuse_vdd_fallback(1920.0, 1080.0, 3840, 2160));
    }

