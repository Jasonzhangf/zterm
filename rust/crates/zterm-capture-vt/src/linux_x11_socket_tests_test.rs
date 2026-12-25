
    use super::*;

    #[test]
    fn rejects_stale_unix_socket_and_accepts_live_listener() {
        let dir = std::env::temp_dir().join(format!("zterm-x11-sock-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let sock_path = dir.join("X100");
        {
            let listener = std::os::unix::net::UnixListener::bind(&sock_path).unwrap();
            assert!(is_x11_socket_live_path(&sock_path));
            drop(listener);
        }
        // Socket file still exists after listener drops, so connect must report stale/false.
        assert!(sock_path.exists());
        assert!(!is_x11_socket_live_path(&sock_path));
        let _ = std::fs::remove_dir_all(&dir);
    }

