
    use super::*;

    fn name_table() -> Vec<BridgeServerNameNormalizeRow> {
        vec![
            BridgeServerNameNormalizeRow {
                has_stable_daemon_name: true,
                has_explicit_name: false,
                is_explicit_endpoint_like: None,
                has_target_host: None,
                source: "stable-daemon-name".to_string(),
            },
            BridgeServerNameNormalizeRow {
                has_stable_daemon_name: true,
                has_explicit_name: true,
                is_explicit_endpoint_like: Some(true),
                has_target_host: None,
                source: "stable-daemon-name".to_string(),
            },
            BridgeServerNameNormalizeRow {
                has_stable_daemon_name: true,
                has_explicit_name: true,
                is_explicit_endpoint_like: Some(false),
                has_target_host: None,
                source: "explicit-name".to_string(),
            },
            BridgeServerNameNormalizeRow {
                has_stable_daemon_name: false,
                has_explicit_name: true,
                is_explicit_endpoint_like: None,
                has_target_host: None,
                source: "explicit-name".to_string(),
            },
            BridgeServerNameNormalizeRow {
                has_stable_daemon_name: false,
                has_explicit_name: false,
                is_explicit_endpoint_like: Some(false),
                has_target_host: Some(true),
                source: "target-host".to_string(),
            },
            BridgeServerNameNormalizeRow {
                has_stable_daemon_name: false,
                has_explicit_name: false,
                is_explicit_endpoint_like: Some(false),
                has_target_host: Some(false),
                source: "fallback-server".to_string(),
            },
        ]
    }

    fn score_table() -> Vec<BridgeServerCanonicalScoreRow> {
        vec![
            BridgeServerCanonicalScoreRow { has_relay_device_id: true, host_id_matches_device_id: true, name_matches_device_name: true, score: 4 },
            BridgeServerCanonicalScoreRow { has_relay_device_id: true, host_id_matches_device_id: true, name_matches_device_name: false, score: 3 },
            BridgeServerCanonicalScoreRow { has_relay_device_id: true, host_id_matches_device_id: false, name_matches_device_name: true, score: 2 },
            BridgeServerCanonicalScoreRow { has_relay_device_id: true, host_id_matches_device_id: false, name_matches_device_name: false, score: 1 },
            BridgeServerCanonicalScoreRow { has_relay_device_id: false, host_id_matches_device_id: false, name_matches_device_name: true, score: 1 },
            BridgeServerCanonicalScoreRow { has_relay_device_id: false, host_id_matches_device_id: false, name_matches_device_name: false, score: 0 },
        ]
    }

    fn drawer_table() -> Vec<BridgeDrawerFilterModeRow> {
        vec![
            BridgeDrawerFilterModeRow { is_object_value: false, mode_token: None, include_filter: false, resolved_mode: "all".to_string() },
            BridgeDrawerFilterModeRow { is_object_value: true, mode_token: Some("only-master".to_string()), include_filter: true, resolved_mode: "only-master".to_string() },
            BridgeDrawerFilterModeRow { is_object_value: true, mode_token: Some("hide-worker".to_string()), include_filter: true, resolved_mode: "hide-worker".to_string() },
            BridgeDrawerFilterModeRow { is_object_value: true, mode_token: Some("hide-subagent".to_string()), include_filter: true, resolved_mode: "hide-worker".to_string() },
            BridgeDrawerFilterModeRow { is_object_value: true, mode_token: Some("all".to_string()), include_filter: true, resolved_mode: "all".to_string() },
            BridgeDrawerFilterModeRow { is_object_value: true, mode_token: Some("unknown".to_string()), include_filter: true, resolved_mode: "all".to_string() },
        ]
    }

    fn default_table() -> Vec<BridgeDefaultServerResolveRow> {
        vec![
            BridgeDefaultServerResolveRow { has_raw_default_id: true, has_matching_alias_id: Some(true), has_matching_direct_id: None, has_unique_legacy_endpoint_match: None, has_matching_active_endpoint_id: None, source: "canonical-alias".to_string() },
            BridgeDefaultServerResolveRow { has_raw_default_id: true, has_matching_alias_id: Some(false), has_matching_direct_id: Some(true), has_unique_legacy_endpoint_match: None, has_matching_active_endpoint_id: None, source: "direct-id".to_string() },
            BridgeDefaultServerResolveRow { has_raw_default_id: true, has_matching_alias_id: Some(false), has_matching_direct_id: Some(false), has_unique_legacy_endpoint_match: Some(true), has_matching_active_endpoint_id: None, source: "unique-legacy-endpoint".to_string() },
            BridgeDefaultServerResolveRow { has_raw_default_id: true, has_matching_alias_id: Some(false), has_matching_direct_id: Some(false), has_unique_legacy_endpoint_match: Some(false), has_matching_active_endpoint_id: Some(true), source: "active-target-endpoint".to_string() },
            BridgeDefaultServerResolveRow { has_raw_default_id: true, has_matching_alias_id: Some(false), has_matching_direct_id: Some(false), has_unique_legacy_endpoint_match: Some(false), has_matching_active_endpoint_id: Some(false), source: "none".to_string() },
            BridgeDefaultServerResolveRow { has_raw_default_id: false, has_matching_alias_id: None, has_matching_direct_id: None, has_unique_legacy_endpoint_match: None, has_matching_active_endpoint_id: Some(true), source: "active-target-endpoint".to_string() },
            BridgeDefaultServerResolveRow { has_raw_default_id: false, has_matching_alias_id: None, has_matching_direct_id: None, has_unique_legacy_endpoint_match: None, has_matching_active_endpoint_id: Some(false), source: "none".to_string() },
        ]
    }

    #[test]
    fn server_name_prefers_stable_daemon_name_and_honors_table_swap() {
        let run = |table| bridge_settings_server_name_normalize_chips().run(
            &DEFAULT_BRIDGE_SETTINGS_COLD_POLICY,
            BridgeServerNameNormalizeRequest {
                table,
                input: BridgeServerNameNormalizeInput {
                    name: "100.64.0.12:8765".to_string(),
                    target_host: "100.64.0.12".to_string(),
                    daemon_name: Some("MacStudio-Main".to_string()),
                },
            },
        ).unwrap();
        assert_eq!(run(name_table()).normalized_name, "MacStudio-Main");
        let mut swapped = name_table();
        swapped[1].source = "explicit-name".to_string();
        assert_eq!(run(swapped).normalized_name, "100.64.0.12:8765");
    }

    #[test]
    fn canonical_score_handles_existing_score_and_table_swap() {
        let run = |table| bridge_settings_server_canonical_score_chips().run(
            &DEFAULT_BRIDGE_SETTINGS_COLD_POLICY,
            BridgeServerCanonicalScoreRequest {
                table,
                input: BridgeServerCanonicalScoreInput {
                    server_name: "Studio-Box".to_string(),
                    relay_host_id: Some("host-legacy".to_string()),
                    relay_device_id: Some("dev-1".to_string()),
                    relay_device_name: Some("Studio-Box".to_string()),
                    existing_score: Some(3),
                },
            },
        ).unwrap();
        assert_eq!(run(score_table()), BridgeServerCanonicalScoreOutcome { score: 2, should_store_candidate: false });
        let mut swapped = score_table();
        swapped[2].score = 5;
        assert_eq!(run(swapped), BridgeServerCanonicalScoreOutcome { score: 5, should_store_candidate: true });
    }

    #[test]
    fn drawer_filter_migrates_legacy_mode_and_honors_table_swap() {
        let run = |table| bridge_settings_drawer_filter_mode_chips().run(
            &DEFAULT_BRIDGE_SETTINGS_COLD_POLICY,
            BridgeDrawerFilterModeRequest {
                table,
                input: BridgeDrawerFilterModeInput { is_object_value: true, raw_mode: Some("hide-subagent".to_string()) },
            },
        ).unwrap();
        assert_eq!(run(drawer_table()).resolved_mode, "hide-worker");
        let mut swapped = drawer_table();
        swapped[3].resolved_mode = "only-master".to_string();
        assert_eq!(run(swapped).resolved_mode, "only-master");
    }

    #[test]
    fn default_server_resolution_prefers_alias_and_honors_table_swap() {
        let run = |table| bridge_settings_default_server_resolve_chips().run(
            &DEFAULT_BRIDGE_SETTINGS_COLD_POLICY,
            BridgeDefaultServerResolveRequest {
                table,
                input: BridgeDefaultServerResolveInput {
                    raw_default_server_id: Some("10.0.0.8:8765".to_string()),
                    alias_server_id: None,
                    alias_present_in_merged: false,
                    direct_present_in_merged: false,
                    legacy_endpoint_match_count: 1,
                    first_legacy_matched_server_id: Some("10.0.0.8:8765::daemon:host-8".to_string()),
                    active_endpoint_server_id: Some("100.64.0.1:8765::daemon:host-ts".to_string()),
                },
            },
        ).unwrap();
        let outcome = run(default_table());
        assert_eq!(outcome.source, "unique-legacy-endpoint");
        assert_eq!(outcome.default_server_id.as_deref(), Some("10.0.0.8:8765::daemon:host-8"));
        let mut swapped = default_table();
        swapped[2].source = "active-target-endpoint".to_string();
        let swapped_outcome = run(swapped);
        assert_eq!(swapped_outcome.source, "active-target-endpoint");
        assert_eq!(swapped_outcome.default_server_id.as_deref(), Some("100.64.0.1:8765::daemon:host-ts"));
    }

