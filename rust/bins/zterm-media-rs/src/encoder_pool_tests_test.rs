
    use super::*;

    #[test]
    fn shared_encoder_priority_leader_table_prioritizes_user_then_explicit_primary() {
        assert_eq!(
            resolve_shared_encoder_leader_mode(true, Some(EncoderNetworkClass::Lan)),
            SharedEncoderLeaderMode::UserQualityLeader
        );
        assert_eq!(
            resolve_shared_encoder_leader_mode(true, Some(EncoderNetworkClass::Wan)),
            SharedEncoderLeaderMode::UserQualityLeader
        );
        assert_eq!(
            resolve_shared_encoder_leader_mode(true, None),
            SharedEncoderLeaderMode::UserQualityLeader
        );
        assert_eq!(
            resolve_shared_encoder_leader_mode(false, Some(EncoderNetworkClass::Wan)),
            SharedEncoderLeaderMode::WanPrimary
        );
        assert_eq!(
            resolve_shared_encoder_leader_mode(false, Some(EncoderNetworkClass::Lan)),
            SharedEncoderLeaderMode::LanPrimary
        );
        assert_eq!(
            resolve_shared_encoder_leader_mode(false, None),
            SharedEncoderLeaderMode::DefaultCohort
        );
        // Never implicitly lock explicit LAN primary (1) without user choosing PrimaryLan.
        assert_eq!(resolve_priority_mode_from_primary(None), 0);
        assert_eq!(resolve_priority_mode_from_primary(Some(EncoderNetworkClass::Lan)), 1);
        assert_eq!(resolve_priority_mode_from_primary(Some(EncoderNetworkClass::Wan)), 2);
    }

    #[test]
    fn counts_pending_displays_and_coalesces_simultaneous_opens_of_one_display() {
        let display = |id| EncoderKey {
            target_pid: 0,
            target_window_id: 0,
            target_display_id: id,
            codec_id: 0,
        };
        let mut starts = EncoderStarts::default();
        let external = starts.reserve(vec![display(1)], display(3), 2).unwrap();
        assert_eq!(
            starts.reserve(vec![display(1)], display(4), 2).unwrap_err(),
            ReservationError::Capacity(2)
        );
        let same_external = starts.reserve(vec![display(1)], display(3), 2).unwrap();
        assert!(Arc::ptr_eq(&external, &same_external));
        drop(external);
        drop(same_external);
        assert!(starts.reserve(vec![display(1)], display(4), 2).is_ok());
    }

    #[test]
    fn aggregates_concurrent_desktop_and_phone_demands_without_downgrading_peer() {
        let desktop = EncodingDemand {
            bitrate_bps: 10_000_000,
            fps: 30,
            gop: 6,
            shows_cursor: true,
            game_mode: false,
        };
        let phone = EncodingDemand {
            bitrate_bps: 4_000_000,
            fps: 24,
            gop: 3,
            shows_cursor: false,
            game_mode: false,
        };
        assert_eq!(
            aggregate_encoding_demands(&[desktop, phone]),
            Some(EncodingDemand {
                bitrate_bps: 10_000_000,
                fps: 30,
                gop: 3,
                shows_cursor: true,
                game_mode: false,
            })
        );
        assert_eq!(aggregate_encoding_demands(&[]), None);
    }

    #[test]
    fn rejected_reservation_does_not_prune_or_insert() {
        let key = |id| EncoderKey {
            target_pid: 0, target_window_id: 0, target_display_id: id, codec_id: 0,
        };
        let mut starts = EncoderStarts::default();
        drop(starts.reserve(vec![], key(1), 0).unwrap());
        assert_eq!(starts.reserve(vec![key(2)], key(3), 1).unwrap_err(), ReservationError::Capacity(1));
        assert!(starts.0.contains_key(&key(1)));
        assert_eq!(starts.0.len(), 1);
    }

    #[test]
    fn encoder_priority_lifecycle_retains_while_any_subscriber_active() {
        assert!(should_retain_encoder_priority(true, true));
        assert!(should_retain_encoder_priority(true, false));
        assert!(should_retain_encoder_priority(false, true));
        assert!(!should_retain_encoder_priority(false, false));
    }

    #[test]
    fn conflicting_admission_rules_do_not_mutate_reservations() {
        let key = |id| EncoderKey {
            target_pid: 0, target_window_id: 0, target_display_id: id, codec_id: 0,
        };
        let mut starts = EncoderStarts::default();
        let _opening = starts.reserve(vec![], key(1), 2).unwrap();
        let mut rules = ADMISSION.to_vec();
        rules[2].op = false;
        assert_eq!(
            starts.reserve_with(&rules, vec![], key(2), 2).unwrap_err(),
            ReservationError::Capacity(1)
        );
        rules.push(ADMISSION[2]);
        assert_eq!(
            starts.reserve_with(&rules, vec![], key(2), 2).unwrap_err(),
            ReservationError::Policy("TABLE_RULE_AMBIGUOUS")
        );
        assert!(starts.0.contains_key(&key(1)));
        assert_eq!(starts.0.len(), 1);
    }

    #[test]
    fn classifies_encoding_tiers_and_isolates_relay_clients() {
        assert_eq!(classify_encoding_tier(3_000_000, false), EncodingTier::Low);
        assert_eq!(classify_encoding_tier(3_000_001, false), EncodingTier::Mid);
        assert_eq!(classify_encoding_tier(8_000_000, false), EncodingTier::Mid);
        assert_eq!(classify_encoding_tier(8_000_001, false), EncodingTier::High);
        assert_eq!(classify_encoding_tier(22_000_000, false), EncodingTier::High);
        assert_eq!(classify_encoding_tier(6_000_000, false), EncodingTier::Mid);
        assert_eq!(classify_encoding_tier(2_500_000, false), EncodingTier::Low);
        assert_eq!(classify_encoding_tier(12_000_000, true), EncodingTier::Low);
    }

    #[test]
    fn changing_or_conflicting_tier_rules_changes_resolution() {
        let mut rules = TIERS.to_vec();
        rules[1].op = EncodingTier::High;
        assert_eq!(classify_with(&rules, 2_500_000, false), Ok(EncodingTier::High));
        rules[1].fact = 0..=2_000_000;
        assert_eq!(classify_with(&rules, 2_500_000, false), Err("TABLE_NO_MATCH"));
        rules.push(TIERS[1].clone());
        rules.push(TierRule { state: false, fact: 2_000_001..=3_000_000, op: EncodingTier::High });
        assert_eq!(classify_with(&rules, 2_500_000, false), Err("TABLE_RULE_AMBIGUOUS"));
    }

    #[test]
    fn allocates_host_uplink_budget_proportionally_across_active_encoders() {
        let desktop_key = EncoderKey {
            target_pid: 100,
            target_window_id: 1,
            target_display_id: 0,
            codec_id: 1,
        };
        let phone_key = EncoderKey {
            target_pid: 100,
            target_window_id: 1,
            target_display_id: 0,
            codec_id: 0,
        };
        let mut demands = HashMap::new();
        demands.insert(
            desktop_key,
            EncodingDemand {
                bitrate_bps: 22_000_000,
                fps: 30,
                gop: 6,
                shows_cursor: true,
                game_mode: false,
            },
        );
        demands.insert(
            phone_key,
            EncodingDemand {
                bitrate_bps: 10_000_000,
                fps: 24,
                gop: 4,
                shows_cursor: false,
                game_mode: false,
            },
        );

        let allocated = allocate_uplink_budget(&demands, 24_000_000);
        let desktop_bps = allocated[&desktop_key].bitrate_bps;
        let phone_bps = allocated[&phone_key].bitrate_bps;
        assert!(desktop_bps + phone_bps <= 24_000_000);
        assert_eq!(desktop_bps, 16_500_000);
        assert_eq!(phone_bps, 7_500_000);
    }

    #[test]
    fn enforces_host_encoder_budget_while_allowing_unlimited_same_target_reuse() {
        let desktop_key = EncoderKey {
            target_pid: 0,
            target_window_id: 0,
            target_display_id: 0,
            codec_id: 0,
        };
        let app_a = EncoderKey {
            target_pid: 100,
            target_window_id: 1,
            target_display_id: 0,
            codec_id: 0,
        };
        let app_b = EncoderKey {
            target_pid: 200,
            target_window_id: 2,
            target_display_id: 0,
            codec_id: 0,
        };
        // 1x 4K desktop + 1x APP A active (2/2 budget used):
        let active = vec![desktop_key, app_a];
        // Another phone joining APP A shares the same encoder -> allowed!
        assert_eq!(can_admit_encoder(ADMISSION, &active, app_a, 2), Ok(true));
        let secondary_display = EncoderKey { target_display_id: 2, ..desktop_key };
        assert_eq!(can_admit_encoder(ADMISSION, &active, secondary_display, 2), Ok(false));
        // A new distinct APP B exceeds 2/2 budget -> blocked for user eviction choice!
        assert_eq!(can_admit_encoder(ADMISSION, &active, app_b, 2), Ok(false));
        // Once APP A or desktop is evicted -> admitted!
        assert_eq!(can_admit_encoder(ADMISSION, &[desktop_key], app_b, 2), Ok(true));
    }

    #[test]
    fn audio_subscribers_receive_pcm_only_when_enabled_and_cleanup_by_epoch() {
        let registry: AudioSubscriberRegistry = Arc::new(std::sync::Mutex::new(HashMap::new()));
        let (tx_on_raw, mut rx_on) = tokio::sync::mpsc::unbounded_channel();
        let (tx_on2_raw, mut rx_on2) = tokio::sync::mpsc::unbounded_channel();
        let (tx_off_raw, mut rx_off) = tokio::sync::mpsc::unbounded_channel();
        let tx_on = OutboundWsTx::new(tx_on_raw);
        let tx_on2 = OutboundWsTx::new(tx_on2_raw);
        let tx_off = OutboundWsTx::new(tx_off_raw);
        let enabled_on = Arc::new(AtomicBool::new(true));
        let enabled_off = Arc::new(AtomicBool::new(false));
        {
            let mut guard = registry.lock().unwrap();
            guard.insert("s-on".to_string(), AudioSubscriberEntry {
                epoch: 1,
                enabled: Arc::clone(&enabled_on),
                out_tx: tx_on,
                webrtc: None,
            });
            guard.insert("s-on2".to_string(), AudioSubscriberEntry {
                epoch: 1,
                enabled: Arc::clone(&enabled_on),
                out_tx: tx_on2,
                webrtc: None,
            });
            guard.insert("s-off".to_string(), AudioSubscriberEntry {
                epoch: 2,
                enabled: Arc::clone(&enabled_off),
                out_tx: tx_off,
                webrtc: None,
            });
        }
        let guard_on = AudioSubscriptionGuard {
            stream_id: "s-on".to_string(),
            epoch: 1,
            registry: Arc::clone(&registry),
        };
        publish_audio_pcm_to_subscribers(&registry, &[1000, -1000], 24_000);
        let (raw1, raw2) = match (
            rx_on.try_recv().expect("enabled subscriber 1 receives audio"),
            rx_on2.try_recv().expect("enabled subscriber 2 receives audio"),
        ) {
            (OutboundMessage::PreSerialized(a), OutboundMessage::PreSerialized(b)) => (a, b),
            _ => panic!("expected PreSerialized audio broadcast"),
        };
        assert!(Arc::ptr_eq(&raw1, &raw2), "audio fan-out must share identical Arc<str>");
        let msg: serde_json::Value = serde_json::from_str(&raw1).expect("valid audio json");
        assert_eq!(msg["type"], "remote-audio-data");
        assert_eq!(msg["payload"]["sampleRate"], 24_000);
        assert_eq!(msg["payload"]["channels"], 1);
        assert!(rx_off.try_recv().is_err());

        // Replace s-on with epoch 3: dropping old guard(epoch=1) must keep epoch=3 intact.
        {
            let (tx_new_raw, _) = tokio::sync::mpsc::unbounded_channel();
            registry.lock().unwrap().insert("s-on".to_string(), AudioSubscriberEntry {
                epoch: 3,
                enabled: Arc::new(AtomicBool::new(true)),
                out_tx: OutboundWsTx::new(tx_new_raw),
                webrtc: None,
            });
        }
        drop(guard_on);
        assert_eq!(registry.lock().unwrap().get("s-on").map(|e| e.epoch), Some(3));
    }

    #[test]
    fn audio_fanout_skips_legacy_json_when_binary_open_and_falls_back_per_subscriber() {
        let samples = [1234i16, -5678i16, 0i16];
        let (bin1_ws_tx, mut bin1_ws_rx) = tokio::sync::mpsc::unbounded_channel();
        let (bin2_ws_tx, mut bin2_ws_rx) = tokio::sync::mpsc::unbounded_channel();
        let (legacy_ws_tx, mut legacy_ws_rx) = tokio::sync::mpsc::unbounded_channel();
        let (race_ws_tx, mut race_ws_rx) = tokio::sync::mpsc::unbounded_channel();

        let received = std::sync::Mutex::new(Vec::<(usize, usize, Vec<u8>)>::new());
        let encode_calls = std::sync::atomic::AtomicUsize::new(0);

        // (id, has_open, send_succeeds)
        let targets = vec![
            (Some((1usize, true, true)), OutboundWsTx::new(bin1_ws_tx)),
            (Some((2usize, true, true)), OutboundWsTx::new(bin2_ws_tx)),
            (None, OutboundWsTx::new(legacy_ws_tx)),
            (Some((3usize, true, false)), OutboundWsTx::new(race_ws_tx)),
        ];

        fanout_audio_pcm(
            targets,
            &samples,
            48_000,
            |&(_id, open, _ok)| open,
            |rate, pcm| {
                encode_calls.fetch_add(1, Ordering::Relaxed);
                WebRtcStreamSession::encode_audio_pcm_frame(rate, pcm)
            },
            |&(id, _open, ok), packet| {
                if ok {
                    received.lock().unwrap().push((id, packet.as_ptr() as usize, packet.as_ref().to_vec()));
                }
                ok
            },
        );

        assert_eq!(encode_calls.load(Ordering::Relaxed), 1, "binary frame must be encoded once");
        let sent_bin = received.lock().unwrap();
        assert_eq!(sent_bin.len(), 2);
        assert_eq!(sent_bin[0].1, sent_bin[1].1, "binary fan-out must share identical backing buffer");
        assert_eq!(&sent_bin[0].2[..4], b"ZAU1");
        assert_eq!(u32::from_le_bytes(sent_bin[0].2[4..8].try_into().unwrap()), 48_000);
        assert_eq!(sent_bin[0].2.len(), 8 + samples.len() * 2);

        // Binary subscribers must NOT receive legacy Base64 JSON.
        assert!(bin1_ws_rx.try_recv().is_err());
        assert!(bin2_ws_rx.try_recv().is_err());

        // Legacy & closed-race subscribers DO receive legacy Base64 JSON.
        assert!(matches!(legacy_ws_rx.try_recv(), Ok(OutboundMessage::PreSerialized(_))));
        assert!(matches!(race_ws_rx.try_recv(), Ok(OutboundMessage::PreSerialized(_))));

        // When all enabled subscribers succeed over binary, zero legacy JSON messages are emitted.
        let (only_bin_ws_tx, mut only_bin_ws_rx) = tokio::sync::mpsc::unbounded_channel();
        let mut only_bin_sent = 0usize;
        fanout_audio_pcm(
            vec![(Some(()), OutboundWsTx::new(only_bin_ws_tx))],
            &samples,
            24_000,
            |()| true,
            WebRtcStreamSession::encode_audio_pcm_frame,
            |(), packet| {
                only_bin_sent += packet.len();
                true
            },
        );
        assert_eq!(only_bin_sent, 8 + samples.len() * 2);
        assert!(only_bin_ws_rx.try_recv().is_err());
    }

    #[test]
    fn paused_subscribers_drop_demand_to_1fps_without_starving_active_subscribers() {
        let k = EncoderKey { target_pid: 9, target_window_id: 2, target_display_id: 0, codec_id: 0 };
        let high = EncodingDemand { bitrate_bps: 6_000_000, fps: 30, gop: 2, shows_cursor: true, game_mode: false };
        let all_paused = vec![
            effective_subscriber_demand(1, k, high, false, true),
        ];
        let planned_paused = plan_demands(crate::encoder_fsm::ENCODER_TRANSITIONS, all_paused.into_iter(), 100_000_000).unwrap();
        assert_eq!(planned_paused[&k].fps, 1);
        assert_eq!(planned_paused[&k].bitrate_bps, MIN_ENCODER_BITRATE_BPS);

        let mixed = vec![
            effective_subscriber_demand(1, k, high, false, true),
            effective_subscriber_demand(1, k, high, true, false),
        ];
        let planned_mixed = plan_demands(crate::encoder_fsm::ENCODER_TRANSITIONS, mixed.into_iter(), 100_000_000).unwrap();
        assert_eq!(planned_mixed[&k].fps, 30);
        assert_eq!(planned_mixed[&k].bitrate_bps, 6_000_000);
    }

    #[test]
    fn converged_shared_encoder_prioritizes_active_lan_and_yields_to_active_wan_when_lan_unfocused() {
        let shared_key = EncoderKey {
            target_pid: 0,
            target_window_id: 0,
            target_display_id: 8,
            codec_id: 0,
        };
        let lan_demand = EncodingDemand {
            bitrate_bps: 22_000_000,
            fps: 60,
            gop: 6,
            shows_cursor: true,
            game_mode: false,
        };
        let wan_demand = EncodingDemand {
            bitrate_bps: 2_500_000,
            fps: 15,
            gop: 4,
            shows_cursor: true,
            game_mode: false,
        };

        // Case 1: Both LAN and WAN active -> LAN wins on shared encoder, LAN protect count = 1.
        let (planned_both, meta_both) = plan_demands_with_focus(
            crate::encoder_fsm::ENCODER_TRANSITIONS,
            [
                SubscriberProfileInput {
                    owner_conn_id: 1,
                    encoder_key: shared_key,
                    demand: lan_demand,
                    is_focused: true,
                    video_paused: false,
                    network_tier: SubscriberNetworkTier::LanDirect,
                    quality_lane: EncoderQualityLane::Sharp,
                },
                SubscriberProfileInput {
                    owner_conn_id: 2,
                    encoder_key: shared_key,
                    demand: wan_demand,
                    is_focused: true,
                    video_paused: false,
                    network_tier: SubscriberNetworkTier::Relay,
                    quality_lane: EncoderQualityLane::Smooth,
                },
            ]
            .into_iter(),
            100_000_000,
        )
        .unwrap();
        assert_eq!(planned_both[&shared_key].bitrate_bps, 22_000_000);
        assert_eq!(planned_both[&shared_key].fps, 60);
        assert_eq!(meta_both[&shared_key], (1, false));

        // Case 2: LAN unfocused (background), WAN focused -> WAN wins on the exact SAME encoder!
        let (planned_wan, meta_wan) = plan_demands_with_focus(
            crate::encoder_fsm::ENCODER_TRANSITIONS,
            [
                SubscriberProfileInput {
                    owner_conn_id: 1,
                    encoder_key: shared_key,
                    demand: lan_demand,
                    is_focused: false,
                    video_paused: false,
                    network_tier: SubscriberNetworkTier::LanDirect,
                    quality_lane: EncoderQualityLane::Sharp,
                },
                SubscriberProfileInput {
                    owner_conn_id: 2,
                    encoder_key: shared_key,
                    demand: wan_demand,
                    is_focused: true,
                    video_paused: false,
                    network_tier: SubscriberNetworkTier::Relay,
                    quality_lane: EncoderQualityLane::Smooth,
                },
            ]
            .into_iter(),
            100_000_000,
        )
        .unwrap();
        assert_eq!(planned_wan[&shared_key].bitrate_bps, 2_500_000);
        assert_eq!(planned_wan[&shared_key].fps, 15);
        assert_eq!(meta_wan[&shared_key], (1, true));

        // Case 3: Focused Smooth-lane LAN subscriber sharing with focused Relay subscriber
        // still preserves lan_count >= 1 so Relay RTCP congestion cannot ping-pong the encoder.
        let (planned_smooth_lan, meta_smooth_lan) = plan_demands_with_focus(
            crate::encoder_fsm::ENCODER_TRANSITIONS,
            [
                SubscriberProfileInput {
                    owner_conn_id: 1,
                    encoder_key: shared_key,
                    demand: wan_demand,
                    is_focused: true,
                    video_paused: false,
                    network_tier: SubscriberNetworkTier::LanDirect,
                    quality_lane: EncoderQualityLane::Smooth,
                },
                SubscriberProfileInput {
                    owner_conn_id: 2,
                    encoder_key: shared_key,
                    demand: wan_demand,
                    is_focused: true,
                    video_paused: false,
                    network_tier: SubscriberNetworkTier::Relay,
                    quality_lane: EncoderQualityLane::Smooth,
                },
            ]
            .into_iter(),
            100_000_000,
        )
        .unwrap();
        assert_eq!(planned_smooth_lan[&shared_key].bitrate_bps, 2_500_000);
        assert!(meta_smooth_lan[&shared_key].0 >= 1);
        assert!(meta_smooth_lan[&shared_key].1);
    }

    #[test]
    fn classifies_subscriber_client_class_by_prefix_and_geometry_fallback() {
        assert_eq!(classify_subscriber_client_class(Some("mac-abc123"), None), SubscriberClientClass::Desktop);
        assert_eq!(classify_subscriber_client_class(Some("win-xyz"), None), SubscriberClientClass::Desktop);
        assert_eq!(classify_subscriber_client_class(Some("desktop-1"), None), SubscriberClientClass::Desktop);
        assert_eq!(classify_subscriber_client_class(Some("android-session-1"), Some("preserve")), SubscriberClientClass::Mobile);
        assert_eq!(classify_subscriber_client_class(Some("ios-1"), None), SubscriberClientClass::Mobile);
        assert_eq!(classify_subscriber_client_class(Some("mobile-1"), None), SubscriberClientClass::Mobile);
        assert_eq!(classify_subscriber_client_class(Some("phone-1"), None), SubscriberClientClass::Mobile);
        assert_eq!(classify_subscriber_client_class(Some("harmony-1"), None), SubscriberClientClass::Mobile);
        assert_eq!(classify_subscriber_client_class(None, Some("preserve")), SubscriberClientClass::Desktop);
        assert_eq!(classify_subscriber_client_class(Some("custom-client"), None), SubscriberClientClass::Mobile);
    }

