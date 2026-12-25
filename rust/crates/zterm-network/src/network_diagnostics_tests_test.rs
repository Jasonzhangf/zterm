
    use super::*;

    #[test]
    fn layer_rollup_and_dns_target_classification() {
        let rollup = network_diagnostics_layer_status_rollup_chips()
            .run(
                &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                LayerRollupRequest {
                    table: vec![
                        LayerStatusRow { all_skipped: true, has_fail: None, has_warn: None, status: "skipped".into() },
                        LayerStatusRow { all_skipped: false, has_fail: Some(true), has_warn: None, status: "fail".into() },
                        LayerStatusRow { all_skipped: false, has_fail: Some(false), has_warn: Some(true), status: "warn".into() },
                        LayerStatusRow { all_skipped: false, has_fail: Some(false), has_warn: Some(false), status: "pass".into() },
                    ],
                    layer_titles: HashMap::from([("server".to_string(), "2. 服务器连接".to_string())]),
                    input: LayerRollupHotInput {
                        layer: "server".into(),
                        checks: vec![
                            LayerCheckFact { ok: true, status: "pass".into() },
                            LayerCheckFact { ok: false, status: "warn".into() },
                        ],
                    },
                },
            )
            .unwrap();
        assert_eq!(rollup.status, "warn");
        assert_eq!(rollup.passed_count, 1);
        assert_eq!(rollup.title, "2. 服务器连接");

        let dns = network_diagnostics_dns_target_classify_chips()
            .run(
                &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                DnsTargetRequest {
                    table: vec![
                        DnsTargetRow { has_valid_host: false, is_ip_literal: None, has_custom_dns_lookup: None, mode: "fail-invalid-url".into() },
                        DnsTargetRow { has_valid_host: true, is_ip_literal: Some(true), has_custom_dns_lookup: None, mode: "pass-ip-literal-bypass".into() },
                        DnsTargetRow { has_valid_host: true, is_ip_literal: Some(false), has_custom_dns_lookup: Some(true), mode: "probe-via-custom-lookup".into() },
                        DnsTargetRow { has_valid_host: true, is_ip_literal: Some(false), has_custom_dns_lookup: Some(false), mode: "probe-via-http-health".into() },
                    ],
                    input: DnsTargetHotInput { host: Some("192.168.1.20".into()), has_custom_dns_lookup: true },
                },
            )
            .unwrap();
        assert_eq!(dns.mode, "pass-ip-literal-bypass");
        assert_eq!(dns.host.as_deref(), Some("192.168.1.20"));
    }

    #[test]
    fn topology_summary_and_report_upload_route() {
        let topo = network_diagnostics_topology_summary_chips()
            .run(
                &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                TopologySummaryRequest {
                    table: vec![TopologySummaryRow {
                        relay_and_direct_both_down: false,
                        daemon_offline_without_direct: Some(false),
                        has_reachable_direct: Some(false),
                        has_rtc_or_turn_channel: Some(true),
                        kind: "relay-p2p-or-turn-reachable".into(),
                    }],
                    input: TopologySummaryHotInput {
                        daemon_display_name: "MacStudio".into(),
                        relay_https_ok: true,
                        relay_https_rtt_ms: Some(38.0),
                        relay_daemon_observed: true,
                        relay_daemon_online: true,
                        reachable_direct_probes: vec![],
                        p2p_ready: true,
                        turn_ready: true,
                    },
                },
            )
            .unwrap();
        assert_eq!(topo.kind, "relay-p2p-or-turn-reachable");

        let upload = network_diagnostics_report_upload_route_chips()
            .run(
                &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                ReportUploadRequest {
                    table: vec![
                        ReportUploadRow { has_relay_ws_credentials: true, has_reachable_daemon_http: Some(false), has_http_base_url: None, strategy: "relay-ws-first-then-http".into() },
                        ReportUploadRow { has_relay_ws_credentials: true, has_reachable_daemon_http: Some(true), has_http_base_url: Some(true), strategy: "http-first-then-relay-ws".into() },
                    ],
                    input: ReportUploadHotInput {
                        checks: vec![ReportUploadCheckFact { layer: "server".into(), id: "daemon-lan".into(), ok: false }],
                        normalized_http_base_url: "192.168.1.20:3333".into(),
                        relay_ws_devices_url: Some("/ws/devices".into()),
                        relay_ws_access_token: Some("tok-123".into()),
                    },
                },
            )
            .unwrap();
        assert_eq!(upload.strategy, "relay-ws-first-then-http");
    }

    #[test]
    fn packet_size_matrix_verdict_distinguishes_mtu_rate_jitter_and_underlying_loss() {
        let eval = |input: PacketSizeMatrixHotInput| {
            network_diagnostics_packet_size_matrix_verdict_chips()
                .run(
                    &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                    PacketSizeMatrixVerdictRequest { table: None, input },
                )
                .unwrap()
        };

        let mtu = eval(PacketSizeMatrixHotInput {
            small_loss_pct: 0.0,
            medium_loss_pct: 0.0,
            large_loss_pct: 12.0,
            mtu_edge_loss_pct: 40.0,
            low_rate_loss_pct: 0.2,
            high_rate_loss_pct: 12.0,
            jitter_ms: 8.0,
            max_gap_ms: 30.0,
        });
        assert_eq!(mtu.kind, PacketSizeMatrixVerdictKind::MtuOrFragmentationDrop);

        let overshoot = eval(PacketSizeMatrixHotInput {
            small_loss_pct: 0.0,
            medium_loss_pct: 0.0,
            large_loss_pct: 0.5,
            mtu_edge_loss_pct: 0.5,
            low_rate_loss_pct: 0.0,
            high_rate_loss_pct: 38.0,
            jitter_ms: 15.0,
            max_gap_ms: 50.0,
        });
        assert_eq!(overshoot.kind, PacketSizeMatrixVerdictKind::RateCapOrBurstOvershoot);

        let real_loss = eval(PacketSizeMatrixHotInput {
            small_loss_pct: 6.5,
            medium_loss_pct: 7.0,
            large_loss_pct: 9.0,
            mtu_edge_loss_pct: 11.0,
            low_rate_loss_pct: 6.0,
            high_rate_loss_pct: 12.0,
            jitter_ms: 12.0,
            max_gap_ms: 40.0,
        });
        assert_eq!(real_loss.kind, PacketSizeMatrixVerdictKind::UnderlyingLinkLoss);

        let jitter = eval(PacketSizeMatrixHotInput {
            small_loss_pct: 0.0,
            medium_loss_pct: 0.0,
            large_loss_pct: 0.0,
            mtu_edge_loss_pct: 0.0,
            low_rate_loss_pct: 0.0,
            high_rate_loss_pct: 0.0,
            jitter_ms: 55.0,
            max_gap_ms: 140.0,
        });
        assert_eq!(jitter.kind, PacketSizeMatrixVerdictKind::RouteJitterInstability);

        let healthy = eval(PacketSizeMatrixHotInput {
            small_loss_pct: 0.0,
            medium_loss_pct: 0.0,
            large_loss_pct: 0.0,
            mtu_edge_loss_pct: 0.0,
            low_rate_loss_pct: 0.0,
            high_rate_loss_pct: 0.0,
            jitter_ms: 5.0,
            max_gap_ms: 25.0,
        });
        assert_eq!(healthy.kind, PacketSizeMatrixVerdictKind::Healthy);

        // Table override changes verdict behavior directly without code change.
        let custom_out = network_diagnostics_packet_size_matrix_verdict_chips()
            .run(
                &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                PacketSizeMatrixVerdictRequest {
                    table: Some(vec![PacketSizeMatrixVerdictRow {
                        small_or_low_loss: None,
                        small_and_low_clean: None,
                        large_or_mtu_drop: None,
                        high_rate_only_drop: None,
                        jitter_or_gap_high: None,
                        kind: PacketSizeMatrixVerdictKind::Healthy,
                        label: "自定义覆写".to_string(),
                        detail: "override-ok".to_string(),
                    }]),
                    input: PacketSizeMatrixHotInput {
                        small_loss_pct: 25.0,
                        medium_loss_pct: 25.0,
                        large_loss_pct: 25.0,
                        mtu_edge_loss_pct: 25.0,
                        low_rate_loss_pct: 25.0,
                        high_rate_loss_pct: 25.0,
                        jitter_ms: 200.0,
                        max_gap_ms: 500.0,
                    },
                },
            )
            .unwrap();
        assert_eq!(custom_out.kind, PacketSizeMatrixVerdictKind::Healthy);
        assert_eq!(custom_out.detail, "override-ok");
    }

    #[test]
    fn nat_hole_punch_diagnosis_and_measured_route_rank_are_table_driven() {
        let diag = |input: NatHolePunchHotInput| {
            network_diagnostics_nat_hole_punch_chips()
                .run(
                    &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                    NatHolePunchDiagnosisRequest { table: None, input },
                )
                .unwrap()
        };
        assert_eq!(
            diag(NatHolePunchHotInput {
                direct_udp_succeeded: true,
                stun_fake_ip_detected: false,
                stun_reachable: true,
                port_changes_by_dest: false,
                ip_changes_by_dest: false,
                unsolicited_inbound_dropped: false,
            })
            .kind,
            NatHolePunchDiagnosisKind::DirectReachable
        );
        assert_eq!(
            diag(NatHolePunchHotInput {
                direct_udp_succeeded: false,
                stun_fake_ip_detected: true,
                stun_reachable: true,
                port_changes_by_dest: false,
                ip_changes_by_dest: false,
                unsolicited_inbound_dropped: false,
            })
            .kind,
            NatHolePunchDiagnosisKind::StunFakeIpPoisoned
        );
        assert_eq!(
            diag(NatHolePunchHotInput {
                direct_udp_succeeded: false,
                stun_fake_ip_detected: false,
                stun_reachable: true,
                port_changes_by_dest: false,
                ip_changes_by_dest: false,
                unsolicited_inbound_dropped: true,
            })
            .kind,
            NatHolePunchDiagnosisKind::DoubleNatOrRestrictedDrop
        );
        assert_eq!(
            diag(NatHolePunchHotInput {
                direct_udp_succeeded: false,
                stun_fake_ip_detected: false,
                stun_reachable: true,
                port_changes_by_dest: true,
                ip_changes_by_dest: false,
                unsolicited_inbound_dropped: true,
            })
            .kind,
            NatHolePunchDiagnosisKind::SymmetricRotatingPort
        );

        let ranked = network_diagnostics_measured_route_rank_chips()
            .run(
                &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                MeasuredRouteRankRequest {
                    policy: None,
                    candidates: vec![
                        MeasuredRouteCandidateInput {
                            id: "claw-relay".into(),
                            path_kind: "rtc-relay".into(),
                            measured_goodput_kbps: 1500.0,
                            loss_pct: 18.5,
                            rtt_ms: 19.0,
                            probe_age_ms: 1000.0,
                            reachable: true,
                        },
                        MeasuredRouteCandidateInput {
                            id: "homewrt-direct".into(),
                            path_kind: "tailscale".into(),
                            measured_goodput_kbps: 50_000.0,
                            loss_pct: 0.0,
                            rtt_ms: 17.0,
                            probe_age_ms: 1000.0,
                            reachable: true,
                        },
                    ],
                },
            )
            .unwrap();
        assert_eq!(ranked.best_id.as_deref(), Some("homewrt-direct"));
        assert_eq!(ranked.ranked[0].id, "homewrt-direct");
        assert!(ranked.ranked[0].score > ranked.ranked[1].score);
    }

