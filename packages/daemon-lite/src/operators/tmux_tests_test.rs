
    use super::*;

    fn test_backend() -> TmuxBackend {
        TmuxBackend {
            tmux_bin: "/usr/bin/true".to_string(),
            tmux_tmpdir: None,
            revisions: Mutex::new(HashMap::new()),
            mirrors: Mutex::new(HashMap::new()),
            width_leases: Mutex::new(HashMap::new()),
            original_sizes: Mutex::new(HashMap::new()),
        }
    }

    #[test]
    fn adaptive_lease_ignores_tiny_cols_and_clamps_to_min_40() {
        let backend = test_backend();
        let now = Instant::now();
        assert_eq!(backend.compute_adaptive_lease_state("s1", "h1", 12, now), None);
        assert_eq!(backend.compute_adaptive_lease_state("s1", "h1", 20, now), Some((true, 40)));
        assert_eq!(backend.compute_adaptive_lease_state("s1", "h2", 64, now), Some((false, 40)));
        backend.original_sizes.lock().unwrap().insert("s1".to_string(), (109, 50));
        backend.release_adaptive_width_lease("s1", "h1");
        assert!(backend.original_sizes.lock().unwrap().contains_key("s1"));
        backend.release_adaptive_width_lease("s1", "h2");
        assert!(!backend.original_sizes.lock().unwrap().contains_key("s1"));
    }

