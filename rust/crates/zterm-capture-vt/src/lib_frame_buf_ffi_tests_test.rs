
    use super::*;

    #[test]
    fn frame_buf_ffi_transfers_ownership_without_copy_and_shares_on_clone() {
        let slot1 = LatestFrameSlot::new();
        let slot2 = LatestFrameSlot::new();
        let state = CallbackState {
            slot: Arc::clone(&slot1),
            subscribers: Arc::new(Mutex::new(vec![Arc::clone(&slot1), Arc::clone(&slot2)])),
            last_keyframe: Mutex::new(None),
            last_error: Mutex::new(None),
            on_audio: None,
            last_encoded_frame_ms: AtomicU64::new(0),
            pending_keyframe_since_ms: AtomicU64::new(0),
            source_stopped: AtomicBool::new(false),
        };
        let payload = b"\x00\x00\x00\x01\x65hello-zero-copy";
        let mut write_ptr: *mut u8 = std::ptr::null_mut();
        let handle = zterm_vt_frame_buf_alloc(payload.len() + 8, &mut write_ptr);
        assert!(!handle.is_null());
        assert!(!write_ptr.is_null());
        let expected_ptr = write_ptr as usize;
        unsafe {
            std::ptr::copy_nonoverlapping(payload.as_ptr(), write_ptr, payload.len());
        }
        zterm_vt_frame_buf_commit(
            (&state as *const CallbackState).cast_mut().cast::<c_void>(),
            handle,
            payload.len(),
            123_456,
            true,
            1920,
            1080,
        );
        let f1 = slot1.take_blocking(|| panic!("expected frame")).unwrap();
        let f2 = slot2.take_blocking(|| panic!("expected frame")).unwrap();
        assert_eq!(f1.data.as_ptr() as usize, expected_ptr);
        assert_eq!(f2.data.as_ptr() as usize, expected_ptr);
        assert_eq!(&f1.data[..], payload);
        assert_eq!(state.last_keyframe.lock().unwrap().as_ref().unwrap().data.as_ptr() as usize, expected_ptr);

        // Abort path safely drops without publishing.
        let abort_handle = zterm_vt_frame_buf_alloc(16, &mut write_ptr);
        assert!(!abort_handle.is_null());
        zterm_vt_frame_buf_abort(abort_handle);
        assert!(zterm_vt_frame_buf_alloc(0, &mut write_ptr).is_null());
    }

