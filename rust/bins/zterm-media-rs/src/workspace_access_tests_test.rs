
    use super::*;

    #[test]
    fn action_scope_never_inherits_from_read_capture_or_pending_streams() {
        let window = Resource::Window(1, 2);
        let session = Session {
            conn: 7,
            owner: 7,
            overview: false,
            pending: false,
        };
        let viewer = Session {
            overview: true,
            ..session
        };
        let pending = Session {
            pending: true,
            ..session
        };
        assert!(viewer.check(ReadCatalog, Resource::Catalog).is_ok());
        assert!(viewer.check(Preview, window).is_ok());
        assert!(viewer.check(CaptureWindow, window).is_ok());
        assert!(pending.check(Commit, window).is_ok());
        for action in [Focus, Input, Place, Compose] {
            assert!(session.check(action, window).is_ok());
            assert!(viewer.check(action, window).is_err());
            assert!(pending.check(action, window).is_err());
            assert!(Session { conn: 8, ..session }
                .check(action, window)
                .is_err());
        }
        assert!(session.check(CaptureWindow, Resource::Display).is_err());
        assert!(session.check(CaptureDisplay, window).is_err());
        assert!(session.check(Focus, Resource::Display).is_ok());
        assert!(viewer.check(Focus, Resource::Display).is_err());
        assert!(session.check(Place, Resource::Window(1, 0)).is_err());
        let single = (CaptureWindow, Kind::Window, false, false);
        assert!(session.check_with(&[single], CaptureWindow, window).is_ok());
        assert!(session.check_with(&[single], Compose, window).is_err());
        assert_eq!(
            session.check_with(&[single, single], CaptureWindow, window),
            Err("TABLE_RULE_AMBIGUOUS")
        );
    }

