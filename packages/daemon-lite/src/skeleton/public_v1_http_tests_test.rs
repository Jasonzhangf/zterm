
    use super::*;

    #[test]
    fn public_v1_http_decision_tables_and_circuit_cover_every_row() {
        assert_eq!(peer_deliver_inspection().graph.id, "daemon.public_v1.peer_deliver");

        for row in PEER_DELIVER_DECISION_RULES {
            let plan = peer_deliver_pipeline()
                .run(
                    &DEFAULT_PUBLIC_V1_HTTP_POLICY,
                    PeerDeliverInput {
                        app_online: row.app_online,
                        delivery_mode: if row.is_durable_queue == Some(true) { "durable_queue" } else { "best_effort" },
                        topic: Some(FILE_HUB_ITEM_TOPIC),
                    },
                )
                .unwrap();
            assert_eq!(plan.outcome, row.outcome);
            assert_eq!(plan.ok, row.ok);
            assert_eq!(plan.status, row.status);
            assert_eq!(plan.stage, row.stage);
            assert_eq!(plan.queued, row.queued);
            assert_eq!(plan.persist, row.persist);
            assert_eq!(plan.emit_message_sse, row.outcome == PeerDeliverOutcome::DeliverNow);
            assert_eq!(plan.emit_file_hub_sse, row.outcome == PeerDeliverOutcome::DeliverNow);
        }

        let no_topic = peer_deliver_pipeline()
            .run(
                &DEFAULT_PUBLIC_V1_HTTP_POLICY,
                PeerDeliverInput {
                    app_online: true,
                    delivery_mode: "durable_queue",
                    topic: Some("other"),
                },
            )
            .unwrap();
        assert!(no_topic.emit_message_sse);
        assert!(!no_topic.emit_file_hub_sse);

        assert_eq!(map_app_lease_error("NOT_FOUND:missing"), (StatusCode::NOT_FOUND, "not_found", "missing"));
        assert_eq!(map_app_lease_error("INVALID_REQUEST:bad"), (StatusCode::BAD_REQUEST, "invalid_request", "bad"));
        assert_eq!(map_app_lease_error("other"), (StatusCode::BAD_REQUEST, "invalid_request", "other"));
    }

