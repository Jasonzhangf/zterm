
    use super::*;

    fn make_nalu(nalu_type: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(6 + payload.len());
        out.extend_from_slice(&[0, 0, 0, 1]);
        out.push(nalu_type << 1);
        out.push(1);
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn aggregates_param_sets_and_fragments_idr_n_lp_20() {
        let mut frame = Vec::new();
        frame.extend_from_slice(&make_nalu(32, &[1, 2, 3, 4])); // VPS
        frame.extend_from_slice(&make_nalu(33, &[5, 6, 7, 8, 9])); // SPS
        frame.extend_from_slice(&make_nalu(34, &[10, 11])); // PPS
        // Exact multiple of FU payload size (256 - 3 = 253) * 3 = 759 bytes body.
        let idr_body = vec![0xAB; 253 * 3];
        frame.extend_from_slice(&make_nalu(20, &idr_body)); // IDR_N_LP

        let mut pkt = H265RtpPacketizer::new(256);
        let packets = pkt.packetize_frame(&frame, 3000);
        assert_eq!(packets.len(), 4); // 1 AP + 3 FUs

        // First packet: RFC 7798 AP (type=48)
        assert_eq!((packets[0].payload[0] >> 1) & 0x3f, 48);
        assert!(!packets[0].header.marker);

        // Next 3 packets: RFC 7798 FU (type=49) with FuType=20
        for (idx, p) in packets[1..].iter().enumerate() {
            assert_eq!((p.payload[0] >> 1) & 0x3f, 49);
            assert_eq!(p.payload[2] & 0x3f, 20);
            let s_bit = (p.payload[2] & 0x80) != 0;
            let e_bit = (p.payload[2] & 0x40) != 0;
            assert_eq!(s_bit, idx == 0);
            assert_eq!(e_bit, idx == 2);
            assert_eq!(p.header.marker, idx == 2);
            assert_eq!(p.header.timestamp, 0);
            assert_eq!(p.header.sequence_number, (idx + 2) as u16);
        }

        // Next frame advances timestamp by 3000 and handles TRAIL_R (type=1).
        let p_frame = make_nalu(1, &[0x11, 0x22, 0x33]);
        let p_packets = pkt.packetize_frame(&p_frame, 3000);
        assert_eq!(p_packets.len(), 1);
        assert_eq!(p_packets[0].header.timestamp, 3000);
        assert!(p_packets[0].header.marker);
        assert_eq!((p_packets[0].payload[0] >> 1) & 0x3f, 1);
    }

    #[test]
    fn parses_mixed_3_and_4_byte_start_codes() {
        let mut frame = vec![0, 0, 1, 32 << 1, 1, 0xAA];
        frame.extend_from_slice(&[0, 0, 0, 1, 1 << 1, 1, 0xBB, 0xCC]);
        let nalus = split_annexb_nalus(&frame);
        assert_eq!(nalus.len(), 2);
        assert_eq!((nalus[0][0] >> 1) & 0x3f, 32);
        assert_eq!((nalus[1][0] >> 1) & 0x3f, 1);
    }

