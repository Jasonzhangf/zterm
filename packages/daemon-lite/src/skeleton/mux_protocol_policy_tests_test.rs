
    use super::*;

    #[test]
    fn unknown_outer_frame_and_missing_route_are_ignored() {
        let resolved = route_mux_frame_pipeline()
            .run(
                &DEFAULT_MUX_PROTOCOL_POLICY,
                MuxRouteInput {
                    outer_type: "unknown-wire-type",
                    inner_type: "",
                },
            )
            .unwrap();
        assert_eq!(resolved, MuxResolvedRoute::Ignore);
        let missing = route_mux_frame_pipeline()
            .run(
                &DEFAULT_MUX_PROTOCOL_POLICY,
                MuxRouteInput {
                    outer_type: "mux-target-message",
                    inner_type: "missing-message",
                },
            )
            .unwrap();
        assert_eq!(missing, MuxResolvedRoute::Ignore);
    }

