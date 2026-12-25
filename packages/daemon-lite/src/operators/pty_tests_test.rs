
    use super::*;

    #[test]
    fn resolves_default_30m_custom_and_persistent_ttls() {
        assert_eq!(resolve_ttl_ms(None), Some(DEFAULT_SESSION_TTL_MS));
        assert_eq!(resolve_ttl_ms(Some(0)), None);
        assert_eq!(resolve_ttl_ms(Some(7_200_000)), Some(7_200_000));
    }

    #[test]
    fn collects_only_expired_sessions_with_finite_ttl() {
        let mut leases = HashMap::new();
        leases.insert(
            "persistent".to_string(),
            SessionLease {
                ttl_ms: None,
                expires_at_ms: 0,
            },
        );
        leases.insert(
            "fresh".to_string(),
            SessionLease {
                ttl_ms: Some(1_800_000),
                expires_at_ms: 2_000,
            },
        );
        leases.insert(
            "expired".to_string(),
            SessionLease {
                ttl_ms: Some(1_800_000),
                expires_at_ms: 1_000,
            },
        );
        let expired = collect_expired_sessions(&leases, 1_500);
        assert_eq!(expired, vec!["expired".to_string()]);
    }

    #[test]
    fn snapshot_cache_reuses_arc_when_revision_is_unchanged() {
        let pty = PtyManager::new().expect("pty");
        if pty.tmux.is_some() {
            return;
        }
        let pair = native_pty_system()
            .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
            .expect("openpty");
        let writer = pair.master.take_writer().expect("writer");
        let state = PtySessionState {
            name: "cache-test".to_string(),
            stable_id: make_stable_id("cache-test"),
            cols: 80,
            rows: 24,
            revision: 7,
            parser: vt100::Parser::new(24, 80, 100),
            master: pair.master,
            writer,
            cached_snapshot: None,
        };
        pty.sessions.lock().unwrap().insert("cache-test".to_string(), state);
        let (_, snap1) = pty.snapshot("cache-test", None).expect("snap1");
        let (_, snap2) = pty.snapshot("cache-test", None).expect("snap2");
        assert!(Arc::ptr_eq(&snap1, &snap2), "same revision must reuse Arc<BufferSnapshot>");
        pty.sessions.lock().unwrap().get_mut("cache-test").unwrap().revision = 8;
        let (_, snap3) = pty.snapshot("cache-test", None).expect("snap3");
        assert!(!Arc::ptr_eq(&snap1, &snap3), "bumped revision must refresh snapshot");
    }

