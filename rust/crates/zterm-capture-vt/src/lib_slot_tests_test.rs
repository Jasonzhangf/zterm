
    use super::*;

    fn mk_frame(pts: i64, is_keyframe: bool) -> EncodedFrame {
        EncodedFrame {
            data: Bytes::from_static(b"nal"),
            pts_us: pts,
            is_keyframe,
            width: 1920,
            height: 1080,
        }
    }

    #[test]
    fn pump_requests_recovery_even_when_overflow_emptied_the_queue() {
        let slot = LatestFrameSlot::new();
        for pts in 0..=LatestFrameSlot::effective_max_queued_frames() {
            slot.push(mk_frame(pts as i64, false));
        }
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let consumer = Arc::clone(&slot);
        let reader = std::thread::spawn(move || {
            consumer.take_blocking(|| tx.try_send(()).unwrap())
        });
        let requested = rx.recv_timeout(std::time::Duration::from_secs(1));
        slot.push(mk_frame(101, false));
        slot.push(mk_frame(102, true));
        slot.close();
        let frame = reader.join().unwrap().unwrap();
        assert!(requested.is_ok(), "pump waited for the very IDR it must request");
        assert!(frame.is_keyframe);
        assert_eq!(frame.pts_us, 102);
    }

    #[test]
    fn p_frames_never_overwrite_queued_idr_keyframe() {
        let slot = LatestFrameSlot::new();
        slot.push(mk_frame(1, true));
        for i in 2..=(LatestFrameSlot::effective_max_queued_frames() as i64 + 4) {
            slot.push(mk_frame(i, false));
        }
        // First frame out MUST still be the IDR keyframe, never overwritten by P-frames!
        let first = slot.take_blocking(|| panic!("deliver retained keyframe first")).unwrap();
        assert!(first.is_keyframe);
        assert_eq!(first.pts_us, 1);
        let next = slot.take_blocking(|| slot.push(mk_frame(100, true))).unwrap();
        assert_eq!(next.pts_us, 100);
    }

    #[test]
    fn clear_and_await_keyframe_drops_stale_idr_and_waits_for_fresh_keyframe() {
        let slot = LatestFrameSlot::new();
        slot.push(mk_frame(1, true));
        slot.push(mk_frame(2, false));
        assert!(slot.has_pending_keyframe());
        slot.clear_and_await_keyframe();
        assert!(!slot.has_pending_keyframe());
        slot.push(mk_frame(3, false));
        assert!(!slot.has_pending_keyframe());
        slot.push(mk_frame(4, true));
        assert!(slot.has_pending_keyframe());
        let first = slot.take_blocking(|| panic!("should receive fresh keyframe")).unwrap();
        assert!(first.is_keyframe);
        assert_eq!(first.pts_us, 4);
    }

    #[test]
    fn overflow_gates_orphaned_p_frames_until_fresh_idr_arrives() {
        let slot = LatestFrameSlot::new();
        let overflow_count = LatestFrameSlot::effective_max_queued_frames() as i64 + 1;
        for i in 1..=overflow_count {
            slot.push(mk_frame(i, false));
        }
        assert!(slot.inner.lock().unwrap().request_keyframe);
        // Subsequent orphaned P-frame must be rejected.
        slot.push(mk_frame(overflow_count + 1, false));
        // Fresh IDR clears gate and is delivered immediately.
        slot.push(mk_frame(overflow_count + 2, true));
        let frame = slot.take_blocking(|| panic!("fresh IDR already arrived")).unwrap();
        assert!(frame.is_keyframe);
        assert_eq!(frame.pts_us, overflow_count + 2);
    }

