
    use super::*;

    #[test]
    fn detects_and_opens_blackhole_virtual_mic() {
        let mgr = VirtualMicManager::new();
        if !mgr.is_available() {
            println!("BlackHole not installed, skipping live open");
            return;
        }
        let s1 = mgr.start("c1", 16000);
        assert!(s1.active && s1.owner_self, "err={:?}", s1.error);
        let s2 = mgr.start("c2", 16000);
        assert!(!s2.owner_self && s2.error.is_some());
        let silence = base64::engine::general_purpose::STANDARD.encode(vec![0u8; 640]);
        mgr.push_audio_base64("c1", &silence);
        let raw_pcm = vec![0u8; 640];
        mgr.push_audio_pcm16le("c1", &raw_pcm);
        mgr.push_audio_pcm16le("c2", &raw_pcm);
        let stopped = mgr.stop("c1");
        assert!(!stopped.active);
    }

    #[test]
    fn decodes_raw_pcm16le_aligned_and_unaligned_and_ignores_trailing_odd_byte() {
        let expected: [i16; 3] = [0, 12345, -23456];
        let mut aligned = Vec::with_capacity(expected.len() * 2 + 1);
        for s in expected {
            aligned.extend_from_slice(&s.to_le_bytes());
        }
        aligned.push(0xFF);
        let mut got_aligned = Vec::new();
        with_decoded_pcm16le(&aligned, |samples| got_aligned.extend_from_slice(samples));
        assert_eq!(got_aligned, expected);

        // Shift by 1 byte to exercise unaligned PCM16LE path.
        let mut padded = vec![0xAAu8];
        padded.extend_from_slice(&aligned);
        let unaligned = &padded[1..];
        let mut got_unaligned = Vec::new();
        with_decoded_pcm16le(unaligned, |samples| got_unaligned.extend_from_slice(samples));
        assert_eq!(got_unaligned, expected);

        // Short slices (< 2 bytes) yield no samples.
        let mut called = false;
        with_decoded_pcm16le(&[0x01], |_| called = true);
        assert!(!called);

        // Raw push without an active session is a safe no-op.
        let mgr = VirtualMicManager::new();
        mgr.push_audio_pcm16le("c1", &aligned);
    }

