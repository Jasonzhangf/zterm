
    use super::{
        parse_virtual_mic_pcm_frame, AtomicBool, Bytes, WebRtcStreamSession,
        AUDIO_FRAME_HEADER_BYTES, AUDIO_FRAME_MAGIC, VIRTUAL_MIC_FRAME_MAGIC,
    };
    use std::sync::atomic::Ordering;

    fn build_vmic_frame(magic: [u8; 4], sample_rate: u32, payload: &[u8]) -> Bytes {
        let mut buf = Vec::with_capacity(AUDIO_FRAME_HEADER_BYTES + payload.len());
        buf.extend_from_slice(&magic);
        buf.extend_from_slice(&sample_rate.to_le_bytes());
        buf.extend_from_slice(payload);
        Bytes::from(buf)
    }

    #[test]
    fn parse_virtual_mic_pcm_frame_round_trips_zero_copy() {
        let pcm: [i16; 3] = [0, 1234, -5678];
        let mut payload = Vec::with_capacity(pcm.len() * 2);
        for s in pcm {
            payload.extend_from_slice(&s.to_le_bytes());
        }
        let frame = build_vmic_frame(VIRTUAL_MIC_FRAME_MAGIC, 16_000, &payload);
        let (rate, slice) = parse_virtual_mic_pcm_frame(&frame).expect("valid ZVM1 frame");
        assert_eq!(rate, 16_000);
        assert_eq!(slice.as_ref(), payload.as_slice());
        // Verify O(1) zero-copy Bytes slice shares the exact backing allocation at offset +8.
        assert_eq!(slice.as_ptr(), unsafe { frame.as_ptr().add(AUDIO_FRAME_HEADER_BYTES) });

        // Header-only (empty PCM payload) is valid per length >= 8 contract.
        let empty = build_vmic_frame(VIRTUAL_MIC_FRAME_MAGIC, 48_000, &[]);
        let (empty_rate, empty_slice) = parse_virtual_mic_pcm_frame(&empty).expect("empty ZVM1 frame");
        assert_eq!(empty_rate, 48_000);
        assert!(empty_slice.is_empty());
    }

    #[test]
    fn parse_virtual_mic_pcm_frame_rejects_invalid_inputs() {
        assert!(parse_virtual_mic_pcm_frame(&build_vmic_frame(AUDIO_FRAME_MAGIC, 16_000, &[0, 0])).is_none());
        assert!(parse_virtual_mic_pcm_frame(&Bytes::from_static(b"ZVM1\x80\x3e\x00")).is_none());
        assert!(parse_virtual_mic_pcm_frame(&build_vmic_frame(VIRTUAL_MIC_FRAME_MAGIC, 16_000, &[1, 2, 3])).is_none());
        assert!(parse_virtual_mic_pcm_frame(&build_vmic_frame(VIRTUAL_MIC_FRAME_MAGIC, 7_999, &[0, 0])).is_none());
    }

    #[test]
    fn encode_audio_pcm_frame_round_trips_magic_rate_and_samples() {
        let samples: [i16; 4] = [0, 1000, -1000, i16::MIN];
        let frame = WebRtcStreamSession::encode_audio_pcm_frame(48_000, &samples);
        assert_eq!(frame.len(), AUDIO_FRAME_HEADER_BYTES + samples.len() * 2);
        assert_eq!(&frame[..4], &AUDIO_FRAME_MAGIC);
        assert_eq!(u32::from_le_bytes(frame[4..8].try_into().unwrap()), 48_000);
        let decoded: Vec<i16> = frame[8..]
            .chunks_exact(2)
            .map(|c| i16::from_le_bytes([c[0], c[1]]))
            .collect();
        assert_eq!(decoded, samples);

        let low_rate = WebRtcStreamSession::encode_audio_pcm_frame(4_000, &[42]);
        assert_eq!(u32::from_le_bytes(low_rate[4..8].try_into().unwrap()), 8_000);
    }

    #[test]
    fn encode_audio_pcm16le_frame_trims_odd_byte_and_matches_i16_encoder() {
        let samples: [i16; 2] = [1000, -1000];
        let mut raw = Vec::new();
        for s in samples {
            raw.extend_from_slice(&s.to_le_bytes());
        }
        raw.push(0xFF);
        let from_le = WebRtcStreamSession::encode_audio_pcm16le_frame(24_000, &raw);
        let from_i16 = WebRtcStreamSession::encode_audio_pcm_frame(24_000, &samples);
        assert_eq!(from_le, from_i16);
    }

    #[test]
    fn video_paused_toggle_reports_resume_edge_only_once() {
        let flag = AtomicBool::new(false);
        let set = |paused: bool| flag.swap(paused, Ordering::AcqRel) && !paused;
        assert!(!set(false));
        assert!(!set(true));
        assert!(!set(true));
        assert!(set(false));
        assert!(!set(false));
    }

    #[tokio::test]
    async fn pump_thread_timeout_inside_async_block_on_does_not_panic_for_missing_reactor() {
        let rt_handle = tokio::runtime::Handle::current();
        let joined = std::thread::Builder::new()
            .name("test-pump-timeout".to_string())
            .spawn(move || {
                let res = rt_handle.block_on(async {
                    tokio::time::timeout(
                        std::time::Duration::from_millis(50),
                        async { 42u32 },
                    )
                    .await
                });
                assert_eq!(res.unwrap(), 42);
            })
            .expect("spawn thread")
            .join();
        assert!(joined.is_ok());
    }

    #[tokio::test]
    async fn h265_media_engine_negotiates_offer_and_accepts_chromium_answer() {
        use super::*;
        for answer_fmtp in ["profile-id=1;tier-flag=0;level-id=93;tx-mode=SRST", ""] {
            let mut offer_m = MediaEngine::default();
            offer_m.register_default_codecs().unwrap();
            register_h265_codec(&mut offer_m).unwrap();
            let offer_api = APIBuilder::new().with_media_engine(offer_m).build();
            let offer_pc = offer_api
                .new_peer_connection(RTCConfiguration::default())
                .await
                .unwrap();
            let track = Arc::new(TrackLocalStaticRTP::new(
                RTCRtpCodecCapability {
                    mime_type: MIME_TYPE_H265.to_owned(),
                    clock_rate: 90000,
                    sdp_fmtp_line: String::new(),
                    ..Default::default()
                },
                "video".to_string(),
                "zterm-remote-window".to_string(),
            ));
            offer_pc
                .add_track(track as Arc<dyn TrackLocal + Send + Sync>)
                .await
                .unwrap();
            let offer = offer_pc.create_offer(None).await.unwrap();
            assert!(
                offer.sdp.contains("a=rtpmap:118 H265/90000"),
                "expected H265/90000 in offer SDP:\n{}",
                offer.sdp
            );
            offer_pc.set_local_description(offer.clone()).await.unwrap();

            let mut answer_m = MediaEngine::default();
            answer_m
                .register_codec(
                    RTCRtpCodecParameters {
                        capability: RTCRtpCodecCapability {
                            mime_type: MIME_TYPE_H265.to_owned(),
                            clock_rate: 90000,
                            channels: 0,
                            sdp_fmtp_line: answer_fmtp.to_owned(),
                            rtcp_feedback: vec![
                                RTCPFeedback { typ: "nack".to_owned(), parameter: "".to_owned() },
                                RTCPFeedback { typ: "nack".to_owned(), parameter: "pli".to_owned() },
                            ],
                        },
                        payload_type: 118,
                        ..Default::default()
                    },
                    RTPCodecType::Video,
                )
                .unwrap();
            let answer_api = APIBuilder::new().with_media_engine(answer_m).build();
            let answer_pc = answer_api
                .new_peer_connection(RTCConfiguration::default())
                .await
                .unwrap();
            answer_pc.set_remote_description(offer.clone()).await.unwrap();
            let answer = answer_pc.create_answer(None).await.unwrap();
            assert!(
                answer.sdp.contains("H265/90000"),
                "expected H265/90000 in answer SDP (fmtp={answer_fmtp:?}):\n{}\nOFFER:\n{}",
                answer.sdp,
                offer.sdp
            );
            offer_pc.set_remote_description(answer).await.unwrap();

            let _ = offer_pc.close().await;
            let _ = answer_pc.close().await;
        }
    }

    #[tokio::test]
    async fn h264_media_engine_never_advertises_h265_in_offer() {
        use super::*;
        let mut offer_m = MediaEngine::default();
        register_h264_video_codecs(&mut offer_m).unwrap();
        let offer_api = APIBuilder::new().with_media_engine(offer_m).build();
        let offer_pc = offer_api
            .new_peer_connection(RTCConfiguration::default())
            .await
            .unwrap();
        let track = Arc::new(TrackLocalStaticSample::new(
            RTCRtpCodecCapability {
                mime_type: MIME_TYPE_H264.to_owned(),
                ..Default::default()
            },
            "video".to_string(),
            "zterm-remote-window".to_string(),
        ));
        offer_pc
            .add_track(track as Arc<dyn TrackLocal + Send + Sync>)
            .await
            .unwrap();
        let offer = offer_pc.create_offer(None).await.unwrap();
        assert!(
            offer.sdp.contains("H264/90000"),
            "expected H264/90000 in offer SDP:\n{}",
            offer.sdp
        );
        assert!(
            !offer.sdp.contains("H265/90000") && !offer.sdp.contains("HEVC/90000"),
            "H.264 offer must NEVER advertise H265/HEVC:\n{}",
            offer.sdp
        );
        let _ = offer_pc.close().await;
    }

    #[test]
    fn diag_probe_frame_and_start_parser_clamp_bounds() {
        let req = super::parse_diag_probe_start(
            br#"{"type":"diag-probe-start","probeId":"p1","packetBytes":99999,"targetBps":999999999,"durationMs":50}"#,
        )
        .expect("valid probe start");
        assert_eq!(req.probe_id, "p1");
        assert_eq!(req.packet_bytes, 1400);
        assert_eq!(req.target_bps, 20_000_000);
        assert_eq!(req.duration_ms, 300);

        let frame = super::build_zprb_probe_frame(0xdead_beef, 42, 123456, 768);
        assert_eq!(frame.len(), 768);
        assert_eq!(&frame[0..4], b"ZPRB");
        assert_eq!(u32::from_be_bytes([frame[4], frame[5], frame[6], frame[7]]), 0xdead_beef);
        assert_eq!(u32::from_be_bytes([frame[8], frame[9], frame[10], frame[11]]), 42);
        assert_eq!(
            u64::from_be_bytes([frame[12], frame[13], frame[14], frame[15], frame[16], frame[17], frame[18], frame[19]]),
            123456
        );
        assert!(super::parse_diag_probe_start(br#"{"type":"other"}"#).is_none());
    }

    #[test]
    fn pump_emits_source_stopped_and_resumes_after_async_slot_swap() {
        let slot_swap = super::Arc::new((
            super::StdMutex::new(None),
            std::sync::Condvar::new(),
        ));
        let closed = super::Arc::new(AtomicBool::new(false));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();

        let swap_bg = super::Arc::clone(&slot_swap);
        let closed_bg = super::Arc::clone(&closed);
        let waiter = std::thread::spawn(move || {
            super::wait_for_swapped_slot_or_close(&swap_bg, &closed_bg, &tx)
        });

        let ev = rx.blocking_recv().expect("expected SourceStopped event");
        assert!(matches!(ev, crate::WebRtcEvent::SourceStopped));

        let replacement = zterm_capture_vt::LatestFrameSlot::new();
        {
            let mut guard = slot_swap.0.lock().unwrap();
            *guard = Some(super::Arc::clone(&replacement));
        }
        slot_swap.1.notify_all();

        let received = waiter.join().unwrap().expect("expected replacement slot");
        assert!(super::Arc::ptr_eq(&received, &replacement));
    }

    #[test]
    fn pump_wait_exits_cleanly_when_session_closes() {
        let slot_swap = super::Arc::new((
            super::StdMutex::new(None),
            std::sync::Condvar::new(),
        ));
        let closed = super::Arc::new(AtomicBool::new(false));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();

        let swap_bg = super::Arc::clone(&slot_swap);
        let closed_bg = super::Arc::clone(&closed);
        let waiter = std::thread::spawn(move || {
            super::wait_for_swapped_slot_or_close(&swap_bg, &closed_bg, &tx)
        });

        let ev = rx.blocking_recv().expect("expected SourceStopped event");
        assert!(matches!(ev, crate::WebRtcEvent::SourceStopped));

        closed.store(true, std::sync::atomic::Ordering::Release);
        {
            let _guard = slot_swap.0.lock().unwrap();
            slot_swap.1.notify_all();
        }
        assert!(waiter.join().unwrap().is_none());
    }

    #[test]
    fn pump_returns_pending_slot_without_emitting_source_stopped() {
        let replacement = zterm_capture_vt::LatestFrameSlot::new();
        let slot_swap = (
            super::StdMutex::new(Some(super::Arc::clone(&replacement))),
            std::sync::Condvar::new(),
        );
        let closed = AtomicBool::new(false);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();

        let received = super::wait_for_swapped_slot_or_close(&slot_swap, &closed, &tx)
            .expect("expected pre-queued swap slot");
        assert!(super::Arc::ptr_eq(&received, &replacement));
        assert!(rx.try_recv().is_err());
    }

