
    use super::*;

    #[test]
    fn default_table_closes_wedged_subscriber_at_threshold() {
        assert_eq!(decide_write_sample_timeout(0), WriteSampleTimeoutAction::Ok);
        assert_eq!(decide_write_sample_timeout(1), WriteSampleTimeoutAction::DropAndWarn);
        assert_eq!(decide_write_sample_timeout(3), WriteSampleTimeoutAction::DropAndWarn);
        assert_eq!(decide_write_sample_timeout(4), WriteSampleTimeoutAction::CloseWedgedSubscriber);
        assert_eq!(decide_write_sample_timeout(25), WriteSampleTimeoutAction::CloseWedgedSubscriber);
    }

    #[test]
    fn cold_table_swap_changes_close_threshold() {
        let custom_rules = &[
            WriteSampleTimeoutRule {
                id: "custom-close-at-2",
                min_consecutive_timeouts: 2,
                action: WriteSampleTimeoutAction::CloseWedgedSubscriber,
            },
            WriteSampleTimeoutRule {
                id: "custom-warn-at-1",
                min_consecutive_timeouts: 1,
                action: WriteSampleTimeoutAction::DropAndWarn,
            },
            WriteSampleTimeoutRule {
                id: "custom-ok",
                min_consecutive_timeouts: 0,
                action: WriteSampleTimeoutAction::Ok,
            },
        ];
        assert_eq!(
            decide_write_sample_timeout_with_rules(1, custom_rules),
            WriteSampleTimeoutAction::DropAndWarn
        );
        assert_eq!(
            decide_write_sample_timeout_with_rules(2, custom_rules),
            WriteSampleTimeoutAction::CloseWedgedSubscriber
        );
    }

