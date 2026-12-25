
    use super::*;

    #[test]
    fn vigem_ioctl_structs_match_kernel_abi_sizes() {
        assert_eq!(std::mem::size_of::<VigemCheckVersion>(), 8);
        assert_eq!(std::mem::size_of::<VigemPluginTarget>(), 16);
        assert_eq!(std::mem::size_of::<VigemUnplugTarget>(), 8);
        assert_eq!(std::mem::size_of::<VigemWaitDeviceReady>(), 8);
        assert_eq!(std::mem::size_of::<XusbReport>(), 12);
        assert_eq!(std::mem::size_of::<XusbSubmitReport>(), 20);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_vigembus_live_plugin_submit_unplug_roundtrip() {
        if !is_virtual_gamepad_available() {
            return;
        }
        let mut mgr = VigemGamepadManager::new();
        mgr.submit_report(
            3,
            true,
            XusbReport {
                w_buttons: 0x1000,
                b_left_trigger: 0,
                b_right_trigger: 255,
                s_thumb_lx: 12000,
                s_thumb_ly: 0,
                s_thumb_rx: 0,
                s_thumb_ry: 0,
            },
        );
        mgr.release_all();
    }

