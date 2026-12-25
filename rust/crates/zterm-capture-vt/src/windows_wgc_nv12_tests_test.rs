
    use super::*;

    #[test]
    fn align_even_rect_centers_aspect_fit_on_even_nv12_boundaries() {
        // 16:9 inside a 1000x1000 slot -> 1000x562 centered vertically (y offset = 218 even).
        let r = align_even_rect(1920, 1080, 10, 20, 1000, 1000).expect("valid rect");
        assert_eq!(r.left % 2, 0);
        assert_eq!(r.top % 2, 0);
        assert_eq!(r.right % 2, 0);
        assert_eq!(r.bottom % 2, 0);
        assert_eq!(r.width(), 1000);
        assert_eq!(r.height(), 562);
        assert_eq!(r.left, 10);
        assert_eq!(r.top, 20 + 218);

        // Odd slot origin/size snaps safely down to even boundaries.
        let r2 = align_even_rect(800, 600, 11, 13, 401, 301).expect("odd slot aligned");
        assert_eq!(r2.left % 2, 0);
        assert_eq!(r2.top % 2, 0);
        assert_eq!(r2.width() % 2, 0);
        assert_eq!(r2.height() % 2, 0);

        // Degenerate dimensions return None.
        assert_eq!(align_even_rect(0, 100, 0, 0, 100, 100), None);
        assert_eq!(align_even_rect(100, 100, 0, 0, 1, 100), None);
    }

    #[test]
    fn atlas_tile_dirty_state_skips_unchanged_and_tracks_layout_or_seq() {
        let mut st = AtlasTileDirtyState::default();
        let rect = align_even_rect(1280, 720, 0, 0, 1280, 720).unwrap();
        assert!(!st.needs_blit(0, 1, 1280, 720, rect, false));
        assert!(st.needs_blit(1, 1, 1280, 720, rect, false));

        st.mark_rendered(1, 1, 1280, 720, rect);
        assert!(!st.needs_blit(1, 1, 1280, 720, rect, false));
        assert!(st.needs_blit(1, 1, 1280, 720, rect, true));
        assert!(st.needs_blit(2, 1, 1280, 720, rect, false));
        assert!(st.needs_blit(1, 2, 1280, 720, rect, false));
        assert!(st.needs_blit(1, 1, 1920, 1080, rect, false));
        let shifted = EvenRect { left: 2, top: 0, right: 1282, bottom: 720 };
        assert!(st.needs_blit(1, 1, 1280, 720, shifted, false));
    }

    #[test]
    fn annexb_packetizer_caches_sps_pps_prepends_on_idr_and_strips_filler() {
        let mut pkt = AnnexBPacketizer::new();

        // First access unit carries 3-byte start codes: SPS + PPS + Filler + IDR.
        let idr_with_headers = [
            0, 0, 1, 0x67, 0x42, 0x00, 0x1f,
            0, 0, 1, 0x68, 0xce, 0x38, 0x80,
            0, 0, 0, 1, 0x0c, 0xff, 0xff,
            0, 0, 0, 1, 0x65, 0xaa, 0xbb,
        ];
        let (frame1, kf1) = pkt.packetize(&idr_with_headers).expect("first IDR");
        assert!(kf1);
        assert_eq!(
            pkt.cached_sps_pps(),
            &[0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1f, 0, 0, 0, 1, 0x68, 0xce, 0x38, 0x80]
        );
        assert_eq!(
            &frame1[..],
            &[
                0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1f,
                0, 0, 0, 1, 0x68, 0xce, 0x38, 0x80,
                0, 0, 0, 1, 0x65, 0xaa, 0xbb,
            ]
        );

        // Standalone IDR without inline SPS/PPS gets cached SPS/PPS prepended in one BytesMut.
        let idr_bare = [0, 0, 0, 1, 0x65, 0x11, 0x22];
        let (frame2, kf2) = pkt.packetize(&idr_bare).expect("bare IDR");
        assert!(kf2);
        assert_eq!(
            &frame2[..],
            &[
                0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1f,
                0, 0, 0, 1, 0x68, 0xce, 0x38, 0x80,
                0, 0, 0, 1, 0x65, 0x11, 0x22,
            ]
        );

        // P-frame does not get SPS/PPS prepended and reports is_keyframe = false.
        let pframe = [0, 0, 0, 1, 0x41, 0x33, 0x44];
        let (frame3, kf3) = pkt.packetize(&pframe).expect("P-frame");
        assert!(!kf3);
        assert_eq!(&frame3[..], &[0, 0, 0, 1, 0x41, 0x33, 0x44]);

        // Filler-only packet emits nothing.
        assert!(pkt.packetize(&[0, 0, 0, 1, 0x0c, 0xff]).is_none());
    }

