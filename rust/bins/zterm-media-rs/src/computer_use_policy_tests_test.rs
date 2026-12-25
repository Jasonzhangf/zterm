
    use super::*;

    #[test]
    fn admission_table_enforces_read_only_free_and_30m_control_gate() {
        assert_eq!(
            decide_cu_admission(false, CuRequestedMode::ReadOnly, false, UnattendedCuPolicy::AllowSilent),
            CuAdmissionDecision::Deny
        );
        assert_eq!(
            decide_cu_admission(true, CuRequestedMode::ReadOnly, true, UnattendedCuPolicy::Deny),
            CuAdmissionDecision::AllowReadOnly
        );
        assert_eq!(
            decide_cu_admission(true, CuRequestedMode::Control, true, UnattendedCuPolicy::AllowSilent),
            CuAdmissionDecision::PromptUser
        );
        assert_eq!(
            decide_cu_admission(true, CuRequestedMode::Control, false, UnattendedCuPolicy::AllowSilent),
            CuAdmissionDecision::AllowSilent
        );
        assert_eq!(
            decide_cu_admission(true, CuRequestedMode::Control, false, UnattendedCuPolicy::AllowReadOnly),
            CuAdmissionDecision::AllowReadOnly
        );
        assert_eq!(
            decide_cu_admission(true, CuRequestedMode::Control, false, UnattendedCuPolicy::RequirePrompt),
            CuAdmissionDecision::PromptUser
        );
        assert_eq!(
            decide_cu_admission(true, CuRequestedMode::Control, false, UnattendedCuPolicy::Deny),
            CuAdmissionDecision::Deny
        );
    }

    #[test]
    fn human_idle_boundary_uses_strict_1800_second_threshold() {
        assert!(decide_human_is_active(1799, 5000, DEFAULT_HUMAN_IDLE_THRESHOLD_SECS, false));
        assert!(decide_human_is_active(5000, 1799, DEFAULT_HUMAN_IDLE_THRESHOLD_SECS, false));
        assert!(decide_human_is_active(5000, 5000, DEFAULT_HUMAN_IDLE_THRESHOLD_SECS, true));
        assert!(!decide_human_is_active(1800, 1800, DEFAULT_HUMAN_IDLE_THRESHOLD_SECS, false));
    }

    #[test]
    fn write_gate_requires_all_five_conditions_and_override_changes_decision() {
        assert!(decide_cu_write_allowed(true, true, true, true, true));
        assert!(!decide_cu_write_allowed(false, true, true, true, true));
        assert!(!decide_cu_write_allowed(true, false, true, true, true));
        assert!(!decide_cu_write_allowed(true, true, false, true, true));
        assert!(!decide_cu_write_allowed(true, true, true, false, true));
        assert!(!decide_cu_write_allowed(true, true, true, true, false));

        let mut custom = COMPUTER_USE_ADMISSION_TABLE;
        custom[0b11000] = CuAdmissionRow { decision: CuAdmissionDecision::Deny };
        assert_eq!(
            decide_cu_admission_with_table(true, CuRequestedMode::Control, false, UnattendedCuPolicy::AllowSilent, &custom),
            CuAdmissionDecision::Deny
        );
    }

    #[test]
    fn approval_outcome_decodes_fail_closed_on_unknown_code() {
        assert_eq!(decode_approval_outcome(0), CuApprovalOutcome::Deny);
        assert_eq!(decode_approval_outcome(1), CuApprovalOutcome::AllowControl);
        assert_eq!(decode_approval_outcome(2), CuApprovalOutcome::AllowReadOnly);
        assert_eq!(decode_approval_outcome(3), CuApprovalOutcome::Timeout);
        assert_eq!(decode_approval_outcome(99), CuApprovalOutcome::Timeout);
    }

